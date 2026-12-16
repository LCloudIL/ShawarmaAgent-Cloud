/**
 * WebGL2 AI Orb Shader Component (from Shawarma-Native-Kit/skills/webgl-shader-design)
 * Zero Three.js overhead. DPR <= 1.5, 30fps budget, pauses on visibilitychange,
 * handles contextlost cleanly, and falls back gracefully to a static radial-gradient.
 */

import { useEffect, useRef, useState } from "react";
import { isReducedMotion } from "./motion";

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
void main() {
  gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
uniform vec2 sizePx;
uniform float seconds;
uniform float level;
uniform vec3 colorA;
uniform vec3 colorB;
uniform vec3 colorC;
out vec4 pixel;

void main() {
  vec2 p = (2.0 * gl_FragCoord.xy - sizePx) / min(sizePx.x, sizePx.y);
  float r = length(p);
  float a = clamp(level, 0.0, 1.0);
  float wave = 0.028 * sin(6.5 * p.y + seconds * 2.2)
             + 0.020 * cos(5.0 * p.x - seconds * 1.7)
             + 0.014 * sin(9.0 * (p.x + p.y) + seconds * 3.1);
  float edge = 0.62 + 0.13 * a + wave;
  float core = 1.0 - smoothstep(edge - 0.07, edge + 0.05, r);
  float halo = exp(-2.6 * max(r - edge * 0.72, 0.0)) * (0.45 + 0.35 * a);
  float rim  = smoothstep(edge - 0.18, edge - 0.02, r) * core;

  float t1 = clamp(0.5 + p.y * 0.58 + 0.18 * sin(seconds * 1.1 + p.x * 2.0), 0.0, 1.0);
  float t2 = clamp(0.5 + p.x * 0.55 + 0.18 * cos(seconds * 0.9 - p.y * 2.0), 0.0, 1.0);
  vec3 c = mix(mix(colorA, colorB, t1), colorC, t2 * 0.65);
  c += vec3(0.42, 0.65, 0.85) * rim * 0.55;

  float alpha = clamp(core + halo * 0.55, 0.0, 1.0);
  pixel = vec4(c * alpha, alpha);
}
`;

const PALETTES: Record<
  "voice" | "cyber",
  { a: [number, number, number]; b: [number, number, number]; c: [number, number, number]; css: string }
> = {
  voice: {
    a: [0.22, 0.36, 0.98],
    b: [0.15, 0.86, 0.96],
    c: [0.58, 0.32, 0.98],
    css: "radial-gradient(circle at 32% 28%, #5ce1ff 0%, #3b6bff 48%, #7b4dff 82%, transparent 100%)",
  },
  cyber: {
    a: [0.0, 0.94, 1.0],
    b: [0.49, 0.23, 0.93],
    c: [1.0, 0.16, 0.56],
    css: "radial-gradient(circle at 30% 25%, #00f0ff 0%, #7c3aed 50%, #ff2a85 84%, transparent 100%)",
  },
};

export default function VoiceOrb({
  size = 180,
  level = 0.25,
  palette = "voice",
  active = true,
  className = "",
}: {
  size?: number;
  level?: number;
  palette?: "voice" | "cyber";
  active?: boolean;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const levelRef = useRef(level);
  levelRef.current = level;
  const [fallback, setFallback] = useState(() => isReducedMotion());

  useEffect(() => {
    if (isReducedMotion()) {
      setFallback(true);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;

    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext("webgl2", {
        alpha: true,
        antialias: true,
        premultipliedAlpha: true,
        powerPreference: "low-power",
      });
    } catch {
      gl = null;
    }
    if (!gl) {
      setFallback(true);
      return;
    }

    const compile = (type: number, src: string) => {
      const sh = gl!.createShader(type);
      if (!sh) return null;
      gl!.shaderSource(sh, src);
      gl!.compileShader(sh);
      if (!gl!.getShaderParameter(sh, gl!.COMPILE_STATUS)) {
        gl!.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      setFallback(true);
      return;
    }
    const prog = gl.createProgram();
    if (!prog) {
      setFallback(true);
      return;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      setFallback(true);
      return;
    }

    const uSize = gl.getUniformLocation(prog, "sizePx");
    const uSec = gl.getUniformLocation(prog, "seconds");
    const uLevel = gl.getUniformLocation(prog, "level");
    const uA = gl.getUniformLocation(prog, "colorA");
    const uB = gl.getUniformLocation(prog, "colorB");
    const uC = gl.getUniformLocation(prog, "colorC");

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const px = Math.round(size * dpr);
    canvas.width = px;
    canvas.height = px;
    gl.viewport(0, 0, px, px);

    const pal = PALETTES[palette];
    let smoothLevel = levelRef.current;
    let raf = 0;
    let lastTs = 0;
    const startTs = performance.now();
    let hidden = document.hidden;

    const render = (ts: number) => {
      if (hidden || !active) return;
      raf = requestAnimationFrame(render);
      // 30fps energy budget
      if (ts - lastTs < 32) return;
      lastTs = ts;

      const target = Math.max(0, Math.min(1, levelRef.current));
      smoothLevel += (target - smoothLevel) * (target > smoothLevel ? 0.35 : 0.12);

      gl!.clearColor(0, 0, 0, 0);
      gl!.clear(gl!.COLOR_BUFFER_BIT);
      gl!.useProgram(prog);
      gl!.uniform2f(uSize, px, px);
      gl!.uniform1f(uSec, (ts - startTs) / 1000);
      gl!.uniform1f(uLevel, smoothLevel);
      gl!.uniform3fv(uA, pal.a);
      gl!.uniform3fv(uB, pal.b);
      gl!.uniform3fv(uC, pal.c);
      gl!.drawArrays(gl!.TRIANGLES, 0, 3);
    };

    const onVis = () => {
      hidden = document.hidden;
      cancelAnimationFrame(raf);
      if (!hidden && active) raf = requestAnimationFrame(render);
    };
    const onLost = (e: Event) => {
      e.preventDefault();
      cancelAnimationFrame(raf);
      setFallback(true);
    };

    document.addEventListener("visibilitychange", onVis);
    canvas.addEventListener("webglcontextlost", onLost);
    if (!hidden && active) raf = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVis);
      canvas.removeEventListener("webglcontextlost", onLost);
      try {
        gl?.deleteProgram(prog);
      } catch {
        // ignore
      }
    };
  }, [size, palette, active]);

  const pal = PALETTES[palette];
  return (
    <div
      className={`sa-orb-wrap ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <div
        className="sa-orb-fallback"
        style={{
          background: pal.css,
          opacity: fallback ? 1 : 0.25,
        }}
      />
      {!fallback && <canvas ref={canvasRef} className="sa-orb-canvas" />}
    </div>
  );
}
