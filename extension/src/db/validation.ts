import type { Rule } from "../api";
export const id = (value: unknown) =>
  typeof value === "string" && /^[\w-]{11}$/.test(value);
export const integer = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
export function fields(
  value: unknown,
  names: string,
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => names.split(" ").includes(key))
  );
}
export function validVideo(v: unknown) {
  return (
    fields(
      v,
      "videoId title channel durationSec channelId channelHandle uploadAge",
    ) &&
    id(v.videoId) &&
    typeof v.title === "string" &&
    v.title.length <= 1024 &&
    typeof v.channel === "string" &&
    v.channel.length <= 256 &&
    (v.durationSec === null || integer(v.durationSec)) &&
    (v.channelHandle === undefined ||
      (typeof v.channelHandle === "string" &&
        /^@[\p{L}\p{M}\p{N}_.·-]{1,100}$/u.test(v.channelHandle))) &&
    (v.uploadAge === undefined ||
      (typeof v.uploadAge === "string" &&
        v.uploadAge.length > 0 &&
        v.uploadAge.length <= 80 &&
        !/\p{Cc}/u.test(v.uploadAge))) &&
    (v.channelId === undefined ||
      (typeof v.channelId === "string" && /^[\w-]{1,64}$/.test(v.channelId)))
  );
}

export function validRule(rule: unknown): rule is Rule {
  if (!fields(rule, "kind value") || typeof rule.value !== "string")
    return false;
  switch (rule.kind) {
    case "channel":
      return /^UC[\w-]{22}$/.test(rule.value);
    case "playlist":
      return /^[\w-]{2,128}$/.test(rule.value);
    case "title":
      return (
        rule.value.length > 0 &&
        rule.value.length <= 200 &&
        rule.value.trim() === rule.value
      );
    default:
      return false;
  }
}
