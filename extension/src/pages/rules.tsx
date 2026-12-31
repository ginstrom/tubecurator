import { useState } from "preact/hooks";
import { send, type Rule, type Video } from "../api";
import { matches, normalize } from "../domain/rules";
const labels = {
  title: "Title contains",
  channel: "Channel ID",
  playlist: "Playlist ID",
};
export function describe(rule: Rule) {
  return labels[rule.kind] + " “" + rule.value + "”";
}
export function Rules({
  rules,
  videos,
  refresh,
}: {
  rules: Rule[];
  videos: Video[];
  refresh: () => void;
}) {
  const [kind, setKind] = useState<Rule["kind"]>("title");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const draft = { kind, value: value.trim() };
  const valid =
    kind === "title"
      ? !!draft.value
      : kind === "channel"
        ? /^UC[\w-]{22}$/.test(draft.value)
        : /^[\w-]{2,128}$/.test(draft.value);
  const duplicate = rules.some(
    (r) =>
      r.kind === kind &&
      (kind === "title"
        ? normalize(r.value) === normalize(draft.value)
        : r.value === draft.value),
  );
  const preview = valid ? videos.filter((v) => matches(draft, v)) : [];
  async function change(rule: Rule, remove: boolean) {
    setBusy(true);
    setError("");
    try {
      await send({ type: "RULE", rule, remove });
      if (!remove) setValue("");
      refresh();
    } catch {
      setError("Couldn’t update rules. Check the value and try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <h1>Rules</h1>
      <section class="panel">
        <h2>Hide on Home</h2>
        <p>
          Try a rule against History here. To preview matches on your current
          Home feed, open a card’s menu on Home.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && !duplicate && !busy) change(draft, false);
          }}
        >
          <div class="filters">
            <label>
              Match by
              <select
                disabled={busy}
                value={kind}
                onChange={(e) => {
                  setKind(e.currentTarget.value as Rule["kind"]);
                  setValue("");
                }}
              >
                {Object.entries(labels).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {kind === "title" ? "Words or phrase" : labels[kind]}
              <input
                type="text"
                disabled={busy}
                maxLength={
                  kind === "title" ? 200 : kind === "channel" ? 24 : 128
                }
                value={value}
                onInput={(e) => setValue(e.currentTarget.value)}
              />
            </label>
          </div>
          {kind === "title" && (
            <p>
              Matches literal text anywhere in a title, ignoring case. For a
              recurring show, leave out the episode number.
            </p>
          )}
          <p role="status">
            {duplicate
              ? "This rule already exists."
              : kind === "playlist"
                ? "Use the list ID from a playlist URL. History only contains videos."
                : kind === "channel" && !valid
                  ? "Use a 24-character ID beginning with UC. Handles and channel names can change."
                  : valid
                    ? preview.length + " matching videos in History"
                    : ""}
          </p>
          {!!preview.length && (
            <ul class="preview">
              {preview.map((v) => (
                <li key={v.videoId} dir="auto">
                  {v.title}
                </li>
              ))}
            </ul>
          )}
          <button disabled={busy || !valid || duplicate}>Add rule</button>
        </form>
      </section>
      <h2>My rules ({rules.length})</h2>
      {rules.length ? (
        <ul>
          {rules.map((rule) => (
            <li key={rule.kind + rule.value}>
              <div>{describe(rule)}</div>
              <button
                class="secondary"
                aria-label={"Remove " + describe(rule)}
                disabled={busy}
                onClick={() => change(rule, true)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>No custom rules yet.</p>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
