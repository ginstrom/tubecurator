// @vitest-environment jsdom
// @vitest-environment-options {"pretendToBeVisual":true}
import { expect, it, vi } from "vitest";
import { Impressions } from "../src/content/impressions";

it("requires one continuous foreground second on a single card and cancels on removal", () => {
  vi.useFakeTimers();
  const sendMessage = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("browser", { runtime: { sendMessage } });
  let change!: (node: Element, ratio: number) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(update: IntersectionObserverCallback) {
        change = (node, ratio) =>
          update(
            [
              {
                target: node,
                intersectionRatio: ratio,
                isIntersecting: true,
                intersectionRect: { width: 10, height: 10 },
              } as IntersectionObserverEntry,
            ],
            this as unknown as IntersectionObserver,
          );
      }
      takeRecords() {
        return [];
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const tracker = new Impressions(crypto.randomUUID(), crypto.randomUUID());
  const video = {
    videoId: "abcdefghijk",
    title: "test",
    channel: "test",
    durationSec: null,
  };
  const a = document.createElement("div"),
    b = document.createElement("div");
  document.body.append(a, b);
  const hidden = vi.spyOn(document, "hidden", "get");
  try {
    tracker.track(a, video, false, () => true);
    tracker.track(b, video, false, () => true);
    change(a, 0.5);
    vi.advanceTimersByTime(750);
    change(a, 0.49);
    change(b, 1);
    vi.advanceTimersByTime(750);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(2000);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    change(a, 0.5);
    change(b, 1);
    vi.advanceTimersByTime(999);
    expect(sendMessage).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "visible" }),
    );
    tracker.track(a, video, true, () => true);
    expect(sendMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "filtered" }),
    );
    tracker.track(b, { ...video, videoId: "tcPodcast01" }, false, () => true);
    change(b, 1);
    tracker.remove(b);
    vi.advanceTimersByTime(1200);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  } finally {
    tracker.dispose();
    hidden.mockRestore();
    focus.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
