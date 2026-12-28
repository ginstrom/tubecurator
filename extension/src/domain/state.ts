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
  const method = intent === "restore" || intent === "dismiss" ? null : intent;
  return {
    ...state,
    disposition:
      intent === "restore"
        ? "inbox"
        : intent === "dismiss"
          ? "dismissed"
          : "consumed",
    method,
    consumedAt: method ? now : null,
    pendingSummary: false,
    revision: state.revision + 1,
    updatedAt: now,
  };
}
