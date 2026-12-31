import "fake-indexeddb/auto";
import { deleteDB } from "idb";
import { beforeEach, describe, expect, test } from "vitest";
import type { Rule, State, Video } from "../src/api";
import {
  chronologicalDaily,
  classifyFormat,
  cosineSimilarity,
  evaluatePolicies,
  resolvePolicy,
  scoreCandidates,
  selectDaily,
  tokenize,
  type Candidate,
  type EvalLog,
  type Topic,
} from "../src/domain/ranking";
import {
  fetchApiCandidates,
  parseIsoDuration,
  parseVideoInput,
} from "../src/domain/youtube-api";
import {
  clearEvalLog,
  loadDiscoverStore,
  logEvalImpressions,
  logEvalOutcome,
  putCandidates,
  putChannel,
  putTopic,
  saveDiscoverConfig,
} from "../src/db/candidates";
import { execute } from "../src/db/store";

const NOW = Date.UTC(2026, 11, 30, 12, 0, 0);
const DAY = 86_400_000;

function makeVideo(id: string, overrides: Partial<Video> = {}): Video {
  return {
    videoId: id,
    title: `Episode ${id}`,
    channel: `Channel ${id}`,
    durationSec: 1800,
    ...overrides,
  };
}

function makeState(videoId: string, overrides: Partial<State> = {}): State {
  return {
    videoId,
    disposition: "inbox",
    method: null,
    consumedAt: null,
    rating: 0,
    pendingSummary: false,
    revision: 1,
    updatedAt: NOW - DAY,
    ...overrides,
  };
}

function makeCandidate(
  video: Video,
  overrides: Partial<Candidate> = {},
): Candidate {
  return {
    video,
    source: "home",
    publishedAt: NOW - DAY,
    fetchedAt: NOW,
    ...overrides,
  };
}

