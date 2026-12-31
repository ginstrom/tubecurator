"""Single-user change log. Run behind an HTTPS reverse proxy."""

import json
import os
import re
import secrets
import sqlite3
import unicodedata
from contextlib import closing
from typing import Annotated, Literal
from uuid import UUID

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, model_validator

import llm


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Video(Record):
    videoId: str = Field(pattern=r"^[A-Za-z0-9_-]{11}$")
    title: str = Field(max_length=1024)
    channel: str = Field(max_length=256)
    channelId: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{1,64}$")
    channelHandle: str | None = Field(
        default=None, pattern=r"^@[\p{L}\p{M}\p{N}_.·-]{1,100}$"
    )
    uploadAge: str | None = Field(
        default=None, min_length=1, max_length=80, pattern=r"^[^\p{Cc}]+$"
    )
    durationSec: int | None = Field(ge=0, le=9007199254740991)


class Tags(Record):
    kind: Literal["tags"]
    video: Video
    tags: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(
        max_length=32
    )

    @model_validator(mode="after")
    def consistent(self):
        keys = set()
        for tag in self.tags:
            key = unicodedata.normalize("NFKC", tag).lower()
            if (
                tag.strip() != tag
                or key in keys
                or any(c in ",，、" or unicodedata.category(c) == "Cc" for c in tag)
            ):
                raise ValueError("Invalid tag")
            keys.add(key)
        return self


class Rating(Record):
    kind: Literal["rating"]
    video: Video
    rating: int = Field(ge=-1, le=1)


class Status(Record):
    kind: Literal["status"]
    video: Video
    disposition: Literal["saved", "inbox", "dismissed", "consumed"]
    method: Literal["watched", "summarized", "external"] | None
    consumedAt: int | None = Field(ge=0, lt=253402300800000)
    pendingSummary: bool

    @model_validator(mode="after")
    def consistent(self):
        consumed = self.disposition == "consumed"
        if (self.method is not None) != consumed or (
            self.consumedAt is not None
        ) != consumed:
            raise ValueError("Invalid completion")
        if self.pendingSummary and self.disposition != "saved":
            raise ValueError("Invalid pending status")
        return self


class Preference(Record):
    kind: Literal["preference"]
    key: Literal["paused", "hideMixes", "hideShorts", "hidePlayables"]
    value: bool


class Rule(Record):
    kind: Literal["title", "channel", "playlist"]
    value: str = Field(min_length=1, max_length=200)


class Filter(Record):
    kind: Literal["rule"]
    rule: Rule
    removed: bool


class Action(Record):
    actionId: str = Field(max_length=36)
    deviceId: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,64}$")
    entityId: str = Field(min_length=1, max_length=4096)
    base: int = Field(ge=0)
    parent: str | None = Field(default=None, max_length=36)
    resolve: bool = False
    value: Annotated[
        Tags | Rating | Status | Preference | Filter, Field(discriminator="kind")
    ]

    @model_validator(mode="after")
    def matches(self):

        UUID(self.actionId)
        v = self.value
        if isinstance(v, Filter):
            rule = v.rule
            key = rule.value
            if rule.kind == "title":
                if key.strip() != key:
                    raise ValueError("Invalid title")
                key = unicodedata.normalize("NFKC", key).lower()
            elif not re.fullmatch(
                r"UC[\w-]{22}" if rule.kind == "channel" else r"[\w-]{2,128}",
                key,
                re.ASCII,
            ):
                raise ValueError("Invalid rule")
            key = rule.kind + ":" + key
        elif isinstance(v, Preference):
            key = v.key
        else:
            key = v.video.videoId
        if self.entityId != v.kind + ":" + key:
            raise ValueError("Invalid entity")
        return self


def device(authorization: str = Header(default="")):
    tokens = json.loads(os.environ.get("TC_DEVICES", "{}"))
    for name, token in tokens.items():
        if len(token) >= 32 and secrets.compare_digest(
            authorization.encode(), ("Bearer " + token).encode()
        ):
            return name
    raise HTTPException(401, "Invalid device token")


def database():
    db = sqlite3.connect(os.environ.get("TC_DATABASE", "library.sqlite"), timeout=10)
    db.execute("""CREATE TABLE IF NOT EXISTS changes(
        seq INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT UNIQUE, device TEXT,
        entity TEXT, payload TEXT, result TEXT)""")
    db.execute("CREATE INDEX IF NOT EXISTS by_entity ON changes(entity,seq)")
    return db


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


