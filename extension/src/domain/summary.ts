import type { Video } from "../api";

export const maxBytes = 1_000_000;
export const model = "Local excerpts";
export const promptVersion = 1;
export type Quote = { text: string; line: number; time?: string };
export type Part = {
  main: Quote;
  claim?: Quote;
  evidence?: Quote;
  uncertainty?: Quote;
};
export type LlmSegment = { time?: string; note: string };
export type LlmPart = {
  thesis: string;
  claims: string[];
  evidence: string[];
  uncertainty: string[];
  segments: LlmSegment[];
};
export type Summary = {
  key: string;
  video: Video;
  createdAt: number;
  language: string;
  model: string;
  promptVersion: number;
  parts: (Part | null)[];
  kind?: "local" | "llm" | "external";
  llmParts?: (LlmPart | null)[];
  notes?: string;
};

const stamp =
  /^(?:\[|\()?((?:\d{1,3}:)?\d{1,2}:[0-5]\d)(?:[.,]\d{3})?(?:\]|\))?\s*/;
const markup = /<!--[\s\S]*?-->|<\/?[a-z][^>\n]*>/gi;
export function splitTranscript(input: string) {
  if (
    new TextEncoder().encode(input).length > maxBytes ||
    /[\x00-\x08\x0e-\x1f]/.test(input)
  )
    throw Error("Use a UTF-8 text transcript up to 1 MB.");
  const chunks: Quote[][] = [];
  let length = 0,
    time: string | undefined;
  const lines = input.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  for (const [index, raw] of lines.entries()) {
    let text = raw.trim();
    if (
      !text ||
      /^WEBVTT(?:\s|$)/.test(text) ||
      (/^\d+$/.test(text) && lines[index + 1]?.includes("-->"))
    )
      continue;
    const match = stamp.exec(text);
    if (match) {
      time = match[1];
      text = text.slice(match[0].length);
      if (text.startsWith("-->")) continue;
    }
    for (const sentence of text.split(/(?<=[。！？])|(?<=[.!?])\s+/)) {
      for (let i = 0; i < sentence.length; i += 360) {
        const excerpt = sentence.slice(i, i + 360).trim();
        if (!/\p{L}/u.test(excerpt.replace(markup, ""))) continue;
        if (
          !chunks.length ||
          length + excerpt.length > 6000 ||
          chunks.at(-1)!.length >= 200
        ) {
          chunks.push([]);
          length = 0;
        }
        chunks.at(-1)!.push({ text: excerpt, line: index + 1, time });
        length += excerpt.length;
      }
    }
  }
  if (!chunks.length) throw Error("Add a transcript with spoken text first.");
  return chunks;
}

const stop = new Set(
  "the and are you that this with for have from what was but they about your just not there can it's".split(
    " ",
  ),
);
// Rank sentences by recurring terms. Keep all output traceable to the original lines.
export function extract(chunk: Quote[], language: string): Part {
  const segmenter = new Intl.Segmenter(language, { granularity: "word" });
  const counts = new Map<string, number>();
  const rows = chunk.map((quote) => {
    const terms = new Set<string>();
    for (const token of segmenter.segment(quote.text.toLowerCase())) {
      const word = token.segment;
      if (token.isWordLike && word.length > 1 && !stop.has(word))
        terms.add(word);
    }
    for (const word of terms) counts.set(word, (counts.get(word) ?? 0) + 1);
    return { quote, terms };
  });
  const score = (terms: Set<string>) =>
    Array.from(terms).reduce((n, w) => n + Math.log(counts.get(w)!), 0) /
    Math.sqrt(terms.size || 1);
  const ranked = rows
    .map(({ quote, terms }) => ({ quote, score: score(terms) }))
    .sort((a, b) => b.score - a.score);
  const pick = (pattern: RegExp) =>
    ranked.find(({ quote }) => pattern.test(quote.text))?.quote;
  const uncertainty = pick(
    /\b(?:might|may|could|uncertain|unknown|unclear|perhaps|possibly|limitation|unsure)\b|不明|かもしれ|可能性|わから|分から|限界/i,
  );
  const evidence = pick(
    /\b(?:study|research|survey|experiment|data|example|found|measured|evidence)\b|\d+%|調査|研究|実験|データ|例えば|結果/i,
  );
  const main = ranked[0].quote;
  const claim = ranked.find(
    ({ quote }) =>
      quote.text !== main.text && quote !== uncertainty && quote !== evidence,
  )?.quote;
  return { main, claim, evidence, uncertainty };
}

// Sample across the whole episode so a long introduction cannot fill the preview.
export function highlights(quotes: Quote[], limit: number) {
  const distinct = Array.from(new Map(quotes.map((q) => [q.text, q])).values());
  if (distinct.length <= limit) return distinct;
  return Array.from(
    { length: limit },
    (_, i) => distinct[Math.round((i * (distinct.length - 1)) / (limit - 1))],
  );
}

export async function cacheKey(
  id: string,
  input: string,
  language: string,
  modelName = model,
  version = promptVersion,
) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return JSON.stringify([
    id,
    Array.from(new Uint8Array(bytes), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join(""),
    language,
    modelName,
    version,
  ]);
}

export function formatChunkForApi(chunk: Quote[]) {
  const timestamps: string[] = [];
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const quote of chunk) {
    if (quote.time && !seen.has(quote.time)) {
      seen.add(quote.time);
      timestamps.push(quote.time);
    }
    lines.push(quote.time ? `[${quote.time}] ${quote.text}` : quote.text);
  }
  return { text: lines.join("\n"), timestamps };
}

export async function processParts(
  chunks: Quote[][],
  previous: Summary,
  signal: AbortSignal,
  progress: (done: number) => void,
  analyze = extract,
) {
  const parts = previous.parts.slice();
  for (const [i, chunk] of chunks.entries()) {
    if (parts[i]) continue;
    await new Promise((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
    try {
      parts[i] = analyze(chunk, previous.language);
    } catch {
      parts[i] = null;
    }
    progress(i + 1);
  }
  signal.throwIfAborted();
  if (!parts.some(Boolean))
    throw Error("Couldn’t summarize this transcript. Try again.");
  return { ...previous, parts };
}

export async function processLlmParts(
  chunks: Quote[][],
  previous: Summary,
  signal: AbortSignal,
  progress: (done: number) => void,
  summarizeChunk: (
    chunk: Quote[],
    language: "en" | "ja",
    signal: AbortSignal,
  ) => Promise<LlmPart>,
) {
  const existing = previous.llmParts ?? chunks.map(() => null);
  const llmParts = chunks.map((_, i) => existing[i] ?? null);
  const language: "en" | "ja" = previous.language === "ja" ? "ja" : "en";
  for (const [i, chunk] of chunks.entries()) {
    if (llmParts[i]) continue;
    signal.throwIfAborted();
    try {
      llmParts[i] = await summarizeChunk(chunk, language, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      llmParts[i] = null;
    }
    progress(i + 1);
  }
  signal.throwIfAborted();
  if (!llmParts.some(Boolean))
    throw Error("Couldn’t summarize this transcript with the LLM service.");
  return { ...previous, kind: "llm" as const, llmParts };
}
