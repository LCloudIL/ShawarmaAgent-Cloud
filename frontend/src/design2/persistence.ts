import type { Piece } from "../Attachments";

export type DraftSnapshot = {
  draft: string;
  replyQuote: { owner: string; id: string; text: string } | null;
  later: boolean;
  when: string;
  interval: number;
  photo?: string;
  pieces?: Piece[];
};
type RecordV = { v: 1; updated: number; values: Record<string, DraftSnapshot> };
const KEY = "shawarma-design2-drafts-v1",
  MAX_CHARS = 6000;
const blank = (): DraftSnapshot => ({
  draft: "",
  replyQuote: null,
  later: false,
  when: "",
  interval: 0,
});
function clean(value: unknown): DraftSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const x = value as Partial<DraftSnapshot>;
  if (
    typeof x.draft !== "string" ||
    x.draft.length > MAX_CHARS ||
    typeof x.later !== "boolean" ||
    typeof x.when !== "string" ||
    !Number.isInteger(x.interval) ||
    ![0, 60, 1440, 10080].includes(x.interval!)
  )
    return null;
  let quote: DraftSnapshot["replyQuote"] = null;
  if (x.replyQuote) {
    const q = x.replyQuote as { owner?: unknown; id?: unknown; text?: unknown };
    if (
      typeof q.owner !== "string" ||
      typeof q.id !== "string" ||
      typeof q.text !== "string" ||
      q.text.length > 180
    )
      return null;
    quote = { owner: q.owner, id: q.id, text: q.text };
  }
  return {
    draft: x.draft,
    replyQuote: quote,
    later: x.later,
    when: x.when,
    interval: x.interval!,
  };
}
export function loadDrafts(
  storage: Pick<Storage, "getItem"> | undefined = typeof localStorage ===
  "undefined"
    ? undefined
    : localStorage,
): Map<string, DraftSnapshot> {
  const out = new Map<string, DraftSnapshot>();
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return out;
    const x = JSON.parse(raw) as RecordV;
    if (x.v !== 1 || !x.values || typeof x.values !== "object") return out;
    for (const [id, value] of Object.entries(x.values)) {
      if (id.length < 129 && id !== "__proto__") {
        const d = clean(value);
        if (d) out.set(id, d);
      }
    }
  } catch {}
  return out;
}
export function saveDraft(
  storage: Pick<Storage, "setItem"> | undefined,
  id: string,
  value: DraftSnapshot,
  now = Date.now(),
): boolean {
  if (!storage || !id || id.length > 128) return false;
  const valid = clean(value);
  if (!valid) return false;
  const map = loadDrafts(storage as Storage);
  map.set(id, valid);
  while (map.size > 64) map.delete(map.keys().next().value!);
  try {
    storage.setItem(
      KEY,
      JSON.stringify({
        v: 1,
        updated: now,
        values: Object.fromEntries(map),
      } satisfies RecordV),
    );
    return true;
  } catch {
    return false;
  }
}
export function readDraft(
  storage: Pick<Storage, "getItem"> | undefined,
  id: string,
) {
  return id ? loadDrafts(storage as Storage).get(id) || null : null;
}
export function emptyDraft(): DraftSnapshot {
  return blank();
}
