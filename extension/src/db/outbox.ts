import type { IDBPTransaction, StoreNames } from "idb";
import type { Schema } from "./store";
import { entity, prefs, status, type Value } from "../domain/sync";
import type { Settings, State } from "../api";
import type { StoredVideo } from "./backup";
type Tx = IDBPTransaction<Schema, ArrayLike<StoreNames<Schema>>, "readwrite">;
export async function enqueue(tx: Tx, value: Value, resolve = false) {
  const entityId = entity(value);
  const queue = tx.objectStore("outbox");
  const parent = (await queue.index("entity").openCursor(entityId, "prev"))
    ?.value.actionId;
  const base = (await tx.objectStore("heads").get(entityId))?.revision ?? 0;
  await queue.add({
    actionId: crypto.randomUUID(),
    entityId,
    value,
    base,
    parent,
    resolve,
  });
}
export async function queueVideo(
  tx: Tx,
  { firstSeen, lastSeen, source, ...video }: StoredVideo,
  next: State,
  old?: State,
) {
  if (!(await tx.objectStore("sync").get("config"))) return;
  if (JSON.stringify(old?.tags ?? []) !== JSON.stringify(next.tags ?? []))
    await enqueue(tx, { kind: "tags", video, tags: next.tags ?? [] });
  if (old ? old.rating !== next.rating : next.rating !== 0)
    await enqueue(tx, { kind: "rating", video, rating: next.rating });
  if (
    old
      ? old.disposition !== next.disposition ||
        old.pendingSummary !== next.pendingSummary ||
        old.method !== next.method ||
        old.consumedAt !== next.consumedAt
      : next.disposition !== "inbox" || !next.rating
  )
    await enqueue(tx, status(video, next));
}
export async function seed(tx: Tx, settings?: Settings) {
  const videos = tx.objectStore("videos");
  for (const s of await tx.objectStore("states").getAll())
    await queueVideo(tx, (await videos.get(s.videoId))!, s);
  if (settings) {
    for (const key of prefs)
      await enqueue(tx, { kind: "preference", key, value: settings[key] });
    for (const rule of settings.rules ?? [])
      await enqueue(tx, { kind: "rule", rule, removed: false });
  }
}
