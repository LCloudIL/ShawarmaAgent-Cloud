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

/* 1. Agent "soul" (SoulSettingsView) */
export function SoulSettingsSheet({ open, onClose, backLabel }: { open: boolean; onClose: () => void; backLabel?: string }) {
  const [soul, setSoul] = useState({
    enabled: false,
    preset: "friendly",
    name: "ShawarmaAgent",
    persona: "",
    tone: "",
    rules: "",
    language: "English",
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
      language: p.language || "English",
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
      setNote("The agent soul is saved and active for all chats.");
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Agent soul" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 10 }} data-testid="soul-settings-sheet">
        <Section>
          <Row
            icon={<Heart />}
            iconBg="#ff2d55"
            title="Enable persistent personality"
            subtitle="Automatically mixed into the start of every conversation"
            trailing={
              <Toggle
                checked={soul.enabled}
                onChange={(v) => setSoul({ ...soul, enabled: v })}
                label="Enable agent soul"
              />
            }
          />
        </Section>

        <Section title="Quick presets">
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

        <Section title="Character and rules">
          <div className="rc6-form-pad">
            <label className="rc6-field">
              <span>Agent name</span>
              <input value={soul.name} onChange={(e) => setSoul({ ...soul, name: e.target.value })} />
            </label>
            <label className="rc6-field">
              <span>Role and personality</span>
              <textarea
                rows={2}
                value={soul.persona}
                onChange={(e) => setSoul({ ...soul, persona: e.target.value })}
              />
            </label>
            <label className="rc6-field">
              <span>Tone and communication style</span>
              <textarea
                rows={2}
                value={soul.tone}
                onChange={(e) => setSoul({ ...soul, tone: e.target.value })}
              />
            </label>
            <label className="rc6-field">
              <span>Permanent rules</span>
              <textarea
                rows={3}
                value={soul.rules}
                onChange={(e) => setSoul({ ...soul, rules: e.target.value })}
              />
            </label>
            <label className="rc6-field">
              <span>Response language</span>
              <input
                value={soul.language}
                onChange={(e) => setSoul({ ...soul, language: e.target.value })}
              />
            </label>
          </div>
        </Section>

        {preview && (
          <Section title="Final prompt">
            <pre className="rc6-tool-preview" style={{ margin: 12 }}>
              {preview}
            </pre>
          </Section>
        )}

        {note && <div className="vault-test-ok">{note}</div>}
        <button type="button" className="ios-btn primary" onClick={() => void save()}>
          Save character
        </button>
      </div>
    </Sheet>
  );
}

/* 2. Environment variables (.env + preview) */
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
      setErr(d.detail || "Could not save the variable.");
      return;
    }
    setKeyName("");
    setVal("");
    setMsg("Variable encrypted and saved.");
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
      setMsg(`Import complete: +${d.added}, updated ${d.updated}, skipped ${d.skipped}`);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Environment variables" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 10 }} data-testid="env-vars-sheet">
        {msg && <div className="vault-test-ok">{msg}</div>}
        {err && <div className="vault-test-err">{err}</div>}

        <Section
          title="Add a secret for Linux and skills"
          footer="Encrypted with AES-256-GCM. Values are passed into the gVisor sandbox and automatically hidden from chat output."
        >
          <div className="rc6-form-pad">
            <label className="rc6-field">
              <span>Name (UPPER_SNAKE_CASE)</span>
              <input
                placeholder="MY_SERVICE_TOKEN"
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
              />
            </label>
            <label className="rc6-field">
              <span>Value</span>
              <input
                type="password"
                placeholder="Secret value"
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
              Save variable
            </button>
          </div>
        </Section>

        <Section title="Import from .env (with preview)">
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
                Preview
              </button>
              <select
                value={conflictMode}
                onChange={(e) => setConflictMode(e.target.value as "skip" | "overwrite")}
                style={{ width: "auto" }}
              >
                <option value="skip">Skip existing</option>
                <option value="overwrite">Overwrite existing</option>
              </select>
              <button
                type="button"
                className="ios-btn primary compact"
                disabled={!rawEnv.trim()}
                onClick={() => void runImport()}
              >
                Import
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
                      {p.status === "new" ? "New" : p.status === "conflict" ? "Conflict" : p.reason}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Section>

        <Section title={`Saved (${vars.length})`}>
          {vars.length === 0 ? (
            <Row title="No variables added yet" />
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

/* 3. Backup and transfer center */
const CAT_LABELS: Record<string, string> = {
  chats: "Chats and message history",
  memory: "Memory",
  skills: "Skills (including SKILL.md)",
  soul: "Agent soul",
  providers_meta: "Provider configuration (without keys)",
  model_groups: "Model groups",
  mcp_meta: "MCP server addresses",
  helper: "Helper model settings",
};

export function BackupCenterSheet({ open, onClose, backLabel }: { open: boolean; onClose: () => void; backLabel?: string }) {
  const [selected, setSelected] = useState<string[]>(Object.keys(CAT_LABELS));
  const [label, setLabel] = useState("Backup");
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
      body: JSON.stringify({ label: label.trim() || "Snapshot", categories: selected }),
    });
    if (r.ok) {
      setMsg("Snapshot created and added to history.");
      await load();
    }
  }

  async function uploadRestore(file: File) {
    const fd = new FormData();
    fd.append("file", file);
    const r = await fetch("/api/backups/restore-upload", { method: "POST", body: fd });
    if (r.ok) {
      const d = await r.json();
      setMsg("Restored: " + JSON.stringify(d.restored));
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Backup center" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 10 }} data-testid="backup-center-sheet">
        {msg && <div className="vault-test-ok">{msg}</div>}

        <Section title="Snapshot categories">
          <div className="rc6-form-pad">
            <label className="rc6-field">
              <span>Snapshot name</span>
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
              Create snapshot
            </button>
          </div>
        </Section>

        <Section title="Restore from file">
          <div className="rc6-form-pad">
            <label className="ios-btn tinted" style={{ cursor: "pointer" }}>
              <Upload size={15} />
              Upload a ShawarmaAgentCLOUD JSON snapshot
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

        <Section title={`Snapshot history (${history.length})`}>
          {history.length === 0 ? (
            <Row title="No snapshots yet" />
          ) : (
            history.map((b) => (
              <div key={b.id} className="rc6-mcp-item">
                <Row
                  icon={<HardDrive />}
                  iconBg="#34c759"
                  title={b.label}
                  subtitle={`${Math.max(1, Math.round(b.size_bytes / 1024))} KiB · ${b.categories.length} categories · ${b.sha256.slice(0, 10)}`}
                />
                <div className="rc6-mcp-actions">
                  <a
                    className="ios-btn tinted compact"
                    href={`/api/backups/${b.id}/download`}
                    download
                  >
                    <Download size={13} />
                    Download
                  </a>
                  <button
                    type="button"
                    className="ios-btn tinted compact"
                    onClick={async () => {
                      const r = await fetch(`/api/backups/${b.id}/restore`, { method: "POST" });
                      if (r.ok) {
                        const d = await r.json();
                        setMsg("Restored from snapshot: " + JSON.stringify(d.restored));
                      }
                    }}
                  >
                    <RotateCcw size={13} />
                    Restore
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

/* 4. Model groups with auto-fallback and VisionGroupResolver */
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
      setMsg("Model group created — select it in the chat model selector!");
      await load();
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Model groups and fallback" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 10 }} data-testid="model-groups-sheet">
        {msg && <div className="vault-test-ok">{msg}</div>}
        <Section
          title="New auto-switch group"
          footer="If the 1st provider returns 429/5xx, the agent will switch to the 2nd itself. VisionGroupResolver will automatically pick a vision model from the group when a photo is sent."
        >
          <div className="rc6-form-pad">
            <label className="rc6-field">
              <span>Group name</span>
              <input
                placeholder="For example, Main + backup"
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
                  placeholder="Model ID"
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
              Add a backup model
            </button>
          </div>
          <Row
            title="Vision resolver for images"
            subtitle="Auto-select a vision model from the group when sending a photo"
            trailing={<Toggle checked={visionFallback} onChange={setVisionFallback} label="Vision" />}
          />
          <div className="rc6-form-pad">
            <button
              type="button"
              className="ios-btn primary"
              disabled={!name.trim() || !members.length}
              onClick={() => void create()}
            >
              Create group
            </button>
          </div>
        </Section>

        <Section title={`Groups (${groups.length})`}>
          {groups.length === 0 ? (
            <Row title="No groups yet" />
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

/* 5. Helper model + Context Compaction + quick text assistant */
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
    if (r.ok) setMsg("Helper model settings saved.");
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
      else setMsg(d.detail || "Helper model error.");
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
        setMsg(`Messages compacted: ${d.compacted_turns}`);
      } else {
        setMsg(d.detail || "Could not compact the context.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Helper model and compaction" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 10 }} data-testid="helper-sheet">
        {msg && <div className="vault-test-ok">{msg}</div>}

        <Section title="Quick text assistant">
          <div className="rc6-form-pad">
            <textarea
              rows={3}
              placeholder="Paste a message draft…"
              value={textIn}
              onChange={(e) => setTextIn(e.target.value)}
            />
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {[
                ["rewrite", "Improve"],
                ["shorter", "Shorter"],
                ["friendly", "Friendly"],
                ["formal", "Formal"],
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
                    Insert into the input field
                  </button>
                )}
              </div>
            )}
          </div>
        </Section>

        {chatId && (
          <Section
            title="Compact this chat's history (Context Compaction)"
            footer="Folds old turns into a short summary to save tokens and avoid hitting the context limit."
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
                Compact old messages now
              </button>
            </div>
          </Section>
        )}

        <Section title="Background Helper model settings">
          <div className="rc6-form-pad">
            <label className="rc6-field">
              <span>Provider (empty = main)</span>
              <select
                value={cfg.provider_id}
                onChange={(e) => setCfg({ ...cfg, provider_id: e.target.value })}
              >
                <option value="">Main provider</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.model})
                  </option>
                ))}
              </select>
            </label>
            <label className="rc6-field">
              <span>Helper model (for example, gpt-4o-mini / claude-haiku-4-5 / gemini-2.5-flash)</span>
              <input
                placeholder="Leave empty for the provider model"
                value={cfg.model}
                onChange={(e) => setCfg({ ...cfg, model: e.target.value })}
              />
            </label>
          </div>
          <Row
            title="Auto-title new chats"
            trailing={
              <Toggle
                checked={cfg.auto_title}
                onChange={(v) => setCfg({ ...cfg, auto_title: v })}
                label="Auto-title"
              />
            }
          />
          <div className="rc6-form-pad">
            <button type="button" className="ios-btn primary" onClick={() => void saveCfg()}>
              Save Helper settings
            </button>
          </div>
        </Section>
      </div>
    </Sheet>
  );
}

