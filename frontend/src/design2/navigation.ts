import {
  useLayoutEffect,
  useState,
  useEffect,
  type RefObject,
  useRef,
} from "react";
import { followViewport } from "../native/viewport";
import { nearBottom } from "../native/anchor";
import type { ToolEventItem } from "../ChatOverlays";
/**
 * Conservative navigation gestures for the Design2 shell.
 *
 * Only an intentional downward drag from the chat action menu handle is
 * intercepted. Edge swipes stay entirely native so iOS/Safari system Back,
 * vertical scrolling, text selection and pinch zoom remain browser-owned.
 */
export function useSwipeNavigation(
  root: RefObject<HTMLElement | null>,
  onBack: () => void,
) {
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    const host = root.current;
    if (!host || typeof window === "undefined") return;
    type Drag = {
      x: number;
      y: number;
      t: number;
      lastX: number;
      lastY: number;
      lastT: number;
      axis: "pending" | "back" | "dismiss" | "native";
      target: HTMLElement | null;
    };
    let drag: Drag | null = null;
    const isInteractive = (node: HTMLElement | null) =>
      !!node?.closest(
        "button,a,input,textarea,select,summary,[contenteditable=true]",
      );
    const headerSurface = (node: HTMLElement | null) =>
      node?.closest<HTMLElement>(".d-menu-title");
    const onUp = (event: PointerEvent) => finish(event);
    const onCancel = (event: PointerEvent) => finish(event, true);
    const onDown = (event: PointerEvent) => {
      if (
        !event.isPrimary ||
        (event.pointerType !== "touch" && event.pointerType !== "pen")
      )
        return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (isInteractive(target)) return;
      const dismissSurface = target?.closest<HTMLElement>(".d-menu");
      // Native sheets already own drag-to-dismiss; only enhance the simple
      // chat action menu, where the heading is a dedicated safe drag target.
      if (!dismissSurface || !headerSurface(target)) return;
      drag = {
        x: event.clientX,
        y: event.clientY,
        t: performance.now(),
        lastX: event.clientX,
        lastY: event.clientY,
        lastT: performance.now(),
        axis: "pending",
        target: dismissSurface,
      };
    };
    const onMove = (event: PointerEvent) => {
      if (!drag || !event.isPrimary) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (drag.axis === "pending") {
        if (Math.hypot(dx, dy) < 10) return;
        if (Math.abs(dy) > Math.abs(dx) * 1.25 && dy > 0 && drag.target) {
          drag.axis = "dismiss";
          host.setPointerCapture?.(event.pointerId);
        } else {
          drag.axis = "native";
          drag = null;
          return;
        }
      }
      if (drag.axis === "native") return;
      event.preventDefault();
      const distance =
        drag.axis === "back"
          ? Math.min(92, dx)
          : Math.min(180, Math.max(0, dy));
      if (drag.target) {
        drag.target.style.transform =
          drag.axis === "back"
            ? `translate3d(${distance}px,0,0)`
            : `translate3d(0,${distance}px,0)`;
        drag.target.classList.add("d2-swipe-dragging");
      }
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      drag.lastT = performance.now();
    };
    const finish = (event: PointerEvent, cancelled = false) => {
      if (!drag) return;
      const current = drag;
      drag = null;
      const dx = event.clientX - current.x;
      const dy = event.clientY - current.y;
      const dt = Math.max(16, performance.now() - current.lastT);
      const velocity =
        (current.axis === "back"
          ? event.clientX - current.lastX
          : event.clientY - current.lastY) / dt;
      const commit =
        !cancelled &&
        ((current.axis === "back" &&
          (dx > 72 || (dx > 30 && velocity > 0.55))) ||
          (current.axis === "dismiss" &&
            (dy > 104 || (dy > 42 && velocity > 0.55))));
      if (current.target) {
        current.target.style.transition =
          "transform 220ms cubic-bezier(.22,1.2,.36,1)";
        current.target.style.transform = commit
          ? current.axis === "back"
            ? "translate3d(105%,0,0)"
            : "translate3d(0,105%,0)"
          : "";
        current.target.classList.remove("d2-swipe-dragging");
        window.setTimeout(
          () => current.target?.style.removeProperty("transition"),
          240,
        );
      }
      if (commit) back.current();
    };
    host.addEventListener("pointerdown", onDown, { passive: true });
    host.addEventListener("pointermove", onMove, { passive: false });
    host.addEventListener("pointerup", onUp, { passive: true });
    host.addEventListener("pointercancel", onCancel, { passive: true });
    return () => {
      host.removeEventListener("pointerdown", onDown);
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerup", onUp);
      host.removeEventListener("pointercancel", onCancel);
      drag = null;
    };
  }, [root]);
}

