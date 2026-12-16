import { useEffect, useState } from "react";
import {
  BookOpen,
  Download,
  Fingerprint,
  HardDrive,
  Heart,
  KeyRound,
  Layers,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
} from "lucide-react";
import { Row, Section, Sheet, Toggle } from "./ui/components";
import { passkeysSupported, registerPasskey } from "./passkeyAuth";

/* 1. «Душа» агента (SoulSettingsView) */
export function SoulSettingsSheet({ open, onClose, backLabel }: { open: boolean; onClose: () => void; backLabel?: string }) {
  const [soul, setSoul] = useState({
    enabled: false,
    preset: "friendly",
    name: "ShawarmaAgent",
    persona: "",
    tone: "",
    rules: "",
    language: "Русский",
  });
  const [presets, setPresets] = useState<Record<string, Record<string, string>>>({});
  const [preview, setPreview] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!open) return;
    setNote("");
    fetch("/api/soul")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) {
          setSoul(d.soul);
          setPresets(d.presets || {});
          setPreview(d.preview || "");
        }
      })
      .catch(() => {});
  }, [open]);

  function applyPreset(key: string) {
    const p = presets[key];
    if (!p) return;
    setSoul({
      enabled: true,
      preset: key,
      name: p.name || "ShawarmaAgent",
      persona: p.persona || "",
      tone: p.tone || "",
      rules: p.rules || "",
      language: p.language || "Русский",
    });
  }

  async function save() {
    const r = await fetch("/api/soul", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(soul),
    });
    if (r.ok) {
      const d = await r.json();
      setPreview(d.preview || "");
      setNote("«Душа» агента сохранена и активна для всех чатов.");
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="«Душа» агента" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 10 }} data-testid="soul-settings-sheet">
        <Section>
          <Row
            icon={<Heart />}
            iconBg="#ff2d55"
            title="Включить постоянную личность"
            subtitle="Автоматически подмешивается в начало каждого диалога"
            trailing={
              <Toggle
                checked={soul.enabled}
                onChange={(v) => setSoul({ ...soul, enabled: v })}
                label="Включить душу агента"
              />
            }
          />
        </Section>

        <Section title="Быстрые пресеты">
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", padding: "10px 14px" }}>
            {Object.entries(presets).map(([k, p]) => (
              <button
                key={k}
                type="button"
                className={"ios-btn compact " + (soul.preset === k ? "primary" : "tinted")}
                onClick={() => applyPreset(k)}
              >
                {p.label || k}
              </button>
            ))}
          </div>
        </Section>

        <Section title="Характер и правила">
          <div className="rc6-form-pad">
            <label className="rc6-field">
              <span>Имя агента</span>
              <input value={soul.name} onChange={(e) => setSoul({ ...soul, name: e.target.value })} />
            </label>
            <label className="rc6-field">
              <span>Роль и личность</span>
              <textarea
                rows={2}
                value={soul.persona}
                onChange={(e) => setSoul({ ...soul, persona: e.target.value })}
              />
            </label>
            <label className="rc6-field">
              <span>Тон и стиль общения</span>
              <textarea
                rows={2}
                value={soul.tone}
                onChange={(e) => setSoul({ ...soul, tone: e.target.value })}
              />
            </label>
            <label className="rc6-field">
              <span>Постоянные правила</span>
              <textarea
                rows={3}
                value={soul.rules}
                onChange={(e) => setSoul({ ...soul, rules: e.target.value })}
              />
            </label>
            <label className="rc6-field">
              <span>Язык ответов</span>
              <input
                value={soul.language}
                onChange={(e) => setSoul({ ...soul, language: e.target.value })}
              />
            </label>
          </div>
        </Section>

        {preview && (
          <Section title="Итоговый промпт">
            <pre className="rc6-tool-preview" style={{ margin: 12 }}>
              {preview}
            </pre>
          </Section>
        )}

        {note && <div className="vault-test-ok">{note}</div>}
        <button type="button" className="ios-btn primary" onClick={() => void save()}>
          Сохранить характер
        </button>
      </div>
    </Sheet>
  );
}

