import { validTags } from "../domain/tags";
import { fitsBackup } from "../domain/limits";
import type { Rule, Settings, State, Video } from "../api";
import type { LlmPart, Part, Quote, Summary } from "../domain/summary";
import { normalize } from "../domain/rules";
import { fields, id, integer, validVideo, validRule } from "./validation";

export type StoredVideo = Video & {
  firstSeen: number;
  lastSeen: number;
  source: "home";
};
export function ruleKey(rule: Rule) {
  return (
    rule.kind +
    ":" +
    (rule.kind === "title" ? normalize(rule.value) : rule.value)
  );
}

function counts(states: State[], settings: Settings) {
  return {
    videos: states.length,
    ratings: states.filter((state) => state.rating !== 0).length,
    rules: settings.rules?.length ?? 0,
  };
}

export function encode(
  videos: StoredVideo[],
  states: State[],
  settings: Settings,
  summaries?: Summary[],
) {
  const baseCounts = counts(states, settings);
  const json = JSON.stringify({
    format: "TubeCurator",
    version: 1,
    exportedAt: Date.now(),
    counts: summaries
      ? { ...baseCounts, summaries: summaries.length }
      : baseCounts,
    videos,
    states,
    settings,
    ...(summaries ? { summaries } : {}),
  });
  if (!fitsBackup(json)) throw Error("Backup exceeds 32 MiB.");
  return json;
}

export function attachSummaries(json: string, summaries: Summary[]) {
  const data = JSON.parse(json) as Record<string, unknown> & {
    counts: Record<string, number>;
  };
  const out = JSON.stringify({
    ...data,
    counts: { ...data.counts, summaries: summaries.length },
    summaries,
  });
  if (!fitsBackup(out)) throw Error("Backup exceeds 32 MiB.");
  return out;
}

// History formats local days as four-digit years.
const timestamp = (value: unknown): value is number =>
  integer(value) && value < Date.UTC(10000, 0, 1);
const revision = (value: unknown) =>
  integer(value) && value < Number.MAX_SAFE_INTEGER;
function metadata(value: unknown): value is StoredVideo {
  if (
    !fields(
      value,
      "videoId title channel durationSec channelId channelHandle uploadAge firstSeen lastSeen source",
    )
  )
    return false;
  const { firstSeen, lastSeen, source, ...video } = value;
  return (
    timestamp(firstSeen) &&
    timestamp(lastSeen) &&
    source === "home" &&
    validVideo(video)
  );
}

export function validState(s: unknown): s is State {
  return (
    fields(
      s,
      "videoId disposition method consumedAt rating tags pendingSummary revision updatedAt",
    ) &&
    id(s.videoId) &&
    (s.tags === undefined || validTags(s.tags)) &&
    revision(s.revision) &&
    s.revision !== 0 &&
    timestamp(s.updatedAt) &&
    typeof s.pendingSummary === "boolean" &&
    (!s.pendingSummary || s.disposition === "saved") &&
    (s.rating === 0 || s.rating === 1 || s.rating === -1) &&
    (s.disposition === "consumed"
      ? (s.method === "watched" ||
          s.method === "summarized" ||
          s.method === "external") &&
        timestamp(s.consumedAt)
      : (s.disposition === "inbox" ||
          s.disposition === "saved" ||
          s.disposition === "dismissed") &&
        s.method === null &&
        s.consumedAt === null)
  );
}

function preferences(s: unknown): s is Settings {
  return (
    fields(s, "rules paused hideMixes hideShorts hidePlayables revision") &&
    typeof s.paused === "boolean" &&
    typeof s.hideMixes === "boolean" &&
    typeof s.hideShorts === "boolean" &&
    typeof s.hidePlayables === "boolean" &&
    revision(s.revision) &&
    (s.rules === undefined ||
      (Array.isArray(s.rules) &&
        s.rules.every(validRule) &&
        new Set(s.rules.map(ruleKey)).size === s.rules.length))
  );
}

function validQuote(q: unknown): q is Quote {
  return (
    fields(q, "text line time") &&
    typeof q.text === "string" &&
    q.text.length <= 2000 &&
    integer(q.line) &&
    q.line >= 1 &&
    (q.time === undefined || (typeof q.time === "string" && q.time.length <= 32))
  );
}

