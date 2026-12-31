import { normalize } from "./rules";

export function parseTags(text: string): string[] {
  const tags = new Map<string, string>();
  for (const part of text.split(/[,，、]/)) {
    const tag = part.trim();
    if (tag && !tags.has(normalize(tag))) tags.set(normalize(tag), tag);
  }
  return [...tags.values()];
}

export function validTags(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 32 &&
    Array.from(value).every(
      (tag) =>
        typeof tag === "string" &&
        tag.length > 0 &&
        [...tag].length <= 64 &&
        tag.trim() === tag &&
        !/[,，、\p{Cc}]/u.test(tag),
    ) &&
    new Set(value.map(normalize)).size === value.length
  );
}
