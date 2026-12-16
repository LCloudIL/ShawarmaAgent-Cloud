import { lazy, Suspense, useEffect, useRef, useState } from "react";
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
import "./Studio.css";

const Missions = lazy(() => import("./Missions")),
  Swarm = lazy(() => import("./Swarm")),
  Approvals = lazy(() => import("./Approvals")),
  Bundles = lazy(() => import("./Bundles")),
  Integrations = lazy(() => import("./Integrations"));
const Ocr = lazy(() => import("./Ocr")),
  Drive = lazy(() => import("./Drive")),
  Monitor = lazy(() => import("./Monitor")),
  Inbox = lazy(() => import("./Inbox"));
const Pilot = lazy(() => import("./Pilot")),
  Lab = lazy(() => import("./Lab")),
  Transfer = lazy(() => import("./Transfer")),
  Devices = lazy(() => import("./Devices"));
const Library = lazy(() => import("./Library")),
  Teams = lazy(() => import("./Teams")),
  Models = lazy(() => import("./Models")),
  Automations = lazy(() => import("./Automations")),
  Spaces = lazy(() => import("./Spaces")),
  Notifications = lazy(() => import("./Notifications")),
  BrowserTools = lazy(() => import("./BrowserTools"));

// Stable index map for direct deep links (Settings -> page, CTA -> page 3, etc.)
const entries = [
  ["Chat profile", "Title and system instructions", Settings2, "#0088ff"],         // 0
  ["Memory and skills", "Facts about you and SKILL.md instructions", LibraryBig, "#ff8d28"],   // 1
  ["Agents", "Specialists and teams", Bot, "#6155f5"],                               // 2
  ["Models and spending", "Providers, keys, tokens and limits", SlidersHorizontal, "#0088ff"], // 3 (Settings)
  ["Automation", "Cron, time zones and chains", Network, "#34c759"],            // 4
  ["Spaces", "Files, search and conversation history", FolderOpen, "#00c3d0"],        // 5
  ["Notifications", "Web Push and Telegram", Bell, "#ff383c"],                           // 6 (Settings)
  ["Web pages", "Parsing text, HTML and links", Globe, "#0088ff"],                // 7
  ["Tools", "Calculations, time, statistics and MCP", Wrench, "#8e8e93"],         // 8
  ["Browser", "Live CDP browser, cookies and scenarios", MonitorPlay, "#0088ff"],         // 9
  ["Lab", "Linux, Python, Pandas and files", Terminal, "#34c759"],             // 10
  ["Data transfer", "Encrypted backups and restore", HardDrive, "#00c3d0"],  // 11 (Settings)
  ["Devices", "Active sessions and sign-out", ShieldCheck, "#34c759"],                 // 12 (Settings)
  ["Files", "Folders, versions, trash and exchange with Linux", FolderTree, "#ff8d28"],        // 13
  ["Recognition", "OCR for photos and PDF · RU, UK, EN", ScanText, "#6155f5"],             // 14
  ["Server status", "Queue, availability and storage", Activity, "#ff8d28"],    // 15 (Settings)
  ["Autopilot", "Processing documents in a folder without your phone", Workflow, "#00c3d0"],   // 16
  ["Missions", "Goal, plan, verification and report", ListChecks, "#0088ff"],                 // 17
  ["Sub-agents", "Parallel sessions and synthesis", Users, "#6155f5"],                   // 18
  ["Approvals", "Review text before sending to Telegram", BadgeCheck, "#34c759"], // 19
  ["Skill bundles", "SKILL.md, materials and versions", Package, "#ff8d28"],            // 20
  ["Integrations", "Services and connections", Plug, "#6155f5"],                          // 21 (Settings)
] as const;

// Grouped tool directory — zero duplication with Settings!
// System pages (3, 6, 11, 12, 15, 21) live exclusively in SettingsView.
const TOOL_GROUPS: { title: string; indices: number[] }[] = [
  { title: "Environment and files", indices: [9, 10, 13, 14, 7] },
  { title: "Automation and agents", indices: [17, 4, 16, 18, 2, 19] },
  { title: "Chat and knowledge", indices: [0, 1, 5, 20, 8] },
];

