import "./base.css";
import { useLayoutEffect, memo } from "react";
import {
  Square,
  ChevronDown,
  Paperclip,
  SlidersHorizontal,
  FolderOpen,
  CheckCheck,
  Ellipsis,
} from "lucide-react";
import { Header, ChatList } from "./Chrome";
import { loadDrafts, saveDraft, type DraftSnapshot } from "./persistence";
import {
  useFrame,
  useLive,
  useWide,
  useReader,
  useSwipeNavigation,
} from "./navigation";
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

import Attachments, { type Piece } from "../Attachments";
import CyberAuth from "./CyberAuth";
import Watch from "../Watch";
import ExportReply from "../ExportReply";
import Studio from "./Studio";
import UnifiedModelPicker from "./ModelSheet";
import DefaultsSheet from "./DefaultsSheet";
import ContextIndicator from "./ContextSheet";
import PlatformSheet from "../PlatformSheet";
import { enqueue as enqueueOffline, flush as flushOffline } from "../offlineQueue";
import SettingsView, {
  type GlassMode,
  type MotionMode,
  type Rc6SheetKey,
  type ThemeMode,
} from "./SettingsView";
import { lockAxis, rubberOffset, shouldCommitSwipe } from "../native/gesture";
import { watchDocumentVisibility } from "../native/viewport";
import RichMarkdown from "../RichMarkdown";
import {
  ChatShareBar,
  MemoryRevokerBar,
  ThinkingBlock,
  ToolLiveBar,
  UserAskCard,
  type AskCardItem,
  type MemoryEventItem,
  type ToolEventItem,
} from "../ChatOverlays";
import VoiceMode from "./VoiceMode";
import McpHubSheet from "../McpHub";
import UsageStatsSheet from "../UsageStatsView";
import {
  BackupCenterSheet,
  EnvVarsSheet,
  HelperSheet,
  ModelGroupsSheet,
  PasskeysSheet,
  SessionContextSheet,
  SoulSettingsSheet,
} from "../Rc6SettingsSheets";
import { loginWithPasskey, passkeysSupported } from "../passkeyAuth";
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

import { api, message, Unauthorized } from "./data";
const Markdown = memo(RichMarkdown);
function Emblem() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className="d-mark">
      <path
        d="M6 19 12 7M11 25 21 6M20 25 26 13"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="3.1"
        fill="none"
      />
    </svg>
  );
}
function Panel({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dlg = ref.current!;
    dlg.showModal();
    return () => dlg.close();
  }, []);
  return (
    <dialog
      className="d-menu"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div>
        <div className="d-menu-title">
          <b>{title}</b>
          <button aria-label="Закрыть" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
const labels = {
  queued: "В очереди",
  running: "В работе",
  done: "Готово",
  failed: "Ошибка",
  cancelled: "Отменено",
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
  meta?: {
    fallback_used?: boolean;
    vision_rerouted?: boolean;
    model?: string;
    group_name?: string;
  };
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
    title: "Составить план",
    text: "Помоги составить план на неделю. Сначала спроси меня о целях и ограничениях.",
  },
  {
    icon: Lightbulb,
    title: "Найти идеи",
    text: "Предложи пять идей для нового проекта с учётом моих интересов. Начни с пары вопросов.",
  },
  {
    icon: FileText,
    title: "Написать текст",
    text: "Помоги написать короткое деловое письмо. Уточни, кому и о чём я хочу написать.",
  },
];
const date = (iso: string) =>
  new Date(iso).toLocaleString("ru-RU", {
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
      0: "Один раз",
      60: "Каждый час",
      1440: "Каждый день",
      10080: "Каждую неделю",
    }) as Record<number, string>
  )[n] || `Каждые ${n} мин.`;
