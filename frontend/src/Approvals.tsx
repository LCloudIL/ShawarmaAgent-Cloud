import { useEffect, useState } from "react";
import { RefreshCw, Send, ShieldCheck } from "lucide-react";
import "./Approvals.css";

const labels = {
  pending: "Awaiting decision",
  rejected: "Rejected",
  expired: "Expired",
  sent: "Accepted by Telegram",
  failed: "Telegram rejected the send",
  unknown:
    "No delivery confirmation. Check Telegram; do not resend.",
};
type Snapshot = {
  id: string;
  job_id: string | null;
  status: keyof typeof labels;
  seal: string | null;
  can_send: boolean;
  destination: string;
  body: string;
  created_at: string;
  expires_at: string;
  decided_at: string | null;
  finished_at: string | null;
};
type Inbox = {
  destination: string | null;
  jobs: { id: string; created_at: string; label: string }[];
  records: Snapshot[];
};
const when = (date: string) => new Date(date).toLocaleString("en-US");
const length = (s: string) => Array.from(s).length;
const address = (id: string) => `Private chat · ${id}`;

async function api(path: string, input?: object) {
  const res = await fetch(path, {
    cache: "no-store",
    redirect: "error",
    ...(input
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        }
      : {}),
  });
  const data = await res.json();
  if (!res.ok)
    throw new Error(
      typeof data.detail === "string"
        ? data.detail
        : "Check the request data.",
    );
  return data;
}

export default function Approvals({ chatId }: { chatId: string }) {
  return (
    <Panel key={chatId} path={"/api/approvals/" + encodeURIComponent(chatId)} />
  );
}

