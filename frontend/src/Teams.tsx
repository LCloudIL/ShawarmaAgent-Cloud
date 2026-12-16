import { useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  UserRound,
  UsersRound,
  X,
} from "lucide-react";
import "./Teams.css";

type Profile = {
  id: string;
  name: string;
  instructions: string | null;
  description?: string | null;
  provider_id?: string | null;
  model_id?: string | null;
  enabled?: boolean;
  builtin_key?: string | null;
  model_chain?: string[];
  members: string[];
};
type Provider = { id: string; name: string; model: string };
type CatalogModel = {
  model_id: string;
  name: string;
  is_chat: boolean;
  hidden: boolean;
};
const labels = {
  running: "В работе",
  done: "Готово",
  failed: "Ошибка",
  timeout: "Время вышло",
  busy: "Нет свободных слотов",
};
type Step = {
  job_id: string;
  created_at: string;
  prompt: string;
  profile: string;
  step: number;
  name: string;
  status: keyof typeof labels;
  elapsed_ms: number | null;
  output: string | null;
};
type State = {
  profiles: Profile[];
  selected: string | null;
  override?: string | null;
  override_set?: boolean;
  default?: { profile_id: string | null; enabled: boolean };
  trace: Step[];
};

async function api(path: string, method = "GET", body?: object) {
  const r = await fetch("/api/teams" + path, {
    method,
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok || !data)
    throw Error(
      typeof data?.detail === "string"
        ? data.detail
        : "Не удалось загрузить данные. Проверьте поля и повторите попытку.",
    );
  return data;
}

export default function Teams({ chatId }: { chatId: string }) {
  return <Panel key={chatId} chatId={chatId} />;
}

function Panel({ chatId }: { chatId: string }) {
  const [state, setState] = useState<State>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, edit] = useState<Profile>();
  const [tab, setTab] = useState<"agents" | "teams" | "trace">("agents");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [catalog, setCatalog] = useState<CatalogModel[]>([]);
  const [chainPick, setChainPick] = useState("");
  const [chainManual, setChainManual] = useState("");
  useEffect(() => {
    if (!draft || draft.instructions === null) return;
    let live = true;
    fetch("/api/providers", { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw Error("providers");
        return r.json();
      })
      .then((d) => live && setProviders(d.items || []))
      .catch(() => {
        if (live) {
          setProviders([]);
          setError(
            "Не удалось загрузить провайдеров. Модель специалиста выбрать нельзя, пока каталог недоступен.",
          );
        }
      });
    return () => {
      live = false;
    };
  }, [!!draft]);
  useEffect(() => {
    const pid = draft?.provider_id;
    if (!pid) {
      setCatalog([]);
      return;
    }
    let live = true;
    fetch("/api/providers/" + encodeURIComponent(pid) + "/models", {
      cache: "no-store",
    })
      .then(async (r) => {
        if (!r.ok) throw Error("catalog");
        return r.json();
      })
      .then(
        (d) =>
          live &&
          setCatalog(
            (d.items || []).filter((m: CatalogModel) => m.is_chat && !m.hidden),
          ),
      )
      .catch(() => {
        if (live) {
          setCatalog([]);
          setError("Не удалось загрузить каталог моделей провайдера.");
        }
      });
    return () => {
      live = false;
    };
  }, [draft?.provider_id]);
  async function update(path?: string, method?: string, body?: object) {
    setBusy(true);
    setError("");
    try {
      if (path) {
        await api(path, method, body);
        edit(undefined);
      }
      setState(
        await api(chatId ? "?chat_id=" + encodeURIComponent(chatId) : ""),
      );
    } catch (e) {
      setError(
        e instanceof Error && e.name === "Error"
          ? e.message
          : "Проверьте подключение и повторите попытку.",
      );
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void update();
  }, [chatId]);
  // Полный payload профиля: PUT принимает enabled и model_chain наряду
  // с остальными полями, поэтому toggle из списка шлёт тот же набор.
  const profilePayload = (p: Profile) => ({
    name: p.name,
    members: p.members,
    instructions: p.instructions,
    description: p.description?.trim() || null,
    provider_id: p.instructions === null ? null : p.provider_id || null,
    model_id: p.instructions === null ? null : p.model_id || null,
    enabled: p.enabled ?? true,
    // У команд цепочки быть не может (backend отклоняет непустую).
    model_chain: p.instructions === null ? [] : (p.model_chain ?? []),
  });
  const moveInChain = (index: number, delta: number) => {
    if (!draft) return;
    const chain = [...(draft.model_chain ?? [])];
    const target = index + delta;
    if (target < 0 || target >= chain.length) return;
    [chain[index], chain[target]] = [chain[target], chain[index]];
    edit({ ...draft, model_chain: chain });
  };
  const addToChain = (model: string) => {
    if (!draft || !model.trim()) return;
    const chain = draft.model_chain ?? [];
    if (chain.includes(model.trim()) || chain.length >= 8) return;
    edit({ ...draft, model_chain: [...chain, model.trim()] });
  };
  const profiles = state?.profiles ?? [];
  const agents = profiles.filter((p) => p.instructions !== null);
  const teams = profiles.filter((p) => p.instructions === null);
  const effective = state?.override_set
    ? state.override
    : state?.default?.enabled
      ? state.default.profile_id
      : state?.selected;
  const current = profiles.find((p) => p.id === effective);
  const runs = new Map<string, Step[]>();
  for (const step of state?.trace ?? []) {
    if (!runs.has(step.job_id)) runs.set(step.job_id, []);
    runs.get(step.job_id)!.push(step);
  }
  const team = tab === "teams";
  return (
    <div className="mint-teams" aria-busy={busy}>
      {error && (
        <div role="alert">
          {error}
          <button type="button" disabled={busy} onClick={() => update()}>
            Обновить
          </button>
        </div>
      )}
      {!state ? (
        busy && <p>Загрузка…</p>
      ) : (
        <>
          {chatId ? (
            <label>
              Исполнитель в этом чате
              <select
                disabled={busy || !!draft}
                value={
                  state.override_set
                    ? (effective ?? "none")
                    : state.default?.enabled && state.default.profile_id
                      ? `default:${state.default.profile_id}`
                      : "none"
                }
                onChange={(e) =>
                  update("/selection/" + encodeURIComponent(chatId), "PUT", {
                    profile_id: e.target.value.startsWith("default:")
                      ? null
                      : e.target.value === "none"
                        ? null
                        : e.target.value || null,
                    override_set: e.target.value !== "default:inherit",
                  })
                }
              >
                <option value="none">
                  Обычный ответ · отключить наследование
                </option>
                <option value="default:inherit">
                  Наследовать глобальный выбор
                </option>
                {state.default?.enabled &&
                  state.default.profile_id &&
                  profiles.some((p) => p.id === state.default!.profile_id) && (
                    <option value={`default:${state.default.profile_id}`}>
                      По умолчанию ·{" "}
                      {
                        profiles.find((p) => p.id === state.default!.profile_id)
                          ?.name
                      }
                    </option>
                  )}
                {agents.length > 0 && (
                  <optgroup label="Специалисты">
                    {agents.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.enabled === false ? " · выключен" : ""}
                      </option>
                    ))}
                  </optgroup>
                )}
                {teams.length > 0 && (
                  <optgroup label="Команды">
                    {teams.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.members.length} чел.
                        {p.enabled === false ? " · выключена" : ""}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
          ) : (
            <p>Откройте сохранённый чат, чтобы назначить исполнителя.</p>
          )}
          {chatId && (
            <p>
              {current?.members.length
                ? `До ${current.members.length + 1} вызовов модели: параллельные ответы и синтез.`
                : "Один вызов модели."}{" "}
              Выбор действует при запуске, в том числе по расписанию.
            </p>
          )}
          <div className="mt-tabs">
            {(["agents", "teams", "trace"] as const).map((t, i) => (
              <button
                type="button"
                key={t}
                disabled={busy || !!draft}
                aria-pressed={tab === t}
                onClick={() => {
                  setTab(t);
                  setError("");
                  if (t === "trace") void update();
                }}
              >
                {["Агенты", "Команды", "Запуски"][i]}
              </button>
            ))}
          </div>
          {tab === "trace" ? (
            <>
              <div className="mt-row">
                <p>Последние 50 шагов · фрагменты до 4 000 знаков</p>
                <button
                  type="button"
                  aria-label="Обновить запуски"
                  disabled={busy}
                  onClick={() => update()}
                >
                  <RefreshCw />
                </button>
              </div>
              {!runs.size && <p>В этом чате ещё нет запусков специалистов.</p>}
              {[...runs].map(([id, steps]) => (
                <details key={id} className="mt-card">
                  <summary>
                    {steps[0].profile} ·{" "}
                    {new Date(steps[0].created_at).toLocaleString("ru-RU")}
                    <p>{steps[0].prompt}</p>
                  </summary>
                  {steps.map((s) => (
                    <details key={s.step}>
                      <summary>
                        {s.step}. {s.name} · {labels[s.status]}{" "}
                        {s.elapsed_ms !== null &&
                          `· ${(s.elapsed_ms / 1000).toFixed(1)} с`}
                      </summary>
                      <div className="mt-text">{s.output || "Нет ответа"}</div>
                    </details>
                  ))}
                </details>
              ))}
            </>
          ) : draft ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void update(
                  "/profiles" + (draft.id ? "/" + draft.id : ""),
                  draft.id ? "PUT" : "POST",
                  profilePayload(draft),
                );
              }}
            >
              <label>
                {team ? "Название команды" : "Имя специалиста"}
                <input
                  required
                  disabled={busy}
                  maxLength={60}
                  value={draft.name}
                  placeholder={team ? "Редколлегия" : "Редактор"}
                  onChange={(e) => edit({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                Описание · {draft.description?.length ?? 0} / 200
                <input
                  disabled={busy}
                  maxLength={200}
                  value={draft.description ?? ""}
                  placeholder={
                    team
                      ? "Когда использовать эту команду"
                      : "Когда использовать этого специалиста"
                  }
                  onChange={(e) =>
                    edit({ ...draft, description: e.target.value })
                  }
                />
              </label>
              <label className="mt-row" style={{ minHeight: 44 }}>
                <input
                  type="checkbox"
                  role="switch"
                  disabled={busy}
                  checked={draft.enabled ?? true}
                  onChange={(e) =>
                    edit({ ...draft, enabled: e.target.checked })
                  }
                />
                Включён
                {draft.builtin_key && (
                  <span
                    style={{
                      fontSize: 12,
                      padding: "3px 8px",
                      borderRadius: 999,
                      border: "1px solid #51453c",
                      color: "var(--muted, #c9b8ab)",
                    }}
                  >
                    Встроенный
                  </span>
                )}
                <small>
                  Выключенный {team ? "профиль команды" : "специалист"} не
                  участвует в запусках.
                </small>
              </label>
              {!team && (
                <>
                  <label>
                    Провайдер модели
                    <select
                      disabled={busy}
                      value={draft.provider_id ?? ""}
                      onChange={(e) =>
                        edit({
                          ...draft,
                          provider_id: e.target.value || null,
                          model_id: null,
                        })
                      }
                    >
                      <option value="">Модель чата</option>
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {draft.provider_id && (
                    <label>
                      Модель специалиста
                      <select
                        required
                        disabled={busy}
                        value={draft.model_id ?? ""}
                        onChange={(e) =>
                          edit({ ...draft, model_id: e.target.value || null })
                        }
                      >
                        <option value="">Выберите модель</option>
                        {draft.model_id &&
                          !catalog.some(
                            (m) => m.model_id === draft.model_id,
                          ) && (
                            <option value={draft.model_id}>
                              {draft.model_id} (нет в каталоге)
                            </option>
                          )}
                        {catalog.map((m) => (
                          <option key={m.model_id} value={m.model_id}>
                            {m.name || m.model_id}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <fieldset disabled={busy}>
                    <legend>
                      Цепочка моделей · {(draft.model_chain ?? []).length} из 8
                    </legend>
                    <p>
                      Модели по приоритету: если основная недоступна, специалист
                      перейдёт к следующей в цепочке. Пустая цепочка — только
                      модель выше.
                    </p>
                    {(draft.model_chain ?? []).map((model, i, chain) => (
                      <div
                        className="mt-row"
                        key={model}
                        style={{ minHeight: 44 }}
                      >
                        <span style={{ flex: 1, minWidth: 0 }}>
                          {i + 1}. {model}
                        </span>
                        <button
                          type="button"
                          disabled={i === 0}
                          aria-label={`Выше: ${model}`}
                          style={{ minWidth: 44, minHeight: 44 }}
                          onClick={() => moveInChain(i, -1)}
                        >
                          <ArrowUp />
                        </button>
                        <button
                          type="button"
                          disabled={i === chain.length - 1}
                          aria-label={`Ниже: ${model}`}
                          style={{ minWidth: 44, minHeight: 44 }}
                          onClick={() => moveInChain(i, 1)}
                        >
                          <ArrowDown />
                        </button>
                        <button
                          type="button"
                          aria-label={`Убрать из цепочки: ${model}`}
                          style={{ minWidth: 44, minHeight: 44 }}
                          onClick={() =>
                            edit({
                              ...draft,
                              model_chain: chain.filter((_, j) => j !== i),
                            })
                          }
                        >
                          <X />
                        </button>
                      </div>
                    ))}
                    {draft.provider_id && catalog.length > 0 ? (
                      <div className="mt-row">
                        <select
                          aria-label="Модель из каталога провайдера"
                          style={{ flex: 1, minWidth: 0, minHeight: 44 }}
                          value={chainPick}
                          onChange={(e) => setChainPick(e.target.value)}
                        >
                          <option value="">Модель из каталога…</option>
                          {catalog
                            .filter(
                              (m) =>
                                !(draft.model_chain ?? []).includes(m.model_id),
                            )
                            .map((m) => (
                              <option key={m.model_id} value={m.model_id}>
                                {m.name || m.model_id}
                              </option>
                            ))}
                        </select>
                        <button
                          type="button"
                          disabled={!chainPick}
                          style={{ minHeight: 44 }}
                          onClick={() => {
                            addToChain(chainPick);
                            setChainPick("");
                          }}
                        >
                          Добавить
                        </button>
                      </div>
                    ) : (
                      <p>
                        Выберите провайдера выше, чтобы добавлять модели из его
                        каталога, или впишите имя вручную.
                      </p>
                    )}
                    <div className="mt-row">
                      <input
                        aria-label="Имя модели вручную"
                        placeholder="Имя модели вручную"
                        style={{ flex: 1, minWidth: 0, minHeight: 44 }}
                        value={chainManual}
                        autoCapitalize="off"
                        autoCorrect="off"
                        spellCheck={false}
                        onChange={(e) => setChainManual(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addToChain(chainManual);
                            setChainManual("");
                          }
                        }}
                      />
                      <button
                        type="button"
                        disabled={!chainManual.trim()}
                        style={{ minHeight: 44 }}
                        onClick={() => {
                          addToChain(chainManual);
                          setChainManual("");
                        }}
                      >
                        Добавить
                      </button>
                    </div>
                  </fieldset>
                </>
              )}
              {team ? (
                <fieldset disabled={busy}>
                  <legend>Специалисты · {draft.members.length} из 4</legend>
                  {agents.map((a) => {
                    const checked = draft.members.includes(a.id);
                    return (
                      <label className="mt-row" key={a.id}>
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!checked && draft.members.length >= 4}
                          onChange={() =>
                            edit({
                              ...draft,
                              members: checked
                                ? draft.members.filter((id) => id !== a.id)
                                : [...draft.members, a.id],
                            })
                          }
                        />
                        {a.name}
                        {a.enabled === false ? " · выключен" : ""}
                        {a.builtin_key ? " · встроенный" : ""}
                      </label>
                    );
                  })}
                </fieldset>
              ) : (
                <label>
                  Инструкция · {draft.instructions?.length} / 3000
                  <textarea
                    required
                    disabled={busy}
                    maxLength={3000}
                    rows={5}
                    placeholder="Проверь логику текста, предложи более ясные формулировки. Сохрани авторский тон."
                    value={draft.instructions ?? ""}
                    onChange={(e) =>
                      edit({ ...draft, instructions: e.target.value })
                    }
                  />
                </label>
              )}
              <p>
                Профиль общий для всех чатов. После сохранения выберите его в
                списке исполнителей.
              </p>
              <div className="mt-row">
                <button
                  className="primary"
                  type="submit"
                  disabled={
                    busy ||
                    !draft.name.trim() ||
                    (team
                      ? draft.members.length < 2
                      : !draft.instructions?.trim() ||
                        (!!draft.provider_id && !draft.model_id))
                  }
                >
                  Сохранить
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    edit(undefined);
                    setError("");
                  }}
                >
                  Отмена
                </button>
              </div>
            </form>
          ) : (
            <>
              {chatId && (
                <section
                  className="mt-card"
                  aria-label="Глобальные настройки субагентов"
                >
                  <h3>По умолчанию для всех новых и обычных чатов</h3>
                  <label>
                    Глобальный исполнитель
                    <select
                      disabled={busy || !!draft}
                      value={state.default?.profile_id ?? ""}
                      onChange={(e) =>
                        update("/default", "PUT", {
                          profile_id: e.target.value || null,
                          enabled: state.default?.enabled ?? true,
                        })
                      }
                    >
                      <option value="">Обычный ответ (по умолчанию)</option>
                      {[...agents, ...teams].map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      disabled={busy || !!draft}
                      checked={state.default?.enabled ?? true}
                      onChange={(e) =>
                        update("/default", "PUT", {
                          profile_id: state.default?.profile_id ?? null,
                          enabled: e.target.checked,
                        })
                      }
                    />{" "}
                    Применять глобальный выбор
                  </label>
                  <small>
                    Изменение действует на следующем запуске. Явный выбор в
                    конкретном чате всегда приоритетнее; «Обычный ответ»
                    сохраняет override и отключает глобальное наследование в
                    этом чате.
                  </small>
                </section>
              )}
              <p>
                {team
                  ? "Объедините от 2 до 4 специалистов. Каждый получит контекст чата и выполнит свою инструкцию."
                  : "Задайте каждому специалисту роль, описание и, при желании, собственную модель. Без выбора модели используется модель чата; синтез команды — всегда модель чата."}
              </p>
              <button
                className="mt-new"
                type="button"
                disabled={
                  busy || profiles.length >= 50 || (team && agents.length < 2)
                }
                onClick={() =>
                  edit({
                    id: "",
                    name: "",
                    instructions: team ? null : "",
                    description: "",
                    provider_id: null,
                    model_id: null,
                    enabled: true,
                    builtin_key: null,
                    model_chain: [],
                    members: [],
                  })
                }
              >
                <Plus />
                {team ? "Собрать команду" : "Создать специалиста"}
              </button>
              <button
                type="button"
                disabled={busy}
                style={{ minHeight: 44 }}
                onClick={() => {
                  if (
                    window.confirm(
                      "Восстановить встроенных специалистов и команды по умолчанию? Ваши кастомные профили не тронутся.",
                    )
                  )
                    void update("/restore-defaults", "POST", {});
                }}
              >
                <RotateCcw /> Восстановить дефолтных
              </button>
              {team && agents.length < 2 && (
                <p>Сначала создайте двух специалистов на вкладке «Агенты».</p>
              )}
              {profiles.length >= 50 && <p>Достигнут лимит в 50 профилей.</p>}
              {(team ? teams : agents).map((p) => (
                <div
                  className="mt-card mt-row"
                  key={p.id}
                  style={p.enabled === false ? { opacity: 0.55 } : undefined}
                >
                  {team ? <UsersRound /> : <UserRound />}
                  <div className="mt-main">
                    {p.name}
                    {p.id === state.selected && <b> · выбран</b>}
                    {p.enabled === false && <b> · выключен</b>}
                    {p.builtin_key && (
                      <span
                        style={{
                          fontSize: 12,
                          marginLeft: 8,
                          padding: "3px 8px",
                          borderRadius: 999,
                          border: "1px solid #51453c",
                          color: "var(--muted, #c9b8ab)",
                        }}
                      >
                        Встроенный
                      </span>
                    )}
                    {p.description && <p>{p.description}</p>}
                    <p>
                      {p.instructions ||
                        p.members
                          .map((id) => agents.find((a) => a.id === id)?.name)
                          .join(" · ")}
                    </p>
                    {p.instructions !== null && (
                      <small>
                        {p.model_id ? `Модель: ${p.model_id}` : "Модель чата"}
                        {(p.model_chain ?? []).length > 0 &&
                          ` · цепочка: ${(p.model_chain ?? []).join(" → ")}`}
                      </small>
                    )}
                  </div>
                  <label
                    className="mt-row"
                    style={{ minHeight: 44, flex: "none" }}
                    aria-label={`Включён: ${p.name}`}
                  >
                    <input
                      type="checkbox"
                      role="switch"
                      disabled={busy}
                      checked={p.enabled ?? true}
                      onChange={(e) =>
                        void update("/profiles/" + p.id, "PUT", {
                          ...profilePayload(p),
                          enabled: e.target.checked,
                        })
                      }
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={"Изменить: " + p.name}
                    onClick={() =>
                      edit({
                        ...p,
                        enabled: p.enabled ?? true,
                        // У команд цепочки быть не может (backend отклоняет непустую).
                        model_chain:
                          p.instructions === null ? [] : (p.model_chain ?? []),
                      })
                    }
                  >
                    <Pencil />
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={"Удалить: " + p.name}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Удалить «${p.name}»? Все чаты с этим исполнителем вернутся к обычным ответам.`,
                        )
                      )
                        void update("/profiles/" + p.id, "DELETE");
                    }}
                  >
                    <Trash2 />
                  </button>
                </div>
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}
