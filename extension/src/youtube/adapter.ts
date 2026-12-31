import type { Video } from "../api";

const origin = "https://www.youtube.com";
export function home(url: URL) {
  return (
    (url.origin === origin && url.pathname === "/") ||
    (url.protocol === "moz-extension:" &&
      url.pathname === "/demo.html" &&
      !url.searchParams.has("away"))
  );
}

type Kind =
  | { kind: "video"; videoId: string }
  | { kind: "mix" | "playlist" | "short" | "unknown" };
export function classify(
  href: string,
  badges: string[] = [],
  playlist = false,
): Kind {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return { kind: "unknown" };
  }
  if (url.origin !== origin) return { kind: "unknown" };
  if (url.pathname.startsWith("/shorts/")) return { kind: "short" };
  if (!["/watch", "/playlist"].includes(url.pathname))
    return { kind: "unknown" };
  const list = url.searchParams.get("list");
  if (
    list?.startsWith("RD") &&
    (playlist ||
      (url.pathname === "/watch" &&
        url.searchParams.get("start_radio") === "1") ||
      badges.some((b) => /^(mix|ミックスリスト)$/i.test(b.trim())))
  )
    return { kind: "mix" };
  if (url.pathname === "/playlist" || playlist) return { kind: "playlist" };
  const videoId = url.searchParams.get("v");
  return videoId && /^[\w-]{11}$/.test(videoId)
    ? { kind: "video", videoId }
    : { kind: "unknown" };
}
export function parseDuration(s: string) {
  return /^(?:\d+:)?\d{1,2}:[0-5]\d$/.test(s)
    ? s.split(":").reduce((total, n) => total * 60 + Number(n), 0)
    : null;
}

const grid = "ytd-rich-grid-renderer";
const card = "ytd-rich-item-renderer, yt-lockup-view-model";
const shelf =
  "ytd-rich-shelf-renderer, ytd-shelf-renderer, ytd-rich-section-renderer";
const shortCard =
  "ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-reel-item-renderer";
const collection = shelf + ", ytd-reel-shelf-renderer";
const gameCard = "mini-game-card-view-model";
const gameShelf = "[is-mini-game-card-shelf]";
const candidate = [card, shortCard, gameCard, collection].join(",");
const titleLink =
  "a#video-title[href],a#video-title-link[href],h3 a[href],a.yt-lockup-metadata-view-model__title[href]";
const link = "a[href*='/watch?'],a[href*='/playlist?'],a[href*='/shorts/']";
const channel =
  "#channel-name, ytd-channel-name, .yt-content-metadata-view-model__metadata-row a";
const badges =
  ".badge, .yt-badge-shape__text, ytd-thumbnail-overlay-bottom-panel-renderer, ytd-badge-supported-renderer, yt-badge-shape";
const duration =
  ".duration, ytd-thumbnail-overlay-time-status-renderer, .yt-badge-shape--thumbnail .yt-badge-shape__text";
const playlist =
  "ytd-radio-renderer, ytd-playlist-renderer, ytd-compact-radio-renderer, .yt-lockup-view-model--collection";

export function removedCards(root: Element, remove: (node: Element) => void) {
  if (root.matches(candidate)) remove(root);
  root.querySelectorAll(candidate).forEach(remove);
}

export function candidates(
  root: Element,
  add: (node: Element) => void,
  deep = true,
) {
  function resolve(element: Element) {
    if (!element.closest(grid)) return;
    // Use the section wrapper so a filtered shelf leaves no heading or gap.
    const section =
      element.closest("ytd-rich-section-renderer") ??
      element.closest(collection);
    if (section) {
      add(section);
      return;
    }
    const outer = element.closest("ytd-rich-item-renderer") ?? element;
    add(outer);
  }
  const parent = root.closest(candidate);
  if (parent) resolve(parent);
  else if (deep) root.querySelectorAll(candidate).forEach(resolve);
}

export type Identity =
  | { kind: "video"; video: Video }
  | { kind: "mix" | "playlist"; title: string; playlistId: string }
  | { kind: "short" | "playable" | "other" };