function Panel({ path }: { path: string }) {
  const [data, setData] = useState<Inbox>(),
    [busy, lock] = useState(false),
    [error, fail] = useState(""),
    [notice, report] = useState("");
  const [source, setSource] = useState({ id: "", body: "" }),
    [body, write] = useState("");
  const [agreed, consent] = useState(""),
    [now, tick] = useState(Date.now);
  useEffect(() => {
    let current = true;
    api(path)
      .then((value) => {
        if (current) setData(value);
      })
      .catch(() => {
        if (current) fail("Failed to load requests.");
      });
    const timer = setInterval(() => tick(Date.now()), 5000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [path]);
  async function run(action?: () => Promise<void>, sending = false) {
    if (busy) return;
    lock(true);
    fail("");
    report("");
    consent("");
    try {
      if (action) await action();
    } catch (e) {
      fail(
        sending
          ? "Failed to confirm the result. Check the log and Telegram; do not send again."
          : e instanceof Error
            ? e.message
            : "Failed to complete the request.",
      );
    }
    try {
      setData(await api(path));
      tick(Date.now());
    } catch {
      setData(undefined);
      fail((last) => last || "Refresh the log to check the result.");
    } finally {
      lock(false);
    }
  }
  async function select(id: string) {
    if (
      body &&
      body !== source.body &&
      !window.confirm("Replace the typed text?")
    )
      return;
    await run(async () => {
      const value = id
        ? (await api(path + "/jobs/" + encodeURIComponent(id))).body
        : "";
      setSource({ id, body: value });
      write(value);
    });
  }
  const fromJob = source.id && source.body.includes(body) ? source.id : null;
  const pending =
    data?.records.filter(
      (r) => r.status === "pending" && Date.parse(r.expires_at) > now,
    ) || [];
  const history = data?.records.filter((r) => !pending.includes(r)) || [];
  const decide = (row: Snapshot, yes: boolean) => {
    if (!row.seal || (yes && (!row.can_send || row.seal !== agreed))) return;
    void run(async () => {
      const res: { status: keyof typeof labels } = await api(
        `${path}/${row.id}/${yes ? "confirm" : "reject"}`,
        { seal: row.seal, consent: yes },
      );
      report(labels[res.status]);
    }, yes);
  };
  return (
    <div className="seal">
      <div className="sealHeading">
        <strong>
          <ShieldCheck />
          Approval · Telegram
        </strong>
        <button
          disabled={busy}
          aria-label="Refresh requests"
          onClick={() => void run()}
        >
          <RefreshCw />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data ? (
        !error && <p>Loading…</p>
      ) : (
        <>
          <div className="sealColumns">
            <section>
              <h3>New request</h3>
              {!data.destination ? (
                <p>
                  Sending requires a bot token and a positive private chat ID
                  of the owner on the server. Groups and channels are not supported.
                </p>
              ) : (
                <>
                  <p>{address(data.destination)}</p>
                  <label>
                    Source
                    <select
                      disabled={busy}
                      value={source.id}
                      onChange={(e) => void select(e.target.value)}
                    >
                      <option value="">Custom text</option>
                      {data.jobs.map((j) => (
                        <option key={j.id} value={j.id}>
                          {when(j.created_at)} · {j.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Message text
                    <textarea
                      disabled={busy}
                      rows={6}
                      value={body}
                      onChange={(e) => write(e.target.value)}
                      placeholder="Enter text or choose a ready-made response"
                    />
                  </label>
                  <small>
                    {length(body)} / 4096 ·{" "}
                    {fromJob ? "Excerpt of a finished response" : "Custom text"}
                  </small>
                  <p>
                    Keep the fragment you need. An edited response becomes your
                    text. Check that there is no personal data or keys.
                  </p>
                  <button
                    className="sealMake"
                    disabled={busy || !body.trim() || length(body) > 4096}
                    onClick={() =>
                      void run(async () => {
                        await api(path, { body, job_id: fromJob });
                        write("");
                        setSource({ id: "", body: "" });
                        report(
                          "Request created for 15 minutes. Nothing was sent.",
                        );
                      })
                    }
                  >
                    Create request without sending
                  </button>
                </>
              )}
            </section>
            <section>
              <h3>Under review · {pending.length}</h3>
              {!pending.length && (
                <p>
                  No active requests. Sending is possible only after review
                  and your approval.
                </p>
              )}
              {pending.map((r) => (
                <div className="sealReview" key={r.id}>
                  <strong>{address(r.destination)}</strong>
                  <small>
                    {r.job_id ? "From response" : "Draft"} · until{" "}
                    {when(r.expires_at)}
                  </small>
                  <pre dir="auto" translate="no">
                    {r.body}
                  </pre>
                  <small>
                    {length(r.body)} chars · No attachments or link previews
                  </small>
                  {r.can_send ? (
                    <label className="sealCheck">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={agreed === r.seal}
                        onChange={(e) =>
                          consent(e.target.checked ? r.seal || "" : "")
                        }
                      />
                      I allow sending the full text above once to the specified
                      private Telegram chat.
                    </label>
                  ) : (
                    <p>
                      The recipient, bot or data changed. Reject the request and
                      create a new one.
                    </p>
                  )}
                  <div className="sealActions">
                    <button disabled={busy} onClick={() => decide(r, false)}>
                      Reject
                    </button>
                    <button
                      className="primary"
                      disabled={
                        busy || !r.can_send || !r.seal || agreed !== r.seal
                      }
                      onClick={() => decide(r, true)}
                    >
                      <Send />
                      Send
                    </button>
                  </div>
                </div>
              ))}
            </section>
          </div>
          <section className="sealHistory">
            <h3>Log · recent decisions and expired requests</h3>
            {!history.length && (
              <p>Results will appear here. There are no retries.</p>
            )}
            {history.map((r) => (
              <details key={r.id}>
                <summary>
                  {labels[r.status === "pending" ? "expired" : r.status]} ·{" "}
                  {when(r.created_at)}
                </summary>
                <p>
                  {address(r.destination)} · № {r.id.slice(0, 8)}
                  {r.job_id
                    ? " · response #" + r.job_id.slice(0, 8)
                    : " · draft"}
                </p>
                <small>
                  Created: {when(r.created_at)} · Expires: {when(r.expires_at)}
                  {r.decided_at &&
                    ` · ${r.status === "rejected" ? "Rejected" : "Approved"}: ${when(r.decided_at)}`}
                  {r.finished_at && ` · Finished: ${when(r.finished_at)}`}
                </small>
                <pre dir="auto" translate="no">
                  {r.body}
                </pre>
              </details>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
