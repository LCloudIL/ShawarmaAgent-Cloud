import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ListChecks,
  Users,
  BadgeCheck,
  Package,
  Plug,
  ScanText,
  FolderTree,
  Activity,
  Workflow,
  ShieldCheck,
  Terminal,
  HardDrive,
  MonitorPlay,
  ChevronLeft,
  X,
  Search,
  LibraryBig,
  Bot,
  SlidersHorizontal,
  Network,
  FolderOpen,
  Bell,
  Globe,
  Settings2,
  Wrench,
  ChevronRight,
} from "lucide-react";
import "./surfaces.css";

const Missions = lazy(() => import("../Missions")),
  Swarm = lazy(() => import("../Swarm")),
  Approvals = lazy(() => import("../Approvals")),
  Bundles = lazy(() => import("../Bundles")),
  Integrations = lazy(() => import("../Integrations"));
const Ocr = lazy(() => import("../Ocr")),
  Drive = lazy(() => import("../Drive")),
  Monitor = lazy(() => import("../Monitor")),
  Inbox = lazy(() => import("../Inbox"));
const Pilot = lazy(() => import("../Pilot")),
  Lab = lazy(() => import("../Lab")),
  Transfer = lazy(() => import("../Transfer")),
  Devices = lazy(() => import("../Devices"));
const Library = lazy(() => import("../Library")),
  Teams = lazy(() => import("../Teams")),
  Models = lazy(() => import("../Models")),
  Automations = lazy(() => import("../Automations")),
  Spaces = lazy(() => import("../Spaces")),
  Notifications = lazy(() => import("../Notifications")),
  BrowserTools = lazy(() => import("../BrowserTools"));

// Stable index map for direct deep links (Settings -> page, CTA -> page 3, etc.)
const entries = [
  ["Chat profile", "Name and system instructions", Settings2],
  ["Memory and skills", "Facts about you and SKILL.md instructions", LibraryBig],
  ["Agents", "Specialists and teams", Bot],
  ["Models and costs", "Providers, keys, tokens, and limits", SlidersHorizontal],
  ["Automation", "Cron, time zones, and chains", Network],
  ["Spaces", "Files, search, and dialog history", FolderOpen],
  ["Notifications", "Web Push and Telegram", Bell],
  ["Web pages", "Parsing text, HTML, and links", Globe],
  ["Commands and log", "Computation, time, statistics, and MCP", Wrench],
  ["Browser", "Live CDP browser, cookies, and scenarios", MonitorPlay],
  ["Lab", "Linux, Python, Pandas, and files", Terminal],
  ["Data transfer", "Encrypted copies and restore", HardDrive],
  ["Devices", "Active sessions and sign-out", ShieldCheck],
  ["Files", "Folders, versions, trash, and exchange with Linux", FolderTree],
  ["Recognition", "OCR for photos and PDF · RU, UK, EN", ScanText],
  ["Server status", "Queue, availability, and storage", Activity],
  ["Autopilot", "Processing documents in a folder without a phone", Workflow],
  ["Missions", "Goal, plan, verification, and report", ListChecks],
  ["Sub-agents", "Parallel sessions and synthesis", Users],
  ["Approvals", "Checking text before sending to Telegram", BadgeCheck],
  ["Skill packages", "SKILL.md, materials, and versions", Package],
  ["Integrations", "Services and connections", Plug],
] as const;

