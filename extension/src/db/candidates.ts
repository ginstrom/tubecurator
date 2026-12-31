import { openDB, type DBSchema } from "idb";
import {
  defaultFormatPrefs,
  utcDay,
  type Candidate,
  type EvalImpression,
  type EvalLog,
  type EvalOutcome,
  type FormatPrefs,
  type PolicyMode,
  type SourceChannel,
  type Topic,
} from "../domain/ranking";
import { DEFAULT_DAILY_BUDGET, type QuotaState } from "../domain/youtube-api";

export type DiscoverConfig = {
  policyMode: PolicyMode;
  formatPrefs: FormatPrefs;
  apiKey: string;
  quota: QuotaState;
  lastFetchAt: number | null;
};

export function defaultConfig(now = Date.now()): DiscoverConfig {
  return {
    policyMode: "ranked",
    formatPrefs: { ...defaultFormatPrefs },
    apiKey: "",
    quota: { day: utcDay(now), used: 0, budget: DEFAULT_DAILY_BUDGET },
    lastFetchAt: null,
  };
}

// Dashboard-only database for M5 candidate generation, ranking preferences,
// API cache/quota, and held-out evaluation logs. Excluded from library backups.
interface DiscoverDB extends DBSchema {
  topics: { key: string; value: Topic };
  channels: { key: string; value: SourceChannel };
  candidates: { key: string; value: Candidate; indexes: { fetchedAt: number } };
  prefs: { key: string; value: DiscoverConfig };
  evalImpressions: { key: string; value: EvalImpression; indexes: { day: string } };
  evalOutcomes: { key: string; value: EvalOutcome; indexes: { day: string } };
}

async function open() {
  return openDB<DiscoverDB>("TubeCuratorDiscover", 1, {
    upgrade(db) {
      db.createObjectStore("topics", { keyPath: "id" });
      db.createObjectStore("channels", { keyPath: "channelId" });
      db.createObjectStore("candidates", {
        keyPath: "video.videoId",
      }).createIndex("fetchedAt", "fetchedAt");
      db.createObjectStore("prefs");
      db.createObjectStore("evalImpressions", { keyPath: "id" }).createIndex(
        "day",
        "day",
      );
      db.createObjectStore("evalOutcomes", { keyPath: "id" }).createIndex(
        "day",
        "day",
      );
    },
  });
}

export type DiscoverStoreSnapshot = {
  config: DiscoverConfig;
  topics: Topic[];
  channels: SourceChannel[];
  candidates: Candidate[];
  evalLog: EvalLog;
};

export async function loadDiscoverStore(
  now = Date.now(),
): Promise<DiscoverStoreSnapshot> {
  const db = await open();
  try {
    const tx = db.transaction([
      "prefs",
      "topics",
      "channels",
      "candidates",
      "evalImpressions",
      "evalOutcomes",
    ]);
    const [rawConfig, topics, channels, candidates, impressions, outcomes] =
      await Promise.all([
        tx.objectStore("prefs").get("config"),
        tx.objectStore("topics").getAll(),
        tx.objectStore("channels").getAll(),
        tx.objectStore("candidates").getAll(),
        tx.objectStore("evalImpressions").getAll(),
        tx.objectStore("evalOutcomes").getAll(),
        tx.done,
      ]);
    const base = defaultConfig(now);
    const today = utcDay(now);
    const config: DiscoverConfig = rawConfig
      ? {
          ...base,
          ...rawConfig,
          formatPrefs: { ...base.formatPrefs, ...rawConfig.formatPrefs },
          quota:
            rawConfig.quota?.day === today
              ? { ...base.quota, ...rawConfig.quota }
              : {
                  day: today,
                  used: 0,
                  budget: rawConfig.quota?.budget ?? DEFAULT_DAILY_BUDGET,
                },
        }
      : base;
    return {
      config,
      topics: topics.sort((a, b) => a.label.localeCompare(b.label)),
      channels: channels.sort((a, b) => a.label.localeCompare(b.label)),
      candidates: candidates.sort((a, b) => b.fetchedAt - a.fetchedAt),
      evalLog: { impressions, outcomes },
    };
  } finally {
    db.close();
  }
}

export async function saveDiscoverConfig(config: DiscoverConfig) {
  const db = await open();
  try {
    await db.put("prefs", config, "config");
  } finally {
    db.close();
  }
}

export async function putTopic(topic: Topic) {
  const db = await open();
  try {
    await db.put("topics", topic);
  } finally {
    db.close();
  }
}

export async function removeTopic(id: string) {
  const db = await open();
  try {
    await db.delete("topics", id);
  } finally {
    db.close();
  }
}

export async function putChannel(channel: SourceChannel) {
  const db = await open();
  try {
    await db.put("channels", channel);
  } finally {
    db.close();
  }
}

export async function removeChannel(channelId: string) {
  const db = await open();
  try {
    await db.delete("channels", channelId);
  } finally {
    db.close();
  }
}

export async function putCandidates(items: Candidate[]) {
  if (!items.length) return;
  const db = await open();
  try {
    const tx = db.transaction("candidates", "readwrite");
    for (const item of items) {
      const prev = await tx.store.get(item.video.videoId);
      await tx.store.put({
        ...item,
        evergreen: Boolean(item.evergreen || prev?.evergreen),
        topicId: item.topicId ?? prev?.topicId,
      });
    }
    await tx.done;
  } finally {
    db.close();
  }
}

export async function removeCandidate(videoId: string) {
  const db = await open();
  try {
    await db.delete("candidates", videoId);
  } finally {
    db.close();
  }
}

export async function clearCachedApiCandidates() {
  const db = await open();
  try {
    const tx = db.transaction("candidates", "readwrite");
    const all = await tx.store.getAll();
    for (const item of all) {
      if (item.source === "channel" || item.source === "topic") {
        await tx.store.delete(item.video.videoId);
      }
    }
    await tx.done;
  } finally {
    db.close();
  }
}

export async function logEvalImpressions(items: EvalImpression[]) {
  if (!items.length) return;
  const db = await open();
  try {
    const tx = db.transaction("evalImpressions", "readwrite");
    for (const item of items) {
      if (!(await tx.store.getKey(item.id))) {
        await tx.store.add(item);
      }
    }
    await tx.done;
  } finally {
    db.close();
  }
}

export async function logEvalOutcome(outcome: EvalOutcome) {
  const db = await open();
  try {
    await db.put("evalOutcomes", outcome);
  } finally {
    db.close();
  }
}

export async function clearEvalLog() {
  const db = await open();
  try {
    const tx = db.transaction(["evalImpressions", "evalOutcomes"], "readwrite");
    await Promise.all([
      tx.objectStore("evalImpressions").clear(),
      tx.objectStore("evalOutcomes").clear(),
      tx.done,
    ]);
  } finally {
    db.close();
  }
}
