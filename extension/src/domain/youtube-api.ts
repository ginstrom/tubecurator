import type { Candidate, SourceChannel, Topic } from "./ranking";

export const YOUTUBE_API_ORIGIN = "https://www.googleapis.com/*";
const BASE = "https://www.googleapis.com/youtube/v3";

export type QuotaState = {
  day: string;
  used: number;
  budget: number;
};

export const DEFAULT_DAILY_BUDGET = 1000;

export const API_COSTS = {
  channels: 1,
  playlistItems: 1,
  videos: 1,
  search: 100,
} as const;

export function parseIsoDuration(iso?: string): number | null {
  if (!iso || typeof iso !== "string") return null;
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i.exec(iso.trim());
  if (!m) return null;
  const h = Number(m[1] ?? 0);
  const min = Number(m[2] ?? 0);
  const s = Number(m[3] ?? 0);
  const total = h * 3600 + min * 60 + s;
  return total > 0 ? total : null;
}

export function parseVideoInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (/^[\w-]{11}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed);
    const host = url.hostname.replace(/^www\./, "");
    if (host === "youtu.be") {
      const id = url.pathname.slice(1).split("/")[0];
      return /^[\w-]{11}$/.test(id) ? id : null;
    }
    if (host === "youtube.com" || host === "m.youtube.com") {
      const v = url.searchParams.get("v");
      if (v && /^[\w-]{11}$/.test(v)) return v;
      const parts = url.pathname.split("/").filter(Boolean);
      if (
        (parts[0] === "live" || parts[0] === "shorts" || parts[0] === "embed") &&
        parts[1] &&
        /^[\w-]{11}$/.test(parts[1])
      ) {
        return parts[1];
      }
    }
  } catch {
    return null;
  }
  return null;
}

type FetchFn = typeof fetch;

export type FetchResult = {
  candidates: Candidate[];
  usedUnits: number;
  quotaExhausted: boolean;
  errors: string[];
};

async function apiJson<T>(
  url: string,
  fetchFn: FetchFn,
): Promise<{ ok: true; data: T } | { ok: false; error: string; quota?: boolean }> {
  const response = await fetchFn(url);
  if (response.ok) {
    return { ok: true, data: (await response.json()) as T };
  }
  let reason = `HTTP ${response.status}`;
  let quota = false;
  try {
    const body = (await response.json()) as {
      error?: { message?: string; errors?: { reason?: string }[] };
    };
    if (body.error?.message) reason = body.error.message;
    if (
      body.error?.errors?.some((e) =>
        ["quotaExceeded", "dailyLimitExceeded"].includes(e.reason ?? ""),
      )
    ) {
      quota = true;
    }
  } catch {
    /* ignore body parse errors */
  }
  return { ok: false, error: reason, quota };
}

type VideoDetails = {
  id: string;
  snippet?: {
    title?: string;
    channelTitle?: string;
    channelId?: string;
    publishedAt?: string;
  };
  contentDetails?: { duration?: string };
};

async function fetchVideoDetails(
  apiKey: string,
  ids: string[],
  fetchFn: FetchFn,
): Promise<{ items: VideoDetails[]; error?: string; quota?: boolean }> {
  if (!ids.length) return { items: [] };
  const params = new URLSearchParams({
    part: "snippet,contentDetails",
    id: ids.slice(0, 50).join(","),
    key: apiKey,
  });
  const res = await apiJson<{ items?: VideoDetails[] }>(
    `${BASE}/videos?${params}`,
    fetchFn,
  );
  if (!res.ok) return { items: [], error: res.error, quota: res.quota };
  return { items: res.data.items ?? [] };
}

function toCandidate(
  detail: VideoDetails,
  source: Candidate["source"],
  now: number,
  extra?: { evergreen?: boolean; topicId?: string },
): Candidate | null {
  if (!/^[\w-]{11}$/.test(detail.id)) return null;
  const published = detail.snippet?.publishedAt
    ? Date.parse(detail.snippet.publishedAt)
    : now;
  return {
    video: {
      videoId: detail.id,
      title: (detail.snippet?.title ?? detail.id).slice(0, 300),
      channel: (detail.snippet?.channelTitle ?? "").slice(0, 200),
      channelId: detail.snippet?.channelId,
      durationSec: parseIsoDuration(detail.contentDetails?.duration),
    },
    source,
    publishedAt: Number.isFinite(published) ? published : now,
    fetchedAt: now,
    evergreen: extra?.evergreen,
    topicId: extra?.topicId,
  };
}