/* 2. Переменные окружения (.env + предпросмотр) */
export function EnvVarsSheet({ open, onClose, backLabel }: { open: boolean; onClose: () => void; backLabel?: string }) {
  const [vars, setVars] = useState<{ id: string; key: string; masked: string; note: string }[]>([]);
  const [keyName, setKeyName] = useState("");
  const [val, setVal] = useState("");
  const [rawEnv, setRawEnv] = useState("");
  const [preview, setPreview] = useState<{ key: string; masked: string; status: string; reason: string }[]>([]);
  const [conflictMode, setConflictMode] = useState<"skip" | "overwrite">("skip");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function load() {
    const r = await fetch("/api/env-vars");
    if (r.ok) setVars((await r.json()).vars || []);
  }

  useEffect(() => {
    if (open) {
      setMsg("");
      setErr("");
      setPreview([]);
      void load();
    }
  }, [open]);

  async function addOne() {
    setErr("");
    setMsg("");
    const r = await fetch("/api/env-vars", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: keyName.trim().toUpperCase(), value: val }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      setErr(d.detail || "Не удалось сохранить переменную.");
      return;
    }
    setKeyName("");
    setVal("");
    setMsg("Переменная зашифрована и сохранена.");
    await load();
  }

  async function runPreview() {
    const r = await fetch("/api/env-vars/preview-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw_text: rawEnv }),
    });
    if (r.ok) setPreview((await r.json()).items || []);
  }

  async function runImport() {
    const r = await fetch("/api/env-vars/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw_text: rawEnv, conflict_mode: conflictMode }),
    });
    if (r.ok) {
      const d = await r.json();
      setVars(d.vars || []);
      setRawEnv("");
      setPreview([]);
      setMsg(`Импорт завершён: +${d.added}, обновлено ${d.updated}, пропущено ${d.skipped}`);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Переменные окружения" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 10 }} data-testid="env-vars-sheet">
        {msg && <div className="vault-test-ok">{msg}</div>}
        {err && <div className="vault-test-err">{err}</div>}

        <Section
          title="Добавить секрет для Linux и навыков"
          footer="Шифруется AES-256-GCM. Значения передаются в песочницу gVisor и автоматически скрываются из вывода в чат."
        >
          <div className="rc6-form-pad">
            <label className="rc6-field">
              <span>Имя (UPPER_SNAKE_CASE)</span>
              <input
                placeholder="MY_SERVICE_TOKEN"
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
              />
            </label>
            <label className="rc6-field">
              <span>Значение</span>
              <input
                type="password"
                placeholder="Секретное значение"
                value={val}
                onChange={(e) => setVal(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="ios-btn primary"
              disabled={!keyName.trim() || !val}
              onClick={() => void addOne()}
            >
              <Plus size={15} />
              Сохранить переменную
            </button>
          </div>
        </Section>

        <Section title="Импорт из .env (с предпросмотром)">
          <div className="rc6-form-pad">
            <textarea
              rows={4}
              placeholder={"API_KEY=...\nWEBHOOK_URL=https://..."}
              value={rawEnv}
              onChange={(e) => setRawEnv(e.target.value)}
              style={{ fontFamily: "ui-monospace, monospace", fontSize: 12 }}
            />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button
                type="button"
                className="ios-btn tinted compact"
                disabled={!rawEnv.trim()}
                onClick={() => void runPreview()}
              >
                Предпросмотр
              </button>
              <select
                value={conflictMode}
                onChange={(e) => setConflictMode(e.target.value as "skip" | "overwrite")}
                style={{ width: "auto" }}
              >
                <option value="skip">Пропускать существующие</option>
                <option value="overwrite">Перезаписывать существующие</option>
              </select>
              <button
                type="button"
                className="ios-btn primary compact"
                disabled={!rawEnv.trim()}
                onClick={() => void runImport()}
              >
                Импортировать
              </button>
            </div>
            {preview.length > 0 && (
              <div style={{ display: "grid", gap: 4, fontSize: 12 }}>
                {preview.map((p) => (
                  <div key={p.key} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <code>
                      {p.key}={p.masked}
                    </code>
                    <span
                      style={{
                        color:
                          p.status === "invalid"
                            ? "var(--ios-red)"
                            : p.status === "conflict"
                              ? "var(--ios-orange)"
                              : "var(--ios-green)",
                      }}
                    >
                      {p.status === "new" ? "Новая" : p.status === "conflict" ? "Конфликт" : p.reason}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Section>

        <Section title={`Сохранённые (${vars.length})`}>
          {vars.length === 0 ? (
            <Row title="Переменные пока не добавлены" />
          ) : (
            vars.map((v) => (
              <Row
                key={v.id}
                icon={<KeyRound />}
                iconBg="#ff9500"
                title={v.key}
                subtitle={v.masked}
                trailing={
                  <button
                    type="button"
                    className="ios-btn plain compact"
                    style={{ color: "var(--ios-red)" }}
                    onClick={async () => {
                      await fetch(`/api/env-vars/${v.id}`, { method: "DELETE" });
                      await load();
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                }
              />
            ))
          )}
        </Section>
      </div>
    </Sheet>
  );
}

/* 3. Центр бэкапов и переноса */
const CAT_LABELS: Record<string, string> = {
  chats: "Чаты и история сообщений",
  memory: "Память",
  skills: "Навыки (включая SKILL.md)",
  soul: "«Душа» агента",
  providers_meta: "Конфигурация провайдеров (без ключей)",
  model_groups: "Группы моделей",
  mcp_meta: "Адреса MCP-серверов",
  helper: "Настройки Helper-модели",
};

export function BackupCenterSheet({ open, onClose, backLabel }: { open: boolean; onClose: () => void; backLabel?: string }) {
  const [selected, setSelected] = useState<string[]>(Object.keys(CAT_LABELS));
  const [label, setLabel] = useState("Резервная копия");
  const [history, setHistory] = useState<
    { id: string; label: string; categories: string[]; size_bytes: number; sha256: string; created_at: string }[]
  >([]);
  const [msg, setMsg] = useState("");

  async function load() {
    const r = await fetch("/api/backups");
    if (r.ok) setHistory((await r.json()).backups || []);
  }

  useEffect(() => {
    if (open) {
      setMsg("");
      void load();
    }
  }, [open]);

  async function createBackup() {
    const r = await fetch("/api/backups/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: label.trim() || "Снимок", categories: selected }),
    });
    if (r.ok) {
      setMsg("Снимок создан и добавлен в историю.");
      await load();
    }
  }

  async function uploadRestore(file: File) {
    const fd = new FormData();
    fd.append("file", file);
    const r = await fetch("/api/backups/restore-upload", { method: "POST", body: fd });
    if (r.ok) {
      const d = await r.json();
      setMsg("Восстановлено: " + JSON.stringify(d.restored));
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Центр резервных копий" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 10 }} data-testid="backup-center-sheet">
        {msg && <div className="vault-test-ok">{msg}</div>}

        <Section title="Категории для снимка">
          <div className="rc6-form-pad">
            <label className="rc6-field">
              <span>Название снимка</span>
              <input value={label} onChange={(e) => setLabel(e.target.value)} />
            </label>
          </div>
          {Object.entries(CAT_LABELS).map(([cat, title]) => (
            <Row
              key={cat}
              title={title}
              trailing={
                <Toggle
                  checked={selected.includes(cat)}
                  onChange={(on) =>
                    setSelected((prev) =>
                      on ? [...prev, cat] : prev.filter((x) => x !== cat),
                    )
                  }
                  label={title}
                />
              }
            />
          ))}
          <div className="rc6-form-pad">
            <button
              type="button"
              className="ios-btn primary"
              disabled={!selected.length}
              onClick={() => void createBackup()}
            >
              <HardDrive size={15} />
              Создать снимок
            </button>
          </div>
        </Section>

        <Section title="Восстановить из файла">
          <div className="rc6-form-pad">
            <label className="ios-btn tinted" style={{ cursor: "pointer" }}>
              <Upload size={15} />
              Загрузить JSON-снимок ShawarmaAgentCLOUD
              <input
                type="file"
                accept=".json"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadRestore(f);
                }}
              />
            </label>
          </div>
        </Section>

        <Section title={`История снимков (${history.length})`}>
          {history.length === 0 ? (
            <Row title="Снимков пока нет" />
          ) : (
            history.map((b) => (
              <div key={b.id} className="rc6-mcp-item">
                <Row
                  icon={<HardDrive />}
                  iconBg="#34c759"
                  title={b.label}
                  subtitle={`${Math.max(1, Math.round(b.size_bytes / 1024))} КБ · ${b.categories.length} катег. · ${b.sha256.slice(0, 10)}`}
                />
                <div className="rc6-mcp-actions">
                  <a
                    className="ios-btn tinted compact"
                    href={`/api/backups/${b.id}/download`}
                    download
                  >
                    <Download size={13} />
                    Скачать
                  </a>
                  <button
                    type="button"
                    className="ios-btn tinted compact"
                    onClick={async () => {
                      const r = await fetch(`/api/backups/${b.id}/restore`, { method: "POST" });
                      if (r.ok) {
                        const d = await r.json();
                        setMsg("Восстановлено из снимка: " + JSON.stringify(d.restored));
                      }
                    }}
                  >
                    <RotateCcw size={13} />
                    Восстановить
                  </button>
                  <button
                    type="button"
                    className="ios-btn plain compact"
                    style={{ color: "var(--ios-red)" }}
                    onClick={async () => {
                      await fetch(`/api/backups/${b.id}`, { method: "DELETE" });
                      await load();
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))
          )}
        </Section>
      </div>
    </Sheet>
  );
}

/* 4. Группы моделей с авто-фаллбэком и VisionGroupResolver */
export function ModelGroupsSheet({ open, onClose, backLabel }: { open: boolean; onClose: () => void; backLabel?: string }) {
  const [groups, setGroups] = useState<
    { id: string; name: string; members: { provider_id: string; model: string }[]; vision_fallback: boolean }[]
  >([]);
  const [providers, setProviders] = useState<{ id: string; name: string; model: string }[]>([]);
  const [name, setName] = useState("");
  const [visionFallback, setVisionFallback] = useState(true);
  const [members, setMembers] = useState<{ provider_id: string; model: string }[]>([]);
  const [msg, setMsg] = useState("");

  async function load() {
    const [gr, pr] = await Promise.all([fetch("/api/model-groups"), fetch("/api/providers")]);
    if (gr.ok) setGroups((await gr.json()).groups || []);
    if (pr.ok) {
      const items = (await pr.json()).items || [];
      setProviders(items);
      if (!members.length && items.length) {
        setMembers(items.slice(0, 2).map((p: { id: string; model: string }) => ({ provider_id: p.id, model: p.model })));
      }
    }
  }

  useEffect(() => {
    if (open) {
      setMsg("");
      void load();
    }
  }, [open]);

  async function create() {
    const r = await fetch("/api/model-groups", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: name.trim(),
        members: members.filter((m) => m.provider_id && m.model.trim()),
        vision_fallback: visionFallback,
      }),
    });
    if (r.ok) {
      setName("");
      setMsg("Группа моделей создана — выбери её в селекторе моделей чата!");
      await load();
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Группы моделей и фаллбэк" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 10 }} data-testid="model-groups-sheet">
        {msg && <div className="vault-test-ok">{msg}</div>}
        <Section
          title="Новая группа авто-переключения"
          footer="Если 1-й провайдер вернёт 429/5xx, агент сам переключится на 2-й. VisionGroupResolver автоматически подхватит vision-модель из группы при отправке фото."
        >
          <div className="rc6-form-pad">
            <label className="rc6-field">
              <span>Название группы</span>
              <input
                placeholder="Например, Основная + резерв"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {members.map((m, idx) => (
              <div key={idx} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <select
                  value={m.provider_id}
                  onChange={(e) => {
                    const pid = e.target.value;
                    const found = providers.find((p) => p.id === pid);
                    setMembers((prev) =>
                      prev.map((x, i) => (i === idx ? { provider_id: pid, model: found?.model || x.model } : x)),
                    );
                  }}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <input
                  value={m.model}
                  placeholder="ID модели"
                  onChange={(e) =>
                    setMembers((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, model: e.target.value } : x)),
                    )
                  }
                />
                <button
                  type="button"
                  className="ios-btn plain compact"
                  onClick={() => setMembers((prev) => prev.filter((_, i) => i !== idx))}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
            <button
              type="button"
              className="ios-btn tinted compact"
              disabled={!providers.length}
              onClick={() =>
                setMembers((prev) => [
                  ...prev,
                  { provider_id: providers[0].id, model: providers[0].model },
                ])
              }
            >
              <Plus size={14} />
              Добавить резервную модель
            </button>
          </div>
          <Row
            title="Vision-резолвер для картинок"
            subtitle="Автовыбор vision-модели из группы при отправке фото"
            trailing={<Toggle checked={visionFallback} onChange={setVisionFallback} label="Vision" />}
          />
          <div className="rc6-form-pad">
            <button
              type="button"
              className="ios-btn primary"
              disabled={!name.trim() || !members.length}
              onClick={() => void create()}
            >
              Создать группу
            </button>
          </div>
        </Section>

        <Section title={`Группы (${groups.length})`}>
          {groups.length === 0 ? (
            <Row title="Групп пока нет" />
          ) : (
            groups.map((g) => (
              <Row
                key={g.id}
                icon={<Layers />}
                iconBg="#5856d6"
                title={g.name}
                subtitle={g.members.map((m) => m.model).join(" → ")}
                trailing={
                  <button
                    type="button"
                    className="ios-btn plain compact"
                    style={{ color: "var(--ios-red)" }}
                    onClick={async () => {
                      await fetch(`/api/model-groups/${g.id}`, { method: "DELETE" });
                      await load();
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                }
              />
            ))
          )}
        </Section>
      </div>
    </Sheet>
  );
}

/* 5. Helper-модель + Context Compaction + быстрый помощник по тексту */
export function HelperSheet({
  open,
  onClose,
  backLabel,
  chatId,
  draftText,
  onApplyDraft,
}: {
  open: boolean;
  onClose: () => void;
  backLabel?: string;
  chatId?: string | null;
  draftText?: string;
  onApplyDraft?: (text: string) => void;
}) {
  const [cfg, setCfg] = useState({
    provider_id: "",
    model: "",
    auto_title: true,
    auto_compact: false,
    compact_threshold: 16,
  });
  const [providers, setProviders] = useState<{ id: string; name: string; model: string }[]>([]);
  const [textIn, setTextIn] = useState("");
  const [textOut, setTextOut] = useState("");
  const [summary, setSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    if (!open) return;
    setTextIn(draftText || "");
    setTextOut("");
    setMsg("");
    Promise.all([
      fetch("/api/helper/settings").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/providers").then((r) => (r.ok ? r.json() : { items: [] })),
      chatId ? fetch(`/api/chats/${chatId}/summary`).then((r) => (r.ok ? r.json() : null)) : Promise.resolve(null),
    ]).then(([s, p, sm]) => {
      if (s) setCfg(s);
      setProviders(p?.items || []);
      setSummary(sm?.summary || "");
    });
  }, [open, chatId, draftText]);

  async function saveCfg() {
    const r = await fetch("/api/helper/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(cfg),
    });
    if (r.ok) setMsg("Настройки Helper-модели сохранены.");
  }

  async function assist(action: string) {
    if (!textIn.trim()) return;
    setBusy(true);
    setMsg("");
    try {
      const r = await fetch("/api/helper/assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: textIn, action, chat_id: chatId }),
      });
      const d = await r.json();
      if (r.ok) setTextOut(d.result || "");
      else setMsg(d.detail || "Ошибка Helper-модели.");
    } finally {
      setBusy(false);
    }
  }

  async function compactNow() {
    if (!chatId) return;
    setBusy(true);
    try {
      const r = await fetch(`/api/chats/${chatId}/compact`, { method: "POST" });
      const d = await r.json();
      if (r.ok) {
        setSummary(d.summary || "");
        setMsg(`Сжато сообщений: ${d.compacted_turns}`);
      } else {
        setMsg(d.detail || "Не удалось сжать контекст.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Helper-модель и сжатие" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 10 }} data-testid="helper-sheet">
        {msg && <div className="vault-test-ok">{msg}</div>}

        <Section title="Быстрый помощник по тексту">
          <div className="rc6-form-pad">
            <textarea
              rows={3}
              placeholder="Вставь черновик сообщения…"
              value={textIn}
              onChange={(e) => setTextIn(e.target.value)}
            />
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {[
                ["rewrite", "Улучшить"],
                ["shorter", "Короче"],
                ["friendly", "Дружески"],
                ["formal", "Деловой"],
                ["translate_en", "→ EN"],
                ["translate_ru", "→ RU"],
              ].map(([act, lbl]) => (
                <button
                  key={act}
                  type="button"
                  className="ios-btn tinted compact"
                  disabled={busy || !textIn.trim()}
                  onClick={() => void assist(act)}
                >
                  <Wand2 size={13} />
                  {lbl}
                </button>
              ))}
            </div>
            {textOut && (
              <div style={{ display: "grid", gap: 6 }}>
                <div className="rc6-tool-preview">{textOut}</div>
                {onApplyDraft && (
                  <button
                    type="button"
                    className="ios-btn primary compact"
                    onClick={() => {
                      onApplyDraft(textOut);
                      onClose();
                    }}
                  >
                    Вставить в поле ввода
                  </button>
                )}
              </div>
            )}
          </div>
        </Section>

        {chatId && (
          <Section
            title="Сжатие истории этого чата (Context Compaction)"
            footer="Сворачивает старые реплики в короткое резюме, чтобы экономить токены и не упираться в лимит контекста."
          >
            <div className="rc6-form-pad">
              {summary && <div className="rc6-tool-preview">{summary}</div>}
              <button
                type="button"
                className="ios-btn tinted"
                disabled={busy}
                onClick={() => void compactNow()}
              >
                <Sparkles size={14} />
                Сжать старые сообщения сейчас
              </button>
            </div>
          </Section>
        )}

        <Section title="Настройки фоновой Helper-модели">
          <div className="rc6-form-pad">
            <label className="rc6-field">
              <span>Провайдер (пусто = основной)</span>
              <select
                value={cfg.provider_id}
                onChange={(e) => setCfg({ ...cfg, provider_id: e.target.value })}
              >
                <option value="">Основной провайдер</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.model})
                  </option>
                ))}
              </select>
            </label>
            <label className="rc6-field">
              <span>Модель Helper (например, gpt-4o-mini / claude-haiku-4-5 / gemini-2.5-flash)</span>
              <input
                placeholder="Оставь пустым для модели провайдера"
                value={cfg.model}
                onChange={(e) => setCfg({ ...cfg, model: e.target.value })}
              />
            </label>
          </div>
          <Row
            title="Автоназвание новых чатов"
            trailing={
              <Toggle
                checked={cfg.auto_title}
                onChange={(v) => setCfg({ ...cfg, auto_title: v })}
                label="Автоназвание"
              />
            }
          />
          <div className="rc6-form-pad">
            <button type="button" className="ios-btn primary" onClick={() => void saveCfg()}>
              Сохранить настройки Helper
            </button>
          </div>
        </Section>
      </div>
    </Sheet>
  );
}

/* 6. Контекст текущего чата (Навыки + Память per-chat + импорт SKILL.md / ZIP) */
export function SessionContextSheet({
  open,
  onClose,
  backLabel,
  chatId,
}: {
  open: boolean;
  onClose: () => void;
  backLabel?: string;
  chatId: string | null;
}) {
  const [items, setItems] = useState<
    { id: string; kind: string; title: string; body: string; scope: string; chat_enabled: boolean }[]
  >([]);
  const [skillMd, setSkillMd] = useState("");
  const [msg, setMsg] = useState("");

  async function load() {
    if (!chatId) return;
    const r = await fetch(`/api/chats/${chatId}/context`);
    if (r.ok) setItems((await r.json()).items || []);
  }

  useEffect(() => {
    if (open && chatId) {
      setMsg("");
      void load();
    }
  }, [open, chatId]);

  async function toggleItem(id: string, next: boolean) {
    if (!chatId) return;
    await fetch(`/api/chats/${chatId}/context`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ overrides: { [id]: next } }),
    });
    setItems((prev) => prev.map((x) => (x.id === id ? { ...x, chat_enabled: next } : x)));
  }

  async function importSkillText() {
    if (!skillMd.trim()) return;
    const r = await fetch("/api/skills/import-md", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: skillMd, scope: "global" }),
    });
    if (r.ok) {
      setSkillMd("");
      setMsg("Навык SKILL.md импортирован!");
      await load();
    }
  }

  async function importSkillFile(file: File) {
    const fd = new FormData();
    fd.append("file", file);
    const r = await fetch("/api/skills/import-zip", { method: "POST", body: fd });
    if (r.ok) {
      const d = await r.json();
      setMsg(`Импортировано навыков из файла: ${d.imported}`);
      await load();
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Навыки и память чата" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 10 }} data-testid="session-context-sheet">
        {msg && <div className="vault-test-ok">{msg}</div>}

        <Section
          title="Импорт SKILL.md (OpenMinis / MinisSkills / Claude)"
          footer="Загрузи .md или .zip архив с SKILL.md либо вставь текст навыка напрямую."
        >
          <div className="rc6-form-pad">
            <label className="ios-btn tinted" style={{ cursor: "pointer" }}>
              <Upload size={15} />
              Выбрать файл SKILL.md или .zip
              <input
                type="file"
                accept=".md,.zip"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void importSkillFile(f);
                }}
              />
            </label>
            <textarea
              rows={3}
              placeholder={"---\nname: Мой навык\ndescription: ...\n---\nИнструкция..."}
              value={skillMd}
              onChange={(e) => setSkillMd(e.target.value)}
            />
            <button
              type="button"
              className="ios-btn primary compact"
              disabled={!skillMd.trim()}
              onClick={() => void importSkillText()}
            >
              <BookOpen size={14} />
              Импортировать из текста
            </button>
          </div>
        </Section>

        <Section title="Активные навыки в этом чате">
          {items.filter((i) => i.kind === "skill").length === 0 ? (
            <Row title="Навыков пока нет" />
          ) : (
            items
              .filter((i) => i.kind === "skill")
              .map((i) => (
                <Row
                  key={i.id}
                  title={i.title}
                  subtitle={i.body.slice(0, 80)}
                  trailing={
                    <Toggle
                      checked={i.chat_enabled}
                      onChange={(v) => void toggleItem(i.id, v)}
                      label={i.title}
                    />
                  }
                />
              ))
          )}
        </Section>

        <Section title="Активная память в этом чате">
          {items.filter((i) => i.kind === "memory").length === 0 ? (
            <Row title="Записей памяти пока нет" />
          ) : (
            items
              .filter((i) => i.kind === "memory")
              .map((i) => (
                <Row
                  key={i.id}
                  title={i.title}
                  subtitle={i.body.slice(0, 80)}
                  trailing={
                    <Toggle
                      checked={i.chat_enabled}
                      onChange={(v) => void toggleItem(i.id, v)}
                      label={i.title}
                    />
                  }
                />
              ))
          )}
        </Section>
      </div>
    </Sheet>
  );
}

