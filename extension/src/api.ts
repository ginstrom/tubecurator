export type Video = {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number | null;
  channelId?: string;
};
export type Method = "watched" | "summarized" | "external";
export type State = {
  videoId: string;
  disposition: "inbox" | "consumed" | "dismissed";
  method: Method | null;
  consumedAt: number | null;
  rating: -1 | 0 | 1;
  pendingSummary: false;
  revision: number;
  updatedAt: number;
};
export type Settings = {
  paused: boolean;
  hideMixes: boolean;
  hideShorts: boolean;
  hidePlayables: boolean;
  revision: number;
};
export type Query =
  | { type: "LOOKUP"; ids: string[] }
  | {
      type: "APPLY";
      actionId: string;
      video: Video;
      intent: Method | "dismiss" | "restore";
      expectedRevision: number;
    }
  | { type: "UNDO"; actionId: string; targetActionId: string }
  | { type: "LIST"; cursor?: string }
  | { type: "SET"; key: Exclude<keyof Settings, "revision">; value: boolean };
export type Replies = {
  LOOKUP: { states: Record<string, State>; settings: Settings };
  APPLY: { ok: boolean; state: State };
  UNDO: { ok: boolean; state: State };
  LIST: { items: { video: Video; state: State }[]; cursor?: string };
  SET: Settings;
};
export function send<T extends Query>(query: T): Promise<Replies[T["type"]]> {
  return browser.runtime.sendMessage(query);
}
export type Counts = {
  mix: number;
  shorts: number;
  playables: number;
  consumed: number;
  dismissed: number;
  revealed: boolean;
};
export type PageQuery = { type: "COUNTS" | "REVEAL"; tabId?: number };
export type Change = { ids?: string[] }; // absent ids means refresh settings and all
