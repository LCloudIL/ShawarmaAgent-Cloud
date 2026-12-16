import { useRef, useState } from "react";
import {
  Archive,
  Download,
  FileCheck2,
  LockKeyhole,
  Upload,
} from "lucide-react";
import "./Transfer.css";

type Counts = {
  space: number;
  chat: number;
  job: number;
  file: number;
  photo: number;
  entry: number;
  skill: number;
  global_entries: number;
};
type Review = {
  counts: Counts;
  names: string[];
  titles: string[];
  duplicate: boolean;
  expires: number;
  token: string;
};
type Action = "export" | "preview" | "import";
const maxBytes = 15_000_000;
const again = "This data has already been transferred. There are no new records.";

async function request(action: Action, meta: object, archive?: File) {
  const response = await fetch(`/api/portability/${action}`, {
    method: "POST",
    cache: "no-store",
    body: new Blob(
      [JSON.stringify(meta) + "\n", ...(archive ? [archive] : [])],
      {
        type: "application/octet-stream",
      },
    ),
  }).catch(() => {
    throw new Error(
      "No connection to the server. Check your connection and try again.",
    );
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(
      typeof error?.detail === "string"
        ? error.detail
        : "The transfer failed. Check your sign-in and the file size.",
    );
  }
  return response;
}

function save(blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `shawarma-${new Date().toISOString().slice(0, 10)}.pwabackup`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function Summary({ review }: { review: Review }) {
  const { counts: c, titles, names } = review;
  const stats = [
    ["Spaces", c.space],
    ["Chats", c.chat],
    ["Requests", c.job],
    ["Photos", c.photo],
    ["Files", c.file],
    ["Memory", c.entry - c.skill],
    ["Skills", c.skill],
  ] as const;
  return (
    <section className="tr-summary" aria-label="Archive check">
      <h3>
        <FileCheck2 /> Archive contents
      </h3>
      <dl>
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {names.length > 0 && (
        <p>
          Spaces: {names.join(" · ")}
          {c.space > names.length && " …"}
        </p>
      )}
      {titles.length > 0 && (
        <p>
          Chats: {titles.join(" · ")}
          {c.chat > titles.length && " …"}
        </p>
      )}
      {c.entry > 0 && (
        <p>
          Shared library records: {c.global_entries}. The rest are tied to
          the new chats.
        </p>
      )}
      {review.duplicate ? (
        <strong role="status">{again}</strong>
      ) : (
        <>
          <strong>Nothing has been added yet.</strong>
          <p>
            Only new records will be created, even if names match.
            Memory, skills, and file fragments will be disabled. Tasks will not
            run.
          </p>
          <p>
            Continue only with a trusted archive. If you write in
            a transferred chat, the model may receive its history.
          </p>
        </>
      )}
    </section>
  );
}

export default function Transfer({ chatId }: { chatId: string }) {
  const [reading, setReading] = useState(false);
  const [scope, setScope] = useState("all");
  const [file, setFile] = useState<File>();
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const password = useRef<HTMLInputElement>(null);
  const repeat = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  function reset() {
    setReview(undefined);
    setNotice("");
    setError("");
  }
  function clearPasswords() {
    if (password.current) password.current.value = "";
    if (repeat.current) repeat.current.value = "";
  }
  function change(tab: boolean) {
    if (reading === tab) return;
    reset();
    clearPasswords();
    setFile(undefined);
    setReading(tab);
  }
  async function run(action: Action) {
    if (busy) return;
    const pass = password.current?.value || "";
    setError("");
    setNotice("");
    if (
      !pass.trim() ||
      Array.from(pass).length < 12 ||
      Array.from(pass).length > 256
    ) {
      setError("Archive password: 12 to 256 characters.");
      return;
    }
    if (!reading && pass !== repeat.current?.value) {
      setError("The passwords do not match. Check the repeated entry.");
      return;
    }
    setBusy(true);
    try {
      if (action === "export") {
        const response = await request(action, {
          password: pass,
          scope,
          chat_id: scope === "chat" ? chatId : null,
        });
        save(await response.blob());
        clearPasswords();
        setNotice(
          "The archive is ready. Check your downloads and store the password separately.",
        );
      } else if (action === "preview" && file) {
        const response = await request(action, { password: pass }, file);
        const data: Review = await response.json();
        if (data.duplicate) clearPasswords();
        setReview(data);
      } else if (action === "import" && review && file && !review.duplicate) {
        const response = await request(
          action,
          {
            password: pass,
            confirm: true,
            expires: review.expires,
            token: review.token,
          },
          file,
        );
        const { duplicate } = await response.json();
        clearPasswords();
        setFile(undefined);
        if (picker.current) picker.current.value = "";
        setReview(undefined);
        setNotice(
          duplicate
            ? again
            : `Transfer complete. Chats added: ${review.counts.chat}, library records: ${review.counts.entry}. The chat list will refresh automatically.`,
        );
      }
    } catch (e) {
      setReview(undefined);
      setError(
        e instanceof Error ? e.message : "The transfer failed.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="z-transfer">
      <fieldset disabled={busy} aria-busy={busy}>
        <div className="tr-tabs">
          <button
            type="button"
            aria-pressed={!reading}
            onClick={() => change(false)}
          >
            <Download />
            Save
          </button>
          <button
            type="button"
            aria-pressed={reading}
            onClick={() => change(true)}
          >
            <Upload />
            Transfer
          </button>
        </div>
        {reading ? (
          <>
            <p>
              Choose an archive from another PWA installation. First we will check its contents without
              writing to the database. .minisbak files are opened with a separate utility.
            </p>
            <label>
              .pwabackup archive · up to 15 MB
              <input
                type="file"
                ref={picker}
                accept=".pwabackup,application/octet-stream"
                onChange={(e) => {
                  reset();
                  const next = e.currentTarget.files?.[0];
                  if (next && (!next.size || next.size > maxBytes)) {
                    setError("A non-empty archive of up to 15 MB is required.");
                    e.currentTarget.value = "";
                    setFile(undefined);
                  } else setFile(next);
                }}
              />
            </label>
          </>
        ) : (
          <>
            <label>
              What to save
              <select
                value={scope}
                onChange={(e) => {
                  reset();
                  setScope(e.target.value);
                }}
              >
                <option value="all">All chats, spaces, and library</option>
                <option value="chat" disabled={!chatId}>
                  The current chat and its local library
                </option>
                <option value="global">Shared memory and skills only</option>
              </select>
            </label>
            <p>
              {scope === "global"
                ? "Shared text records only, without chats or files."
                : "History, photos, files, space names, memory, and skills are included. Without code tasks, schedules, system instructions, or API settings."}
            </p>
            <small>
              Up to 15 MB per archive. This is not a full server backup. Secrets
              that you pasted into text or files yourself will be kept.
            </small>
          </>
        )}
        <label>
          {reading ? "Archive password" : "New archive password · at least 12 characters"}
          <input
            ref={password}
            type="password"
            autoComplete="new-password"
            maxLength={512}
            onChange={reset}
          />
        </label>
        {!reading && (
          <label>
            Repeat the password
            <input
              ref={repeat}
              type="password"
              autoComplete="new-password"
              maxLength={512}
              onChange={reset}
            />
          </label>
        )}
        <small className="tr-hint">
          <LockKeyhole />
          Encryption is done by the server. Use a separate long phrase, not
          your sign-in password. It cannot be recovered.
        </small>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {review && <Summary review={review} />}
        {!review && (
          <button
            type="button"
            className="tr-main"
            disabled={reading ? !file : scope === "chat" && !chatId}
            onClick={() => run(reading ? "preview" : "export")}
          >
            {reading ? (
              <>
                <FileCheck2 />
                Check the archive
              </>
            ) : (
              <>
                <Download />
                Download the encrypted archive
              </>
            )}
          </button>
        )}
        {review && !review.duplicate && (
          <button
            type="button"
            className="tr-main"
            onClick={() => run("import")}
          >
            <Archive />
            Add new records
          </button>
        )}
        {review && (
          <button
            type="button"
            onClick={() => {
              clearPasswords();
              reset();
            }}
          >
            Close the check
          </button>
        )}
        {busy && (
          <p role="status">
            {review
              ? "Adding records…"
              : reading
                ? "Checking the archive…"
                : "Preparing the archive…"}
          </p>
        )}
      </fieldset>
    </div>
  );
}
