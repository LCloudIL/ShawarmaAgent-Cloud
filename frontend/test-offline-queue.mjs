// Тесты offline-очереди без сборки и без браузера:
//   node test-offline-queue.mjs
// Node >= 22.6 импортирует .ts напрямую (type stripping), а offlineQueue.ts
// написан на «стираемом» TypeScript, поэтому отдельная компиляция не нужна.
import assert from "node:assert/strict";
import {
  attachOnlineListener,
  createOfflineQueue,
  enqueueInto,
  parseQueue,
  removeFrom,
  serializeQueue,
} from "./src/offlineQueue.ts";

function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

// Чистые функции: parse/serialize/enqueueInto/removeFrom.
assert.deepEqual(parseQueue(null), []);
assert.deepEqual(parseQueue("не json"), []);
assert.deepEqual(parseQueue('{"a":1}'), []);
const parsed = parseQueue(
  JSON.stringify([
    { chatId: "c1", text: "привет", clientKey: "k1" },
    { chatId: "c1", text: "дубль", clientKey: "k1" },
    { chatId: "c1", text: "без ключа" },
    "мусор",
  ]),
);
assert.equal(parsed.length, 1, "дедуп по clientKey и отсев мусора");
assert.equal(parsed[0].text, "привет");
assert.deepEqual(parseQueue(serializeQueue(parsed)), parsed);

const base = [
  { chatId: "c1", text: "а", clientKey: "k1", createdAt: 1, attempts: 0 },
];
assert.equal(enqueueInto(base, { ...base[0], text: "б" }), base);
assert.equal(enqueueInto(base, { ...base[0], clientKey: "k2" }).length, 2);
assert.deepEqual(removeFrom(base, "k1"), []);
assert.equal(removeFrom(base, "нет").length, 1);

// Очередь: enqueue + персистентность + дедуп.
const storage = fakeStorage();
let tick = 1000;
const queue = createOfflineQueue({ storage, now: () => tick++ });
queue.enqueue({ chatId: "c1", text: "первое", clientKey: "k1" });
queue.enqueue({ chatId: "c1", text: "первое (повтор)", clientKey: "k1" });
const auto = queue.enqueue({ chatId: "c2", text: "второе" });
assert.ok(auto.clientKey, "clientKey генерируется, если не задан");
assert.equal(queue.size(), 2);
assert.equal(queue.list()[0].text, "первое", "первая версия побеждает");

// Новая очередь поверх того же storage видит сохранённые сообщения.
const restored = createOfflineQueue({ storage });
assert.deepEqual(
  restored.list().map((m) => m.clientKey),
  ["k1", auto.clientKey],
);

// flush: успех по порядку, очередь пустеет и storage чистится.
const sentOrder = [];
const result = await restored.flush(async (m) => {
  sentOrder.push(m.clientKey);
});
assert.deepEqual(sentOrder, ["k1", auto.clientKey]);
assert.deepEqual(result, { sent: 2, remaining: 0 });
assert.equal(storage.map.size, 0);

// flush: ошибка останавливает очередь, порядок и attempts сохраняются.
const failing = createOfflineQueue({ storage: fakeStorage() });
failing.enqueue({ chatId: "c1", text: "1", clientKey: "a" });
failing.enqueue({ chatId: "c1", text: "2", clientKey: "b" });
let calls = 0;
const failed = await failing.flush(async () => {
  calls += 1;
  throw new Error("offline");
});
assert.equal(calls, 1, "после ошибки остальные не трогаем");
assert.deepEqual(failed, { sent: 0, remaining: 2 });
assert.equal(failing.list()[0].attempts, 1);

// Повторный flush после восстановления сети досылает всё ровно по одному разу.
const delivered = [];
await failing.flush(async (m) => void delivered.push(m.clientKey));
await failing.flush(async (m) => void delivered.push(m.clientKey));
assert.deepEqual(delivered, ["a", "b"]);

// Параллельные flush не дублируют отправку.
const parallel = createOfflineQueue({ storage: fakeStorage() });
parallel.enqueue({ chatId: "c1", text: "x", clientKey: "p1" });
let parallelCalls = 0;
const slowSend = async () => {
  parallelCalls += 1;
  await new Promise((r) => setTimeout(r, 20));
};
await Promise.all([parallel.flush(slowSend), parallel.flush(slowSend)]);
assert.equal(parallelCalls, 1);

// online listener: flush по событию и отписка.
const listeners = new Map();
const target = {
  addEventListener: (type, fn) => listeners.set(type, fn),
  removeEventListener: (type) => listeners.delete(type),
};
const listened = createOfflineQueue({ storage: fakeStorage() });
listened.enqueue({ chatId: "c1", text: "hi", clientKey: "o1" });
const viaOnline = [];
const detach = attachOnlineListener(
  async (m) => void viaOnline.push(m.clientKey),
  listened,
  target,
);
// Сразу flush не было (navigator.onLine в Node не определён как false,
// но очередь досылается при attach, если онлайн) — допускаем оба пути,
// главное: сообщение уходит ровно один раз.
listeners.get("online")?.();
await new Promise((r) => setTimeout(r, 30));
assert.deepEqual(viaOnline, ["o1"]);
detach();
assert.equal(listeners.has("online"), false);

console.log("PASS: offline queue (dedup, persistence, flush, online)");
