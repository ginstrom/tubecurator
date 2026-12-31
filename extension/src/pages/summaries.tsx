import { useEffect, useRef, useState } from "preact/hooks";
import { send, type Video, type State } from "../api";
import {
  cacheKey,
  highlights,
  extract,
  maxBytes,
  model,
  processLlmParts,
  processParts,
  promptVersion,
  splitTranscript,
  type LlmPart,
  type Summary,
  type Quote,
} from "../domain/summary";
import {
  buildHandoffChunks,
  providerLaunchUrl,
  validateCustomUrl,
  webLlmProviders,
  type WebLlmProviderId,
} from "../domain/llm-handoff";
import {
  cachedSummary,
  listSummaries,
  removeSummary,
  saveSummary,
} from "../db/summaries";
import { syncConnection } from "../db/sync";
import {
  fetchServiceLlmConfig,
  summarizeChunkViaService,
  type ServiceConnection,
  type ServiceLlmConfig,
} from "../db/llm";

type SummaryMode = "local" | "web" | "service";

const HANDOFF_PREF_KEY = "tc.llmHandoff";
function loadHandoffPref(): { provider: WebLlmProviderId; customUrl: string } {
  try {
    const raw = localStorage.getItem(HANDOFF_PREF_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as {
        provider?: unknown;
        customUrl?: unknown;
      };
      const provider = webLlmProviders.some((p) => p.id === parsed.provider)
        ? (parsed.provider as WebLlmProviderId)
        : "chatgpt";
      const customUrl =
        typeof parsed.customUrl === "string" ? parsed.customUrl : "";
      return { provider, customUrl };
    }
  } catch {
    /* ignore storage errors */
  }
  return { provider: "chatgpt", customUrl: "" };
}
function saveHandoffPref(provider: WebLlmProviderId, customUrl: string) {
  try {
    localStorage.setItem(
      HANDOFF_PREF_KEY,
      JSON.stringify({ provider, customUrl }),
    );
  } catch {
    /* ignore */
  }
}

function source(q: Quote) {
  return (
    <span dir="auto">
      {q.text}{" "}
      <small>
        {q.time && q.time + " · "}line {q.line}
      </small>
    </span>
  );
}

function LlmReport({ result }: { result: Summary }) {
  const rawParts = result.llmParts ?? [];
  const parts = rawParts.filter((p): p is LlmPart => p !== null);
  const claims = Array.from(new Set(parts.flatMap((p) => p.claims)));
  const evidence = Array.from(new Set(parts.flatMap((p) => p.evidence)));
  const uncertainty = Array.from(new Set(parts.flatMap((p) => p.uncertainty)));
  const segments = parts.flatMap((p) => p.segments);
  return (
    <div class="report">
      <small>
        {result.model} · {result.language} ·{" "}
        {new Date(result.createdAt).toLocaleString()}
      </small>
      {parts.length !== rawParts.length && (
        <p role="alert">
          Incomplete ({parts.length} of {rawParts.length} sections). Supply the
          same transcript and language to retry missing sections.
        </p>
      )}
      <h3>Main thesis</h3>
      {parts.map((p, i) => (
        <p key={i} dir="auto">
          {parts.length > 1 && <small>§{i + 1} </small>}
          {p.thesis}
        </p>
      ))}
      {(
        [
          ["Key claims", claims],
          ["Evidence offered", evidence],
          ["Uncertainty", uncertainty],
        ] as const
      ).map(([heading, items]) => (
        <details open key={heading}>
          <summary>{heading}</summary>
          {items.length ? (
            items.map((text, i) => (
              <p key={i} dir="auto">
                {text}
              </p>
            ))
          ) : (
            <p>None noted.</p>
          )}
        </details>
      ))}
      <details open>
        <summary>Worthwhile segments</summary>
        {segments.length ? (
          segments.map((seg, i) => (
            <p key={i} dir="auto">
              {seg.time && <small>{seg.time} · </small>}
              {seg.note}
            </p>
          ))
        ) : (
          <p>None noted.</p>
        )}
      </details>
    </div>
  );
}

