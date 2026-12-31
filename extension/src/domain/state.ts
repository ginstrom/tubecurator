import { ratings } from "./ratings";
import type { Query, State } from "../api";

export type Apply = Extract<Query, { type: "APPLY" }>;
export function initial(videoId: string): State {
  return {
    videoId,
    disposition: "inbox",
    method: null,
    consumedAt: null,
    rating: 0,
    pendingSummary: false,
    revision: 0,
    updatedAt: 0,
  };
}
export function transition(
  state: State,
  intent: Apply["intent"],
  now: number,
): State {
  if (typeof intent === "object")
    return {
      ...state,
      tags: intent.tags,
      revision: state.revision + 1,
      updatedAt: now,
    };
  const rating = ratings.find((choice) => choice.intent === intent);
  if (rating)
    return {
      ...state,
      rating: rating.value,
      revision: state.revision + 1,
      updatedAt: now,
    };
  const method =
    intent === "watched" || intent === "summarized" || intent === "external"
      ? intent
      : null;
  const disposition = method
    ? "consumed"
    : intent === "restore"
      ? "inbox"
      : intent === "dismiss"
        ? "dismissed"
        : "saved";
  return {
    ...state,
    disposition,
    method,
    consumedAt: method ? now : null,
    pendingSummary: intent === "queue",
    revision: state.revision + 1,
    updatedAt: now,
  };
}
