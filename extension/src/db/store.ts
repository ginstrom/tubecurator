import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { Query, Replies, Settings, State, Video } from "../api";
import { initial, transition, type Apply } from "../domain/state";

type Write = Extract<Query, { type: "APPLY" | "UNDO" }>;
interface Schema extends DBSchema {
  videos: {
    key: string;
    value: Video & { firstSeen: number; lastSeen: number; source: "home" };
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

function open() {
  return openDB<Schema>("TubeCurator", 1, {
    upgrade(db, version) {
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
const defaults: Settings = {
  paused: false,
  hideMixes: true,
  hideShorts: true,
  hidePlayables: true,
  revision: 0,
};
async function write(db: IDBPDatabase<Schema>, q: Write) {
  const tx = db.transaction(["videos", "states", "actions"], "readwrite");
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
      case "APPLY":
      case "UNDO":
        return await write(db, q);
      case "SET": {
        const tx = db.transaction("settings", "readwrite");
        const old = { ...defaults, ...(await tx.store.get("preferences")) };
        const settings = {
          ...old,
          [q.key]: q.value,
          revision: old.revision + 1,
        };
        await Promise.all([tx.store.put(settings, "preferences"), tx.done]);
        return settings;
      }
      case "LOOKUP": {
        const tx = db.transaction(["states", "settings"]);
        const states: Record<string, State> = {};
        const rows = await Promise.all(
          q.ids.map((id) => tx.objectStore("states").get(id)),
        );
        for (const state of rows) if (state) states[state.videoId] = state;
        const settings = {
          ...defaults,
          ...(await tx.objectStore("settings").get("preferences")),
        };
        return { states, settings };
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
          if (state.disposition !== "inbox") {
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
