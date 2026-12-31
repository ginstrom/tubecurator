export const ratings = [
  { intent: "clearRating", value: 0, label: "Unrated" },
  { intent: "more", value: 1, label: "More like this" },
  { intent: "less", value: -1, label: "Less like this" },
] as const;

export type RatingIntent = (typeof ratings)[number]["intent"];
export function isRating(intent: string): intent is RatingIntent {
  return ratings.some((choice) => choice.intent === intent);
}
