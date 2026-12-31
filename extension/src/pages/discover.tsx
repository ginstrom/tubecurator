import { useEffect, useMemo, useState } from "preact/hooks";
import { send, type Replies } from "../api";
import {
  chronologicalDaily,
  creatorKey,
  resolvePolicy,
  scoreCandidates,
  selectDaily,
  utcDay,
  type Candidate,
  type FormatView,
  type PolicyMode,
  type RankedCandidate,
} from "../domain/ranking";
import {
  defaultConfig,
  loadDiscoverStore,
  logEvalImpressions,
  logEvalOutcome,
  saveDiscoverConfig,
  type DiscoverStoreSnapshot,
} from "../db/candidates";
import {
  DiscoverSources,
  EvaluationPanel,
  formatAge,
} from "./discover-sources";
import { useChanges } from "./shared";

const sourceLabels: Record<Candidate["source"], string> = {
  home: "Home",
  channel: "Channel",
  topic: "Topic search",
  manual: "Manual",
  evergreen: "Evergreen",
};

const formatLabels: Record<RankedCandidate["format"], string> = {
  watch: "Watch",
  read: "Read",
  either: "Either",
};

export function Discover({ settings = false }: { settings?: boolean }) {
  const { version, refresh } = useChanges();
  const [data, setData] = useState<Replies["DISCOVER"]>();
  const [store, setStore] = useState<DiscoverStoreSnapshot>({
    config: defaultConfig(),
    topics: [],
    channels: [],
    candidates: [],
    evalLog: { impressions: [], outcomes: [] },
  });
  const [formatView, setFormatView] = useState<FormatView>("all");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  async function reloadStore(nextNotice?: string) {
    const snap = await loadDiscoverStore();
    setStore(snap);
    if (nextNotice !== undefined) setNotice(nextNotice);
  }

  useEffect(() => {
    let active = true;
    Promise.all([send({ type: "DISCOVER" }), loadDiscoverStore()])
      .then(([result, snap]) => {
        if (!active) return;
        setData(result);
        setStore(snap);
      })
      .catch(() => {
        if (active) setNotice("Couldn’t load Discover. Try refreshing.");
      });
    return () => {
      active = false;
    };
  }, [version]);

  const today = utcDay();
  const activePolicy = resolvePolicy(store.config.policyMode, today);

  const scored = useMemo(() => {
    if (!data) return [];
    const homeCandidates: Candidate[] = data.items.map((item) => ({
      video: item.video,
      source: "home",
      publishedAt: item.at,
      fetchedAt: item.at,
    }));
    const allCandidates = [...homeCandidates, ...store.candidates];
    const signals = data.signals ?? { videos: [], states: [], rules: [] };
    return scoreCandidates({
      candidates: allCandidates,
      videos: signals.videos,
      states: signals.states,
      rules: signals.rules,
      topics: store.topics,
      formatPrefs: store.config.formatPrefs,
    });
  }, [data, store.candidates, store.topics, store.config.formatPrefs]);

  const visibleRows = useMemo(() => {
    const byFormat =
      formatView === "all"
        ? scored
        : scored.filter((item) => item.format === formatView);
    return activePolicy === "ranked"
      ? selectDaily(byFormat, 12)
      : chronologicalDaily(byFormat);
  }, [scored, formatView, activePolicy]);

  // Log displayed impressions once per (day, policy, videoId) for held-out evaluation.
  useEffect(() => {
    if (settings || !visibleRows.length) return;
    const now = Date.now();
    const imps = visibleRows.map((row) => ({
      id: `${today}:${activePolicy}:${row.candidate.video.videoId}`,
      day: today,
      policy: activePolicy,
      videoId: row.candidate.video.videoId,
      channelKey: creatorKey(row.candidate.video),
      source: row.candidate.source,
      unfamiliar: row.unfamiliar,
      shownAt: now,
    }));
    void logEvalImpressions(imps)
      .then(() => loadDiscoverStore())
      .then((snap) => setStore(snap))
      .catch(() => {});
  }, [
    settings,
    today,
    activePolicy,
    visibleRows.map((r) => r.candidate.video.videoId).join(","),
  ]);

  async function setPolicyMode(mode: PolicyMode) {
    const next = { ...store.config, policyMode: mode };
    await saveDiscoverConfig(next);
    setStore((s) => ({ ...s, config: next }));
    setNotice(
      mode === "chronological"
        ? "Reverted to chronological baseline order."
        : mode === "alternate"
          ? `Alternating daily — today’s policy is ${resolvePolicy(mode, today)}.`
          : "Using ranked picks (up to 12).",
    );
  }

  async function setWatchBudget(minutes: number) {
    const clamped = Math.max(5, Math.min(240, Math.round(minutes) || 45));
    const next = {
      ...store.config,
      formatPrefs: { ...store.config.formatPrefs, watchBudgetMin: clamped },
    };
    await saveDiscoverConfig(next);
    setStore((s) => ({ ...s, config: next }));
  }

  async function update(
    action:
      | "toggle"
      | "erase"
      | { kind: "save" | "more" | "less"; item: RankedCandidate },
  ) {
    if (!data || busy) return;
    setBusy(true);
    setNotice("");
    try {
      if (action === "toggle") {
        await send({ type: "RECORDING", enabled: !data.enabled });
      } else if (action === "erase") {
        if (
          !confirm(
            "Delete all Discover observations and stop recording? Your library and ratings will stay.",
          )
        )
          return;
        await send({ type: "ERASE" });
        setData({
          ...data,
          enabled: false,
          items: [],
          visible: 0,
          filtered: 0,
        });
        setNotice("Observations deleted. Recording is off.");
      } else {
        const { kind, item } = action;
        const result = await send({
          type: "APPLY",
          intent: kind,
          video: item.candidate.video,
          expectedRevision: item.revision,
          actionId: crypto.randomUUID(),
        });
        if (result.ok) {
          await logEvalOutcome({
            id: crypto.randomUUID(),
            day: today,
            policy: activePolicy,
            videoId: item.candidate.video.videoId,
            channelKey: creatorKey(item.candidate.video),
            source: item.candidate.source,
            unfamiliar: item.unfamiliar,
            kind,
            at: Date.now(),
          });
          await reloadStore();
        }
        setNotice(
          result.ok
            ? kind === "save"
              ? "Added to Saved."
              : kind === "more"
                ? "Rated More like this."
                : "Rated Less like this."
            : "This episode changed in another tab. Check the updated list.",
        );
      }
      refresh();
    } catch {
      setNotice("Couldn’t confirm this change. Refresh and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {settings ? <h2>Discover</h2> : <h1>Discover</h1>}
      <section class="panel">
        {data && (
          <label>
            <input
              type="checkbox"
              name="recording"
              checked={data.enabled}
              disabled={busy}
              onChange={() => update("toggle")}
            />
            Record Home impressions in this profile
          </label>
        )}
        <p>
          TubeCurator remembers videos when at least half the card stays in view
          for one continuous second in the active tab. It counts filtered videos
          separately. Scrolling past a video never counts as a dislike.
        </p>
        <p>
          Observations stay here for 30 days and are excluded from backups.
          Turning recording off keeps earlier observations until they expire.
        </p>
        {data && (
          <p>
            {data.visible} visible · {data.filtered} filtered · Once per video
            in each group per Home visit
          </p>
        )}
        <button
          class="secondary erase"
          disabled={busy || !data}
          onClick={() => update("erase")}
        >
          Delete observations and stop recording
        </button>
      </section>
      <p role="status">{notice}</p>
      {!settings && (
        <>
          <div class="filters">
            <label>
              Order &amp; policy
              <select
                name="policyMode"
                disabled={busy}
                value={store.config.policyMode}
                onChange={(e) =>
                  setPolicyMode(e.currentTarget.value as PolicyMode)
                }
              >
                <option value="ranked">Top picks · ranked (up to 12)</option>
                <option value="chronological">
                  Original order · chronological baseline
                </option>
                <option value="alternate">
                  Alternate daily · today: {activePolicy}
                </option>
              </select>
            </label>
            <label>
              Format view
              <select
                name="formatView"
                disabled={busy}
                value={formatView}
                onChange={(e) =>
                  setFormatView(e.currentTarget.value as FormatView)
                }
              >
                <option value="all">All formats</option>
                <option value="watch">
                  Watch (≤ {store.config.formatPrefs.watchBudgetMin} min)
                </option>
                <option value="read">
                  Read (&gt; {store.config.formatPrefs.watchBudgetMin} min)
                </option>
                <option value="either">Either (unknown length)</option>
              </select>
            </label>
            <label>
              Watch budget (min)
              <input
                type="number"
                name="watchBudget"
                min="5"
                max="240"
                disabled={busy}
                value={store.config.formatPrefs.watchBudgetMin}
                onChange={(e) => setWatchBudget(Number(e.currentTarget.value))}
              />
            </label>
            {store.config.policyMode !== "chronological" && (
              <button
                type="button"
                class="secondary"
                disabled={busy}
                onClick={() => setPolicyMode("chronological")}
              >
                Revert to original order
              </button>
            )}
            <button type="button" onClick={refresh}>
              Refresh
            </button>
          </div>
          <p>
            “New channel” means you haven’t rated or finished any of its videos
            in this profile. Long podcasts outside your Watch budget stay
            available in Read.
          </p>
          <DiscoverSources
            config={store.config}
            topics={store.topics}
            channels={store.channels}
            candidates={store.candidates}
            busy={busy}
            onChanged={reloadStore}
          />
          <EvaluationPanel
            evalLog={store.evalLog}
            onCleared={() => reloadStore("Evaluation log cleared.")}
          />
          {data && !visibleRows.length && (
            <p class="panel">
              {data.enabled || store.candidates.length > 0
                ? "No eligible videos match this view yet. Browse Home, add a link or topic, or switch format view."
                : "Turn on recording and browse Home, or add manual links and topics above."}
            </p>
          )}
          <ul>
            {visibleRows.map((item) => {
              const { video, source, publishedAt, fetchedAt } = item.candidate;
              return (
                <li key={video.videoId}>
                  <div>
                    <small>
                      {formatLabels[item.format]} · {sourceLabels[source]} ·{" "}
                      {item.reasons.join(" · ")}
                      {source === "home"
                        ? ` · Seen on Home ${new Date(publishedAt).toLocaleString()}`
                        : ` · Cached ${formatAge(fetchedAt)}`}
                    </small>
                    <a
                      dir="auto"
                      target="_blank"
                      rel="noopener noreferrer"
                      href={"https://www.youtube.com/watch?v=" + video.videoId}
                    >
                      {video.title || video.videoId}
                    </a>
                    <span dir="auto">
                      {video.channel} {video.channelHandle}
                      {video.uploadAge &&
                        " · When seen on Home: " + video.uploadAge}
                      {video.durationSec !== null &&
                        " · " + Math.ceil(video.durationSec / 60) + " min"}
                    </span>
                  </div>
                  <div class="m5-actions">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => update({ kind: "save", item })}
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      class="secondary"
                      disabled={busy}
                      aria-label={`More like ${video.title}`}
                      onClick={() => update({ kind: "more", item })}
                    >
                      More
                    </button>
                    <button
                      type="button"
                      class="secondary"
                      disabled={busy}
                      aria-label={`Less like ${video.title}`}
                      onClick={() => update({ kind: "less", item })}
                    >
                      Less
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}
