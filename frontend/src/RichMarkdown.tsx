import { useMemo, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import katex from "katex";
import "katex/dist/katex.min.css";
import { Check, Code2, Copy, Eye, Maximize2, X } from "lucide-react";

/** Split text into plain segments and LaTeX math segments ($$...$$, \[...\], $...$, \(...\)). */
function renderMathHtml(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      strict: "ignore",
      trust: false,
    });
  } catch {
    return expr;
  }
}

function preprocessMath(md: string): string {
  // Replace block math $$...$$ and \[...\] with fenced math blocks so markdown doesn't mangle backslashes.
  let out = md.replace(/\$\$([\s\S]+?)\$\$/g, (_, eq) => `\n\`\`\`katex-block\n${eq.trim()}\n\`\`\`\n`);
  out = out.replace(/\\\[([\s\S]+?)\\\]/g, (_, eq) => `\n\`\`\`katex-block\n${eq.trim()}\n\`\`\`\n`);
  return out;
}

function InlineMathText({ text }: { text: string }) {
  const parts = useMemo(() => {
    const re = /(\$(?!\s)([^$\n]+?)(?<!\s)\$|\\\(([^)\n]+?)\\\))/g;
    const list: { type: "text" | "math"; value: string }[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) list.push({ type: "text", value: text.slice(last, m.index) });
      list.push({ type: "math", value: (m[2] ?? m[3] ?? "").trim() });
      last = m.index + m[0].length;
    }
    if (last < text.length) list.push({ type: "text", value: text.slice(last) });
    return list;
  }, [text]);

  if (parts.length === 1 && parts[0].type === "text") return <>{text}</>;
  return (
    <>
      {parts.map((p, i) =>
        p.type === "math" ? (
          <span
            key={i}
            className="rc6-inline-math"
            dangerouslySetInnerHTML={{ __html: renderMathHtml(p.value, false) }}
          />
        ) : (
          <span key={i}>{p.value}</span>
        ),
      )}
    </>
  );
}

