import {
  type SyntheticEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  FileText,
  Globe,
  LockKeyhole,
  MonitorPlay,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Terminal,
  Trash2,
} from "lucide-react";
import Watch from "./Watch";
import "./Missions.css";

const labels = {
  planning: "Составляем план",
  review: "На проверке",
  running: "В работе",
  tool_review: "Нужно разрешение",
  tool_running: "Инструмент в работе",
  paused: "На паузе",
  failed: "Ошибка",
  done: "Готово",
  cancelled: "Остановлена",
};
const toolNames = { linux: "Linux", browser: "Публичный браузер" };
type Tool = keyof typeof toolNames;
type Capabilities = Record<Tool, boolean> & { hosts: string[] };
type Proposal = { id: string; expires_at: string } & (
  | {
      tool: "linux";
      language: "sh" | "python" | "js";
      code: string;
      inputs?: string[];
      outputs?: string[];
    }
  | {
      tool: "browser";
      url: string;
      steps?: { action: string; selector: string; value: string }[];
    }
);
type Run = { tool: Tool; id: string; step: number; status: string };
type Mission = {
  id: string;
  goal: string;
  status: keyof typeof labels;
  created_at: string;
  steps: string[];
  results: string[];
  calls: number;
  error: string;
  profile: string;
  output: string;
  revision: number;
  documents: string[];
  adjusted: boolean;
  tools: Tool[];
  proposal: Proposal | null;
  runs: Run[];
};
type Source = { id: string; name: string };
type State = {
  profile: string;
  files: Source[];
  missions: Mission[];
  capabilities: Capabilities;
};
type Draft = { revision: number; steps: string[]; feedback: string };
type Decision =
  | { action: "allow"; proposal_id: string; consent: true; guide?: boolean }
  | { action: "deny"; proposal_id: string };
type Action =
  "approve" | "pause" | "resume" | "cancel" | "retry" | "adjust" | Decision;
const terminal = (m: Mission) =>
  m.status === "done" || m.status === "cancelled";
const enc = encodeURIComponent;
const stamp = (s: string) =>
  new Date(s).toLocaleString("ru-RU", {
    dateStyle: "short",
    timeStyle: "short",
  });

type MissionProps = { chatId: string; initial?: string; created?: () => void };
export default function Missions({ chatId, initial, created }: MissionProps) {
  return chatId ? (
    <Panel key={chatId} chatId={chatId} initial={initial} created={created} />
  ) : (
    <p>Сначала создайте чат в Студии.</p>
  );
}