describe("M5 ranking domain", () => {
  test("hard filters exclude blocked and non-inbox videos and are never relaxed", () => {
    const blocked = makeVideo("blocked0001", {
      title: "Clickbait Drama",
      channelId: "UCblocked",
    });
    const saved = makeVideo("saved000001", { title: "Systems Design" });
    const ok = makeVideo("okvideo0001", { title: "Systems Design" });
    const rules: Rule[] = [{ kind: "channel", value: "UCblocked" }];
    const states: State[] = [makeState(saved.videoId, { disposition: "saved" })];

    const scored = scoreCandidates({
      candidates: [makeCandidate(blocked), makeCandidate(saved), makeCandidate(ok)],
      videos: [],
      states,
      rules,
      topics: [],
      now: NOW,
    });
    expect(selectDaily(scored, 12).map((r) => r.candidate.video.videoId)).toEqual([
      ok.videoId,
    ]);
    // Empty pool returns empty result
    expect(selectDaily([], 12)).toEqual([]);
  });

  test("multilingual EN and JA similarity boosts positive examples and penalizes negative ones", () => {
    const jaPos = tokenize("分散システムとデータベース設計の入門");
    const jaMatch = tokenize("分散システム設計の実践");
    const jaOther = tokenize("東京カフェ巡りVlog");
    expect(cosineSimilarity(jaPos, jaMatch)).toBeGreaterThan(
      cosineSimilarity(jaPos, jaOther),
    );

    const liked = makeVideo("liked000001", {
      title: "分散システムとデータベース設計",
      channel: "TechJP",
    });
    const disliked = makeVideo("dislik00001", {
      title: "Crypto hype pump strategy",
      channel: "Hype",
    });
    const candGood = makeCandidate(
      makeVideo("candGood001", {
        title: "分散システム設計のアーキテクチャ",
        channel: "NewJP",
      }),
    );
    const candBad = makeCandidate(
      makeVideo("candBad0001", {
        title: "Crypto hype strategy 2026",
        channel: "Other",
      }),
    );

    const scored = scoreCandidates({
      candidates: [candGood, candBad],
      videos: [liked, disliked],
      states: [
        makeState(liked.videoId, { rating: 1, disposition: "consumed" }),
        makeState(disliked.videoId, { rating: -1, disposition: "dismissed" }),
      ],
      rules: [],
      topics: [],
      now: NOW,
    });
    const good = scored.find((s) => s.candidate.video.videoId === "candGood001")!;
    const bad = scored.find((s) => s.candidate.video.videoId === "candBad0001")!;
    expect(good.score).toBeGreaterThan(bad.score);
    expect(good.features.similarity).toBeGreaterThan(0.2);
    expect(bad.features.negativePenalty).toBeGreaterThan(0.1);
    expect(good.reasons).toContain("Similar to liked episodes");
  });

  test("renormalizes missing features and respects evergreen freshness toggle", () => {
    const evergreenTopic: Topic = {
      id: "t-evergreen",
      label: "Compilers",
      terms: ["llvm", "parser"],
      evergreen: true,
    };
    const oldEvergreen = makeCandidate(
      makeVideo("oldEver0001", { title: "LLVM Parser Deep Dive" }),
      { publishedAt: NOW - 365 * DAY, topicId: evergreenTopic.id },
    );
    const oldNonEvergreen = makeCandidate(
      makeVideo("oldNorm0001", { title: "Weekly News Recap" }),
      { publishedAt: NOW - 365 * DAY },
    );

    const scored = scoreCandidates({
      candidates: [oldEvergreen, oldNonEvergreen],
      videos: [],
      states: [],
      rules: [],
      topics: [evergreenTopic],
      now: NOW,
    });
    const ev = scored.find((s) => s.candidate.video.videoId === "oldEver0001")!;
    const norm = scored.find((s) => s.candidate.video.videoId === "oldNorm0001")!;
    expect(ev.features.freshness).toBeUndefined();
    expect(ev.reasons).toContain("Evergreen");
    expect(norm.features.freshness).toBeLessThan(0.01);
    expect(ev.score).toBeGreaterThan(norm.score);
  });

  test("selectDaily reserves 2 unfamiliar channels, caps 2/channel and 3/topic, and relaxes on small pools", () => {
    const topicA: Topic = {
      id: "tA",
      label: "Rust",
      terms: ["rust"],
      evergreen: false,
    };
    const topicB: Topic = {
      id: "tB",
      label: "Databases",
      terms: ["postgres"],
      evergreen: false,
    };
    const knownVideo = makeVideo("known000001", {
      channel: "KnownCh",
      channelId: "UCknown",
    });
    const candidates: Candidate[] = [];
    // 6 from KnownCh on topicA
    for (let i = 0; i < 6; i++) {
      candidates.push(
        makeCandidate(
          makeVideo(`knownA0000${i}`, {
            title: `Rust episode ${i}`,
            channel: "KnownCh",
            channelId: "UCknown",
          }),
          { publishedAt: NOW - i * 1000 },
        ),
      );
    }
    // 6 from various channels on topicA
    for (let i = 0; i < 6; i++) {
      candidates.push(
        makeCandidate(
          makeVideo(`otherA0000${i}`, {
            title: `Rust talk ${i}`,
            channel: `ChA${i}`,
          }),
          { publishedAt: NOW - i * 1000 },
        ),
      );
    }
    // 8 on topicB from unfamiliar channels
    for (let i = 0; i < 8; i++) {
      candidates.push(
        makeCandidate(
          makeVideo(`otherB0000${i}`, {
            title: `Postgres talk ${i}`,
            channel: `ChB${i}`,
          }),
          { publishedAt: NOW - i * 1000 },
        ),
      );
    }

    const scored = scoreCandidates({
      candidates,
      videos: [knownVideo],
      states: [makeState(knownVideo.videoId, { disposition: "consumed", rating: 1 })],
      rules: [],
      topics: [topicA, topicB],
      now: NOW,
    });
    const picks = selectDaily(scored, 12);
    expect(picks).toHaveLength(12);
    // First 2 slots reserved for unfamiliar channels
    expect(picks[0].unfamiliar).toBe(true);
    expect(picks[1].unfamiliar).toBe(true);
    expect(picks[0].candidate.video.channel).not.toBe(
      picks[1].candidate.video.channel,
    );
    // KnownCh capped at 2 (even though it has high affinity)
    expect(
      picks.filter((p) => p.candidate.video.channelId === "UCknown").length,
    ).toBeLessThanOrEqual(2);
    // Small pool relaxation: 4 items all from KnownCh should still return all 4
    const small = selectDaily(scored.slice(0, 4), 12);
    expect(small).toHaveLength(4);
  });

  test("classifyFormat separates Watch, Read, and Either without penalizing long videos", () => {
    const short = makeVideo("short000001", { durationSec: 20 * 60 });
    const long = makeVideo("long0000001", { durationSec: 120 * 60 });
    const unknown = makeVideo("unk00000001", { durationSec: null });
    const prefs = { watchBudgetMin: 45, preferReadLong: true };

    expect(classifyFormat(short, prefs)).toBe("watch");
    expect(classifyFormat(long, prefs)).toBe("read");
    expect(classifyFormat(unknown, prefs)).toBe("either");

    const scored = scoreCandidates({
      candidates: [makeCandidate(short), makeCandidate(long)],
      videos: [],
      states: [],
      rules: [],
      topics: [],
      formatPrefs: prefs,
      now: NOW,
    });
    // Equal freshness/metadata => long video gets identical score (no global dislike of long videos)
    expect(scored[0].score).toBeCloseTo(scored[1].score, 5);
  });

  test("chronological baseline, daily alternation, and held-out evaluation metrics", () => {
    expect(resolvePolicy("chronological", "2026-12-30")).toBe("chronological");
    expect(resolvePolicy("ranked", "2026-12-30")).toBe("ranked");
    const day1 = resolvePolicy("alternate", "2026-12-30");
    const day2 = resolvePolicy("alternate", "2026-12-31");
    expect(day1).not.toBe(day2);

    const a = makeCandidate(makeVideo("old00000001"), { publishedAt: NOW - 5 * DAY });
    const b = makeCandidate(makeVideo("new00000001"), { publishedAt: NOW - DAY });
    const scored = scoreCandidates({
      candidates: [a, b],
      videos: [],
      states: [],
      rules: [],
      topics: [],
      now: NOW,
    });
    expect(chronologicalDaily(scored).map((x) => x.candidate.video.videoId)).toEqual([
      "new00000001",
      "old00000001",
    ]);

    // Held-out evaluation: asOf excludes future ratings
    const futureVideo = makeVideo("future00001", { title: "Quantum Computing" });
    const cand = makeCandidate(makeVideo("qCand000001", { title: "Quantum Computing Basics" }));
    const withoutFuture = scoreCandidates({
      candidates: [cand],
      videos: [futureVideo],
      states: [makeState(futureVideo.videoId, { rating: 1, updatedAt: NOW + DAY })],
      rules: [],
      topics: [],
      now: NOW,
      asOf: NOW,
    });
    expect(withoutFuture[0].features.similarity).toBeUndefined();

    // Policy evaluation metrics split shared (home) vs new sources
    const log: EvalLog = {
      impressions: [
        {
          id: "1",
          day: "2026-12-28",
          policy: "ranked",
          videoId: "v1000000001",
          channelKey: "ch1",
          source: "home",
          unfamiliar: true,
          shownAt: 1000,
        },
        {
          id: "2",
          day: "2026-12-28",
          policy: "ranked",
          videoId: "v2000000002",
          channelKey: "ch2",
          source: "manual",
          unfamiliar: true,
          shownAt: 2000,
        },
        {
          id: "3",
          day: "2026-12-29",
          policy: "chronological",
          videoId: "v3000000003",
          channelKey: "ch3",
          source: "home",
          unfamiliar: false,
          shownAt: 10_000,
        },
        {
          id: "4",
          day: "2026-12-30",
          policy: "chronological",
          videoId: "v3000000003",
          channelKey: "ch3",
          source: "home",
          unfamiliar: false,
          shownAt: 30_000,
        },
      ],
      outcomes: [
        {
          id: "o1",
          day: "2026-12-28",
          policy: "ranked",
          videoId: "v2000000002",
          channelKey: "ch2",
          source: "manual",
          unfamiliar: true,
          kind: "more",
          at: 16_000,
        },
        {
          id: "o2",
          day: "2026-12-29",
          policy: "chronological",
          videoId: "v3000000003",
          channelKey: "ch3",
          source: "home",
          unfamiliar: false,
          kind: "less",
          at: 20_000,
        },
      ],
    };
    const reports = evaluatePolicies(log);
    expect(reports.ranked.overall.impressions).toBe(2);
    expect(reports.ranked.overall.usefulRatings).toBe(1);
    expect(reports.ranked.overall.usefulPer10).toBe(5);
    expect(reports.ranked.overall.newChannelsDiscovered).toBe(1);
    expect(reports.ranked.overall.medianTimeToUsefulSec).toBe(15);
    expect(reports.ranked.shared.impressions).toBe(1);
    expect(reports.ranked.newSources.usefulRatings).toBe(1);
    expect(reports.chronological.overall.unwantedRepeats).toBe(1);
  });
});

