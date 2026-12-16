import { useEffect, useRef, useState } from "react";
import {
  Activity,
  Database,
  HardDrive,
  Layers,
  RefreshCw,
  Server,
  Cpu,
  ListChecks,
  Boxes,
} from "lucide-react";
import "./Monitor.css";

const statuses = {
  running: "Running",
  queued: "Queued",
  done: "Done",
  failed: "Error",
  cancelled: "Cancelled",
};
const filters = { active: "Active", recent: "Completed", failed: "Errors" };
const services = {
  model: "Main model",
  chatgpt: "ChatGPT",
  copilot: "GitHub Copilot",
  browser: "Browser",
  compute: "Lab",
  sources: "Web sources",
  mcp: "MCP server",
  embeddings: "Semantic search",
  push: "Web Push",
  telegram: "Telegram",
};
type Filter = keyof typeof filters;
type Job = {
  seq: number;
  status: keyof typeof statuses;
  kind: string;
  created_at: string | null;
  started: string | null;
  finished_at: string | null;
  seconds: number | null;
};
type Queue = Record<Filter, Job[]> & {
  counts: Record<keyof typeof statuses, number>;
};
type Snapshot = {
  at: string;
  database: boolean;
  redis: boolean | null;
  worker: { seen: string; age: number } | null;
  jobs: Queue | null;
  services: Record<keyof typeof services, boolean>;
  warnings?: string[];
  events?: { id: number; category: string; message: string; detail: string; created_at: string }[];
  storage: {
    total: number;
    jobs: number;
    files: number | null;
    photos: number | null;
  } | null;
  runtime: {
    cpu: { percent: number; seconds: number } | null;
    rss: number | null;
    disk: { total: number; used: number; free: number } | null;
  };
};
const stamp = (s: string | null) =>
  s
    ? new Date(s).toLocaleString("en-US", {
        day: "2-digit",
        month: "2-digit",
        year: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "—";
function duration(n: number | null) {
  if (n === null || n < 0) return "—";
  if (n < 1) return "< 1 s";
  if (n < 60) return `${Math.floor(n)} s`;
  if (n < 3600) return `${Math.floor(n / 60)} min ${Math.floor(n % 60)} s`;
  return `${Math.floor(n / 3600)} h ${Math.floor((n / 60) % 60)} min`;
}
function bytes(n?: number | null) {
  if (n == null) return "—";
  const k = n ? Math.min(4, Math.floor(Math.log2(n) / 10)) : 0;
  return `${(n / 1024 ** k).toLocaleString("en-US", { maximumFractionDigits: 1 })} ${["B", "KiB", "MiB", "GiB", "TiB"][k]}`;
}
function QueueView({ jobs }: { jobs: Queue }) {
  const [filter, select] = useState<Filter>("active");
  const { running, queued, failed, done, cancelled } = jobs.counts;
  const totals = {
    active: running + queued,
    recent: done + failed + cancelled,
    failed,
  };
  return (
    <div className="mo-panel">
      <div className="mo-line">
        <h3>
          <ListChecks /> Tasks
        </h3>
        <span>
          {running} running · {queued} queued
        </span>
      </div>
      <div className="mo-filters" role="group" aria-label="Task filter">
        {(Object.keys(filters) as Filter[]).map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={filter === k}
            onClick={() => select(k)}
          >
            {filters[k]} <span>{totals[k]}</span>
          </button>
        ))}
      </div>
      {jobs[filter].length ? (
        <>
          <div className="mo-feed">
            {jobs[filter].map((j) => (
              <details key={j.seq}>
                <summary>
                  <span className="mo-kind">
                    #{j.seq} · {j.kind}
                    <small>{stamp(j.created_at)}</small>
                  </span>
                  <span className={`mo-state mo-${j.status}`}>
                    {statuses[j.status]}
                  </span>
                  <span className="mo-time">{duration(j.seconds)}</span>
                </summary>
                <div className="mo-stamps">
                  Start: {stamp(j.started)} · Finished: {stamp(j.finished_at)}
                </div>
              </details>
            ))}
          </div>
          <p>
            {totals[filter] > 20 && `Showing 20 of ${totals[filter]}. `}
            {filter === "active"
              ? "Running first. For the queue, waiting time is shown."
              : "Newest by creation date first. Running time excludes waiting."}{" "}
            Next to the number is the creation date. A dash means no measurement.
          </p>
        </>
      ) : (
        <p className="mo-empty">
          {filter === "active"
            ? "The queue is empty. Nothing is running now."
            : filter === "failed"
              ? "No failed tasks in history."
              : "No completed tasks in history yet."}
        </p>
      )}
    </div>
  );
}
function Dashboard({ data }: { data: Snapshot }) {
  const {
    database,
    redis,
    worker,
    storage,
    runtime: { cpu, rss, disk },
  } = data;
  const fresh = worker && worker.age >= 0 && worker.age <= 30;
  return (
    <>
      <div className="mo-core">
        {(
          [
            [Server, "API", "Response received", true],
            [
              Database,
              "PostgreSQL",
              database ? "Query succeeded" : "Check failed",
              database,
            ],
            [
              Layers,
              "Redis",
              redis === null
                ? "Not set"
                : redis
                  ? "PING response received"
                  : "Check failed",
              redis,
            ],
            [
              Activity,
              "Worker",
              worker && worker.age >= 0
                ? `${duration(worker.age)} ago`
                : "No data",
              fresh ? true : null,
            ],
          ] as const
        ).map(([Icon, name, value, ok]) => (
          <div key={name} className="mo-tile">
            <span>
              <Icon />
              {name}
            </span>
            <span
              className={`mo-state ${ok === true ? "mo-done" : ok === false ? "mo-failed" : "mo-queued"}`}
            >
              {value}
            </span>
          </div>
        ))}
      </div>
      <p className="mo-note">
        {worker && `Last heartbeat: ${stamp(worker.seen)}. `}
        {!database
          ? "The worker cannot be checked without a database connection."
          : fresh
            ? "The worker checks in when starting a task or processing the queue. This does not check all processes."
            : "No fresh heartbeat in 30 s confirmed. Workers may be busy. If the queue is not moving, check worker and beat."}
      </p>
      {data.jobs ? (
        <QueueView jobs={data.jobs} />
      ) : (
        <p role="alert">
          Could not read task history. Check the database connection and
          schema update.
        </p>
      )}
      <div className="mo-pair">
        <div className="mo-panel">
          <h3>
            <Cpu /> API environment
          </h3>
          <div className="mo-line">
            <span>Process CPU{cpu && ` over ${duration(cpu.seconds)}`}</span>
            {cpu ? `${cpu.percent.toLocaleString("en-US")} %` : "—"}
          </div>
          <div className="mo-line">
            <span>Process memory · RSS</span>
            {bytes(rss)}
          </div>
          <div className="mo-line">
            <span>Free disk space</span>
            {disk ? `${bytes(disk.free)} of ${bytes(disk.total)}` : "—"}
          </div>
          {disk && disk.total > 0 && (
            <progress
              aria-label="API disk used"
              value={disk.used}
              max={disk.total}
            />
          )}
          <p>
            100% CPU is one core. Two snapshots are needed for a measurement. The disk is as seen from the
            API and may not match the database disk.
          </p>
        </div>
        <div className="mo-panel">
          <h3>
            <HardDrive /> Storage
          </h3>
          <div className="mo-line">
            <span>Entire PostgreSQL database</span>
            {bytes(storage?.total)}
          </div>
          <div className="mo-line">
            <span>Tasks and attached photos</span>
            {bytes(storage?.jobs)}
          </div>
          <div className="mo-line">
            <span>Space files</span>
            {bytes(storage?.files)}
          </div>
          <div className="mo-line">
            <span>Browser snapshots</span>
            {bytes(storage?.photos)}
          </div>
          <p>
            The selected tables with indexes are already included in the database size. A dash means
            no data.
          </p>
        </div>
      </div>
      <div className="mo-panel">
        <h3>
          <Boxes /> Service settings
        </h3>
        <p>
          Based on API parameters. Availability, account sign-in, and balance are not
          checked. No external requests are sent.
        </p>
        <div className="mo-services">
          {(Object.keys(services) as (keyof typeof services)[]).map((k) => (
            <div className="mo-line" key={k}>
              {services[k]}
              <span className={data.services[k] ? "mo-on" : ""}>
                {data.services[k] ? "Parameters set" : "Not configured"}
              </span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
export default function Monitor() {
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let timer: number, request: AbortController | undefined;
    async function load() {
      if (document.hidden || request) return;
      window.clearTimeout(timer);
      setBusy(true);
      const current = (request = new AbortController());
      const timeout = window.setTimeout(() => current.abort(), 12000);
      try {
        const r = await fetch("/api/monitor", {
          cache: "no-store",
          signal: current.signal,
        });
        if (request !== current) return;
        if (r.status === 401 || r.status === 403) {
          setData(undefined);
          setError("Sign-in required again.");
          return;
        }
        if (!r.ok) throw Error();
        const next = await r.json();
        if (request === current) {
          setData(next);
          setError("");
        }
      } catch {
        if (request === current)
          setError("No fresh data. Check the connection, API, and Redis.");
      } finally {
        clearTimeout(timeout);
        if (request === current) {
          request = undefined;
          setBusy(false);
          timer = window.setTimeout(load, 10000);
        }
      }
    }
    function stop() {
      clearTimeout(timer);
      request?.abort();
      request = undefined;
    }
    const visibility = () => (document.hidden ? stop() : void load());
    refresh.current = load;
    document.addEventListener("visibilitychange", visibility);
    void load();
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      stop();
    };
  }, []);
  return (
    <div className="mo" aria-label="Server status">
      <div className="mo-line mo-top">
        <span>
          {data
            ? `${error ? "Last snapshot" : "Snapshot"} · ${stamp(data.at)}`
            : busy
              ? "Loading data…"
              : "No snapshot"}
          <small>Auto-refresh every 10 s</small>
        </span>
        <button type="button" disabled={busy} onClick={() => refresh.current()}>
          <RefreshCw /> Refresh
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
      {data?.warnings?.map((w, i) => (
        <div
          key={i}
          role="alert"
          style={{
            padding: "10px 14px",
            borderRadius: 12,
            background: "rgba(255, 149, 0, 0.14)",
            color: "var(--ios-orange)",
            fontSize: "var(--ios-footnote)",
            fontWeight: 500,
          }}
        >
          ⚠️ {w}
        </div>
      ))}
      {data && (
        <div className={error ? "mo-stale" : ""}>
          <Dashboard data={data} />
          {data.events && data.events.length > 0 && (
            <div className="mo-panel" style={{ marginTop: 12 }}>
              <div className="mo-line">
                <h3>Events and warnings</h3>
                <span>{data.events.length}</span>
              </div>
              {data.events.slice(0, 10).map((ev) => (
                <div
                  key={ev.id}
                  style={{
                    fontSize: "var(--ios-footnote)",
                    color: "var(--ios-label-secondary)",
                    padding: "6px 0",
                    borderTop: "0.5px solid var(--ios-separator)",
                  }}
                >
                  <strong>[{ev.category}]</strong> {ev.message} ·{" "}
                  {stamp(ev.created_at)}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
