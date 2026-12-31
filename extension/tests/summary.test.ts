import "fake-indexeddb/auto";
import { expect, test } from "vitest";
import {
  cacheKey,
  extract,
  formatChunkForApi,
  model,
  processLlmParts,
  processParts,
  promptVersion,
  splitTranscript,
  type LlmPart,
  type Summary,
} from "../src/domain/summary";
import {
  buildHandoffChunks,
  providerLaunchUrl,
  validateCustomUrl,
} from "../src/domain/llm-handoff";
import {
  fetchServiceLlmConfig,
  summarizeChunkViaService,
} from "../src/db/llm";
import { listSummaries, saveSummary, removeSummary } from "../src/db/summaries";

const video = {
  videoId: "abcdefghijk",
  title: "Title",
  channel: "Channel",
  durationSec: null,
};
const input =
  "WEBVTT\n\n1\n00:00:03.123 --> 00:00:04.225\nこの研究は重要です。まだ不明です。\n2\n00:01:14,100 --> 00:01:18,100\nA study found 50% improved. Results may vary.";
test("captions keep source times and line references, plain text adds no times", () => {
  const [chunk] = splitTranscript(input);
  expect(chunk.map((q) => q.time)).toEqual([
    "00:00:03",
    "00:00:03",
    "00:01:14",
    "00:01:14",
  ]);
  expect(extract(chunk, "ja").uncertainty?.text).toMatch(/may|不明/);
  expect(extract(chunk, "ja").evidence?.text).toMatch(/研究|study/);
  expect(splitTranscript("No time here.")[0][0].time).toBeUndefined();
});
test("reject empty, markup-only, binary and oversized transcripts", () => {
  for (const text of [
    "",
    "00:12",
    "<img src=x>",
    "<b></b> <!-- comment -->",
    "a\0b",
    "字".repeat(333334),
  ])
    expect(() => splitTranscript(text)).toThrow();
});
test("exclude markup-only fragments while preserving surrounding Japanese text and timestamps", () => {
  const [chunk] = splitTranscript(
    "00:13 日本語の研究結果です。まだ不明です。 <img src=x>",
  );
  expect(chunk).toEqual([
    { text: "日本語の研究結果です。", line: 1, time: "00:13" },
    { text: "まだ不明です。", line: 1, time: "00:13" },
  ]);
  const part = extract(chunk, "ja");
  expect(part.claim).toBeUndefined();
  expect(part.evidence).toEqual({
    text: "日本語の研究結果です。",
    line: 1,
    time: "00:13",
  });
  expect(part.uncertainty).toEqual({
    text: "まだ不明です。",
    line: 1,
    time: "00:13",
  });
});
test("cache separates transcript, language and video", async () => {
  const keys = await Promise.all([
    cacheKey("a", input, "en"),
    cacheKey("a", input, "ja"),
    cacheKey("a", input + "A", "en"),
    cacheKey("b", input, "en"),
  ]);
  expect(new Set(keys).size).toBe(4);
});
test("incomplete summaries persist only excerpts, retry missing sections and respect cancellation", async () => {
  const chunks = splitTranscript("First sentence.\n".repeat(201));
  const record: Summary = {
    key: "test",
    video,
    createdAt: 1,
    language: "en",
    model,
    promptVersion,
    parts: chunks.map(() => null),
  };
  const abort = new AbortController();
  let calls = 0;
  const partial = await processParts(
    chunks,
    record,
    abort.signal,
    () => {},
    (chunk, lang) => {
      if (++calls === 2) throw Error();
      return extract(chunk, lang);
    },
  );
  expect(partial.parts[1]).toBeNull();
  await saveSummary(partial);
  const [saved] = await listSummaries();
  const result = await processParts(chunks, saved, abort.signal, () => calls++);
  expect(calls).toBe(3);
  expect(result.parts.every(Boolean)).toBe(true);
  await saveSummary(result);
  await saveSummary(partial);
  expect(await listSummaries()).toEqual([result]);
  await removeSummary(result.key);
  abort.abort();
  await expect(
    processParts(chunks, record, abort.signal, () => {}),
  ).rejects.toThrow();
  await expect(
    processParts(
      chunks,
      record,
      new AbortController().signal,
      () => {},
      () => {
        throw Error();
      },
    ),
  ).rejects.toThrow();
  expect(await listSummaries()).toEqual([]);
});

