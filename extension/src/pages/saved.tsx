import { useEffect, useState } from "preact/hooks";
import { send, type Replies, type Rule } from "../api";
import { matches } from "../domain/rules";
import { describe } from "./rules";

type Item = Replies["LIST"]["items"][number];
type Action = "queue" | "summarized" | "watched" | "dismiss" | "restore";
const labels = {
  queue: "Copy for NotebookLM",
  summarized: "Mark summarized",
  watched: "Mark watched",
  dismiss: "Dismiss",
  restore: "Restore to feed",
};

export function Saved({
  rows,
  rules,
  filters,
  busy,
  setBusy,
  setBatch,
  reload,
  children,
}: {
  rows: Item[];
  rules: Rule[];
  filters: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setBatch: (ids: Map<string, number>) => void;
  reload: () => Promise<void>;
  children: (row: Item) => preact.ComponentChildren;
}) {
  const [selection, select] = useState(new Set<string>());
  useEffect(() => select(new Set()), [filters]);
  const [notice, setNotice] = useState("");
  const [fallback, setFallback] = useState("");
  const [remaining, setRemaining] = useState<Rule[]>([]);
  const checked = ({ state }: Item) => selection.has(state.videoId);
  const selected = rows.filter(checked);
  const all = !!rows.length && selected.length === rows.length;
  async function apply(intent: Action) {
    if (busy || !selected.length) return;
    setBusy(true);
    setNotice("");
    setRemaining([]);
    setFallback("");
    let message = "";
    let fallbackUrls = "";
    try {
      if (intent === "queue") {
        setBatch(new Map(selected.map(({ video }, i) => [video.videoId, i + 1])));
        const urls = selected
          .map(({ video }) => "https://www.youtube.com/watch?v=" + video.videoId)
          .join("\n");
        try {
          await navigator.clipboard.writeText(urls);
          message =
            "Copied " +
            selected.length +
            (selected.length === 1 ? " link. " : " links. ");
        } catch {
          fallbackUrls = urls;
          message = "Clipboard unavailable. Copy the links below. ";
        }
      }
      const restored: Item[] = [];
      let failed = 0;
      for (const row of selected) {
        try {
          const receipt = await send({
            type: "APPLY",
            actionId: crypto.randomUUID(),
            intent,
            video: row.video,
            expectedRevision: row.state.revision,
          });
          if (!receipt.ok) failed++;
          else if (intent === "restore") restored.push(row);
        } catch {
          failed++;
        }
      }
      await reload().catch(() => {});
      setRemaining(
        rules.filter((rule) =>
          restored.some(({ video }) => matches(rule, video)),
        ),
      );
      if (failed)
        message +=
          "Couldn’t confirm " +
          failed +
          " of " +
          selected.length +
          " changes. Check Saved and History before retrying.";
      else if (intent === "queue")
        message +=
          "Paste into NotebookLM, then select only the episodes that worked and mark them summarized.";
      else if (intent === "restore") message = "Restored to feed.";
      else message = "Moved to History (" + selected.length + ").";
      setFallback(fallbackUrls);
      select(new Set());
      setNotice(message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <section class="panel batch">
        <div>
          <label>
            <input
              type="checkbox"
              aria-label="Select all shown"
              disabled={busy || !rows.length}
              checked={all}
              onChange={() =>
                select(
                  all
                    ? new Set()
                    : new Set(rows.map(({ state }) => state.videoId)),
                )
              }
            />
            Select all shown ({rows.length})
          </label>
          <span>{selected.length} selected</span>
          <a
            href="https://notebooklm.google.com/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Open NotebookLM ↗
          </a>
        </div>
        <div>
          {(Object.keys(labels) as Action[]).map((intent) => (
            <button
              key={intent}
              class={intent === "queue" ? "" : "secondary"}
              disabled={busy || !selected.length}
              onClick={() => apply(intent)}
            >
              {labels[intent]}
              {intent === "summarized" && selected.length > 0
                ? " (" + selected.length + ")"
                : ""}
            </button>
          ))}
        </div>
        <p role="status">
          {busy
            ? "Updating Saved…"
            : notice ||
              "Copy links to queue episodes for summary. Mark them summarized when you’re done."}
          {!!remaining.length && (
            <>
              {" "}
              Still matches {remaining.map(describe).join(", ")}.{" "}
              <a href="#rules">Edit rules</a>
            </>
          )}
        </p>
        {fallback && (
          <textarea
            aria-label="Links to copy"
            readOnly
            rows={Math.min(6, fallback.split("\n").length)}
            value={fallback}
            onFocus={(e) => e.currentTarget.select()}
          />
        )}
      </section>
      {!!rows.length && (
        <ul>
          {rows.map((row) => (
            <li key={row.video.videoId}>
              <input
                type="checkbox"
                disabled={busy}
                aria-label={"Select " + (row.video.title || row.video.videoId)}
                checked={checked(row)}
                onChange={() => {
                  const next = new Set(selection);
                  if (checked(row)) next.delete(row.video.videoId);
                  else next.add(row.video.videoId);
                  select(next);
                }}
              />
              {children(row)}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
