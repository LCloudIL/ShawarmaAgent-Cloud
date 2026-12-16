/**
 * Native Motion Design Engine (from Shawarma-Native-Kit/skills/native-motion-design)
 * Interruptible WAAPI springs, FLIP shared-element capsule transitions,
 * tactile press physics, and reduced-motion compliance.
 */

export const SPRINGS = {
  tap: { duration: 85, easing: "cubic-bezier(0.2, 0.75, 0.25, 1)" },
  release: { duration: 220, easing: "cubic-bezier(0.22, 1.28, 0.36, 1)" },
  snappy: { duration: 240, easing: "cubic-bezier(0.22, 1.18, 0.36, 1)" },
  smooth: { duration: 320, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
  sheet: { duration: 360, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
  liquid: { duration: 420, easing: "cubic-bezier(0.22, 1.24, 0.36, 1)" },
} as const;

const activePress = new WeakMap<Element, Animation>();
const activeFlip = new WeakMap<Element, Animation>();

export function isReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  if (document.documentElement.dataset.motion === "reduced") return true;
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/**
 * Interruptible tactile press (85ms down, 220ms spring release).
 * Call press(el, true) on pointerdown; false on pointerup/pointercancel/lostpointercapture.
 */
export function press(el: HTMLElement | null, down: boolean, scale = 0.94): void {
  if (!el) return;
  const from = getComputedStyle(el).transform;
  activePress.get(el)?.cancel();
  const to = down ? `scale(${scale})` : "none";
  el.style.transform = to;
  if (!el.animate || isReducedMotion()) return;
  const cfg = down ? SPRINGS.tap : SPRINGS.release;
  const anim = el.animate(
    [{ transform: from === "none" ? "scale(1)" : from }, { transform: to }],
    { duration: cfg.duration, easing: cfg.easing },
  );
  activePress.set(el, anim);
}

/**
 * FLIP shared-element capsule animation for TabBar / Dock / SegmentedControl.
 * Moves a single sliding Liquid Glass indicator cleanly between buttons, interruptible.
 */
export function flipIndicator(
  indicator: HTMLElement | null,
  container: HTMLElement | null,
  target: HTMLElement | null,
  instant = false,
): void {
  if (!indicator || !container || !target) return;
  const cRect = container.getBoundingClientRect();
  const tRect = target.getBoundingClientRect();
  if (!tRect.width || !tRect.height) return;

  const prevRect = indicator.getBoundingClientRect();
  const hadPrev =
    prevRect.width > 0 &&
    prevRect.height > 0 &&
    indicator.dataset.ready === "1";

  const nextLeft = tRect.left - cRect.left;
  const nextTop = tRect.top - cRect.top;

  indicator.style.width = `${tRect.width}px`;
  indicator.style.height = `${tRect.height}px`;
  indicator.style.transform = `translate3d(${nextLeft}px, ${nextTop}px, 0)`;
  indicator.style.opacity = "1";
  indicator.dataset.ready = "1";

  if (instant || !hadPrev || !indicator.animate || isReducedMotion()) return;

  const prevLeft = prevRect.left - cRect.left;
  const prevTop = prevRect.top - cRect.top;
  const dx = prevLeft - nextLeft;
  const dy = prevTop - nextTop;
  const sx = prevRect.width / tRect.width;
  const sy = prevRect.height / tRect.height;

  if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.02) return;

  activeFlip.get(indicator)?.cancel();
  const stretch = Math.min(1.08, 1 + Math.abs(dx) / 600);
  const anim = indicator.animate(
    [
      {
        transform: `translate3d(${nextLeft + dx}px, ${nextTop + dy}px, 0) scale(${sx}, ${sy})`,
      },
      {
        transform: `translate3d(${nextLeft + dx * 0.25}px, ${nextTop + dy * 0.25}px, 0) scale(${stretch}, ${1 / Math.sqrt(stretch)})`,
        offset: 0.42,
      },
      {
        transform: `translate3d(${nextLeft}px, ${nextTop}px, 0) scale(1, 1)`,
      },
    ],
    {
      duration: SPRINGS.liquid.duration,
      easing: SPRINGS.liquid.easing,
    },
  );
  activeFlip.set(indicator, anim);
}

/**
 * Icon micro-bounce when a tab becomes active.
 */
export function popIcon(el: HTMLElement | null): void {
  if (!el || !el.animate || isReducedMotion()) return;
  el.animate(
    [
      { transform: "scale(0.86)" },
      { transform: "scale(1.12)", offset: 0.55 },
      { transform: "scale(1)" },
    ],
    { duration: 280, easing: SPRINGS.snappy.easing },
  );
}
