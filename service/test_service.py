import json
import os
import socket
import subprocess
import threading
import time
import uuid
from pathlib import Path

import pytest
import uvicorn
from fastapi.testclient import TestClient

from main import app


@pytest.fixture(autouse=True)
def library(monkeypatch, tmp_path):
    monkeypatch.setenv("TC_DATABASE", str(tmp_path / "test.sqlite"))
    monkeypatch.setenv(
        "TC_DEVICES", json.dumps({name: name * 32 for name in ["mac", "pc"]})
    )


def test_auth_replay_and_revocation(monkeypatch):
    client = TestClient(app)
    headers = {"Authorization": "Bearer " + "mac" * 32}
    action = {
        "deviceId": "mac",
        "entityId": "preference:paused",
        "base": 0,
        "actionId": str(uuid.uuid4()),
        "value": {"kind": "preference", "key": "paused", "value": True},
    }
    assert client.post("/v1/actions", json=action).status_code == 401

    def post(data):
        return client.post("/v1/actions", headers=headers, json=data)

    assert post(dict(action, deviceId="pc")).status_code == 403
    assert post(dict(action, entityId="preference:hideMixes")).status_code == 422
    first = post(action)
    assert first.status_code == 200
    assert post(action).json() == first.json()
    assert post(dict(action, base=1)).status_code == 409
    assert client.get("/v1/changes?after=0", headers=headers).json() == [first.json()]
    monkeypatch.setenv("TC_DEVICES", "{}")
    assert client.get("/v1/changes?after=0", headers=headers).status_code == 401


def test_llm_config_and_providers(monkeypatch):
    import llm

    client = TestClient(app)
    headers = {"Authorization": "Bearer " + "mac" * 32}

    # Auth required
    assert client.get("/v1/summarize/config").status_code == 401
    assert (
        client.post(
            "/v1/summarize",
            json={
                "videoTitle": "T",
                "channel": "C",
                "language": "en",
                "mode": "chunk",
                "text": "Hello world.",
            },
        ).status_code
        == 401
    )

    # Unconfigured by default
    monkeypatch.delenv("TC_LLM_PROVIDER", raising=False)
    monkeypatch.delenv("TC_LLM_API_KEY", raising=False)
    monkeypatch.delenv("TC_LLM_MODEL", raising=False)
    monkeypatch.delenv("TC_LLM_BASE_URL", raising=False)
    cfg = client.get("/v1/summarize/config", headers=headers)
    assert cfg.status_code == 200
    assert cfg.json()["configured"] is False
    assert (
        client.post(
            "/v1/summarize",
            headers=headers,
            json={
                "videoTitle": "T",
                "channel": "C",
                "language": "en",
                "mode": "chunk",
                "text": "Hello world.",
            },
        ).status_code
        == 503
    )

    model_output = json.dumps(
        {
            "thesis": "Main thesis here.",
            "claims": ["Claim 1"],
            "evidence": ["Study found 50%"],
            "uncertainty": ["Small sample"],
            "segments": [
                {"time": "00:13", "note": "Valid timestamp"},
                {"time": "99:99", "note": "Hallucinated timestamp"},
            ],
        }
    )

    provider_cases = [
        (
            "openai",
            "sk-secret-openai",
            "gpt-4o-mini",
            "",
            lambda _u, _p, _h, _t: {
                "choices": [{"message": {"content": model_output}}]
            },
        ),
        (
            "anthropic",
            "sk-ant-secret",
            "claude-3-5-haiku-latest",
            "",
            lambda _u, _p, _h, _t: {
                "content": [{"type": "text", "text": f"```json\n{model_output}\n```"}]
            },
        ),
        (
            "gemini",
            "AIza-secret-gemini",
            "gemini-2.0-flash",
            "",
            lambda _u, _p, _h, _t: {
                "candidates": [{"content": {"parts": [{"text": model_output}]}}]
            },
        ),
        (
            "openai-compatible",
            "",
            "llama3.2",
            "http://127.0.0.1:11434/v1",
            lambda _u, _p, _h, _t: {
                "choices": [{"message": {"content": model_output}}]
            },
        ),
    ]

    for provider, key, model_name, base_url, responder in provider_cases:
        monkeypatch.setenv("TC_LLM_PROVIDER", provider)
        if key:
            monkeypatch.setenv("TC_LLM_API_KEY", key)
        else:
            monkeypatch.delenv("TC_LLM_API_KEY", raising=False)
        monkeypatch.setenv("TC_LLM_MODEL", model_name)
        if base_url:
            monkeypatch.setenv("TC_LLM_BASE_URL", base_url)
        else:
            monkeypatch.delenv("TC_LLM_BASE_URL", raising=False)

        seen = {}

        def fake_post(url, payload, req_headers, timeout, _resp=responder, _seen=seen):
            _seen["url"] = url
            _seen["payload"] = payload
            _seen["headers"] = req_headers
            return _resp(url, payload, req_headers, timeout)

        monkeypatch.setattr(llm, "_post_json", fake_post)

        c = client.get("/v1/summarize/config", headers=headers).json()
        assert c["configured"] is True
        assert c["provider"] == provider
        assert c["model"] == model_name
        assert key not in json.dumps(c) or not key

        resp = client.post(
            "/v1/summarize",
            headers=headers,
            json={
                "videoTitle": "Podcast Ep 1",
                "channel": "Host",
                "language": "ja",
                "mode": "chunk",
                "text": "[00:13] 日本語の研究結果です。",
                "timestamps": ["00:13"],
            },
        )
        assert resp.status_code == 200
        body = resp.json()
        assert body["provider"] == provider
        assert body["model"] == model_name
        assert body["thesis"] == "Main thesis here."
        assert body["segments"] == [
            {"time": "00:13", "note": "Valid timestamp"},
            {"time": None, "note": "Hallucinated timestamp"},
        ]
        # Verify transcript is framed as untrusted data and no tools are passed
        serialized = json.dumps(seen["payload"], ensure_ascii=False)
        assert "<transcript>" in serialized
        assert "tools" not in seen["payload"]
        if provider == "gemini":
            assert key not in seen["url"]
            assert seen["headers"].get("x-goog-api-key") == key