// System destinations are reachable through Settings, not duplicated here.
const groups: [string, number[]][] = [
  ["Working with files and sites", [13, 14, 9, 7, 10]],
  ["Running tasks", [17, 4, 16, 19, 8]],
  ["Agents and skills", [2, 18, 1, 20]],
  ["Dialogs", [0, 5]],
];
const tools = groups.flatMap(([, ids]) => ids);
const aliases: Record<number, string> = {
  8: "tools /tools /mcp /read",
  9: "browser",
  10: "compute terminal shell",
  13: "drive documents",
  14: "scan",
  17: "tasks",
};
// Tab lifetime only. No chat content or cross-session storage.
let recent: number[] = [];
function Directory({
  query,
  change,
  open,
}: {
  query: string;
  change: (s: string) => void;
  open: (n: number) => void;
}) {
  const words = query.trim().toLowerCase().split(/\s+/);
  const searching = !!words[0];
  function section(name: string, ids: number[]) {
    if (!ids.length) return null;
    return (
      <section key={name}>
        <h2>{name}</h2>
        {ids.map((id) => {
          const [label, detail, Icon] = entries[id];
          return (
            <button
              key={id}
              className="work-link"
              data-tool-idx={id}
              onClick={() => open(id)}
            >
              <Icon aria-hidden="true" />
              <span>
                {label}
                <small>{detail}</small>
              </span>
              <ChevronRight aria-hidden="true" />
            </button>
          );
        })}
      </section>
    );
  }
  const results = tools.filter((i) => {
    const text =
      `${entries[i][0]} ${entries[i][1]} ${aliases[i] || ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return (
    <div className="work-index">
      <label className="ios-search">
        <Search size={18} />
        <input
          type="search"
          aria-label="Find a tool"
          placeholder="Search tools"
          value={query}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      {searching ? (
        section(`Found: ${results.length}`, results) || (
          <div className="ios-empty" role="status">
            <h3>Nothing found</h3>
            <button className="ios-btn" onClick={() => change("")}>
              Reset search
            </button>
          </div>
        )
      ) : (
        <>
          {section("Recent", recent)}
          {groups.map(([name, ids]) =>
            section(
              name,
              ids.filter((i) => !recent.includes(i)),
            ),
          )}
        </>
      )}
    </div>
  );
}

function Tools({ id, insert }: { id: string; insert: (s: string) => void }) {
  const [attempt, retry] = useState(0);
  const [data, set] = useState<{
    remote: boolean;
    sources: string[];
    log: { name: string; prompt: string; ok: boolean }[];
  } | null>();
  useEffect(() => {
    const request = new AbortController();
    set(undefined);
    fetch("/api/tool-log?chat_id=" + encodeURIComponent(id), {
      signal: request.signal,
    })
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((value) => {
        if (!request.signal.aborted) set(value);
      })
      .catch(() => {
        if (!request.signal.aborted) set(null);
      });
    return () => request.abort();
  }, [id, attempt]);
  return (
    <div className="stForm">
      <h3>Insert a command into the chat</h3>
      <button onClick={() => insert("/tools ")}>
        /tools · computation, time, and statistics
      </button>
      <button disabled={!data?.remote} onClick={() => insert("/mcp ")}>
        /mcp · {data && !data.remote ? "not configured" : "external tools"}
      </button>
      <small>
        When MCP is called, arguments may contain chat and context data. They
        are passed to the configured external server.
      </small>
      {data === undefined ? (
        <p role="status">Loading log…</p>
      ) : !data ? (
        <div role="alert">
          Failed to load the log and sources.{" "}
          <button onClick={() => retry(attempt + 1)}>Retry</button>
        </div>
      ) : (
        <>
          <h3>Server sources</h3>
          {data.sources?.length ? (
            data.sources.map((s) => (
              <button key={s} onClick={() => insert("/read " + s + " ")}>
                {s}
              </button>
            ))
          ) : (
            <p>No sources configured.</p>
          )}
          <h3>Call log</h3>
          {data.log?.length ? (
            <div className="ios-list">
              {data.log.slice(0, 20).map((item, i) => (
                <div key={i} className="ios-row">
                  <span className="ios-row-body">
                    {item.name}
                    <small>{item.prompt.slice(0, 80)}</small>
                  </span>
                  <span className={item.ok ? "ios-badge" : "ios-badge red"}>
                    {item.ok ? "OK" : "Error"}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p>No calls yet.</p>
          )}
        </>
      )}
    </div>
  );
}

type Props = {
  initialPage?: number;
  directFrom?: "settings" | "chat";
  missionSeed?: string;
  missionCreated?: () => void;
  chatId: string;
  title: string;
  instructions: string;
  memory: boolean;
  history: boolean;
  close: () => void;
  onBackToOrigin?: () => void;
  onSelect: (id: string) => void;
  onInsert: (s: string) => void;
};

export default function Studio({
  initialPage = -1,
  directFrom,
  missionSeed,
  missionCreated,
  chatId: id,
  title,
  instructions,
  memory,
  history,
  close,
  onBackToOrigin,
  onSelect,
  onInsert,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [search, filter] = useState("");
  const [error, fail] = useState("");
  const [waiting, wait] = useState(false);
  async function save(form: HTMLFormElement) {
    wait(true);
    fail("");
    try {
      const res = await fetch("/api/setup" + (id ? "/" + id : ""), {
        method: id ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...Object.fromEntries(new FormData(form)),
          use_memory: new FormData(form).has("use_memory"),
          use_history: new FormData(form).has("use_history"),
        }),
      });
      if (!res.ok) throw Error();
      onSelect(id || (await res.json()).chat_id);
    } catch {
      fail("Failed to save. Check field lengths and your connection.");
    } finally {
      wait(false);
    }
  }

  const setup = (
    <form
      className="stForm"
      onSubmit={(e) => {
        e.preventDefault();
        void save(e.currentTarget);
      }}
    >
      <h3>{id ? "Chat settings" : "Create a chat first"}</h3>
      <p>
        {id
          ? "Instructions apply on the next run, including scheduled jobs."
          : "Create an empty chat to configure it before the first model request."}
      </p>
      <label>
        Name
        <input
          name="title"
          maxLength={64}
          required
          defaultValue={title}
          placeholder="For example, Daily reports"
        />
      </label>
      <label>
        System instructions
        <textarea
          rows={6}
          name="instructions"
          defaultValue={instructions}
          maxLength={6000}
          placeholder="Write in English, show conclusions first…"
        />
      </label>
      <label className="profile-switch">
        <input name="use_memory" type="checkbox" defaultChecked={memory} />
        Use the memory and skills library
      </label>
      <label className="profile-switch">
        <input name="use_history" type="checkbox" defaultChecked={history} />
        Pass previous messages to the model
      </label>
      <small>
        Also applies to specialists. Does not delete history or disable
        selected document excerpts or system instructions.
      </small>
      {error && <div role="alert">{error}</div>}
      <button className="primary" disabled={waiting}>
        {id ? "Save" : "Create chat"}
      </button>
    </form>
  );

  const [stack, navigate] = useState([entries[initialPage] ? initialPage : -1]);
  const page = stack[stack.length - 1];
  const body = useRef<HTMLDivElement>(null);
  const scroll = useRef(new Map<number, number>());
  const parent = stack.at(-2);
  const heading = entries[page]?.[0] || "Tools";
  const leave = directFrom && onBackToOrigin ? onBackToOrigin : close;
  const previous =
    parent != null
      ? entries[parent]?.[0] || "Tools"
      : directFrom === "settings"
        ? "Settings"
        : directFrom === "chat"
          ? "Chat"
          : "Tools";
  function go(next: number) {
    if (!entries[next] || next === page) return;
    scroll.current.set(page, body.current?.scrollTop || 0);
    scroll.current.delete(next);
    navigate([...stack, next]);
  }
  function back() {
    if (parent != null) navigate(stack.slice(0, -1));
    else if (page >= 0 && !directFrom) navigate([-1]);
    else leave();
  }
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);
  useLayoutEffect(() => {
    if (tools.includes(page))
      recent = [page, ...recent.filter((i) => i !== page)].slice(0, 3);
    const node = body.current!;
    node.scrollTop = scroll.current.get(page) || 0;
    node.focus({ preventScroll: true });
  }, [page]);
  return (
    <dialog
      ref={dialog}
      className="work-desk"
      aria-label={heading}
      onClose={back}
      onCancel={(e) => {
        e.preventDefault();
        const layers = dialog.current?.querySelectorAll<HTMLElement>(
          ".ios-sheet-backdrop",
        );
        if (layers?.length) layers[layers.length - 1].click();
        else back();
      }}
    >
      <header className={page < 0 ? "work-top index" : "work-top"}>
        {page >= 0 && (
          <button
            data-testid="studio-back-btn"
            aria-label="Back"
            title={previous}
            onClick={back}
          >
            <ChevronLeft />
          </button>
        )}
        <div>
          <h1>{heading}</h1>
          {page >= 0 && <small>{title || "New chat"}</small>}
        </div>
        <button aria-label="Close Studio" onClick={leave}>
          <X />
        </button>
      </header>
      <div ref={body} tabIndex={-1} className="work-scroll" key={page}>
        {page < 0 ? (
          <Directory query={search} change={filter} open={go} />
        ) : (
          <div className="work-page">
            <Suspense fallback={<p role="status">Loading…</p>}>
              {!id &&
              [4, 6, 9, 10, 13, 14, 16, 17, 19, 20].includes(page)
                ? setup
                : [
                    setup,
                    <Library chatId={id} />,
                    <Teams chatId={id} />,
                    <Models chatId={id} />,
                    <Automations chatId={id} />,
                    <Spaces chatId={id} onSelect={onSelect} />,
                    <Notifications chatId={id} />,
                    <BrowserTools chatId={id} onInsert={onInsert} />,
                    <Tools id={id} insert={onInsert} />,
                    <Pilot chatId={id} onInsert={onInsert} />,
                    <Lab chatId={id} onInsert={onInsert} />,
                    <Transfer chatId={id} />,
                    <Devices />,
                    <Drive chatId={id} />,
                    <Ocr chatId={id} />,
                    <Monitor />,
                    <Inbox chatId={id} open={() => go(13)} />,
                    <Missions
                      chatId={id}
                      initial={missionSeed}
                      created={missionCreated}
                    />,
                    <Swarm chatId={id} />,
                    <Approvals chatId={id} />,
                    <Bundles chatId={id} />,
                    <Integrations chatId={id} go={go} />,
                  ][page]}
            </Suspense>
          </div>
        )}
      </div>
    </dialog>
  );
}
