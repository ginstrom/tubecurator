import "fake-indexeddb/auto";
import type { Apply } from "../src/domain/state";
import { deleteDB } from "idb";
import { beforeEach, expect, test } from "vitest";
import { execute } from "../src/db/store";
import { attachSummaries, decode } from "../src/db/backup";
import {
  importSummaries,
  listSummaries,
  removeSummary,
} from "../src/db/summaries";
import { classify, validate } from "../src/background/validate";

const edit = {
  type: "RULE",
  rule: { kind: "title", value: "音楽 Mix" },
  remove: false,
} as const;
const video = {
  videoId: "abcdefghijk",
  title: "音楽 <img>",
  channel: "放送",
  durationSec: null,
};
const snapshot = () => execute({ type: "EXPORT" });
const restore = (json: string) => execute({ type: "IMPORT", json });
const preview = (json: string) => execute({ type: "PREVIEW", json });
const clear = () => deleteDB("TubeCurator");
beforeEach(clear);
async function sample() {
  await execute({
    type: "APPLY",
    actionId: crypto.randomUUID(),
    expectedRevision: 0,
    video,
    intent: "summarized",
  });
  await execute({ type: "SET", key: "hideShorts", value: false });
  await execute(edit);
  const json = await snapshot();
  await clear();
  return json;
}

