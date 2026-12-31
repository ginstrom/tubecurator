import type { Video } from "../api";
import type { LlmPart, Quote } from "../domain/summary";
import { formatChunkForApi } from "../domain/summary";

export type ServiceLlmConfig = {
  configured: boolean;
  provider: string | null;
  model: string | null;
  promptVersion: number;
  error?: string;
};

export type ServiceConnection = {
  origin: string;
  deviceId: string;
  token: string;
};

export async function fetchServiceLlmConfig(
  conn: ServiceConnection,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<ServiceLlmConfig> {
  const response = await fetchImpl(`${conn.origin}/v1/summarize/config`, {
    method: "GET",
    headers: { Authorization: `Bearer ${conn.token}` },
    redirect: "error",
    signal,
  });
  if (response.status === 401 || response.status === 403)
    throw Error("Sync service rejected this device token.");
  if (!response.ok)
    throw Error(`Service returned HTTP ${response.status}.`);
  const data = (await response.json()) as Partial<ServiceLlmConfig>;
  return {
    configured: Boolean(data.configured),
    provider: typeof data.provider === "string" ? data.provider : null,
    model: typeof data.model === "string" ? data.model : null,
    promptVersion:
      typeof data.promptVersion === "number" ? data.promptVersion : 2,
    ...(typeof data.error === "string" ? { error: data.error } : {}),
  };
}

export async function summarizeChunkViaService(
  conn: ServiceConnection,
  video: Video,
  chunk: Quote[],
  language: "en" | "ja",
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<LlmPart> {
  const { text, timestamps } = formatChunkForApi(chunk);
  const response = await fetchImpl(`${conn.origin}/v1/summarize`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${conn.token}`,
    },
    body: JSON.stringify({
      videoTitle: video.title || video.videoId,
      channel: video.channel || "",
      language,
      mode: "chunk",
      text,
      timestamps,
    }),
    redirect: "error",
    signal,
  });
  if (response.status === 401 || response.status === 403)
    throw Error("Sync service rejected this device token.");
  if (!response.ok) {
    let detail = `Service returned HTTP ${response.status}.`;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string" && body.detail) detail = body.detail;
    } catch {
      /* ignore */
    }
    throw Error(detail);
  }
  const data = (await response.json()) as Record<string, unknown>;
  if (typeof data.thesis !== "string" || !data.thesis.trim())
    throw Error("Service returned an incomplete summary.");
  const toStrings = (v: unknown) =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
      : [];
  const allowed = new Set(timestamps);
  const segments = Array.isArray(data.segments)
    ? data.segments
        .filter(
          (s): s is { time?: unknown; note: string } =>
            Boolean(s) &&
            typeof s === "object" &&
            typeof (s as { note?: unknown }).note === "string" &&
            Boolean((s as { note: string }).note.trim()),
        )
        .map((s) => ({
          ...(typeof s.time === "string" && allowed.has(s.time)
            ? { time: s.time }
            : {}),
          note: s.note.trim(),
        }))
    : [];
  return {
    thesis: data.thesis.trim(),
    claims: toStrings(data.claims),
    evidence: toStrings(data.evidence),
    uncertainty: toStrings(data.uncertainty),
    segments,
  };
}
