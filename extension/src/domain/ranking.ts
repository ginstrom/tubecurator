import type { Rule, State, Video } from "../api";
import { matches, normalize } from "./rules";

export type CandidateSource =
  | "home"
  | "channel"
  | "topic"
  | "manual"
  | "evergreen";

export type Topic = {
  id: string;
  label: string;
  terms: string[];
  evergreen: boolean;
};

export type SourceChannel = {
  channelId: string;
  label: string;
};

export type Candidate = {
  video: Video;
  source: CandidateSource;
  publishedAt: number;
  fetchedAt: number;
  evergreen?: boolean;
  topicId?: string;
};

export type FormatView = "all" | "watch" | "read" | "either";
export type FormatClass = Exclude<FormatView, "all">;
export type PolicyName = "ranked" | "chronological";
export type PolicyMode = PolicyName | "alternate";

export type FormatPrefs = {
  watchBudgetMin: number;
  preferReadLong: boolean;
};

export const defaultFormatPrefs: FormatPrefs = {
  watchBudgetMin: 45,
  preferReadLong: true,
};

export type RankedCandidate = {
  candidate: Candidate;
  score: number;
  format: FormatClass;
  unfamiliar: boolean;
  matchedTopic?: Topic;
  reasons: string[];
  rating: State["rating"];
  revision: number;
  features: {
    topic?: number;
    similarity?: number;
    affinity?: number;
    freshness?: number;
    negativePenalty: number;
  };
};

export type EvalImpression = {
  id: string;
  day: string;
  policy: PolicyName;
  videoId: string;
  channelKey: string;
  source: CandidateSource;
  unfamiliar: boolean;
  shownAt: number;
};

export type EvalOutcome = {
  id: string;
  day: string;
  policy: PolicyName;
  videoId: string;
  channelKey: string;
  source: CandidateSource;
  unfamiliar: boolean;
  kind: "save" | "more" | "less" | "dismiss";
  at: number;
};

export type EvalLog = {
  impressions: EvalImpression[];
  outcomes: EvalOutcome[];
};

export type PolicyBreakdown = {
  impressions: number;
  days: number;
  usefulRatings: number;
  usefulPer10: number | null;
  newChannelsDiscovered: number;
  medianTimeToUsefulSec: number | null;
  unwantedRepeats: number;
};

export type PolicyReport = {
  policy: PolicyName;
  overall: PolicyBreakdown;
  shared: PolicyBreakdown;
  newSources: PolicyBreakdown;
};

export type RankingInput = {
  candidates: Candidate[];
  videos: Video[];
  states: State[];
  rules: Rule[];
  topics: Topic[];
  formatPrefs?: FormatPrefs;
  now?: number;
  /** Optional cutoff timestamp for held-out evaluation (use only earlier events). */
  asOf?: number;
};

export function creatorKey(video: Video): string {
  return video.channelId || normalize(video.channel.trim());
}

/**
 * Multilingual tokenizer supporting Latin/word tokens and CJK/Japanese bigrams.
 * Uses Unicode NFKC normalization without altering stored display text.
 */
export function tokenize(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const norm = normalize(text);
  const add = (tok: string) => counts.set(tok, (counts.get(tok) ?? 0) + 1);

  for (const match of norm.matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = match[0];
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word)) {
      const chars = Array.from(word);
      if (chars.length === 1) {
        add(chars[0]);
      } else {
        for (let i = 0; i < chars.length - 1; i++) {
          add(chars[i] + chars[i + 1]);
        }
      }
    } else if (word.length >= 2) {
      add(word);
    }
  }
  return counts;
}

export function cosineSimilarity(
  a: Map<string, number>,
  b: Map<string, number>,
): number {
  if (!a.size || !b.size) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [k, v] of a) {
    normA += v * v;
    const bv = b.get(k);
    if (bv) dot += v * bv;
  }
  for (const v of b.values()) normB += v * v;
  if (!normA || !normB) return 0;
  return Math.min(1, dot / (Math.sqrt(normA) * Math.sqrt(normB)));
}

function videoText(video: Video, tags?: string[]): string {
  return [video.title, video.channel, ...(tags ?? [])].filter(Boolean).join(" ");
}

export function classifyFormat(
  video: Video,
  prefs: FormatPrefs = defaultFormatPrefs,
): FormatClass {
  if (video.durationSec === null || video.durationSec <= 0) return "either";
  const budgetSec = Math.max(1, prefs.watchBudgetMin) * 60;
  if (video.durationSec <= budgetSec) return "watch";
  return prefs.preferReadLong ? "read" : "either";
}

