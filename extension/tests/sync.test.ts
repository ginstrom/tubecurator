import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, test, expect } from "vitest";
import { execute, open } from "../src/db/store";
import {
  commitPage,
  configure,
  disconnect,
  resolveConflict,
  synchronize,
  syncInfo,
  type exchange,
} from "../src/db/sync";
import { originOf, type Change } from "../src/domain/sync";
import type { Apply } from "../src/domain/state";
const video = {
  videoId: "abcdefghijk",
  title: "日本語",
  channel: "Music",
  channelHandle: "@音楽",
  uploadAge: "3 日前",
  durationSec: null,
};
const rule = { kind: "title", value: "Songs" } as const;
const lookup = () => execute({ type: "LOOKUP", ids: [video.videoId] });
async function edit(intent: Apply["intent"]) {
  return execute({
    type: "APPLY",
    actionId: crypto.randomUUID(),
    video,
    intent,
    expectedRevision: (await lookup()).states[video.videoId]?.revision ?? 0,
  });
}
const setup = (id = "mac") =>
  configure("https://sync.example.org", id, id.repeat(32));
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});
test("sync is opt-in and never exports tokens or observations", async () => {
  await edit("save");
  expect((await syncInfo()).pending).toBe(0);
  await setup();
  expect((await syncInfo()).pending).toBe(1);
  await execute({ type: "RECORDING", enabled: true });
  await execute({
    type: "OBSERVE",
    token: (await lookup()).token!,
    session: "one",
    kind: "visible",
    video,
  });
  expect((await syncInfo()).pending).toBe(1);
  expect(await execute({ type: "EXPORT" })).not.toContain("macmac");
  await disconnect();
  await edit("less");
  expect((await syncInfo()).pending).toBe(0);
  expect((await lookup()).states[video.videoId].rating).toBe(-1);
  for (const bad of [
    "http://example.com",
    "https://a:b@domain.net",
    "https://example.com/path",
    "https://*.example.com",
  ])
    expect(() => originOf(bad)).toThrow();
});
test("invalid or interrupted pages never advance the cursor", async () => {
  await setup();
  const db = await open();
  const config = (await db.get("sync", "config"))!;
  const change: Change = {
    seq: 1,
    revision: 1,
    actionId: "a",
    deviceId: "pc",
    entityId: "preference:paused",
    alternatives: [],
    value: { kind: "preference", key: "paused", value: true },
  };
  await expect(
    commitPage(config, [change, { ...change, seq: 3 }]),
  ).rejects.toThrow();
  expect((await lookup()).settings.paused).toBe(false);
  expect(await db.get("sync", "config")).toEqual(config);
  await commitPage(config, [change]);
  await expect(commitPage(config, [change])).rejects.toThrow();
  expect((await lookup()).settings.paused).toBe(true);
  db.close();
});
test("failed delivery retains edits and undo in order", async () => {
  await setup();
  const actionId = crypto.randomUUID();
  await execute({
    type: "APPLY",
    actionId,
    video,
    intent: "watched",
    expectedRevision: 0,
  });
  await execute({
    type: "UNDO",
    targetActionId: actionId,
    actionId: crypto.randomUUID(),
  });
  await expect(
    synchronize(async () => {
      throw Error("offline");
    }),
  ).rejects.toThrow("offline");
  const db = await open();
  const rows = await db.getAll("outbox");
  expect(rows).toHaveLength(2);
  expect(rows[1].parent).toBe(rows[0].actionId);
  db.close();
});
test.runIf(process.env.TC_TEST_PORT)(
  "two offline profiles converge through the loopback FastAPI service",
  async () => {
    const mac = indexedDB,
      pc = new IDBFactory();
    let drop = true;
    const request: typeof exchange = async (config, path, action) => {
      const res = await fetch(
        "http://127.0.0.1:" + process.env.TC_TEST_PORT + "/v1/" + path,
        {
          headers: {
            authorization: "Bearer " + config.token,
            "content-type": "application/json",
          },
          method: action ? "POST" : "GET",
          body: action
            ? JSON.stringify({ ...action, deviceId: config.deviceId })
            : undefined,
        },
      );
      if (!res.ok) throw Error(await res.text());
      if (action && drop) {
        drop = false;
        throw Error("lost ack");
      }
      return res.json();
    };
    const sync = () => synchronize(request);
    await setup();
    await edit("save");
    await execute({ type: "RULE", rule, remove: false });
    await expect(sync()).rejects.toThrow("lost ack");
    await sync();
    expect((await syncInfo()).pending).toBe(0);
    globalThis.indexedDB = pc;
    await setup("pc");
    await sync();
    expect((await lookup()).settings.rules).toEqual([rule]);
    expect(
      (await execute({ type: "LIST", saved: true })).items[0].video,
    ).toEqual(video);
    await edit("more");
    await execute({ type: "RULE", rule, remove: true });
    globalThis.indexedDB = mac;
    await edit({ tags: ["音楽", "Jazz"] });
    await edit("watched");
    await execute({ type: "SET", key: "hideShorts", value: false });
    await sync();
    globalThis.indexedDB = pc;
    await sync();
    expect((await lookup()).settings.hideShorts).toBe(false);
    expect((await syncInfo()).conflicts).toEqual([]);
    expect((await lookup()).states[video.videoId]).toMatchObject({
      tags: ["音楽", "Jazz"],
      method: "watched",
      rating: 1,
    });
    await edit("restore");
    globalThis.indexedDB = mac;
    await sync();
    expect((await lookup()).settings.rules).toEqual([]);
    expect((await lookup()).states[video.videoId].rating).toBe(1);
    await edit("summarized");
    await sync();
    globalThis.indexedDB = pc;
    await sync();
    expect((await lookup()).states[video.videoId].method).toBe("summarized");
    const [conflict] = (await syncInfo()).conflicts;
    expect(conflict.alternatives[0]).toMatchObject({ disposition: "inbox" });
    await resolveConflict(conflict, 1);
    await sync();
    globalThis.indexedDB = mac;
    await sync();
    expect((await syncInfo()).conflicts).toEqual([]);
    expect((await lookup()).states[video.videoId]).toMatchObject({
      disposition: "inbox",
      rating: 1,
    });
  },
);

