// @vitest-environment jsdom
import { expect, it } from "vitest";
import { controls } from "../src/content/ui";
import { identify, candidates } from "../src/youtube/adapter";
it.each(["RD", "PL"])(
  "recognizes standalone and wrapped %s collections",
  (prefix) => {
    document.body.innerHTML = `<ytd-rich-grid-renderer><yt-lockup-view-model class="yt-lockup-view-model--collection"><a id="video-title" href="/watch?v=tcPodcast01&list=${prefix}01">Collection</a></yt-lockup-view-model></ytd-rich-grid-renderer>`;
    const node = document.querySelector("yt-lockup-view-model")!;
    const expected = prefix === "RD" ? "mix" : "playlist";
    expect(identify(node).kind).toBe(expected);
    const outer = document.createElement("ytd-rich-item-renderer");
    node.replaceWith(outer);
    outer.append(node);
    expect(identify(outer).kind).toBe(expected);
    const hits = new Set<Element>();
    candidates(document.body, (n) => hits.add(n));
    expect([...hits]).toEqual([outer]);
  },
);

it("keeps mixed shelves visible and rechecks the whole section on link changes", () => {
  document.body.innerHTML = `<ytd-rich-grid-renderer><ytd-rich-section-renderer>
 <ytd-rich-shelf-renderer is-shorts>
 <ytm-shorts-lockup-view-model><a href="/shorts/tcShort0001"></a></ytm-shorts-lockup-view-model>
 <ytd-rich-item-renderer><a id="video-title" href="/watch?v=tcPodcast01">Interview</a></ytd-rich-item-renderer>
 </ytd-rich-shelf-renderer></ytd-rich-section-renderer></ytd-rich-grid-renderer>`;
  const section = document.querySelector("ytd-rich-section-renderer")!;
  const anchor = document.querySelector("#video-title")!;
  expect(identify(section).kind).toBe("other");
  anchor.setAttribute("href", "/shorts/tcShort0002");
  const hits = new Set<Element>();
  candidates(anchor, (n) => hits.add(n), false);
  expect([...hits]).toEqual([section]);
  expect(identify(section).kind).toBe("short");
});

it("recognizes a radio launch without a Mix badge on a recycled Home card", () => {
  document.body.innerHTML = `<ytd-rich-grid-renderer><ytd-rich-item-renderer>
    <yt-lockup-view-model><h3><a>Mix - Studio sessions</a></h3></yt-lockup-view-model>
  </ytd-rich-item-renderer></ytd-rich-grid-renderer>`;
  const card = document.querySelector("ytd-rich-item-renderer")!;
  const title = card.querySelector("a")!;
  const watch = "/watch?v=tc-MixDemo1&list=";
  title.href = watch + "RDtc-MixDemo1&start_radio=1";
  expect(identify(card).kind).toBe("mix");
  title.href = watch + "RDtc-MixDemo1&start_radio=0";
  expect(identify(card).kind).toBe("video");
  title.href = watch + "PLtc-MixDemo1&start_radio=1";
  expect(identify(card).kind).toBe("video");
});

it.each([
  "<ytd-rich-shelf-renderer is-mini-game-card-shelf></ytd-rich-shelf-renderer>",
  '<a href="/playables">ゲーム</a>',
  "<mini-game-card-view-model></mini-game-card-view-model>",
])(
  "filters dedicated Playables shelves but preserves mixed shelves: %s",
  (markup) => {
    document.body.innerHTML = `<ytd-rich-grid-renderer><ytd-rich-section-renderer>${markup}</ytd-rich-section-renderer></ytd-rich-grid-renderer>`;
    const section = document.querySelector("ytd-rich-section-renderer")!;
    expect(identify(section).kind).toBe("playable");
    section.insertAdjacentHTML(
      "beforeend",
      '<a href="/watch?v=tcPodcast01">Gaming</a>',
    );
    expect(identify(section).kind).toBe("other");
  },
);

it("distinguishes a Playable from a video about Playables", () => {
  document.body.innerHTML = `<ytd-rich-grid-renderer><ytd-rich-item-renderer>
    <a id="video-title" href="/playables/game123">YouTube Playables</a>
  </ytd-rich-item-renderer></ytd-rich-grid-renderer>`;
  const card = document.querySelector("ytd-rich-item-renderer")!;
  expect(identify(card).kind).toBe("playable");
  const title = card.querySelector("a")!;
  title.href = "https://example.org/playables/game123";
  expect(identify(card).kind).toBe("other");
  title.href = "/watch?v=tcPodcast01";
  expect(identify(card).kind).toBe("video");
});

