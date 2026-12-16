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
  running: "Running",
  done: "Done",
  failed: "Error",
  timeout: "Timed out",
  busy: "No free slots",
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
        : "Failed to load data. Check the fields and try again.",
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
            "Failed to load providers. A specialist model cannot be chosen while the catalog is unavailable.",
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
          setError("Failed to load the provider model catalog.");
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
          : "Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void update();
  }, [chatId]);
  // Full profile payload: PUT accepts enabled and model_chain along
  // with the other fields, so the toggle in the list sends the same set.
  const profilePayload = (p: Profile) => ({
    name: p.name,
    members: p.members,
    instructions: p.instructions,
    description: p.description?.trim() || null,
    provider_id: p.instructions === null ? null : p.provider_id || null,
    model_id: p.instructions === null ? null : p.model_id || null,
    enabled: p.enabled ?? true,
    // Teams cannot have a chain (the backend rejects a non-empty one).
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
            Refresh
          </button>
        </div>
      )}
      {!state ? (
        busy && <p>Loading…</p>
      ) : (
        <>
          {chatId ? (
            <label>
              Executor in this chat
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
                  Regular reply · disable inheritance
                </option>
                <option value="default:inherit">
                  Inherit the global choice
                </option>
                {state.default?.enabled &&
                  state.default.profile_id &&
                  profiles.some((p) => p.id === state.default!.profile_id) && (
                    <option value={`default:${state.default.profile_id}`}>
                      Default ·{" "}
                      {
                        profiles.find((p) => p.id === state.default!.profile_id)
                          ?.name
                      }
                    </option>
                  )}
                {agents.length > 0 && (
                  <optgroup label="Specialists">
                    {agents.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.enabled === false ? " · disabled" : ""}
                      </option>
                    ))}
                  </optgroup>
                )}
                {teams.length > 0 && (
                  <optgroup label="Teams">
                    {teams.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.members.length} people
                        {p.enabled === false ? " · disabled" : ""}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
          ) : (
            <p>Open a saved chat to assign an executor.</p>
          )}
          {chatId && (
            <p>
              {current?.members.length
                ? `Up to ${current.members.length + 1} model calls: parallel replies and synthesis.`
                : "One model call."}{" "}
              The choice applies at run time, including on a schedule.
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
                {["Agents", "Teams", "Runs"][i]}
              </button>
            ))}
          </div>
          {tab === "trace" ? (
            <>
              <div className="mt-row">
                <p>Latest 50 steps · fragments up to 4,000 characters</p>
                <button
                  type="button"
                  aria-label="Refresh runs"
                  disabled={busy}
                  onClick={() => update()}
                >
                  <RefreshCw />
                </button>
              </div>
              {!runs.size && <p>No specialist runs in this chat yet.</p>}
              {[...runs].map(([id, steps]) => (
                <details key={id} className="mt-card">
                  <summary>
                    {steps[0].profile} ·{" "}
                    {new Date(steps[0].created_at).toLocaleString("en-US")}
                    <p>{steps[0].prompt}</p>
                  </summary>
                  {steps.map((s) => (
                    <details key={s.step}>
                      <summary>
                        {s.step}. {s.name} · {labels[s.status]}{" "}
                        {s.elapsed_ms !== null &&
                          `· ${(s.elapsed_ms / 1000).toFixed(1)} s`}
                      </summary>
                      <div className="mt-text">{s.output || "No reply"}</div>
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
                {team ? "Team name" : "Specialist name"}
                <input
                  required
                  disabled={busy}
                  maxLength={60}
                  value={draft.name}
                  placeholder={team ? "Editorial board" : "Editor"}
                  onChange={(e) => edit({ ...draft, name: e.target.value })}
                />
              </label>
              <label>
                Description · {draft.description?.length ?? 0} / 200
                <input
                  disabled={busy}
                  maxLength={200}
                  value={draft.description ?? ""}
                  placeholder={
                    team
                      ? "When to use this team"
                      : "When to use this specialist"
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
                Enabled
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
                    Built-in
                  </span>
                )}
                <small>
                  A disabled {team ? "team profile" : "specialist"} does not
                  take part in runs.
                </small>
              </label>
              {!team && (
                <>
                  <label>
                    Model provider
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
                      <option value="">Chat model</option>
                      {providers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {draft.provider_id && (
                    <label>
                      Specialist model
                      <select
                        required
                        disabled={busy}
                        value={draft.model_id ?? ""}
                        onChange={(e) =>
                          edit({ ...draft, model_id: e.target.value || null })
                        }
                      >
                        <option value="">Choose a model</option>
                        {draft.model_id &&
                          !catalog.some(
                            (m) => m.model_id === draft.model_id,
                          ) && (
                            <option value={draft.model_id}>
                              {draft.model_id} (not in catalog)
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
                      Model chain · {(draft.model_chain ?? []).length} of 8
                    </legend>
                    <p>
                      Models by priority: if the main one is unavailable, the specialist
                      moves to the next one in the chain. An empty chain means only the
                      model above.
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
                          aria-label={`Up: ${model}`}
                          style={{ minWidth: 44, minHeight: 44 }}
                          onClick={() => moveInChain(i, -1)}
                        >
                          <ArrowUp />
                        </button>
                        <button
                          type="button"
                          disabled={i === chain.length - 1}
                          aria-label={`Down: ${model}`}
                          style={{ minWidth: 44, minHeight: 44 }}
                          onClick={() => moveInChain(i, 1)}
                        >
                          <ArrowDown />
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove from chain: ${model}`}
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
                          aria-label="Model from the provider catalog"
                          style={{ flex: 1, minWidth: 0, minHeight: 44 }}
                          value={chainPick}
                          onChange={(e) => setChainPick(e.target.value)}
                        >
                          <option value="">Model from catalog…</option>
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
                          Add
                        </button>
                      </div>
                    ) : (
                      <p>
                        Choose a provider above to add models from its
                        catalog, or type a name manually.
                      </p>
                    )}
                    <div className="mt-row">
                      <input
                        aria-label="Model name manually"
                        placeholder="Model name manually"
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
                        Add
                      </button>
                    </div>
                  </fieldset>
                </>
              )}
              {team ? (
                <fieldset disabled={busy}>
                  <legend>Specialists · {draft.members.length} of 4</legend>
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
                        {a.enabled === false ? " · disabled" : ""}
                        {a.builtin_key ? " · built-in" : ""}
                      </label>
                    );
                  })}
                </fieldset>
              ) : (
                <label>
                  Instructions · {draft.instructions?.length} / 3000
                  <textarea
                    required
                    disabled={busy}
                    maxLength={3000}
                    rows={5}
                    placeholder="Check the logic of the text and suggest clearer wording. Keep the author's tone."
                    value={draft.instructions ?? ""}
                    onChange={(e) =>
                      edit({ ...draft, instructions: e.target.value })
                    }
                  />
                </label>
              )}
              <p>
                The profile is shared across all chats. After saving, choose it in the
                list of executors.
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
                  Save
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    edit(undefined);
                    setError("");
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
              {chatId && (
                <section
                  className="mt-card"
                  aria-label="Global sub-agent settings"
                >
                  <h3>Default for all new and regular chats</h3>
                  <label>
                    Global executor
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
                      <option value="">Regular reply (default)</option>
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
                    Apply the global choice
                  </label>
                  <small>
                    The change applies on the next run. An explicit choice in a
                    specific chat always takes priority; "Regular reply"
                    keeps the override and disables global inheritance in
                    this chat.
                  </small>
                </section>
              )}
              <p>
                {team
                  ? "Combine 2 to 4 specialists. Each will receive the chat context and carry out its instructions."
                  : "Give each specialist a role, a description, and optionally its own model. Without a model choice, the chat model is used; team synthesis always uses the chat model."}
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
                {team ? "Build a team" : "Create a specialist"}
              </button>
              <button
                type="button"
                disabled={busy}
                style={{ minHeight: 44 }}
                onClick={() => {
                  if (
                    window.confirm(
                      "Restore the built-in specialists and default teams? Your custom profiles will not be touched.",
                    )
                  )
                    void update("/restore-defaults", "POST", {});
                }}
              >
                <RotateCcw /> Restore defaults
              </button>
              {team && agents.length < 2 && (
                <p>First create two specialists on the "Agents" tab.</p>
              )}
              {profiles.length >= 50 && <p>The limit of 50 profiles has been reached.</p>}
              {(team ? teams : agents).map((p) => (
                <div
                  className="mt-card mt-row"
                  key={p.id}
                  style={p.enabled === false ? { opacity: 0.55 } : undefined}
                >
                  {team ? <UsersRound /> : <UserRound />}
                  <div className="mt-main">
                    {p.name}
                    {p.id === state.selected && <b> · selected</b>}
                    {p.enabled === false && <b> · disabled</b>}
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
                        Built-in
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
                        {p.model_id ? `Model: ${p.model_id}` : "Chat model"}
                        {(p.model_chain ?? []).length > 0 &&
                          ` · chain: ${(p.model_chain ?? []).join(" → ")}`}
                      </small>
                    )}
                  </div>
                  <label
                    className="mt-row"
                    style={{ minHeight: 44, flex: "none" }}
                    aria-label={`Enabled: ${p.name}`}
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
                    aria-label={"Edit: " + p.name}
                    onClick={() =>
                      edit({
                        ...p,
                        enabled: p.enabled ?? true,
                        // Teams cannot have a chain (the backend rejects a non-empty one).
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
                    aria-label={"Delete: " + p.name}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Delete "${p.name}"? All chats with this executor will return to regular replies.`,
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