export function useWide() {
  const [wide, set] = useState(() => matchMedia("(min-width: 880px)").matches);
  useEffect(() => {
    const q = matchMedia("(min-width: 880px)");
    const sync = () => set(q.matches);
    q.addEventListener("change", sync);
    return () => q.removeEventListener("change", sync);
  }, []);
  return wide;
}
export function useFrame(
  ref: RefObject<HTMLDivElement | null>,
  ready: boolean,
) {
  useLayoutEffect(() => {
    if (ready) return followViewport(ref.current);
  }, [ready, ref]);
}
export function useReader(
  box: RefObject<HTMLDivElement | null>,
  key: string,
  enabled: boolean,
  follow: RefObject<boolean>,
  setJump: (x: boolean) => void,
  session: boolean,
) {
  const marks = useRef(
    new Map<string, { mid?: string; dy: number; y: number; end: boolean }>(),
  );
  useLayoutEffect(() => {
    if (!session) marks.current.clear();
  }, [session]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !enabled) return;
    const list = el.firstElementChild;
    let previous = marks.current.get(key);
    const locate = () => {
      if (!el.clientHeight) return;
      const end = nearBottom(el, 54);
      follow.current = end;
      setJump(!end);
      let row: HTMLElement | undefined;
      if (!end) {
        const top = el.getBoundingClientRect().top;
        const rows = el.querySelectorAll<HTMLElement>("[data-mid]");
        let i = 0,
          j = rows.length;
        while (i < j) {
          const k = (i + j) >> 1;
          if (rows[k].getBoundingClientRect().bottom <= top) i = k + 1;
          else j = k;
        }
        row = rows[i];
      }
      previous = {
        mid: row?.dataset.mid,
        dy: row
          ? row.getBoundingClientRect().top - el.getBoundingClientRect().top
          : 0,
        y: el.scrollTop,
        end,
      };
      marks.current.set(key, previous);
    };
    const restore = () => {
      if (!el.clientHeight) return;
      if (!previous || previous.end || follow.current)
        el.scrollTop = key === ":tasks" ? 0 : el.scrollHeight;
      else {
        const row =
          previous.mid &&
          el.querySelector<HTMLElement>(
            `[data-mid="${CSS.escape(previous.mid)}"]`,
          );
        if (row)
          el.scrollTop +=
            row.getBoundingClientRect().top -
            el.getBoundingClientRect().top -
            previous.dy;
        else el.scrollTop = previous.y;
      }
      locate();
    };
    follow.current = previous?.end ?? true;
    restore();
    const obs = new ResizeObserver(restore);
    if (list) obs.observe(list);
    obs.observe(el);
    el.addEventListener("scroll", locate, { passive: true });
    return () => {
      obs.disconnect();
      el.removeEventListener("scroll", locate);
    };
  }, [box, key, enabled, session]);
}
type Frame = {
  id: string;
  text: string;
  thinking: string;
  tool_events: ToolEventItem[];
  phase: string;
};
export function useLive(
  active: string | undefined,
  refresh: () => Promise<void>,
) {
  const [partial, stream] = useState<Frame>({
    id: "",
    text: "",
    thinking: "",
    tool_events: [],
    phase: "",
  });
  const reload = useRef(refresh);
  reload.current = refresh;
  useEffect(() => {
    if (!active) return;
    const events = new EventSource("/api/live/" + encodeURIComponent(active));
    let next: Frame | undefined,
      frame = 0,
      closed = false,
      retry = 0,
      timer = 0;
    const flush = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (next && !closed) stream(next);
      next = undefined;
    };
    events.onerror = () => {
      if (closed) return;
      // EventSource retries itself, but refresh closes the stale UI gap on iOS/background proxies.
      void reload.current();
    };
    events.onmessage = (e) => {
      if (closed) return;
      let data;
      try {
        data = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!data) return;
      next = {
        id: active,
        text: data.result || "",
        thinking: data.thinking || "",
        tool_events: Array.isArray(data.tool_events) ? data.tool_events : [],
        phase: data.phase || "",
      };
      if (!["running", "queued"].includes(data.status)) {
        flush();
        closed = true;
        events.close();
        void reload.current();
      } else if (!frame) frame = requestAnimationFrame(flush);
    };
    return () => {
      closed = true;
      events.close();
      cancelAnimationFrame(frame);
    };
  }, [active]);
  return partial;
}
