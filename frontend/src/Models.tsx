import { FormEvent, useEffect, useState } from "react";
import {
  Bot,
  Cloud,
  Cpu,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import "./Models.css";
import {
  Row,
  SearchBar,
  Section,
  SegmentedControl,
  Sheet,
  Spinner,
} from "./ui/components";

type Profile = {
  id: string;
  name: string;
  source: string;
  model: string;
  input_rate: string | null;
  output_rate: string | null;
};

type VaultConn = {
  id: string;
  name: string;
  kind: string;
  protocol: string;
  auth_type: "api_key" | "oauth";
  base_url: string;
  append_v1: boolean;
  api_format: "chat" | "responses";
  custom_user_agent: string;
  idle_timeout_seconds: number | null;
  region: string;
  plan: string;
  template_id: string;
  custom_url: boolean;
  model: string;
  key_hint: string;
  prompt_cache: boolean;
  is_default: boolean;
  oauth_manual: boolean;
  oauth_expires_at: string | null;
  models_fetched_at: string | null;
  models_count?: number;
  last_error?: string;
};

type ProviderModel = {
  id: string;
  provider_id: string;
  model_id: string;
  name: string;
  owned_by: string;
  context_window: number | null;
  max_output: number | null;
  supports_reasoning: boolean | null;
  input: string[];
  output: string[];
  is_chat: boolean;
  source: "provider" | "manual";
  hidden: boolean;
  fetched_at: string | null;
};

type TemplateEndpoint = {
  kind: string;
  protocol: "openai" | "anthropic";
  base_url: string;
  append_v1: boolean;
  region: string | null;
  plan: string;
  plan_label: string;
};

type ProviderTemplate = {
  id: string;
  name: string;
  group: "cloud" | "local";
  kind: string;
  voice_only?: boolean;
  allow_empty_key?: boolean;
  key_url: string;
  key_urls?: Record<string, string>;
  endpoints: TemplateEndpoint[];
};

type KindMeta = {
  label: string;
  subtitle?: string;
  protocol: string;
  default_url: string;
  default_model: string;
  auth_methods?: string[];
  url_required: boolean;
  supports_cache: boolean;
  supports_custom_url?: boolean;
  supports_responses_api?: boolean;
};

type VaultData = {
  items: VaultConn[];
  kinds: Record<string, KindMeta>;
  core_kinds?: string[];
  muse_models: string[];
  env_default: { provider: string; model: string; configured: boolean };
};

type Data = {
  sources: Record<string, string>;
  vault_sources?: Record<
    string,
    {
      id: string;
      name: string;
      kind: string;
      protocol: string;
      model: string;
      prompt_cache: boolean;
    }
  >;
  default_connection?: VaultConn | null;
  muse_models?: string[];
  profiles: Profile[];
  selected: string;
  budget: string | null;
  blocked: boolean;
  totals: {
    calls: number;
    unpriced: number;
    unknown: number;
    spent: string;
    inputs: number;
    outputs: number;
    cache_created?: number;
    cache_read?: number;
  };
  last: {
    model: string;
    input_tokens: number | null;
    output_tokens: number | null;
    cache_creation_tokens?: number | null;
    cache_read_tokens?: number | null;
    cost: string | null;
  } | null;
};

type Plan = "chatgpt" | "copilot";
type Subscription = {
  service: Plan;
  enabled: boolean;
  connected: boolean;
  detail: string;
  pending: { code: string; url: string; expires: number } | null;
};
type Subscriptions = Subscription[] | { items: Subscription[] };

const KIND_LABELS: Record<string, string> = {
  openai: "OpenAI",
  openai_compat: "OpenAI-совм.",
  anthropic: "Anthropic",
  anthropic_compat: "Anthropic-совм.",
  gemini: "Gemini",
  openrouter: "OpenRouter",
  xai: "xAI Grok",
  kimi: "Kimi Code",
  copilot: "GitHub Copilot",
  muse: "Muse API",
};

const KIND_COLORS: Record<string, string> = {
  openai: "#10a37f",
  anthropic: "#d97757",
  gemini: "#4285f4",
  openrouter: "#6366f1",
  xai: "#111111",
  kimi: "#0ea5e9",
  copilot: "#24292f",
  muse: "#0081fb",
};

const labels: Record<string, string> = {
  openai: "OpenAI",
  openai_chat: "OpenAI",
  openai_responses: "OpenAI Responses",
  anthropic: "Anthropic",
  gemini: "Gemini",
  muse: "Muse (Meta Model API)",
  chatgpt: "ChatGPT (подписка)",
  copilot: "GitHub Copilot",
  ui: "Настраивается в веб-интерфейсе",
};

const planNames: Record<Plan, string> = {
  chatgpt: "ChatGPT",
  copilot: "GitHub Copilot",
};

const money = (v: string | null) =>
  v === null
    ? "—"
    : "$" + Number(v).toLocaleString("ru-RU", { maximumFractionDigits: 4 });
const num = (v: number | null) =>
  v === null ? "—" : v.toLocaleString("ru-RU");
const ctxFmt = (n: number | null) =>
  n == null
    ? "контекст неизвестен"
    : n >= 1_000_000
      ? `${Math.round(n / 100_000) / 10}M`
      : `${Math.round(n / 1000)}K`;

function ProviderVault({ onChange }: { onChange: () => void }) {
  const [vault, setVault] = useState<VaultData>();
  const [templates, setTemplates] = useState<{
    cloud: ProviderTemplate[];
    local: ProviderTemplate[];
  }>({ cloud: [], local: [] });
  const [formOpen, setFormOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState<
    "type" | "credential" | "configure"
  >("type");
  const [tplSearch, setTplSearch] = useState("");
  const [activeTemplate, setActiveTemplate] = useState<ProviderTemplate | null>(
    null,
  );
  const [authTab, setAuthTab] = useState<"api_key" | "oauth">("api_key");
  const [showKey, setShowKey] = useState(false);
  const [oauthManual, setOauthManual] = useState(false);
  const [deviceInfo, setDeviceInfo] = useState<{
    state: string;
    user_code: string;
    verification_uri: string;
  } | null>(null);

  const [editId, setEditId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [appendV1, setAppendV1] = useState(true);
  const [apiFormat, setApiFormat] = useState<"chat" | "responses">("chat");
  const [customUA, setCustomUA] = useState("");
  const [region, setRegion] = useState("");
  const [plan, setPlan] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [model, setModel] = useState("gpt-4o-mini");
  const [apiKey, setApiKey] = useState("");
  const [promptCache, setPromptCache] = useState(false);
  const [isDefault, setIsDefault] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});

  // Provider models discovery state
  const [openModelsPid, setOpenModelsPid] = useState<string | null>(null);
  const [modelsMap, setModelsMap] = useState<Record<string, ProviderModel[]>>(
    {},
  );
  const [modelsNote, setModelsNote] = useState<Record<string, string>>({});
  const [modelsBusy, setModelsBusy] = useState<string | null>(null);
  const [modelSearch, setModelSearch] = useState("");
  const [showHiddenModels, setShowHiddenModels] = useState(false);
  const [manualModelId, setManualModelId] = useState("");
  const [manualModelName, setManualModelName] = useState("");
  const [manualCtx, setManualCtx] = useState("");
  const [detailModel, setDetailModel] = useState<ProviderModel | null>(null);

  const load = async () => {
    const [r, tr] = await Promise.all([
      fetch("/api/providers"),
      fetch("/api/provider-templates"),
    ]);
    if (r.ok) {
      const data: VaultData = await r.json();
      setVault(data);
      if (!data.items.length && !data.env_default.configured) {
        setFormOpen(true);
      }
    }
    if (tr.ok) {
      const td = await tr.json();
      setTemplates({ cloud: td.cloud || [], local: td.local || [] });
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const resetForm = (nextKind = "openai") => {
    const meta = vault?.kinds[nextKind];
    setEditId(null);
    setActiveTemplate(null);
    setName("");
    setKind(nextKind);
    setBaseUrl(meta?.default_url || "");
    setAppendV1(true);
    setApiFormat("chat");
    setCustomUA("");
    setRegion("");
    setPlan("");
    setTemplateId("");
    setModel(meta?.default_model || "");
    setApiKey("");
    setPromptCache(Boolean(meta?.supports_cache));
    setIsDefault(!vault?.items.length);
    setAuthTab(nextKind === "copilot" ? "oauth" : "api_key");
    setOauthManual(false);
    setDeviceInfo(null);
    setError("");
  };

  const applyKind = (nextKind: string) => {
    const canon =
      nextKind === "openai_compat"
        ? "openai"
        : nextKind === "anthropic_compat"
          ? "anthropic"
          : nextKind;
    const meta = vault?.kinds[canon];
    setKind(nextKind);
    if (!editId) {
      setBaseUrl(
        nextKind === "openai_compat" || nextKind === "anthropic_compat"
          ? ""
          : meta?.default_url || "",
      );
      setModel(meta?.default_model || "");
      setPromptCache(Boolean(meta?.supports_cache));
      setAuthTab(canon === "copilot" ? "oauth" : "api_key");
    }
  };

  const pickTemplate = (tpl: ProviderTemplate) => {
    const ep = tpl.endpoints.find((e) => e.kind === "chat") || tpl.endpoints[0];
    setActiveTemplate(tpl);
    setTemplateId(tpl.id);
    setName(tpl.name);
    setKind(ep.protocol === "anthropic" ? "anthropic" : tpl.kind || "openai");
    setBaseUrl(ep.base_url);
    setAppendV1(ep.append_v1);
    setRegion(ep.region || "");
    setPlan(ep.plan || "");
    setPromptCache(ep.protocol === "anthropic");
    setModel(
      tpl.id === "ollama"
        ? "llama3.3"
        : ep.protocol === "anthropic"
          ? "claude-sonnet-4-6"
          : "",
    );
    setAuthTab("api_key");
    setWizardStep("credential");
  };

  const startEdit = (item: VaultConn) => {
    setEditId(item.id);
    setName(item.name);
    setKind(item.kind);
    setBaseUrl(item.base_url);
    setAppendV1(item.append_v1);
    setApiFormat(item.api_format);
    setCustomUA(item.custom_user_agent || "");
    setRegion(item.region || "");
    setPlan(item.plan || "");
    setTemplateId(item.template_id || "");
    setModel(item.model);
    setApiKey("");
    setPromptCache(item.prompt_cache);
    setIsDefault(item.is_default);
    setError("");
    setNotice("");
    setFormOpen(true);
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      if (authTab === "oauth" && oauthManual && !editId) {
        const res = await fetch(`/api/oauth/${kind}/manual`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: name.trim() || KIND_LABELS[kind] || kind,
            base_url: baseUrl.trim(),
            bearer_token: apiKey.trim(),
            model: model.trim(),
          }),
        });
        const body = await res.json();
        if (!res.ok)
          throw new Error(body.detail || "Не удалось сохранить токен");
        setNotice("OAuth Bearer-токен сохранён (добавлен вручную).");
        setWizardOpen(false);
        setFormOpen(false);
        await load();
        onChange();
        return;
      }

      const payload = {
        name: name.trim(),
        kind,
        auth_type: authTab,
        base_url: baseUrl.trim(),
        append_v1: appendV1,
        api_format: apiFormat,
        custom_user_agent: customUA.trim(),
        region,
        plan,
        template_id: templateId,
        model: model.trim(),
        api_key: apiKey.trim(),
        prompt_cache: promptCache,
        is_default: isDefault,
      };
      const res = await fetch(
        editId ? `/api/providers/${editId}` : "/api/providers",
        {
          method: editId ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const body = await res.json();
      if (!res.ok) {
        setError(
          typeof body.detail === "string"
            ? body.detail
            : "Проверьте поля формы подключения.",
        );
        return;
      }
      setFormOpen(false);
      setWizardOpen(false);
      setEditId(null);
      setApiKey("");
      setNotice("Провайдер сохранён. Изменения действуют мгновенно.");
      await load();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка сохранения.");
    } finally {
      setBusy(false);
    }
  };

  const startOAuth = async (targetKind: string, providerId = "") => {
    setError("");
    setBusy(true);
    try {
      if (targetKind === "kimi" || targetKind === "copilot") {
        const res = await fetch(`/api/oauth/${targetKind}/device`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label: name.trim(), provider_id: providerId }),
        });
        const body = await res.json();
        if (!res.ok)
          throw new Error(body.detail || "Не удалось запустить Device OAuth");
        setDeviceInfo(body);
        setNotice("Откройте страницу входа и введите код устройства.");
      } else {
        const q = new URLSearchParams({
          label: name.trim(),
          provider_id: providerId,
        });
        const res = await fetch(`/api/oauth/${targetKind}/start?${q}`);
        const body = await res.json();
        if (!res.ok)
          throw new Error(body.detail || "Не удалось запустить OAuth");
        window.open(body.url, "_blank", "noopener,noreferrer");
        setNotice(
          "Открыто окно входа OAuth. После подтверждения нажмите «Обновить».",
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка OAuth");
    } finally {
      setBusy(false);
    }
  };

  const pollDevice = async () => {
    if (!deviceInfo) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/oauth/${kind}/device/poll`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: deviceInfo.state }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.detail || "Ошибка опроса");
      if (body.status === "connected") {
        setDeviceInfo(null);
        setWizardOpen(false);
        setNotice("Вход через OAuth завершён!");
        await load();
        onChange();
      } else {
        setNotice("Ожидаем подтверждение входа на странице провайдера…");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Ошибка Device OAuth");
    } finally {
      setBusy(false);
    }
  };

  const testConn = async (id: string) => {
    setTestResults((old) => ({
      ...old,
      [id]: { ok: true, text: "Проверяем подключение…" },
    }));
    const res = await fetch(`/api/providers/${id}/test`, { method: "POST" });
    const body = await res.json();
    if (body.ok) {
      const cacheInfo = body.cache_tokens
        ? ` · кеш: +${body.cache_tokens[0]} / чт. ${body.cache_tokens[1]}`
        : "";
      setTestResults((old) => ({
        ...old,
        [id]: {
          ok: true,
          text: `OK · ${body.latency_ms} мс · «${body.reply}»${cacheInfo}`,
        },
      }));
    } else {
      setTestResults((old) => ({
        ...old,
        [id]: { ok: false, text: body.error || "Ошибка подключения" },
      }));
    }
    await load();
  };

  const makeDefault = async (id: string) => {
    const res = await fetch(`/api/providers/${id}/default`, { method: "POST" });
    if (res.ok) {
      setNotice("Основной провайдер переключён мгновенно.");
      await load();
      onChange();
    }
  };

  const removeConn = async (id: string) => {
    const res = await fetch(`/api/providers/${id}`, { method: "DELETE" });
    if (res.ok) {
      setNotice("Подключение удалено.");
      await load();
      onChange();
    }
  };

  const loadModels = async (pid: string, forceRefresh = false) => {
    setOpenModelsPid(pid);
    if (forceRefresh) {
      setModelsBusy(pid);
      try {
        const res = await fetch(`/api/providers/${pid}/models/refresh`, {
          method: "POST",
        });
        const body = await res.json();
        setModelsMap((old) => ({ ...old, [pid]: body.items || [] }));
        setModelsNote((old) => ({
          ...old,
          [pid]: body.ok
            ? `Получено ${body.count} моделей`
            : body.error || "Не удалось получить список моделей",
        }));
        await load();
      } finally {
        setModelsBusy(null);
      }
      return;
    }
    const res = await fetch(`/api/providers/${pid}/models`);
    if (res.ok) {
      const body = await res.json();
      setModelsMap((old) => ({ ...old, [pid]: body.items || [] }));
      if (!body.items?.length) {
        setModelsNote((old) => ({
          ...old,
          [pid]: "Нажмите «Обновить» для загрузки списка моделей от провайдера",
        }));
      }
    }
  };

  const addManualModel = async (pid: string) => {
    if (!manualModelId.trim()) return;
    const res = await fetch(`/api/providers/${pid}/models`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: manualModelId.trim(),
        name: manualModelName.trim() || manualModelId.trim(),
        ...(Number(manualCtx) > 0 ? { context_window: Number(manualCtx) } : {}),
      }),
    });
    if (res.ok) {
      setManualModelId("");
      setManualModelName("");
      await loadModels(pid, false);
    }
  };

  const setProviderActiveModel = async (item: VaultConn, modelId: string) => {
    const res = await fetch(`/api/providers/${item.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: item.name,
        kind: item.kind,
        base_url: item.base_url,
        append_v1: item.append_v1,
        api_format: item.api_format,
        model: modelId,
        prompt_cache: item.prompt_cache,
        is_default: item.is_default,
      }),
    });
    if (res.ok) {
      setNotice(`Выбрана модель ${modelId}`);
      await load();
      onChange();
    }
  };

  const patchModel = async (
    m: ProviderModel,
    patch: Record<string, unknown>,
  ) => {
    const res = await fetch(`/api/models/${m.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const updated = await res.json();
      setDetailModel(updated);
      await loadModels(m.provider_id, false);
    }
  };

  const deleteManualModel = async (m: ProviderModel) => {
    const res = await fetch(`/api/models/${m.id}`, { method: "DELETE" });
    if (res.ok) {
      setDetailModel(null);
      await loadModels(m.provider_id, false);
    }
  };

  const canonKind =
    kind === "openai_compat"
      ? "openai"
      : kind === "anthropic_compat"
        ? "anthropic"
        : kind;
  const currentMeta = vault?.kinds[canonKind];
  const supportsCache = Boolean(currentMeta?.supports_cache);
  const supportsResponses = Boolean(currentMeta?.supports_responses_api);
  const supportsOAuth = Boolean(currentMeta?.auth_methods?.includes("oauth"));
  const qTpl = tplSearch.trim().toLowerCase();

  return (
    <div className="models">
      <div className="vault-header">
        <div>
          <h3>Провайдеры и API-ключи</h3>
          <p>
            Настраивай OpenAI, Anthropic (с Prompt Caching), Gemini, OpenRouter,
            xAI, Kimi Code, GitHub Copilot, шаблоны облаков и Ollama прямо здесь
            — без .env и перезапуска. Ключи шифруются AES-256-GCM.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="ios-btn secondary compact"
            data-testid="vault-wizard-open"
            onClick={() => {
              resetForm("openai");
              setWizardStep("type");
              setWizardOpen(true);
            }}
          >
            Каталог и мастер
          </button>
          <button
            type="button"
            className="ios-btn primary compact"
            data-testid="vault-add"
            onClick={() => {
              if (formOpen && !editId) {
                setFormOpen(false);
              } else {
                resetForm("openai");
                setFormOpen(true);
              }
            }}
          >
            {formOpen && !editId ? "Скрыть форму" : "+ Добавить провайдера"}
          </button>
        </div>
      </div>

      {notice && <div className="vault-test-ok">{notice}</div>}
      {error && <div className="vault-test-err">{error}</div>}

      {/* Connected providers list */}
      {vault && vault.items.length > 0 && (
        <div className="vault-list">
          {vault.items.map((item) => {
            const tr = testResults[item.id];
            const models = modelsMap[item.id] || [];
            const hiddenCount = models.filter((m) => m.hidden).length;
            const visibleModels = models.filter(
              (m) =>
                (showHiddenModels || (!m.hidden && m.is_chat)) &&
                (!modelSearch.trim() ||
                  m.model_id
                    .toLowerCase()
                    .includes(modelSearch.trim().toLowerCase()) ||
                  m.name
                    .toLowerCase()
                    .includes(modelSearch.trim().toLowerCase())),
            );
            return (
              <div
                key={item.id}
                className={
                  "vault-card" + (item.is_default ? " active-default" : "")
                }
              >
                <div className="vault-card-top">
                  <b>{item.name}</b>
                  <span className="ios-pill">
                    {KIND_LABELS[item.kind] || item.kind}
                  </span>
                  {item.api_format === "responses" && (
                    <span className="ios-pill accent">Responses API</span>
                  )}
                  {item.auth_type === "oauth" && (
                    <span className="ios-pill accent">
                      {item.oauth_manual ? "OAuth (вручную)" : "OAuth"}
                    </span>
                  )}
                  {item.prompt_cache && (
                    <span className="ios-pill green">Prompt Cache</span>
                  )}
                  {item.is_default && (
                    <span className="ios-pill accent">★ Основной</span>
                  )}
                  {item.last_error ? (
                    <span className="ios-pill red">Ошибка</span>
                  ) : (
                    <span className="ios-pill green">Активен</span>
                  )}
                </div>
                <div className="vault-meta">
                  Модель: <strong>{item.model}</strong> · Ключ:{" "}
                  <strong>{item.key_hint}</strong>
                  {item.base_url ? ` · URL: ${item.base_url}` : ""}
                  {item.models_count ? ` · Моделей: ${item.models_count}` : ""}
                </div>
                {item.last_error && (
                  <div className="vault-test-err">{item.last_error}</div>
                )}
                {tr && (
                  <div className={tr.ok ? "vault-test-ok" : "vault-test-err"}>
                    {tr.text}
                  </div>
                )}
                <div className="vault-actions">
                  {!item.is_default && (
                    <button
                      type="button"
                      data-testid="vault-make-default"
                      onClick={() => void makeDefault(item.id)}
                    >
                      Сделать основным
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="vault-test"
                    onClick={() => void testConn(item.id)}
                  >
                    Проверить
                  </button>
                  <button
                    type="button"
                    data-testid="vault-models-btn"
                    onClick={() =>
                      openModelsPid === item.id
                        ? setOpenModelsPid(null)
                        : void loadModels(item.id, false)
                    }
                  >
                    Модели {item.models_count ? `(${item.models_count})` : ""}
                  </button>
                  <button
                    type="button"
                    data-testid="vault-refresh-models"
                    onClick={() => void loadModels(item.id, true)}
                  >
                    {modelsBusy === item.id ? "Обновляем…" : "Обновить модели"}
                  </button>
                  {item.auth_type === "oauth" && !item.oauth_manual && (
                    <button
                      type="button"
                      onClick={() => void startOAuth(item.kind, item.id)}
                    >
                      Повторно войти
                    </button>
                  )}
                  <button type="button" onClick={() => startEdit(item)}>
                    Изменить
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => void removeConn(item.id)}
                  >
                    Удалить
                  </button>
                </div>

                {/* Discovered & manual models panel */}
                {openModelsPid === item.id && (
                  <div className="vault-models-box">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <span className="hint">
                        {modelsNote[item.id] ||
                          (item.models_fetched_at
                            ? `Обновлено: ${new Date(item.models_fetched_at).toLocaleString("ru-RU")}`
                            : "Список моделей")}
                      </span>
                      <label
                        className="hint"
                        style={{
                          display: "flex",
                          gap: 6,
                          alignItems: "center",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={showHiddenModels}
                          onChange={(e) =>
                            setShowHiddenModels(e.target.checked)
                          }
                        />
                        Показать все / скрытые ({hiddenCount})
                      </label>
                    </div>
                    <SearchBar
                      value={modelSearch}
                      onChange={setModelSearch}
                      placeholder="Фильтр моделей по ID или имени"
                    />
                    {visibleModels.slice(0, 50).map((m) => (
                      <div key={m.id} className="vault-model-row">
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontWeight: 600,
                              fontSize: "var(--ios-subhead)",
                            }}
                          >
                            {m.name}{" "}
                            {m.supports_reasoning && (
                              <span className="ios-pill accent">
                                Рассуждения
                              </span>
                            )}
                            {!m.is_chat && (
                              <span className="ios-pill">не чат</span>
                            )}
                            {m.hidden && (
                              <span className="ios-pill orange">скрыта</span>
                            )}
                          </div>
                          <div className="hint">
                            {m.model_id} · {ctxFmt(m.context_window)} ·{" "}
                            {m.supports_reasoning === true
                              ? "Рассуждения"
                              : m.supports_reasoning === false
                                ? "без рассуждений"
                                : "reasoning неизвестен"} ·{" "}
                            {m.owned_by || item.kind}
                          </div>
                        </div>
                        <div style={{ display: "flex", gap: 6 }}>
                          {item.model !== m.model_id && (
                            <button
                              type="button"
                              onClick={() =>
                                void setProviderActiveModel(item, m.model_id)
                              }
                            >
                              Выбрать
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setDetailModel(m)}
                          >
                            Детали
                          </button>
                        </div>
                      </div>
                    ))}
                    <div
                      style={{
                        display: "flex",
                        gap: 6,
                        flexWrap: "wrap",
                        marginTop: 4,
                      }}
                    >
                      <input
                        value={manualModelId}
                        onChange={(e) => setManualModelId(e.target.value)}
                        placeholder="Добавить модель вручную (ID)"
                        style={{
                          flex: "1 1 180px",
                          minHeight: 38,
                          padding: "6px 10px",
                          borderRadius: 9,
                          border: "0.5px solid var(--ios-separator)",
                          background: "var(--ios-bg)",
                        }}
                      />
                      <input
                        value={manualCtx}
                        onChange={(e) => setManualCtx(e.target.value)}
                        placeholder="Контекст"
                        style={{
                          width: 96,
                          minHeight: 38,
                          padding: "6px 10px",
                          borderRadius: 9,
                          border: "0.5px solid var(--ios-separator)",
                          background: "var(--ios-bg)",
                        }}
                      />
                      <button
                        type="button"
                        className="ios-btn secondary compact"
                        onClick={() => void addManualModel(item.id)}
                      >
                        + Модель
                      </button>
                    </div>
                  </div>
                )}

                {(item.kind === "kimi" || item.kind === "copilot") && (
                  <div className="hint">
                    Квота и план:{" "}
                    {item.plan ||
                      (item.kind === "copilot"
                        ? "GitHub Copilot"
                        : "Coding / Pay-as-you-go")}
                    {item.oauth_expires_at
                      ? ` · Токен до ${new Date(item.oauth_expires_at).toLocaleString("ru-RU")}`
                      : ""}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Inline quick-add / edit form (preserves fast 1-screen flow and vault-* testIds) */}
      {formOpen && (
        <form className="vault-form" onSubmit={submit} data-testid="vault-form">
          <h4>
            {editId
              ? "Изменить подключение"
              : "Новое подключение AI-провайдера"}
          </h4>
          <label>
            Название (для себя)
            <input
              data-testid="vault-name"
              required
              maxLength={64}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Например: Claude Proxy, OpenRouter, DeepSeek"
            />
          </label>
          <label>
            Тип провайдера / протокол
            <select
              data-testid="vault-kind"
              value={kind}
              onChange={(e) => applyKind(e.target.value)}
            >
              <option value="openai">OpenAI / Совместимый API</option>
              <option value="openai_compat">
                OpenAI-совместимый (кастомный URL: OpenRouter, DeepSeek, Groq…)
              </option>
              <option value="anthropic">
                Anthropic Claude (с Prompt Caching)
              </option>
              <option value="anthropic_compat">
                Anthropic-совместимый (кастомный URL + Prompt Caching)
              </option>
              <option value="gemini">Google Gemini API</option>
              <option value="openrouter">OpenRouter</option>
              <option value="xai">xAI Grok</option>
              <option value="kimi">Kimi Code (Moonshot)</option>
              <option value="copilot">GitHub Copilot (OAuth)</option>
              <option value="muse">Muse от Meta (Meta Model API)</option>
            </select>
          </label>
          <label>
            Base URL{" "}
            {kind === "openai_compat" || kind === "anthropic_compat"
              ? "(обязательно)"
              : "(оставьте пустым для официального)"}
            <input
              data-testid="vault-url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              required={kind === "openai_compat" || kind === "anthropic_compat"}
              placeholder={
                currentMeta?.default_url || "https://api.example.com/v1"
              }
            />
          </label>
          <label className="vault-check">
            <input
              type="checkbox"
              checked={appendV1}
              onChange={(e) => setAppendV1(e.target.checked)}
            />
            Автоматически добавлять /v1 (выключи для /v4, /api/v3 и т.п.)
          </label>
          {supportsResponses && (
            <label>
              Формат OpenAI API
              <select
                value={apiFormat}
                onChange={(e) =>
                  setApiFormat(e.target.value as "chat" | "responses")
                }
              >
                <option value="chat">
                  Chat Completions (/chat/completions)
                </option>
                <option value="responses">Responses API (/responses)</option>
              </select>
            </label>
          )}
          <label>
            ID модели
            <input
              data-testid="vault-model"
              required
              maxLength={160}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={
                currentMeta?.default_model || "gpt-4o-mini / claude-sonnet-4-6"
              }
            />
          </label>
          <label>
            {editId
              ? "Новый API-ключ (оставьте пустым, чтобы сохранить текущий)"
              : "API-ключ (для Ollama/LM Studio можно оставить пустым)"}
            <div className="key-row">
              <input
                data-testid="vault-key"
                type={showKey ? "text" : "password"}
                autoComplete="off"
                required={
                  !editId &&
                  templateId !== "ollama" &&
                  templateId !== "lmstudio" &&
                  !baseUrl.startsWith("http://localhost") &&
                  !baseUrl.startsWith("http://127.0.0.1")
                }
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={editId ? "•••••••• (сохранён)" : "sk-..."}
              />
              <button
                type="button"
                aria-label="Показать или скрыть ключ"
                onClick={() => setShowKey((s) => !s)}
              >
                {showKey ? <EyeOff /> : <Eye />}
              </button>
            </div>
          </label>
          {supportsCache && (
            <label className="vault-check">
              <input
                data-testid="vault-cache"
                type="checkbox"
                checked={promptCache}
                onChange={(e) => setPromptCache(e.target.checked)}
              />
              Включить Anthropic Prompt Caching (cache_control: ephemeral)
            </label>
          )}
          <label className="vault-check">
            <input
              data-testid="vault-default"
              type="checkbox"
              checked={isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
            />
            Сделать основным провайдером для всех чатов
          </label>
          <div className="actions">
            <button
              className="ios-btn primary compact"
              type="submit"
              disabled={busy}
              data-testid="vault-save"
            >
              {busy
                ? "Сохраняем…"
                : editId
                  ? "Сохранить"
                  : "Добавить провайдера"}
            </button>
            <button
              type="button"
              className="ios-btn secondary compact"
              onClick={() => {
                setFormOpen(false);
                setEditId(null);
              }}
            >
              Отмена
            </button>
          </div>
        </form>
      )}

      {/* Full-screen 3-step iOS Add Provider Wizard (OpenMinis AddProviderView) */}
      <Sheet
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        fullscreen
        title={
          wizardStep === "type"
            ? "Добавить провайдера"
            : wizardStep === "credential"
              ? "Авторизация"
              : "Настройка провайдера"
        }
      >
        {wizardStep === "type" && (
          <div className="template-grid">
            <SearchBar
              value={tplSearch}
              onChange={setTplSearch}
              placeholder="Поиск провайдера или шаблона (DeepSeek, Groq, Ollama…)"
            />
            <Section title="Основные провайдеры">
              {(
                vault?.core_kinds || [
                  "openai",
                  "anthropic",
                  "gemini",
                  "openrouter",
                  "xai",
                  "kimi",
                  "copilot",
                ]
              )
                .filter((k) => {
                  const m = vault?.kinds[k];
                  return (
                    !qTpl ||
                    k.includes(qTpl) ||
                    (m?.label || "").toLowerCase().includes(qTpl)
                  );
                })
                .map((k) => {
                  const m = vault?.kinds[k];
                  return (
                    <Row
                      key={k}
                      icon={<Sparkles />}
                      iconBg={KIND_COLORS[k] || "var(--ios-accent)"}
                      title={m?.label || k}
                      subtitle={m?.subtitle || m?.default_url}
                      chevron
                      onClick={() => {
                        setActiveTemplate(null);
                        setTemplateId("");
                        setName(m?.label || k);
                        applyKind(k);
                        setWizardStep("credential");
                      }}
                    />
                  );
                })}
            </Section>

            <Section title="Cloud Providers">
              {templates.cloud
                .filter(
                  (t) =>
                    !qTpl ||
                    t.name.toLowerCase().includes(qTpl) ||
                    t.id.toLowerCase().includes(qTpl),
                )
                .map((t) => {
                  const ep = t.endpoints[0];
                  return (
                    <Row
                      key={t.id}
                      icon={<Cloud />}
                      iconBg={
                        t.voice_only ? "var(--ios-purple)" : "var(--ios-teal)"
                      }
                      title={t.name}
                      subtitle={`${t.voice_only ? "Голос" : "Chat"} · ${ep?.region === "cn" ? "China" : "International"} · ${ep?.plan_label || "API"} · ${ep?.protocol === "anthropic" ? "Anthropic" : "OpenAI"}`}
                      chevron
                      onClick={() => pickTemplate(t)}
                    />
                  );
                })}
            </Section>

            <Section
              title="Local Servers"
              footer="Для Ollama и LM Studio разрешён http:// и пустой API-ключ."
            >
              {templates.local
                .filter((t) => !qTpl || t.name.toLowerCase().includes(qTpl))
                .map((t) => (
                  <Row
                    key={t.id}
                    icon={<Server />}
                    iconBg="var(--ios-orange)"
                    title={t.name}
                    subtitle={t.endpoints[0]?.base_url}
                    chevron
                    onClick={() => pickTemplate(t)}
                  />
                ))}
            </Section>
          </div>
        )}

        {wizardStep === "credential" && (
          <div className="vault-form">
            <h4>
              {activeTemplate
                ? activeTemplate.name
                : currentMeta?.label || kind}
            </h4>
            {supportsOAuth && (
              <SegmentedControl
                label="Способ авторизации"
                value={authTab}
                onChange={setAuthTab}
                options={[
                  ...(kind !== "copilot"
                    ? [{ value: "api_key" as const, label: "API-ключ" }]
                    : []),
                  { value: "oauth" as const, label: "OAuth" },
                ]}
              />
            )}

            {authTab === "api_key" ? (
              <>
                <label>
                  API-ключ
                  <div className="key-row">
                    <input
                      type={showKey ? "text" : "password"}
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder={
                        activeTemplate?.allow_empty_key
                          ? "Необязательно для локального сервера"
                          : "Вставьте ключ sk-..."
                      }
                    />
                    <button type="button" onClick={() => setShowKey((s) => !s)}>
                      {showKey ? <EyeOff /> : <Eye />}
                    </button>
                  </div>
                </label>
                {activeTemplate?.key_url && (
                  <a
                    href={activeTemplate.key_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ios-btn plain compact"
                    style={{ justifyContent: "flex-start" }}
                  >
                    <ExternalLink style={{ width: 15, height: 15 }} />
                    Где получить ключ ({activeTemplate.name})
                  </a>
                )}
                <div className="actions">
                  <button
                    type="button"
                    className="ios-btn primary compact"
                    onClick={() => setWizardStep("configure")}
                  >
                    Далее
                  </button>
                  <button
                    type="button"
                    className="ios-btn secondary compact"
                    onClick={() => setWizardStep("type")}
                  >
                    Назад
                  </button>
                </div>
              </>
            ) : (
              <>
                {!oauthManual ? (
                  <>
                    <button
                      type="button"
                      className="ios-btn primary"
                      disabled={busy}
                      onClick={() => void startOAuth(canonKind)}
                    >
                      <KeyRound />
                      Войти через {KIND_LABELS[canonKind] || canonKind}
                    </button>
                    {deviceInfo && (
                      <div className="meter">
                        <div className="sub-code">
                          <span>Код устройства:</span>
                          <code>{deviceInfo.user_code}</code>
                          <a
                            href={deviceInfo.verification_uri}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            Открыть страницу входа
                          </a>
                        </div>
                        <button
                          type="button"
                          className="ios-btn primary compact"
                          onClick={() => void pollDevice()}
                        >
                          Проверить подтверждение
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      className="ios-btn plain compact"
                      onClick={() => setOauthManual(true)}
                    >
                      Ввести эндпоинт и Bearer-токен вручную
                    </button>
                  </>
                ) : (
                  <>
                    <label>
                      Эндпоинт (Base URL)
                      <input
                        value={baseUrl}
                        onChange={(e) => setBaseUrl(e.target.value)}
                        placeholder="https://..."
                      />
                    </label>
                    <label>
                      Bearer-токен
                      <input
                        type="password"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder="Bearer токен"
                      />
                    </label>
                    <button
                      type="button"
                      className="ios-btn primary compact"
                      onClick={() => setWizardStep("configure")}
                    >
                      Далее
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="ios-btn secondary compact"
                  onClick={() => setWizardStep("type")}
                >
                  Назад
                </button>
              </>
            )}
          </div>
        )}

        {wizardStep === "configure" && (
          <form className="vault-form" onSubmit={submit}>
            <h4>Параметры подключения</h4>
            {activeTemplate && activeTemplate.endpoints.length > 1 && (
              <label>
                Вариант (регион / план / протокол)
                <select
                  value={baseUrl}
                  onChange={(e) => {
                    const ep = activeTemplate.endpoints.find(
                      (x) => x.base_url === e.target.value,
                    );
                    if (ep) {
                      setBaseUrl(ep.base_url);
                      setAppendV1(ep.append_v1);
                      setRegion(ep.region || "");
                      setPlan(ep.plan);
                      setKind(
                        ep.protocol === "anthropic"
                          ? "anthropic"
                          : activeTemplate.kind || "openai",
                      );
                      setPromptCache(ep.protocol === "anthropic");
                    }
                  }}
                >
                  {activeTemplate.endpoints.map((ep) => (
                    <option key={ep.base_url + ep.protocol} value={ep.base_url}>
                      {ep.region ? `${ep.region.toUpperCase()} · ` : ""}
                      {ep.plan_label} · {ep.protocol.toUpperCase()} (
                      {ep.base_url})
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              Название
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              Base URL
              <input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
              />
            </label>
            <label className="vault-check">
              <input
                type="checkbox"
                checked={appendV1}
                onChange={(e) => setAppendV1(e.target.checked)}
              />
              Авто-добавление /v1
            </label>
            {supportsResponses && (
              <SegmentedControl
                label="Формат OpenAI API"
                value={apiFormat}
                onChange={setApiFormat}
                options={[
                  { value: "chat", label: "Chat Completions" },
                  { value: "responses", label: "Responses API" },
                ]}
              />
            )}
            <label>
              Модель по умолчанию
              <input
                required
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="gpt-4o-mini / claude-sonnet-4-6 / deepseek-chat"
              />
            </label>
            <label>
              Custom User-Agent (необязательно)
              <input
                value={customUA}
                onChange={(e) => setCustomUA(e.target.value)}
                placeholder="ShawarmaAgent/1.0"
              />
            </label>
            {supportsCache && (
              <label className="vault-check">
                <input
                  type="checkbox"
                  checked={promptCache}
                  onChange={(e) => setPromptCache(e.target.checked)}
                />
                Включить Anthropic Prompt Caching
              </label>
            )}
            <label className="vault-check">
              <input
                type="checkbox"
                checked={isDefault}
                onChange={(e) => setIsDefault(e.target.checked)}
              />
              Сделать основным провайдером
            </label>
            <div className="actions">
              <button
                type="submit"
                className="ios-btn primary compact"
                disabled={busy}
              >
                {busy ? "Сохраняем…" : "Сохранить"}
              </button>
              <button
                type="button"
                className="ios-btn secondary compact"
                onClick={() => setWizardStep("credential")}
              >
                Назад
              </button>
            </div>
          </form>
        )}
      </Sheet>

      {/* Model detail sheet with metadata override & Reset to defaults */}
      <Sheet
        open={Boolean(detailModel)}
        onClose={() => setDetailModel(null)}
        title={detailModel?.name || "Модель"}
      >
        {detailModel && (
          <div className="vault-form">
            <div className="hint">ID: {detailModel.model_id}</div>
            <div className="hint">
              Вход: {detailModel.input.join(", ")} · Выход:{" "}
              {detailModel.output.join(", ")} · Источник:{" "}
              {detailModel.source === "manual" ? "вручную" : "провайдер"}
            </div>
            <label>
              Отображаемое имя
              <input
                defaultValue={detailModel.name}
                onBlur={(e) => {
                  if (
                    e.target.value.trim() &&
                    e.target.value !== detailModel.name
                  ) {
                    void patchModel(detailModel, {
                      name: e.target.value.trim(),
                    });
                  }
                }}
              />
            </label>
            <label>
              Контекстное окно (токенов)
              <input
                type="number"
                placeholder={
                  detailModel.context_window ? "" : "Неизвестно (можно задать)"
                }
                defaultValue={detailModel.context_window ?? ""}
                onBlur={(e) =>
                  void patchModel(detailModel, {
                    context_window: e.target.value.trim()
                      ? Number(e.target.value)
                      : null,
                  })
                }
              />
            </label>
            <label className="vault-check">
              <input
                type="checkbox"
                checked={detailModel.supports_reasoning === true}
                onChange={(e) =>
                  void patchModel(detailModel, {
                    supports_reasoning: e.target.checked,
                  })
                }
              />
              Поддерживает рассуждения (thinking)
            </label>
            {detailModel.supports_reasoning == null && (
              <p className="vault-hint">
                Capability провайдера неизвестна. Установите флаг вручную, если
                модель точно поддерживает reasoning.
              </p>
            )}
            <label className="vault-check">
              <input
                type="checkbox"
                checked={detailModel.hidden}
                onChange={(e) =>
                  void patchModel(detailModel, { hidden: e.target.checked })
                }
              />
              Скрыть модель из быстрого выбора
            </label>
            <div className="actions">
              <button
                type="button"
                className="ios-btn secondary compact"
                onClick={() =>
                  void patchModel(detailModel, { reset_defaults: true })
                }
              >
                Сбросить к стандартным
              </button>
              {detailModel.source === "manual" && (
                <button
                  type="button"
                  className="ios-btn destructive compact"
                  onClick={() => void deleteManualModel(detailModel)}
                >
                  Удалить ручную модель
                </button>
              )}
            </div>
          </div>
        )}
      </Sheet>
    </div>
  );
}

function SubscriptionsCard({ onChange }: { onChange: () => void }) {
  const [data, setData] = useState<Subscriptions>();
  const [busy, setBusy] = useState<string>("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = async () => {
    const r = await fetch("/api/subscriptions");
    if (r.ok) setData(await r.json());
  };
  useEffect(() => {
    void load();
  }, []);
  const act = async (service: Plan, action: string, method = "POST") => {
    setBusy(service + action);
    setError("");
    setNotice("");
    const r = await fetch(`/api/subscriptions/${service}/${action}`, {
      method,
    });
    setBusy("");
    if (!r.ok) {
      setError((await r.json()).detail || "Не удалось выполнить запрос.");
      return;
    }
    const body = await r.json();
    if (body.status === "connected")
      setNotice(`Подписка ${planNames[service]} подключена.`);
    if (body.status === "pending")
      setNotice("Сначала завершите вход на странице провайдера.");
    if (action === "") setNotice(`Подписка ${planNames[service]} отключена.`);
    await load();
    onChange();
  };
  const enabled: Subscription[] = (
    Array.isArray(data) ? data : data?.items || []
  ).filter((x) => x.enabled);
  if (!enabled.length) return null;
  return (
    <div className="card">
      <div className="subs-head">
        <h3>Подписки (Docker-адаптеры)</h3>
        <button
          type="button"
          className="ios-btn plain compact"
          onClick={() => void load()}
        >
          <RefreshCw style={{ width: 15, height: 15 }} /> Обновить
        </button>
      </div>
      {enabled.map((s) => (
        <div className="sub" key={s.service}>
          <div className="sub-head">
            <strong>{planNames[s.service]}</strong>
            <span className="hint">
              {s.connected ? "Подключено" : s.detail || "Не подключено"}
            </span>
          </div>
          {s.pending && (
            <div className="sub-code">
              <span>Код:</span>
              <code>{s.pending.code}</code>
              <a href={s.pending.url} target="_blank" rel="noopener noreferrer">
                Открыть страницу входа
              </a>
            </div>
          )}
          <div className="sub-actions">
            {!s.connected && !s.pending && (
              <button
                type="button"
                className="ios-btn secondary compact"
                disabled={!!busy}
                onClick={() => void act(s.service, "start")}
              >
                Войти через {planNames[s.service]}
              </button>
            )}
            {s.pending && (
              <button
                type="button"
                className="ios-btn primary compact"
                disabled={!!busy}
                onClick={() => void act(s.service, "poll")}
              >
                Проверить вход
              </button>
            )}
            {s.connected && (
              <button
                type="button"
                className="ios-btn destructive compact"
                disabled={!!busy}
                onClick={() => void act(s.service, "", "DELETE")}
              >
                Отключить
              </button>
            )}
          </div>
        </div>
      ))}
      {notice && <div className="hint">{notice}</div>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

export default function Models({ chatId }: { chatId: string }) {
  const [data, setData] = useState<Data>();
  const [id, setId] = useState("default");
  const [name, setName] = useState("");
  const [source, setSource] = useState("default");
  const [model, setModel] = useState("");
  const [inRate, setInRate] = useState("");
  const [outRate, setOutRate] = useState("");
  const [budget, setBudget] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const pick = (d: Data, next: string) => {
    setId(next);
    const p = d.profiles.find((x) => x.id === next);
    setName(p ? p.name : "");
    setSource(p ? p.source : "default");
    setModel(p ? p.model : "");
    setInRate(p?.input_rate ?? "");
    setOutRate(p?.output_rate ?? "");
    setBudget(d.budget ?? "");
    setError("");
    setSaved(false);
  };

  const load = async () => {
    if (!chatId) return;
    const r = await fetch(`/api/models/${chatId}`);
    if (!r.ok) return;
    const d: Data = await r.json();
    setData(d);
    pick(d, d.selected);
  };

  useEffect(() => {
    void load();
  }, [chatId]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!chatId) return;
    setError("");
    setSaved(false);
    const r = await fetch(`/api/models/${chatId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id,
        name: id ? name : name || model,
        source,
        model,
        input_rate: inRate || null,
        output_rate: outRate || null,
        budget: budget || null,
      }),
    });
    if (!r.ok) {
      setError((await r.json()).detail || "Не удалось сохранить.");
      return;
    }
    await load();
    setSaved(true);
  };

  const remove = async () => {
    if (!chatId) return;
    const r = await fetch(`/api/models/${chatId}/${id}`, { method: "DELETE" });
    if (!r.ok) {
      setError((await r.json()).detail || "Нельзя удалить этот профиль.");
      return;
    }
    await load();
  };

  const sourceLabel = (key: string, proto: string) => {
    const vm = data?.vault_sources?.[key];
    if (vm) {
      return `${vm.name} (${KIND_LABELS[vm.kind] || vm.kind}${vm.prompt_cache ? " · кеш" : ""})`;
    }
    if (key === "default") {
      if (data?.default_connection) {
        return `Основное (${data.default_connection.name})`;
      }
      return `Основное (${labels[proto] || proto})`;
    }
    if (key === "muse_api") return "Muse API (.env)";
    return `${key} (${labels[proto] || proto})`;
  };

  const selectedProvider = data?.sources[source];
  const isPlan =
    selectedProvider === "chatgpt" || selectedProvider === "copilot";
  const isMuse = selectedProvider === "muse";
  const museModels = data?.muse_models || [
    "muse-spark-1.3",
    "muse-wonder-1.0",
    "muse-ember-1.1",
  ];
  const canDelete = Boolean(
    data && id && id !== "default" && id !== data.selected,
  );

  const museSource = data
    ? Object.entries(data.sources).find(([, v]) => v === "muse")?.[0]
    : undefined;
  const openMuse = () => {
    if (!data || !museSource) return;
    setId("");
    setName("Muse");
    setSource(museSource);
    setModel(museModels[0]);
    setInRate("");
    setOutRate("");
    setBudget("");
    setError("");
    setSaved(false);
  };

  return (
    <div className="models model-picker">
      <ProviderVault onChange={() => void load()} />
      <SubscriptionsCard onChange={() => void load()} />
      {data && (
        <div className="card">
          <div className="subs-head">
            <h3>Muse · Meta Model API</h3>
            {museSource && (
              <button
                type="button"
                className="ios-btn secondary compact"
                data-testid="muse-profile"
                onClick={openMuse}
              >
                Новый профиль Muse
              </button>
            )}
          </div>
          <div className="hint">
            {museSource
              ? "Подключение Meta Model API активно. Можно создать отдельный профиль Muse для чата."
              : "Добавьте ключ Muse в блоке «Провайдеры и API-ключи» выше (или MUSE_API_KEY в .env)."}
          </div>
        </div>
      )}

      {data && (
        <>
          <div className="meter">
            <div>
              <strong>Чат · {data.totals.calls} отв.</strong>
              <b>{money(data.totals.spent)}</b>
            </div>
            <div className="hint">
              Токены: {num(data.totals.inputs)} вход ·{" "}
              {num(data.totals.outputs)} выход
              {data.totals.cache_read || data.totals.cache_created ? (
                <>
                  {" "}
                  · кеш: чт. {num(data.totals.cache_read || 0)} / зап.{" "}
                  {num(data.totals.cache_created || 0)}
                </>
              ) : null}
            </div>
            {data.last && (
              <div className="hint">
                Последний · {data.last.model} · {num(data.last.input_tokens)} →{" "}
                {num(data.last.output_tokens)}
                {data.last.cache_read_tokens
                  ? ` (кеш ${num(data.last.cache_read_tokens)})`
                  : ""}{" "}
                · {money(data.last.cost)}
              </div>
            )}
          </div>

          <form className="card" onSubmit={submit}>
            <label>
              Профиль для этого чата
              <select value={id} onChange={(e) => pick(data, e.target.value)}>
                {data.profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.model}
                  </option>
                ))}
                <option value="">+ Новый профиль</option>
              </select>
            </label>
            {!id && (
              <>
                <label>
                  Название профиля
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Например: Claude с кешем"
                    required
                  />
                </label>
                <label>
                  Подключение
                  <select
                    value={source}
                    onChange={(e) => {
                      const next = e.target.value;
                      setSource(next);
                      const vm = data.vault_sources?.[next];
                      if (vm) setModel(vm.model);
                      else if (data.sources[next] === "muse")
                        setModel(museModels[0]);
                      if (
                        data.sources[next] === "chatgpt" ||
                        data.sources[next] === "copilot"
                      ) {
                        setInRate("");
                        setOutRate("");
                        setBudget("");
                      }
                    }}
                  >
                    {Object.entries(data.sources).map(([k, v]) => (
                      <option key={k} value={k}>
                        {sourceLabel(k, v)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Модель
                  {isMuse && !source.startsWith("vault:") ? (
                    <select
                      data-testid="muse-model"
                      value={model || museModels[0]}
                      onChange={(e) => setModel(e.target.value)}
                    >
                      {museModels.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      placeholder="claude-sonnet-4-6 / gpt-4o-mini"
                      required
                    />
                  )}
                </label>
              </>
            )}
            {!isPlan && (
              <>
                <div className="rates">
                  <label>
                    Вход, USD / 1M токенов
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={inRate}
                      onChange={(e) => setInRate(e.target.value)}
                    />
                  </label>
                  <label>
                    Выход, USD / 1M токенов
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={outRate}
                      onChange={(e) => setOutRate(e.target.value)}
                    />
                  </label>
                </div>
                <label>
                  Лимит чата, USD
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={budget}
                    onChange={(e) => setBudget(e.target.value)}
                    placeholder="Без лимита"
                  />
                </label>
              </>
            )}
            {error && <div className="error">{error}</div>}
            {saved && (
              <div className="vault-test-ok" role="status">
                Настройки чата сохранены.
              </div>
            )}
            <div className="actions">
              <button className="ios-btn primary compact" type="submit">
                Сохранить и выбрать
              </button>
              {canDelete && (
                <button
                  type="button"
                  className="ios-btn destructive compact"
                  onClick={() => void remove()}
                >
                  Удалить профиль
                </button>
              )}
            </div>
          </form>
        </>
      )}
    </div>
  );
}
