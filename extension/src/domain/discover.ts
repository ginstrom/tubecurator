import type { Observation, PickItem, Rule, State, Video } from "../api";
import { matches, normalize } from "./rules";

function creator(video: Video) {
  return video.channelId || normalize(video.channel.trim());
}

export function discover(
  events: Observation[],
  videos: Video[],
  states: State[],
  rules: Rule[],
) {
  const library = new Map(states.map((state) => [state.videoId, state]));
  const known = new Set<string>(),
    liked = new Set<string>();
  for (const video of videos) {
    const state = library.get(video.videoId);
    if (state?.disposition === "consumed" || state?.rating)
      known.add(creator(video));
    if (state?.rating === 1) liked.add(creator(video));
  }
  const latest = new Map<string, PickItem>();
  let visible = 0;
  for (const { kind, video, at } of events) {
    if (kind !== "visible") continue;
    visible++;
    const id = video.videoId;
    if ((latest.get(id)?.at ?? -1) >= at) continue;
    const state = library.get(id);
    const channel = creator(video);
    latest.set(id, {
      video,
      at,
      unfamiliar: !!channel && !known.has(channel),
      likedChannel: !!channel && liked.has(channel),
      rating: state?.rating ?? 0,
      revision: state?.revision ?? 0,
    });
  }
  const items = [...latest.values()]
    .filter(({ video }) => {
      const state = library.get(video.videoId);
      return (
        (!state || state.disposition === "inbox") &&
        !rules.some((rule) => matches(rule, video))
      );
    })
    .sort((a, b) => b.at - a.at);
  return { visible, filtered: events.length - visible, items };
}

// Start with two different unfamiliar creators, then fill by explicit
// preference and recency. Relax the creator limit only for a small pool.
export function shortlist(items: PickItem[]) {
  const score = (item: PickItem) => item.rating * 2 + Number(item.likedChannel);
  const ranked = [...items].sort((a, b) => score(b) - score(a) || b.at - a.at);
  const picks = new Set<PickItem>();
  const counts = new Map<string, number>();
  function fill(limit: number, cap: number, novel: boolean) {
    for (const item of ranked) {
      if (picks.size >= limit) break;
      if (picks.has(item) || (novel && (!item.unfamiliar || item.rating < 0)))
        continue;
      const key = creator(item.video) || item.video.videoId;
      const n = counts.get(key) ?? 0;
      if (n >= cap) continue;
      picks.add(item);
      counts.set(key, n + 1);
    }
  }
  fill(2, 1, true);
  fill(12, 2, false);
  fill(12, 12, false);
  return [...picks];
}
