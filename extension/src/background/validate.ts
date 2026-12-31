import { validTags } from "../domain/tags";
import { isRating } from "../domain/ratings";
import { fitsBackup } from "../domain/limits";
import type { Query } from "../api";
import { fields, id, integer, validVideo, validRule } from "../db/validation";
type Caller = "page" | "home" | "popup" | "demo";

export function classify(url: string, root: string): Caller | undefined {
  const source = new URL(url);
  if (source.origin === "https://www.youtube.com") return "home";
  const page = source.href.split(/[?#]/)[0];
  if (page === root + "dashboard.html") return "page";
  if (page === root + "popup.html") return "popup";
  if (page === root + "demo.html") return "demo";
}

const uuid = (value: unknown) =>
  typeof value === "string" &&
  /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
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
    case "OBSERVE":
      return (
        (caller === "home" || caller === "demo") &&
        fields(q, "type token session kind video") &&
        uuid(q.token) &&
        uuid(q.session) &&
        (q.kind === "visible" || q.kind === "filtered") &&
        validVideo(q.video)
      );
    case "RECORDING":
      return (
        caller === "page" &&
        fields(q, "type enabled") &&
        typeof q.enabled === "boolean"
      );
    case "DISCOVER":
    case "ERASE":
    case "EXPORT":
      return caller === "page" && fields(q, "type");
    case "PREVIEW":
    case "IMPORT":
      return (
        caller === "page" &&
        fields(q, "type json") &&
        typeof q.json === "string" &&
        fitsBackup(q.json)
      );
    case "RULE":
      return (
        fields(q, "type rule remove") &&
        validRule(q.rule) &&
        typeof q.remove === "boolean" &&
        (caller === "page" ||
          (!q.remove && (caller === "home" || caller === "demo")))
      );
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
        ((caller === "page" &&
          fields(q.intent, "tags") &&
          validTags(q.intent.tags)) ||
          (typeof q.intent === "string" &&
            ((isRating(q.intent) && caller !== "popup") ||
              (q.intent === "queue" && caller === "page") ||
              [
                "watched",
                "summarized",
                "external",
                "dismiss",
                "restore",
                "save",
              ].includes(q.intent))))
      );
    case "UNDO":
      return (
        fields(q, "type actionId targetActionId") &&
        uuid(q.actionId) &&
        uuid(q.targetActionId)
      );
    case "LIST":
      return (
        caller === "page" &&
        fields(q, "type cursor saved") &&
        (q.saved === undefined || typeof q.saved === "boolean") &&
        validCursor(q.cursor)
      );
    case "SET":
      return (
        (caller === "page" || caller === "popup") &&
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