/** Lightweight local offline SVG renderer for Mermaid flowcharts, sequence & pie diagrams. */
function MermaidSvg({ code }: { code: string }) {
  const [showCode, setShowCode] = useState(false);

  const parsed = useMemo(() => {
    const lines = code
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("%%"));
    if (!lines.length) return null;
    const head = lines[0].toLowerCase();

    // 1. Pie chart
    if (head.startsWith("pie")) {
      const slices: { label: string; value: number }[] = [];
      for (const l of lines.slice(1)) {
        const m = l.match(/^"([^"]+)"\s*:\s*([0-9.]+)/);
        if (m) slices.push({ label: m[1], value: parseFloat(m[2]) || 0 });
      }
      if (slices.length) return { kind: "pie" as const, slices };
    }

    // 2. Sequence diagram
    if (head.startsWith("sequencediagram")) {
      const actors: string[] = [];
      const msgs: { from: string; to: string; label: string }[] = [];
      for (const l of lines.slice(1)) {
        const m = l.match(/^([A-Za-z0-9_\u0410-\u042f\u0430-\u044f\u0401\u0451-]+)\s*-+>>?\s*([A-Za-z0-9_\u0410-\u042f\u0430-\u044f\u0401\u0451-]+)\s*:\s*(.*)$/);
        if (m) {
          if (!actors.includes(m[1])) actors.push(m[1]);
          if (!actors.includes(m[2])) actors.push(m[2]);
          msgs.push({ from: m[1], to: m[2], label: m[3].trim() });
        }
      }
      if (actors.length && msgs.length) return { kind: "sequence" as const, actors, msgs };
    }

    // 3. Flowchart / graph TD|LR
    const horizontal = /\b(lr|rl)\b/i.test(head);
    const nodes = new Map<string, string>();
    const edges: { from: string; to: string; label: string }[] = [];
    const nodePat = /([A-Za-z0-9_\u0410-\u042f\u0430-\u044f\u0401\u0451-]+)(?:\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})?/;
    const edgeRe = new RegExp(
      `${nodePat.source}\\s*(?:--+>|==+>|-.+->)\\s*(?:\\|([^|]+)\\|\\s*)?${nodePat.source}`,
    );
    for (const l of lines.slice(1)) {
      const m = l.match(edgeRe);
      if (m) {
        const aId = m[1];
        const aLbl = m[2] || m[3] || m[4] || nodes.get(aId) || aId;
        const eLbl = (m[5] || "").trim();
        const bId = m[6];
        const bLbl = m[7] || m[8] || m[9] || nodes.get(bId) || bId;
        nodes.set(aId, aLbl);
        nodes.set(bId, bLbl);
        edges.push({ from: aId, to: bId, label: eLbl });
      }
    }
    if (nodes.size) {
      return {
        kind: "flow" as const,
        horizontal,
        nodes: Array.from(nodes.entries()),
        edges,
      };
    }
    return null;
  }, [code]);

  const colors = ["#007aff", "#34c759", "#ff9500", "#af52de", "#ff3b30", "#30b0c7"];

  return (
    <div className="rc6-diagram-card">
      <div className="rc6-code-head">
        <span>Mermaid diagram</span>
        <button
          type="button"
          className="rc6-copy-btn"
          onClick={() => setShowCode((v) => !v)}
        >
          {showCode ? <Eye size={13} /> : <Code2 size={13} />}
          {showCode ? "Diagram" : "Code"}
        </button>
      </div>
      {showCode || !parsed ? (
        <pre className="rc6-code-pre">
          <code>{code}</code>
        </pre>
      ) : parsed.kind === "pie" ? (
        <div className="rc6-mermaid-wrap">
          {(() => {
            const total = parsed.slices.reduce((a, b) => a + b.value, 0) || 1;
            let acc = 0;
            return (
              <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
                <svg width="140" height="140" viewBox="-1.1 -1.1 2.2 2.2">
                  {parsed.slices.map((s, idx) => {
                    const start = (acc / total) * Math.PI * 2 - Math.PI / 2;
                    acc += s.value;
                    const end = (acc / total) * Math.PI * 2 - Math.PI / 2;
                    const large = end - start > Math.PI ? 1 : 0;
                    const x1 = Math.cos(start);
                    const y1 = Math.sin(start);
                    const x2 = Math.cos(end);
                    const y2 = Math.sin(end);
                    return (
                      <path
                        key={idx}
                        d={`M 0 0 L ${x1} ${y1} A 1 1 0 ${large} 1 ${x2} ${y2} Z`}
                        fill={colors[idx % colors.length]}
                      />
                    );
                  })}
                </svg>
                <div style={{ display: "grid", gap: 4, fontSize: 13 }}>
                  {parsed.slices.map((s, idx) => (
                    <div key={idx} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span
                        style={{
                          width: 10,
                          height: 10,
                          borderRadius: 3,
                          background: colors[idx % colors.length],
                        }}
                      />
                      <span>
                        {s.label}: <strong>{s.value}</strong>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>
      ) : parsed.kind === "sequence" ? (
        <div className="rc6-mermaid-wrap">
          {(() => {
            const colW = 135;
            const w = Math.max(280, parsed.actors.length * colW + 40);
            const h = 64 + parsed.msgs.length * 44;
            return (
              <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ maxWidth: "100%", height: "auto" }}>
                <defs>
                  <marker id="rc6-arr" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
                    <polygon points="0 0, 8 3, 0 6" fill="var(--ios-accent)" />
                  </marker>
                </defs>
                {parsed.actors.map((a, idx) => {
                  const x = 60 + idx * colW;
                  return (
                    <g key={a}>
                      <line x1={x} y1={36} x2={x} y2={h - 10} stroke="var(--ios-separator-opaque)" strokeDasharray="4 4" />
                      <rect x={x - 48} y={8} width={96} height={28} rx={8} fill="var(--ios-accent-soft)" stroke="var(--ios-accent)" />
                      <text x={x} y={26} textAnchor="middle" fontSize="12" fill="var(--ios-label)">
                        {a.slice(0, 14)}
                      </text>
                    </g>
                  );
                })}
                {parsed.msgs.map((m, idx) => {
                  const x1 = 60 + parsed.actors.indexOf(m.from) * colW;
                  const x2 = 60 + parsed.actors.indexOf(m.to) * colW;
                  const y = 62 + idx * 44;
                  return (
                    <g key={idx}>
                      <line x1={x1} y1={y} x2={x2} y2={y} stroke="var(--ios-accent)" strokeWidth="1.6" markerEnd="url(#rc6-arr)" />
                      <text x={(x1 + x2) / 2} y={y - 6} textAnchor="middle" fontSize="11" fill="var(--ios-label-secondary)">
                        {m.label.slice(0, 32)}
                      </text>
                    </g>
                  );
                })}
              </svg>
            );
          })()}
        </div>
      ) : (
        <div className="rc6-mermaid-wrap">
          {(() => {
            const boxW = 148;
            const boxH = 38;
            const gap = 36;
            const pos = new Map<string, { x: number; y: number }>();
            parsed.nodes.forEach(([id], idx) => {
              pos.set(
                id,
                parsed.horizontal
                  ? { x: 16 + idx * (boxW + gap), y: 24 }
                  : { x: 24, y: 16 + idx * (boxH + gap) },
              );
            });
            const w = parsed.horizontal ? 32 + parsed.nodes.length * (boxW + gap) : boxW + 96;
            const h = parsed.horizontal ? boxH + 56 : 32 + parsed.nodes.length * (boxH + gap);
            return (
              <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ maxWidth: "100%", height: "auto" }}>
                <defs>
                  <marker id="rc6-farr" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
                    <polygon points="0 0, 8 3, 0 6" fill="var(--ios-accent)" />
                  </marker>
                </defs>
                {parsed.edges.map((e, idx) => {
                  const a = pos.get(e.from);
                  const b = pos.get(e.to);
                  if (!a || !b) return null;
                  const x1 = parsed.horizontal ? a.x + boxW : a.x + boxW / 2;
                  const y1 = parsed.horizontal ? a.y + boxH / 2 : a.y + boxH;
                  const x2 = parsed.horizontal ? b.x : b.x + boxW / 2;
                  const y2 = parsed.horizontal ? b.y + boxH / 2 : b.y;
                  return (
                    <g key={idx}>
                      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="var(--ios-accent)" strokeWidth="1.6" markerEnd="url(#rc6-farr)" />
                      {e.label && (
                        <text x={(x1 + x2) / 2 + 6} y={(y1 + y2) / 2 - 4} fontSize="10" fill="var(--ios-label-secondary)">
                          {e.label.slice(0, 18)}
                        </text>
                      )}
                    </g>
                  );
                })}
                {parsed.nodes.map(([id, lbl]) => {
                  const p = pos.get(id)!;
                  return (
                    <g key={id}>
                      <rect x={p.x} y={p.y} width={boxW} height={boxH} rx={10} fill="var(--ios-bg-secondary)" stroke="var(--ios-accent)" strokeWidth="1.3" />
                      <text x={p.x + boxW / 2} y={p.y + boxH / 2 + 4} textAnchor="middle" fontSize="12" fill="var(--ios-label)">
                        {lbl.slice(0, 20)}
                      </text>
                    </g>
                  );
                })}
              </svg>
            );
          })()}
        </div>
      )}
    </div>
  );
}

/** Sandboxed interactive HTML widget with fullscreen WebPreviewSheet. */
function HtmlWidgetCard({ html }: { html: string }) {
  const [fullscreen, setFullscreen] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const wrapped = useMemo(() => {
    if (/<html/i.test(html)) return html;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:12px;font-family:-apple-system,BlinkMacSystemFont,sans-serif;color:#111;background:#fff;}</style></head><body>${html}</body></html>`;
  }, [html]);

  return (
    <div className="rc6-widget-card" data-testid="html-widget-card">
      <div className="rc6-code-head">
        <span>Interactive widget</span>
        <div style={{ display: "flex", gap: 6 }}>
          <button type="button" className="rc6-copy-btn" onClick={() => setShowCode((v) => !v)}>
            <Code2 size={13} />
            {showCode ? "Widget" : "HTML"}
          </button>
          <button
            type="button"
            className="rc6-copy-btn"
            onClick={() => setFullscreen(true)}
            data-testid="widget-fullscreen"
          >
            <Maximize2 size={13} />
            Full screen
          </button>
        </div>
      </div>
      {showCode ? (
        <pre className="rc6-code-pre">
          <code>{html}</code>
        </pre>
      ) : (
        <iframe
          title="HTML widget"
          sandbox="allow-scripts"
          srcDoc={wrapped}
          className="rc6-widget-frame"
        />
      )}
      {fullscreen && (
        <div className="ios-sheet-backdrop" onClick={() => setFullscreen(false)}>
          <div className="ios-sheet fullscreen" onClick={(e) => e.stopPropagation()}>
            <div className="ios-sheet-head">
              <button type="button" className="ios-btn plain compact" onClick={() => setFullscreen(false)}>
                <X size={16} />
                Close
              </button>
              <strong style={{ fontSize: 16 }}>Widget preview</strong>
              <span style={{ width: 64 }} />
            </div>
            <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
              <iframe
                title="Full-screen widget"
                sandbox="allow-scripts"
                srcDoc={wrapped}
                style={{ width: "100%", height: "100%", border: 0, background: "#fff" }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false);

  if (language === "katex-block" || language === "math" || language === "latex") {
    return (
      <div
        className="rc6-block-math"
        data-testid="katex-block"
        dangerouslySetInnerHTML={{ __html: renderMathHtml(code, true) }}
      />
    );
  }
  if (language === "mermaid") {
    return <MermaidSvg code={code} />;
  }
  if (language === "html-widget" || language === "widget") {
    return <HtmlWidgetCard html={code} />;
  }

  return (
    <div className="rc6-code-card">
      <div className="rc6-code-head">
        <span>{language || "code"}</span>
        <button
          type="button"
          className="rc6-copy-btn"
          onClick={() => {
            navigator.clipboard?.writeText(code).catch(() => {});
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="rc6-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export default function RichMarkdown({ content }: { content: string }) {
  const processed = useMemo(() => preprocessMath(content || ""), [content]);
  return (
    <div className="md">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          img({ src, alt }) {
            const safe =
              typeof src === "string" &&
              (src.startsWith("/api/lab/file/") || src.startsWith("/api/pilot/image/"));
            if (!safe) return <span>{alt || ""}</span>;
            return (
              <a href={src} target="_blank" rel="noreferrer" style={{ display: "inline-block", margin: "8px 0" }}>
                <img
                  src={src}
                  alt={alt || "Chart"}
                  style={{
                    maxWidth: "100%",
                    maxHeight: 360,
                    borderRadius: 12,
                    border: "0.5px solid var(--ios-separator-opaque)",
                    display: "block",
                  }}
                />
              </a>
            );
          },
          pre({ children }) {
            return <>{children}</>;
          },
          code({ className, children, ...props }) {
            const match = /language-([\w-]+)/.exec(className || "");
            const raw = String(children).replace(/\n$/, "");
            const isBlock = Boolean(match) || raw.includes("\n");
            if (isBlock) {
              return <CodeBlock language={match?.[1] || ""} code={raw} />;
            }
            return (
              <code className="rc6-inline-code" {...props}>
                {children}
              </code>
            );
          },
          p({ children }) {
            return (
              <p>
                {Array.isArray(children)
                  ? children.map((ch, idx) =>
                      typeof ch === "string" ? <InlineMathText key={idx} text={ch} /> : ch,
                    )
                  : typeof children === "string"
                    ? <InlineMathText text={children} />
                    : children}
              </p>
            );
          },
        }}
      >
        {processed}
      </Markdown>
    </div>
  );
}
