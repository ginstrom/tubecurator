import type { Query } from "../api";
type Caller = "page" | "home";

export function classify(url: string, root: string): Caller | undefined {
  const source = new URL(url);
  if (source.origin === "https://www.youtube.com") return "home";
  if (
    ["dashboard.html", "popup.html", "demo.html"].some(
      (page) => source.href.split(/[?#]/)[0] === root + page,
    )
  )
    return "page";
}

const id = (value: unknown) =>
  typeof value === "string" && /^[\w-]{11}$/.test(value);
const uuid = (value: unknown) =>
  typeof value === "string" &&
  /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
const integer = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function fields(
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
function validVideo(v: unknown) {
  return (
    fields(v, "videoId title channel durationSec channelId") &&
    id(v.videoId) &&
    typeof v.title === "string" &&
    v.title.length <= 1024 &&
    typeof v.channel === "string" &&
    v.channel.length <= 256 &&
    (v.durationSec === null || integer(v.durationSec)) &&
    (v.channelId === undefined ||
      (typeof v.channelId === "string" && /^[\w-]{1,64}$/.test(v.channelId)))
  );
}
function validCursor(cursor: unknown) {
  if (cursor === undefined) return true;
  if (typeof cursor !== "string" || cursor.length > 64) return false;
  const key = JSON.parse(cursor);
  return (
    Array.isArray(key) && key.length === 2 && integer(key[0]) && id(key[1])
  );
}
function valid(input: unknown, caller: Caller): input is Query {
  if (!input || typeof input !== "object") return false;
  const q = input as Record<string, unknown>;
  switch (q.type) {
    case "LOOKUP":
      return (
        fields(q, "type ids") &&
        Array.isArray(q.ids) &&
        q.ids.length <= 100 &&
        Array.from(q.ids).every(id)
      );
    case "APPLY":
      return (
        fields(q, "type actionId video intent expectedRevision") &&
        uuid(q.actionId) &&
        validVideo(q.video) &&
        integer(q.expectedRevision) &&
        typeof q.intent === "string" &&
        ["watched", "summarized", "external", "dismiss", "restore"].includes(
          q.intent,
        )
      );
    case "UNDO":
      return (
        fields(q, "type actionId targetActionId") &&
        uuid(q.actionId) &&
        uuid(q.targetActionId)
      );
    case "LIST":
      return (
        caller === "page" && fields(q, "type cursor") && validCursor(q.cursor)
      );
    case "SET":
      return (
        caller === "page" &&
        fields(q, "type key value") &&
        (q.key === "paused" ||
          q.key === "hideMixes" ||
          q.key === "hideShorts" ||
          q.key === "hidePlayables") &&
        typeof q.value === "boolean"
      );
    default:
      return false;
  }
}
export function validate(q: unknown, caller?: Caller) {
  if (!caller || !valid(q, caller)) throw Error("Invalid TubeCurator request");
  return q;
}
