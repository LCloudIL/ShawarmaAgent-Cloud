import { useEffect, useState } from "react";
import { Search, Check, ChevronRight, Settings2, Layers } from "lucide-react";
import { Sheet } from "../ui/components";
import { api, message } from "./data";

type Profile = {
  id: string;
  source: string;
  model: string;
  name: string;
  input_rate: string | null;
  output_rate: string | null;
};
type Config = {
  profiles: Profile[];
  selected: string;
  thinking_level: string;
  budget: string | null;
};
type Provider = {
  id: string;
  name: string;
  model: string;
  is_default: boolean;
};
type Model = {
  model_id: string;
  name: string;
  is_chat: boolean;
  hidden: boolean;
  context_window?: number | null;
  max_output?: number | null;
  supports_reasoning?: boolean | null;
};
type Group = { id: string; name: string; members: { model: string }[] };
// Exact large limits: 1024000 -> "1024K", anything not divisible by 1000
// is shown as the full number instead of a lossy rounded K value.
export const formatTokens = (n: number) =>
  n >= 1000 && n % 1000 === 0
    ? `${n / 1000}K`
    : n.toLocaleString("ru-RU");
type Props = {
  open: boolean;
  chatId: string;
  currentModel: string;
  onClose: () => void;
  onChanged: () => void;
  onOpenSettings: () => void;
  onOpenGroups: () => void;
  createChat: () => Promise<string>;
};
export default function ModelSheet({
  open,
  chatId,
  currentModel,
  onClose,
  onChanged,
  onOpenSettings,
  onOpenGroups,
  createChat,
}: Props) {
  const [providers, load] = useState<Provider[]>([]),
    [sets, group] = useState<Group[]>([]),
    [models, fill] = useState<Record<string, Model[]>>({});
  const [query, filter] = useState(""),
    [all, show] = useState(false),
    [loading, wait] = useState(true),
    [busy, save] = useState(false),
    [err, warn] = useState("");
  const [selection, selected] = useState<Config>();
  useEffect(() => {
    if (!open) return;
    let live = true;
    filter("");
    warn("");
    wait(true);
    selected(undefined);
    load([]);
    group([]);
    fill({});
    Promise.all([
      api<{ items: Provider[] }>("providers"),
      api<{ groups: Group[] }>("model-groups").catch(() => ({ groups: [] })),
      chatId ? api<Config>("models/" + chatId) : undefined,
    ])
      .then(async ([p, g, c]) => {
        if (!live) return;
        const items = p.items || [];
        load(items);
        group(g.groups || []);
        selected(c);
        const rows = await Promise.all(
          items.map(async (x) => {
            const result = await api<{ items: Model[] }>(
              "providers/" + x.id + "/models",
            ).catch(() => ({ items: [] }));
            return [x.id, result.items || []] as const;
          }),
        );
        if (live) fill(Object.fromEntries(rows));
      })
      .catch((e) => {
        if (live) warn(message(e));
      })
      .finally(() => {
        if (live) wait(false);
      });
    return () => {
      live = false;
    };
  }, [open, chatId]);
  const perform = async (fn: () => Promise<void>) => {
    if (busy) return;
    warn("");
    save(true);
    try {
      await fn();
    } catch (e) {
      warn(message(e));
    } finally {
      save(false);
    }
  };
  const choose = (source: string, model: string, name: string) =>
    perform(async () => {
      const cid = chatId || (await createChat());
      const config = await api<Config>("models/" + cid);
      const existing = config.profiles.find(
        (p) => p.source === source && p.model === model,
      );
      if (
        config.budget != null &&
        (existing?.input_rate == null || existing.output_rate == null)
      )
        throw Error(
          "Для этого чата задан бюджет. Сначала укажите тариф в разделе «Модели и расходы».",
        );
      await api("models/" + cid, "PUT", {
        id: existing?.id || "",
        source,
        model,
        name: (name || model).slice(0, 48),
        input_rate: existing?.input_rate ?? null,
        output_rate: existing?.output_rate ?? null,
        budget: config.budget ?? null,
      });
      onChanged();
      onClose();
    });
  const key = query.trim().toLowerCase();
  const match = (s: string) => s.toLowerCase().includes(key);
  const active = selection?.profiles.find((x) => x.id === selection.selected);
  const effectiveModel = active?.source.startsWith("vault:")
    ? models[active.source.slice(6)]?.find((m) => m.model_id === active.model)
    : undefined;
  return (
    <Sheet
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title="Модель чата"
    >
      <div className="d-model">
        <label className="ios-search">
          <Search size={18} />
          <input
            type="search"
            value={query}
            placeholder="Поиск по моделям"
            aria-label="Поиск по моделям"
            onChange={(e) => filter(e.target.value)}
          />
        </label>
        {err && <p role="alert">{err}</p>}
        {loading && <p role="status">Получаю список…</p>}
        {providers.map((p) => {
          const source = "vault:" + p.id;
          const rows = (
            models[p.id]?.length
              ? models[p.id]
              : ([
                  {
                    model_id: p.model,
                    name: p.model,
                    is_chat: true,
                    hidden: false,
                  },
                ] as Model[])
          ).filter(
            (m) =>
              m.model_id &&
              (all || (m.is_chat && !m.hidden)) &&
              match(`${p.name} ${m.name} ${m.model_id}`),
          );
          return (
            !!rows.length && (
              <section key={p.id}>
                <h3>{p.name}</h3>
                {rows.map((m) => (
                  <button
                    disabled={busy}
                    key={m.model_id}
                    onClick={() => choose(source, m.model_id, m.name)}
                  >
                    <span>
                      {m.name || m.model_id}
                      <small>
                        {m.model_id}
                        {m.context_window
                          ? " · " + formatTokens(m.context_window)
                          : " · контекст неизвестен"}
                        {m.supports_reasoning === true ? " · Рассуждения" : ""}
                        {m.supports_reasoning == null
                          ? " · capability неизвестна"
                          : ""}
                      </small>
                    </span>
                    {(active?.source === source ||
                      ((!active || active.source === "default") &&
                        p.is_default)) &&
                      currentModel === m.model_id && (
                        <Check aria-label="Выбрано" />
                      )}
                  </button>
                ))}
              </section>
            )
          );
        })}
        {sets
          .filter((g) => match(g.name))
          .map((g) => (
            <button
              key={g.id}
              disabled={busy}
              onClick={() =>
                choose("group:" + g.id, g.members[0]?.model || "auto", g.name)
              }
            >
              <Layers />
              {g.name}
            </button>
          ))}
        {!loading && !providers.length && (
          <p>Подключите провайдера, чтобы выбрать модель.</p>
        )}
        {active && (
          <section
            className="d-model-context"
            aria-label="Возможности текущей модели"
          >
            <strong>{active.name}</strong>
            <p>
              Контекст:{" "}
              {effectiveModel?.context_window
                ? `${formatTokens(effectiveModel.context_window)} токенов`
                : "неизвестен для этого provider"}
            </p>
            <p>
              Максимальный ответ:{" "}
              {effectiveModel?.max_output
                ? `${effectiveModel.max_output.toLocaleString("ru-RU")} токенов`
                : "неизвестен"}
            </p>
            <p>
              Рассуждения:{" "}
              {effectiveModel?.supports_reasoning === true
                ? "поддерживаются"
                : effectiveModel?.supports_reasoning === false
                  ? "не поддерживаются"
                  : "capability неизвестна"}
            </p>
          </section>
        )}
        <label>
          <input
            type="checkbox"
            checked={all}
            onChange={(e) => show(e.target.checked)}
          />{" "}
          Все модели, включая скрытые
        </label>
        {chatId && selection && (
          <label>
            Рассуждения
            <select
              disabled={busy}
              value={selection.thinking_level || "off"}
              onChange={(e) => {
                const v = e.target.value;
                void perform(async () => {
                  await api(`models/${chatId}/thinking`, "PUT", {
                    thinking_level: v,
                  });
                  selected({ ...selection, thinking_level: v });
                });
              }}
            >
              {["Выкл", "Низкие", "Средние", "Высокие"].map((label, i) => (
                <option key={i} value={["off", "low", "medium", "high"][i]}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <button disabled={busy} onClick={onOpenSettings}>
          <Settings2 />
          Модели и расходы
          <ChevronRight />
        </button>
        <button disabled={busy} onClick={onOpenGroups}>
          <Layers />
          Группы моделей
          <ChevronRight />
        </button>
      </div>
    </Sheet>
  );
}
