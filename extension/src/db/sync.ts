import type { IDBPTransaction, StoreNames } from "idb";
import { open, defaults, type Schema } from "./store";
import { enqueue, seed } from "./outbox";
import { initial } from "../domain/state";
import { ruleKey } from "./backup";
import {
  checkPage,
  originOf,
  permissions,
  type Action,
  type Change,
  type Config,
  type Value,
} from "../domain/sync";

const stores = [
  "sync",
  "outbox",
  "heads",
  "states",
  "videos",
  "settings",
] as const;
type Tx = IDBPTransaction<Schema, ArrayLike<StoreNames<Schema>>, "readwrite">;
async function write<T>(fn: (tx: Tx) => Promise<T>) {
  const db = await open();
  const tx = db.transaction(stores, "readwrite");
  try {
    const value = await fn(tx);
    await tx.done;
    return value;
  } catch (error) {
    try {
      tx.abort();
    } catch {}
    await tx.done.catch(() => {});
    throw error;
  } finally {
    db.close();
  }
}
export async function configure(
  origin: string,
  deviceId: string,
  token: string,
) {
  origin = originOf(origin);
  if (!/^[\w-]{1,64}$/.test(deviceId) || !/^\S{32,512}$/.test(token))
    throw Error("Check the device ID and token.");
  return write(async (tx) => {
    const sync = tx.objectStore("sync");
    const prior = await sync.get("config");
    if (prior && (prior.origin !== origin || prior.deviceId !== deviceId))
      throw Error("Disconnect before switching accounts.");
    await sync.put(
      {
        origin,
        deviceId,
        token,
        cursor: prior?.cursor ?? 0,
        session: crypto.randomUUID(),
      },
      "config",
    );
    if (!prior)
      await seed(tx, await tx.objectStore("settings").get("preferences"));
  });
}
export async function disconnect() {
  return write(async (tx) => {
    for (const name of ["sync", "heads", "outbox"] as const)
      await tx.objectStore(name).clear();
  });
}
export async function syncConnection() {
  const db = await open();
  try {
    const config = await db.get("sync", "config");
    return config
      ? { origin: config.origin, deviceId: config.deviceId, token: config.token }
      : null;
  } finally {
    db.close();
  }
}
export async function syncInfo() {
  const db = await open();
  try {
    const tx = db.transaction(["sync", "heads", "outbox"]);
    const config = await tx.objectStore("sync").get("config");
    const conflicts = (await tx.objectStore("heads").getAll()).filter(
      (c) => c.alternatives.length,
    );
    return {
      origin: config?.origin,
      lastSuccess: config?.lastSuccess,
      failed: config?.failed,
      deviceId: config?.deviceId,
      pending: await tx.objectStore("outbox").count(),
      conflicts,
    };
  } finally {
    db.close();
  }
}
export async function resolveConflict(change: Change, index: number) {
  await write(async (tx) => {
    const head = await tx.objectStore("heads").get(change.entityId);
    if (
      !head ||
      head.revision !== change.revision ||
      (await tx.objectStore("outbox").index("entity").count(change.entityId))
    )
      throw Error("Sync before reviewing this change.");
    await enqueue(tx, [head.value, ...head.alternatives][index], true);
  });
}
async function apply(tx: Tx, v: Value) {
  if (v.kind === "preference" || v.kind === "rule") {
    const store = tx.objectStore("settings");
    const settings = { ...defaults, ...(await store.get("preferences")) };
    if (v.kind === "preference") settings[v.key] = v.value;
    else {
      settings.rules = (settings.rules ?? []).filter(
        (r) => ruleKey(r) !== ruleKey(v.rule),
      );
      if (!v.removed) settings.rules.push(v.rule);
    }
    settings.revision++;
    await store.put(settings, "preferences");
    return;
  }
  const { video, kind, ...values } = v;
  const id = video.videoId,
    now = Date.now();
  const videos = tx.objectStore("videos"),
    states = tx.objectStore("states");
  const prior = await videos.get(id);
  const old = (await states.get(id)) ?? initial(id);
  await videos.put({
    ...prior,
    ...video,
    firstSeen: prior?.firstSeen ?? now,
    lastSeen: now,
    source: "home",
  });
  if (
    Object.entries(values).some(([k, val]) =>
      k === "tags"
        ? JSON.stringify(old.tags ?? []) !== JSON.stringify(val)
        : old[k as keyof typeof old] !== val,
    ) ||
    !old.revision
  )
    await states.put({
      ...old,
      ...values,
      revision: old.revision + 1,
      updatedAt: now,
    });
}
export async function commitPage(config: Config, page: Change[]) {
  checkPage(page, config.cursor);
  return write(async (tx) => {
    const sync = tx.objectStore("sync");
    const current = await sync.get("config");
    if (current?.session !== config.session || current.cursor !== config.cursor)
      throw Error("Sync session changed.");
    const queue = tx.objectStore("outbox");
    for (const change of page) {
      await tx.objectStore("heads").put(change);
      if (change.deviceId === config.deviceId) {
        const ack = await queue.index("action").getKey(change.actionId);
        if (ack !== undefined) {
          if ((await queue.get(ack))?.entityId !== change.entityId)
            throw Error("Unexpected action receipt.");
          await queue.delete(ack);
        }
      }
      // Pending local edits remain visible until their own canonical event arrives.
      if (!(await queue.index("entity").count(change.entityId)))
        await apply(tx, change.value);
      current.cursor = change.seq;
    }
    await sync.put(current, "config");
    return current;
  });
}
export async function exchange(config: Config, path: string, action?: Action) {
  if (!(await browser.permissions.contains(permissions(config.origin))))
    throw Error("Allow sync access in the dashboard.");
  const response = await fetch(config.origin + "/v1/" + path, {
    method: action ? "POST" : "GET",
    body: action
      ? JSON.stringify({ ...action, deviceId: config.deviceId })
      : undefined,
    headers: {
      Authorization: "Bearer " + config.token,
      "Content-Type": "application/json",
    },
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw Error(
      "Sync failed (" +
        response.status +
        "). Check the service and device token.",
    );
  return response.json();
}
export async function synchronize(request = exchange, changed = () => {}) {
  const db = await open();
  try {
    const start = await db.get("sync", "config");
    if (!start) return;
    let config: Config = start;
    async function pull() {
      while (true) {
        const page: Change[] = await request(
          config,
          "changes?after=" + config.cursor + "&deviceId=" + config.deviceId,
        );
        config = await commitPage(config, page);
        if (page.length) changed();
        if (page.length < 100) return;
      }
    }
    let failed = true;
    try {
      await pull();
      const queue = await db.getAll("outbox");
      for (const action of queue) {
        if ((await db.get("sync", "config"))?.session !== start.session) return;
        const receipt = await request(config, "actions", action);
        if (
          receipt?.actionId !== action.actionId ||
          receipt.entityId !== action.entityId ||
          receipt.deviceId !== config.deviceId
        )
          throw Error("Unexpected action receipt.");
      }
      if (queue.length) {
        await pull();
        if (
          (await db.getKeyFromIndex(
            "outbox",
            "action",
            queue[queue.length - 1].actionId,
          )) !== undefined
        )
          throw Error("The server didn’t confirm the queued changes.");
      }
      failed = false;
    } finally {
      const tx = db.transaction("sync", "readwrite");
      const current = await tx.store.get("config");
      if (current?.session === start.session) {
        await tx.store.put(
          {
            ...current,
            failed,
            lastSuccess: failed ? current.lastSuccess : Date.now(),
          },
          "config",
        );
      }
      await tx.done;
    }
  } finally {
    db.close();
  }
}