function topicScore(
  video: Video,
  topics: Topic[],
  explicitTopicId?: string,
): { score?: number; matched?: Topic } {
  if (!topics.length) return {};
  const haystack = normalize(videoText(video));
  let bestScore = 0;
  let bestTopic: Topic | undefined;
  for (const topic of topics) {
    const terms = [topic.label, ...topic.terms]
      .map((t) => normalize(t.trim()))
      .filter(Boolean);
    if (!terms.length) continue;
    let hits = 0;
    for (const term of terms) {
      if (haystack.includes(term)) hits++;
    }
    let score = hits > 0 ? Math.min(1, 0.5 + (hits / terms.length) * 0.5) : 0;
    if (explicitTopicId && topic.id === explicitTopicId) {
      score = Math.max(score, 0.85);
    }
    if (score > bestScore) {
      bestScore = score;
      bestTopic = topic;
    }
  }
  return { score: bestScore, matched: bestTopic };
}

function freshnessScore(publishedAt: number, now: number): number | undefined {
  if (!Number.isFinite(publishedAt) || publishedAt <= 0) return undefined;
  const ageDays = Math.max(0, (now - publishedAt) / 86_400_000);
  // Half-life of 7 days: ~1.0 today, ~0.5 at 7 days, ~0.25 at 14 days
  return Math.exp((-Math.LN2 * ageDays) / 7);
}

/**
 * Deduplicate candidates by videoId, keeping the most informative / freshest metadata,
 * and apply hard filters (non-inbox disposition and explicit block rules).
 */
export function filterCandidates(
  candidates: Candidate[],
  states: State[],
  rules: Rule[],
): Candidate[] {
  const stateMap = new Map(states.map((s) => [s.videoId, s]));
  const deduped = new Map<string, Candidate>();
  for (const item of candidates) {
    const id = item.video.videoId;
    const prev = deduped.get(id);
    if (!prev || item.fetchedAt > prev.fetchedAt) {
      deduped.set(id, {
        ...item,
        evergreen: Boolean(item.evergreen || prev?.evergreen),
        topicId: item.topicId ?? prev?.topicId,
        video: {
          ...prev?.video,
          ...item.video,
          durationSec: item.video.durationSec ?? prev?.video.durationSec ?? null,
          channelId: item.video.channelId || prev?.video.channelId,
          channelHandle: item.video.channelHandle || prev?.video.channelHandle,
        },
      });
    }
  }
  return [...deduped.values()].filter(({ video }) => {
    const state = stateMap.get(video.videoId);
    if (state && state.disposition !== "inbox") return false;
    if (rules.some((rule) => matches(rule, video))) return false;
    return true;
  });
}

/**
 * Score eligible candidates using the M5 weights from docs/TubeCurator.md §9:
 * 45% topic match, 25% positive-example similarity, 15% creator affinity, 15% freshness.
 * Unavailable features are dropped and remaining weights are renormalized.
 * Negative-example similarity is applied as a separate penalty.
 */