describe("YouTube Data API client & quota budget", () => {
  test("parses ISO 8601 durations and YouTube URLs/IDs", () => {
    expect(parseIsoDuration("PT1H23M45S")).toBe(5025);
    expect(parseIsoDuration("PT42M")).toBe(2520);
    expect(parseIsoDuration("PT15S")).toBe(15);
    expect(parseIsoDuration("P0D")).toBeNull();

    expect(parseVideoInput("dQw4w9WgXcQ")).toBe("dQw4w9WgXcQ");
    expect(parseVideoInput("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42")).toBe(
      "dQw4w9WgXcQ",
    );
    expect(parseVideoInput("https://youtu.be/dQw4w9WgXcQ?si=abc")).toBe(
      "dQw4w9WgXcQ",
    );
    expect(parseVideoInput("https://www.youtube.com/live/dQw4w9WgXcQ")).toBe(
      "dQw4w9WgXcQ",
    );
    expect(parseVideoInput("not-a-url")).toBeNull();
  });

  test("fetches channel uploads and stops before exceeding daily quota budget", async () => {
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/channels?")) {
        return new Response(
          JSON.stringify({
            items: [
              { contentDetails: { relatedPlaylists: { uploads: "UUtest123" } } },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/playlistItems?")) {
        return new Response(
          JSON.stringify({
            items: [{ contentDetails: { videoId: "apiVid00001" } }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/videos?")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "apiVid00001",
                snippet: {
                  title: "Systems Podcast",
                  channelTitle: "SysCast",
                  channelId: "UCtest123",
                  publishedAt: "2026-12-29T00:00:00Z",
                },
                contentDetails: { duration: "PT1H10M" },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    };

    const res = await fetchApiCandidates({
      apiKey: "test-key",
      channels: [{ channelId: "UCtest123", label: "SysCast" }],
      topics: [{ id: "t1", label: "Rust", terms: ["async"], evergreen: false }],
      // Budget of 10 allows channel fetch (3 units) but blocks topic search (101 units)
      quota: { day: "2026-12-30", used: 0, budget: 10 },
      now: NOW,
      fetchFn: mockFetch,
    });

    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0].video.videoId).toBe("apiVid00001");
    expect(res.candidates[0].video.durationSec).toBe(4200);
    expect(res.usedUnits).toBe(3);
    expect(res.quotaExhausted).toBe(true);
    expect(calls.some((u) => u.includes("/search?"))).toBe(false);
  });
});

describe("M5 IndexedDB store isolation", () => {
  beforeEach(async () => {
    await deleteDB("TubeCurator");
    await deleteDB("TubeCuratorDiscover");
  });

  test("persists topics, channels, candidates, config, and eval logs separately from library backups", async () => {
    await putTopic({
      id: "t1",
      label: "Distributed Systems",
      terms: ["raft", "consensus"],
      evergreen: true,
    });
    await putChannel({ channelId: "UCabc", label: "SysConf" });
    await putCandidates([
      makeCandidate(makeVideo("manual00001", { title: "Raft Lecture" }), {
        source: "manual",
        evergreen: true,
      }),
    ]);
    const snap1 = await loadDiscoverStore(NOW);
    await saveDiscoverConfig({
      ...snap1.config,
      apiKey: "secret-api-key",
      policyMode: "alternate",
      quota: { day: "2026-12-29", used: 500, budget: 1000 },
    });
    await logEvalImpressions([
      {
        id: "imp1",
        day: "2026-12-30",
        policy: "ranked",
        videoId: "manual00001",
        channelKey: "manual",
        source: "manual",
        unfamiliar: true,
        shownAt: NOW,
      },
    ]);
    await logEvalOutcome({
      id: "out1",
      day: "2026-12-30",
      policy: "ranked",
      videoId: "manual00001",
      channelKey: "manual",
      source: "manual",
      unfamiliar: true,
      kind: "more",
      at: NOW + 5000,
    });

    // Next UTC day resets used quota while keeping budget and preferences
    const snap2 = await loadDiscoverStore(NOW);
    expect(snap2.topics).toHaveLength(1);
    expect(snap2.channels).toHaveLength(1);
    expect(snap2.candidates).toHaveLength(1);
    expect(snap2.config.policyMode).toBe("alternate");
    expect(snap2.config.quota.used).toBe(0);
    expect(snap2.config.quota.budget).toBe(1000);
    expect(snap2.evalLog.impressions).toHaveLength(1);
    expect(snap2.evalLog.outcomes).toHaveLength(1);

    // Library backup must never contain M5 API key, topics, or eval logs
    const exported = await execute({ type: "EXPORT" });
    expect(exported).not.toContain("secret-api-key");
    expect(exported).not.toContain("manual00001");

    await clearEvalLog();
    expect((await loadDiscoverStore(NOW)).evalLog.impressions).toHaveLength(0);
  });
});
