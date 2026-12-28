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
