import {
  send,
  type Counts,
  type Settings,
  type State,
  type Change,
  type PageQuery,
} from "../api";
import {
  removedCards,
  candidates,
  home,
  identify,
  type Identity,
} from "../youtube/adapter";
import { filter, subject } from "./filter";
import { matches } from "../domain/rules";
import {
  previewDialog,
  button,
  controls,
  panel,
  style,
  type Intent,
} from "./ui";

import { ratings } from "../domain/ratings";
type Entry = {
  rating?: State["rating"];
  identity: Identity;
  revision: number;
  generation: number;
  bar?: HTMLElement;
  label?: string;
  reason?: Exclude<keyof Counts, "revealed">;
};
import { Impressions } from "./impressions";
let impressions: Impressions | undefined;
let consent: string | undefined;
let session: string;
let request = 0,
  applied = 0;
function recording(token?: string) {
  if (consent === token) return;
  impressions?.dispose();
  consent = token;
  impressions = token ? new Impressions(token, session) : undefined;
}
const entries = new WeakMap<Element, Entry>();
const cards = new Set<Element>();
const pending = new Set<Element>();
let frame = 0;
let visit = 0;
let active = false;
let revealed = false;
let sheet: HTMLElement | undefined;
let toast: HTMLElement | undefined;
let empty: HTMLElement | undefined;
let settings: Settings = {
  paused: false,
  hideMixes: true,
  hideShorts: true,
  hidePlayables: true,
  revision: -1,
};
let preview: HTMLDialogElement | undefined;
function clear(node: Element) {
  const entry = entries.get(node);
  if (!entry) return;
  impressions?.remove(node);
  entry.bar?.remove();
  node.removeAttribute("data-tc-hidden");
  entries.delete(node);
  cards.delete(node);
}
function notify(text: string, label?: string, action?: () => void) {
  toast?.remove();
  const box = panel();
  toast = box;
  box.dataset.tcToast = "";
  box.setAttribute("role", "status");
  box.textContent = text;
  if (label && action)
    box.append(
      button(label, () => {
        box.remove();
        action();
      }),
    );
  document.body.append(box);
  if (label !== "Retry") setTimeout(() => box.remove(), 10000);
  return box;
}
function counts() {
  const result: Counts = {
    custom: 0,
    mix: 0,
    shorts: 0,
    playables: 0,
    saved: 0,
    consumed: 0,
    dismissed: 0,
    revealed,
  };
  for (const node of cards) {
    const reason = entries.get(node)?.reason;
    if (reason) result[reason]++;
  }
  return result;
}
export function toggleReveal() {
  if (!active) return;
  revealed = !revealed;
  for (const node of cards)
    node.toggleAttribute(
      "data-tc-hidden",
      !revealed && !!entries.get(node)?.reason,
    );
  checkEmpty();
}
function checkEmpty() {
  const allHidden =
    cards.size > 0 && [...cards].every((n) => n.hasAttribute("data-tc-hidden"));
  if (!allHidden) {
    empty?.remove();
    empty = undefined;
  } else if (!empty) {
    empty = panel();
    empty.dataset.tcToast = "";
    empty.style.bottom = "90px";
    empty.append(button("Show hidden for this visit", toggleReveal));
    document.body.append(empty);
  }
}
function valid(token: number) {
  return active && visit === token && home(new URL(location.href));
}
function refresh(ids?: string[]) {
  for (const node of cards) {
    const info = entries.get(node)?.identity;
    if (!ids || (info?.kind === "video" && ids.includes(info.video.videoId)))
      queue(node);
  }
}
function conflict({ disposition }: State) {
  if (disposition === "inbox")
    return "Changed elsewhere. Check the card and try again.";
  if (disposition === "saved") return "Changed elsewhere. Check Saved to edit.";
  return `Changed elsewhere (${disposition}). Check History to edit.`;
}

