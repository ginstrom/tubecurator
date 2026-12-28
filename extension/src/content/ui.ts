import type { Method } from "../api";
export function style() {
  const sheet = document.createElement("style");
  sheet.dataset.tcOwned = "";
  sheet.textContent = `
 [data-tc-hidden]{display:none!important}
 [data-tc-owned]{color-scheme:light dark;font:normal 14px/1.4 system-ui,sans-serif;color:CanvasText}
 [data-tc-owned] button{font:inherit;color:ButtonText;background:ButtonFace;border:1px solid GrayText;border-radius:1em;cursor:pointer;padding:4px 10px;margin:3px;min-height:30px}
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
export type Intent = Method | "dismiss" | "restore";
export function controls(
  reason: string | undefined,
  video: boolean,
  act: (intent: Intent) => void,
) {
  const bar = panel();
  bar.dataset.tcControls = "";
  if (reason) {
    const label = document.createElement("span");
    label.dataset.tcReason = "";
    label.textContent = reason;
    bar.append(label);
    if (video) bar.append(button("Restore to feed", () => act("restore")));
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
        choices.hidden = false;
        choices.querySelector("button")?.focus();
      });
      b.setAttribute("aria-expanded", "false");
      return b;
    }
    const more = toggle("⋯", [["Dismiss", "dismiss"]]);
    more.setAttribute("aria-label", "More TubeCurator actions");
    bar.append(
      toggle("✓ Consumed", [
        ["Watched", "watched"],
        ["Summarized elsewhere", "summarized"],
        ["Already covered", "external"],
      ]),
      more,
      choices,
    );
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
  return bar;
}
