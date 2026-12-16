// Offline message sending queue.
//
// Messages that could not be sent (no network) are stored in
// localStorage and sent when back online. Deduplication is by
// clientKey: a repeated enqueue with the same key does not create a duplicate, and flush
// deletes a record only after a successful send, so a repeated flush
// will not send one message twice (the server can additionally deduplicate
// by clientKey).
//
// The file is intentionally written in "erasable" TypeScript (type annotations only,
// no enum/namespace/parameter properties), so Node >= 22.6 imports
// it directly with type stripping — the test-offline-queue.mjs test works
// without a build.

export type QueuedMessage = {
  chatId: string;
  text: string;
  clientKey: string;
  createdAt: number;
  attempts: number;
};

export type EnqueueInput = {
  chatId: string;
  text: string;
  clientKey?: string;
};

export type SendFn = (message: QueuedMessage) => Promise<void>;

export type QueueStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

export type FlushResult = { sent: number; remaining: number };

export const OFFLINE_QUEUE_KEY = "shawarma.offlineQueue.v1";

function isQueuedMessage(value: unknown): value is QueuedMessage {
  if (!value || typeof value !== "object") return false;
  const m = value as Record<string, unknown>;
  return (
    typeof m.chatId === "string" &&
    typeof m.text === "string" &&
    typeof m.clientKey === "string" &&
    m.clientKey.length > 0
  );
}

/** Pure function: parse the saved queue; junk is discarded. */
export function parseQueue(raw: string | null): QueuedMessage[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  const items: QueuedMessage[] = [];
  for (const entry of data) {
    if (!isQueuedMessage(entry) || seen.has(entry.clientKey)) continue;
    seen.add(entry.clientKey);
    items.push({
      chatId: entry.chatId,
      text: entry.text,
      clientKey: entry.clientKey,
      createdAt: typeof entry.createdAt === "number" ? entry.createdAt : 0,
      attempts: typeof entry.attempts === "number" ? entry.attempts : 0,
    });
  }
  return items;
}

export function serializeQueue(items: QueuedMessage[]): string {
  return JSON.stringify(items);
}

/**
 * Pure function: add with deduplication by clientKey. If the key is already in
 * the queue, the list is returned unchanged (the first version wins).
 */
export function enqueueInto(
  items: QueuedMessage[],
  message: QueuedMessage,
): QueuedMessage[] {
  if (items.some((m) => m.clientKey === message.clientKey)) return items;
  return [...items, message];
}

export function removeFrom(
  items: QueuedMessage[],
  clientKey: string,
): QueuedMessage[] {
  return items.filter((m) => m.clientKey !== clientKey);
}

export function makeClientKey(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return (
    "q-" +
    Date.now().toString(36) +
    "-" +
    Math.random().toString(36).slice(2, 12)
  );
}

function memoryStorage(): QueueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

function defaultStorage(): QueueStorage {
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (ls) {
      // Availability check: in private mode, writing may throw.
      const probe = OFFLINE_QUEUE_KEY + ".probe";
      ls.setItem(probe, "1");
      ls.removeItem(probe);
      return ls;
    }
  } catch {
    /* localStorage unavailable — the queue lives only in tab memory. */
  }
  return memoryStorage();
}

export type OfflineQueue = {
  enqueue: (input: EnqueueInput) => QueuedMessage;
  list: () => QueuedMessage[];
  size: () => number;
  remove: (clientKey: string) => void;
  clear: () => void;
  flush: (send: SendFn) => Promise<FlushResult>;
};

export function createOfflineQueue(options?: {
  storage?: QueueStorage;
  key?: string;
  now?: () => number;
}): OfflineQueue {
  const storage = options?.storage ?? defaultStorage();
  const key = options?.key ?? OFFLINE_QUEUE_KEY;
  const now = options?.now ?? (() => Date.now());
  let items: QueuedMessage[] = parseQueue(safeGet());
  let flushing: Promise<FlushResult> | null = null;

  function safeGet(): string | null {
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  }
  function persist() {
    try {
      if (items.length) storage.setItem(key, serializeQueue(items));
      else storage.removeItem(key);
    } catch {
      /* Overflow/private mode: the queue stays in memory. */
    }
  }

  const queue: OfflineQueue = {
    enqueue(input) {
      const message: QueuedMessage = {
        chatId: input.chatId,
        text: input.text,
        clientKey: input.clientKey || makeClientKey(),
        createdAt: now(),
        attempts: 0,
      };
      const next = enqueueInto(items, message);
      if (next !== items) {
        items = next;
        persist();
        return message;
      }
      // Duplicate by clientKey: return the record already in the queue.
      return items.find((m) => m.clientKey === message.clientKey) ?? message;
    },
    list: () => [...items],
    size: () => items.length,
    remove(clientKey) {
      const next = removeFrom(items, clientKey);
      if (next.length !== items.length) {
        items = next;
        persist();
      }
    },
    clear() {
      items = [];
      persist();
    },
    flush(send) {
      // Parallel flushes must not send one message twice.
      if (flushing) return flushing;
      flushing = (async (): Promise<FlushResult> => {
        let sent = 0;
        try {
          while (items.length) {
            const head = items[0];
            try {
              await send(head);
            } catch {
              // Order matters: stop at the first error;
              // the rest wait for the next online/flush.
              items = items.map((m) =>
                m.clientKey === head.clientKey
                  ? { ...m, attempts: m.attempts + 1 }
                  : m,
              );
              persist();
              break;
            }
            items = removeFrom(items, head.clientKey);
            persist();
            sent += 1;
          }
          return { sent, remaining: items.length };
        } finally {
          flushing = null;
        }
      })();
      return flushing;
    },
  };
  return queue;
}

/** Shared application queue (localStorage). */
export const offlineQueue: OfflineQueue = createOfflineQueue();

export function enqueue(input: EnqueueInput): QueuedMessage {
  return offlineQueue.enqueue(input);
}

export function flush(send: SendFn): Promise<FlushResult> {
  return offlineQueue.flush(send);
}

type OnlineTarget = {
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
};

/**
 * Subscribe to the network returning: on the `online` event, the queue is sent.
 * If the network is already up and the queue is not empty, flush immediately. Returns an
 * unsubscribe function. Outside the browser (no window), a safe no-op.
 */
export function attachOnlineListener(
  send: SendFn,
  queue: OfflineQueue = offlineQueue,
  target?: OnlineTarget,
): () => void {
  const host =
    target ??
    (typeof window !== "undefined" ? (window as OnlineTarget) : undefined);
  if (!host) return () => {};
  const onOnline = () => void queue.flush(send);
  host.addEventListener("online", onOnline);
  const nav = (globalThis as { navigator?: { onLine?: boolean } }).navigator;
  if (queue.size() > 0 && nav?.onLine !== false) void queue.flush(send);
  return () => host.removeEventListener("online", onOnline);
}
