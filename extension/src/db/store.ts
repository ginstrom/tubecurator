import type { Action, Change, Config } from "../domain/sync";
import { enqueue, queueVideo, seed } from "./outbox";
import {
  openDB,
  type StoreNames,
  type IDBPObjectStore,
  type DBSchema,
  type IDBPDatabase,
} from "idb";
import { discover } from "../domain/discover";
import type { Observation, Query, Replies, Settings, State } from "../api";
import { encode, decode, ruleKey, type StoredVideo } from "./backup";
import { initial, transition, type Apply } from "../domain/state";

type Write = Extract<Query, { type: "APPLY" | "UNDO" }>;
export interface Schema extends DBSchema {
  sync: { key: string; value: Config };
  heads: { key: string; value: Change };
  outbox: {
    key: number;
    value: Action;
    indexes: { entity: string; action: string };
  };

  consent: { key: string; value: string };
  observations: {
    key: [string, string, string];
    value: Observation;
    indexes: { at: number };
  };
  videos: {
    key: string;
    value: StoredVideo;
    indexes: { channelId: string };
  };
  states: {
    key: string;
    value: State;
    indexes: {
      disposition: string;
      updatedAt: number;
      history: [number, string];
    };
  };
  actions: {
    key: string;
    value: {
      actionId: string;
      videoId: string;
      createdAt: number;
      previous: State;
      result: State;
      intent: Apply["intent"] | "undo";
      targetActionId?: string;
    };
    indexes: { videoId: string; createdAt: number };
  };
  settings: { key: string; value: Settings };
}