function Clip({ value }: { value: string }) {
  const [text, set] = useState("");
  return (
    <button
      title="Скопировать ответ"
      aria-label="Скопировать ответ"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          set("Скопировано");
        } catch {
          set("Не удалось скопировать");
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
  const [defaultsOpen, setDefaultsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem("shawarma-theme");
      if (
        saved === "light" ||
        saved === "dark" ||
        saved === "oled" ||
        saved === "retrowave" ||
        saved === "system"
      )
        return saved;
    } catch {
      // ignore
    }
    return "system";
  });
  const [glassMode, setGlassMode] = useState<GlassMode>(() => {
    try {
      return localStorage.getItem("shawarma-glass") === "solid"
        ? "solid"
        : "glass";
    } catch {
      return "glass";
    }
  });
  const [motionMode, setMotionMode] = useState<MotionMode>(() => {
    try {
      return localStorage.getItem("shawarma-motion") === "reduced"
        ? "reduced"
        : "smooth";
    } catch {
      return "smooth";
    }
  });
  const [loginPassword, setLoginPassword] = useState("");
  const [loginCode, setLoginCode] = useState("");
  const [loginRemember, setLoginRemember] = useState(true);
  const [replyQuote, setReplyQuote] = useState<{
    owner: string;
    id: string;
    text: string;
  } | null>(null);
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
      if (owner.current === id) picture(canvas.toDataURL("image/jpeg", 0.9));
    } catch {
      warn("Не удалось открыть изображение. Выберите файл до 20 МБ.");
    }
  }
  const voice = useRef<any>(null);
  const [listening, listen] = useState(false);
  const Recognition =
    (window as any).SpeechRecognition ||
    (window as any).webkitSpeechRecognition;
  function dictate() {
    if (typeof Recognition !== "function") {
      warn("Диктовка не поддерживается этим браузером.");
      return;
    }
    if (voice.current) {
      voice.current.stop();
      return;
    }
    if (
      !confirm(
        "Распознавание речи может отправить звук голосовой службе браузера. Начать диктовку?",
      )
    )
      return;
    const v = new Recognition();
    voice.current = v;
    v.lang = "ru-RU";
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
      warn("Не удалось распознать речь. Проверьте разрешение на микрофон.");
    listen(true);
    v.start();
  }
  const [state, set] = useState<State | null>(null),
    [locked, lock] = useState(false),
    [busy, work] = useState(false);
  const [error, warn] = useState(""),
    [network, offline] = useState(""),
    [, open] = useState(false);
  const [id, select] = useState(""),
    [list, show] = useState(false),
    [studioOrigin, setStudioOrigin] = useState<"settings" | "chat" | undefined>(
      undefined,
    ),
    [returnToSettings, setReturnToSettings] = useState(false),
    [chatTools, setChatTools] = useState<{
      mode: "auto" | "off";
      compute: boolean;
      enabled: boolean;
    } | null>(null),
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

  const wide = useWide(),
    [collapsed, collapse] = useState(false),
    [inChat, enter] = useState(false);
  const [panel, display] = useState<
    "actions" | "add" | "export" | "image" | ""
  >("");
  const [image, view] = useState("");
  const owner = useRef(id);
  owner.current = id;
  const drafts = useRef<Map<string, DraftSnapshot>>(loadDrafts());
  const flushDraft = (
    key = id,
    value = { draft, replyQuote, later, when, interval },
  ) => {
    const safeQuote = value.replyQuote?.owner === key ? value.replyQuote : null;
    const snapshot = { ...value, replyQuote: safeQuote };
    drafts.current.set(key, snapshot);
    if (
      !saveDraft(
        typeof localStorage === "undefined" ? undefined : localStorage,
        key,
        snapshot,
      )
    )
      tell(
        "Черновик сохранён только в этой вкладке. Проверьте свободное место на устройстве.",
      );
  };
  useEffect(() => {
    flushDraft(id);
  }, [id, draft, replyQuote, later, when, interval]);
  useEffect(() => {
    const save = () => flushDraft();
    const pagehide = () => save();
    window.addEventListener("pagehide", pagehide);
    return () => window.removeEventListener("pagehide", pagehide);
  }, [id, draft, replyQuote, later, when, interval]);
  const visible = wide || inChat;
  useFrame(shellRef, !!state);
  useReader(
    scroll,
    list ? ":tasks" : id,
    !!state && visible,
    follow,
    setShowJumpDown,
    !!state,
  );
  useLayoutEffect(() => {
    const a = area.current;
    if (!a || !visible) return;
    a.style.height = "auto";
    a.style.height = a.scrollHeight + "px";
  }, [draft, visible, id, list, !!state]);
  function unpick() {
    setSelectMode(false);
    setPickedIds([]);
    display("");
  }
  function clearEditor() {
    write("");
    picture("");
    changePieces([]);
    setReplyQuote(null);
    plan(false);
    time(localDate());
    cycle(0);
  }
  function toList() {
    if (list) {
      navigate();
      enter(false);
      return;
    }
    if (wide) {
      collapse((x) => !x);
      return;
    }
    enter(false);
  }
  function selectChat(
    next = "",
    tasks = false,
    planned = false,
    afterSend = false,
  ) {
    if (!afterSend && !list)
      drafts.current.set(id, {
        draft,
        photo,
        pieces,
        replyQuote,
        later,
        when,
        interval,
      });
    const stash = tasks ? undefined : drafts.current.get(next);
    voice.current?.abort();
    voice.current = null;
    listen(false);
    window.speechSynthesis?.cancel();
    display("");
    setModelPickerOpen(false);
    setStudio(false);
    setWatch("");
    seedMission("");
    if (next !== id) setChatTools(null);
    unpick();
    if (next !== id) {
      setAskCards([]);
      setMemEvents([]);
    }
    owner.current = next;
    select(next);
    show(tasks);
    enter(true);
    open(false);
    warn("");
    tell("");
    clearEditor();
    if (stash) {
      write(stash.draft);
      picture(stash.photo || "");
      changePieces(stash.pieces || []);
      setReplyQuote(stash.replyQuote);
      plan(stash.later);
      time(stash.when);
      cycle(stash.interval);
    }
    if (planned) {
      plan(true);
      setReplyQuote(null);
    }
  }
  const navigate = selectChat;
  function reset() {
    seq.current++;
    set(null);
    lock(true);
    offline("");
    navigate();
    enter(false);
    clearEditor();
    setReturnToSettings(false);
    setSettingsOpen(false);
    setRc6Sheet(null);
    setLoginPassword("");
    setLoginCode("");
    view("");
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
        if (owner.current !== id) return;
        drafts.current.delete("");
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
        "Разовые вложения доступны только в обычном чате. Для расписаний настройте фрагменты в Пространствах.",
      );
    if (photo && (later || draft.trim().startsWith("/")))
      return warn("Фото доступны только без команд и планирования.");
    if (
      /^\/(python|js|sh)(\s|$)/.test(draft.trim()) &&
      !confirm(
        "Запустить этот код в изолированной среде? Убедитесь, что код проверен и не содержит секретов.",
      )
    )
      return;
    if (later && draft.trim().startsWith("/guide "))
      return warn(
        "Для расписания используйте /browse: режим /guide требует вашего присутствия.",
      );
    if (later && !(+new Date(when) > Date.now()))
      return warn("Выберите время в будущем");
    if (active && !later) return;
    if (!navigator.onLine && !later && !photo && !pieces.length) {
      enqueueOffline({ chatId: id, text: draft.trim() });
      clearEditor();
      tell("Нет сети — сообщение в офлайн-очереди, отправится при подключении");
      return;
    }
    const finalPrompt =
      replyQuote && replyQuote.owner === id && !later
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

      drafts.current.delete(id);
      if (owner.current === id) {
        if (later) {
          navigate(chat_id, true, false, true);
          tell("Задание добавлено в расписание");
        } else if (chat_id === id) {
          clearEditor();
          follow.current = true;
          if (scroll.current)
            scroll.current.scrollTop = scroll.current.scrollHeight;
        } else navigate(chat_id, false, false, true);
      }
      await refresh();
    });
  }
  function remove(kind: "jobs" | "schedules", key: string) {
    if (kind === "schedules" && !confirm("Удалить это задание из расписания?"))
      return;
    void act(async () => {
      await api(kind + "/" + encodeURIComponent(key), "DELETE");
      await refresh();
    });
  }
  const chat = state?.chats.find((c) => c.id === id),
    jobs = state?.jobs.filter((j) => j.chat_id === id).reverse() || [];
  useEffect(() => {
    if (list || !chat?.id) {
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
  }, [chat?.id, list]);
  const active = jobs.find(
    (j) => j.status === "running" || j.status === "queued",
  )?.id;
  const [rc6Sheet, setRc6Sheet] = useState<Rc6SheetKey | null>(null);
  const [platformOpen, setPlatformOpen] = useState(false);
  // RC4: share target (?title=&text=&url=) lands in the composer draft.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const shared = [params.get("title"), params.get("text"), params.get("url")]
      .filter(Boolean).join("\n");
    if (shared) {
      write(shared.slice(0, 16000));
      history.replaceState(null, "", location.pathname);
    }
    const flushQueue = () =>
      void flushOffline(async (m) => {
        await api("jobs", "POST", {
          prompt: m.text, chat_id: m.chatId || undefined, client_key: m.clientKey,
        });
      }).then((r) => { if (r.sent) void refresh(); });
    flushQueue();
    addEventListener("online", flushQueue);
    return () => removeEventListener("online", flushQueue);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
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
    let alive = true;
    Promise.all([
      fetch(`/api/chats/${id}/ask-cards`).then((r) =>
        r.ok ? r.json() : { cards: [] },
      ),
      fetch(`/api/chats/${id}/memory-events`).then((r) =>
        r.ok ? r.json() : { events: [] },
      ),
    ])
      .then(([ac, me]) => {
        if (!alive) return;
        setAskCards(ac.cards || []);
        setMemEvents(me.events || []);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [id, locked, state?.jobs.length]);

  const partial = useLive(locked || list ? undefined : active, refresh);
  const dismiss = () => display("");

  const level = !state
    ? 0
    : (!wide && inChat ? 1 : 0) +
      (studio || settingsOpen || rc6Sheet || modelPickerOpen || watch ? 1 : 0) +
      (platformOpen || defaultsOpen ? 1 : 0) +
      (panel ? 1 : 0) +
      (selectMode ? 1 : 0);
  const closeTop = useRef(() => {});
  closeTop.current = () => {
    if (panel) dismiss();
    else if (platformOpen) closePlatform();
    else if (defaultsOpen) closeDefaults();
    else if (modelPickerOpen) setModelPickerOpen(false);
    else if (rc6Sheet) closeRc6Sheet();
    else if (settingsOpen) setSettingsOpen(false);
    else if (studio) setStudio(false);
    else if (watch) setWatch("");
    else if (selectMode) unpick();
    else if (list) toList();
    else if (!wide) enter(false);
  };
  useSwipeNavigation(shellRef, () => closeTop.current());
  useEffect(() => {
    const pop = () => {
      if (!closing.current) closeTop.current();
      closing.current = false;
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  const closing = useRef(false);
  useEffect(() => {
    try {
      const current = history.state?.designDepth || 0;
      if (level > current) {
        for (let n = current + 1; n <= level; n++)
          history.pushState({ designDepth: n }, "");
      } else if (level < current) {
        closing.current = true;
        history.go(level - current);
      }
    } catch {}
  }, [level]);
  function stop(job: string) {
    if (
      confirm("Остановить задание? Уже отправленный запрос может быть оплачен.")
    )
      remove("jobs", job);
  }
  function linux() {
    if (!chatTools || !id) return;
    dismiss();
    void act(async () => {
      const mode = chatTools.mode === "auto" ? "off" : "auto";
      await api("chat-tools", "PUT", { chat_id: id, mode });
      if (owner.current === id)
        setChatTools({ ...chatTools, mode, enabled: mode === "auto" });
    });
  }
  const alert = error ? (
    <div role="alert">
      {error}
      <button aria-label="Закрыть" onClick={() => warn("")}>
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
      <section className="d-load">
        <Emblem />
        {network ? (
          <>
            <p>{network}</p>
            <button onClick={() => void refresh()}>Повторить</button>
          </>
        ) : (
          <span role="status">Загрузка чатов…</span>
        )}
      </section>
    );
  }
  function closePlatform() {
    setPlatformOpen(false);
    if (returnToSettings) {
      setReturnToSettings(false);
      setSettingsOpen(true);
    }
  }
  function closeDefaults() {
    setDefaultsOpen(false);
    if (returnToSettings) {
      setReturnToSettings(false);
      setSettingsOpen(true);
    }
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

  const rows = state.chats.map((c) => {
    const j = state.jobs.find((item) => item.chat_id === c.id);
    return {
      id: c.id,
      title: c.title || "Без названия",
      busy: state.jobs.some(
        (item) =>
          item.chat_id === c.id && ["running", "queued"].includes(item.status),
      ),
      preview: (j?.result || j?.prompt || c.model || state.model || "")
        .replace(/\b(sk|pk|rk|api[_-]?key)[-_][A-Za-z0-9_-]{4,}/gi, "[redacted]")
        .replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer [redacted]")
        .replace(/[*#`|]/g, "")
        .replace(/\s+/g, " ")
        .slice(0, 110),
      time: j?.created_at
        ? new Date(j.created_at).toLocaleTimeString("ru-RU", {
            hour: "2-digit",
            minute: "2-digit",
          })
        : "",
    };
  });
  const title = chat?.title || "Новый чат";
  return (
    <div className="d-root" ref={shellRef} data-wide={wide && !collapsed}>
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
            enter(true);
            if (cid === id) {
              setStudio(false);
              setStudioOrigin(undefined);
            } else {
              navigate(cid);
            }
            void refresh();
          }}
          onInsert={(s) => {
            enter(true);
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
        createChat={async () => {
          // RC5: never create a chat silently from the model picker.
          // Without a chat the picker is not opened at all (header
          // routes to global defaults); this is a defensive guard.
          throw Error(
            "Сначала откройте чат: модель без чата задаётся в глобальных настройках по умолчанию.",
          );
        }}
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
      <PlatformSheet open={platformOpen} chatId={id} onClose={closePlatform} />
      <DefaultsSheet
        open={defaultsOpen}
        chatId={id}
        backLabel={settingsOpen || returnToSettings ? "Настройки" : "Чат"}
        onClose={closeDefaults}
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
          if (sheet === "defaults") {
            setDefaultsOpen(true);
            return;
          }
          setRc6Sheet(sheet);
        }}
        onOpenPlatform={() => {
          // Global platform settings, reachable without any chat;
          // chatId may be "" and PlatformSheet handles that.
          setSettingsOpen(false);
          setReturnToSettings(true);
          setPlatformOpen(true);
        }}
        onLogout={() =>
          confirm("Выйти из аккаунта?") &&
          void act(async () => {
            await api("logout", "POST");
            reset();
          })
        }
      />
      <McpHubSheet
        open={rc6Sheet === "mcp"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Настройки" : "Чат"}
        chatId={id}
      />
      <UsageStatsSheet
        open={rc6Sheet === "usage"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Настройки" : "Чат"}
      />
      <SoulSettingsSheet
        open={rc6Sheet === "soul"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Настройки" : "Чат"}
      />
      <EnvVarsSheet
        open={rc6Sheet === "env"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Настройки" : "Чат"}
      />
      <BackupCenterSheet
        open={rc6Sheet === "backups"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Настройки" : "Чат"}
      />
      <ModelGroupsSheet
        open={rc6Sheet === "groups"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Настройки" : "Чат"}
      />
      <HelperSheet
        open={rc6Sheet === "helper"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Настройки" : "Чат"}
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
        backLabel={returnToSettings ? "Настройки" : "Чат"}
        chatId={id}
      />
      <PasskeysSheet
        open={rc6Sheet === "passkeys"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Настройки" : "Чат"}
      />
      <VoiceMode
        open={rc6Sheet === "voice"}
        onClose={closeRc6Sheet}
        backLabel={returnToSettings ? "Настройки" : "Чат"}
        lastAssistantReply={jobs[jobs.length - 1]?.result || undefined}
        onTranscript={(txt) => {
          write(txt);
          setReturnToSettings(false);
          setRc6Sheet(null);
          area.current?.focus();
        }}
      />

      <div className="d-index" hidden={wide ? collapsed : visible}>
        <ChatList
          rows={rows}
          active={id}
          current={activeTab}
          choose={(next) => navigate(next)}
          create={() => navigate()}
          schedule={() => navigate("", true)}
          logout={() => {
            if (confirm("Выйти из аккаунта?"))
              void act(async () => {
                await api("logout", "POST");
                reset();
              });
          }}
          tab={(tab) => {
            if (tab === "chats") {
                        enter(false);
            }
            if (tab === "tools") openStudioTools();
            if (tab === "settings") setSettingsOpen(true);
          }}
        />
      </div>
      <main className="d-stage" hidden={!visible}>
        <Header
          title={title}
          model={
            state.provider_configured === false
              ? "Настроить модель"
              : chat?.model || state.model || "Выбрать модель"
          }
          mode={list ? "schedule" : selectMode ? "select" : "chat"}
          count={pickedIds.length}
          back={toList}
          pick={() =>
            state.provider_configured === false
              ? openStudioTools(3)
              : id
                ? setModelPickerOpen(true)
                : // No chat yet: model choice is a global default,
                  // not a reason to silently create a chat.
                  (setReturnToSettings(false), setDefaultsOpen(true))
          }
          more={() => display("actions")}
          cancel={unpick}
          share={() => {
            if (pickedIds.length) display("export");
          }}
          create={() => navigate("", false, true)}
          wide={wide && !list}
          collapsed={collapsed}
        />
        <div className="d-notices">
          {alert}
          {network && (
            <div role="alert">
              {network}
              <button aria-label="Повторить" onClick={() => void refresh()}>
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
              <span>{state.warnings[0]}</span>
              <button type="button" onClick={() => setStudio(15)}>
                Диагностика
              </button>
            </div>
          )}
        </div>
        <div className="d-thread" ref={scroll}>
          <div className="d-page" key={list ? "tasks" : id}>
            {list ? (
              <section className="d-tasks">
                {!state.schedules.length && (
                  <div className="d-empty">
                    <CalendarClock />
                    <h2>Нет заданий</h2>
                    <button onClick={() => navigate("", false, true)}>
                      Запланировать
                    </button>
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
                        aria-label="Удалить задание"
                        disabled={busy}
                        onClick={() => remove("schedules", s.id)}
                      >
                        <Trash2 />
                      </button>
                    </div>
                    <p>{s.prompt}</p>
                    <button onClick={() => navigate(s.chat_id)}>
                      Открыть чат
                      <ChevronRight />
                    </button>
                  </article>
                ))}
              </section>
            ) : !jobs.length ? (
              <div className="d-empty">
                <Emblem />
                <h1>{later ? "Что запланируем?" : "С чего начнём?"}</h1>
                {state.provider_configured === false ? (
                  <button
                    data-testid="setup-provider-cta"
                    onClick={() => openStudioTools(3)}
                  >
                    Настроить AI-провайдера <ChevronRight />
                  </button>
                ) : (
                  examples.map((x) => (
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
                  ))
                )}
              </div>
            ) : (
              jobs.map((j) => {
                const liveMatch = j.status === "running" && partial.id === j.id;
                const showThinking = liveMatch
                  ? partial.thinking
                  : j.thinking || "";
                const showTools = liveMatch
                  ? partial.tool_events
                  : j.tool_events || [];
                const jobCards = askCards.filter((c) => c.job_id === j.id);
                const jobMems = memEvents.filter((m) => m.job_id === j.id);
                return (
                  <article key={j.id} data-mid={j.id} className="d-turn">
                    <div
                      className="d-question"
                      onPointerDown={(e) => {
                        if (
                          !e.isPrimary ||
                          e.clientX < 25 ||
                          e.pointerType === "mouse"
                        )
                          return;
                        const target = e.target as HTMLElement | null;
                        if (
                          target?.closest(
                            "button, a, input, textarea, pre, code",
                          )
                        )
                          return;
                        const badge =
                          e.currentTarget.querySelector<HTMLElement>(
                            ".sa-swipe-reply-badge",
                          );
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
                          st.el.style.transition =
                            "transform 240ms cubic-bezier(0.22, 1.24, 0.36, 1)";
                          st.el.style.transform = "";
                          window.setTimeout(() => {
                            if (st.el) st.el.style.transition = "";
                          }, 260);
                        }
                        if (st.badge) {
                          st.badge.style.opacity = "0";
                          st.badge.style.transform = "scale(0.5)";
                        }
                        if (
                          st.axis === "reply" &&
                          shouldCommitSwipe(dx, v, false, 58)
                        ) {
                          setReplyQuote({
                            owner: id,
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
                      <div className="d-user">
                        {j.attached && (
                          <button
                            aria-label="Открыть фото"
                            onClick={() => {
                              view("/api/image/" + j.id);
                              display("image");
                            }}
                          >
                            <img
                              loading="lazy"
                              src={"/api/image/" + j.id}
                              alt="Фото к заданию"
                            />
                          </button>
                        )}
                        {j.documents?.map((name, n) => (
                          <small style={{ display: "block" }} key={n}>
                            {name}
                          </small>
                        ))}
                        {j.prompt
                          .replace(/^\/inbox /, "Автопилот · ")
                          .replace(/^\/mission /, "Миссия · ")
                          .replace(/^\/swarm /, "")}
                      </div>
                    </div>
                    <div className="d-author">
                      <Emblem />
                      ShawarmaAgent <time>{date(j.created_at)}</time>
                    </div>
                    {selectMode && (
                      <label className="d-pick">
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
                        Выбрать это сообщение
                      </label>
                    )}
                    {/^\/(guide|browse) /.test(j.prompt) && (
                      <button
                        className="watch-link"
                        onClick={() => setWatch(j.id)}
                      >
                        <PanelsTopLeft />
                        {["running", "queued"].includes(j.status)
                          ? "Смотреть браузер"
                          : "Снимки и журнал"}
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
                          ? "Миссии"
                          : j.prompt.startsWith("/swarm ")
                            ? "Субагенты"
                            : "Автопилот"}
                      </button>
                    )}
                    {j.status !== "done" && (
                      <div className="d-phase" role="status">
                        {j.status === "running" && (
                          <LoaderCircle className="spin" />
                        )}
                        {(liveMatch && partial.phase) ||
                          j.phase ||
                          labels[j.status]}
                        {active !== j.id &&
                          ["running", "queued"].includes(j.status) && (
                            <button onClick={() => stop(j.id)}>Отменить</button>
                          )}
                      </div>
                    )}
                    {j.meta?.fallback_used && (
                      <div className="rc6-fallback-badge">
                        Авто-фаллбэк · {j.meta.model}
                      </div>
                    )}
                    {j.meta?.vision_rerouted && (
                      <div className="rc6-fallback-badge">
                        Vision-резолвер · {j.meta.model}
                      </div>
                    )}
                    <ToolLiveBar events={showTools} />
                    <ThinkingBlock
                      thinking={showThinking}
                      running={liveMatch}
                    />
                    {liveMatch ? (
                      partial.text || j.result ? (
                        <Markdown content={partial.text || j.result || ""} />
                      ) : null
                    ) : (
                      j.result && <Markdown content={j.result} />
                    )}
                    {jobCards.map((card) => (
                      <UserAskCard
                        key={card.id}
                        card={card}
                        onAnswered={(ans) => {
                          if (owner.current !== id) return;
                          setAskCards((prev) =>
                            prev.map((x) =>
                              x.id === card.id
                                ? { ...x, answer: ans, status: "answered" }
                                : x,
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
                          prev.map((x) =>
                            x.id === evId ? { ...x, reverted: true } : x,
                          ),
                        )
                      }
                    />
                    <div className="d-actions">
                      {j.result && <Clip value={j.result} />}
                      <button
                        type="button"
                        title="Ответить с цитатой"
                        aria-label="Ответить с цитатой"
                        onClick={() => {
                          setReplyQuote({
                            owner: id,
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
                          title={chat?.title || "Ответ"}
                        />
                      )}
                      {j.result && "speechSynthesis" in window && (
                        <button
                          aria-label="Озвучить или остановить"
                          onClick={() => {
                            const s = window.speechSynthesis;
                            if (s.speaking) s.cancel();
                            else
                              s.speak(new SpeechSynthesisUtterance(j.result!));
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
                            Повторить
                          </button>
                        )}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </div>
        {!list && (
          <footer className="d-foot">
            {showJumpDown && (
              <button
                className="d-jump"
                aria-label="К новым сообщениям"
                onClick={() => {
                  follow.current = true;
                  if (scroll.current)
                    scroll.current.scrollTop = scroll.current.scrollHeight;
                }}
              >
                <ArrowDown />
              </button>
            )}
            {chatTools?.compute && chatTools.mode === "auto" && (
              <button className="d-auto" disabled={busy} onClick={linux}>
                <Terminal />
                Linux: Авто · Выключить
              </button>
            )}
            {listening && (
              <button className="d-auto" onClick={dictate}>
                Остановить диктовку
              </button>
            )}
            {!!id && (
              <ContextIndicator
                chatId={id}
                draft={draft}
                refreshKey={
                  state.jobs.filter(
                    (j) => j.chat_id === id && j.status === "done",
                  ).length +
                  ":" +
                  (chat?.model || state.model || "")
                }
                onOpenModel={() => setModelPickerOpen(true)}
                onOpenDefaults={() => {
                  setReturnToSettings(false);
                  setDefaultsOpen(true);
                }}
                onChanged={() => void refresh()}
              />
            )}
            <form onSubmit={send} className="d-composer">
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
                  <img src={photo} alt="Вложение" height="56" />
                  Удалить фото
                  <X />
                </button>
              )}
              {later && (
                <div className="timing">
                  <label>
                    По местному времени
                    <input
                      type="datetime-local"
                      required
                      value={when}
                      onChange={(e) => time(e.target.value)}
                    />
                  </label>
                  <label>
                    Повтор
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
                  <CornerUpLeft
                    size={14}
                    style={{ color: "var(--ios-blue)", flexShrink: 0 }}
                  />
                  <span className="sa-reply-bar-text">
                    <strong>Ответ:</strong>
                    {replyQuote.text}
                  </span>
                  <button
                    type="button"
                    aria-label="Убрать цитату"
                    onClick={() => setReplyQuote(null)}
                  >
                    <X size={14} />
                  </button>
                </div>
              )}
              {later && (
                <button type="button" onClick={() => plan(false)}>
                  Отменить планирование
                </button>
              )}
              <div className="d-input">
                <button
                  aria-label="Добавить"
                  type="button"
                  disabled={busy}
                  onClick={() => display("add")}
                >
                  <Plus />
                </button>
                <textarea
                  maxLength={16000}
                  aria-label="Задание"
                  readOnly={busy}
                  ref={area}
                  value={draft}
                  rows={1}
                  placeholder="Сообщение"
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

                {active ? (
                  <button
                    key="stop"
                    aria-label="Остановить"
                    disabled={busy}
                    type="button"
                    className="d-primary"
                    onClick={() => stop(active)}
                  >
                    <Square fill="currentColor" size={16} />
                  </button>
                ) : draft.trim() || later ? (
                  <button
                    key="send"
                    aria-label={later ? "Создать задание" : "Отправить"}
                    className="d-primary"
                    type="submit"
                    disabled={busy || !draft.trim()}
                  >
                    {busy ? (
                      <LoaderCircle className="spin" />
                    ) : later ? (
                      <Check />
                    ) : (
                      <ArrowUp />
                    )}
                  </button>
                ) : (
                  <button
                    key="voice"
                    className="d-primary"
                    type="button"
                    aria-label="Голосовой режим"
                    data-testid="composer-voice-btn"
                    onClick={() => openSheetFromChat("voice")}
                  >
                    <AudioWaveform />
                  </button>
                )}
              </div>
            </form>
          </footer>
        )}
      </main>
      {panel && (
        <Panel
          close={dismiss}
          title={
            panel === "actions"
              ? title
              : panel === "add"
                ? "Добавить"
                : panel === "image"
                  ? "Фото"
                  : "Экспорт"
          }
        >
          {panel === "actions" && (
            <>
              <button
                data-testid="header-tools"
                onClick={() => {
                  dismiss();
                  openStudioTools();
                }}
              >
                <SlidersHorizontal />
                Инструменты и настройки
              </button>
              {chatTools?.compute && chat && (
                <button
                  disabled={busy}
                  data-testid="chat-tools-toggle"
                  onClick={linux}
                >
                  <Terminal />
                  Linux{" "}
                  <small>{chatTools.mode === "auto" ? "Авто" : "Выкл"}</small>
                </button>
              )}
              <button
                onClick={() => {
                  dismiss();
                  openStudioTools();
                }}
              >
                <SlidersHorizontal />
                Инструменты чата
              </button>
              <button
                data-testid="header-platform-btn"
                onClick={() => {
                  dismiss();
                  setReturnToSettings(false);
                  setPlatformOpen(true);
                }}
              >
                <Terminal />
                Платформа: терминал, задачи, разрешения
              </button>
              <button
                data-testid="header-context-btn"
                onClick={() => {
                  dismiss();
                  openSheetFromChat("context");
                }}
              >
                <BookOpen />
                Навыки и память
              </button>
              {!!jobs.length && (
                <button
                  data-testid="header-select-btn"
                  onClick={() => {
                    dismiss();
                    setSelectMode(true);
                  }}
                >
                  <CheckSquare />
                  Выбрать сообщения
                </button>
              )}
            </>
          )}
          {panel === "export" && (
            <ChatShareBar
              selectedJobs={jobs.filter((x) => pickedIds.includes(x.id))}
              chatTitle={title}
              onClear={unpick}
            />
          )}
          {panel === "image" && <img src={image} alt="Вложение" />}
          {panel === "add" && (
            <>
              {!later && (
                <>
                  <button
                    onClick={() => {
                      dismiss();
                      photoInput.current?.click();
                    }}
                  >
                    <ImagePlus />
                    Прикрепить фото
                  </button>
                  <Attachments
                    chatId={id}
                    pieces={pieces}
                    change={changePieces}
                    created={(cid) => {
                      if (owner.current !== id) return;
                      drafts.current.delete("");
                      select(cid);
                      void refresh();
                    }}
                  />
                  <button
                    data-testid="composer-helper-btn"
                    onClick={() => {
                      dismiss();
                      openSheetFromChat("helper");
                    }}
                  >
                    <Wand2 />
                    Помощник по тексту
                  </button>
                  {draft.trim() &&
                    !photo &&
                    !pieces.length &&
                    draft.trim().length <= 4000 &&
                    !draft.trim().startsWith("/") && (
                      <button
                        onClick={() => {
                          dismiss();
                          startMission();
                        }}
                      >
                        <ListChecks />
                        Открыть как миссию
                      </button>
                    )}
                  {Recognition && (
                    <button
                      onClick={() => {
                        dismiss();
                        dictate();
                      }}
                    >
                      <Mic />
                      Диктовка
                    </button>
                  )}
                </>
              )}
              <button
                onClick={() => {
                  dismiss();
                  setReplyQuote(null);
                  plan(!later);
                  time(localDate());
                }}
              >
                <CalendarClock />
                {later ? "Отменить планирование" : "Запланировать"}
              </button>
            </>
          )}
        </Panel>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
if (import.meta.env.PROD && "serviceWorker" in navigator)
  navigator.serviceWorker.register("/sw.js").catch(console.error);