function Report({ result }: { result: Summary }) {
  if (result.kind === "external") {
    return (
      <div class="report">
        <small>
          {result.model} · {result.language} ·{" "}
          {new Date(result.createdAt).toLocaleString()}
        </small>
        <p dir="auto" style="white-space: pre-wrap">
          {result.notes ?? ""}
        </p>
      </div>
    );
  }
  if (result.kind === "llm" && result.llmParts) {
    return <LlmReport result={result} />;
  }
  const parts = result.parts.filter((p) => p !== null);
  return (
    <div class="report">
      <small>
        {result.model} · {result.language} ·{" "}
        {new Date(result.createdAt).toLocaleString()}
      </small>
      {parts.length !== result.parts.length && (
        <p role="alert">
          Incomplete ({parts.length} of {result.parts.length} sections). Supply
          the same transcript and language to retry missing sections.
        </p>
      )}
      <h3>Possible thesis</h3>
      {source(
        extract(
          parts.map((p) => p.main),
          result.language,
        ).main,
      )}
      {(["claim", "evidence", "uncertainty"] as const).map((field) => {
        const quotes = parts.flatMap((p) => (p[field] ? [p[field]] : []));
        return (
          <details open key={field}>
            <summary>
              {
                {
                  claim: "Key claims",
                  evidence: "Possible evidence",
                  uncertainty: "Uncertainty",
                }[field]
              }
            </summary>
            {quotes.length ? (
              highlights(quotes, 5).map((q) => <p>{source(q)}</p>)
            ) : (
              <p>No matching excerpt found.</p>
            )}
          </details>
        );
      })}
      <details>
        <summary>Segments worth checking</summary>
        {result.parts.map((p, i) => (
          <p>
            §{i + 1} {p ? source(p.main) : "Missing"}
          </p>
        ))}
      </details>
    </div>
  );
}

