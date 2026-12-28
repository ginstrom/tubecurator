import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { send, type Replies } from "../api";
import { Brand, Preferences, useChanges } from "./shared";

const methods = {
  watched: "Watched",
  summarized: "Summarized elsewhere",
  external: "Already covered",
  dismissed: "Dismissed",
};
type Item = Replies["LIST"]["items"][number];
const normalize = (s: string) => s.normalize("NFKC").toLowerCase();
function duration(sec: number) {
  return [
    ...(sec >= 3600 ? [Math.floor(sec / 3600)] : []),
    Math.floor(sec / 60) % 60,
    sec % 60,
  ]
    .map((v, i) => String(v).padStart(i ? 2 : 1, "0"))
    .join(":");
}
function localDay(ms: number) {
  return new Date(ms - new Date(ms).getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}

function History() {
  const { version, refresh } = useChanges();
  const [items, setItems] = useState<Item[]>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [search, q] = useState("");
  const [method, filter] = useState("");
  const [day, date] = useState("");
  useEffect(() => {
    let active = true;
    async function load() {
      const rows: Item[] = [];
      let cursor: string | undefined;
      do {
        const page: Replies["LIST"] = await send(
          cursor ? { type: "LIST", cursor } : { type: "LIST" },
        );
        rows.push(...page.items);
        cursor = page.cursor;
      } while (cursor && active);
      if (active) {
        setItems(rows.sort((a, b) => b.state.updatedAt - a.state.updatedAt));
        setError("");
      }
    }
    load().catch(() => {
      if (active) setError("Couldn’t load History.");
    });
    return () => {
      active = false;
    };
  }, [version]);
  async function restore({ video, state }: Item) {
    setBusy(true);
    setNotice("");
    try {
      const receipt = await send({
        type: "APPLY",
        video: {
          videoId: video.videoId,
          title: video.title,
          channel: video.channel,
          durationSec: video.durationSec,
          channelId: video.channelId,
        },
        intent: "restore",
        actionId: crypto.randomUUID(),
        expectedRevision: state.revision,
      });
      setNotice(
        receipt.ok
          ? "Restored to feed."
          : "This episode changed in another tab. Check its latest status before trying again.",
      );
      refresh();
    } catch {
      setNotice("Couldn’t confirm the restore. Reload History and try again.");
    } finally {
      setBusy(false);
    }
  }
  const query = normalize(search.trim());
  const matches = items?.filter(
    ({ video, state }) =>
      (!method || method === (state.method ?? state.disposition)) &&
      (!day || localDay(state.updatedAt) === day) &&
      normalize(video.title + " " + video.channel).includes(query),
  );
  return (
    <>
      <h1>History</h1>
      <div class="filters">
        <label>
          Title or channel
          <input
            type="search"
            value={search}
            placeholder="Search history"
            onInput={(e) => q(e.currentTarget.value)}
          />
        </label>
        <label>
          Method
          <select
            value={method}
            onChange={(e) => filter(e.currentTarget.value)}
          >
            <option value="">All methods</option>
            {Object.entries(methods).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Date
          <input
            type="date"
            value={day}
            onInput={(e) => date(e.currentTarget.value)}
          />
        </label>
      </div>
      <p role="status">{notice}</p>
      {error ? (
        <div role="alert">
          {error} <button onClick={refresh}>Retry</button>
        </div>
      ) : !matches ? (
        <p>Loading…</p>
      ) : !matches.length ? (
        <div class="panel">
          {items?.length
            ? "No episodes match these filters."
            : "Choose ✓ Consumed or dismiss a video on Home to see it here."}
        </div>
      ) : (
        <ul>
          {matches.map(({ video, state }) => (
            <li key={video.videoId}>
              <div>
                <small>
                  {methods[state.method ?? "dismissed"]} ·{" "}
                  {new Date(state.updatedAt).toLocaleDateString()}
                </small>
                <a
                  dir="auto"
                  href={"https://www.youtube.com/watch?v=" + video.videoId}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {video.title || video.videoId}
                </a>
                <span dir="auto">
                  {video.channel}
                  {video.durationSec != null &&
                    " · " + duration(video.durationSec)}
                </span>
              </div>
              <button disabled={busy} onClick={() => restore({ video, state })}>
                Restore to feed
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Dashboard() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const navigate = () => setHash(location.hash);
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  const settings = hash === "#settings";
  return (
    <>
      <Brand />
      <nav>
        <a aria-current={!settings ? "page" : undefined} href="#history">
          History
        </a>
        <a aria-current={settings ? "page" : undefined} href="#settings">
          Settings
        </a>
      </nav>
      {settings ? (
        <>
          <h1>Settings</h1>
          <section class="panel">
            <Preferences />
          </section>
        </>
      ) : (
        <History />
      )}
      <footer>
        History and settings stay in this Firefox profile. YouTube watch history
        is unchanged.
      </footer>
    </>
  );
}
render(<Dashboard />, document.getElementById("app")!);
