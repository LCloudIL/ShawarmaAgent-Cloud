import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { flipIndicator, isReducedMotion, popIcon, press } from "../native/motion";
import "./components.css";

export function haptic(ms = 10) {
  try {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      navigator.vibrate(ms);
    }
  } catch {
    // ignore unsupported environments
  }
}

export function NavigationBar({
  title,
  backLabel,
  onBack,
  right,
}: {
  title: string;
  backLabel?: string;
  onBack?: () => void;
  right?: ReactNode;
}) {
  return (
    <div className="ios-navbar">
      <div style={{ minWidth: 64, display: "flex", alignItems: "center" }}>
        {onBack && (
          <button
            type="button"
            className="ios-navbar-back"
            onPointerDown={(e) => press(e.currentTarget, true, 0.94)}
            onPointerUp={(e) => press(e.currentTarget, false)}
            onPointerCancel={(e) => press(e.currentTarget, false)}
            onClick={() => {
              haptic();
              onBack();
            }}
          >
            <ChevronLeft />
            <span>{backLabel || "Назад"}</span>
          </button>
        )}
      </div>
      <div className="ios-navbar-title">{title}</div>
      <div
        style={{
          minWidth: 64,
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
        }}
      >
        {right}
      </div>
    </div>
  );
}

export function Section({
  title,
  footer,
  children,
}: {
  title?: string;
  footer?: string;
  children: ReactNode;
}) {
  return (
    <div className="ios-section">
      {title && <div className="ios-section-header">{title}</div>}
      <div className="ios-list">{children}</div>
      {footer && <div className="ios-section-footer">{footer}</div>}
    </div>
  );
}

