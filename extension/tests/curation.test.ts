import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { test, expect, beforeEach } from "vitest";
import { validate } from "../src/background/validate";
import { parseTags, validTags } from "../src/domain/tags";
import { execute } from "../src/db/store";
const video = {
  videoId: "abcdefghijk",
  title: "Talk",
  channel: "Channel",
  channelHandle: "@音楽",
  uploadAge: "3 日前",
  durationSec: null,
};
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});
test("private tag edits preserve disposition and rating across backup and restore", async () => {
  const tags = parseTags(" Jazz, ＪＡＺＺ、音楽，,");
  expect(tags).toEqual(["Jazz", "音楽"]);
  const edit = (
    intent: "save" | "less" | { tags: string[] },
    expectedRevision: number,
  ) => ({
    type: "APPLY" as const,
    video,
    intent,
    actionId: crypto.randomUUID(),
    expectedRevision,
  });
  await execute(edit("save", 0));
  await execute(edit("less", 1));
  const q = edit({ tags }, 2);
  expect(() => validate(q, "home")).toThrow();
  expect(validate(q, "page")).toEqual(q);
  expect(() => validate(edit({ tags: ["x", "X"] }, 2), "page")).toThrow();
  expect(validTags(["a".repeat(65)])).toBe(false);
  await execute(q);
  const json = await execute({ type: "EXPORT" });
  globalThis.indexedDB = new IDBFactory();
  await execute({ type: "IMPORT", json });
  const [row] = (await execute({ type: "LIST", saved: true })).items;
  expect(row.video).toEqual(video);
  expect(row.state).toMatchObject({ rating: -1, tags });
  expect((await execute(edit({ tags: [] }, 3))).state).toMatchObject({
    rating: -1,
    tags: [],
  });
});
