import "fake-indexeddb/auto";
import { expect, test } from "vitest";
import { execute } from "../src/db/store";
import { validate, classify } from "../src/background/validate";
import type { Video } from "../src/api";

function apply(videoId: string) {
  const video: Video = {
    videoId,
    title: "日本語",
    channel: "Podcast",
    durationSec: null,
  };
  return {
    type: "APPLY",
    intent: "summarized",
    expectedRevision: 0,
    video,
    actionId: crypto.randomUUID(),
  } as const;
}
test("only recognized callers may use their subset of the API", () => {
  const root = "moz-extension://test-id/";
  expect(classify("https://music.youtube.com/", root)).toBeUndefined();
  expect(
    classify("https://www.youtube.com.example.com/", root),
  ).toBeUndefined();
  expect(classify(root + "dashboard.html#settings", root)).toBe("page");
  expect(classify("https://www.youtube.com/watch?v=abc", root)).toBe("home");
  for (const query of [
    { type: "LIST" },
    { type: "SET", key: "paused", value: true },
    { type: "LOOKUP", ids: Array(101).fill("abcdefghijk") },
    { type: "LOOKUP", ids: ["../"] },
    { ...apply("abcdefghijk"), url: "https://example.org" },
    { ...apply("abcdefghijk"), expectedRevision: -1 },
    { ...apply("abcdefghijk"), actionId: "bad" },
    { ...apply("abcdefghijk"), intent: "rate" },
  ])
    expect(() => validate(query, "home")).toThrow();
  expect(validate(apply("abcdefghijk"), "home").type).toBe("APPLY");
});

test("one writer wins, replay returns original receipt, stale undo preserves newer state", async () => {
  const first = apply("abcdefghijk");
  const receipt = await execute(first);
  expect(receipt).toMatchObject({
    ok: true,
    state: {
      revision: 1,
      rating: 0,
      method: "summarized",
      consumedAt: expect.any(Number),
    },
  });
  const undo = {
    type: "UNDO",
    targetActionId: first.actionId,
    actionId: crypto.randomUUID(),
  } as const;
  expect(await execute(undo)).toMatchObject({
    ok: true,
    state: {
      revision: 2,
      method: null,
      consumedAt: null,
      disposition: "inbox",
    },
  });
  const results = await Promise.all(
    ["watched", "dismiss"].map((intent) =>
      execute({
        ...apply("abcdefghijk"),
        intent: intent as "watched" | "dismiss",
        expectedRevision: 2,
      }),
    ),
  );
  expect(results.filter((result) => result.ok)).toHaveLength(1);
  expect(results[0].state).toEqual(results[1].state);
  expect(await execute({ ...undo, actionId: crypto.randomUUID() })).toEqual({
    ok: false,
    state: results[0].state,
  });
  expect(await execute(first)).toEqual(receipt);
  const lookup = await execute({
    type: "LOOKUP",
    ids: ["abcdefghijk", "00000000000"],
  });
  expect(lookup.states).toEqual({ abcdefghijk: results[0].state });
});
test("settings persist independently and history pages exclude restored items", async () => {
  const settings = await execute({ type: "SET", key: "paused", value: true });
  expect(settings).toMatchObject({
    paused: true,
    hideMixes: true,
    hidePlayables: true,
    revision: 1,
  });
  expect((await execute({ type: "LOOKUP", ids: [] })).settings).toEqual(
    settings,
  );
  for (let i = 0; i < 55; i++)
    await execute(apply(String(i + 1).padStart(11, "0")));
  await execute({
    ...apply("00000000001"),
    intent: "restore",
    expectedRevision: 1,
  });
  const first = await execute({ type: "LIST" });
  expect(first.cursor).toBeTruthy();
  const last = await execute({ type: "LIST", cursor: first.cursor });
  const ids = new Set(
    [...first.items, ...last.items].map((row) => row.video.videoId),
  );
  expect(ids.has("00000000001")).toBe(false);
  expect([...ids].filter((id) => id.startsWith("000"))).toHaveLength(54);
});