/* 7. Face ID / Passkeys (WebAuthn) */
export function PasskeysSheet({ open, onClose, backLabel }: { open: boolean; onClose: () => void; backLabel?: string }) {
  const [list, setList] = useState<{ id: string; name: string; created_at: string; last_used: string | null }[]>([]);
  const [name, setName] = useState("Мой iPhone Face ID");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  async function load() {
    const r = await fetch("/api/auth/passkeys");
    if (r.ok) setList((await r.json()).passkeys || []);
  }

  useEffect(() => {
    if (open) {
      setMsg("");
      setErr("");
      void load();
    }
  }, [open]);

  async function add() {
    setErr("");
    setMsg("");
    try {
      await registerPasskey(name);
      setMsg("Face ID / Passkey успешно привязан!");
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Не удалось привязать Passkey.");
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Face ID / Passkeys" backLabel={backLabel}>
      <div style={{ display: "grid", gap: 10 }} data-testid="passkeys-sheet">
        {msg && <div className="vault-test-ok">{msg}</div>}
        {err && <div className="vault-test-err">{err}</div>}

        <Section
          title="Привязать биометрию (WebAuthn)"
          footer="После привязки на экране входа появится кнопка «Войти по Face ID / Passkey» — без ручного ввода TOTP-кода."
        >
          <div className="rc6-form-pad">
            <label className="rc6-field">
              <span>Название устройства</span>
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <button
              type="button"
              className="ios-btn primary"
              disabled={!passkeysSupported()}
              onClick={() => void add()}
            >
              <Fingerprint size={16} />
              Привязать Face ID / Passkey
            </button>
          </div>
        </Section>

        <Section title={`Привязанные ключи (${list.length})`}>
          {list.length === 0 ? (
            <Row title="Passkeys пока не привязаны" />
          ) : (
            list.map((pk) => (
              <Row
                key={pk.id}
                icon={<Fingerprint />}
                iconBg="#34c759"
                title={pk.name}
                subtitle={pk.last_used ? `Последний вход: ${pk.last_used.slice(0, 10)}` : "Ещё не использовался"}
                trailing={
                  <button
                    type="button"
                    className="ios-btn plain compact"
                    style={{ color: "var(--ios-red)" }}
                    onClick={async () => {
                      await fetch(`/api/auth/passkeys/${pk.id}`, { method: "DELETE" });
                      await load();
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                }
              />
            ))
          )}
        </Section>
      </div>
    </Sheet>
  );
}
