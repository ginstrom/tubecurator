// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://www.youtube.com/","pretendToBeVisual":true}
import { expect, it, vi } from "vitest";
import type { Query, Change } from "../src/api";

// Keep the browser trust check in production. Invoke the handlers directly here.
const handlers = vi.hoisted(() => new Map<string, () => void>());
vi.mock("../src/content/ui", async (importOriginal) => {
  const ui = await importOriginal<typeof import("../src/content/ui")>();
  return {
    ...ui,
    button: (label: string, run: () => void) => {
      handlers.set(label, run);
      return ui.button(label, run);
    },
    controls: (
      _reason: unknown,
      _video: unknown,
      act: (method: string) => void,
    ) => {
      handlers.set("consume", () => act("summarized"));
      return ui.panel();
    },
  };
});
it("only reads changed cards and retries the original request after another edit", async () => {
  let change!: (message: Change) => void;
  const id = "tcPodcast01";
  const writes: Query[] = [];
  const reads: string[][] = [];
  let edited = false;
  const listener = { addListener: vi.fn() };
  const runtime = {
    onMessage: listener,
    connect: () => ({
      onDisconnect: listener,
      onMessage: {
        addListener(fn: typeof change) {
          change = fn;
        },
      },
      disconnect: vi.fn(),
    }),
    async sendMessage(q: Query) {
      const state = {
        videoId: id,
        revision: 1,
        disposition: "consumed",
        method: "watched",
      };
      if (q.type === "LOOKUP") {
        reads.push(q.ids);
        return {
          settings: { revision: 0, paused: false, hideMixes: true },
          states: edited ? { [id]: state } : {},
        };
      }
      writes.push(q);
      if (writes.length === 1) throw Error("write failure");
      return { ok: false, state };
    },
  };
  vi.stubGlobal("browser", { runtime });
  document.body.innerHTML =
    '<ytd-rich-grid-renderer><ytd-rich-item-renderer><a id="video-title" href="/watch?v=tcPodcast01">Interview</a></ytd-rich-item-renderer></ytd-rich-grid-renderer>';
  await import("../src/content");
  await vi.waitFor(() => expect(handlers.has("consume")).toBe(true));
  const grid = document.body.firstElementChild!;
  const other = grid.firstElementChild!.cloneNode(true) as Element;
  other.querySelector("a")!.setAttribute("href", "/watch?v=tcPodcast02");
  handlers.get("consume")!();
  await vi.waitFor(() => expect(handlers.has("Retry")).toBe(true));
  expect(document.querySelector("[data-tc-hidden]")).toBeNull();
  grid.append(other);
  await vi.waitFor(() => expect(reads.at(-1)).toEqual(["tcPodcast02"]));
  edited = true;
  change({ ids: [id] });
  await vi.waitFor(() =>
    expect(grid.firstElementChild!.hasAttribute("data-tc-hidden")).toBe(true),
  );
  handlers.get("Retry")!();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[1]).toMatchObject({ expectedRevision: 0 });
  history.pushState({}, "", "/watch");
  window.dispatchEvent(new Event("yt-navigate-finish"));
  vi.unstubAllGlobals();
});