test("an interrupted second page resumes after the last committed event", async () => {
  await setup();
  const page = Array.from({ length: 100 }, (_, i): Change => ({
    seq: i + 1,
    revision: i + 1,
    actionId: crypto.randomUUID(),
    deviceId: "pc",
    entityId: "preference:paused",
    alternatives: [],
    value: { kind: "preference", key: "paused", value: i % 2 === 1 },
  }));
  await expect(
    synchronize(async (_, path) => {
      if (path.includes("after=0&")) return page;
      throw Error("interrupted");
    }),
  ).rejects.toThrow("interrupted");
  expect((await syncInfo()).failed).toBe(true);
  expect((await lookup()).settings.paused).toBe(true);
  await synchronize(async (_, path) => {
    expect(path).toContain("after=100&");
    return [
      { ...page[0], seq: 101, revision: 101, actionId: crypto.randomUUID() },
    ];
  });
  expect((await lookup()).settings.paused).toBe(false);
  expect((await syncInfo()).failed).toBe(false);
});

test("an invalid acknowledgement rolls back all changes in that page", async () => {
  await setup();
  await edit("save");
  const db = await open();
  const [action] = await db.getAll("outbox");
  const config = (await db.get("sync", "config"))!;
  const event: Change = {
    seq: 1,
    revision: 1,
    actionId: "first",
    deviceId: "pc",
    entityId: "preference:paused",
    alternatives: [],
    value: { kind: "preference", key: "paused", value: true },
  };
  await expect(
    commitPage(config, [
      event,
      {
        ...event,
        deviceId: "mac",
        seq: 2,
        revision: 2,
        actionId: action.actionId,
      },
    ]),
  ).rejects.toThrow("receipt");
  expect((await lookup()).settings.paused).toBe(false);
  expect((await syncInfo()).pending).toBe(1);
  expect((await db.get("sync", "config"))?.cursor).toBe(0);
  db.close();
});
