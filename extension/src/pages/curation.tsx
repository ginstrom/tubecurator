import { useState } from "preact/hooks";
import { parseTags, validTags } from "../domain/tags";
export function Tags({
  tags,
  busy,
  save,
}: {
  tags: string[];
  busy: boolean;
  save: (tags: string[]) => Promise<boolean>;
}) {
  const [draft, edit] = useState<string>();
  if (draft === undefined)
    return (
      <section>
        <button
          class="secondary"
          disabled={busy}
          onClick={() => edit(tags.join(", "))}
        >
          {tags.length ? "Edit my tags" : "Add tags"}
        </button>{" "}
        {tags.join(" · ")}
      </section>
    );
  const next = parseTags(draft);
  const valid = validTags(next);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (valid && !busy && (await save(next))) edit(undefined);
      }}
    >
      <label>
        My tags, separated by commas{" "}
        <input
          autoFocus
          value={draft}
          onInput={(e) => edit(e.currentTarget.value)}
          disabled={busy}
        />
      </label>
      {!valid && <p role="alert">Use up to 32 tags of 64 characters each.</p>}
      <button disabled={busy || !valid}>Save tags</button>{" "}
      <button type="button" disabled={busy} onClick={() => edit(undefined)}>
        Cancel
      </button>
    </form>
  );
}