export function scoreCandidates(input: RankingInput): RankedCandidate[] {
  const now = input.now ?? Date.now();
  const prefs = input.formatPrefs ?? defaultFormatPrefs;
  const activeStates =
    input.asOf !== undefined
      ? input.states.filter((s) => s.updatedAt <= input.asOf!)
      : input.states;
  const stateMap = new Map(activeStates.map((s) => [s.videoId, s]));
  const allStateMap = new Map(input.states.map((s) => [s.videoId, s]));

  const knownCreators = new Set<string>();
  const creatorRatings = new Map<string, { pos: number; neg: number; done: number }>();
  const posVectors: Map<string, number>[] = [];
  const negVectors: Map<string, number>[] = [];

  for (const video of input.videos) {
    const state = stateMap.get(video.videoId);
    if (!state) continue;
    const key = creatorKey(video);
    if (state.disposition === "consumed" || state.rating !== 0) {
      if (key) knownCreators.add(key);
    }
    if (key) {
      const stats = creatorRatings.get(key) ?? { pos: 0, neg: 0, done: 0 };
      if (state.rating === 1) stats.pos++;
      if (state.rating === -1) stats.neg++;
      if (state.disposition === "consumed") stats.done++;
      if (stats.pos || stats.neg || stats.done) creatorRatings.set(key, stats);
    }
    if (state.rating === 1) {
      const vec = tokenize(videoText(video, state.tags));
      if (vec.size) posVectors.push(vec);
    } else if (state.rating === -1) {
      const vec = tokenize(videoText(video, state.tags));
      if (vec.size) negVectors.push(vec);
    }
  }

  const eligible = filterCandidates(input.candidates, input.states, input.rules);

  return eligible.map((candidate) => {
    const { video } = candidate;
    const state = allStateMap.get(video.videoId);
    const key = creatorKey(video);
    const unfamiliar = !!key && !knownCreators.has(key);

    // 1. Topic match (45%)
    const { score: topic, matched: matchedTopic } = topicScore(
      video,
      input.topics,
      candidate.topicId,
    );

    // 2. Positive example similarity (25%) — only when positive examples exist
    const vec = posVectors.length || negVectors.length ? tokenize(videoText(video)) : undefined;
    const similarity =
      posVectors.length && vec
        ? Math.max(...posVectors.map((pv) => cosineSimilarity(vec, pv)))
        : undefined;

    // 3. Creator affinity (15%) — only when creator has prior ratings/completions
    const cStats = key ? creatorRatings.get(key) : undefined;
    const affinity = cStats
      ? Math.max(
          0,
          Math.min(
            1,
            (cStats.pos * 1 + cStats.done * 0.5) /
              (cStats.pos + cStats.neg + cStats.done * 0.5 || 1),
          ),
        )
      : undefined;

    // 4. Freshness (15%) — omitted when candidate or matched topic is evergreen
    const isEvergreen = Boolean(
      candidate.evergreen ||
        candidate.source === "evergreen" ||
        matchedTopic?.evergreen,
    );
    const freshness = isEvergreen
      ? undefined
      : freshnessScore(candidate.publishedAt, now);

    // Weighted average with renormalization over available features
    const weighted: [number, number][] = [];
    if (topic !== undefined) weighted.push([0.45, topic]);
    if (similarity !== undefined) weighted.push([0.25, similarity]);
    if (affinity !== undefined) weighted.push([0.15, affinity]);
    if (freshness !== undefined) weighted.push([0.15, freshness]);

    const weightSum = weighted.reduce((acc, [w]) => acc + w, 0);
    let score =
      weightSum > 0
        ? weighted.reduce((acc, [w, v]) => acc + (w / weightSum) * v, 0)
        : 0.5;

    // Explicit rating on this exact video also influences score
    if (state?.rating === 1) score = Math.min(1, score + 0.2);

    // Negative example penalty (applied separately)
    let negativePenalty = 0;
    if (negVectors.length && vec) {
      negativePenalty =
        0.35 * Math.max(...negVectors.map((nv) => cosineSimilarity(vec, nv)));
    }
    if (state?.rating === -1) negativePenalty = Math.max(negativePenalty, 0.5);
    score = Math.max(0, Math.min(1, score - negativePenalty));

    // Human-readable reasons sorted by contribution
    const reasons: string[] = [];
    if (matchedTopic && (topic ?? 0) > 0)
      reasons.push(`Topic: ${matchedTopic.label}`);
    if (similarity !== undefined && similarity >= 0.2)
      reasons.push("Similar to liked episodes");
    if (affinity !== undefined && affinity >= 0.6)
      reasons.push("Liked channel");
    if (unfamiliar) reasons.push("New channel");
    if (isEvergreen) reasons.push("Evergreen");
    else if (freshness !== undefined && freshness >= 0.6)
      reasons.push("Recent upload");
    if (state?.rating === 1) reasons.push("You rated this More");
    if (state?.rating === -1) reasons.push("You rated this Less");
    if (negativePenalty >= 0.15 && state?.rating !== -1)
      reasons.push("Similar to disliked episode");
    if (!reasons.length) reasons.push("Eligible candidate");

    return {
      candidate,
      score,
      format: classifyFormat(video, prefs),
      unfamiliar,
      matchedTopic,
      reasons: reasons.slice(0, 3),
      rating: state?.rating ?? 0,
      revision: state?.revision ?? 0,
      features: {
        topic,
        similarity,
        affinity,
        freshness,
        negativePenalty,
      },
    };
  });
}

/**
 * Select up to 12 daily candidates:
 * - Reserve 2 slots for unfamiliar channels (1 per channel)
 * - Cap at 2 per channel and 3 per topic
 * - Relax diversity limits only when the eligible pool is small
 * - Never relaxes explicit block rules (already hard-filtered)
 */
export function selectDaily(
  scored: RankedCandidate[],
  limit = 12,
): RankedCandidate[] {
  const ranked = [...scored].sort(
    (a, b) =>
      b.score - a.score || b.candidate.publishedAt - a.candidate.publishedAt,
  );
  const picks: RankedCandidate[] = [];
  const chosen = new Set<string>();
  const channelCounts = new Map<string, number>();
  const topicCounts = new Map<string, number>();

  function fill(
    target: number,
    channelCap: number,
    topicCap: number,
    unfamiliarOnly: boolean,
  ) {
    for (const item of ranked) {
      if (picks.length >= target) break;
      const id = item.candidate.video.videoId;
      if (chosen.has(id)) continue;
      if (unfamiliarOnly && (!item.unfamiliar || item.rating < 0)) continue;
      const chKey = creatorKey(item.candidate.video) || id;
      if ((channelCounts.get(chKey) ?? 0) >= channelCap) continue;
      const tKey = item.matchedTopic?.id;
      if (tKey && (topicCounts.get(tKey) ?? 0) >= topicCap) continue;
      picks.push(item);
      chosen.add(id);
      channelCounts.set(chKey, (channelCounts.get(chKey) ?? 0) + 1);
      if (tKey) topicCounts.set(tKey, (topicCounts.get(tKey) ?? 0) + 1);
    }
  }

  // 1. Reserve 2 slots for unfamiliar channels
  fill(Math.min(2, limit), 1, 3, true);
  // 2. Fill remaining up to 12 with 2/channel and 3/topic caps
  fill(limit, 2, 3, false);
  // 3. Relax topic cap first while keeping 2/channel cap
  fill(limit, 2, limit, false);
  // 4. Relax channel cap only if pool is still small
  fill(limit, limit, limit, false);

  return picks;
}

