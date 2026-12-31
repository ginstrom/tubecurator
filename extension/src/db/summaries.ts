import { openDB, type DBSchema } from "idb";
import type { Summary } from "../domain/summary";

// Dashboard-only data. Library backups exclude summaries unless opted in,
// and content scripts never see summaries.
interface Archive extends DBSchema {
  summaries: { key: string; value: Summary };
}
async function open() {
  return openDB<Archive>("TubeCuratorSummaries", 1, {
    upgrade(db) {
      db.createObjectStore("summaries", { keyPath: "key" });
    },
  });
}
export async function cachedSummary(key: string) {
  const db = await open();
  try {
    return await db.get("summaries", key);
  } finally {
    db.close();
  }
}
export async function listSummaries() {
  const db = await open();
  try {
    return (await db.getAll("summaries")).sort(
      (a, b) => b.createdAt - a.createdAt,
    );
  } finally {
    db.close();
  }
}
export async function removeSummary(key: string) {
  const db = await open();
  try {
    await db.delete("summaries", key);
  } finally {
    db.close();
  }
}
export async function saveSummary(result: Summary) {
  const db = await open();
  try {
    const tx = db.transaction("summaries", "readwrite");
    const existing = await tx.store.get(result.key);
    const merged: Summary = {
      ...result,
      parts: result.parts.map((part, i) => part ?? existing?.parts[i] ?? null),
      ...(result.llmParts
        ? {
            llmParts: result.llmParts.map(
              (part, i) => part ?? existing?.llmParts?.[i] ?? null,
            ),
          }
        : {}),
    };
    await tx.store.put(merged);
    await tx.done;
    return merged;
  } finally {
    db.close();
  }
}
export async function importSummaries(items: Summary[]) {
  if (!items.length) return;
  const db = await open();
  try {
    const tx = db.transaction("summaries", "readwrite");
    for (const item of items) {
      await tx.store.put(item);
    }
    await tx.done;
  } finally {
    db.close();
  }
}
