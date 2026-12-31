import { useState } from "preact/hooks";
import {
  evaluatePolicies,
  utcDay,
  type Candidate,
  type EvalLog,
  type PolicyBreakdown,
  type SourceChannel,
  type Topic,
} from "../domain/ranking";
import {
  fetchApiCandidates,
  parseVideoInput,
  YOUTUBE_API_ORIGIN,
} from "../domain/youtube-api";
import {
  clearCachedApiCandidates,
  clearEvalLog,
  putCandidates,
  putChannel,
  putTopic,
  removeCandidate,
  removeChannel,
  removeTopic,
  saveDiscoverConfig,
  type DiscoverConfig,
} from "../db/candidates";

type SourcesProps = {
  config: DiscoverConfig;
  topics: Topic[];
  channels: SourceChannel[];
  candidates: Candidate[];
  busy: boolean;
  onChanged: (notice?: string) => Promise<void>;
};

export function formatAge(ms: number | null, now = Date.now()): string {
  if (!ms) return "never";
  const mins = Math.max(0, Math.round((now - ms) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

export function DiscoverSources({
  config,
  topics,
  channels,
  candidates,
  busy,
  onChanged,
}: SourcesProps) {
  const [topicLabel, setTopicLabel] = useState("");
  const [topicTerms, setTopicTerms] = useState("");
  const [topicEvergreen, setTopicEvergreen] = useState(false);

  const [linkInput, setLinkInput] = useState("");
  const [linkTitle, setLinkTitle] = useState("");
  const [linkChannel, setLinkChannel] = useState("");
  const [linkMinutes, setLinkMinutes] = useState("");
  const [linkTopicId, setLinkTopicId] = useState("");
  const [linkEvergreen, setLinkEvergreen] = useState(false);

  const [channelId, setChannelId] = useState("");
  const [channelLabel, setChannelLabel] = useState("");

  const [apiKey, setApiKey] = useState(config.apiKey);
  const [budget, setBudget] = useState(String(config.quota.budget));
  const [fetching, setFetching] = useState(false);
  const [status, setStatus] = useState("");

  async function addTopic(e: Event) {
    e.preventDefault();
    const label = topicLabel.trim();
    if (!label) return;
    const terms = topicTerms
      .split(/[,、]/)
      .map((t) => t.trim())
      .filter(Boolean);
    await putTopic({
      id: crypto.randomUUID(),
      label,
      terms,
      evergreen: topicEvergreen,
    });
    setTopicLabel("");
    setTopicTerms("");
    setTopicEvergreen(false);
    await onChanged(`Added topic “${label}”.`);
  }

  async function addManualLink(e: Event) {
    e.preventDefault();
    const videoId = parseVideoInput(linkInput);
    if (!videoId) {
      setStatus("Enter a valid YouTube video URL or 11-character video ID.");
      return;
    }
    const mins = Number(linkMinutes);
    const durationSec =
      linkMinutes.trim() && Number.isFinite(mins) && mins > 0
        ? Math.round(mins * 60)
        : null;
    const now = Date.now();
    await putCandidates([
      {
        video: {
          videoId,
          title: linkTitle.trim() || videoId,
          channel: linkChannel.trim() || "Manual link",
          durationSec,
        },
        source: linkEvergreen ? "evergreen" : "manual",
        publishedAt: now,
        fetchedAt: now,
        evergreen: linkEvergreen,
        topicId: linkTopicId || undefined,
      },
    ]);
    setLinkInput("");
    setLinkTitle("");
    setLinkChannel("");
    setLinkMinutes("");
    setLinkTopicId("");
    setLinkEvergreen(false);
    setStatus("");
    await onChanged("Added candidate link.");
  }

  async function addChannel(e: Event) {
    e.preventDefault();
    const id = channelId.trim();
    if (!id) return;
    await putChannel({
      channelId: id,
      label: channelLabel.trim() || id,
    });
    setChannelId("");
    setChannelLabel("");
    await onChanged("Added subscribed channel.");
  }

  async function saveApiSettings(e: Event) {
    e.preventDefault();
    const parsedBudget = Math.max(
      10,
      Math.min(10000, Math.round(Number(budget) || 1000)),
    );
    await saveDiscoverConfig({
      ...config,
      apiKey: apiKey.trim(),
      quota: { ...config.quota, budget: parsedBudget },
    });
    setBudget(String(parsedBudget));
    setStatus("API settings saved locally (excluded from backups).");
    await onChanged();
  }

  async function refreshFromApi() {
    const key = apiKey.trim() || config.apiKey.trim();
    if (!key) {
      setStatus("Enter a YouTube Data API key first.");
      return;
    }
    if (!channels.length && !topics.length) {
      setStatus("Add at least one subscribed channel or topic first.");
      return;
    }
    setFetching(true);
    setStatus("");
    try {
      const granted = await browser.permissions.request({
        origins: [YOUTUBE_API_ORIGIN],
      });
      if (!granted) {
        setStatus("Permission for googleapis.com was not granted.");
        return;
      }
      const now = Date.now();
      const quota = {
        ...config.quota,
        day: utcDay(now),
        budget: Math.max(10, Math.min(10000, Math.round(Number(budget) || 1000))),
      };
      const result = await fetchApiCandidates({
        apiKey: key,
        channels,
        topics,
        quota,
        now,
      });
      if (result.candidates.length) await putCandidates(result.candidates);
      await saveDiscoverConfig({
        ...config,
        apiKey: key,
        quota: { ...quota, used: quota.used + result.usedUnits },
        lastFetchAt: result.candidates.length ? now : config.lastFetchAt,
      });
      const parts = [
        `Fetched ${result.candidates.length} candidates (${result.usedUnits} quota units).`,
      ];
      if (result.quotaExhausted) {
        parts.push(
          `Daily quota limit reached — showing cached candidates (last updated ${formatAge(config.lastFetchAt, now)}).`,
        );
      }
      if (result.errors.length) parts.push(result.errors[0]);
      setStatus(parts.join(" "));
      await onChanged();
    } catch {
      setStatus(
        `Could not reach YouTube Data API. Showing cached candidates (last updated ${formatAge(config.lastFetchAt)}).`,
      );
    } finally {
      setFetching(false);
    }
  }

  const manualCandidates = candidates.filter(
    (c) => c.source === "manual" || c.source === "evergreen",
  );
  const cachedApiCount = candidates.filter(
    (c) => c.source === "channel" || c.source === "topic",
  ).length;

  return (
    <details class="panel m5-panel">
      <summary>
        Candidate sources · {topics.length} topics · {channels.length} channels
        · {candidates.length} cached
      </summary>
      <div class="m5-grid">
        <section>
          <h3>Topics (45% weight)</h3>
          <form class="m5-form" onSubmit={addTopic}>
            <input
              type="text"
              name="topicLabel"
              placeholder="Topic name (e.g. Distributed Systems)"
              value={topicLabel}
              onInput={(e) => setTopicLabel(e.currentTarget.value)}
            />
            <input
              type="text"
              name="topicTerms"
              placeholder="Keywords, comma-separated"
              value={topicTerms}
              onInput={(e) => setTopicTerms(e.currentTarget.value)}
            />
            <label class="inline-check">
              <input
                type="checkbox"
                name="topicEvergreen"
                checked={topicEvergreen}
                onChange={(e) => setTopicEvergreen(e.currentTarget.checked)}
              />
              Evergreen (ignore freshness decay)
            </label>
            <button type="submit" disabled={busy || !topicLabel.trim()}>
              Add topic
            </button>
          </form>
          {topics.length > 0 && (
            <div class="m5-chips">
              {topics.map((t) => (
                <span class="m5-chip" key={t.id}>
                  {t.label}
                  {t.evergreen ? " · Evergreen" : ""}
                  <button
                    type="button"
                    class="secondary"
                    aria-label={`Remove topic ${t.label}`}
                    onClick={async () => {
                      await removeTopic(t.id);
                      await onChanged(`Removed topic “${t.label}”.`);
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </section>

        <section>
          <h3>Manual &amp; evergreen links</h3>
          <form class="m5-form" onSubmit={addManualLink}>
            <input
              type="text"
              name="manualUrl"
              placeholder="YouTube URL or 11-char video ID"
              value={linkInput}
              onInput={(e) => setLinkInput(e.currentTarget.value)}
            />
            <input
              type="text"
              name="manualTitle"
              placeholder="Title"
              value={linkTitle}
              onInput={(e) => setLinkTitle(e.currentTarget.value)}
            />
            <div class="m5-row">
              <input
                type="text"
                name="manualChannel"
                placeholder="Channel"
                value={linkChannel}
                onInput={(e) => setLinkChannel(e.currentTarget.value)}
              />
              <input
                type="number"
                name="manualMinutes"
                min="1"
                max="600"
                placeholder="Min"
                value={linkMinutes}
                onInput={(e) => setLinkMinutes(e.currentTarget.value)}
              />
            </div>
            {topics.length > 0 && (
              <select
                name="manualTopic"
                value={linkTopicId}
                onChange={(e) => setLinkTopicId(e.currentTarget.value)}
              >
                <option value="">No topic</option>
                {topics.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            )}
            <label class="inline-check">
              <input
                type="checkbox"
                name="manualEvergreen"
                checked={linkEvergreen}
                onChange={(e) => setLinkEvergreen(e.currentTarget.checked)}
              />
              Evergreen candidate
            </label>
            <button type="submit" disabled={busy || !linkInput.trim()}>
              Add link
            </button>
          </form>
          {manualCandidates.length > 0 && (
            <div class="m5-chips">
              {manualCandidates.map((c) => (
                <span class="m5-chip" key={c.video.videoId}>
                  {c.video.title}
                  <button
                    type="button"
                    class="secondary"
                    aria-label={`Remove ${c.video.title}`}
                    onClick={async () => {
                      await removeCandidate(c.video.videoId);
                      await onChanged("Removed manual candidate.");
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </section>

        <section>
          <h3>Subscribed channels &amp; YouTube Data API (optional)</h3>
          <form class="m5-form" onSubmit={addChannel}>
            <div class="m5-row">
              <input
                type="text"
                name="channelId"
                placeholder="Channel ID (UC...)"
                value={channelId}
                onInput={(e) => setChannelId(e.currentTarget.value)}
              />
              <input
                type="text"
                name="channelLabel"
                placeholder="Label"
                value={channelLabel}
                onInput={(e) => setChannelLabel(e.currentTarget.value)}
              />
              <button type="submit" disabled={busy || !channelId.trim()}>
                Add
              </button>
            </div>
          </form>
          {channels.length > 0 && (
            <div class="m5-chips">
              {channels.map((ch) => (
                <span class="m5-chip" key={ch.channelId}>
                  {ch.label}
                  <button
                    type="button"
                    class="secondary"
                    aria-label={`Remove channel ${ch.label}`}
                    onClick={async () => {
                      await removeChannel(ch.channelId);
                      await onChanged();
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <form class="m5-form" onSubmit={saveApiSettings}>
            <div class="m5-row">
              <input
                type="password"
                name="youtubeApiKey"
                placeholder="YouTube Data API v3 key (optional)"
                value={apiKey}
                onInput={(e) => setApiKey(e.currentTarget.value)}
              />
              <input
                type="number"
                name="quotaBudget"
                min="10"
                max="10000"
                value={budget}
                onInput={(e) => setBudget(e.currentTarget.value)}
                aria-label="Daily quota unit budget"
              />
              <button type="submit" class="secondary" disabled={busy || fetching}>
                Save API
              </button>
            </div>
          </form>
          <p class="m5-meta">
            Daily quota ({config.quota.day}): {config.quota.used} /{" "}
            {config.quota.budget} units · Cached API items: {cachedApiCount} ·
            Last fetch: {formatAge(config.lastFetchAt)}
          </p>
          <div class="m5-row">
            <button
              type="button"
              disabled={busy || fetching}
              onClick={refreshFromApi}
            >
              {fetching ? "Fetching…" : "Refresh via YouTube API"}
            </button>
            {cachedApiCount > 0 && (
              <button
                type="button"
                class="secondary"
                disabled={busy || fetching}
                onClick={async () => {
                  await clearCachedApiCandidates();
                  await onChanged("Cleared cached API candidates.");
                }}
              >
                Clear API cache
              </button>
            )}
          </div>
          {status && <p role="status">{status}</p>}
        </section>
      </div>
    </details>
  );
}

function MetricRow({
  label,
  a,
  b,
}: {
  label: string;
  a: PolicyBreakdown;
  b: PolicyBreakdown;
}) {
  const fmt = (v: number | null, suffix = "") =>
    v === null ? "—" : `${v}${suffix}`;
  return (
    <tr>
      <td>{label}</td>
      <td>
        {a.impressions} imp / {a.days}d ·{" "}
        {fmt(a.usefulPer10)} /10 · {a.newChannelsDiscovered} new ch ·{" "}
        {fmt(a.medianTimeToUsefulSec, "s")} · {a.unwantedRepeats} repeats
      </td>
      <td>
        {b.impressions} imp / {b.days}d ·{" "}
        {fmt(b.usefulPer10)} /10 · {b.newChannelsDiscovered} new ch ·{" "}
        {fmt(b.medianTimeToUsefulSec, "s")} · {b.unwantedRepeats} repeats
      </td>
    </tr>
  );
}

export function EvaluationPanel({
  evalLog,
  onCleared,
}: {
  evalLog: EvalLog;
  onCleared: () => Promise<void>;
}) {
  const reports = evaluatePolicies(evalLog);
  const totalImps = evalLog.impressions.length;
  const totalOuts = evalLog.outcomes.length;

  return (
    <details class="panel m5-panel">
      <summary>
        Policy evaluation · {totalImps} impressions · {totalOuts} outcomes
      </summary>
      <p>
        Compares the <strong>Ranked</strong> policy against the{" "}
        <strong>Chronological baseline</strong> on held-out days. Logged clicks
        are position-biased; check sample counts before drawing conclusions.
      </p>
      <table class="m5-table">
        <thead>
          <tr>
            <th>Pool</th>
            <th>Ranked</th>
            <th>Chronological baseline</th>
          </tr>
        </thead>
        <tbody>
          <MetricRow
            label="Overall"
            a={reports.ranked.overall}
            b={reports.chronological.overall}
          />
          <MetricRow
            label="Shared (Home)"
            a={reports.ranked.shared}
            b={reports.chronological.shared}
          />
          <MetricRow
            label="New sources"
            a={reports.ranked.newSources}
            b={reports.chronological.newSources}
          />
        </tbody>
      </table>
      <p class="m5-meta">
        Columns show: impressions / days · useful ratings per 10 impressions ·
        positively rated new channels · median time to first useful choice ·
        unwanted repeats.
      </p>
      {totalImps + totalOuts > 0 && (
        <button
          type="button"
          class="secondary"
          onClick={async () => {
            await clearEvalLog();
            await onCleared();
          }}
        >
          Clear evaluation log
        </button>
      )}
    </details>
  );
}