@pytest.mark.parametrize(
    "firefox",
    [
        False,
        pytest.param(
            True,
            marks=pytest.mark.skipif(
                not os.getenv("TC_FIREFOX"),
                reason="set TC_FIREFOX=1 for HTTPS browser tests",
            ),
        ),
    ],
)
def test_extension(tmp_path, firefox):
    tls = {}
    command = [
        "npm.cmd" if os.name == "nt" else "npm",
        "test",
        "--",
        "tests/sync.test.ts",
    ]
    if firefox:
        key, cert = tmp_path / "key.pem", tmp_path / "cert.pem"
        result = subprocess.run(
            [
                "openssl",
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-keyout",
                key,
                "-out",
                cert,
                "-days",
                "1",
                "-subj",
                "/CN=127.0.0.1",
                "-addext",
                "subjectAltName=IP:127.0.0.1",
            ],
            capture_output=True,
            check=False,
        )
        print(
            "openssl exit",
            result.returncode,
            result.stderr.decode() if result.returncode else "",
        )
        result.check_returncode()
        tls = {"ssl_keyfile": str(key), "ssl_certfile": str(cert)}
        command = ["node", "tests/firefox-sync.mjs"]
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config(app, log_level="warning", **tls))
        thread = threading.Thread(
            target=server.run, kwargs={"sockets": [sock]}, daemon=True
        )
        thread.start()
        try:
            for _ in range(100):
                if server.started:
                    break
                time.sleep(0.05)
            assert server.started
            run = subprocess.run(
                command,
                check=False,
                cwd=Path(__file__).resolve().parents[1] / "extension",
                env=dict(os.environ, TC_TEST_PORT=str(sock.getsockname()[1])),
                timeout=60,
            )
            print("exit", run.returncode)
            assert run.returncode == 0
        finally:
            server.should_exit = True
            thread.join(5)
