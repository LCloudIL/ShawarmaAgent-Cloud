/**
 * Apple iOS 26 Liquid Glass edge-refraction helper (adapted from xenitV1/liquid-glass-skill).
 * Applies an SVG feDisplacementMap backdrop-filter on Chromium engines to elements marked
 * with [data-refract], while degrading gracefully to pure saturate+blur glass on Safari/Firefox
 * and disabling automatically under prefers-reduced-transparency.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
let defsEl: SVGDefsElement | null = null;
let counter = 0;
const observed = new WeakMap<Element, ResizeObserver>();

function isChromium(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  return /Chrome\/\d+/.test(ua) && !/Firefox|FxiOS|EdgiOS|CriOS/.test(ua);
}

function canRefract(): boolean {
  if (typeof window === "undefined" || !isChromium()) return false;
  if (!window.CSS || !CSS.supports("backdrop-filter", "url(#lg-probe)")) return false;
  if (window.matchMedia?.("(prefers-reduced-transparency: reduce)").matches) return false;
  return true;
}

function ensureDefs(): SVGDefsElement {
  if (defsEl) return defsEl;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.style.cssText =
    "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none";
  defsEl = document.createElementNS(SVG_NS, "defs");
  svg.appendChild(defsEl);
  document.body.appendChild(svg);
  return defsEl;
}

function roundedRectField(x: number, y: number, hw: number, hh: number, r: number) {
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  const qx = ax - (hw - r);
  const qy = ay - (hh - r);
  const sx = x < 0 ? -1 : 1;
  const sy = y < 0 ? -1 : 1;
  if (qx > 0 && qy > 0) {
    const len = Math.hypot(qx, qy) || 1;
    return { d: len - r, nx: (qx / len) * sx, ny: (qy / len) * sy };
  }
  if (qx > qy) return { d: qx - r, nx: sx, ny: 0 };
  return { d: qy - r, nx: 0, ny: sy };
}

function buildDisplacementDataUrl(w: number, h: number, radius: number, bezel: number): string {
  const scale = w * h > 160000 ? 0.5 : 1;
  const cw = Math.max(8, Math.round(w * scale));
  const ch = Math.max(8, Math.round(h * scale));
  const r = Math.min(radius * scale, Math.min(cw, ch) / 2);
  const bz = Math.max(4, bezel * scale);
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const img = ctx.createImageData(cw, ch);
  const data = img.data;
  const hw = cw / 2;
  const hh = ch / 2;
  for (let py = 0; py < ch; py++) {
    for (let px = 0; px < cw; px++) {
      const f = roundedRectField(px + 0.5 - hw, py + 0.5 - hh, hw, hh, r);
      const inside = -f.d;
      let vx = 0;
      let vy = 0;
      if (inside < bz && inside > -1) {
        const t = 1 - Math.max(0, inside) / bz;
        const m = Math.pow(t * t * (3 - 2 * t), 1.6);
        vx = -f.nx * m;
        vy = -f.ny * m;
      }
      const i = (py * cw + px) * 4;
      data[i] = Math.round(128 + Math.max(-1, Math.min(1, vx)) * 127);
      data[i + 1] = Math.round(128 + Math.max(-1, Math.min(1, vy)) * 127);
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

function applyRefraction(el: HTMLElement) {
  const rect = el.getBoundingClientRect();
  const w = Math.round(rect.width);
  const h = Math.round(rect.height);
  if (w < 16 || h < 16) return;
  const cs = getComputedStyle(el);
  const radius = Math.min(parseFloat(cs.borderTopLeftRadius) || 20, Math.min(w, h) / 2);
  const bezel = Math.min(20, Math.max(8, radius * 0.55));
  const strength = parseFloat(el.dataset.refract || "0.85") || 0.85;
  const blurPx = parseFloat(el.dataset.refractBlur || "14") || 14;
  const dataUrl = buildDisplacementDataUrl(w, h, radius, bezel);
  if (!dataUrl) return;

  const defs = ensureDefs();
  let fid = el.dataset.lgFilterId;
  let filter: Element | null = fid ? document.getElementById(fid) : null;
  if (!filter) {
    fid = "lg-refract-" + ++counter;
    el.dataset.lgFilterId = fid;
    filter = document.createElementNS(SVG_NS, "filter");
    filter.setAttribute("id", fid);
    filter.setAttribute("color-interpolation-filters", "sRGB");
    defs.appendChild(filter);
  }
  filter.setAttribute("x", "0");
  filter.setAttribute("y", "0");
  filter.setAttribute("width", String(w));
  filter.setAttribute("height", String(h));
  filter.setAttribute("filterUnits", "userSpaceOnUse");
  filter.innerHTML =
    `<feImage href="${dataUrl}" x="0" y="0" width="${w}" height="${h}" result="map"/>` +
    `<feDisplacementMap in="SourceGraphic" in2="map" scale="${Math.round(14 * strength)}" xChannelSelector="R" yChannelSelector="G"/>`;

  el.style.backdropFilter = `url(#${fid}) saturate(190%) blur(${blurPx}px)`;
  el.classList.add("is-refracting");
}

export function initLiquidRefraction(): () => void {
  if (!canRefract()) return () => {};
  const scan = () => {
    document.querySelectorAll<HTMLElement>("[data-refract]").forEach((el) => {
      if (observed.has(el)) return;
      const ro = new ResizeObserver(() => applyRefraction(el));
      ro.observe(el);
      observed.set(el, ro);
      applyRefraction(el);
    });
  };
  scan();
  const mo = new MutationObserver(() => scan());
  mo.observe(document.body, { childList: true, subtree: true });
  return () => {
    mo.disconnect();
  };
}