function validPart(p: unknown): p is Part | null {
  if (p === null) return true;
  return (
    fields(p, "main claim evidence uncertainty") &&
    validQuote(p.main) &&
    (p.claim === undefined || validQuote(p.claim)) &&
    (p.evidence === undefined || validQuote(p.evidence)) &&
    (p.uncertainty === undefined || validQuote(p.uncertainty))
  );
}

function validStringList(v: unknown): v is string[] {
  return (
    Array.isArray(v) &&
    v.length <= 32 &&
    v.every((s) => typeof s === "string" && s.length <= 2000)
  );
}

function validLlmPart(p: unknown): p is LlmPart | null {
  if (p === null) return true;
  return (
    fields(p, "thesis claims evidence uncertainty segments") &&
    typeof p.thesis === "string" &&
    p.thesis.length <= 4000 &&
    validStringList(p.claims) &&
    validStringList(p.evidence) &&
    validStringList(p.uncertainty) &&
    Array.isArray(p.segments) &&
    p.segments.length <= 32 &&
    p.segments.every(
      (s: unknown) =>
        fields(s, "time note") &&
        typeof s.note === "string" &&
        s.note.length <= 2000 &&
        (s.time === undefined ||
          (typeof s.time === "string" && s.time.length <= 32)),
    )
  );
}

export function validSummary(s: unknown): s is Summary {
  return (
    fields(
      s,
      "key video createdAt language model promptVersion parts kind llmParts notes",
    ) &&
    typeof s.key === "string" &&
    s.key.length > 0 &&
    s.key.length <= 512 &&
    validVideo(s.video) &&
    timestamp(s.createdAt) &&
    typeof s.language === "string" &&
    s.language.length > 0 &&
    s.language.length <= 16 &&
    typeof s.model === "string" &&
    s.model.length > 0 &&
    s.model.length <= 200 &&
    integer(s.promptVersion) &&
    s.promptVersion >= 1 &&
    Array.isArray(s.parts) &&
    s.parts.every(validPart) &&
    (s.kind === undefined ||
      s.kind === "local" ||
      s.kind === "llm" ||
      s.kind === "external") &&
    (s.llmParts === undefined ||
      (Array.isArray(s.llmParts) && s.llmParts.every(validLlmPart))) &&
    (s.notes === undefined ||
      (typeof s.notes === "string" && s.notes.length <= 100_000))
  );
}

export function decode(json: string) {
  const invalid = Error("Invalid or unsupported TubeCurator backup.");
  const data: unknown = JSON.parse(json);
  if (
    !fields(
      data,
      "format version exportedAt counts videos states settings summaries",
    ) ||
    data.format !== "TubeCurator" ||
    data.version !== 1 ||
    !timestamp(data.exportedAt) ||
    !fields(data.counts, "videos rules ratings summaries") ||
    !preferences(data.settings) ||
    !Array.isArray(data.videos) ||
    !data.videos.every(metadata) ||
    !Array.isArray(data.states) ||
    !data.states.every(validState)
  )
    throw invalid;
  let summaries: Summary[] | undefined;
  if (data.summaries !== undefined) {
    if (
      !Array.isArray(data.summaries) ||
      !data.summaries.every(validSummary) ||
      new Set(data.summaries.map((s) => s.key)).size !==
        data.summaries.length ||
      data.counts.summaries !== data.summaries.length
    )
      throw invalid;
    summaries = data.summaries;
  } else if (data.counts.summaries !== undefined) {
    throw invalid;
  }
  const { videos, states, settings } = data;
  const totals = counts(states, settings);
  const ids = new Set(videos.map((v) => v.videoId));
  if (
    ids.size !== videos.length ||
    states.length !== videos.length ||
    !states.every((s) => ids.delete(s.videoId)) ||
    totals.videos !== data.counts.videos ||
    totals.ratings !== data.counts.ratings ||
    totals.rules !== data.counts.rules
  )
    throw invalid;
  // Revisions are local concurrency tokens. A fresh profile has no undo
  // journal or pending edits that need to reference an extreme counter.
  for (const row of [settings, ...states]) {
    if (row.revision > 0xffffffff) row.revision = 1;
  }
  return {
    videos,
    states,
    settings,
    summaries,
    preview: {
      ...totals,
      ...(summaries ? { summaries: summaries.length } : {}),
      exportedAt: data.exportedAt,
    },
  };
}
