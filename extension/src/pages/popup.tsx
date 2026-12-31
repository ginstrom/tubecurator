import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { Counts, PageQuery } from "../api";
import { Brand, Preferences, useChanges } from "./shared";

async function queryPage(type: PageQuery["type"]): Promise<Counts | undefined> {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return;
  // Firefox can omit tab.url without the tabs permission. The visible demo
  // listens on runtime messaging since it's not a content script.
  if (tab.url?.startsWith(browser.runtime.getURL("demo.html")))
    return browser.runtime.sendMessage({ type, tabId: tab.id });
  try {
    const result = await browser.tabs.sendMessage(tab.id, { type });
    if (result) return result;
  } catch {
    if (tab.url) return;
  }
  if (!tab.url) return browser.runtime.sendMessage({ type, tabId: tab.id });
}

function Popup() {
  const { version } = useChanges();
  const [counts, setCounts] = useState<Counts>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    const load = () =>
      queryPage("COUNTS")
        .catch(() => undefined)
        .then((value) => {
          if (active) setCounts(value);
        });
    load();
    const timer = setInterval(load, 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [version]);
  async function reveal() {
    setBusy(true);
    try {
      const result = await queryPage("REVEAL");
      setError(!result);
      setCounts(result);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Brand />
      {counts ? (
        <>
          <h1>{counts.revealed ? "Revealed" : "Hidden"} on this page</h1>
          <dl>
            <dt>Mixes</dt>
            <dd>{counts.mix}</dd>
            <dt>Shorts cards or shelves</dt>
            <dd>{counts.shorts}</dd>
            <dt>Playables cards or shelves</dt>
            <dd>{counts.playables}</dd>
            <dt>Custom rules</dt>
            <dd>{counts.custom}</dd>
            <dt>Saved</dt>
            <dd>{counts.saved}</dd>
            <dt>Consumed</dt>
            <dd>{counts.consumed}</dd>
            <dt>Dismissed</dt>
            <dd>{counts.dismissed}</dd>
          </dl>
          <button disabled={busy} onClick={reveal}>
            {counts.revealed ? "Hide again" : "Show hidden for this visit"}
          </button>
        </>
      ) : (
        <p>Open YouTube Home or the demo to see hidden videos.</p>
      )}
      {error && (
        <p role="alert">
          Couldn’t change the view. Refresh the page and try again.
        </p>
      )}
      <Preferences compact />
      <nav>
        <a href="dashboard.html" target="_blank" rel="noopener">
          Open dashboard
        </a>
        <a href="dashboard.html#saved" target="_blank" rel="noopener">
          Saved
        </a>
        <a href="dashboard.html#settings" target="_blank" rel="noopener">
          Settings
        </a>
      </nav>
    </>
  );
}
render(<Popup />, document.getElementById("app")!);