function channelInfo(element: Element | null) {
  const anchor = element?.matches("a")
    ? element
    : element?.querySelector("a[href]");
  const url = URL.parse(anchor?.getAttribute("href") ?? "", origin);
  if (url?.origin !== origin) return {};
  const channelId = /^\/channel\/(UC[\w-]{22})\/?$/.exec(url.pathname)?.[1];
  if (channelId) return { channelId };
  if (url.pathname.startsWith("/@")) {
    try {
      const channelHandle = decodeURIComponent(
        url.pathname.slice(1).replace(/\/$/, ""),
      );
      if (/^@[\p{L}\p{M}\p{N}_.·-]{1,100}$/u.test(channelHandle))
        return { channelHandle };
    } catch {
      /* Ignore malformed escapes on a partially rendered card. */
    }
  }
  return {};
}

// Keep the original relative label. Rounded ages don't identify a publication date.
function uploadLabel(node: Element) {
  for (const part of node.querySelectorAll(
    "#metadata-line > span, .yt-content-metadata-view-model__metadata-text",
  )) {
    const label = part.textContent?.trim().replace(/\s+/g, " ") ?? "";
    if (
      label.length <= 80 &&
      /^(?:(?:(?:streamed|premiered) )?\d+ (?:second|minute|hour|day|week|month|year)s? ago|\d+\s*(?:秒|分|時間|日|週間|か月|ヶ月|カ月|年)前(?:に(?:配信|公開|プレミア公開))?)$/i.test(
        label,
      )
    )
      return label;
  }
}

function hasPlayable(node: Element) {
  if (node.matches(gameCard) || node.querySelector(gameCard)) return true;
  return Array.from(node.querySelectorAll('a[href*="/playables"]')).some(
    (a) => {
      const url = URL.parse(a.getAttribute("href")!, origin);
      return (
        url?.origin === origin && /^\/playables(?:\/|$)/.test(url.pathname)
      );
    },
  );
}

export function identify(node: Element): Identity {
  if (node.closest(grid) && node.matches(collection)) {
    const links = Array.from(node.querySelectorAll("a[href]"), (a) =>
      a.getAttribute("href")!,
    );
    const videos = links.filter((href) =>
      /^(?:https:\/\/www\.youtube\.com)?\/(watch\?|playlist\?|shorts\/)/.test(
        href,
      ),
    );
    if (
      node.matches(gameShelf) ||
      node.querySelector(gameShelf) ||
      hasPlayable(node)
    )
      return { kind: videos.length ? "other" : "playable" };
    const allShorts =
      videos.length > 0 &&
      videos.every((href) => classify(href).kind === "short");
    const marked =
      node.matches("ytd-reel-shelf-renderer,[is-shorts]") ||
      node.querySelector("ytd-reel-shelf-renderer,[is-shorts]," + shortCard);
    return {
      kind:
        allShorts && (marked || (videos.length > 1 && new Set(videos).size > 1))
          ? "short"
          : "other",
    };
  }
  if (
    !node.closest(grid) ||
    node.closest(shelf) ||
    node.querySelector(shelf) ||
    node.querySelectorAll(card).length > 1
  )
    return { kind: "other" };
  if (!node.querySelector(link) && hasPlayable(node))
    return { kind: "playable" };
  const title = node.querySelector(titleLink);
  const anchor = title ?? node.querySelector(link);
  if (!anchor) return { kind: "other" };
  const text = (el: Element | null) => el?.textContent?.trim() ?? "";
  const info = classify(
    anchor.getAttribute("href")!,
    Array.from(
      node.querySelectorAll(badges),
      (b) => text(b) || b.getAttribute("aria-label") || "",
    ),
    node.matches(playlist) || !!node.querySelector(playlist),
  );
  if (info.kind === "short") return { kind: "short" };

  const name =
    text(title) ||
    anchor.getAttribute("title") ||
    anchor.getAttribute("aria-label");
  if (info.kind === "playlist" || info.kind === "mix") {
    const playlistId = new URL(
      anchor.getAttribute("href")!,
      origin,
    ).searchParams.get("list");
    if (!playlistId || !/^[\w-]{2,128}$/.test(playlistId))
      return { kind: "other" };
    return {
      kind: info.kind,
      playlistId,
      title: name?.slice(0, 500) ?? "",
    };
  }
  if (!name || info.kind !== "video") return { kind: "other" };
  const creator = node.querySelector(channel);
  const uploadAge = uploadLabel(node);
  return {
    kind: "video",
    video: {
      videoId: info.videoId,
      title: name.slice(0, 500),
      channel: text(creator).slice(0, 200),
      ...channelInfo(creator),
      ...(uploadAge ? { uploadAge } : {}),
      durationSec: parseDuration(text(node.querySelector(duration))),
    },
  };
}
