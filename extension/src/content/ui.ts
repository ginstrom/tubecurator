import { ratings, type RatingIntent } from "../domain/ratings";
import type { State, Method, Rule, Video } from "../api";
export function style() {
  const sheet = document.createElement("style");
  sheet.dataset.tcOwned = "";
  sheet.textContent = `
 [data-tc-hidden]{display:none!important}
 [data-tc-owned]{color-scheme:light dark;font:normal 14px/1.4 system-ui,sans-serif;color:CanvasText}
 [data-tc-owned] button{font:inherit;color:ButtonText;background:ButtonFace;border:1px solid GrayText;border-radius:1em;cursor:pointer;padding:4px 10px;margin:3px;min-height:30px}
 [data-tc-owned] button:disabled{opacity:.65;cursor:default}
 [data-tc-preview]{padding:20px;border:1px solid GrayText;border-radius:14px;background:Canvas;width:min(420px,80vw);overflow-wrap:anywhere}
 [data-tc-preview] input{display:block;box-sizing:border-box;width:100%;padding:6px;font:inherit}
 [data-tc-preview] ul{max-height:35vh;overflow:auto;list-style:disc;padding:0 20px}
 [data-tc-preview] p{margin:8px 0}
 [data-tc-owned] button:focus-visible{outline:3px solid Highlight;outline-offset:1px}
 :has(> [data-tc-controls]){flex-direction:column!important;align-items:stretch!important}
 [data-tc-controls] button{white-space:nowrap;font-size:13px}
 [data-tc-controls]{width:100%;box-sizing:border-box;flex:none;display:flex;flex-wrap:wrap;position:relative;align-items:center;z-index:1}
 [data-tc-controls] [data-tc-reason]{background:Canvas;border-radius:6px;padding:4px}
 [data-tc-controls] div{width:100%}
 [data-tc-toast]{position:fixed;bottom:20px;left:20px;max-width:85vw;z-index:2147483647;border-radius:10px;background:Canvas;border:1px solid GrayText;padding:8px 14px;box-shadow:0 2px 16px #0003}
 `;
  document.head.append(sheet);
  return sheet;
}
export function button(label: string, run: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    if (e.isTrusted) run();
  });
  return b;
}
export function panel() {
  const el = document.createElement("div");
  el.dataset.tcOwned = "";
  return el;
}
export type Intent = RatingIntent | Method | "save" | "dismiss" | "restore";
export function controls(
  reason: string | undefined,
  video: Video | undefined,
  act: (intent: Intent) => void,
  rating: State["rating"],
  restore: boolean,
  playlistId: string | undefined,
  preview: (rule: Rule) => void,
) {
  const bar = panel();
  bar.dataset.tcControls = "";
  if (reason) {
    const label = document.createElement("span");
    label.dataset.tcReason = "";
    label.textContent = reason;
    bar.append(label);
    if (restore) bar.append(button("Restore to feed", () => act("restore")));
  } else if (video) {
    const choices = document.createElement("div");
    choices.hidden = true;
    let open: HTMLButtonElement | undefined;
    function close() {
      choices.hidden = true;
      open?.setAttribute("aria-expanded", "false");
      open = undefined;
    }
    function toggle(label: string, items: [string, Intent][]) {
      const b = button(label, () => {
        const same = open === b;
        close();
        if (same) return;
        open = b;
        b.setAttribute("aria-expanded", "true");
        choices.replaceChildren(
          ...items.map(([name, intent]) =>
            button(name, () => {
              close();
              act(intent);
            }),
          ),
        );
        if (b === more && video) {
          const { channelId, title } = video;
          const block = button("Block channel", () => {
            close();
            if (channelId) preview({ kind: "channel", value: channelId });
          });
          block.disabled = !channelId;
          choices.append(
            block,
            button("Filter by title", () => {
              close();
              preview({ kind: "title", value: title.slice(0, 200) });
            }),
          );
          if (block.disabled)
            choices.append("No stable channel ID. Try a title filter.");
        }
        choices.hidden = false;
        choices.querySelector("button")?.focus();
      });
      b.setAttribute("aria-expanded", "false");
      return b;
    }
    const actions: [string, Intent][] = [["Dismiss", "dismiss"]];
    for (const choice of ratings) {
      if (choice.value !== rating)
        actions.push([
          choice.value ? choice.label : "Clear rating",
          choice.intent,
        ]);
    }
    const more = toggle("⋯", actions);
    more.setAttribute("aria-label", "More TubeCurator actions");
    bar.append(
      toggle("✓ Consumed", [
        ["Watched", "watched"],
        ["Summarized elsewhere", "summarized"],
        ["Already covered", "external"],
      ]),
      button("Save", () => {
        close();
        act("save");
      }),
      more,
      choices,
    );
    if (rating) {
      const current = document.createElement("span");
      current.dataset.tcRating = String(rating);
      current.textContent = ratings.find(
        (choice) => choice.value === rating,
      )!.label;
      bar.append(current);
    }
    bar.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && open) {
        e.stopPropagation();
        open.focus();
        close();
      }
    });
    bar.addEventListener("focusout", (e) => {
      if (e.relatedTarget instanceof Node && !bar.contains(e.relatedTarget))
        close();
    });
  }
  if (playlistId)
    bar.append(
      button("Block playlist", () =>
        preview({ kind: "playlist", value: playlistId }),
      ),
    );
  return bar;
}

export function previewDialog(
  initial: Rule,
  titles: (rule: Rule) => string[],
  save: (rule: Rule) => Promise<void>,
) {
  const dialog = document.createElement("dialog");
  dialog.dataset.tcOwned = "";
  dialog.dataset.tcPreview = "";
  dialog.setAttribute("aria-label", "Preview Home rule");
  const caption = document.createElement("label");
  const input = document.createElement("input");
  input.maxLength = 200;
  input.value = initial.value;
  if (initial.kind === "title") {
    caption.append("Hide titles containing", input);
  } else caption.textContent = "Block " + initial.kind + " " + initial.value;
  const summary = document.createElement("p");
  summary.setAttribute("role", "status");
  const list = document.createElement("ul");
  const error = document.createElement("p");
  error.setAttribute("role", "alert");
  const rule = () => ({
    ...initial,
    value: initial.kind === "title" ? input.value.trim() : initial.value,
  });
  // Commit only the previewed value, even if a page script changed the input.
  let candidate = rule();
  const add = button("Add rule", async () => {
    if (candidate.value !== rule().value) {
      update();
      return;
    }
    add.disabled = input.disabled = true;
    try {
      await save(candidate);
      dialog.close();
    } catch {
      error.textContent = "Couldn’t save the rule. Try again.";
      add.disabled = input.disabled = false;
    }
  });
  function update() {
    candidate = rule();
    add.disabled = !candidate.value;
    const items = candidate.value ? titles(candidate) : [];
    summary.textContent =
      items.length +
      (items.length === 1 ? " matching card" : " matching cards") +
      " on this page";
    list.replaceChildren(
      ...items.map((title) => {
        const li = document.createElement("li");
        li.dir = "auto";
        li.textContent = title;
        return li;
      }),
    );
  }
  input.addEventListener("input", update);
  update();
  dialog.append(
    caption,
    summary,
    list,
    error,
    button("Cancel", () => dialog.close()),
    add,
  );
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  if (initial.kind === "title") input.select();
  return dialog;
}