function Panel({ chatId, initial, created }: MissionProps) {
  const url = "/api/missions/" + enc(chatId);
  const [state, setState] = useState<State>();
  const [selected, select] = useState<string | undefined>(
    initial ? "" : undefined,
  );
  const [goal, setGoal] = useState(initial?.trim() || "");
  const [sources, setSources] = useState<Source[]>([]);
  const [tools, setTools] = useState<Tool[]>([]);
  const [consent, consentTo] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const reading = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const alert = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const refresh = useCallback(async () => {
    if (!mounted.current || reading.current) return;
    const controller = new AbortController();
    reading.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw Error();
      const data: State = await response.json();
      if (controller !== reading.current) return;
      setState(data);
      select(
        (prev) => prev ?? data.missions.find((m) => !terminal(m))?.id ?? "",
      );
      consentTo((prev) => (prev === data.profile ? prev : ""));
      setOffline(false);
    } catch {
      if (controller === reading.current) setOffline(true);
    } finally {
      window.clearTimeout(timeout);
      if (controller === reading.current) reading.current = null;
    }
  }, [url]);
  const live = state?.missions.some((m) =>
    ["planning", "running", "tool_review", "tool_running"].includes(m.status),
  );
  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
      reading.current?.abort();
      reading.current = null;
    };
  }, [refresh]);
  useEffect(() => {
    const poll = () => {
      if (!document.hidden && !sending.current) void refresh();
    };
    const timer = window.setInterval(poll, live ? 2000 : 10000);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [live, refresh]);
  useEffect(() => {
    if (error || offline) alert.current?.focus();
  }, [error, offline]);

  const m = state?.missions.find((item) => item.id === selected);
  const draft = m && drafts[m.id];
  const unavailable = tools.some((tool) => !state?.capabilities?.[tool]);
  const missing = sources.some(
    (f) => !state?.files.some((s) => s.id === f.id && s.name === f.name),
  );
  function edit(id: string, next?: Draft) {
    setDrafts((prev) => {
      const copy = { ...prev };
      if (next) copy[id] = next;
      else delete copy[id];
      return copy;
    });
  }
  async function post(action?: Action) {
    if (!state || sending.current || (action && !m)) return;
    const body =
      action && m
        ? {
            revision: m.revision,
            ...(typeof action === "string" ? { action } : action),
            steps: action === "approve" ? (draft?.steps ?? m.steps) : undefined,
            feedback: action === "adjust" ? draft?.feedback.trim() : undefined,
          }
        : {
            goal: goal.trim(),
            tools: state.capabilities ? tools : undefined,
            files: sources.map((s) => s.id),
            profile: state.profile,
            consent: true,
          };
    sending.current = true;
    reading.current?.abort();
    reading.current = null;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url + (action && m ? "/" + enc(m.id) : ""), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        const detail = typeof data?.detail === "string" ? data.detail : "";
        setError(
          response.status === 409
            ? `Конфликт версий. Проверьте состояние перед повтором. ${detail}`
            : detail || `Сервер отклонил запрос (${response.status}).`,
        );
        if (!action) consentTo("");
      } else if (action && m) {
        edit(m.id);
        bar.current?.scrollIntoView({ block: "nearest" });
      } else {
        const data = await response.json();
        if (!data.id) throw Error();
        select(data.id);
        if (initial) created?.();
        bar.current?.scrollIntoView({ block: "nearest" });
        setGoal("");
        setSources([]);
        setTools([]);
        consentTo("");
      }
    } catch {
      setError(
        "Не удалось подтвердить действие. Проверьте список миссий перед повтором.",
      );
    } finally {
      await refresh();
      sending.current = false;
      setBusy(false);
    }
  }
  function switchTo(id: string) {
    select(id);
    setError("");
  }
  function toggle(file: Source, checked: boolean) {
    consentTo("");
    setSources(
      checked ? [...sources, file] : sources.filter((s) => s.id !== file.id),
    );
  }
  return (
    <div className="msn" data-testid="missions">
      <div className="msnBar" ref={bar}>
        <select
          aria-label="Миссии"
          data-testid="mission-select"
          value={selected ?? ""}
          disabled={busy}
          onChange={(e) => switchTo(e.target.value)}
        >
          <option value="">Новая миссия</option>
          {selected && !m && (
            <option value={selected}>Миссия недоступна</option>
          )}
          {state?.missions.map((item) => (
            <option key={item.id} value={item.id}>
              {labels[item.status]} · {item.goal.slice(0, 70)} ·{" "}
              {stamp(item.created_at)}
            </option>
          ))}
        </select>
        {selected && (
          <button
            aria-label="Новая миссия"
            title="Новая миссия"
            disabled={busy}
            onClick={() => switchTo("")}
          >
            <Plus />
          </button>
        )}
        <button
          aria-label="Обновить миссии"
          title="Обновить миссии"
          disabled={busy}
          onClick={() => void refresh()}
        >
          <RefreshCw />
        </button>
      </div>
      {(error || offline) && (
        <div tabIndex={-1} role="alert" ref={alert}>
          {error}{" "}
          {offline &&
            "Нет связи с сервером. Данные могут быть устаревшими. Нажмите «Обновить миссии»."}
        </div>
      )}
      {!state ? (
        !offline && <p>Загрузка миссий…</p>
      ) : selected ? (
        m ? (
          <MissionView
            key={m.id}
            mission={m}
            chatId={chatId}
            files={state.files}
            capabilities={state.capabilities}
            offline={offline}
            draft={draft}
            edit={(next) => edit(m.id, next)}
            busy={busy}
            post={post}
          />
        ) : (
          <p>
            {busy
              ? "Загрузка миссии…"
              : "Миссии нет в списке. Обновите данные или выберите другую миссию."}
          </p>
        )
      ) : (
        <fieldset disabled={busy}>
          <label className="msnGoal">
            Цель миссии
            <textarea
              rows={3}
              maxLength={4000}
              data-testid="mission-goal"
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="Например, сравни предложения и составь таблицу с рекомендациями"
            />
          </label>
          <div className="msnLine">
            <small>
              {tools.length
                ? "Инструменты по запросу"
                : "Только текст, без инструментов"}
            </small>
            <small>{goal.length} / 4000</small>
          </div>
          <div className="msnCard">
            <div className="msnLine">
              <span>
                <FileText /> Документы · только чтение
              </span>
              <b>{sources.length} / 3</b>
            </div>
            {state.files.length ? (
              <div className="msnFiles">
                {state.files.map((file) => {
                  const checked = sources.some(
                    (f) => f.id === file.id && f.name === file.name,
                  );
                  return (
                    <label key={file.id}>
                      <input
                        type="checkbox"
                        data-testid="mission-file"
                        checked={checked}
                        disabled={!checked && (sources.length >= 3 || missing)}
                        onChange={(e) => toggle(file, e.target.checked)}
                      />
                      {file.name}
                    </label>
                  );
                })}
              </div>
            ) : (
              <small>
                Можно без документов. Добавить их можно в разделе «Файлы».
              </small>
            )}
            {missing && (
              <button
                onClick={() => {
                  setSources([]);
                  consentTo("");
                }}
              >
                Список изменился. Сбросить выбор
              </button>
            )}
          </div>
          {state.capabilities && (
            <div
              className="msnCard"
              role="group"
              aria-label="Инструменты миссии"
            >
              <div className="msnLine">
                <strong>Инструменты</strong>
                <small>Необязательно</small>
              </div>
              <div className="msnOptions">
                {(["linux", "browser"] as const).map((tool) => {
                  const checked = tools.includes(tool);
                  const enabled = state.capabilities[tool];
                  return (
                    <label key={tool}>
                      <input
                        type="checkbox"
                        data-testid={
                          tool === "linux" ? "mission-linux" : "mission-browser"
                        }
                        checked={checked}
                        disabled={!enabled && !checked}
                        onChange={() => {
                          consentTo("");
                          setTools(
                            checked
                              ? tools.filter((t) => t !== tool)
                              : [...tools, tool],
                          );
                        }}
                      />
                      <span>
                        {tool === "linux" ? <Terminal /> : <Globe />}
                        {toolNames[tool]}
                      </span>
                      <small>
                        {!enabled
                          ? "Недоступно на сервере"
                          : tool === "linux"
                            ? "До 8 секунд, без сети и автосинхронизации."
                            : `Разрешённые сайты: ${state.capabilities.hosts.join(", ") || "нет"}.`}
                      </small>
                    </label>
                  );
                })}
              </div>
              {unavailable && (
                <p role="alert">Снимите отметку с недоступного инструмента.</p>
              )}
              <small>
                Модель сможет предложить действие. Каждый запуск вы
                подтверждаете отдельно.
              </small>
              {!!tools.length && <ToolLimits />}
            </div>
          )}
          <div className="msnCard msnBudget">
            <span>
              <LockKeyhole /> Закрепим модель: {state.profile || "не выбрана"}
            </span>
            <p>
              На миссию: 1 запрос на план, до 6 на шаги и максимум 1 на
              корректировку. <b>Всего до 10 запросов</b>, включая ручные
              повторы. Стоимость зависит от тарифа провайдера.
            </p>
            <small>
              С каждого документа берутся первые 8 000 знаков предпросмотра.
              Сначала появится план для проверки. После утверждения итог
              сохранится в «Файлах» как новый документ Markdown.
            </small>
          </div>
          <label className="msnConsent">
            <input
              data-testid="mission-consent"
              type="checkbox"
              checked={!!consent && consent === state.profile}
              disabled={!state.profile || missing}
              onChange={(e) => consentTo(e.target.checked ? state.profile : "")}
            />
            Разрешаю передать цель и текст выбранных документов модели и
            согласен на расходы в пределах лимита.
          </label>
          <button
            className="primary"
            data-testid="mission-launch"
            disabled={
              !goal.trim() ||
              !consent ||
              consent !== state.profile ||
              unavailable ||
              missing ||
              offline
            }
            onClick={() => void post()}
          >
            <Play />
            {busy ? "Отправляем…" : "Запустить миссию"}
          </button>
        </fieldset>
      )}
    </div>
  );
}

