import { validTags } from "../domain/tags";
import type { Rule, State, Video } from "../api";
import { ruleKey, validState } from "../db/backup";
import { fields, integer, validRule, validVideo } from "../db/validation";

export const prefs = [
  "paused",
  "hideMixes",
  "hideShorts",
  "hidePlayables",
] as const;
export type Value =
  | { kind: "preference"; key: (typeof prefs)[number]; value: boolean }
  | { kind: "rule"; rule: Rule; removed: boolean }
  | { kind: "tags"; video: Video; tags: string[] }
  | { kind: "rating"; video: Video; rating: State["rating"] }
  | ({ kind: "status"; video: Video } & Pick<
      State,
      "disposition" | "consumedAt" | "method" | "pendingSummary"
    >);
export type Action = {
  actionId: string;
  entityId: string;
  base: number;
  parent?: string;
  value: Value;
  resolve: boolean;
};
export type Change = {
  actionId: string;
  entityId: string;
  revision: number;
  seq: number;
  value: Value;
  alternatives: Value[];
  deviceId: string;
};
export type Config = {
  origin: string;
  deviceId: string;
  token: string;
  cursor: number;
  session: string;
  lastSuccess?: number;
  failed?: boolean;
};
export function entity(v: Value) {
  return (
    v.kind +
    ":" +
    (v.kind === "rule"
      ? ruleKey(v.rule)
      : v.kind === "preference"
        ? v.key
        : v.video.videoId)
  );
}
export function status(
  video: Video,
  { disposition, method, pendingSummary, consumedAt }: State,
): Value {
  return {
    kind: "status",
    video,
    disposition,
    method,
    pendingSummary,
    consumedAt,
  };
}
function valid(v: Value) {
  if (!v || typeof v !== "object") return false;
  switch (v.kind) {
    case "rule":
      return (
        fields(v, "kind rule removed") &&
        validRule(v.rule) &&
        typeof v.removed === "boolean"
      );
    case "preference":
      return (
        fields(v, "kind key value") &&
        prefs.includes(v.key) &&
        typeof v.value === "boolean"
      );
    case "tags":
      return (
        fields(v, "kind video tags") && validVideo(v.video) && validTags(v.tags)
      );
    case "rating":
      return (
        fields(v, "kind video rating") &&
        validVideo(v.video) &&
        [-1, 0, 1].includes(v.rating)
      );
    case "status": {
      const { kind, video, ...rest } = v;
      return (
        fields(rest, "disposition method pendingSummary consumedAt") &&
        validVideo(video) &&
        validState({
          ...rest,
          videoId: video.videoId,
          rating: 0,
          revision: 1,
          updatedAt: 1,
        })
      );
    }
    default:
      return false;
  }
}
export function checkPage(page: Change[], after: number) {
  if (!Array.isArray(page) || page.length > 100) throw Error("Invalid page");
  for (const change of page) {
    if (
      !integer(change.seq) ||
      change.seq !== ++after ||
      change.revision !== change.seq ||
      typeof change.actionId !== "string" ||
      typeof change.deviceId !== "string" ||
      !Array.isArray(change.alternatives) ||
      ![change.value, ...change.alternatives].every(
        (v) => valid(v) && entity(v) === change.entityId,
      )
    )
      throw Error("Invalid change");
  }
}
export function originOf(url: string) {
  const u = new URL(url);
  if (
    u.protocol !== "https:" ||
    u.origin !== url.replace(/\/$/, "") ||
    u.hostname.includes("*")
  )
    throw Error("Enter an HTTPS origin without a path.");
  return u.origin;
}
export function permissions(origin: string): browser.permissions.Permissions {
  return {
    origins: [
      new URL(origin).protocol + "//" + new URL(origin).hostname + "/*",
    ],
    data_collection: [
      "browsingActivity",
      "websiteActivity",
      "websiteContent",
      "authenticationInfo",
    ],
  };
}
