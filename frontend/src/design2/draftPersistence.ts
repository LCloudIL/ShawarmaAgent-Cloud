/** Versioned persistence for text-only chat drafts. Never pass attachment data here. */
export const DRAFT_STORAGE_KEY = "shawarma.design2.drafts.v1";
export type SafeDraft = {
  draft: string;
  replyQuote: { owner: string; id: string; text: string } | null;
  later: boolean;
  when: string;
};
export type SafeDrafts = Record<string, SafeDraft>;

const emptyDraft = (): SafeDraft => ({ draft: "", replyQuote: null, later: false, when: "" });
function safeRecord(value: unknown): SafeDraft | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const q = v.replyQuote;
  let quote: SafeDraft["replyQuote"] = null;
  if (q && typeof q === "object" && !Array.isArray(q)) {
    const x = q as Record<string, unknown>;
    if (typeof x.owner === "string" && typeof x.id === "string" && typeof x.text === "string")
      quote = { owner: x.owner, id: x.id, text: x.text };
  }
  return {
    draft: typeof v.draft === "string" ? v.draft : "",
    replyQuote: quote,
    later: v.later === true,
    when: typeof v.when === "string" ? v.when : "",
  };
}
export function decodeDrafts(raw: string | null): SafeDrafts {
  if (!raw) return {};
  try {
    const root: unknown = JSON.parse(raw);
    if (!root || typeof root !== "object" || Array.isArray(root)) return {};
    const envelope = root as Record<string, unknown>;
    if (envelope.version !== 1 || !envelope.drafts || typeof envelope.drafts !== "object" || Array.isArray(envelope.drafts)) return {};
    const result: SafeDrafts = {};
    for (const [id, value] of Object.entries(envelope.drafts as Record<string, unknown>)) {
      const item = safeRecord(value);
      if (id && item) result[id] = item;
    }
    return result;
  } catch { return {}; }
}
export function encodeDrafts(drafts: Record<string, unknown>): string {
  const clean: SafeDrafts = {};
  for (const [id, value] of Object.entries(drafts)) {
    const item = safeRecord(value);
    if (id && item) clean[id] = item;
  }
  return JSON.stringify({ version: 1, drafts: clean });
}
export function loadDrafts(storage: Pick<Storage, "getItem"> = localStorage): SafeDrafts {
  try { return decodeDrafts(storage.getItem(DRAFT_STORAGE_KEY)); } catch { return {}; }
}
export function saveDrafts(drafts: Record<string, unknown>, storage: Pick<Storage, "setItem"> = localStorage): boolean {
  try { storage.setItem(DRAFT_STORAGE_KEY, encodeDrafts(drafts)); return true; } catch { return false; }
}
export function removeDrafts(storage: Pick<Storage, "removeItem"> = localStorage): void {
  try { storage.removeItem(DRAFT_STORAGE_KEY); } catch { /* storage may be unavailable */ }
}
export { emptyDraft };