function ToolLimits() {
  return (
    <small>
      На шагах 1–5 можно запросить по одному инструменту. Последний шаг всегда
      подводит итог без инструментов.
    </small>
  );
}

function ProposalReview({
  proposal: p,
  capabilities,
  busy,
  offline,
  post,
}: {
  proposal: Proposal;
  capabilities: Capabilities;
  busy: boolean;
  offline: boolean;
  post: (decision: Decision) => Promise<void>;
}) {
  const [consent, setConsent] = useState(false);
  const [guide, setGuide] = useState(false);
  const browser = p.tool === "browser";
  const expiry = Date.parse(p.expires_at);
  const expired = !(expiry > Date.now());
  const enabled = capabilities[p.tool];
  const canAllow = consent && !offline && enabled && !expired;
  function decide(allow: boolean) {
    if (busy || (allow && (!canAllow || Date.now() >= expiry))) return;
    setConsent(false);
    setGuide(false);
    void post(
      allow
        ? {
            action: "allow",
            proposal_id: p.id,
            consent: true,
            ...(browser ? { guide } : {}),
          }
        : { action: "deny", proposal_id: p.id },
    );
  }
  return (
    <section className="msnCard msnProposal" aria-label="Проверка действия">
      <div className="msnLine">
        <span>
          {browser ? <Globe /> : <Terminal />} {toolNames[p.tool]}
        </span>
        <time dateTime={p.expires_at}>
          {expired
            ? "Срок истёк"
            : `До ${new Date(expiry).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "medium" })}`}
        </time>
      </div>
      {browser ? (
        <>
          <small>Начальный URL</small>
          <code dir="ltr">{p.url}</code>
          <small>
            Разрешённые сайты: {capabilities.hosts.join(", ") || "нет"}
          </small>
          {p.steps?.length ? (
            <ol className="msnBrowserSteps" aria-label="Действия по порядку">
              {p.steps.map(({ action, selector, value }, index) => (
                <li key={index}>
                  <code dir="ltr">{action}</code>
                  <div>
                    <small>Селектор: </small>
                    <code dir="ltr">{selector || '""'}</code>
                  </div>
                  <div>
                    <small>Значение: </small>
                    <code dir="ltr">{value || '""'}</code>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <small>Только открытие страницы.</small>
          )}
          <p>
            Проверьте адрес и каждое действие. Сайт увидит запросы. Не
            передавайте пароли, личные или платёжные данные.
          </p>
        </>
      ) : (
        <>
          <small>Код · {p.language} · до 8 секунд без сети</small>
          <pre dir="ltr" tabIndex={0} aria-label="Предложенный код">
            {p.code}
          </pre>
          <div>
            <small>Входные файлы: </small>
            <code dir="ltr">{p.inputs?.join(", ") || "нет"}</code>
          </div>
          <div>
            <small>Выходные файлы: </small>
            <code dir="ltr">{p.outputs?.join(", ") || "нет"}</code>
          </div>
          <p>
            Проверьте код и имена файлов. Linux получит только перечисленные
            копии для чтения, а не весь диск. doc1.txt, doc2.txt… содержат
            первые 8 000 знаков выбранных документов, step1.txt, step2.txt… —
            первые 6 000 знаков предыдущих результатов. Автосинхронизация
            выключена.
          </p>
        </>
      )}
      <strong>
        При следующем запросе модель получит первые 6 000 знаков вывода.
      </strong>
      {!enabled && <small>Инструмент сейчас недоступен.</small>}
      <fieldset disabled={busy}>
        {browser && (
          <label className="msnConsent">
            <input
              type="checkbox"
              data-testid="mission-guide"
              checked={guide}
              disabled={!enabled || expired || offline}
              onChange={(e) => setGuide(e.target.checked)}
            />
            Начать с паузы. Откройте «Смотреть браузер» и верните управление
            агенту в течение 90 секунд.
          </label>
        )}
        <label className="msnConsent">
          <input
            type="checkbox"
            data-testid="mission-action-consent"
            checked={consent}
            disabled={!enabled || expired || offline}
            onChange={(e) => setConsent(e.target.checked)}
          />
          Действие проверено. Разрешаю один запуск и передачу вывода модели.
        </label>
        <div className="msnActions">
          <button
            className="primary"
            data-testid="mission-allow"
            disabled={!canAllow}
            onClick={() => decide(true)}
          >
            <Check /> Разрешить один раз
          </button>
          <button data-testid="mission-deny" onClick={() => decide(false)}>
            Отклонить
          </button>
        </div>
        <small>
          При отказе миссия встанет на паузу без запуска инструмента.
        </small>
      </fieldset>
    </section>
  );
}

const runLabels: Record<string, string> = {
  queued: "В очереди",
  running: "Выполняется",
  done: "Готово",
  failed: "Ошибка",
  cancelled: "Остановлен",
};
// React bubbles the nested dialog's cancel event through the portal to Studio.
const watchBoundary = { onCancel: (e: SyntheticEvent) => e.stopPropagation() };
function MissionRuns({ runs }: { runs: Run[] }) {
  const [watch, setWatch] = useState("");
  return (
    <section className="msnCard" aria-label="Запуски инструментов">
      <strong>Запуски инструментов</strong>
      {runs
        .slice()
        .reverse()
        .map((run) => (
          <div className="msnLine msnRun" key={run.id}>
            <div>
              <span>
                Шаг {run.step} · {toolNames[run.tool]}
              </span>
              <small>{runLabels[run.status] ?? run.status}</small>
            </div>
            {run.tool === "browser" && (
              <button
                className="msnWatch"
                data-testid="mission-watch"
                aria-haspopup="dialog"
                onClick={() => setWatch(run.id)}
              >
                <MonitorPlay /> Смотреть браузер
              </button>
            )}
          </div>
        ))}
      {runs.some((r) => r.tool === "linux") && (
        <small>
          Код, вывод и файлы Linux ищите в «Лаборатория → Журнал» этого чата.
          Автосинхронизация выключена.
        </small>
      )}
      {watch &&
        createPortal(
          <div {...watchBoundary}>
            <Watch id={watch} close={() => setWatch("")} />
          </div>,
          document.body,
        )}
    </section>
  );
}

function MissionView({
  mission: m,
  files,
  capabilities,
  offline,
  chatId,
  draft,
  edit,
  busy,
  post,
}: {
  mission: Mission;
  files: Source[];
  capabilities: Capabilities;
  offline: boolean;
  chatId: string;
  draft?: Draft;
  edit: (next?: Draft) => void;
  busy: boolean;
  post: (action: Action) => Promise<void>;
}) {
  const [stop, confirmStop] = useState(false);
  const { status, results, tools = [], runs = [], proposal } = m;
  const completed = results.length;
  const review = status === "review";
  const stale = !!draft && draft.revision !== m.revision;
  const steps = draft && !stale && review ? draft.steps : m.steps;
  const feedback = draft && !stale ? draft.feedback : "";
  const exhausted = m.calls >= 10;
  const invalid =
    steps.length <= completed ||
    steps.length > 6 ||
    steps.some((s) => !s.trim() || s.length > 800);
  const dirty =
    (review && steps.some((s, i) => s !== m.steps[i])) ||
    steps.length !== m.steps.length;
  const namedFiles = files.filter((f) => f.name === m.output);
  const output =
    files.find((f) => f.id === m.output) ??
    (namedFiles.length === 1 ? namedFiles[0] : undefined);
  const current = steps[completed];
  function change(next: string[], note = feedback) {
    edit({ revision: m.revision, steps: next, feedback: note });
  }
  function move(index: number, by: number) {
    const next = [...steps];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    change(next);
  }
  return (
    <div className="msnView" data-status={status}>
      <div className="msnLine">
        <b role="status" data-testid="mission-status">
          {labels[status]}
        </b>
        <small>{stamp(m.created_at)}</small>
      </div>
      <div className="msnTitle">{m.goal}</div>
      <div className="msnLine">
        <span>
          <LockKeyhole />
          {m.profile}
        </span>
        <small>Запросы: {m.calls} / 10</small>
      </div>
      {!!m.documents.length && (
        <small>
          Только чтение:{" "}
          {m.documents
            .map((d, i) => {
              const name = files.find((f) => f.id === d)?.name ?? d;
              return tools.includes("linux")
                ? `doc${i + 1}.txt — ${name}`
                : name;
            })
            .join(", ")}
        </small>
      )}
      {!!tools.length && (
        <small>По запросу: {tools.map((t) => toolNames[t]).join(", ")}</small>
      )}
      {steps.length > 0 && (
        <div className="msnProgress">
          <div className="msnLine">
            <span>{review ? "Проверьте план" : "Выполнено"}</span>
            <span>
              {completed} из {steps.length}
            </span>
          </div>
          <progress
            aria-label="Выполнено шагов"
            value={completed}
            max={steps.length}
          />
          {current &&
            [
              "paused",
              "running",
              "failed",
              "tool_review",
              "tool_running",
            ].includes(status) && (
              <p data-testid="mission-current">
                Шаг {completed + 1} · {current}
              </p>
            )}
        </div>
      )}
      {status === "planning" && (
        <p>Ждём план от модели. Шаги начнутся только после утверждения.</p>
      )}
      {m.error && <div role="alert">{m.error}</div>}
      {exhausted && !terminal(m) && <p>Все 10 запросов израсходованы.</p>}
      {m.output && (
        <div className="msnCard msnOutput" data-testid="mission-output">
          <span>
            <FileText />
            Сохранено в «Файлах»
          </span>
          {output ? (
            <a
              download
              href={`/api/spaces/chats/${enc(chatId)}/files/${enc(output.id)}?download=true`}
            >
              <Download />
              {output.name}
            </a>
          ) : (
            m.output
          )}
        </div>
      )}
      {stale && (
        <div className="msnCard" role="alert">
          Миссия изменилась. Ниже актуальный план. Скопируйте нужные правки
          перед сбросом.
          <details>
            <summary>Ваш черновик</summary>
            <div className="msnText">
              {draft.steps.join("\n\n")} {draft.feedback}
            </div>
          </details>
          <button disabled={busy} onClick={() => edit()}>
            Сбросить черновик
          </button>
        </div>
      )}
      {!terminal(m) && (
        <fieldset disabled={busy}>
          <div className="msnActions">
            {status === "running" && (
              <button
                className="primary"
                data-testid="mission-pause"
                onClick={() => void post("pause")}
              >
                <Pause />
                Пауза
              </button>
            )}
            {status === "paused" && (
              <button
                className="primary"
                data-testid="mission-resume"
                disabled={exhausted || stale}
                onClick={() => void post("resume")}
              >
                <Play />
                Продолжить
              </button>
            )}
            {status === "failed" && (
              <button
                className="primary"
                data-testid="mission-retry"
                disabled={exhausted || stale}
                onClick={() => void post("retry")}
              >
                <RotateCcw />
                Повторить
              </button>
            )}
            {!stop && (
              <button
                className="msnStop"
                data-testid="mission-cancel"
                onClick={() => confirmStop(true)}
              >
                <Square />
                Остановить
              </button>
            )}
          </div>
          {stop && (
            <div className="msnCard">
              Остановить миссию без возможности продолжить? Уже отправленные
              запросы могут быть платными.
              <div className="msnActions">
                <button
                  className="msnStop"
                  data-testid="mission-confirm"
                  onClick={() => {
                    confirmStop(false);
                    void post("cancel");
                  }}
                >
                  Да, остановить
                </button>
                <button onClick={() => confirmStop(false)}>Назад</button>
              </div>
            </div>
          )}
          {status === "running" && (
            <small>
              Пауза отменит ожидающий шаг или отбросит его ответ. Уже
              отправленный запрос может быть платным.
            </small>
          )}
          {status === "paused" && (
            <small>
              {tools.length
                ? "При продолжении модель получит новый запрос на незавершённый шаг. Запуск инструмента потребует нового разрешения."
                : "Продолжение повторно запустит незавершённый шаг."}
            </small>
          )}
          {status === "failed" && !!tools.length && (
            <small>
              Повтор шага — это новый запрос к модели. Инструмент повторно не
              запустится без отдельного разрешения.
            </small>
          )}
        </fieldset>
      )}
      {status === "tool_review" && proposal && (
        <ProposalReview
          key={`${m.revision}:${proposal.id}`}
          proposal={proposal}
          capabilities={capabilities}
          offline={offline}
          busy={busy || stop}
          post={post}
        />
      )}
      {!!runs.length && <MissionRuns runs={runs} />}
      {review && (
        <p>
          Отредактируйте план вручную. Последний шаг должен подготовить итоговый
          документ.
        </p>
      )}
      {review && !!tools.length && <ToolLimits />}
      <ol className="msnSteps" aria-label="Шаги миссии">
        {steps.map((step, i) => (
          <li
            key={i}
            data-phase={
              i < completed
                ? "done"
                : i === completed && !terminal(m)
                  ? "next"
                  : "pending"
            }
          >
            <span className="msnNum">{i < completed ? <Check /> : i + 1}</span>
            {review && i >= completed && !stale ? (
              <fieldset disabled={busy}>
                <textarea
                  aria-label={`Шаг ${i + 1}`}
                  data-testid="mission-step"
                  maxLength={800}
                  rows={3}
                  value={step}
                  onChange={(e) =>
                    change(steps.map((s, j) => (i === j ? e.target.value : s)))
                  }
                />
                <div className="msnLine">
                  <small>{step.length} / 800</small>
                  <div className="msnActions">
                    <button
                      aria-label={`Поднять шаг ${i + 1}`}
                      disabled={i === completed}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </button>
                    <button
                      aria-label={`Опустить шаг ${i + 1}`}
                      disabled={i === steps.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </button>
                    <button
                      aria-label={`Удалить шаг ${i + 1}`}
                      disabled={steps.length === completed + 1}
                      onClick={() => change(steps.filter((_, j) => i !== j))}
                    >
                      <Trash2 />
                    </button>
                  </div>
                </div>
              </fieldset>
            ) : (
              <div>
                {step}
                {i < completed && (
                  <details data-testid="mission-snapshot">
                    <summary>Снимок шага {i + 1}</summary>
                    <div className="msnText">{results[i]}</div>
                  </details>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
      {review && !stale && (
        <fieldset disabled={busy}>
          <div className="msnLine">
            <button
              data-testid="mission-add"
              disabled={steps.length >= 6}
              onClick={() => change([...steps, ""])}
            >
              <Plus />
              Добавить шаг
            </button>
            <small>{steps.length} / 6</small>
          </div>
          {invalid && <small>Заполните каждый шаг (1–800 знаков).</small>}
          <button
            className="primary"
            data-testid="mission-approve"
            disabled={invalid || exhausted}
            onClick={() => void post("approve")}
          >
            <Check />
            Утвердить план
          </button>
        </fieldset>
      )}
      {m.adjusted ? (
        <small>Корректировка моделью использована.</small>
      ) : (
        !stale &&
        (review || status === "paused") && (
          <details className="msnCard">
            <summary data-testid="mission-adjust-toggle">
              Скорректировать с моделью · 1 запрос
            </summary>
            <fieldset disabled={busy || exhausted}>
              <small>
                Один раз за миссию. Модель получит сохранённый план и ваше
                пожелание. {dirty && "Ручные правки будут заменены."}
              </small>
              <textarea
                rows={3}
                data-testid="mission-feedback"
                aria-label="Пожелание к плану"
                value={feedback}
                maxLength={800}
                placeholder="Что изменить в оставшихся шагах?"
                onChange={(e) => change(steps, e.target.value)}
              />
              <button
                data-testid="mission-adjust"
                disabled={!feedback.trim()}
                onClick={() => void post("adjust")}
              >
                Скорректировать план
              </button>
            </fieldset>
          </details>
        )
      )}
    </div>
  );
}