function Tools({ id, insert }: { id: string; insert: (s: string) => void }) {
  const [data, set] = useState<{
    remote: boolean;
    compute: boolean;
    sources: string[];
    log: { name: string; prompt: string; ok: boolean }[];
  }>();
  const [error, fail] = useState(false);
  useEffect(() => {
    fetch("/api/tool-log?chat_id=" + encodeURIComponent(id))
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then(set)
      .catch(() => fail(true));
  }, [id]);
  return (
    <div className="stForm">
      <p>
        In RC8/2.0 the AI itself calls Linux (Python/Shell/Node.js), files and MCP right
        in an ordinary chat. Here you can insert manual commands and view the call log.
      </p>
      <button onClick={() => insert("/tools ")}>
        Enable /tools · calculations, time and statistics
      </button>
      <button disabled={!data?.remote} onClick={() => insert("/mcp ")}>
        Enable /mcp · {data?.remote ? "external tools" : "not configured"}
      </button>
      <small>
        In MCP mode, arguments may contain data from the chat and context. They
        are passed to the configured external server.
      </small>
      <h3>Server sources</h3>
      {data?.sources?.length ? (
        data.sources.map((s) => (
          <button key={s} onClick={() => insert("/read " + s + " ")}>
            {s}
          </button>
        ))
      ) : (
        <p>{error ? "Failed to load sources." : "No sources configured."}</p>
      )}
      <h3>Call log</h3>
      {data?.log?.length ? (
        <div className="ios-list">
          {data.log.slice(0, 20).map((row, idx) => (
            <div key={idx} className="ios-row">
              <div className="ios-row-body">
                <span className="ios-row-title">{row.name}</span>
                <span className="ios-row-sub">{row.prompt.slice(0, 80)}</span>
              </div>
              <span className={"ios-badge " + (row.ok ? "green" : "red")}>
                {row.ok ? "OK" : "Error"}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p>No tool calls yet.</p>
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
  const [page, go] = useState(initialPage);
  const [search, filter] = useState("");
  const [error, fail] = useState("");
  const [waiting, wait] = useState(false);
  const isDirectSettings = directFrom === "settings" && initialPage >= 0 && page === initialPage;

  useEffect(() => {
    const d = dialog.current!;
    d.showModal();
    return () => d.close();
  }, []);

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
      <p>
        {id
          ? "Instructions apply on the next run, including scheduled jobs."
          : "Create an empty chat to configure it before the first model request."}
      </p>
      <label>
        Title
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
        selected document quotes or system instructions.
      </small>
      {error}
      <button className="primary" disabled={waiting}>
        {id ? "Save" : "Create chat"}
      </button>
    </form>
  );

  function handleBack() {
    if (isDirectSettings && onBackToOrigin) {
      onBackToOrigin();
      return;
    }
    go(-1);
  }

  const q = search.trim().toLowerCase();

  return (
    <dialog
      className="studio"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (isDirectSettings && onBackToOrigin) onBackToOrigin();
        else close();
      }}
      aria-label="Tools"
    >
      <div className="stHead">
        {page >= 0 && (
          <button
            className="stBackBtn"
            onClick={handleBack}
            aria-label="Back"
            data-testid="studio-back-btn"
          >
            <ChevronLeft />
            <span>{isDirectSettings ? "Settings" : "Tools"}</span>
          </button>
        )}
        <div>
          <strong>{page < 0 ? "Tools" : entries[page][0]}</strong>
          <small>{page < 0 ? "Agent workspace · no duplicated settings" : title || "New chat"}</small>
        </div>
        <button
          onClick={isDirectSettings && onBackToOrigin ? onBackToOrigin : close}
          aria-label="Close Studio"
        >
          <X />
        </button>
      </div>
      <div
        className={"stBody " + (page < 0 ? "sa-screen-enter" : "sa-push-enter")}
        key={page}
      >
        {page < 0 ? (
          <>
            <input
              type="search"
              className="stFind"
              placeholder="Find a tool: browser, Linux, OCR, missions…"
              aria-label="Search Tools"
              value={search}
              onChange={(e) => filter(e.target.value)}
            />
            {TOOL_GROUPS.map((grp) => {
              const items = grp.indices.filter((i) => {
                const [name, desc] = entries[i];
                return !q || (name + " " + desc).toLowerCase().includes(q);
              });
              if (!items.length) return null;
              return (
                <section key={grp.title} className="stGroup">
                  <div className="stGroupTitle">{grp.title}</div>
                  <div className="stGrid">
                    {items.map((i) => {
                      const [name, desc, Icon, color] = entries[i];
                      return (
                        <button key={i} onClick={() => go(i)} data-tool-idx={i}>
                          <span className="stIconBadge" style={{ background: color }}>
                            <Icon />
                          </span>
                          <span>
                            {name}
                            <small>{desc}</small>
                          </span>
                          <ChevronRight />
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </>
        ) : (
          <Suspense fallback="Loading…">
            {!id &&
            [2, 4, 6, 9, 10, 13, 14, 16, 17, 18, 19, 20].includes(page)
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
        )}
      </div>
    </dialog>
  );
}
