import { toggleReveal } from "../../src/content";
const grid = document.querySelector("ytd-rich-grid-renderer")!;
const template = document.querySelector("template")!;
let index = 0;
function card(url: string, title: string, channel: string, badge = "") {
  const node = template.content.firstElementChild!.cloneNode(
    true,
  ) as HTMLElement;
  node.querySelector("a")!.href = "https://www.youtube.com/" + url;
  node.querySelector(".title")!.textContent = title;
  const cover = node.querySelector<HTMLElement>(".cover")!;
  cover.style.setProperty(
    "--ink",
    ["#275c57", "#a35238", "#3a4a75", "#715274"][index++ % 4],
  );
  cover.dataset.label = channel;
  const name = node.querySelector("#channel-name")!;
  name.textContent = channel;
  if (channel === "Off Record") {
    const creator = document.createElement("a");
    creator.href = "https://www.youtube.com/channel/UC0123456789012345678901";
    creator.textContent = channel;
    name.replaceChildren(creator);
  }
  node.querySelector(badge ? ".badge" : ".duration")!.textContent =
    badge || "1:54:02";
  return node;
}
const episode = "watch?v=tcPodcast01";
grid.append(
  card(episode + "&t=9", "Music industry economics", "Off Record"),
  card(
    "watch?v=tcMixDemo01&list=RDtcMixDemo01&start_radio=1",
    "Mix - Studio sessions",
    "Wave",
  ),
  card("watch?v=tcJapan0001", "東京の街を歩く", "散歩日和"),
  card(
    episode + "&list=PL11&feature=share",
    "Music industry economics",
    "Off Record",
  ),
  card(
    "watch?v=tcMixDemo02&list=RD002",
    "今週の選曲",
    "ラジオ",
    "ミックスリスト",
  ),
  card("playlist?list=PL123", "A guide to jazz", "Studio", "Playlist"),
  card("shorts/tcShort0001", "One minute in Kyoto", "散歩日和", "Short"),
  card("watch?invalid", "An unidentified card", "Unknown", "No video ID"),
);
const section = document.createElement("ytd-rich-section-renderer");
const shelf = document.createElement("ytd-rich-shelf-renderer");
shelf.setAttribute("is-shorts", "");
shelf.append(
  "Shorts",
  card("shorts/tcShort0002", "A quick walk", "Field Notes", "Short"),
  card("shorts/tcShort0003", "At the station", "Field Notes", "Short"),
);
section.append(shelf);
grid.append(section);
function sample() {
  return card(
    "watch?v=tc" + String(index).padStart(9, "0"),
    "Episode " + index,
    "Field Notes",
  );
}
document
  .querySelector("#more")!
  .addEventListener("click", () =>
    grid.append(...Array.from({ length: 200 }, sample)),
  );
document
  .querySelector("#recycle")!
  .addEventListener("click", () =>
    grid.firstElementChild!.replaceChildren(...sample().children),
  );
document
  .querySelector("#reveal")!
  .addEventListener("click", () => toggleReveal());
document.querySelector("#route")!.addEventListener("click", () => {
  history.pushState({}, "", location.search ? "demo.html" : "?away");
  document.querySelector("h1")!.textContent = location.search
    ? "Away from Home"
    : "Practice feed";
  document.dispatchEvent(new Event("yt-navigate-finish", { bubbles: true }));
});
