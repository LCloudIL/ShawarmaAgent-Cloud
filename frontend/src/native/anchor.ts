/**
 * Telegram Mobile UX scroll anchoring (from Shawarma-Native-Kit/skills/telegram-mobile-ux)
 * Preserves reader position when prepending history or receiving streaming tokens.
 */

export function nearBottom(el: HTMLElement | null, limit = 72): boolean {
  if (!el) return true;
  return el.scrollHeight - el.clientHeight - el.scrollTop <= limit;
}

export function rememberAnchor(box: HTMLElement | null): () => void {
  if (!box) return () => {};
  const top = box.getBoundingClientRect().top;
  const rows = Array.from(box.querySelectorAll<HTMLElement>("[data-mid]"));
  const row = rows.find((el) => el.getBoundingClientRect().bottom > top);
  if (!row) return () => {};
  const y = row.getBoundingClientRect().top - top;
  return () => {
    if (box.contains(row)) {
      box.scrollTop +=
        row.getBoundingClientRect().top - box.getBoundingClientRect().top - y;
    }
  };
}
