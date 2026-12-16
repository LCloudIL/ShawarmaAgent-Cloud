import { useEffect, useState } from "react";
import { Brain, Check, Cpu, Layers, Sparkles, SlidersHorizontal } from "lucide-react";
import { Row, SearchBar, Section, SegmentedControl, Sheet, Spinner } from "./ui/components";

type ProviderItem = {
  id: string;
  name: string;
  kind: string;
  protocol: string;
  model: string;
  prompt_cache: boolean;
  is_default: boolean;
};

type ModelItem = {
  id: string;
  provider_id: string;
  model_id: string;
  name: string;
  owned_by: string;
  context_window: number;
  supports_reasoning: boolean;
  is_chat: boolean;
  hidden: boolean;
};

const fmtCtx = (n: number) =>
  n >= 1_000_000 ? `${Math.round(n / 100_000) / 10}M` : `${Math.round(n / 1000)}K`;

export default function UnifiedModelPicker({
  open,
  onClose,
  chatId,
  currentModel,
  onChanged,
  onOpenSettings,
  onOpenGroups,
}: {
  open: boolean;
  onClose: () => void;
  chatId?: string | null;
  currentModel: string;
  onChanged: () => void;
  onOpenSettings: () => void;
  onOpenGroups?: () => void;
}) {
  const [providers, setProviders] = useState<ProviderItem[]>([]);
  const [groups, setGroups] = useState<{ id: string; name: string; members: { model: string }[] }[]>([]);
  const [thinking, setThinking] = useState<"off" | "low" | "medium" | "high">("off");
  const [modelsByPid, setModelsByPid] = useState<Record<string, ModelItem[]>>({});
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    Promise.all([
      fetch("/api/providers").then((r) => (r.ok ? r.json() : { items: [] })),
      fetch("/api/model-groups").then((r) => (r.ok ? r.json() : { groups: [] })),
      chatId ? fetch(`/api/models/${chatId}`).then((r) => (r.ok ? r.json() : null)) : Promise.resolve(null),
    ])
      .then(async ([data, gdata, mdata]) => {
        if (!alive) return;
        const items: ProviderItem[] = data.items || [];
        setProviders(items);
        setGroups(gdata.groups || []);
        if (mdata?.thinking_level) setThinking(mdata.thinking_level);
        const entries = await Promise.all(
          items.map(async (p) => {
            try {
              const res = await fetch(`/api/providers/${p.id}/models`);
              const d = res.ok ? await res.json() : { items: [] };
              return [p.id, d.items || []] as const;
            } catch {
              return [p.id, []] as const;
            }
          }),
        );
        if (alive) {
          setModelsByPid(Object.fromEntries(entries));
          setLoading(false);
        }
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, chatId]);

  async function pickGroup(g: { id: string; name: string; members: { model: string }[] }) {
    if (!chatId) return;
    setBusy(`group:${g.id}`);
    try {
      await fetch(`/api/models/${chatId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "",
          name: `Группа · ${g.name}`.slice(0, 48),
          source: `group:${g.id}`,
          model: g.members[0]?.model || "auto",
          input_rate: null,
          output_rate: null,
          budget: null,
        }),
      });
      onChanged();
      onClose();
    } finally {
      setBusy("");
    }
  }

  async function saveThinking(lvl: "off" | "low" | "medium" | "high") {
    setThinking(lvl);
    if (!chatId) return;
    await fetch(`/api/models/${chatId}/thinking`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ thinking_level: lvl }),
    });
  }

  async function pickModel(p: ProviderItem, modelId: string) {
    setBusy(`${p.id}:${modelId}`);
    try {
      const res = await fetch(`/api/providers/${p.id}/model`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: modelId,
          is_default: true,
          chat_id: chatId || "",
        }),
      });
      if (!res.ok) {
        await fetch(`/api/providers/${p.id}/default`, { method: "POST" });
      }
      onChanged();
      onClose();
    } finally {
      setBusy("");
    }
  }

  const q = query.trim().toLowerCase();

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Выбор модели"
      right={
        <button
          type="button"
          className="ios-btn plain compact"
          onClick={() => {
            onClose();
            onOpenSettings();
          }}
        >
          <SlidersHorizontal style={{ width: 16, height: 16 }} />
          Провайдеры
        </button>
      }
    >
      <div style={{ display: "grid", gap: 12 }}>
        <SearchBar
          value={query}
          onChange={setQuery}
          placeholder="Поиск модели или провайдера"
        />
        {chatId && (
          <Section title="Глубина рассуждений (Thinking)">
            <div style={{ padding: "8px 12px", display: "grid", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--ios-label-secondary)" }}>
                <Brain size={14} />
                <span>Для Claude Thinking, OpenAI o-серии / GPT-5, Gemini 2.5 и DeepSeek R1</span>
              </div>
              <SegmentedControl<"off" | "low" | "medium" | "high">
                label="Глубина рассуждений"
                value={thinking}
                onChange={(lvl) => void saveThinking(lvl)}
                options={[
                  { value: "off", label: "Выкл" },
                  { value: "low", label: "Низк." },
                  { value: "medium", label: "Средн." },
                  { value: "high", label: "Высок." },
                ]}
              />
            </div>
          </Section>
        )}
        {groups.length > 0 && chatId && (
          <Section title="Группы моделей (авто-фаллбэк + Vision)">
            {groups.map((g) => (
              <Row
                key={g.id}
                icon={<Layers />}
                iconBg="#5856d6"
                title={g.name}
                subtitle={g.members.map((m) => m.model).join(" → ")}
                onClick={() => void pickGroup(g)}
                trailing={busy === `group:${g.id}` ? <Spinner /> : undefined}
              />
            ))}
          </Section>
        )}
        {!groups.length && onOpenGroups && (
          <button
            type="button"
            className="ios-btn tinted compact"
            onClick={() => {
              onClose();
              onOpenGroups();
            }}
          >
            <Layers size={14} />
            Создать группу с авто-фаллбэком
          </button>
        )}
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: "var(--ios-footnote)",
            color: "var(--ios-label-secondary)",
            padding: "0 4px",
          }}
        >
          <input
            type="checkbox"
            checked={showAll}
            onChange={(e) => setShowAll(e.target.checked)}
          />
          Показать не-чатовые и скрытые модели
        </label>

        {loading && (
          <div style={{ display: "flex", justifyContent: "center", padding: 24 }}>
            <Spinner />
          </div>
        )}

        {!loading && !providers.length && (
          <Section title="Нет подключений">
            <Row
              icon={<Sparkles />}
              iconBg="var(--ios-accent)"
              title="Добавить AI-провайдера"
              subtitle="OpenAI, Anthropic, Gemini, OpenRouter, xAI, Kimi, Copilot или локальный Ollama"
              chevron
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
            />
          </Section>
        )}

        {providers.map((p) => {
          const fetched = (modelsByPid[p.id] || []).filter(
            (m) =>
              (showAll || (!m.hidden && m.is_chat)) &&
              (!q ||
                m.model_id.toLowerCase().includes(q) ||
                m.name.toLowerCase().includes(q) ||
                p.name.toLowerCase().includes(q)),
          );
          const list = fetched.length
            ? fetched
            : !q ||
                p.model.toLowerCase().includes(q) ||
                p.name.toLowerCase().includes(q)
              ? [
                  {
                    id: p.id,
                    provider_id: p.id,
                    model_id: p.model,
                    name: p.model,
                    owned_by: p.kind,
                    context_window: 128000,
                    supports_reasoning: false,
                    is_chat: true,
                    hidden: false,
                  },
                ]
              : [];
          if (!list.length) return null;
          return (
            <Section
              key={p.id}
              title={`${p.name}${p.is_default ? " · Основной" : ""}`}
            >
              {list.slice(0, 40).map((m) => {
                const selected = p.is_default && m.model_id === currentModel;
                return (
                  <Row
                    key={`${p.id}:${m.model_id}`}
                    icon={<Cpu />}
                    iconBg={selected ? "var(--ios-accent)" : "var(--ios-label-secondary)"}
                    title={m.name}
                    subtitle={
                      <span>
                        {m.model_id} · {fmtCtx(m.context_window)}
                        {m.supports_reasoning ? " · Рассуждения" : ""}
                        {p.prompt_cache ? " · Prompt Cache" : ""}
                      </span>
                    }
                    trailing={
                      busy === `${p.id}:${m.model_id}` ? (
                        <Spinner />
                      ) : selected ? (
                        <Check style={{ color: "var(--ios-accent)" }} />
                      ) : null
                    }
                    onClick={() => void pickModel(p, m.model_id)}
                  />
                );
              })}
            </Section>
          );
        })}
      </div>
    </Sheet>
  );
}
