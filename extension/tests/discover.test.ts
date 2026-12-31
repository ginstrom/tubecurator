import "fake-indexeddb/auto";
import { deleteDB, openDB } from "idb";
import { beforeEach, test, expect, vi } from "vitest";
import { execute, prune } from "../src/db/store";
import { validate } from "../src/background/validate";
import { shortlist } from "../src/domain/discover";
import type { PickItem } from "../src/api";

beforeEach(() => deleteDB("TubeCurator"));
const video = {
  videoId: "abcdefghijk",
  title: "東京",
  channel: "TV",
  durationSec: null,
};
const event = {
  type: "OBSERVE",
  kind: "visible",
  video,
  session: crypto.randomUUID(),
  token: crypto.randomUUID(),
} as const;
const read = () => execute({ type: "DISCOVER" });
async function enable() {
  await execute({ type: "RECORDING", enabled: true });
  const { token } = await execute({ type: "LOOKUP", ids: [] });
  return { ...event, token: token! };
}
test("only dashboard controls recording and only Home or demo can report observations", () => {
  for (const type of ["DISCOVER", "ERASE", "RECORDING"]) {
    const q = type === "RECORDING" ? { type, enabled: true } : { type };
    expect(validate(q, "page")).toEqual(q);
    expect(() => validate(q, "home")).toThrow();
  }
  expect(validate(event, "home")).toEqual(event);
  expect(() => validate(event, "page")).toThrow();
  expect(() => validate({ ...event, at: 1 }, "home")).toThrow();
  expect(() => validate({ ...event, kind: "skipped" }, "home")).toThrow();
});
test("upgrade preserves preferences without opting in", async () => {
  const db = await openDB("TubeCurator", 1, {
    upgrade(db) {
      for (const name of ["settings", "videos", "states", "actions"])
        db.createObjectStore(name);
    },
  });
  await db.put("settings", { paused: true }, "preferences");
  db.close();
  expect((await execute({ type: "LOOKUP", ids: [] })).settings.paused).toBe(
    true,
  );
  expect((await read()).enabled).toBe(false);
});
test("consent, duplicate cards, filtered counts, retention and deletion stay separate from backups", async () => {
  expect(await execute(event)).toBe(false);
  const q = await enable();
  await Promise.all([execute(q), execute(q)]);
  await execute({ ...q, kind: "filtered" });
  await execute({ ...q, session: crypto.randomUUID() });
  expect(await read()).toMatchObject({
    visible: 2,
    filtered: 1,
    items: [{ video }],
  });
  const json = await execute({ type: "EXPORT" });
  for (const value of [q.session, q.token, video.videoId])
    expect(json).not.toContain(value);
  await execute({ type: "RECORDING", enabled: false });
  expect(await execute(q)).toBe(false);
  expect((await read()).visible).toBe(2);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 30 * 86400000);
  try {
    await prune();
    expect((await read()).visible).toBe(0);
  } finally {
    clock.mockRestore();
  }
  const next = await enable();
  await execute(next);
  await execute({ type: "ERASE" });
  await enable();
  expect(await execute(next)).toBe(false);
  expect(await read()).toMatchObject({ visible: 0, filtered: 0, items: [] });
});
test("filtered-only cards, current rules and saved videos never enter picks", async () => {
  const q = await enable();
  await execute({ ...q, kind: "filtered" });
  expect((await read()).items).toEqual([]);
  await execute(q);
  const rule = { kind: "title", value: "東京" } as const;
  await execute({ type: "RULE", rule, remove: false });
  expect((await read()).items).toEqual([]);
  await execute({ type: "RULE", rule, remove: true });
  expect((await read()).items).toHaveLength(1);
  await execute({
    type: "APPLY",
    video,
    intent: "save",
    actionId: crypto.randomUUID(),
    expectedRevision: 0,
  });
  expect((await read()).items).toEqual([]);
});
test("reserve unfamiliar creators and cap repeats before relaxing for small pools", () => {
  const items: PickItem[] = Array.from({ length: 20 }, (_, i) => ({
    video: { ...video, channel: i < 6 ? "A" : String(i) },
    revision: 0,
    at: 20 - i,
    unfamiliar: i >= 18,
    likedChannel: i < 6,
    rating: 0,
  }));
  const list = shortlist(items);
  expect(list).toHaveLength(12);
  expect(list.slice(0, 2)).toEqual(items.slice(18));
  expect(list.filter((i) => i.video.channel === "A")).toHaveLength(2);
  expect(shortlist(items.slice(0, 5))).toHaveLength(5);
});

test("ratings explain the order without changing the chronological list", async () => {
  const q = await enable();
  const other = { ...video, videoId: "tcPodcast01", channel: "Other" };
  const third = { ...video, videoId: "tcPodcast02" };
  await execute(q);
  await execute({ ...q, video: other });
  await execute({ ...q, video: third });
  for (const [item, intent] of [
    [video, "more"],
    [other, "less"],
  ] as const) {
    await execute({
      type: "APPLY",
      actionId: crypto.randomUUID(),
      expectedRevision: 0,
      video: item,
      intent,
    });
  }
  const { items } = await read();
  const original = items.slice();
  expect(shortlist(items)).toMatchObject([
    { video, rating: 1, unfamiliar: false },
    { video: third, likedChannel: true, unfamiliar: false },
    { video: other, rating: -1, unfamiliar: false },
  ]);
  expect(items).toEqual(original);
});
