import { Tags } from "./curation";
import { Sync } from "./sync";
import { Summaries, Transcript } from "./summaries";
import { Discover } from "./discover";
import { ratings, isRating, type RatingIntent } from "../domain/ratings";
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { send, type Rule, type Replies } from "../api";
import { Brand, Preferences, useChanges } from "./shared";

import { normalize, matches as matchesRule } from "../domain/rules";
import { Rules, describe } from "./rules";
import { Saved } from "./saved";
import { Backup } from "./backup";

const methods = {
  watched: "Watched",
  summarized: "Summarized",
  external: "Already covered",
  dismissed: "Dismissed",
};
type Item = Replies["LIST"]["items"][number];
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

function ratingOptions() {
  return ratings.map(({ intent, label }) => (
    <option key={intent} value={intent}>
      {label}
    </option>
  ));
}
const episodeDate = ({ state }: Item) => state.consumedAt ?? state.updatedAt;
function Library({ editing, saved }: { editing: boolean; saved: boolean }) {
  const name = saved ? "Saved" : "History";
  const [rules, setRules] = useState<Rule[]>([]);
  const [restored, setRestored] = useState<Item["video"]>();
  const remaining = restored
    ? rules.filter((r) => matchesRule(r, restored))
    : [];
  const { version, refresh } = useChanges();
  const [items, setItems] = useState<Item[]>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState(new Map<string, number>());
  const [search, q] = useState("");
  const [method, filter] = useState("");
  const [rating, setRating] = useState("");
  const [day, date] = useState("");
  const loadId = useRef(0);
  const appliedId = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function load() {
    const id = ++loadId.current;
    const { settings } = await send({ type: "LOOKUP", ids: [] });
    const rows: Item[] = [];
    let cursor: string | undefined;
    do {
      const page: Replies["LIST"] = await send({
        type: "LIST",
        saved,
        cursor,
      });
      rows.push(...page.items);
      cursor = page.cursor;
    } while (cursor && mounted.current && id > appliedId.current);
    if (mounted.current && id > appliedId.current) {
      appliedId.current = id;
      setRules(settings.rules ?? []);
      setItems(rows.sort((a, b) => episodeDate(b) - episodeDate(a)));
      setError("");
    }
  }
  useEffect(() => {
    if (saved && busy) return;
    load().catch(() => {
      if (mounted.current) setError("Couldn’t load " + name + ".");
    });
  }, [version, saved, saved && busy]);
  async function update(
    { video, state }: Item,
    intent: RatingIntent | "restore" | { tags: string[] },
  ) {
    if (busy) return false;
    setBusy(true);
    setNotice("");
    setRestored(undefined);
    let ok = false;
    try {
      const receipt = await send({
        type: "APPLY",
        video,
        intent,
        actionId: crypto.randomUUID(),
        expectedRevision: state.revision,
      });
      ok = receipt.ok;
      if (receipt.ok && intent === "restore") setRestored(video);
      await load().catch(() => {
        if (mounted.current) setError("Couldn’t load " + name + ".");
      });
      setNotice(
        receipt.ok
          ? typeof intent === "object"
            ? "Tags saved."
            : intent === "restore"
              ? "Restored to feed."
              : intent === "clearRating"
                ? "Rating cleared."
                : "Rating saved in this profile."
          : "This episode changed in another tab. Check its latest status before trying again.",
      );
    } catch {
      setNotice("Couldn’t confirm the change. Reload the page and try again.");
    } finally {
      setBusy(false);
    }
    return ok;
  }
  if (editing)
    return error ? (
      <p role="alert">
        {error} <button onClick={refresh}>Retry</button>
      </p>
    ) : items ? (
      <Rules
        videos={items.map((row) => row.video)}
        rules={rules}
        refresh={refresh}
      />
    ) : (
      <p>Loading…</p>
    );
  const query = normalize(search.trim());
  const selectedRating = ratings.find((choice) => choice.intent === rating);
  const matches = items?.filter(
    ({ video, state }) =>
      (!selectedRating || selectedRating.value === state.rating) &&
      (!method ||
        method ===
          (saved
            ? state.pendingSummary
              ? "pending"
              : "saved"
            : (state.method ?? state.disposition))) &&
      (!day || localDay(state.consumedAt ?? state.updatedAt) === day) &&
      normalize(
        [
          video.title,
          video.channel,
          video.channelHandle,
          ...(state.tags ?? []),
        ].join(" "),
      ).includes(query),
  );
  // Keep this handoff in clipboard order while returning from NotebookLM.
  if (saved && batch.size)
    matches?.sort(
      (a, b) =>
        (batch.get(a.state.videoId) ?? Infinity) -
        (batch.get(b.state.videoId) ?? Infinity),
    );
  const details = ({ state, video }: Item) => (
    <>
      <div>
        <small class={state.pendingSummary ? "pending" : ""}>
          {state.pendingSummary &&
            batch.has(state.videoId) &&
            "Last batch #" + batch.get(state.videoId) + " · "}
          {saved
            ? state.pendingSummary
              ? "Pending summary"
              : "Saved for later"
            : methods[state.method ?? "dismissed"]}{" "}
          · {new Date(state.consumedAt ?? state.updatedAt).toLocaleDateString()}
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
          {video.channel} {video.channelHandle}
          {video.uploadAge && " · When seen on Home: " + video.uploadAge}
          {video.durationSec != null && " · " + duration(video.durationSec)}
        </span>
        <Tags
          tags={state.tags ?? []}
          busy={busy}
          save={(tags) => update({ state, video }, { tags })}
        />
      </div>
      <Transcript video={video} state={state} />
      <select
        aria-label={"Rating for " + (video.title || video.videoId)}
        disabled={busy}
        value={ratings.find((choice) => choice.value === state.rating)!.intent}
        onChange={(e) => {
          const intent = e.currentTarget.value;
          if (isRating(intent)) update({ video, state }, intent);
        }}
      >
        {ratingOptions()}
      </select>
    </>
  );
  return (
    <>
      <h1>{name}</h1>
      <div class="filters">
        <label>
          Title, channel or my tags
          <input
            disabled={saved && busy}
            type="search"
            value={search}
            placeholder={"Search " + name}
            onInput={(e) => q(e.currentTarget.value)}
          />
        </label>
        <label>
          {saved ? "Status" : "Method"}
          <select
            disabled={saved && busy}
            value={method}
            onChange={(e) => filter(e.currentTarget.value)}
          >
            <option value="">{saved ? "All saved" : "All methods"}</option>
            {Object.entries(
              saved
                ? { pending: "Pending summary", saved: "Saved for later" }
                : methods,
            ).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Rating
          <select
            name="rating"
            disabled={saved && busy}
            value={rating}
            onChange={(e) => setRating(e.currentTarget.value)}
          >
            <option value="">All ratings</option>
            {ratingOptions()}
          </select>
        </label>
        <label>
          Date
          <input
            disabled={saved && busy}
            type="date"
            value={day}
            onInput={(e) => date(e.currentTarget.value)}
          />
        </label>
      </div>
      <p role="status">
        {notice}{" "}
        {!!remaining.length && (
          <>
            Still matches {remaining.map(describe).join(", ")}.{" "}
            <a href="#rules">Edit rules</a>
          </>
        )}
      </p>
      {error ? (
        <div role="alert">
          {error} <button onClick={refresh}>Retry</button>
        </div>
      ) : !matches ? (
        <p>Loading…</p>
      ) : saved ? (
        <>
          <Saved
            filters={JSON.stringify([search, method, rating, day])}
            busy={busy}
            setBusy={setBusy}
            setBatch={setBatch}
            reload={load}
            rows={matches}
            rules={rules}
          >
            {details}
          </Saved>
          {!matches.length && (
            <div class="panel">
              {items?.length
                ? "No episodes match these filters."
                : "Choose Save on YouTube Home to add an episode here."}
            </div>
          )}
        </>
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
              {details({ video, state })}
              <button
                disabled={busy}
                onClick={() => update({ video, state }, "restore")}
              >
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
  const tabs = [
    "History",
    "Saved",
    "Summaries",
    "Discover",
    "Rules",
    "Backup",
    "Sync",
    "Settings",
  ];
  const current = tabs.find((t) => hash === "#" + t.toLowerCase()) ?? "History";
  return (
    <>
      <Brand />
      <nav>
        {tabs.map((t) => (
          <a
            key={t}
            aria-current={current === t ? "page" : undefined}
            href={"#" + t.toLowerCase()}
          >
            {t}
          </a>
        ))}
      </nav>
      {current === "Sync" ? (
        <Sync />
      ) : current === "Summaries" ? (
        <Summaries />
      ) : current === "Settings" ? (
        <>
          <h1>Settings</h1>
          <section class="panel">
            <Preferences />
          </section>
          <Discover settings />
        </>
      ) : current === "Discover" ? (
        <Discover />
      ) : current === "Backup" ? (
        <Backup />
      ) : (
        <Library
          key={current}
          saved={current === "Saved"}
          editing={current === "Rules"}
        />
      )}
      <footer>
        Your library stays in this Firefox profile unless you export it or
        enable sync. YouTube watch history is unchanged.
      </footer>
    </>
  );
}
render(<Dashboard />, document.getElementById("app")!);
