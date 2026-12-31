import { backupBytes } from "../domain/limits";
import { useState } from "preact/hooks";
import { send, type Preview } from "../api";
import { attachSummaries, decode } from "../db/backup";
import { importSummaries, listSummaries } from "../db/summaries";

export function Backup() {
  const [pending, setPending] = useState<{ json: string; info: Preview }>();
  const [includeSummaries, setIncludeSummaries] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  async function run(action: () => Promise<void>, failure: string) {
    setBusy(true);
    setStatus("");
    setError("");
    try {
      await action();
    } catch {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  function download() {
    return run(async () => {
      let json = await send({ type: "EXPORT" });
      if (includeSummaries) {
        const summaries = await listSummaries();
        json = attachSummaries(json, summaries);
      }
      const url = URL.createObjectURL(
        new Blob([json], { type: "application/json" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download =
        "TubeCurator-" + new Date().toISOString().slice(0, 10) + ".json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setStatus("Check Firefox downloads for your JSON backup.");
    }, "Couldn’t export your data. Check that your backup fits the 32 MiB limit.");
  }
  function preview(file: File) {
    setPending(undefined);
    if (file.size > backupBytes) {
      setStatus("");
      setError("This backup exceeds the 32 MiB limit.");
      return;
    }
    return run(async () => {
      const json = new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer(),
      );
      const info = await send({ type: "PREVIEW", json });
      setPending({ json, info });
    }, "Couldn’t read this backup. Choose a valid TubeCurator JSON file from a supported version.");
  }
  function restore() {
    if (!pending?.info.empty) return;
    const { json } = pending;
    setPending(undefined);
    return run(async () => {
      const parsed = decode(json);
      await send({ type: "IMPORT", json });
      if (parsed.summaries?.length) {
        await importSummaries(parsed.summaries);
      }
      setStatus(
        "Backup restored. Open Saved, History, Summaries, Rules or Settings to review your data.",
      );
    }, "Couldn’t confirm the restore. Check History and choose the file again to check whether this profile is still empty.");
  }
  const info = pending?.info;
  return (
    <>
      <h1>Backup</h1>
      <section class="panel">
        <h2>Export this profile</h2>
        <p>
          Save video details, Saved, history, ratings, rules and settings in one
          JSON file. Anyone with the file can read it. Keep it somewhere
          private. Backups are limited to 32 MiB. They exclude observations and
          sync credentials, and exclude summaries unless you opt in below.
        </p>
        <label>
          <input
            type="checkbox"
            checked={includeSummaries}
            disabled={busy}
            onChange={(e) => setIncludeSummaries(e.currentTarget.checked)}
          />{" "}
          Include saved summaries
        </label>
        <button disabled={busy} onClick={download}>
          Export JSON
        </button>
      </section>
      <section class="panel">
        <h2>Restore a backup</h2>
        <p>
          Use a fresh Firefox profile before changing any settings or marking
          videos. You can preview a file here without changing this profile.
        </p>
        <label>
          Backup file
          <input
            type="file"
            accept=".json,application/json"
            disabled={busy}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) preview(file);
            }}
          />
        </label>
        {info && (
          <div aria-live="polite">
            <h3>Backup from {new Date(info.exportedAt).toLocaleString()}</h3>
            <dl>
              <dt>Video records</dt>
              <dd>{info.videos}</dd>
              <dt>Ratings</dt>
              <dd>{info.ratings}</dd>
              <dt>Rules</dt>
              <dd>{info.rules}</dd>
              {info.summaries !== undefined && (
                <>
                  <dt>Summaries</dt>
                  <dd>{info.summaries}</dd>
                </>
              )}
            </dl>
            {info.empty ? (
              <button disabled={busy} onClick={restore}>
                Restore into this profile
              </button>
            ) : (
              <p>
                This profile already contains TubeCurator data. TubeCurator
                can’t merge histories.{" "}
                <a
                  href="https://support.mozilla.org/en-US/kb/profile-manager-create-remove-switch-firefox-profiles"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Create a separate Firefox profile
                </a>
                , install TubeCurator there and restore before making any
                changes.
              </p>
            )}
            <button class="secondary" onClick={() => setPending(undefined)}>
              Cancel
            </button>
          </div>
        )}
      </section>
      <p role="status">{busy ? "Working…" : status}</p>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