export function Transcript({ video, state }: { video: Video; state: State }) {
  const [opened, setOpened] = useState(false);
  return (
    <>
      <button class="secondary" onClick={() => setOpened(true)}>
        Transcript
      </button>
      {opened && (
        <Editor video={video} state={state} close={() => setOpened(false)} />
      )}
    </>
  );
}
function Editor({
  video,
  state,
  close,
}: {
  video: Video;
  state: State;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | null>(null);
  const initialPref = useRef(loadHandoffPref());
  const [mode, setMode] = useState<SummaryMode>("local");
  const [input, setInput] = useState("");
  const [language, setLanguage] = useState<"en" | "ja">("en");
  const [result, setResult] = useState<Summary>();
  const [preview, setPreview] = useState<Quote[]>([]);
  const [llmPreview, setLlmPreview] = useState<LlmPart>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [provider, setProvider] = useState<WebLlmProviderId>(
    initialPref.current.provider,
  );
  const [customUrl, setCustomUrl] = useState(initialPref.current.customUrl);
  const [handoffChunks, setHandoffChunks] = useState<string[]>([]);
  const [handoffIndex, setHandoffIndex] = useState(0);
  const [fallbackPrompt, setFallbackPrompt] = useState("");
  const [externalNotes, setExternalNotes] = useState("");
  const [serviceConn, setServiceConn] = useState<ServiceConnection | null>(
    null,
  );
  const [serviceConfig, setServiceConfig] = useState<ServiceLlmConfig | null>(
    null,
  );
  const [serviceStatus, setServiceStatus] = useState("");
  const revision = useRef(state.revision);

  useEffect(() => {
    dialog.current?.showModal();
    return () => controller.current?.abort();
  }, []);

  useEffect(() => {
    if (mode !== "service") return;
    let active = true;
    const abort = new AbortController();
    setServiceStatus("Checking personal service…");
    setServiceConfig(null);
    syncConnection()
      .then(async (conn) => {
        if (!active) return;
        setServiceConn(conn);
        if (!conn) {
          setServiceStatus(
            "Connect your personal server in the Sync tab to use a server-side LLM.",
          );
          return;
        }
        const cfg = await fetchServiceLlmConfig(conn, abort.signal);
        if (!active) return;
        setServiceConfig(cfg);
        if (!cfg.configured) {
          setServiceStatus(
            cfg.error ??
              "No LLM provider is configured on your personal service. Set TC_LLM_PROVIDER on the server.",
          );
        } else {
          setServiceStatus("");
        }
      })
      .catch((err) => {
        if (!active || abort.signal.aborted) return;
        setServiceStatus(
          err instanceof Error
            ? err.message
            : "Couldn’t reach your personal service.",
        );
      });
    return () => {
      active = false;
      abort.abort();
    };
  }, [mode]);

  function reset(text = "") {
    setInput(text);
    setResult(undefined);
    setPreview([]);
    setLlmPreview(undefined);
    setHandoffChunks([]);
    setHandoffIndex(0);
    setFallbackPrompt("");
    setNotice("");
  }

  async function load(file: File) {
    reset();
    setBusy(true);
    try {
      if (file.size > maxBytes || !/\.(txt|srt|vtt)$/i.test(file.name))
        throw Error();
      const text = new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer(),
      );
      splitTranscript(text);
      setInput(text);
    } catch {
      setNotice("Choose a UTF-8 .txt, .srt or .vtt transcript up to 1 MB.");
    } finally {
      setBusy(false);
    }
  }

  async function runLocal(brief: boolean) {
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    reset(input);
    revision.current = state.revision;
    try {
      const chunks = splitTranscript(input);
      const key = await cacheKey(video.videoId, input, language);
      const existing = await cachedSummary(key);
      const summary = await processParts(
        chunks,
        existing ?? {
          key,
          language,
          video,
          createdAt: Date.now(),
          model,
          promptVersion,
          parts: chunks.map(() => null),
          kind: "local",
        },
        abort.signal,
        (i) => setNotice("Section " + i + " of " + chunks.length),
      );
      abort.signal.throwIfAborted();
      if (brief) {
        setPreview(
          highlights(
            summary.parts.flatMap((p) => (p ? [p.main] : [])),
            3,
          ),
        );
        setNotice(
          summary.parts.includes(null)
            ? "Incomplete preview"
            : "Preview · not saved",
        );
      } else {
        setSaving(true);
        const saved = await saveSummary(summary);
        setResult(saved);
        setNotice("Saved in Summaries. Episode status unchanged.");
        if (!saved.parts.includes(null)) setInput("");
      }
    } catch (e) {
      setNotice(
        abort.signal.aborted
          ? "Canceled."
          : e instanceof Error && e.name === "Error"
            ? e.message
            : "Couldn’t process or save the transcript. Try again.",
      );
    } finally {
      controller.current = null;
      setBusy(false);
      setSaving(false);
    }
  }

  async function runService(brief: boolean) {
    if (!serviceConn || !serviceConfig?.configured || !serviceConfig.model) {
      setNotice(serviceStatus || "Personal service LLM is not configured.");
      return;
    }
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    reset(input);
    revision.current = state.revision;
    try {
      const chunks = splitTranscript(input);
      const modelLabel = `${serviceConfig.provider}/${serviceConfig.model}`;
      if (brief) {
        setNotice(`Sending section 1 of ${chunks.length} to ${serviceConn.origin}…`);
        const part = await summarizeChunkViaService(
          serviceConn,
          video,
          chunks[0],
          language,
          abort.signal,
        );
        abort.signal.throwIfAborted();
        setLlmPreview(part);
        setNotice("Preview · not saved");
        return;
      }
      const key = await cacheKey(
        video.videoId,
        input,
        language,
        modelLabel,
        serviceConfig.promptVersion,
      );
      const existing = await cachedSummary(key);
      const summary = await processLlmParts(
        chunks,
        existing ?? {
          key,
          language,
          video,
          createdAt: Date.now(),
          model: modelLabel,
          promptVersion: serviceConfig.promptVersion,
          parts: [],
          kind: "llm",
          llmParts: chunks.map(() => null),
        },
        abort.signal,
        (i) => setNotice(`Section ${i} of ${chunks.length}`),
        (chunk, lang, signal) =>
          summarizeChunkViaService(serviceConn, video, chunk, lang, signal),
      );
      abort.signal.throwIfAborted();
      setSaving(true);
      const saved = await saveSummary(summary);
      setResult(saved);
      setNotice(
        saved.llmParts?.includes(null)
          ? "Saved partial summary in Summaries. Supply the same transcript to retry missing sections."
          : "Saved in Summaries. Episode status unchanged.",
      );
      if (!saved.llmParts?.includes(null)) setInput("");
    } catch (e) {
      setNotice(
        abort.signal.aborted
          ? "Canceled."
          : e instanceof Error
            ? e.message
            : "Couldn’t summarize with the personal service. Try again.",
      );
    } finally {
      controller.current = null;
      setBusy(false);
      setSaving(false);
    }
  }

  async function openWebLlm(partIndex = 0) {
    setFallbackPrompt("");
    setNotice("");
    revision.current = state.revision;
    try {
      const { chunks } = buildHandoffChunks(video, input, language);
      setHandoffChunks(chunks);
      const idx = Math.min(partIndex, chunks.length - 1);
      setHandoffIndex(idx);
      const prompt = chunks[idx];
      const { url, prefilled } = providerLaunchUrl(provider, prompt, customUrl);
      saveHandoffPref(provider, customUrl);
      let copied = false;
      try {
        await navigator.clipboard.writeText(prompt);
        copied = true;
      } catch {
        setFallbackPrompt(prompt);
      }
      window.open(url, "_blank", "noopener,noreferrer");
      const label =
        webLlmProviders.find((p) => p.id === provider)?.label ?? "LLM";
      const partNote =
        chunks.length > 1 ? ` (part ${idx + 1} of ${chunks.length})` : "";
      if (prefilled && copied) {
        setNotice(
          `Opened ${label}${partNote} with prompt prefilled and copied to clipboard. Episode status unchanged.`,
        );
      } else if (copied) {
        setNotice(
          `Copied prompt + transcript${partNote} and opened ${label}. Paste it there. Episode status unchanged.`,
        );
      } else {
        setNotice(
          `Opened ${label}${partNote}. Firefox blocked clipboard copy — copy the text below and paste it there.`,
        );
      }
    } catch (e) {
      setNotice(
        e instanceof Error
          ? e.message
          : "Couldn’t prepare the prompt for this LLM.",
      );
    }
  }

  async function copyHandoffPart(idx: number) {
    const prompt = handoffChunks[idx];
    if (!prompt) return;
    setHandoffIndex(idx);
    try {
      await navigator.clipboard.writeText(prompt);
      setFallbackPrompt("");
      setNotice(
        `Copied part ${idx + 1} of ${handoffChunks.length}. Paste it into your open LLM tab.`,
      );
    } catch {
      setFallbackPrompt(prompt);
      setNotice(
        `Firefox blocked clipboard copy for part ${idx + 1} — copy from the box below.`,
      );
    }
  }

  async function saveExternalSummary() {
    const notes = externalNotes.trim();
    if (!notes) {
      setNotice("Paste a summary before saving.");
      return;
    }
    setBusy(true);
    setSaving(true);
    try {
      const label =
        webLlmProviders.find((p) => p.id === provider)?.label ?? "External LLM";
      const key = await cacheKey(
        video.videoId,
        notes,
        language,
        `${label} (external)`,
        1,
      );
      const saved = await saveSummary({
        key,
        video,
        createdAt: Date.now(),
        language,
        model: `${label} (external)`,
        promptVersion: 1,
        parts: [],
        kind: "external",
        notes,
      });
      setResult(saved);
      setExternalNotes("");
      setNotice("Saved external summary in Summaries. Episode status unchanged.");
    } catch {
      setNotice("Couldn’t save this summary. Try again.");
    } finally {
      setBusy(false);
      setSaving(false);
    }
  }

  async function finish(intent: "save" | "summarized") {
    setBusy(true);
    try {
      const receipt = await send({
        type: "APPLY",
        actionId: crypto.randomUUID(),
        video,
        expectedRevision: revision.current,
        intent,
      });
      if (receipt.ok) dialog.current?.close();
      else
        setNotice("Episode changed. Close this window and check its status.");
    } catch {
      setNotice("Couldn’t confirm the change. Check Saved and History.");
    } finally {
      setBusy(false);
    }
  }

  const inputBytes = new TextEncoder().encode(input).length;
  const activeProvider =
    webLlmProviders.find((p) => p.id === provider) ?? webLlmProviders[0];
  let webDestination = activeProvider.baseUrl;
  if (provider === "custom") {
    try {
      webDestination = customUrl.trim() ? validateCustomUrl(customUrl) : "Enter a URL";
    } catch {
      webDestination = "Invalid URL";
    }
  }
  const summaryComplete =
    result &&
    ((result.kind === "llm" && !result.llmParts?.includes(null)) ||
      (result.kind === "external" && Boolean(result.notes)) ||
      ((!result.kind || result.kind === "local") && !result.parts.includes(null)));

  return (
    <>
      <dialog
        ref={dialog}
        class="panel transcript"
        aria-label="Transcript summary"
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClose={close}
      >
        <h2>{video.title || video.videoId}</h2>
        {mode === "local" && (
          <p>
            Firefox selects sentences by recurring words and clues like “study”
            or “might”. Check the excerpts against the original. Nothing leaves
            this profile.
          </p>
        )}
        {mode === "web" && (
          <p>
            Use your existing browser login (SSO) for ChatGPT, Claude, Gemini or
            a custom web LLM. TubeCurator formats the transcript with a summary
            prompt, copies it, and opens the provider in a new tab. You don’t
            have to bring the summary back.
          </p>
        )}
        {mode === "service" && (
          <p>
            Send transcript chunks to your personal TubeCurator server for LLM
            summarization. API keys stay on the server and raw transcripts are
            discarded after processing.
          </p>
        )}
        <fieldset disabled={busy}>
          <label>
            Method{" "}
            <select
              value={mode}
              onChange={(e) => {
                setMode(e.currentTarget.value as SummaryMode);
                reset(input);
              }}
            >
              <option value="local">Local excerpts (offline)</option>
              <option value="web">Send to LLM (browser account)</option>
              <option value="service">Personal service LLM</option>
            </select>
          </label>
          <label>
            Transcript
            <textarea
              rows={6}
              value={input}
              onInput={(e) => reset(e.currentTarget.value)}
            />
          </label>
          <input
            aria-label="Transcript file"
            type="file"
            accept=".txt,.vtt,.srt"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void load(file);
            }}
          />
          <label>
            Language{" "}
            <select
              value={language}
              onChange={(e) => {
                setLanguage(e.currentTarget.value as "en" | "ja");
                reset(input);
              }}
            >
              <option value="en">English</option>
              <option value="ja">日本語</option>
            </select>
          </label>

          {mode === "web" && (
            <>
              <label>
                Provider{" "}
                <select
                  value={provider}
                  onChange={(e) => {
                    const next = e.currentTarget.value as WebLlmProviderId;
                    setProvider(next);
                    saveHandoffPref(next, customUrl);
                  }}
                >
                  {webLlmProviders.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              {provider === "custom" && (
                <label>
                  Custom LLM URL
                  <input
                    type="url"
                    placeholder="https://... or http://localhost:3000"
                    value={customUrl}
                    onInput={(e) => {
                      setCustomUrl(e.currentTarget.value);
                      saveHandoffPref("custom", e.currentTarget.value);
                    }}
                  />
                </label>
              )}
              <p>
                {inputBytes.toLocaleString()} bytes · destination:{" "}
                {webDestination}
              </p>
              <button onClick={() => void openWebLlm(0)}>
                Copy &amp; open {activeProvider.label}
              </button>
              <button
                class="secondary"
                onClick={() => finish("summarized")}
              >
                Mark summarized
              </button>
              <button class="secondary" onClick={() => finish("save")}>
                Keep to watch
              </button>
              <button class="secondary" onClick={() => dialog.current?.close()}>
                Close
              </button>
            </>
          )}

          {mode === "service" && (
            <>
              <p>
                {inputBytes.toLocaleString()} bytes ·{" "}
                {serviceConn && serviceConfig?.configured
                  ? `destination: ${serviceConn.origin} (${serviceConfig.provider}/${serviceConfig.model})`
                  : serviceStatus || "Personal service LLM unavailable"}
              </p>
              <button
                class="secondary"
                disabled={!serviceConfig?.configured}
                onClick={() => void runService(true)}
              >
                Preview
              </button>
              <button
                disabled={!serviceConfig?.configured}
                onClick={() => void runService(false)}
              >
                Summarize
              </button>
              <button class="secondary" onClick={() => dialog.current?.close()}>
                Close
              </button>
            </>
          )}

          {mode === "local" && (
            <>
              <p>
                {inputBytes.toLocaleString()} bytes · local processing only
              </p>
              <button
                class="secondary"
                onClick={() => void runLocal(true)}
              >
                Preview
              </button>
              <button onClick={() => void runLocal(false)}>Summarize</button>
              <button class="secondary" onClick={() => dialog.current?.close()}>
                Close
              </button>
            </>
          )}
        </fieldset>

        {busy && !saving && controller.current && (
          <button onClick={() => controller.current?.abort()}>Cancel</button>
        )}
        <p role="status">{notice}</p>

        {mode === "web" && handoffChunks.length > 1 && (
          <div class="panel">
            <p>
              Long transcript split into {handoffChunks.length} parts. Copy each
              remaining part into the same chat:
            </p>
            {handoffChunks.map((_, idx) => (
              <button
                key={idx}
                class={idx === handoffIndex ? "" : "secondary"}
                onClick={() => void copyHandoffPart(idx)}
              >
                Copy part {idx + 1} of {handoffChunks.length}
              </button>
            ))}
          </div>
        )}

        {fallbackPrompt && (
          <label>
            Copy prompt manually
            <textarea
              rows={5}
              readOnly
              value={fallbackPrompt}
              onFocus={(e) => e.currentTarget.select()}
            />
          </label>
        )}

        {mode === "web" && (
          <details>
            <summary>Save summary in TubeCurator (optional)</summary>
            <label>
              Paste summary from {activeProvider.label}
              <textarea
                rows={4}
                value={externalNotes}
                onInput={(e) => setExternalNotes(e.currentTarget.value)}
              />
            </label>
            <button
              class="secondary"
              disabled={busy}
              onClick={() => void saveExternalSummary()}
            >
              Save to Summaries
            </button>
          </details>
        )}

        {preview.map((q) => (
          <p>{source(q)}</p>
        ))}

        {llmPreview && (
          <div class="report">
            <h3>Preview thesis</h3>
            <p dir="auto">{llmPreview.thesis}</p>
            {llmPreview.claims.length > 0 && (
              <ul>
                {llmPreview.claims.map((c, i) => (
                  <li key={i} dir="auto">
                    {c}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {result && (
          <>
            {summaryComplete && (
              <fieldset disabled={busy}>
                <button onClick={() => finish("summarized")}>
                  Mark summarized
                </button>
                <button class="secondary" onClick={() => finish("save")}>
                  Keep to watch
                </button>
              </fieldset>
            )}
            <Report result={result} />
          </>
        )}
      </dialog>
    </>
  );
}

export function Summaries() {
  const [items, setItems] = useState<Summary[]>([]);
  const [error, setError] = useState("");
  async function refresh() {
    try {
      setItems(await listSummaries());
      setError("");
    } catch {
      setError("Couldn’t load summaries.");
    }
  }
  useEffect(() => {
    void refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  return (
    <>
      <h1>Summaries</h1>
      <p>
        Choose Transcript in Saved or History to add a summary. Summaries stay
        in this profile and are excluded from sync (and excluded from JSON
        backups unless you opt in).
      </p>
      {error && <p role="alert">{error}</p>}
      {items.map((item) => {
        const incomplete =
          item.kind === "llm"
            ? Boolean(item.llmParts?.includes(null))
            : item.parts.includes(null);
        return (
          <details key={item.key} class="panel report">
            <summary>
              {item.video.title || item.video.videoId} ·{" "}
              {new Date(item.createdAt).toLocaleDateString()}
              {incomplete ? " · Incomplete" : ""}
            </summary>
            <a
              target="_blank"
              rel="noopener noreferrer"
              href={"https://www.youtube.com/watch?v=" + item.video.videoId}
            >
              Open video
            </a>
            <Report result={item} />
            <button
              class="secondary"
              onClick={async () => {
                if (confirm("Delete this summary?"))
                  try {
                    await removeSummary(item.key);
                    await refresh();
                  } catch {
                    setError("Couldn’t delete summary.");
                  }
              }}
            >
              Delete summary
            </button>
          </details>
        );
      })}
    </>
  );
}
