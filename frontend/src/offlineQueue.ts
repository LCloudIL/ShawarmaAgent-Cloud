// Offline-очередь отправки сообщений.
//
// Сообщения, которые не удалось отправить (нет сети), складываются в
// localStorage и досылаются при возвращении онлайна. Дедупликация — по
// clientKey: повторный enqueue с тем же ключом не создаёт дубль, а flush
// удаляет запись только после успешной отправки, поэтому повторный flush
// не отправит одно сообщение дважды (сервер дополнительно может дедупить
// по clientKey).
//
// Файл намеренно написан на «стираемом» TypeScript (только аннотации типов,
// без enum/namespace/parameter properties), поэтому Node >= 22.6 импортирует
// его напрямую со стриппингом типов — тест test-offline-queue.mjs работает
// без сборки.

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

/** Чистая функция: разбор сохранённой очереди, мусор отбрасывается. */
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
 * Чистая функция: добавление с дедупом по clientKey. Если ключ уже в
 * очереди, список возвращается без изменений (первая версия побеждает).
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
      // Проверка доступности: в приватном режиме запись может бросать.
      const probe = OFFLINE_QUEUE_KEY + ".probe";
      ls.setItem(probe, "1");
      ls.removeItem(probe);
      return ls;
    }
  } catch {
    /* localStorage недоступен — очередь живёт только в памяти вкладки. */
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
      /* Переполнение/приватный режим: очередь остаётся в памяти. */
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
      // Дубль по clientKey: возвращаем уже стоящую в очереди запись.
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
      // Параллельные flush не должны отправлять одно сообщение дважды.
      if (flushing) return flushing;
      flushing = (async (): Promise<FlushResult> => {
        let sent = 0;
        try {
          while (items.length) {
            const head = items[0];
            try {
              await send(head);
            } catch {
              // Порядок важен: останавливаемся на первой ошибке,
              // остальные ждут следующего онлайна/flush.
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

/** Общая очередь приложения (localStorage). */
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
 * Подписка на возвращение сети: при событии `online` очередь досылается.
 * Если сеть уже есть и очередь не пуста — flush сразу. Возвращает функцию
 * отписки. Вне браузера (нет window) — безопасный no-op.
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
