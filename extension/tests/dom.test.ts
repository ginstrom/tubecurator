// @vitest-environment jsdom
import { expect, it } from "vitest";
import { identify, candidates } from "../src/youtube/adapter";
it.each(["RD", "PL"])(
  "recognizes standalone and wrapped %s collections",
  (prefix) => {
    document.body.innerHTML = `<ytd-rich-grid-renderer><yt-lockup-view-model class="yt-lockup-view-model--collection"><a id="video-title" href="/watch?v=tcPodcast01&list=${prefix}01">Collection</a></yt-lockup-view-model></ytd-rich-grid-renderer>`;
    const node = document.querySelector("yt-lockup-view-model")!;
    const expected = prefix === "RD" ? "mix" : "other";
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