export function open() {
  return openDB<Schema>("TubeCurator", 3, {
    upgrade(db, version) {
      if (version < 3) {
        db.createObjectStore("sync");
        db.createObjectStore("heads", { keyPath: "entityId" });
        const outbox = db.createObjectStore("outbox", { autoIncrement: true });
        outbox.createIndex("entity", "entityId");
        outbox.createIndex("action", "actionId", { unique: true });
      }
      if (version < 2) {
        db.createObjectStore("consent");
        db.createObjectStore("observations", {
          keyPath: ["session", "kind", "video.videoId"],
        }).createIndex("at", "at");
      }
      if (version < 1) {
        db.createObjectStore("videos", { keyPath: "videoId" }).createIndex(
          "channelId",
          "channelId",
        );
        const states = db.createObjectStore("states", { keyPath: "videoId" });
        states.createIndex("disposition", "disposition");
        states.createIndex("updatedAt", "updatedAt");
        states.createIndex("history", ["updatedAt", "videoId"]);
        const actions = db.createObjectStore("actions", {
          keyPath: "actionId",
        });
        actions.createIndex("videoId", "videoId");
        actions.createIndex("createdAt", "createdAt");
        db.createObjectStore("settings");
      }
    },
  });
}
export const defaults: Settings = {
  paused: false,
  hideMixes: true,
  hideShorts: true,
  hidePlayables: true,
  revision: 0,
};
async function write(db: IDBPDatabase<Schema>, q: Write) {
  const tx = db.transaction(
    ["videos", "states", "actions", "sync", "heads", "outbox"],
    "readwrite",
  );
  const actions = tx.objectStore("actions");
  const states = tx.objectStore("states");
  const videos = tx.objectStore("videos");
  try {
    const duplicate = await actions.get(q.actionId);
    if (duplicate) return { ok: true, state: duplicate.result };
    const target =
      q.type === "UNDO" ? await actions.get(q.targetActionId) : undefined;
    if (q.type === "UNDO" && !target) throw Error("Unknown action");
    const videoId = q.type === "APPLY" ? q.video.videoId : target!.videoId;
    const previous = (await states.get(videoId)) ?? initial(videoId);
    if (
      previous.revision !==
      (q.type === "APPLY" ? q.expectedRevision : target!.result.revision)
    )
      return { ok: false, state: previous };
    const now = Date.now();
    const result =
      q.type === "APPLY"
        ? transition(previous, q.intent, now)
        : {
            ...target!.previous,
            revision: previous.revision + 1,
            updatedAt: now,
          };
    if (q.type === "APPLY") {
      const prior = await videos.get(videoId);
      await videos.put({
        ...prior,
        ...q.video,
        firstSeen: prior?.firstSeen ?? now,
        lastSeen: now,
        source: "home",
      });
    }
    await states.put(result);
    await queueVideo(tx, (await videos.get(videoId))!, result, previous);
    await actions.add({
      actionId: q.actionId,
      videoId,
      createdAt: now,
      previous,
      result,
      ...(q.type === "APPLY"
        ? { intent: q.intent }
        : { intent: "undo", targetActionId: q.targetActionId }),
    });
    await tx.done;
    return { ok: true, state: result };
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* IndexedDB already aborted the transaction. */
    }
    await tx.done.catch(() => {});
    throw error;
  }
}
export function execute<T extends Query>(q: T): Promise<Replies[T["type"]]>;
export async function execute(q: Query): Promise<Replies[keyof Replies]> {
  const db = await open();
  try {
    switch (q.type) {
      case "RECORDING":
      case "ERASE": {
        const tx = db.transaction(["consent", "observations"], "readwrite");
        const consent = tx.objectStore("consent");
        // Rotate consent so that delayed messages cannot recreate erased rows.
        if (q.type === "RECORDING" && q.enabled)
          await consent.put(crypto.randomUUID(), "home");
        else await consent.clear();
        if (q.type === "ERASE") await tx.objectStore("observations").clear();
        await tx.done;
        return true;
      }
      case "OBSERVE": {
        const tx = db.transaction(["consent", "observations"], "readwrite");
        if ((await tx.objectStore("consent").get("home")) !== q.token)
          return false;
        const events = tx.objectStore("observations");
        const { session, video, kind } = q;
        const at = Date.now();
        await expire(events, at);
        if (!(await events.getKey([session, kind, video.videoId])))
          await events.add({ session, kind, video, at });
        await tx.done;
        return true;
      }
      case "DISCOVER": {
        const tx = db.transaction(
          ["consent", "observations", "videos", "states", "settings"],
          "readwrite",
        );
        const events = tx.objectStore("observations");
        await expire(events, Date.now());
        const [token, rows, videos, states, settings] = await Promise.all([
          tx.objectStore("consent").get("home"),
          events.getAll(),
          tx.objectStore("videos").getAll(),
          tx.objectStore("states").getAll(),
          tx.objectStore("settings").get("preferences"),
          tx.done,
        ]);
        const rules = settings?.rules ?? [];
        return {
          enabled: !!token,
          ...discover(rows, videos, states, rules),
          signals: {
            videos: videos.map(({ firstSeen, lastSeen, source, ...v }) => v),
            states,
            rules,
          },
        };
      }
      case "APPLY":
      case "UNDO":
        return await write(db, q);
      case "EXPORT": {
        const tx = db.transaction(["videos", "states", "settings"]);
        const [videos, states, settings] = await Promise.all([
          tx.objectStore("videos").getAll(),
          tx.objectStore("states").getAll(),
          tx.objectStore("settings").get("preferences"),
          tx.done,
        ]);
        return encode(videos, states, { ...defaults, ...settings });
      }
      case "PREVIEW":
      case "IMPORT": {
        const { videos, states, settings, preview } = decode(q.json);
        const stores = [
          "videos",
          "states",
          "settings",
          "actions",
          "sync",
          "heads",
          "outbox",
        ] as const;
        const tx =
          q.type === "IMPORT"
            ? db.transaction(stores, "readwrite")
            : db.transaction(stores, "readonly");
        try {
          const counts = await Promise.all(
            stores.slice(0, 4).map((name) => tx.objectStore(name).count()),
          );
          const empty = counts.every((n) => n === 0);
          if (tx.mode === "readwrite") {
            if (!empty)
              throw Error("Restore needs an empty TubeCurator profile.");
            for (const video of videos)
              await tx.objectStore("videos").add(video);
            for (const state of states)
              await tx.objectStore("states").add(state);
            await tx.objectStore("settings").add(settings, "preferences");
            if (await tx.objectStore("sync").get("config"))
              await seed(tx, settings);
          }
          await tx.done;
          return { ...preview, empty };
        } catch (error) {
          try {
            tx.abort();
          } catch {
            /* Already aborted. */
          }
          await tx.done.catch(() => {});
          throw error;
        }
      }
      case "RULE":
      case "SET": {
        const tx = db.transaction(
          ["settings", "sync", "heads", "outbox"],
          "readwrite",
        );
        const old = {
          ...defaults,
          ...(await tx.objectStore("settings").get("preferences")),
        };
        const settings = { ...old, revision: old.revision + 1 };
        if (q.type === "RULE") {
          const key = ruleKey(q.rule);
          const rules = old.rules ?? [];
          const exists = rules.some((rule) => ruleKey(rule) === key);
          if (exists !== q.remove) return old;
          settings.rules = q.remove
            ? rules.filter((rule) => ruleKey(rule) !== key)
            : [...rules, q.rule];
        } else settings[q.key] = q.value;
        if (await tx.objectStore("sync").get("config"))
          await enqueue(
            tx,
            q.type === "RULE"
              ? { kind: "rule", rule: q.rule, removed: q.remove }
              : { kind: "preference", key: q.key, value: q.value },
          );
        await Promise.all([
          tx.objectStore("settings").put(settings, "preferences"),
          tx.done,
        ]);
        return settings;
      }
      case "LOOKUP": {
        const tx = db.transaction(["states", "settings", "consent"]);
        const states: Record<string, State> = {};
        const rows = await Promise.all(
          q.ids.map((id) => tx.objectStore("states").get(id)),
        );
        for (const state of rows) if (state) states[state.videoId] = state;
        const settings = {
          ...defaults,
          ...(await tx.objectStore("settings").get("preferences")),
        };
        return {
          states,
          settings,
          token: await tx.objectStore("consent").get("home"),
        };
      }
      case "LIST": {
        const tx = db.transaction(["states", "videos"]);
        const range = q.cursor
          ? IDBKeyRange.upperBound(JSON.parse(q.cursor), true)
          : undefined;
        let cursor = await tx
          .objectStore("states")
          .index("history")
          .openCursor(range, "prev");
        const items: Replies["LIST"]["items"] = [];
        while (cursor) {
          const state = cursor.value;
          if (
            q.saved
              ? state.disposition === "saved"
              : state.disposition === "consumed" ||
                state.disposition === "dismissed"
          ) {
            const video = await tx.objectStore("videos").get(state.videoId);
            if (video) {
              const { firstSeen, lastSeen, source, ...metadata } = video;
              items.push({ state, video: metadata });
            }
          }
          if (items.length === 50)
            return { items, cursor: JSON.stringify(cursor.key) };
          cursor = await cursor.continue();
        }
        return { items };
      }
    }
  } finally {
    db.close();
  }
}

async function expire(
  events: IDBPObjectStore<
    Schema,
    ArrayLike<StoreNames<Schema>>,
    "observations",
    "readwrite"
  >,
  now: number,
) {
  const expired = IDBKeyRange.upperBound(now - 30 * 86400000);
  let cursor = await events.index("at").openCursor(expired);
  while (cursor) {
    await cursor.delete();
    cursor = await cursor.continue();
  }
}

export async function prune() {
  const db = await open();
  try {
    const tx = db.transaction("observations", "readwrite");
    await expire(tx.store, Date.now());
    await tx.done;
  } finally {
    db.close();
  }
}