async function undo(
  targetActionId: string,
  token: number,
  actionId = crypto.randomUUID(),
) {
  if (!valid(token)) return;
  try {
    const { ok, state } = await send({
      type: "UNDO",
      targetActionId,
      actionId,
    });
    if (!valid(token)) return;
    refresh([state.videoId]);
    notify(ok ? "Restored" : conflict(state));
  } catch {
    if (valid(token))
      notify("Undo failed.", "Retry", () =>
        undo(targetActionId, token, actionId),
      );
  }
}
async function apply(
  node: Element,
  entry: Entry,
  intent: Intent,
  token: number,
  actionId = crypto.randomUUID(),
  expectedRevision = entry.revision,
) {
  const info = entry.identity;
  if (
    !valid(token) ||
    info.kind !== "video" ||
    entry !== entries.get(node) ||
    JSON.stringify(identify(node)) !== JSON.stringify(info)
  )
    return;
  const id = info.video.videoId;
  const following = [
    ...document.querySelectorAll<HTMLElement>(
      "[data-tc-controls] button:first-child",
    ),
  ].filter(
    (b) =>
      node.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING &&
      !node.contains(b),
  );
  try {
    const { ok, state } = await send({
      type: "APPLY",
      actionId,
      video: info.video,
      intent,
      expectedRevision,
    });
    if (!valid(token)) return;
    refresh([id]);
    if (!ok) {
      notify(conflict(state));
      return;
    }
    const rating = ratings.find((choice) => choice.intent === intent);
    if (rating) {
      const toast = notify(
        rating.value ? "Rated locally · " + rating.label : "Rating cleared",
        "Undo",
        () => undo(actionId, token),
      );
      toast.querySelector("button")?.focus();
      return;
    }
    const box = notify(
      intent === "restore"
        ? "Restored"
        : intent === "dismiss"
          ? "Dismissed"
          : intent === "save"
            ? "Saved for later"
            : "Marked consumed",
      "Undo",
      () => undo(actionId, token),
    );
    const next = following.find(
      (b) =>
        b.getClientRects().length &&
        ![...cards].some((n) => {
          const current = entries.get(n)?.identity;
          return (
            current?.kind === "video" &&
            current.video.videoId === id &&
            n.contains(b)
          );
        }),
    );
    (next ?? box.querySelector("button"))?.focus();
  } catch {
    if (valid(token))
      notify("Couldn’t save this episode.", "Retry", () =>
        apply(node, entry, intent, token, actionId, expectedRevision),
      );
  }
}
function render(node: Element, entry: Entry, state: State | undefined) {
  const info = entry.identity;
  const { reason, label } = filter(info, state, settings) ?? {};
  if (info.kind === "video")
    impressions?.track(
      node,
      info.video,
      !!reason,
      () =>
        active &&
        home(new URL(location.href)) &&
        entries.get(node) === entry &&
        JSON.stringify(identify(node)) === JSON.stringify(info),
    );
  entry.revision = state?.revision ?? 0;
  node.toggleAttribute("data-tc-hidden", !!reason && !revealed);
  const needed = !settings.paused && (!!reason || !!subject(info));
  if (
    entry.bar?.isConnected &&
    entry.label === label &&
    entry.rating === state?.rating &&
    needed
  )
    return;
  entry.rating = state?.rating;
  entry.bar?.remove();
  entry.bar = undefined;
  entry.reason = reason;
  entry.label = label;
  if (needed) {
    const token = visit;
    entry.bar = controls(
      label,
      info.kind === "video" ? info.video : undefined,
      (intent) => apply(node, entry, intent, token),
      state?.rating ?? 0,
      !!state && state.disposition !== "inbox",
      "playlistId" in info && reason !== "custom" ? info.playlistId : undefined,
      (rule) => {
        if (
          !valid(token) ||
          entries.get(node) !== entry ||
          JSON.stringify(identify(node)) !== JSON.stringify(info)
        )
          return;
        preview = previewDialog(
          rule,
          (candidate) => {
            const titles: string[] = [];
            for (const card of cards) {
              const current = entries.get(card);
              const item = current && subject(current.identity);
              if (item && matches(candidate, item))
                titles.push(
                  item.title ||
                    ("playlistId" in item ? item.playlistId : item.videoId),
                );
            }
            return titles;
          },
          async (candidate) => {
            if (!valid(token)) return;
            await send({ type: "RULE", rule: candidate, remove: false });
            if (valid(token)) {
              refresh();
              notify("Rule saved. Manage rules in the dashboard.");
            }
          },
        );
      },
    );
    node.append(entry.bar);
  }
}
function queue(node: Element) {
  pending.add(node);
  if (!frame) frame = requestAnimationFrame(processBatch);
}
async function processBatch() {
  frame = 0;
  const token = visit;
  const batch = new Map<
    Element,
    { entry: Entry; generation: number; id?: string }
  >();
  const ids = new Set<string>();
  for (const node of pending) {
    if (!node.isConnected) {
      clear(node);
      continue;
    }
    const identity = identify(node);
    let entry = entries.get(node);
    if (!entry || JSON.stringify(entry.identity) !== JSON.stringify(identity)) {
      clear(node);
      entry = { identity, revision: 0, generation: 0 };
      entries.set(node, entry);
      cards.add(node);
    }
    const id = identity.kind === "video" ? identity.video.videoId : undefined;
    if (id) ids.add(id);
    batch.set(node, { entry, generation: ++entry.generation, id });
  }
  pending.clear();
  checkEmpty();
  if (!batch.size) return;
  const list = [...ids];
  const states: Record<string, State> = {};
  try {
    for (let i = 0; i < Math.max(1, list.length); i += 100) {
      const sequence = ++request;
      const reply = await send({ type: "LOOKUP", ids: list.slice(i, i + 100) });
      if (!valid(token)) return;
      if (sequence > applied) {
        applied = sequence;
        recording(reply.settings.paused ? undefined : reply.token);
      }
      if (reply.settings.revision >= settings.revision)
        settings = reply.settings;
      Object.assign(states, reply.states);
    }
  } catch {
    if (valid(token))
      notify("Couldn’t read TubeCurator history.", "Retry", () => refresh());
    return;
  }
  for (const [node, { entry, generation, id }] of batch) {
    if (
      !node.isConnected ||
      entries.get(node) !== entry ||
      entry.generation !== generation ||
      JSON.stringify(identify(node)) !== JSON.stringify(entry.identity)
    )
      continue;
    render(node, entry, id ? states[id] : undefined);
  }
  checkEmpty();
}