test("an aborted action rolls back state and permits a retry", async () => {
  const request = apply("retry000001");
  const original = IDBObjectStore.prototype.add;
  try {
    IDBObjectStore.prototype.add = function () {
      throw new DOMException("Full", "QuotaExceededError");
    };
    await expect(execute(request)).rejects.toThrow("Full");
  } finally {
    IDBObjectStore.prototype.add = original;
  }
  expect(
    (await execute({ type: "LOOKUP", ids: [request.video.videoId] })).states,
  ).toEqual({});
  expect(await execute(request)).toMatchObject({
    ok: true,
    state: { revision: 1 },
  });
});

test("only dashboard can queue for summary or list Saved", () => {
  const save = { ...apply("saved123456"), intent: "save" };
  expect(validate(save, "home")).toEqual(save);
  for (const query of [
    { ...save, intent: "queue" },
    { type: "LIST", saved: true },
  ]) {
    expect(validate(query, "page")).toEqual(query);
    for (const caller of ["home", "demo", "popup"] as const)
      expect(() => validate(query, caller)).toThrow();
  }
  expect(() => validate({ type: "LIST", saved: "yes" }, "page")).toThrow();
});

test("Saved and History are disjoint across cursor pages", async () => {
  const ids = Array.from(
    { length: 51 },
    (_, i) => "saved" + String(i).padStart(6, "0"),
  );
  for (const id of ids) await execute({ ...apply(id), intent: "save" });
  await execute(apply("history1234"));
  const first = await execute({ type: "LIST", saved: true });
  expect(first.items).toHaveLength(50);
  expect(first.cursor).toBeTruthy();
  const last = await execute({
    type: "LIST",
    saved: true,
    cursor: first.cursor,
  });
  expect(
    [...first.items, ...last.items].map((r) => r.video.videoId).sort(),
  ).toEqual(ids);
  const history = await execute({ type: "LIST" });
  expect(history.items.some((r) => r.state.disposition === "saved")).toBe(
    false,
  );
  expect(await execute({ type: "LIST", saved: false })).toEqual(history);
});

test("rating actions require explicit choices from Home, demo or dashboard", () => {
  for (const intent of ["more", "less", "clearRating"]) {
    const request = { ...apply("rating00001"), intent };
    for (const caller of ["home", "demo", "page"] as const)
      expect(validate(request, caller)).toEqual(request);
    expect(() => validate(request, "popup")).toThrow();
    expect(() => validate({ ...request, rating: 2 }, "page")).toThrow();
  }
});

test("ratings preserve pending and completed episodes across replay, conflict, undo and restore", async () => {
  const id = "rating00002";
  const queued = await execute({ ...apply(id), intent: "queue" });
  const more = { ...apply(id), intent: "more", expectedRevision: 1 } as const;
  const rated = await execute(more);
  expect(rated.state).toEqual({
    ...queued.state,
    revision: 2,
    rating: 1,
    updatedAt: expect.any(Number),
  });
  const completed = await execute({ ...apply(id), expectedRevision: 2 });
  expect(completed.state).toMatchObject({
    rating: 1,
    pendingSummary: false,
    method: "summarized",
  });
  expect(await execute(more)).toEqual(rated);
  const less = { ...apply(id), intent: "less", expectedRevision: 2 } as const;
  expect(await execute(less)).toEqual({ ok: false, state: completed.state });
  const changed = await execute({ ...less, expectedRevision: 3 });
  expect(changed.state).toEqual({
    ...completed.state,
    revision: 4,
    rating: -1,
    updatedAt: expect.any(Number),
  });
  const undo = await execute({
    type: "UNDO",
    actionId: crypto.randomUUID(),
    targetActionId: less.actionId,
  });
  expect(undo.state).toMatchObject({
    rating: 1,
    method: "summarized",
    consumedAt: completed.state.consumedAt,
  });
  const restored = await execute({
    ...apply(id),
    intent: "restore",
    expectedRevision: 5,
  });
  expect(restored.state).toMatchObject({
    rating: 1,
    disposition: "inbox",
    method: null,
  });
  const cleared = await execute({
    ...apply(id),
    intent: "clearRating",
    expectedRevision: 6,
  });
  expect(cleared.state).toMatchObject({
    rating: 0,
    disposition: "inbox",
    revision: 7,
  });
});