def intent(value):
    return {k: v for k, v in value.items() if k not in ("video", "consumedAt")}


@app.post("/v1/actions")
def apply(action: Action, owner: str = Depends(device)):
    if owner != action.deviceId:
        raise HTTPException(403, "Wrong device")
    with closing(database()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        payload = action.model_dump_json()
        replay = db.execute(
            "SELECT payload,result FROM changes WHERE action=?", (action.actionId,)
        ).fetchone()
        if replay:
            if replay[0] != payload:
                raise HTTPException(409, "Action ID already used")
            return json.loads(replay[1])
        row = db.execute(
            "SELECT result FROM changes WHERE entity=? ORDER BY seq DESC LIMIT 1",
            (action.entityId,),
        ).fetchone()
        old = json.loads(row[0]) if row else None
        value = action.value.model_dump(exclude_unset=True)
        if "video" in value:
            for field in ("channelId", "channelHandle", "uploadAge"):
                if value["video"].get(field) is None:
                    value["video"].pop(field, None)
        alternatives = []
        if old:
            current = old["value"]
            # A queued successor can replace its own accepted predecessor.
            # A losing edit must not let its successor silently unhide a completion.
            chained = (
                old["actionId"] == action.parent
                and old["deviceId"] == owner
                and not old["alternatives"]
            )
            stale = action.base != old["revision"] and not chained
            if stale or not action.resolve:
                alternatives = old["alternatives"]
                if stale and intent(current) != intent(value):
                    if current.get("disposition") == "consumed":
                        current, value = value, current
                    alternatives.append(current)
                distinct = {
                    json.dumps(intent(v), sort_keys=True): v
                    for v in alternatives
                    if intent(v) != intent(value)
                }
                alternatives = list(distinct.values())
        seq = db.execute(
            "INSERT INTO changes(action,device,entity,payload) VALUES(?,?,?,?)",
            (action.actionId, owner, action.entityId, payload),
        ).lastrowid
        result = {
            "seq": seq,
            "revision": seq,
            "actionId": action.actionId,
            "deviceId": owner,
            "entityId": action.entityId,
            "value": value,
            "alternatives": alternatives,
        }
        db.execute("UPDATE changes SET result=? WHERE seq=?", (json.dumps(result), seq))
        return result


@app.get("/v1/changes")
def changes(
    after: int = Query(ge=0), owner: str = Depends(device), deviceId: str | None = None
):
    if deviceId is not None and deviceId != owner:
        raise HTTPException(403, "Wrong device")
    with closing(database()) as db:
        rows = db.execute(
            "SELECT result FROM changes WHERE seq>? ORDER BY seq LIMIT 100", (after,)
        )
        return [json.loads(row[0]) for row in rows]


class SummarizeRequest(Record):
    videoTitle: str = Field(max_length=1024)
    channel: str = Field(max_length=256)
    language: Literal["en", "ja"]
    mode: Literal["chunk", "merge"] = "chunk"
    text: str = Field(min_length=1, max_length=32000)
    timestamps: list[Annotated[str, Field(min_length=1, max_length=16)]] = Field(
        default_factory=list, max_length=500
    )


@app.get("/v1/summarize/config")
def summarize_config(_owner: str = Depends(device)):
    try:
        config = llm.load_config()
    except llm.LLMError as exc:
        return {
            "configured": False,
            "provider": None,
            "model": None,
            "promptVersion": llm.PROMPT_VERSION,
            "error": exc.detail,
        }
    if config is None:
        return {
            "configured": False,
            "provider": None,
            "model": None,
            "promptVersion": llm.PROMPT_VERSION,
        }
    return {
        "configured": True,
        "provider": config.provider,
        "model": config.model,
        "promptVersion": llm.PROMPT_VERSION,
    }


@app.post("/v1/summarize")
def summarize_transcript(req: SummarizeRequest, _owner: str = Depends(device)):
    try:
        return llm.summarize(
            video_title=req.videoTitle,
            channel=req.channel,
            language=req.language,
            mode=req.mode,
            text=req.text,
            timestamps=req.timestamps,
        )
    except llm.LLMError as exc:
        raise HTTPException(exc.status, exc.detail) from None
