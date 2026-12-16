import { useEffect, useState, useRef, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  ListChecks,
  ImagePlus,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  Check,
  ChevronRight,
  Clock,
  Copy,
  CornerUpLeft,
  FileText,
  Lightbulb,
  LoaderCircle,
  LogOut,
  Menu,
  MessageCircle,
  Plus,
  RefreshCw,
  Rows3,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import "./style.css";
import "./rc6.css";
import "./native/materials.css";
import Attachments, { type Piece } from "./Attachments";
import CyberAuth from "./CyberAuth";
import Watch from "./Watch";
import ExportReply from "./ExportReply";
import Studio from "./Studio";
import UnifiedModelPicker from "./UnifiedModelPicker";
import SettingsView, {
  type GlassMode,
  type MotionMode,
  type Rc6SheetKey,
  type ThemeMode,
} from "./SettingsView";
import { followViewport, watchDocumentVisibility } from "./native/viewport";
import { nearBottom } from "./native/anchor";
import { lockAxis, rubberOffset, shouldCommitSwipe } from "./native/gesture";
import RichMarkdown from "./RichMarkdown";
import {
  ChatShareBar,
  MemoryRevokerBar,
  ThinkingBlock,
  ToolLiveBar,
  UserAskCard,
  type AskCardItem,
  type MemoryEventItem,
  type ToolEventItem,
} from "./ChatOverlays";
import VoiceMode from "./VoiceMode";
import McpHubSheet from "./McpHub";
import UsageStatsSheet from "./UsageStatsView";
import {
  BackupCenterSheet,
  EnvVarsSheet,
  HelperSheet,
  ModelGroupsSheet,
  PasskeysSheet,
  SessionContextSheet,
  SoulSettingsSheet,
} from "./Rc6SettingsSheets";
import { loginWithPasskey, passkeysSupported } from "./passkeyAuth";
import { SearchBar, TabBar } from "./ui/components";
import { initLiquidRefraction } from "./ui/liquidRefraction";
import {
  PanelsTopLeft,
  Mic,
  Volume2,
  Settings,
  Wrench,
  Cpu,
  Fingerprint,
  Wand2,
  CheckSquare,
  AudioWaveform,
  BookOpen,
} from "lucide-react";

const labels = {
  queued: "Queued",
  running: "Running",
  done: "Done",
  failed: "Error",
  cancelled: "Cancelled",
};
type Job = {
  id: string;
  chat_id: string;
  prompt: string;
  status: keyof typeof labels;
  attached?: boolean;
  documents?: string[];
  phase?: string;
  result: string | null;
  thinking?: string;
  tool_events?: ToolEventItem[];
  meta?: { fallback_used?: boolean; vision_rerouted?: boolean; model?: string; group_name?: string };
  created_at: string;
};
type Schedule = {
  id: string;
  prompt: string;
  next_at: string;
  interval_minutes: number;
  chat_id: string;
};
type State = {
  model: string;
  provider_configured?: boolean;
  browser_enabled?: boolean;
  compute_enabled?: boolean;
  warnings?: string[];
  chats: {
    id: string;
    title: string;
    instructions: string;
    use_memory: boolean;
    use_history: boolean;
    model?: string;
  }[];
  jobs: Job[];
  schedules: Schedule[];
};
const examples = [
  {
    icon: Rows3,
    title: "Make a plan",
    text: "Help me make a plan for the week. First ask me about my goals and constraints.",
  },
  {
    icon: Lightbulb,
    title: "Find ideas",
    text: "Suggest five ideas for a new project based on my interests. Start with a couple of questions.",
  },
  {
    icon: FileText,
    title: "Write a text",
    text: "Help me write a short business email. Ask who it is for and what I want to write about.",
  },
];
const date = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const localDate = () => {
  const d = new Date(Date.now() + 3600000);
  return new Date(+d - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
};
const repeat = (n: number) =>
  (
    ({
      0: "Once",
      60: "Every hour",
      1440: "Every day",
      10080: "Every week",
    }) as Record<number, string>
  )[n] || `Every ${n} min.`;
class Unauthorized extends Error {}
async function api<T = void>(
  path: string,
  method = "GET",
  body?: object,
): Promise<T> {
  const r = await fetch("/api/" + path, {
    method,
    cache: "no-store",
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const data = await r.json().catch(() => null);
  if (r.status === 401)
    throw new Unauthorized(data?.detail || "Incorrect password");
  if (!r.ok) throw Error(data?.detail || `Server error (${r.status})`);
  if (
    (path === "state" ||
      (method === "POST" && ["jobs", "schedules"].includes(path))) &&
    !data
  )
    throw Error("No response from the server");
  return data;
}
const message = (e: unknown) =>
  e instanceof TypeError || e instanceof DOMException
    ? "Check your connection to the server"
    : e instanceof Error
      ? e.message
      : "Something went wrong";
function Brand() {
  return (
    <div className="brand">
      <img src="/wrap.png" alt="" />
      <span>
        Shawarma<b>Agent</b>
      </span>
    </div>
  );
}
function Clip({ value }: { value: string }) {
  const [text, set] = useState("");
  return (
    <button
      title="Copy response"
      aria-label="Copy response"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          set("Copied");
        } catch {
          set("Failed to copy");
        }
        setTimeout(() => set(""), 2000);
      }}
    >
      {text || <Copy />}
    </button>
  );
}
function App() {
  const [missionSeed, seedMission] = useState("");
  const [watch, setWatch] = useState("");
  const [studio, setStudio] = useState<boolean | number>(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [chatQuery, setChatQuery] = useState("");
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem("shawarma-theme");
      if (saved === "light" || saved === "dark" || saved === "oled" || saved === "retrowave" || saved === "system")
        return saved;
    } catch {
      // ignore
    }
    return "system";
  });
  const [glassMode, setGlassMode] = useState<GlassMode>(() => {
    try {
      return localStorage.getItem("shawarma-glass") === "solid" ? "solid" : "glass";
    } catch {
      return "glass";
    }
  });
  const [motionMode, setMotionMode] = useState<MotionMode>(() => {
    try {
      return localStorage.getItem("shawarma-motion") === "reduced" ? "reduced" : "smooth";
    } catch {
      return "smooth";
    }
  });
  const [loginPassword, setLoginPassword] = useState("");
  const [loginCode, setLoginCode] = useState("");
  const [loginRemember, setLoginRemember] = useState(true);
  const [replyQuote, setReplyQuote] = useState<{ id: string; text: string } | null>(null);
  const [showJumpDown, setShowJumpDown] = useState(false);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const swipeState = useRef<{
    id: string;
    x0: number;
    y0: number;
    t0: number;
    xLast: number;
    tLast: number;
    axis: "pending" | "reply" | "native";
    el: HTMLElement | null;
    badge: HTMLElement | null;
  } | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    try {
      localStorage.setItem("shawarma-theme", theme);
    } catch {
      // ignore
    }
  }, [theme]);
  useEffect(() => watchDocumentVisibility(), []);
  useEffect(() => {
    const root = document.documentElement;
    if (glassMode === "solid") root.setAttribute("data-glass", "off");
    else root.removeAttribute("data-glass");
    try {
      localStorage.setItem("shawarma-glass", glassMode);
    } catch {
      // ignore
    }
  }, [glassMode]);
  useEffect(() => {
    const root = document.documentElement;
    if (motionMode === "reduced") root.setAttribute("data-motion", "reduced");
    else root.removeAttribute("data-motion");
    try {
      localStorage.setItem("shawarma-motion", motionMode);
    } catch {
      // ignore
    }
  }, [motionMode]);
  useEffect(() => {
    const stopVV = followViewport(shellRef.current);
    const vv = window.visualViewport;
    const syncLift = () => {
      if (!vv) return;
      const lift = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty("--kb-lift", `${lift}px`);
    };
    vv?.addEventListener("resize", syncLift);
    return () => {
      stopVV();
      vv?.removeEventListener("resize", syncLift);
    };
  }, []);
  const [pieces, changePieces] = useState<Piece[]>([]);
  const [photo, picture] = useState("");
  const photoInput = useRef<HTMLInputElement>(null);
  async function attach(file: File) {
    try {
      if (file.size > 20000000) throw Error();
      const im = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      const k = Math.min(1, 1600 / Math.max(im.width, im.height));
      canvas.width = im.width * k;
      canvas.height = im.height * k;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(im, 0, 0, canvas.width, canvas.height);
      im.close();
      picture(canvas.toDataURL("image/jpeg", 0.9));
    } catch {
      warn("Failed to open the image. Choose a file of up to 20 MB.");
    }
  }
  const voice = useRef<any>(null);
  const [listening, listen] = useState(false);
  const Recognition =
    (window as any).SpeechRecognition ||
    (window as any).webkitSpeechRecognition;
  function dictate() {
    if (voice.current) {
      voice.current.stop();
      return;
    }
    if (
      !confirm(
        "Speech recognition may send audio to the browser's voice service. Start dictation?",
      )
    )
      return;
    const v = new Recognition();
    voice.current = v;
    v.lang = "en-US";
    v.onresult = (e: any) => {
      if (voice.current === v)
        write((x) => (x + " " + e.results[0][0].transcript).trim());
    };
    v.onend = () => {
      if (voice.current === v) {
        listen(false);
        voice.current = null;
      }
    };
    v.onerror = () =>
      warn("Failed to recognize speech. Check the microphone permission.");
    listen(true);
    v.start();
  }
  const [state, set] = useState<State | null>(null),
    [locked, lock] = useState(false),
    [busy, work] = useState(false);
  const [error, warn] = useState(""),
    [network, offline] = useState(""),
    [menu, open] = useState(false);
  const [id, select] = useState(""),
    [list, show] = useState(false),
    [studioOrigin, setStudioOrigin] = useState<"settings" | "chat" | undefined>(undefined),
    [returnToSettings, setReturnToSettings] = useState(false),
    [chatTools, setChatTools] = useState<{ mode: "auto" | "off"; compute: boolean; enabled: boolean } | null>(null),
    [draft, write] = useState(""),
    [later, plan] = useState(false);
  const [when, time] = useState(localDate),
    [interval, cycle] = useState(0),
    [notice, tell] = useState("");
  const seq = useRef(0),
    polling = useRef(false),
    area = useRef<HTMLTextAreaElement>(null),
    scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true);
  function reset() {
    seq.current++;
    set(null);
    lock(true);
    offline("");
    warn("");
    navigate();
  }
  async function refresh() {
    const key = ++seq.current;
    polling.current = true;
    try {
      const next = await api<State>("state");
      if (key === seq.current) {
        set(next);
        offline("");
        lock(false);
      }
    } catch (e) {
      if (key === seq.current) {
        if (e instanceof Unauthorized) reset();
        else offline(message(e));
      }
    } finally {
      polling.current = false;
    }
  }
  useEffect(() => {
    if (locked) return;
    void refresh();
    const poll = () => {
      if (!document.hidden && !polling.current) void refresh();
    };
    const t = setInterval(poll, 3500);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [locked]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => tell(""), 4300);
    return () => clearTimeout(t);
  }, [notice]);
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") open(false);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, []);
  function navigate(chat = "", schedules = false, planned = false) {
    voice.current?.abort();
    voice.current = null;
    listen(false);
    window.speechSynthesis?.cancel();
    setStudio(false);
    picture("");
    setWatch("");
    seedMission("");
    changePieces([]);
    select(chat);
    show(schedules);
    open(false);
    write("");
    warn("");
    tell("");
    plan(planned);
    time(localDate());
    cycle(0);
    follow.current = true;
  }
  async function act(fn: () => Promise<void>) {
    if (busy) return;
    work(true);
    warn("");
    try {
      await fn();
    } catch (e) {
      if (e instanceof Unauthorized && !locked) reset();
      else warn(message(e));
    } finally {
      work(false);
    }
  }
  function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void act(async () => {
      await api("login", "POST", {
        password: loginPassword,
        code: loginCode,
        remember: loginRemember,
      });
      setLoginPassword("");
      setLoginCode("");
      lock(false);
    });
  }
  function startMission() {
    const copy = draft;
    if (
      busy ||
      !copy.trim() ||
      copy.trim().length > 4000 ||
      later ||
      pieces.length ||
      photo
    )
      return;
    void act(async () => {
      if (!id) {
        const result = await api<{ chat_id: string }>("setup", "POST", {
          title: copy.trim().slice(0, 60),
        });
        select(result.chat_id);
        void refresh();
      }
      seedMission(copy);
      setStudio(17);
    });
  }
  function send(e?: FormEvent) {
    e?.preventDefault();
    if (!draft.trim() || busy) return;
    if (pieces.length && (later || draft.trim().startsWith("/")))
      return warn(
        "One-off attachments are available only in a regular chat. For schedules, set up fragments in Spaces.",
      );
    if (photo && (later || draft.trim().startsWith("/")))
      return warn("Photos are available only without commands and scheduling.");
    if (
      /^\/(python|js|sh)(\s|$)/.test(draft.trim()) &&
      !confirm(
        "Run this code in the isolated environment? Make sure the code has been reviewed and contains no secrets.",
      )
    )
      return;
    if (later && draft.trim().startsWith("/guide "))
      return warn(
        "Use /browse for schedules: /guide mode requires your presence.",
      );
    if (later && !(+new Date(when) > Date.now()))
      return warn("Choose a time in the future");
    const finalPrompt = replyQuote
      ? `> ${replyQuote.text.replace(/\s+/g, " ").slice(0, 180)}\n\n${draft.trim()}`
      : draft.trim();
    void act(async () => {
      const { chat_id } = await api<{ chat_id: string }>(
        later ? "schedules" : "jobs",
        "POST",
        {
          prompt: finalPrompt,
          pieces: pieces.map(({ id, excerpt }) => ({ id, excerpt })),
          image: photo ? photo.split(",")[1] : undefined,
          chat_id: id || undefined,
          ...(later
            ? {
                next_at: new Date(when).toISOString(),
                interval_minutes: interval,
              }
            : {}),
        },
      );
      setReplyQuote(null);
      navigate(chat_id, later);
      if (later) tell("Task added to the schedule");
      follow.current = true;
      await refresh();
    });
  }
  function remove(kind: "jobs" | "schedules", key: string) {
    if (kind === "schedules" && !confirm("Delete this task from the schedule?"))
      return;
    void act(async () => {
      await api(kind + "/" + encodeURIComponent(key), "DELETE");
      await refresh();
    });
  }
  useEffect(() => {
    return initLiquidRefraction();
  }, [theme]);
  const chat = state?.chats.find((c) => c.id === id),
    jobs = state?.jobs.filter((j) => j.chat_id === id).reverse() || [];
  useEffect(() => {
    if (!chat?.id) {
      setChatTools(null);
      return;
    }
    let alive = true;
    fetch("/api/chat-tools?chat_id=" + encodeURIComponent(chat.id))
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (alive && d) setChatTools(d);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [chat?.id]);
  const pending =
    state?.jobs.filter((j) => ["queued", "running"].includes(j.status)) || [];
  useEffect(() => {
    const a = area.current;
    if (a) {
      a.style.height = "auto";
      a.style.height = a.scrollHeight + "px";
    }
  }, [draft, list, state !== null]);
  useEffect(() => {
    const s = scroll.current;
    if (s && follow.current && !list) s.scrollTop = s.scrollHeight;
  }, [state, id, list, later]);
  const active = jobs.find(
    (j) => j.status === "running" || j.status === "queued",
  )?.id;
  const [partial, stream] = useState<{
    id: string;
    text: string;
    thinking: string;
    tool_events: ToolEventItem[];
    phase: string;
  }>({ id: "", text: "", thinking: "", tool_events: [], phase: "" });
  const [rc6Sheet, setRc6Sheet] = useState<Rc6SheetKey | null>(null);
  const [askCards, setAskCards] = useState<AskCardItem[]>([]);
  const [memEvents, setMemEvents] = useState<MemoryEventItem[]>([]);
  const [selectMode, setSelectMode] = useState(false);
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [passkeyAvail, setPasskeyAvail] = useState(false);

  useEffect(() => {
    if (!locked || !passkeysSupported()) return;
    fetch("/api/auth/passkeys/available")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setPasskeyAvail(Boolean(d?.available)))
      .catch(() => {});
  }, [locked]);

  useEffect(() => {
    if (!id || locked) {
      setAskCards([]);
      setMemEvents([]);
      return;
    }
    Promise.all([
      fetch(`/api/chats/${id}/ask-cards`).then((r) => (r.ok ? r.json() : { cards: [] })),
      fetch(`/api/chats/${id}/memory-events`).then((r) => (r.ok ? r.json() : { events: [] })),
    ])
      .then(([ac, me]) => {
        setAskCards(ac.cards || []);
        setMemEvents(me.events || []);
      })
      .catch(() => {});
  }, [id, locked, state?.jobs.length]);

  useEffect(() => {
    if (!active || locked) return;
    const events = new EventSource("/api/live/" + active);
    events.onmessage = (e) => {
      const data = JSON.parse(e.data);
      stream({
        id: active,
        text: data.result || "",
        thinking: data.thinking || "",
        tool_events: Array.isArray(data.tool_events) ? data.tool_events : [],
        phase: data.phase || "",
      });
      if (!["running", "queued"].includes(data.status)) {
        events.close();
        void refresh();
      }
    };
    return () => events.close();
  }, [active, locked]);
  useEffect(() => {
    if (scroll.current && follow.current && !list)
      scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [partial]);
  const alert = error ? (
    <div role="alert">
      {error}
      <button aria-label="Close" onClick={() => warn("")}>
        <X />
      </button>
    </div>
  ) : null;
  if (!state) {
    if (locked) {
      return (
        <CyberAuth
          mode="login"
          password={loginPassword}
          setPassword={setLoginPassword}
          code={loginCode}
          setCode={setLoginCode}
          remember={loginRemember}
          setRemember={setLoginRemember}
          busy={busy}
          error={error}
          passkeyAvailable={passkeyAvail}
          onSubmit={login}
          onPasskey={() =>
            void act(async () => {
              await loginWithPasskey(true);
              await refresh();
            })
          }
        />
      );
    }
    return (
      <div className="cyber-auth-root">
        <div className="cyber-grid-floor" aria-hidden="true">
          <div className="cyber-grid-plane" />
        </div>
        <div className="cyber-aurora a1" aria-hidden="true" />
        <div className="cyber-aurora a2" aria-hidden="true" />
        <div className="cyber-card" style={{ textAlign: "center" }}>
          <div className="cyber-card-inner">
            <h1 className="cyber-title" style={{ marginBottom: 12 }}>
              ShawarmaAgentCLOUD
            </h1>
            {network ? (
              <>
                <p className="cyber-subtitle" style={{ margin: "0 auto 18px" }}>
                  {network}
                </p>
                <button
                  type="button"
                  className="cyber-submit-btn"
                  onClick={() => void refresh()}
                >
                  <RefreshCw size={17} />
                  <span>Retry connection</span>
                </button>
              </>
            ) : (
              <p
                className="cyber-subtitle"
                style={{
                  margin: "8px auto",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <LoaderCircle className="spin" size={18} />
                Initializing the node…
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }

  const AVATAR_GRADIENTS = [
    "linear-gradient(135deg, #2AABEE 0%, #007AFF 100%)",
    "linear-gradient(135deg, #34C759 0%, #1E9E45 100%)",
    "linear-gradient(135deg, #FF9F0A 0%, #FF6B00 100%)",
    "linear-gradient(135deg, #7D7AFF 0%, #5856D6 100%)",
    "linear-gradient(135deg, #FF5E8A 0%, #FF2D55 100%)",
    "linear-gradient(135deg, #32D2E0 0%, #0099B8 100%)",
  ];
  function avatarBg(seed: string) {
    let h = 0;
    for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
    return AVATAR_GRADIENTS[Math.abs(h) % AVATAR_GRADIENTS.length];
  }
  function avatarChars(title: string) {
    const words = (title || "C").trim().split(/\s+/).filter(Boolean);
    return ((words[0]?.[0] || "C") + (words[1]?.[0] || "")).toUpperCase();
  }
  function closeRc6Sheet() {
    setRc6Sheet(null);
    if (returnToSettings) {
      setReturnToSettings(false);
      setSettingsOpen(true);
    }
  }
  function openSheetFromChat(key: Rc6SheetKey) {
    setReturnToSettings(false);
    setRc6Sheet(key);
  }
  function openStudioTools(page: number | true = true) {
    setSettingsOpen(false);
    setStudioOrigin("chat");
    setStudio(page);
  }
  const activeTab: "chats" | "tools" | "settings" = settingsOpen
    ? "settings"
    : studio
      ? "tools"
      : "chats";
  function selectMainTab(tab: "chats" | "tools" | "settings") {
    if (tab === "chats") {
      setSettingsOpen(false);
      setStudio(false);
      setStudioOrigin(undefined);
      setReturnToSettings(false);
        if (window.innerWidth <= 820 && !menu && id) open(true);
    } else if (tab === "tools") {
      open(false);
      openStudioTools(true);
    } else if (tab === "settings") {
      open(false);
      setStudio(false);
      setStudioOrigin(undefined);
      setReturnToSettings(false);
      setSettingsOpen(true);
    }
  }

  return (
    <div className="shell" ref={shellRef}>
      {watch && (
        <Watch
          key={watch}
          id={watch}
          close={() => {
            setWatch("");
            void refresh();
          }}
        />
      )}
      {studio && (
        <Studio
          missionSeed={missionSeed}
          missionCreated={() => {
            write((old) => (old === missionSeed ? "" : old));
            seedMission("");
          }}
          initialPage={typeof studio === "number" ? studio : -1}
          directFrom={studioOrigin}
          chatId={id}
          title={chat?.title || ""}
          instructions={chat?.instructions || ""}
          memory={chat?.use_memory ?? true}
          history={chat?.use_history ?? true}
          onBackToOrigin={() => {
            seedMission("");
            const origin = studioOrigin;
            setStudio(false);
            setStudioOrigin(undefined);
            if (origin === "settings") setSettingsOpen(true);
            void refresh();
          }}
          close={() => {
            seedMission("");
            setStudio(false);
            setStudioOrigin(undefined);
            void refresh();
          }}
          onSelect={(cid) => {
            if (cid === id) {
              setStudio(false);
              setStudioOrigin(undefined);
            } else {
              navigate(cid);
            }
            void refresh();
          }}
          onInsert={(s) => {
            setStudio(false);
            setStudioOrigin(undefined);
                    show(false);
            write((old) => (s.startsWith("/") ? s + old : old + "\n" + s));
            area.current?.focus();
          }}
        />
      )}
      <UnifiedModelPicker
        open={modelPickerOpen}
        onClose={() => setModelPickerOpen(false)}
        chatId={id}
        currentModel={chat?.model || state.model}
        onChanged={() => void refresh()}
        onOpenSettings={() => {
          setModelPickerOpen(false);
          setStudioOrigin("chat");
          setStudio(3);
        }}
        onOpenGroups={() => {
          setModelPickerOpen(false);
          openSheetFromChat("groups");
        }}
      />
      <SettingsView
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        theme={theme}
        onTheme={setTheme}
        glassMode={glassMode}
        onGlassMode={setGlassMode}
        motionMode={motionMode}
        onMotionMode={setMotionMode}
        model={chat?.model || state.model}
        browserEnabled={state.browser_enabled}
        computeEnabled={state.compute_enabled}
        warnings={state.warnings}
        onOpenStudioPage={(page) => {
          setSettingsOpen(false);
          setStudioOrigin("settings");
          setStudio(page);
        }}
        onOpenSheet={(sheet) => {
          setSettingsOpen(false);
          setReturnToSettings(true);
          setRc6Sheet(sheet);
        }}
        onLogout={() =>
          void act(async () => {
            await api("logout", "POST");
            reset();
          })
        }
      />
      <McpHubSheet
        open={rc6Sheet === "mcp"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Settings" : "Chat"}
        chatId={id}
      />
      <UsageStatsSheet
        open={rc6Sheet === "usage"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Settings" : "Chat"}
      />
      <SoulSettingsSheet
        open={rc6Sheet === "soul"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Settings" : "Chat"}
      />
      <EnvVarsSheet
        open={rc6Sheet === "env"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Settings" : "Chat"}
      />
      <BackupCenterSheet
        open={rc6Sheet === "backups"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Settings" : "Chat"}
      />
      <ModelGroupsSheet
        open={rc6Sheet === "groups"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Settings" : "Chat"}
      />
      <HelperSheet
        open={rc6Sheet === "helper"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Settings" : "Chat"}
        chatId={id}
        draftText={draft}
        onApplyDraft={(t) => {
          write(t);
          setReturnToSettings(false);
          setRc6Sheet(null);
          area.current?.focus();
        }}
      />
      <SessionContextSheet
        open={rc6Sheet === "context"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Settings" : "Chat"}
        chatId={id}
      />
      <PasskeysSheet
        open={rc6Sheet === "passkeys"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Settings" : "Chat"}
      />
      <VoiceMode
        open={rc6Sheet === "voice"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Settings" : "Chat"}
        lastAssistantReply={jobs[jobs.length - 1]?.result || undefined}
        onTranscript={(txt) => {
          write(txt);
          setReturnToSettings(false);
          setRc6Sheet(null);
          area.current?.focus();
        }}
      />
      {menu && (
        <button
          aria-label="Close menu"
          className="shade"
          onClick={() => open(false)}
        />
      )}
      <aside className={menu ? "open" : ""}>
        <div className="tg-side-head">
          <Brand />
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <button
              className={"tg-icon-btn" + (list ? " active" : "")}
              title={`Schedule (${state.schedules.length})`}
              aria-label="Schedule"
              onClick={() => navigate("", true)}
            >
              <CalendarClock />
            </button>
            <button
              className="tg-compose-btn"
              title="New chat"
              aria-label="New chat"
              onClick={() => navigate()}
            >
              <Plus />
            </button>
            <button
              className="mobile tg-icon-btn"
              aria-label="Close menu"
              onClick={() => open(false)}
            >
              <X />
            </button>
          </div>
        </div>
        <div className="tg-side-search">
          <SearchBar
            value={chatQuery}
            onChange={setChatQuery}
            placeholder="Search chats…"
          />
        </div>
        <nav className="tg-chat-list" aria-label="Chat list">
          {state.chats.length === 0 && <p>Tap "+" to start a new conversation</p>}
          {state.chats
            .filter(
              (c) =>
                !chatQuery.trim() ||
                (c.title || "Untitled")
                  .toLowerCase()
                  .includes(chatQuery.trim().toLowerCase()),
            )
            .map((c) => {
              const lastJob = state.jobs.find((j) => j.chat_id === c.id);
              const isBusy = pending.some((j) => j.chat_id === c.id);
              const preview = isBusy
                ? "The agent is working…"
                : lastJob?.result
                  ? lastJob.result.replace(/\s+/g, " ").slice(0, 44)
                  : lastJob?.prompt
                    ? lastJob.prompt.replace(/\s+/g, " ").slice(0, 44)
                    : c.model || state.model;
              const ts = lastJob?.created_at
                ? new Date(lastJob.created_at).toLocaleTimeString("en-US", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "";
              return (
                <button
                  key={c.id}
                  className={
                    "tg-chat-row " + (!list && id === c.id ? "active" : "")
                  }
                  onClick={() => navigate(c.id)}
                >
                  <span className="tg-avatar" style={{ background: avatarBg(c.title || c.id) }}>
                    {avatarChars(c.title || "Chat")}
                  </span>
                  <span className="tg-chat-meta">
                    <span className="tg-chat-top">
                      <span className="tg-chat-name">{c.title || "Untitled"}</span>
                      {ts && <span className="tg-chat-time">{ts}</span>}
                    </span>
                    <span className="tg-chat-sub">{preview}</span>
                  </span>
                  {isBusy && <i className="tg-dot" />}
                </button>
              );
            })}
        </nav>
        {/* Unified 3-tab Liquid Glass Dock for Desktop/iPad with FLIP sliding pill */}
        <TabBar
          variant="dock"
          active={activeTab}
          tabs={[
            { id: "chats", label: "Chats", icon: <MessageCircle />, badge: pending.length || undefined },
            { id: "tools", label: "Tools", icon: <Wrench />, testId: "tab-tools" },
            { id: "settings", label: "Settings", icon: <Settings />, testId: "sidebar-settings" },
          ]}
          onSelect={selectMainTab}
        />
      </aside>
      <main>
        <div className="tg-header-wrap">
          <header className="line lg-glass">
            <button
              className="mobile tg-icon-btn"
              aria-label="Menu"
              onClick={() => open(true)}
            >
              <Menu />
            </button>
            <button
              type="button"
              className="tg-header-title"
              data-testid="header-model-picker"
              title="Choose a model"
              onClick={() => setModelPickerOpen(true)}
            >
              <span
                className="tg-avatar sm"
                style={{ background: avatarBg(chat?.title || "ShawarmaAgent") }}
              >
                {avatarChars(chat?.title || "SA")}
              </span>
              <span style={{ minWidth: 0 }}>
                <strong>
                  {list ? "Schedule" : chat?.title || "New chat"}
                </strong>
                <span className={"tg-header-sub" + (pending.length ? " live" : "")}>
                  {network
                      ? "No connection"
                      : pending.length
                        ? `Running: ${pending.length} · ${chat?.model || state.model}`
                        : `${chat?.model || state.model} · online`}
                </span>
              </span>
            </button>
            {chat && chatTools?.compute && (
              <button
                type="button"
                className="model-pill"
                data-testid="chat-tools-toggle"
                title={
                  chatTools.mode === "auto"
                    ? "Linux/Python in this chat is on (the AI runs code and commands itself). Tap to turn it off."
                    : "Linux/Python in this chat is off. Tap to enable autonomous execution."
                }
                onClick={async () => {
                  const nextMode = chatTools.mode === "auto" ? "off" : "auto";
                  const r = await fetch("/api/chat-tools", {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ chat_id: chat.id, mode: nextMode }),
                  });
                  if (r.ok) {
                    setChatTools((prev) =>
                      prev ? { ...prev, mode: nextMode, enabled: nextMode === "auto" } : prev,
                    );
                  }
                }}
                style={{
                  borderColor: chatTools.mode === "auto" ? "var(--ios-green)" : undefined,
                  opacity: chatTools.mode === "auto" ? 1 : 0.65,
                }}
              >
                <Terminal style={{ width: 14, height: 14 }} />
                <span>Linux {chatTools.mode === "auto" ? "Auto" : "Off"}</span>
              </button>
            )}
            {(
              <>
                <button
                  className="tg-icon-btn"
                  title="Skills and memory of this chat"
                  aria-label="Chat skills and memory"
                  onClick={() => openSheetFromChat("context")}
                  data-testid="header-context-btn"
                >
                  <BookOpen />
                </button>
                <button
                  className="tg-icon-btn"
                  title="Select messages to export"
                  aria-label="Select messages"
                  onClick={() => {
                    setSelectMode((v) => !v);
                    setPickedIds([]);
                  }}
                  data-testid="header-select-btn"
                >
                  <CheckSquare />
                </button>
                <button
                  className="tg-icon-btn"
                  title="Chat tools"
                  aria-label="Configure chat"
                  onClick={() => openStudioTools(true)}
                >
                  <PanelsTopLeft />
                </button>
              </>
            )}
          </header>
        </div>
        {network && (
          <div role="alert">
            {network}
            <button aria-label="Retry" onClick={() => void refresh()}>
              <RefreshCw />
            </button>
          </div>
        )}
        {notice && (
          <div className="notice" role="status">
            <Check />
            {notice}
          </div>
        )}
        {state.warnings && state.warnings.length > 0 && (
          <div className="warning-bar" role="status">
            <span>⚠️ {state.warnings[0]}</span>
            <button type="button" onClick={() => setStudio(15)}>
              Diagnostics
            </button>
          </div>
        )}
        <div
          className="scroll"
          ref={scroll}
          onScroll={(e) => {
            const s = e.currentTarget;
            const atBottom = nearBottom(s, 84);
            follow.current = atBottom;
            setShowJumpDown(!atBottom && s.scrollHeight - s.clientHeight > 220);
          }}
        >
          {list ? (
            <section className="wrap tasks">
              <div className="line">
                <h2>Tasks · {state.schedules.length}</h2>
                <button
                  className="primary"
                  onClick={() => navigate("", false, true)}
                >
                  <Plus />
                  Add
                </button>
              </div>
              {!state.schedules.length && (
                <div className="empty">
                  <CalendarClock />
                  <h2>No tasks yet</h2>
                  <p>
                    Set a start time and choose how often to repeat
                    the task.
                  </p>
                </div>
              )}
              {state.schedules.map((s) => (
                <article key={s.id}>
                  <div className="line">
                    <b>
                      <Clock />
                      {date(s.next_at)}
                    </b>
                    <small>{repeat(s.interval_minutes)}</small>
                    <button
                      aria-label="Delete task"
                      disabled={busy}
                      onClick={() => remove("schedules", s.id)}
                    >
                      <Trash2 />
                    </button>
                  </div>
                  <p>{s.prompt}</p>
                  <button onClick={() => navigate(s.chat_id)}>
                    Open chat
                    <ChevronRight />
                  </button>
                </article>
              ))}
            </section>
          ) : jobs.length === 0 ? (
            <section className="welcome wrap">
              <img alt="" src="/wrap.png" />
              <h1>{later ? "What shall we schedule?" : "What shall we wrap?"}</h1>
              <p>
                {later
                  ? "Describe the task and set a start time."
                  : "Give a task now or schedule it for later."}
              </p>
              {state.provider_configured === false && (
                <button
                  type="button"
                  className="primary"
                  data-testid="setup-provider-cta"
                  onClick={() => setStudio(3)}
                >
                  Set up an AI provider and key
                  <ChevronRight />
                </button>
              )}
              <div className="ideas">
                {examples.map((x) => (
                  <button
                    key={x.title}
                    onClick={() => {
                      write(x.text);
                      area.current?.focus();
                    }}
                  >
                    <x.icon />
                    {x.title}
                    <ChevronRight />
                  </button>
                ))}
              </div>
            </section>
          ) : (
            <section className="wrap history">
              {selectMode && (
                <ChatShareBar
                  selectedJobs={jobs.filter((x) => pickedIds.includes(x.id))}
                  chatTitle={chat?.title || "Chat"}
                  onClear={() => {
                    setSelectMode(false);
                    setPickedIds([]);
                  }}
                />
              )}
              {jobs.map((j) => {
                const liveMatch = j.status === "running" && partial.id === j.id;
                const showThinking = liveMatch ? partial.thinking : j.thinking || "";
                const showTools = liveMatch ? partial.tool_events : j.tool_events || [];
                const jobCards = askCards.filter((c) => c.job_id === j.id);
                const jobMems = memEvents.filter((m) => m.job_id === j.id);
                return (
                <div
                  key={j.id}
                  data-mid={j.id}
                  className="sa-swipe-msg sa-msg-pop"
                  onPointerDown={(e) => {
                    if (e.pointerType === "mouse" && e.button !== 0) return;
                    const target = e.target as HTMLElement | null;
                    if (target?.closest("button, a, input, textarea, pre, code")) return;
                    const badge = e.currentTarget.querySelector<HTMLElement>(".sa-swipe-reply-badge");
                    swipeState.current = {
                      id: j.id,
                      x0: e.clientX,
                      y0: e.clientY,
                      t0: performance.now(),
                      xLast: e.clientX,
                      tLast: performance.now(),
                      axis: "pending",
                      el: e.currentTarget,
                      badge,
                    };
                  }}
                  onPointerMove={(e) => {
                    const st = swipeState.current;
                    if (!st || st.id !== j.id) return;
                    const dx = e.clientX - st.x0;
                    const dy = e.clientY - st.y0;
                    if (st.axis === "pending") {
                      st.axis = lockAxis(dx, dy);
                      if (st.axis === "native") {
                        swipeState.current = null;
                        return;
                      }
                      if (st.axis === "reply") {
                        e.currentTarget.setPointerCapture?.(e.pointerId);
                      }
                    }
                    if (st.axis === "reply" && st.el) {
                      const shifted = rubberOffset(dx, 64);
                      st.el.style.transform = `translate3d(${shifted}px, 0, 0)`;
                      if (st.badge) {
                        const pct = Math.min(1, shifted / 56);
                        st.badge.style.opacity = String(pct);
                        st.badge.style.transform = `scale(${0.55 + pct * 0.45})`;
                      }
                      st.xLast = e.clientX;
                      st.tLast = performance.now();
                    }
                  }}
                  onPointerUp={(e) => {
                    const st = swipeState.current;
                    if (!st || st.id !== j.id) return;
                    swipeState.current = null;
                    const dx = e.clientX - st.x0;
                    const dt = Math.max(16, performance.now() - st.tLast);
                    const v = (e.clientX - st.xLast) / dt;
                    if (st.el) {
                      st.el.style.transition = "transform 240ms cubic-bezier(0.22, 1.24, 0.36, 1)";
                      st.el.style.transform = "";
                      window.setTimeout(() => {
                        if (st.el) st.el.style.transition = "";
                      }, 260);
                    }
                    if (st.badge) {
                      st.badge.style.opacity = "0";
                      st.badge.style.transform = "scale(0.5)";
                    }
                    if (st.axis === "reply" && shouldCommitSwipe(dx, v, false, 58)) {
                      setReplyQuote({
                        id: j.id,
                        text: (j.result || j.prompt).slice(0, 180),
                      });
                      area.current?.focus();
                    }
                  }}
                  onPointerCancel={() => {
                    const st = swipeState.current;
                    if (st?.el) st.el.style.transform = "";
                    if (st?.badge) {
                      st.badge.style.opacity = "0";
                      st.badge.style.transform = "scale(0.5)";
                    }
                    swipeState.current = null;
                  }}
                >
                  <span className="sa-swipe-reply-badge" aria-hidden="true">
                    <CornerUpLeft size={16} />
                  </span>
                  {selectMode && (
                    <label
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 12.5,
                        color: "var(--ios-accent)",
                        marginBottom: 4,
                        cursor: "pointer",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={pickedIds.includes(j.id)}
                        onChange={(e) =>
                          setPickedIds((prev) =>
                            e.target.checked
                              ? [...prev, j.id]
                              : prev.filter((x) => x !== j.id),
                          )
                        }
                      />
                      Select this message
                    </label>
                  )}
                  <div className="bubble">
                    {j.attached && (
                      <img
                        loading="lazy"
                        style={{
                          maxWidth: "100%",
                          maxHeight: 240,
                          display: "block",
                          borderRadius: 10,
                        }}
                        alt="Task photo"
                        src={"/api/image/" + j.id}
                      />
                    )}
                    {j.documents?.map((name, n) => (
                      <small style={{ display: "block" }} key={n}>
                        {name}
                      </small>
                    ))}
                    {j.prompt
                      .replace(/^\/inbox /, "Autopilot · ")
                      .replace(/^\/mission /, "Mission · ")
                      .replace(/^\/swarm /, "")}
                  </div>
                  <div className="meta">
                    <img src="/wrap.png" alt="" />
                    <strong>ShawarmaAgent</strong>
                    <small>{date(j.created_at)}</small>
                  </div>
                  {/^\/(guide|browse) /.test(j.prompt) && (
                    <button
                      className="watch-link"
                      onClick={() => setWatch(j.id)}
                    >
                      <PanelsTopLeft />
                      {["running", "queued"].includes(j.status)
                        ? "Watch browser"
                        : "Snapshots and log"}
                    </button>
                  )}
                  {/^\/(mission|swarm|inbox) /.test(j.prompt) && (
                    <button
                      className="watch-link"
                      onClick={() =>
                        setStudio(
                          j.prompt.startsWith("/mission ")
                            ? 17
                            : j.prompt.startsWith("/swarm ")
                              ? 18
                              : 16,
                        )
                      }
                    >
                      <PanelsTopLeft />
                      {j.prompt.startsWith("/mission ")
                        ? "Missions"
                        : j.prompt.startsWith("/swarm ")
                          ? "Sub-agents"
                          : "Autopilot"}
                    </button>
                  )}
                  <div className="status">
                    <span className={j.status}>
                      {j.status === "running" && (
                        <LoaderCircle className="spin" />
                      )}
                      {j.status === "running" && j.phase
                        ? j.phase
                        : labels[j.status]}
                    </span>
                    {["queued", "running"].includes(j.status) && (
                      <button
                        disabled={busy}
                        onClick={() => {
                          if (
                            j.status !== "running" ||
                            confirm(
                              "Cancel the task? A request already sent to the provider may be billed.",
                            )
                          )
                            remove("jobs", j.id);
                        }}
                      >
                        Cancel
                      </button>
                    )}
                    {j.result && <Clip value={j.result} />}
                    <button
                      type="button"
                      title="Reply with a quote"
                      aria-label="Reply with a quote"
                      onClick={() => {
                        setReplyQuote({
                          id: j.id,
                          text: (j.result || j.prompt).slice(0, 180),
                        });
                        area.current?.focus();
                      }}
                    >
                      <CornerUpLeft />
                    </button>
                    {j.result && j.status === "done" && (
                      <ExportReply
                        chatId={j.chat_id}
                        text={j.result}
                        title={chat?.title || "Response"}
                      />
                    )}
                    {j.result && "speechSynthesis" in window && (
                      <button
                        aria-label="Read aloud or stop"
                        onClick={() => {
                          const s = window.speechSynthesis;
                          if (s.speaking) s.cancel();
                          else s.speak(new SpeechSynthesisUtterance(j.result!));
                        }}
                      >
                        <Volume2 />
                      </button>
                    )}
                    {!/^\/(mission|swarm|inbox) /.test(j.prompt) &&
                      ["cancelled", "failed"].includes(j.status) && (
                        <button
                          onClick={() => {
                            write(j.prompt);
                            area.current?.focus();
                          }}
                        >
                          Retry
                        </button>
                      )}
                  </div>
                  {j.meta?.fallback_used && (
                    <div className="rc6-fallback-badge">
                      Auto-fallback · {j.meta.model}
                    </div>
                  )}
                  {j.meta?.vision_rerouted && (
                    <div className="rc6-fallback-badge">
                      Vision resolver · {j.meta.model}
                    </div>
                  )}
                  <ToolLiveBar events={showTools} />
                  <ThinkingBlock thinking={showThinking} running={liveMatch} />
                  {liveMatch ? (
                    partial.text ? <RichMarkdown content={partial.text} /> : null
                  ) : (
                    j.result && <RichMarkdown content={j.result} />
                  )}
                  {jobCards.map((card) => (
                    <UserAskCard
                      key={card.id}
                      card={card}
                      onAnswered={(ans) => {
                        setAskCards((prev) =>
                          prev.map((x) =>
                            x.id === card.id ? { ...x, answer: ans, status: "answered" } : x,
                          ),
                        );
                        write(ans);
                        area.current?.focus();
                      }}
                    />
                  ))}
                  <MemoryRevokerBar
                    events={jobMems}
                    onReverted={(evId) =>
                      setMemEvents((prev) =>
                        prev.map((x) => (x.id === evId ? { ...x, reverted: true } : x)),
                      )
                    }
                  />
                </div>
                );
              })}
            </section>
          )}
        </div>
        {showJumpDown && !list && (
          <button
            type="button"
            className="sa-jump-bottom"
            aria-label="Go to new messages"
            onClick={() => {
              if (scroll.current) {
                scroll.current.scrollTo({
                  top: scroll.current.scrollHeight,
                  behavior: "smooth",
                });
              }
              follow.current = true;
              setShowJumpDown(false);
            }}
          >
            <ArrowDown size={15} />
            <span>Down</span>
          </button>
        )}
        {alert}
        {!list && (
          <div className="wrap dock">
            {draft.length > 16000 && (
              <p>Shorten the request to 16,000 characters.</p>
            )}
            {!later &&
              !photo &&
              !pieces.length &&
              !!draft.trim() &&
              draft.trim().length <= 4000 &&
              !draft.trim().startsWith("/") && (
                <button
                  type="button"
                  className="launch-mission"
                  onClick={startMission}
                  disabled={busy}
                  aria-label="Open as a mission"
                >
                  <ListChecks />
                  Open as a mission <small>Linux · Browser</small>
                </button>
              )}
            <form className="composer lg-glass" onSubmit={send}>
              <input
                type="file"
                hidden
                ref={photoInput}
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void attach(f);
                  e.target.value = "";
                }}
              />
              {!!pieces.length && (
                <div className="attachlist">
                  {pieces.map((x) => (
                    <button
                      type="button"
                      key={x.id}
                      onClick={() =>
                        changePieces(pieces.filter((y) => y.id !== x.id))
                      }
                    >
                      {x.name} · {x.excerpt.length}
                      <X />
                    </button>
                  ))}
                </div>
              )}
              {photo && (
                <button type="button" onClick={() => picture("")}>
                  <img src={photo} alt="Attachment" height="56" />
                  Delete photo
                  <X />
                </button>
              )}
              {later && (
                <div className="timing">
                  <label>
                    Local time
                    <input
                      type="datetime-local"
                      required
                      value={when}
                      onChange={(e) => time(e.target.value)}
                    />
                  </label>
                  <label>
                    Repeat
                    <select
                      value={interval}
                      onChange={(e) => cycle(+e.target.value)}
                    >
                      {[0, 60, 1440, 10080].map((n) => (
                        <option key={n} value={n}>
                          {repeat(n)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}
              {replyQuote && (
                <div className="sa-reply-bar" data-testid="reply-quote-bar">
                  <CornerUpLeft size={14} style={{ color: "var(--ios-blue)", flexShrink: 0 }} />
                  <span className="sa-reply-bar-text">
                    <strong>Response:</strong>
                    {replyQuote.text}
                  </span>
                  <button
                    type="button"
                    aria-label="Remove quote"
                    onClick={() => setReplyQuote(null)}
                  >
                    <X size={14} />
                  </button>
                </div>
              )}
              <textarea
                maxLength={16000}
                aria-label="Task"
                ref={area}
                value={draft}
                rows={1}
                placeholder="Write a task…"
                onChange={(e) => write(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    matchMedia("(pointer:fine)").matches
                  ) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <div className="line">
                <button
                  type="button"
                  aria-pressed={later}
                  title={later ? "Cancel scheduling" : "Schedule"}
                  onClick={() => {
                    plan(!later);
                    warn("");
                    if (!later) time(localDate());
                  }}
                >
                  <CalendarClock />
                  <span className="schedule-label">
                    {later ? "Cancel scheduling" : "Schedule"}
                  </span>
                </button>
                {!later && (
                  <button
                    aria-label="Attach a photo"
                    type="button"
                    onClick={() => photoInput.current?.click()}
                  >
                    <ImagePlus />
                  </button>
                )}
                {!later && (
                  <Attachments
                    chatId={id}
                    pieces={pieces}
                    change={changePieces}
                    created={(cid) => {
                      select(cid);
                      void refresh();
                    }}
                  />
                )}
                {!later && (
                  <button
                    type="button"
                    aria-label="Helper text assistant"
                    title="Helper assistant and context compression"
                    onClick={() => openSheetFromChat("helper")}
                    data-testid="composer-helper-btn"
                  >
                    <Wand2 />
                  </button>
                )}
                {!later && (
                  <button
                    type="button"
                    aria-label="Voice mode"
                    title="Voice mode (ASR/TTS + VAD)"
                    onClick={() => openSheetFromChat("voice")}
                    data-testid="composer-voice-btn"
                  >
                    <AudioWaveform />
                  </button>
                )}
                {Recognition && (
                  <button
                    className="voice"
                    type="button"
                    aria-label="Dictation"
                    onClick={dictate}
                    aria-pressed={listening}
                  >
                    <Mic />
                  </button>
                )}
                <button
                  className="primary send"
                  disabled={busy || !draft.trim() || draft.length > 16000}
                  aria-label={later ? "Create task" : "Send"}
                >
                  <span
                    key={busy ? "busy" : later ? "later" : "send"}
                    className="sa-icon-morph"
                  >
                    {busy ? (
                      <LoaderCircle className="spin" />
                    ) : later ? (
                      <Check />
                    ) : (
                      <ArrowUp />
                    )}
                  </span>
                </button>
              </div>
            </form>
          </div>
        )}
      </main>
      <TabBar
        active={activeTab}
        tabs={[
          { id: "chats", label: "Chats", icon: <MessageCircle />, testId: "ios-tab-chats", badge: pending.length || undefined },
          { id: "tools", label: "Tools", icon: <Wrench />, testId: "ios-tab-tools" },
          { id: "settings", label: "Settings", icon: <Settings />, testId: "ios-tab-settings" },
        ]}
        onSelect={selectMainTab}
      />
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
if (import.meta.env.PROD && "serviceWorker" in navigator)
  navigator.serviceWorker.register("/sw.js").catch(console.error);
