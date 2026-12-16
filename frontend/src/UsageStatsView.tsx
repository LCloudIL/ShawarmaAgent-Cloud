import { useEffect, useState } from "react";
import { Cpu, Layers, Sparkles } from "lucide-react";
import { Row, Section, SegmentedControl, Sheet, Spinner } from "./ui/components";

type UsageData = {
  days: number;
  summary: {
    calls: number;
    cost_usd: number;
    input_tokens: number;
    output_tokens: number;
    cache_creation_tokens: number;
    cache_read_tokens: number;
    cache_saved_usd: number;
  };
  daily: {
    date: string;
    calls: number;
    input_tokens: number;
    output_tokens: number;
    cost: number;
    cache_saved_usd: number;
  }[];
  by_model: { model: string; provider: string; calls: number; cost: number; input_tokens: number; output_tokens: number }[];
  by_provider: { provider: string; calls: number; cost: number }[];
};

const fmtTok = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1_000 ? `${(n / 1000).toFixed(1)}K` : String(n);

export default function UsageStatsSheet({
  open,
  onClose,
  backLabel,
}: {
  open: boolean;
  onClose: () => void;
  backLabel?: string;
}) {
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const [data, setData] = useState<UsageData | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    fetch(`/api/usage/stats?days=${days}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setData(d);
      })
      .finally(() => setLoading(false));
  }, [open, days]);

  const hasCost = (data?.daily || []).some((d) => d.cost > 0);
  const maxDaily = Math.max(
    0.00001,
    ...(data?.daily || []).map((d) => (hasCost ? d.cost : d.calls)),
  );

  return (
    <Sheet open={open} onClose={onClose} title="Аналитика расходов" backLabel={backLabel} fullscreen>
      <div style={{ display: "grid", gap: 12 }} data-testid="usage-stats-sheet">
        <SegmentedControl<"7" | "30" | "90">
          label="Период"
          value={days}
          onChange={setDays}
          options={[
            { value: "7", label: "7 дней" },
            { value: "30", label: "30 дней" },
            { value: "90", label: "90 дней" },
          ]}
        />

        {loading && (
          <div style={{ display: "flex", justifyContent: "center", padding: 24 }}>
            <Spinner />
          </div>
        )}

        {data && (
          <>
            <div className="rc6-kpi-grid">
              <div className="rc6-kpi">
                <span>Запросов</span>
                <strong>{data.summary.calls}</strong>
              </div>
              <div className="rc6-kpi">
                <span>Расход</span>
                <strong>${data.summary.cost_usd.toFixed(4)}</strong>
              </div>
              <div className="rc6-kpi">
                <span>Токены</span>
                <strong>
                  {fmtTok(data.summary.input_tokens + data.summary.output_tokens)}
                </strong>
              </div>
              <div className="rc6-kpi green">
                <span>Экономия кеша</span>
                <strong>${data.summary.cache_saved_usd.toFixed(4)}</strong>
              </div>
            </div>

            <Section title="Динамика по дням">
              <div className="rc6-chart-box">
                {data.daily.length === 0 ? (
                  <p style={{ color: "var(--ios-label-secondary)", fontSize: 13, margin: 0 }}>
                    За выбранный период запросов ещё не было.
                  </p>
                ) : (
                  <svg
                    viewBox={`0 0 ${Math.max(280, data.daily.length * 28)} 130`}
                    style={{ width: "100%", height: 130, display: "block" }}
                  >
                    {data.daily.map((d, idx) => {
                      const metric = hasCost ? d.cost : d.calls;
                      const h = Math.max(8, (metric / maxDaily) * 92);
                      const x = 10 + idx * 28;
                      return (
                        <g key={d.date}>
                          <rect
                            x={x}
                            y={104 - h}
                            width={18}
                            height={h}
                            rx={5}
                            fill="var(--ios-accent)"
                          />
                          <text
                            x={x + 9}
                            y={122}
                            textAnchor="middle"
                            fontSize="9"
                            fill="var(--ios-label-secondary)"
                          >
                            {d.date.slice(5)}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                )}
              </div>
            </Section>

            {data.summary.cache_read_tokens > 0 && (
              <Section title="Anthropic Prompt Caching">
                <Row
                  icon={<Sparkles />}
                  iconBg="#34c759"
                  title="Прочитано из кеша"
                  subtitle={`Записано: ${fmtTok(data.summary.cache_creation_tokens)} · Сэкономлено ≈ $${data.summary.cache_saved_usd.toFixed(4)}`}
                  value={fmtTok(data.summary.cache_read_tokens)}
                />
              </Section>
            )}

            <Section title="По моделям">
              {data.by_model.length === 0 ? (
                <Row title="Нет данных" />
              ) : (
                data.by_model.map((m) => (
                  <Row
                    key={m.model}
                    icon={<Cpu />}
                    iconBg="#5856d6"
                    title={m.model}
                    subtitle={`${m.provider} · ${m.calls} вызов. · ${fmtTok(m.input_tokens + m.output_tokens)} ток.`}
                    value={`$${m.cost.toFixed(4)}`}
                  />
                ))
              )}
            </Section>

            <Section title="По провайдерам">
              {data.by_provider.map((p) => (
                <Row
                  key={p.provider}
                  icon={<Layers />}
                  iconBg="#007aff"
                  title={p.provider}
                  subtitle={`${p.calls} запросов`}
                  value={`$${p.cost.toFixed(4)}`}
                />
              ))}
            </Section>
          </>
        )}
      </div>
    </Sheet>
  );
}