/* 6. Current chat context (per-chat Skills + Memory + SKILL.md / ZIP import) */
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
      setMsg("SKILL.md skill imported!");
      await load();
    }
  }

  async function importSkillFile(file: File) {
    const fd = new FormData();
    fd.append("file", file);
    const r = await fetch("/api/skills/import-zip", { method: "POST", body: fd });
    if (r.ok) {
      const d = await r.json();
      setMsg(`Skills imported from file: ${d.imported}`);
      await load();
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Chat skills and memory" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 10 }} data-testid="session-context-sheet">
        {msg && <div className="vault-test-ok">{msg}</div>}

        <Section
          title="Import SKILL.md (OpenMinis / MinisSkills / Claude)"
          footer="Upload a .md or .zip archive with SKILL.md, or paste the skill text directly."
        >
          <div className="rc6-form-pad">
            <label className="ios-btn tinted" style={{ cursor: "pointer" }}>
              <Upload size={15} />
              Choose a SKILL.md or .zip file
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
              placeholder={"---\nname: My skill\ndescription: ...\n---\nInstructions..."}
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
              Import from text
            </button>
          </div>
        </Section>

        <Section title="Active skills in this chat">
          {items.filter((i) => i.kind === "skill").length === 0 ? (
            <Row title="No skills yet" />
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

        <Section title="Active memory in this chat">
          {items.filter((i) => i.kind === "memory").length === 0 ? (
            <Row title="No memory entries yet" />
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
  const [name, setName] = useState("My iPhone Face ID");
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
      setMsg("Face ID / Passkey linked successfully!");
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not link the Passkey.");
    }
  }

  return (
    <Sheet open={open} onClose={onClose} title="Face ID / Passkeys" backLabel={backLabel}>
      <div style={{ display: "grid", gap: 10 }} data-testid="passkeys-sheet">
        {msg && <div className="vault-test-ok">{msg}</div>}
        {err && <div className="vault-test-err">{err}</div>}

        <Section
          title="Link biometrics (WebAuthn)"
          footer="After linking, a 'Sign in with Face ID / Passkey' button will appear on the sign-in screen — no manual TOTP code entry."
        >
          <div className="rc6-form-pad">
            <label className="rc6-field">
              <span>Device name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <button
              type="button"
              className="ios-btn primary"
              disabled={!passkeysSupported()}
              onClick={() => void add()}
            >
              <Fingerprint size={16} />
              Link Face ID / Passkey
            </button>
          </div>
        </Section>

        <Section title={`Linked keys (${list.length})`}>
          {list.length === 0 ? (
            <Row title="No Passkeys linked yet" />
          ) : (
            list.map((pk) => (
              <Row
                key={pk.id}
                icon={<Fingerprint />}
                iconBg="#34c759"
                title={pk.name}
                subtitle={pk.last_used ? `Last sign-in: ${pk.last_used.slice(0, 10)}` : "Not used yet"}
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
