/**
 * AI Chat Stream Batcher (from Shawarma-Native-Kit/skills/ai-chat-interface)
 * Coalesces streaming deltas to 1 visual paint per animation frame with clean discard/finish.
 */

export function createStreamBatcher(append: (chunk: string) => void) {
  let text = "";
  let frame: number | null = null;
  let closed = false;

  function flush() {
    if (frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    const chunk = text;
    text = "";
    if (chunk) append(chunk);
  }

  return {
    push(delta: string) {
      if (closed) return;
      text += delta;
      if (text.length >= 8192) {
        flush();
      } else if (frame === null) {
        frame = requestAnimationFrame(flush);
      }
    },
    flush,
    finish() {
      closed = true;
      flush();
    },
    discard() {
      closed = true;
      text = "";
      flush();
    },
  };
}
