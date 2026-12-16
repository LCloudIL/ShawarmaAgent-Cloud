/**
 * iOS PWA viewport synchronization.
 *
 * Radical RC5.1 model: the shell height is MEASURED, never trusted to
 * CSS viewport units. In standalone PWA on iPhone (black-translucent +
 * viewport-fit=cover) innerHeight / 100dvh / fixed inset:0 can report a
 * viewport shorter than the physical screen (safe areas subtracted),
 * leaving a dead zone under the tab bar and composer. screen.height is
 * the physical size in CSS points, so in standalone mode the shell is
 * pinned to max(innerHeight, visualViewport.height, screen.height).
 * In a browser tab screen.height is larger than the window, so there
 * the shell follows innerHeight only. A real keyboard (visualViewport
 * much shorter than the measured app height) still shrinks the shell.
 */

function isStandalone(): boolean {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as { standalone?: boolean }).standalone === true
  );
}

let probe: HTMLDivElement | null = null;
export function safeInsets(): { top: number; bottom: number } {
  if (!probe) {
    probe = document.createElement("div");
    probe.style.cssText =
      "position:fixed;visibility:hidden;pointer-events:none;" +
      "padding-top:env(safe-area-inset-top,0px);" +
      "padding-bottom:env(safe-area-inset-bottom,0px)";
    document.body.appendChild(probe);
  }
  const cs = getComputedStyle(probe);
  return {
    top: parseFloat(cs.paddingTop) || 0,
    bottom: parseFloat(cs.paddingBottom) || 0,
  };
}

export function measuredAppHeight(): number {
  const vv = window.visualViewport;
  let h = Math.max(window.innerHeight, vv?.height ?? 0);
  if (isStandalone()) {
    // Calibrated on iPhone 17 Pro Max (iOS 26.6): innerHeight excludes
    // the bottom safe area and the fixed shell is offset from the
    // physical top, so screen.height overshoots (tab bar cut off)
    // while innerHeight alone undershoots (dead zone). innerHeight +
    // safe-area-inset-bottom lands the shell on the physical bottom.
    // Pixel-calibrated on device: content is clipped exactly at
    // innerHeight; anything taller cuts the tab bar. The remaining
    // physical strip below is outside the web view in the current
    // status-bar configuration.
    h = window.innerHeight;
  }
  return Math.round(h);
}

export function layoutDebug(): string {
  const vv = window.visualViewport;
  const sa = safeInsets();
  return (
    `inner ${window.innerHeight} vv ${Math.round(vv?.height ?? 0)} ` +
    `screen ${screen.height} sa ${sa.top}/${sa.bottom} ` +
    `app ${measuredAppHeight()} standalone ${isStandalone() ? 1 : 0}`
  );
}

export function followViewport(shell: HTMLElement | null): () => void {
  if (!shell || typeof window === "undefined") return () => {};
  const vv = window.visualViewport;
  let frame = 0;

  function sync() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const appH = measuredAppHeight();
      shell!.style.setProperty("--app-h", `${appH}px`);
      if (!vv || Math.abs(vv.scale - 1) > 0.02) {
        shell!.classList.remove("vv-kb-open");
        shell!.style.removeProperty("--vv-top");
        shell!.style.removeProperty("--vv-h");
        return;
      }
      const kbOpen = appH - vv.height > 120;
      if (!kbOpen) {
        shell!.classList.remove("vv-kb-open");
        shell!.style.removeProperty("--vv-top");
        shell!.style.removeProperty("--vv-h");
        return;
      }
      shell!.style.setProperty("--vv-top", `${Math.round(vv.offsetTop)}px`);
      shell!.style.setProperty("--vv-h", `${Math.round(vv.height)}px`);
      shell!.classList.add("vv-kb-open");
    });
  }

  const bindings: Array<[EventTarget, string]> = [
    [window, "pageshow"],
    [window, "orientationchange"],
    [window, "resize"],
  ];
  if (vv) bindings.push([vv, "scroll"], [vv, "resize"]);
  bindings.forEach(([t, e]) => t.addEventListener(e, sync, { passive: true }));
  sync();
  // iOS settles standalone geometry late; re-measure a few times.
  const timers = [100, 400, 1000].map((ms) => window.setTimeout(sync, ms));

  return () => {
    cancelAnimationFrame(frame);
    timers.forEach((t) => window.clearTimeout(t));
    bindings.forEach(([t, e]) => t.removeEventListener(e, sync));
  };
}

/** Pause decorative animation while the document is hidden (Retrowave). */
export function watchDocumentVisibility(): () => void {
  if (typeof document === "undefined") return () => {};
  const root = document.documentElement;
  const sync = () => {
    if (document.hidden) root.setAttribute("data-doc-hidden", "true");
    else root.removeAttribute("data-doc-hidden");
  };
  document.addEventListener("visibilitychange", sync);
  sync();
  return () => {
    document.removeEventListener("visibilitychange", sync);
    root.removeAttribute("data-doc-hidden");
  };
}