test("web LLM handoff formats EN/JA prompts, splits long transcripts, and validates URLs", () => {
  const short = buildHandoffChunks(video, input, "en");
  expect(short.chunks).toHaveLength(1);
  expect(short.chunks[0]).toContain("<transcript>");
  expect(short.chunks[0]).toContain("[00:00:03]");
  expect(short.chunks[0]).toContain("Main thesis");

  const ja = buildHandoffChunks(video, input, "ja");
  expect(ja.chunks[0]).toContain("日本語で要約");

  const multi = buildHandoffChunks(video, "A study found results.\n".repeat(40), "en", 200);
  expect(multi.chunks.length).toBeGreaterThan(2);
  expect(multi.chunks[0]).toContain("Part 1 of");
  expect(multi.chunks.at(-1)).toContain("final part");

  const chatgptShort = providerLaunchUrl("chatgpt", "Summarize this");
  expect(chatgptShort.prefilled).toBe(true);
  expect(chatgptShort.url).toContain("https://chatgpt.com/?q=");

  const chatgptLong = providerLaunchUrl("chatgpt", "x".repeat(5000));
  expect(chatgptLong.prefilled).toBe(false);
  expect(chatgptLong.url).toBe("https://chatgpt.com/");

  const claudeShort = providerLaunchUrl("claude", "Summarize this");
  expect(claudeShort.prefilled).toBe(true);
  expect(claudeShort.url).toContain("https://claude.ai/new?q=");

  const gemini = providerLaunchUrl("gemini", "Summarize this");
  expect(gemini.prefilled).toBe(false);
  expect(gemini.url).toBe("https://gemini.google.com/app");

  expect(validateCustomUrl("https://llm.example.org/chat")).toBe(
    "https://llm.example.org/chat",
  );
  expect(validateCustomUrl("http://localhost:3000/")).toBe(
    "http://localhost:3000/",
  );
  for (const bad of ["", "javascript:alert(1)", "http://example.com", "not a url"]) {
    expect(() => validateCustomUrl(bad)).toThrow();
  }
});

test("server-side LLM chunking caches by model/version, retries failed chunks, and strips hallucinated timestamps", async () => {
  const k1 = await cacheKey("a", input, "en", "openai/gpt-4o-mini", 2);
  const k2 = await cacheKey("a", input, "en", "anthropic/claude", 2);
  const k3 = await cacheKey("a", input, "en", "openai/gpt-4o-mini", 3);
  expect(new Set([k1, k2, k3]).size).toBe(3);

  const chunks = splitTranscript("00:10 First sentence.\n".repeat(201));
  expect(formatChunkForApi(chunks[0]).timestamps).toEqual(["00:10"]);

  const record: Summary = {
    key: "llm-test",
    video,
    createdAt: 1,
    language: "en",
    model: "openai/gpt-4o-mini",
    promptVersion: 2,
    parts: [],
    kind: "llm",
    llmParts: chunks.map(() => null),
  };
  const fakePart: LlmPart = {
    thesis: "Thesis",
    claims: ["Claim"],
    evidence: [],
    uncertainty: [],
    segments: [{ time: "00:10", note: "Note" }],
  };
  let calls = 0;
  const partial = await processLlmParts(
    chunks,
    record,
    new AbortController().signal,
    () => {},
    async () => {
      if (++calls === 2) throw Error("temporary outage");
      return fakePart;
    },
  );
  expect(partial.llmParts?.[0]).toEqual(fakePart);
  expect(partial.llmParts?.[1]).toBeNull();
  await saveSummary(partial);
  const [stored] = await listSummaries();
  const completed = await processLlmParts(
    chunks,
    stored,
    new AbortController().signal,
    () => {},
    async () => {
      calls++;
      return fakePart;
    },
  );
  expect(calls).toBe(3);
  expect(completed.llmParts?.every(Boolean)).toBe(true);
  await removeSummary(stored.key);

  const conn = { origin: "https://sync.example.org", deviceId: "mac", token: "t".repeat(32) };
  const cfg = await fetchServiceLlmConfig(conn, undefined, async () =>
    new Response(
      JSON.stringify({
        configured: true,
        provider: "gemini",
        model: "gemini-2.0-flash",
        promptVersion: 2,
      }),
      { status: 200 },
    ),
  );
  expect(cfg).toMatchObject({
    configured: true,
    provider: "gemini",
    model: "gemini-2.0-flash",
  });

  const apiPart = await summarizeChunkViaService(
    conn,
    video,
    chunks[0],
    "en",
    new AbortController().signal,
    async () =>
      new Response(
        JSON.stringify({
          thesis: "Service thesis",
          claims: ["C1"],
          evidence: [],
          uncertainty: [],
          segments: [
            { time: "00:10", note: "Kept" },
            { time: "99:99", note: "Stripped" },
          ],
        }),
        { status: 200 },
      ),
  );
  expect(apiPart.segments).toEqual([
    { time: "00:10", note: "Kept" },
    { note: "Stripped" },
  ]);
});
