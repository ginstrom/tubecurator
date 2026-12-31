import type { RatingIntent } from "./domain/ratings";
export type Video = {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number | null;
  channelId?: string;
  channelHandle?: string;
  uploadAge?: string;
};
export type Method = "watched" | "summarized" | "external";
export type State = {
  videoId: string;
  disposition: "inbox" | "saved" | "consumed" | "dismissed";
  method: Method | null;
  consumedAt: number | null;
  tags?: string[];
  rating: -1 | 0 | 1;
  pendingSummary: boolean;
  revision: number;
  updatedAt: number;
};
export type Rule = { kind: "title" | "channel" | "playlist"; value: string };
export type Preview = {
  exportedAt: number;
  videos: number;
  rules: number;
  ratings: number;
  summaries?: number;
  empty: boolean;
};
export type Settings = {
  rules?: Rule[];
  paused: boolean;
  hideMixes: boolean;
  hideShorts: boolean;
  hidePlayables: boolean;
  revision: number;
};
export type Observation = {
  session: string;
  kind: "visible" | "filtered";
  video: Video;
  at: number;
};
export type PickItem = {
  video: Video;
  at: number;
  unfamiliar: boolean;
  likedChannel: boolean;
  rating: State["rating"];
  revision: number;
};
export type Query =
  | { type: "RECORDING"; enabled: boolean }
  | { type: "ERASE" }
  | { type: "DISCOVER" }
  | {
      type: "OBSERVE";
      token: string;
      session: string;
      kind: Observation["kind"];
      video: Video;
    }
  | { type: "RULE"; rule: Rule; remove: boolean }
  | { type: "EXPORT" }
  | { type: "PREVIEW" | "IMPORT"; json: string }
  | { type: "LOOKUP"; ids: string[] }
  | {
      type: "APPLY";
      actionId: string;
      video: Video;
      intent:
        | { tags: string[] }
        | RatingIntent
        | Method
        | "save"
        | "queue"
        | "dismiss"
        | "restore";
      expectedRevision: number;
    }
  | { type: "UNDO"; actionId: string; targetActionId: string }
  | { type: "LIST"; saved?: boolean; cursor?: string }
  | {
      type: "SET";
      key: Exclude<keyof Settings, "revision" | "rules">;
      value: boolean;
    };
export type Replies = {
  RECORDING: boolean;
  ERASE: boolean;
  OBSERVE: boolean;
  DISCOVER: {
    enabled: boolean;
    visible: number;
    filtered: number;
    items: PickItem[];
    signals?: {
      videos: Video[];
      states: State[];
      rules: Rule[];
    };
  };
  RULE: Settings;
  EXPORT: string;
  PREVIEW: Preview;
  IMPORT: Preview;
  LOOKUP: { token?: string; states: Record<string, State>; settings: Settings };
  APPLY: { ok: boolean; state: State };
  UNDO: { ok: boolean; state: State };
  LIST: { items: { video: Video; state: State }[]; cursor?: string };
  SET: Settings;
};
export function send<T extends Query>(query: T): Promise<Replies[T["type"]]> {
  return browser.runtime.sendMessage(query);
}
export type Counts = {
  custom: number;
  mix: number;
  shorts: number;
  playables: number;
  consumed: number;
  saved: number;
  dismissed: number;
  revealed: boolean;
};
export type PageQuery = { type: "COUNTS" | "REVEAL"; tabId?: number };
export type Change = { ids?: string[] }; // absent ids means refresh settings and all