/**
 * Fetch candidates from subscribed channels and saved topic searches within
 * the configured daily quota unit budget.
 */
export async function fetchApiCandidates(options: {
  apiKey: string;
  channels: SourceChannel[];
  topics: Topic[];
  quota: QuotaState;
  now?: number;
  fetchFn?: FetchFn;
}): Promise<FetchResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const now = options.now ?? Date.now();
  let used = options.quota.used;
  const budget = options.quota.budget;
  const candidates: Candidate[] = [];
  const errors: string[] = [];
  let quotaExhausted = false;

  const canSpend = (units: number) => {
    if (used + units > budget) {
      quotaExhausted = true;
      return false;
    }
    return true;
  };

  // 1. Subscribed channel uploads (3 units per channel: channels + playlistItems + videos)
  for (const ch of options.channels) {
    if (!canSpend(API_COSTS.channels + API_COSTS.playlistItems + API_COSTS.videos))
      break;
    const chParams = new URLSearchParams({
      part: "contentDetails",
      id: ch.channelId,
      key: options.apiKey,
    });
    used += API_COSTS.channels;
    const chRes = await apiJson<{
      items?: { contentDetails?: { relatedPlaylists?: { uploads?: string } } }[];
    }>(`${BASE}/channels?${chParams}`, fetchFn);
    if (!chRes.ok) {
      if (chRes.quota) quotaExhausted = true;
      errors.push(`${ch.label || ch.channelId}: ${chRes.error}`);
      if (chRes.quota) break;
      continue;
    }
    const uploads =
      chRes.data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
    if (!uploads) continue;

    const plParams = new URLSearchParams({
      part: "contentDetails",
      playlistId: uploads,
      maxResults: "10",
      key: options.apiKey,
    });
    used += API_COSTS.playlistItems;
    const plRes = await apiJson<{
      items?: { contentDetails?: { videoId?: string } }[];
    }>(`${BASE}/playlistItems?${plParams}`, fetchFn);
    if (!plRes.ok) {
      if (plRes.quota) quotaExhausted = true;
      errors.push(`${ch.label || ch.channelId}: ${plRes.error}`);
      if (plRes.quota) break;
      continue;
    }
    const ids = (plRes.data.items ?? [])
      .map((i) => i.contentDetails?.videoId)
      .filter((id): id is string => Boolean(id));
    if (!ids.length) continue;

    used += API_COSTS.videos;
    const details = await fetchVideoDetails(options.apiKey, ids, fetchFn);
    if (details.error) {
      if (details.quota) quotaExhausted = true;
      errors.push(`${ch.label || ch.channelId}: ${details.error}`);
      if (details.quota) break;
      continue;
    }
    for (const d of details.items) {
      const c = toCandidate(d, "channel", now);
      if (c) candidates.push(c);
    }
  }

  // 2. Saved topic searches (101 units per topic: search + videos)
  for (const topic of options.topics) {
    if (!canSpend(API_COSTS.search + API_COSTS.videos)) break;
    const query = [topic.label, ...topic.terms].join(" ").trim();
    if (!query) continue;
    const sParams = new URLSearchParams({
      part: "snippet",
      type: "video",
      order: topic.evergreen ? "relevance" : "date",
      maxResults: "10",
      q: query,
      key: options.apiKey,
    });
    used += API_COSTS.search;
    const sRes = await apiJson<{
      items?: { id?: { videoId?: string } }[];
    }>(`${BASE}/search?${sParams}`, fetchFn);
    if (!sRes.ok) {
      if (sRes.quota) quotaExhausted = true;
      errors.push(`${topic.label}: ${sRes.error}`);
      if (sRes.quota) break;
      continue;
    }
    const ids = (sRes.data.items ?? [])
      .map((i) => i.id?.videoId)
      .filter((id): id is string => Boolean(id));
    if (!ids.length) continue;

    used += API_COSTS.videos;
    const details = await fetchVideoDetails(options.apiKey, ids, fetchFn);
    if (details.error) {
      if (details.quota) quotaExhausted = true;
      errors.push(`${topic.label}: ${details.error}`);
      if (details.quota) break;
      continue;
    }
    for (const d of details.items) {
      const c = toCandidate(d, topic.evergreen ? "evergreen" : "topic", now, {
        evergreen: topic.evergreen,
        topicId: topic.id,
      });
      if (c) candidates.push(c);
    }
  }

  return {
    candidates,
    usedUnits: used - options.quota.used,
    quotaExhausted,
    errors,
  };
}