export function Row({
  icon,
  iconBg,
  title,
  subtitle,
  value,
  chevron,
  trailing,
  onClick,
  testId,
}: {
  icon?: ReactNode;
  iconBg?: string;
  title: ReactNode;
  subtitle?: ReactNode;
  value?: ReactNode;
  chevron?: boolean;
  trailing?: ReactNode;
  onClick?: () => void;
  testId?: string;
}) {
  const cls = `ios-row${icon ? " has-icon" : ""}${onClick ? " clickable" : ""}`;
  const inner = (
    <>
      {icon && (
        <span
          className="ios-row-icon"
          style={{ background: iconBg || "var(--ios-accent)" }}
        >
          {icon}
        </span>
      )}
      <span className="ios-row-body">
        <span className="ios-row-title">{title}</span>
        {subtitle && <span className="ios-row-sub">{subtitle}</span>}
      </span>
      {value !== undefined && <span className="ios-row-value">{value}</span>}
      {trailing}
      {chevron && <ChevronRight className="ios-chevron" />}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        className={cls}
        data-testid={testId}
        onPointerDown={(e) => press(e.currentTarget, true, 0.985)}
        onPointerUp={(e) => press(e.currentTarget, false)}
        onPointerCancel={(e) => press(e.currentTarget, false)}
        onClick={() => {
          haptic();
          onClick();
        }}
      >
        {inner}
      </button>
    );
  }
  return (
    <div className={cls} data-testid={testId}>
      {inner}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  testId,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  testId?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      className="ios-toggle"
      onClick={() => {
        haptic();
        onChange(!checked);
      }}
    >
      <span className="ios-toggle-knob" />
    </button>
  );
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useLayoutEffect(() => {
    const sync = (instant = false) =>
      flipIndicator(
        indicatorRef.current,
        containerRef.current,
        btnRefs.current[value] || null,
        instant,
      );
    sync(false);
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => sync(true))
        : null;
    if (ro && containerRef.current) ro.observe(containerRef.current);
    return () => ro?.disconnect();
  }, [value, options.length]);

  return (
    <div
      ref={containerRef}
      className="ios-segmented"
      role="tablist"
      aria-label={label}
    >
      <span ref={indicatorRef} className="ios-seg-indicator" aria-hidden="true" />
      {options.map((opt) => (
        <button
          key={opt.value}
          ref={(el) => {
            btnRefs.current[opt.value] = el;
          }}
          type="button"
          role="tab"
          className={value === opt.value ? "active" : ""}
          aria-selected={value === opt.value}
          onClick={() => {
            haptic(8);
            onChange(opt.value);
          }}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function SearchBar({
  value,
  onChange,
  placeholder = "Поиск",
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="ios-search">
      <Search style={{ width: 16, height: 16 }} />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
      />
      {value && (
        <button
          type="button"
          aria-label="Очистить поиск"
          style={{ padding: 2, minHeight: 24 }}
          onClick={() => onChange("")}
        >
          <X style={{ width: 14, height: 14 }} />
        </button>
      )}
    </label>
  );
}

export function Sheet({
  open,
  onClose,
  title,
  backLabel,
  fullscreen,
  right,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  backLabel?: string;
  fullscreen?: boolean;
  right?: ReactNode;
  children: ReactNode;
}) {
  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ y0: number; t0: number; active: boolean }>({
    y0: 0,
    t0: 0,
    active: false,
  });

  useEffect(() => {
    if (open) {
      setRendered(true);
      setClosing(false);
      if (sheetRef.current) sheetRef.current.style.transform = "";
      return;
    }
    if (!rendered) return;
    if (isReducedMotion()) {
      setRendered(false);
      setClosing(false);
      return;
    }
    setClosing(true);
    const t = window.setTimeout(() => {
      setRendered(false);
      setClosing(false);
    }, 210);
    return () => window.clearTimeout(t);
  }, [open, rendered]);

  if (!rendered) return null;

  function onDragStart(e: React.PointerEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, input, select, textarea")) return;
    if ((scrollRef.current?.scrollTop ?? 0) > 2) return;
    drag.current = { y0: e.clientY, t0: performance.now(), active: true };
  }

  function onDragMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!drag.current.active || !sheetRef.current) return;
    const dy = e.clientY - drag.current.y0;
    if (Math.abs(dy) > 8 && !e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    if (dy <= 0) {
      sheetRef.current.style.transform = `translate3d(0, ${Math.max(-14, dy * 0.14)}px, 0)`;
    } else {
      sheetRef.current.style.transform = `translate3d(0, ${dy}px, 0)`;
    }
  }

  function onDragEnd(e: React.PointerEvent<HTMLDivElement>) {
    if (!drag.current.active) return;
    drag.current.active = false;
    const dy = e.clientY - drag.current.y0;
    const dt = Math.max(16, performance.now() - drag.current.t0);
    const velocity = dy / dt;
    if (dy > 96 || (dy > 38 && velocity > 0.55)) {
      haptic(8);
      onClose();
    } else if (sheetRef.current) {
      sheetRef.current.style.transition =
        "transform 260ms cubic-bezier(0.22, 1.18, 0.36, 1)";
      sheetRef.current.style.transform = "translate3d(0, 0, 0)";
      window.setTimeout(() => {
        if (sheetRef.current) sheetRef.current.style.transition = "";
      }, 280);
    }
  }

  return (
    <div
      className={`ios-sheet-backdrop${closing ? " closing" : ""}`}
      aria-hidden={closing || undefined}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={sheetRef}
        className={`ios-sheet${fullscreen ? " fullscreen" : ""}${closing ? " closing" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div
          className="ios-sheet-drag-zone"
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          onPointerCancel={onDragEnd}
        >
          <div className="ios-sheet-grabber" />
          <NavigationBar
            title={title}
            backLabel={backLabel || "Назад"}
            onBack={onClose}
            right={right}
          />
        </div>
        <div ref={scrollRef} className="ios-scroll">
          {children}
        </div>
      </div>
    </div>
  );
}

export function Spinner() {
  return <span className="ios-spinner" aria-label="Загрузка" />;
}

export function Toast({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div className="ios-toast" role="status">
      {message}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon?: ReactNode;
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="ios-empty">
      {icon}
      <h3>{title}</h3>
      <p>{body}</p>
      {action}
    </div>
  );
}

export function TabBar<T extends string>({
  tabs,
  active,
  onSelect,
  variant = "mobile",
}: {
  tabs: { id: T; label: string; icon: ReactNode; testId?: string; badge?: number }[];
  active: T;
  onSelect: (id: T) => void;
  variant?: "mobile" | "dock";
}) {
  const navRef = useRef<HTMLElement | null>(null);
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useLayoutEffect(() => {
    const sync = (instant = false) =>
      flipIndicator(
        pillRef.current,
        navRef.current,
        btnRefs.current[active] || null,
        instant,
      );
    sync(false);
    const ro =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => sync(true))
        : null;
    if (ro && navRef.current) ro.observe(navRef.current);
    return () => ro?.disconnect();
  }, [active, tabs.length]);

  const nav = (
    <nav
      ref={navRef}
      className={
        variant === "dock"
          ? "tg-side-dock lg-glass"
          : "ios-tabbar lg-glass"
      }
      aria-label="Основная навигация"
    >
      <span ref={pillRef} className="sa-sliding-pill" aria-hidden="true" />
      {tabs.map((t) => (
        <button
          key={t.id}
          ref={(el) => {
            btnRefs.current[t.id] = el;
          }}
          type="button"
          data-testid={t.testId}
          className={active === t.id ? "active" : ""}
          aria-current={active === t.id ? "page" : undefined}
          onPointerDown={(e) => press(e.currentTarget, true, 0.92)}
          onPointerUp={(e) => press(e.currentTarget, false)}
          onPointerCancel={(e) => press(e.currentTarget, false)}
          onClick={(e) => {
            haptic(8);
            const svg = e.currentTarget.querySelector("svg");
            if (svg) popIcon(svg as unknown as HTMLElement);
            onSelect(t.id);
          }}
        >
          {t.icon}
          <span>{t.label}</span>
          {t.badge ? <span className="ios-tabbar-badge">{t.badge}</span> : null}
        </button>
      ))}
    </nav>
  );

  if (variant === "dock") return nav;
  return <div className="ios-tabbar-wrap">{nav}</div>;
}
