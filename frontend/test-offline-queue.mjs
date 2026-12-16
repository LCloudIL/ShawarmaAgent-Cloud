// Offline queue tests without a build or browser:
//   node test-offline-queue.mjs
// Node >= 22.6 imports .ts directly (type stripping), and offlineQueue.ts
// is written in erasable TypeScript, so no separate compilation is needed.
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

// Pure functions: parse/serialize/enqueueInto/removeFrom.
assert.deepEqual(parseQueue(null), []);
assert.deepEqual(parseQueue("not json"), []);
assert.deepEqual(parseQueue('{"a":1}'), []);
const parsed = parseQueue(
  JSON.stringify([
    { chatId: "c1", text: "hello", clientKey: "k1" },
    { chatId: "c1", text: "duplicate", clientKey: "k1" },
    { chatId: "c1", text: "no key" },
    "garbage",
  ]),
);
assert.equal(parsed.length, 1, "dedup by clientKey and garbage filtering");
assert.equal(parsed[0].text, "hello");
assert.deepEqual(parseQueue(serializeQueue(parsed)), parsed);

const base = [
  { chatId: "c1", text: "a", clientKey: "k1", createdAt: 1, attempts: 0 },
];
assert.equal(enqueueInto(base, { ...base[0], text: "b" }), base);
assert.equal(enqueueInto(base, { ...base[0], clientKey: "k2" }).length, 2);
assert.deepEqual(removeFrom(base, "k1"), []);
assert.equal(removeFrom(base, "missing").length, 1);

// Queue: enqueue + persistence + dedup.
const storage = fakeStorage();
let tick = 1000;
const queue = createOfflineQueue({ storage, now: () => tick++ });
queue.enqueue({ chatId: "c1", text: "first", clientKey: "k1" });
queue.enqueue({ chatId: "c1", text: "first (repeat)", clientKey: "k1" });
const auto = queue.enqueue({ chatId: "c2", text: "second" });
assert.ok(auto.clientKey, "clientKey is generated if not set");
assert.equal(queue.size(), 2);
assert.equal(queue.list()[0].text, "first", "first version wins");

// A new queue over the same storage sees the saved messages.
const restored = createOfflineQueue({ storage });
assert.deepEqual(
  restored.list().map((m) => m.clientKey),
  ["k1", auto.clientKey],
);

// flush: success in order, queue empties and storage is cleared.
const sentOrder = [];
const result = await restored.flush(async (m) => {
  sentOrder.push(m.clientKey);
});
assert.deepEqual(sentOrder, ["k1", auto.clientKey]);
assert.deepEqual(result, { sent: 2, remaining: 0 });
assert.equal(storage.map.size, 0);

// flush: an error stops the queue, order and attempts are preserved.
const failing = createOfflineQueue({ storage: fakeStorage() });
failing.enqueue({ chatId: "c1", text: "1", clientKey: "a" });
failing.enqueue({ chatId: "c1", text: "2", clientKey: "b" });
let calls = 0;
const failed = await failing.flush(async () => {
  calls += 1;
  throw new Error("offline");
});
assert.equal(calls, 1, "after an error we do not touch the rest");
assert.deepEqual(failed, { sent: 0, remaining: 2 });
assert.equal(failing.list()[0].attempts, 1);

// A repeated flush after network recovery sends everything exactly once.
const delivered = [];
await failing.flush(async (m) => void delivered.push(m.clientKey));
await failing.flush(async (m) => void delivered.push(m.clientKey));
assert.deepEqual(delivered, ["a", "b"]);

// Parallel flushes do not duplicate sending.
const parallel = createOfflineQueue({ storage: fakeStorage() });
parallel.enqueue({ chatId: "c1", text: "x", clientKey: "p1" });
let parallelCalls = 0;
const slowSend = async () => {
  parallelCalls += 1;
  await new Promise((r) => setTimeout(r, 20));
};
await Promise.all([parallel.flush(slowSend), parallel.flush(slowSend)]);
assert.equal(parallelCalls, 1);

// online listener: flush on event and unsubscribe.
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
// There was no immediate flush (navigator.onLine in Node is not defined as false,
// but the queue is sent on attach if online) — allow both paths,
// the main thing: the message is sent exactly once.
listeners.get("online")?.();
await new Promise((r) => setTimeout(r, 30));
assert.deepEqual(viaOnline, ["o1"]);
detach();
assert.equal(listeners.has("online"), false);

console.log("PASS: offline queue (dedup, persistence, flush, online)");