it("reads only stable YouTube channel links, never the handle or playlist context of a regular video", () => {
  document.body.innerHTML = `<ytd-rich-grid-renderer><ytd-rich-item-renderer>
    <a id="video-title" href="/watch?v=tcPodcast01&list=PL123">Interview</a>
    <div id="channel-name"><a href="/channel/UC0123456789012345678901">Host</a></div>
  </ytd-rich-item-renderer></ytd-rich-grid-renderer>`;
  const node = document.querySelector("ytd-rich-item-renderer")!;
  expect(identify(node)).toMatchObject({
    kind: "video",
    video: { channelId: "UC0123456789012345678901" },
  });
  const channel = node.querySelector("#channel-name a")!;
  for (const href of [
    "/@host",
    "https://example.org/channel/UC0123456789012345678901",
    "/channel/UCabc",
  ]) {
    channel.setAttribute("href", href);
    const info = identify(node);
    expect(info.kind === "video" && info.video.channelId).toBeUndefined();
  }
  node
    .querySelector("#video-title")!
    .setAttribute("href", "/playlist?list=PL123");
  expect(identify(node)).toEqual({
    kind: "playlist",
    playlistId: "PL123",
    title: "Interview",
  });
});

it("never treats a playlist ID as missing title text", () => {
  document.body.innerHTML =
    '<ytd-rich-grid-renderer><ytd-rich-item-renderer><a href="/playlist?list=PLABC123"><img></a></ytd-rich-item-renderer></ytd-rich-grid-renderer>';
  const info = identify(document.querySelector("ytd-rich-item-renderer")!);
  expect(info).toEqual({ kind: "playlist", playlistId: "PLABC123", title: "" });
});

it("offers Save on a video and Restore on its revealed Saved card", () => {
  const video = {
    videoId: "tcPodcast01",
    title: "Interview",
    channel: "Host",
    durationSec: null,
  };
  const bar = (reason?: string) =>
    controls(
      reason,
      video,
      () => {},
      0,
      !!reason,
      undefined,
      () => {},
    );
  const labels = (node: Element) =>
    [...node.querySelectorAll("button")].map((b) => b.textContent);
  expect(labels(bar())).toContain("Save");
  expect(labels(bar("Saved"))).toEqual(["Restore to feed"]);
});

it.each([
  ["#metadata-line", "Streamed 2 days ago", "1.3M views"],
  [".yt-content-metadata-view-model__metadata-row", "3 日前", "12万 回視聴"],
])(
  "reads only the handle and upload age from %s metadata",
  (selector, age, views) => {
    document.body.innerHTML = `<ytd-rich-grid-renderer><ytd-rich-item-renderer>
    <a id="video-title" href="/watch?v=tcPodcast01">Interview</a>
    <div id="channel-name"><a href="/@%E9%9F%B3%E6%A5%BD?tracking=123">Music</a></div>
    <div ${selector.startsWith("#") ? 'id="metadata-line"' : 'class="yt-content-metadata-view-model__metadata-row"'}>
      <span class="yt-content-metadata-view-model__metadata-text">${views}</span>
      <span class="yt-content-metadata-view-model__metadata-text">${age}</span>
    </div>
    <span class="duration">12:34</span>
  </ytd-rich-item-renderer></ytd-rich-grid-renderer>`;
    const card = document.querySelector("ytd-rich-item-renderer")!;
    const video = {
      videoId: "tcPodcast01",
      title: "Interview",
      channel: "Music",
      durationSec: 754,
    };
    expect(identify(card)).toEqual({
      kind: "video",
      video: { ...video, channelHandle: "@音楽", uploadAge: age },
    });
    card.querySelector(selector)!.lastElementChild!.remove();
    for (const href of [
      "https://example.org/@fake",
      "/@bad%",
      "/@name%2Fother",
    ]) {
      card.querySelector("#channel-name a")!.setAttribute("href", href);
      expect(identify(card)).toEqual({ kind: "video", video });
    }
  },
);