test("only the dashboard handles snapshots and deletes rules", () => {
  const root = "moz-extension://test/";
  for (const query of [
    { type: "EXPORT" },
    { type: "PREVIEW", json: "{}" },
    { type: "IMPORT", json: "{}" },
    { ...edit, remove: true },
  ]) {
    for (const url of [
      "https://www.youtube.com/",
      root + "demo.html",
      root + "popup.html",
    ])
      expect(() => validate(query, classify(url, root))).toThrow();
    expect(
      validate(query, classify(root + "dashboard.html#backup", root)),
    ).toEqual(query);
  }
  expect(validate(edit, "home")).toEqual(edit);
  for (const rule of [
    { kind: "title", value: " " },
    { kind: "title", value: "x".repeat(201) },
    { kind: "channel", value: "@channel" },
    { kind: "playlist", value: "/url" },
    { ...edit.rule, extra: true },
  ])
    expect(() => validate({ ...edit, rule }, "home")).toThrow();
});
test("rule edits are incremental, normalized, and idempotent", async () => {
  const first = await execute(edit);
  expect(
    await execute({ ...edit, rule: { kind: "title", value: "音楽 ＭＩＸ" } }),
  ).toEqual(first);
  const playlist = { kind: "playlist", value: "PL012" } as const;
  await execute({ ...edit, rule: playlist });
  expect(await execute({ ...edit, remove: true })).toMatchObject({
    rules: [playlist],
    revision: 3,
  });
});
test("portable snapshot keeps history, settings, rules and ratings without actions", async () => {
  const data = JSON.parse(await sample());
  expect(data).not.toHaveProperty("actions");
  data.states[0].rating = -1;
  data.counts.ratings = 1;
  const json = JSON.stringify(data);
  expect(await preview(json)).toEqual({
    exportedAt: data.exportedAt,
    empty: true,
    videos: 1,
    rules: 1,
    ratings: 1,
  });
  const results = await Promise.allSettled([restore(json), restore(json)]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect((await preview(json)).empty).toBe(false);
  expect(await execute({ type: "LIST" })).toMatchObject({
    items: [{ video, state: { method: "summarized", rating: -1 } }],
  });
  expect(JSON.parse(await snapshot())).toEqual({
    ...data,
    exportedAt: expect.any(Number),
  });
});
test("reject corruption before writes and refuse profiles with only settings", async () => {
  const json = await sample();
  const data = JSON.parse(json);
  for (const value of [
    "{",
    "null",
    ...[
      { version: 2 },
      { extra: true },
      { counts: {} },
      { videos: [] },
      {
        counts: { ...data.counts, videos: 2 },
        videos: [...data.videos, ...data.videos],
        states: [...data.states, ...data.states],
      },
      {
        counts: { ...data.counts, rules: 2 },
        settings: { ...data.settings, rules: [edit.rule, edit.rule] },
      },
      {
        settings: {
          ...data.settings,
          rules: [{ kind: "channel", value: "@name" }],
        },
      },
      {
        states: [{ ...data.states[0], rating: 3 }],
        counts: { ...data.counts, ratings: 1 },
      },
      { states: [{ ...data.states[0], videoId: "12345678901" }] },
      { states: [{ ...data.states[0], method: null }] },
      { settings: { ...data.settings, paused: 1 } },
      { videos: [{ ...data.videos[0], url: "unexpected" }] },
      { states: [{ ...data.states[0], updatedAt: Number.MAX_SAFE_INTEGER }] },
    ].map((change) => JSON.stringify({ ...data, ...change })),
  ]) {
    await expect(preview(value)).rejects.toThrow();
    await expect(restore(value)).rejects.toThrow();
  }
  expect((await preview(json)).empty).toBe(true);
  await execute({ type: "SET", key: "paused", value: true });
  await expect(restore(json)).rejects.toThrow();
  expect((await execute({ type: "LOOKUP", ids: [] })).settings.paused).toBe(
    true,
  );
});
test("an error after writing the first object rolls back all stores", async () => {
  const json = await sample();
  const original = IDBObjectStore.prototype.add;
  let calls = 0;
  try {
    IDBObjectStore.prototype.add = function (...args) {
      if (++calls === 2) throw Error("quota");
      return original.apply(this, args);
    };
    await expect(restore(json)).rejects.toThrow("quota");
  } finally {
    IDBObjectStore.prototype.add = original;
  }
  expect((await preview(json)).empty).toBe(true);
  await restore(json);
});

test("edits after importing large counters still produce a readable backup", async () => {
  const data = JSON.parse(await sample());
  data.settings.revision = data.states[0].revision =
    Number.MAX_SAFE_INTEGER - 1;
  await restore(JSON.stringify(data));
  await execute({ type: "SET", key: "paused", value: true });
  const { states } = await execute({ type: "LOOKUP", ids: [video.videoId] });
  await execute({
    type: "APPLY",
    actionId: crypto.randomUUID(),
    video,
    expectedRevision: states[video.videoId].revision,
    intent: "restore",
  });
  expect((await preview(await snapshot())).videos).toBe(1);
});
test("rejects oversized UTF-8 snapshot messages", () => {
  const json = "字".repeat(12 * 1024 * 1024);
  for (const type of ["IMPORT", "PREVIEW"])
    expect(() => validate({ type, json }, "page")).toThrow();
});

test("upgrade a v1 history, save and queue, then restore pending with rating intact", async () => {
  const data = JSON.parse(await sample());
  data.states[0].rating = 1;
  data.counts.ratings = 1;
  await restore(JSON.stringify(data));
  const request = (intent: Apply["intent"], expectedRevision: number) => ({
    type: "APPLY" as const,
    actionId: crypto.randomUUID(),
    video,
    intent,
    expectedRevision,
  });
  expect(await execute(request("save", 1))).toMatchObject({
    ok: true,
    state: {
      disposition: "saved",
      pendingSummary: false,
      method: null,
      consumedAt: null,
      rating: 1,
    },
  });
  expect(await execute(request("queue", 2))).toMatchObject({
    ok: true,
    state: { pendingSummary: true },
  });
  const json = await snapshot();
  await clear();
  const invalid = JSON.parse(json);
  for (const changes of [
    { disposition: "inbox" },
    { disposition: "dismissed" },
    { disposition: "consumed", method: "watched", consumedAt: 1 },
    { pendingSummary: 1 },
    { method: "summarized" },
    { consumedAt: 1 },
  ]) {
    await expect(
      restore(
        JSON.stringify({
          ...invalid,
          states: [{ ...invalid.states[0], ...changes }],
        }),
      ),
    ).rejects.toThrow();
  }
  await restore(json);
  const pending = {
    disposition: "saved",
    pendingSummary: true,
    rating: 1,
    method: null,
    consumedAt: null,
  };
  expect(await execute({ type: "LIST", saved: true })).toMatchObject({
    items: [{ video, state: pending }],
  });
  expect(await execute(request("summarized", 2))).toMatchObject({
    ok: false,
    state: pending,
  });
  let revision = 3;
  for (const intent of [
    "summarized",
    "watched",
    "external",
    "dismiss",
    "restore",
  ] as const) {
    const action = request(intent, revision++);
    expect(await execute(action)).toMatchObject({
      ok: true,
      state: { pendingSummary: false, rating: 1 },
    });
    expect(
      await execute({
        type: "UNDO",
        actionId: crypto.randomUUID(),
        targetActionId: action.actionId,
      }),
    ).toMatchObject({ ok: true, state: pending });
    revision++;
  }
});

test("optional summaries round-trip in JSON backups and reject corrupted summary payloads", async () => {
  const baseJson = await sample();
  const summaries = [
    {
      key: "sum-local",
      video,
      createdAt: 1000,
      language: "en",
      model: "Local excerpts",
      promptVersion: 1,
      kind: "local" as const,
      parts: [{ main: { text: "Main point.", line: 1, time: "00:05" } }],
    },
    {
      key: "sum-llm",
      video,
      createdAt: 2000,
      language: "ja",
      model: "openai/gpt-4o-mini",
      promptVersion: 2,
      kind: "llm" as const,
      parts: [],
      llmParts: [
        {
          thesis: "結論",
          claims: ["論点1"],
          evidence: ["根拠1"],
          uncertainty: [],
          segments: [{ time: "00:10", note: "注目箇所" }],
        },
      ],
    },
    {
      key: "sum-ext",
      video,
      createdAt: 3000,
      language: "en",
      model: "Claude (external)",
      promptVersion: 1,
      kind: "external" as const,
      parts: [],
      notes: "Pasted summary from Claude.",
    },
  ];
  const withSummaries = attachSummaries(baseJson, summaries);
  expect(await preview(withSummaries)).toMatchObject({
    empty: true,
    videos: 1,
    summaries: 3,
  });

  // Reject mismatched summary count or duplicate keys
  const parsed = JSON.parse(withSummaries);
  expect(() =>
    decode(
      JSON.stringify({
        ...parsed,
        counts: { ...parsed.counts, summaries: 99 },
      }),
    ),
  ).toThrow();
  expect(() =>
    decode(
      JSON.stringify({
        ...parsed,
        counts: { ...parsed.counts, summaries: 2 },
        summaries: [summaries[0], summaries[0]],
      }),
    ),
  ).toThrow();

  await restore(withSummaries);
  const decoded = decode(withSummaries);
  await importSummaries(decoded.summaries ?? []);
  const loaded = await listSummaries();
  expect(loaded.map((s) => s.key)).toEqual(["sum-ext", "sum-llm", "sum-local"]);
  for (const item of loaded) await removeSummary(item.key);
});
