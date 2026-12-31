import type { Rule } from "../api";
export const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
export function matches(
  rule: Rule,
  item: { title: string; channelId?: string; playlistId?: string },
) {
  switch (rule.kind) {
    case "title":
      return normalize(item.title).includes(normalize(rule.value));
    case "channel":
      return item.channelId === rule.value;
    case "playlist":
      return item.playlistId === rule.value;
  }
}