const observer = new MutationObserver((records) => {
  route();
  if (!active) return;
  for (const record of records) {
    const target =
      record.target instanceof Element
        ? record.target
        : record.target.parentElement;
    if (!target || target.closest("[data-tc-owned]")) continue;
    if (record.type !== "childList") {
      candidates(target, queue, false);
      continue;
    }
    let changed = false;
    for (const removed of record.removedNodes) {
      if (removed instanceof Element && removed.hasAttribute("data-tc-owned"))
        continue;
      changed = true;
      if (removed instanceof Element)
        removedCards(removed, (node) => {
          if (!entries.has(node)) return;
          clear(node);
          if (node.isConnected) candidates(node, queue);
          checkEmpty();
        });
    }
    for (const added of record.addedNodes) {
      if (added instanceof Element && added.hasAttribute("data-tc-owned"))
        continue;
      changed = true;
      if (added instanceof Element) candidates(added, queue);
    }
    if (changed) candidates(target, queue, false);
  }
});
let port: browser.runtime.Port | undefined;
function connect() {
  if (!active || port) return;
  const current = browser.runtime.connect({ name: "home" });
  port = current;
  current.onMessage.addListener((change: Change) => refresh(change.ids));
  current.onDisconnect.addListener(() => {
    if (port !== current) return;
    port = undefined;
    setTimeout(connect, 1000);
  });
  refresh();
}
function route() {
  const onHome = home(new URL(location.href));
  if (active === onHome) return;
  active = onHome;
  visit++;
  if (active) {
    session = crypto.randomUUID();
    sheet = style();
    connect();
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "href",
        "aria-label",
        "title",
        "is-shorts",
        "is-mini-game-card-shelf",
      ],
      characterData: true,
    });
    candidates(document.body, queue);
  } else {
    recording();
    observer.disconnect();
    port?.disconnect();
    port = undefined;
    cancelAnimationFrame(frame);
    frame = 0;
    pending.clear();
    for (const node of cards) clear(node);
    preview?.close();
    preview = undefined;
    sheet?.remove();
    toast?.remove();
    empty?.remove();
    empty = undefined;
    revealed = false;
  }
}
let demoTab: number | undefined;
if (location.protocol === "moz-extension:") {
  browser.tabs.getCurrent().then((tab) => {
    demoTab = tab?.id;
  });
}
browser.runtime.onMessage.addListener((message: PageQuery, sender) => {
  if (
    !active ||
    sender.id !== browser.runtime.id ||
    (location.protocol === "moz-extension:" &&
      (demoTab === undefined || message.tabId !== demoTab || document.hidden))
  )
    return;
  if (message.type === "REVEAL") toggleReveal();
  if (message.type === "COUNTS" || message.type === "REVEAL")
    return Promise.resolve(counts());
});
for (const event of [
  "popstate",
  "yt-navigate-finish",
  "yt-page-data-updated",
  "pageshow",
])
  window.addEventListener(event, route, true);
window.addEventListener("focus", () => {
  route();
  if (active) refresh();
});
// A content script cannot observe every pushState from the page's JS world.
setInterval(route, 750);
route();
