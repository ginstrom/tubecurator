import { useEffect, useState } from "preact/hooks";
import { configure, disconnect, resolveConflict, syncInfo } from "../db/sync";
import { originOf, permissions, type Value } from "../domain/sync";

function describe(v: Value) {
  switch (v.kind) {
    case "preference":
      return v.key + (v.value ? " on" : " off");
    case "rule":
      return (v.removed ? "Remove " : "Block ") + v.rule.value;
    case "tags":
      return v.tags.join(", ") || "Clear tags";
    case "rating":
      return ["Less like this", "Unrated", "More like this"][v.rating + 1];
    case "status":
      return (
        v.method ??
        (v.pendingSummary
          ? "Pending summary"
          : v.disposition === "inbox"
            ? "Restore to feed"
            : v.disposition)
      );
  }
}
export function Sync() {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof syncInfo>>>();
  const [url, setUrl] = useState(""),
    [device, setDevice] = useState(""),
    [token, setToken] = useState("");
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  async function refresh() {
    const data = await syncInfo();
    setInfo(data);
  }
  useEffect(() => {
    const load = () =>
      refresh().catch(() => setMessage("Couldn’t read sync settings."));
    void load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, []);
  async function run(action: () => Promise<void>, stop = false) {
    setBusy(true);
    setMessage("");
    try {
      await action();
      if (!stop) await browser.runtime.sendMessage({ type: "SYNC" });
      setMessage(
        stop
          ? "Disconnected. Your local library is unchanged."
          : "Sync finished.",
      );
    } catch (error) {
      setMessage(
        (error instanceof Error ? error.message : "Couldn’t sync.") +
          " Your library remains available.",
      );
    } finally {
      setBusy(false);
      await refresh().catch(() => setMessage("Couldn’t read sync settings."));
    }
  }
  async function connect() {
    const origin = originOf(info?.origin ?? url.trim());
    if (!(await browser.permissions.request(permissions(origin))))
      throw Error("Firefox didn’t allow access.");
    await configure(origin, info?.deviceId ?? device.trim(), token.trim());
    setToken("");
  }
  return (
    <>
      <h1>Sync</h1>
      <section class="panel">
        <h2>
          {info?.origin
            ? "Sync server · " + info.origin
            : "Connect a personal server"}
        </h2>
        <p>
          Sync sends your existing library, video details, personal tags,
          ratings, filters and rules to your HTTPS server every five minutes and
          when Firefox starts. Transcripts, summaries and Discover observations
          stay here. Use a different device ID and token on each computer.
        </p>
        <p>
          Export a backup first. Anyone with a device token can read and change
          this library. Firefox stores the token in this profile.
        </p>
        <fieldset disabled={busy || !info}>
          {info?.origin ? (
            <>
              <p>
                Device {info.deviceId} · {info.pending} queued
                {info.lastSuccess &&
                  " · Last synced " +
                    new Date(info.lastSuccess).toLocaleString()}
              </p>
              {info.failed && (
                <p role="alert">
                  The last sync failed. Check your connection and device token,
                  then try again.
                </p>
              )}
              <button onClick={() => run(async () => {})}>Sync now</button>
              <button
                class="secondary"
                onClick={() => {
                  if (
                    confirm(
                      "Stop syncing and discard queued changes? Your library stays here. Server records remain.",
                    )
                  )
                    void run(async () => {
                      await disconnect();
                      setToken("");
                      await browser.permissions.remove(
                        permissions(info.origin!),
                      );
                    }, true);
                }}
              >
                Disconnect
              </button>
            </>
          ) : (
            <div class="filters">
              <label>
                Server origin
                <input
                  type="url"
                  placeholder="https://sync.example.org"
                  value={url}
                  onInput={(e) => setUrl(e.currentTarget.value)}
                />
              </label>
              <label>
                Device ID
                <input
                  value={device}
                  onInput={(e) => setDevice(e.currentTarget.value)}
                />
              </label>
            </div>
          )}
          <div class="filters">
            <label>
              Device token
              <input
                autocomplete="off"
                type="password"
                value={token}
                onInput={(e) => setToken(e.currentTarget.value)}
              />
            </label>
          </div>
          <button
            disabled={!token.trim() || (!info?.origin && (!url || !device))}
            onClick={() => run(connect)}
          >
            {info?.origin ? "Update token and access" : "Enable sync"}
          </button>
        </fieldset>
        <p role="status">{busy ? "Syncing…" : message}</p>
      </section>
      {info?.conflicts.map((c) => (
        <section key={c.entityId} class="panel report">
          <h2>
            Review changes ·{" "}
            {"video" in c.value ? c.value.video.title : c.entityId}
          </h2>
          <p>
            Currently using {describe(c.value)}. Choose which change to keep on
            both computers.
          </p>
          <fieldset disabled={busy}>
            {[c.value, ...c.alternatives].map((v, i) => (
              <button onClick={() => run(() => resolveConflict(c, i))}>
                {describe(v)}
              </button>
            ))}
          </fieldset>
        </section>
      ))}
    </>
  );
}