export function chronologicalDaily(
  scored: RankedCandidate[],
  limit?: number,
): RankedCandidate[] {
  const sorted = [...scored].sort(
    (a, b) => b.candidate.publishedAt - a.candidate.publishedAt,
  );
  return limit !== undefined ? sorted.slice(0, limit) : sorted;
}

export function utcDay(ms = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Deterministic daily alternation between ranked and chronological baseline.
 */
export function resolvePolicy(mode: PolicyMode, day = utcDay()): PolicyName {
  if (mode === "ranked" || mode === "chronological") return mode;
  const epochDay = Math.floor(Date.parse(day + "T00:00:00Z") / 86_400_000);
  return Math.abs(epochDay) % 2 === 0 ? "ranked" : "chronological";
}

function computeBreakdown(
  impressions: EvalImpression[],
  outcomes: EvalOutcome[],
): PolicyBreakdown {
  const days = new Set(impressions.map((i) => i.day)).size;
  const useful = outcomes.filter((o) => o.kind === "more" || o.kind === "save");
  const usefulRatings = outcomes.filter((o) => o.kind === "more").length;
  const usefulPer10 =
    impressions.length > 0
      ? Number(((usefulRatings / impressions.length) * 10).toFixed(2))
      : null;

  const newChannels = new Set(
    outcomes
      .filter((o) => o.kind === "more" && o.unfamiliar && o.channelKey)
      .map((o) => o.channelKey),
  ).size;

  // Time to first useful choice per day
  const firstImpressionByDay = new Map<string, number>();
  for (const imp of impressions) {
    const prev = firstImpressionByDay.get(imp.day);
    if (prev === undefined || imp.shownAt < prev)
      firstImpressionByDay.set(imp.day, imp.shownAt);
  }
  const firstUsefulByDay = new Map<string, number>();
  for (const out of useful) {
    const prev = firstUsefulByDay.get(out.day);
    if (prev === undefined || out.at < prev) firstUsefulByDay.set(out.day, out.at);
  }
  const deltas: number[] = [];
  for (const [day, uAt] of firstUsefulByDay) {
    const iAt = firstImpressionByDay.get(day);
    if (iAt !== undefined && uAt >= iAt) deltas.push((uAt - iAt) / 1000);
  }
  deltas.sort((a, b) => a - b);
  const medianTimeToUsefulSec = deltas.length
    ? Number(deltas[Math.floor(deltas.length / 2)].toFixed(1))
    : null;

  // Unwanted repeats: video shown again after a prior "less" or "dismiss" outcome
  const rejectedAt = new Map<string, number>();
  for (const out of outcomes) {
    if (out.kind === "less" || out.kind === "dismiss") {
      const prev = rejectedAt.get(out.videoId);
      if (prev === undefined || out.at < prev) rejectedAt.set(out.videoId, out.at);
    }
  }
  let unwantedRepeats = 0;
  for (const imp of impressions) {
    const rAt = rejectedAt.get(imp.videoId);
    if (rAt !== undefined && imp.shownAt > rAt) unwantedRepeats++;
  }

  return {
    impressions: impressions.length,
    days,
    usefulRatings,
    usefulPer10,
    newChannelsDiscovered: newChannels,
    medianTimeToUsefulSec,
    unwantedRepeats,
  };
}

export function evaluatePolicies(log: EvalLog): Record<PolicyName, PolicyReport> {
  const build = (policy: PolicyName): PolicyReport => {
    const imps = log.impressions.filter((i) => i.policy === policy);
    const outs = log.outcomes.filter((o) => o.policy === policy);
    return {
      policy,
      overall: computeBreakdown(imps, outs),
      shared: computeBreakdown(
        imps.filter((i) => i.source === "home"),
        outs.filter((o) => o.source === "home"),
      ),
      newSources: computeBreakdown(
        imps.filter((i) => i.source !== "home"),
        outs.filter((o) => o.source !== "home"),
      ),
    };
  };
  return {
    ranked: build("ranked"),
    chronological: build("chronological"),
  };
}
