import { describe, expect, it } from "vitest";
import { classify, home, parseDuration } from "../src/youtube/adapter";

const watch = "/watch?v=podcast_001";
describe("desktop Home", () => {
  it.each([
    "https://www.youtube.com/?hl=ja",
    "moz-extension://local/demo.html",
  ])("includes %s", (u) => expect(home(new URL(u))).toBe(true));
  it.each([
    "https://music.youtube.com/",
    "https://www.youtube.com/feed/subscriptions",
    "https://www.youtube.com/watch?v=a",
    "moz-extension://local/demo.html?away",
  ])("excludes %s", (u) => expect(home(new URL(u))).toBe(false));
  it.each(["Mix", "ミックスリスト"])(
    "requires corroboration for %s",
    (badge) => {
      expect(classify(watch + "&list=RDpodcast_001", [badge]).kind).toBe("mix");
      expect(classify(watch + "&list=PLpodcast_001", [badge]).kind).toBe(
        "video",
      );
      expect(classify(watch, [badge]).kind).toBe("video");
    },
  );
  it("ignores title keywords and tracking", () => {
    expect(
      classify(watch + "&list=RDpodcast_001&t=33", [
        "Music industry economics",
      ]),
    ).toEqual(classify(watch + "&si=abc"));
    expect(classify("/playlist?list=RD123", [], true).kind).toBe("mix");
    expect(classify("/playlist?list=PL123").kind).toBe("playlist");
    expect(classify("/shorts/podcast_001").kind).toBe("short");
  });
  it.each([
    "/watch?v=short",
    "https://evil.invalid" + watch,
    "/watch",
    "/results",
    "/watch?v=1111111111!",
  ])("fails open on %s", (link) => expect(classify(link).kind).toBe("unknown"));
  it("parses elapsed times", () => {
    expect(parseDuration("1:02:03")).toBe(3723);
    expect(parseDuration("13:05")).toBe(785);
    expect(parseDuration("LIVE")).toBeNull();
  });
});
