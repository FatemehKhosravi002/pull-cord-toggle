"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";

export type Theme = "light" | "dark";

export interface PullCordToggleProps {
  /** Controlled mode (e.g. with next-themes). Leave empty to let the component manage the theme. */
  theme?: Theme;
  onThemeChange?: (theme: Theme) => void;
  storageKey?: string;
  shadeColor?: string;
  glowColor?: string;
  className?: string;
}

// Scene geometry (SVG units = CSS pixels)
const WIDTH = 240;
const HEIGHT = 420;
const ANCHOR = { x: 120, y: 132 };

// Rope tuning
const SEGMENTS = 16;
const SEG_LEN = 9;
const REST_LEN = SEGMENTS * SEG_LEN;
const MAX_PULL = 70; // how far the cord can stretch
const TRIGGER_PULL = 28; // stretch needed to flip the switch
const STEP = 1 / 120; // fixed physics step
const GRAVITY = 2200 * STEP * STEP;
const DAMPING = 0.99;

type Point = { x: number; y: number; px: number; py: number };

const createRope = (): Point[] =>
  Array.from({ length: SEGMENTS + 1 }, (_, i) => {
    const y = ANCHOR.y + i * SEG_LEN;
    return { x: ANCHOR.x, y, px: ANCHOR.x, py: y };
  });

// Smooth curve through the midpoints, so the rope never looks like straight segments
const toPath = (p: Point[]) => {
  let d = `M ${p[0].x} ${p[0].y}`;
  for (let i = 1; i < p.length - 1; i++) {
    const mx = (p[i].x + p[i + 1].x) / 2;
    const my = (p[i].y + p[i + 1].y) / 2;
    d += ` Q ${p[i].x} ${p[i].y} ${mx} ${my}`;
  }
  const end = p[p.length - 1];
  return `${d} L ${end.x} ${end.y}`;
};

function useTheme({ theme, onThemeChange, storageKey = "theme" }: PullCordToggleProps) {
  const [internal, setInternal] = useState<Theme>("light");
  const current = theme ?? internal;

  // Read the saved theme after mount to avoid hydration mismatches
  useEffect(() => {
    if (theme) return;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(storageKey);
    } catch {}
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const initial: Theme = saved === "dark" || saved === "light" ? saved : prefersDark ? "dark" : "light";
    setInternal(initial);
    document.documentElement.classList.toggle("dark", initial === "dark");
  }, [theme, storageKey]);

  const toggle = () => {
    const next: Theme = current === "dark" ? "light" : "dark";
    if (!theme) {
      setInternal(next);
      document.documentElement.classList.toggle("dark", next === "dark");
      try {
        localStorage.setItem(storageKey, next);
      } catch {}
    }
    onThemeChange?.(next);
  };

  return { current, toggle };
}

export default function PullCordToggle(props: PullCordToggleProps) {
  const { shadeColor = "#2f6f62", glowColor = "#ffd27a", className } = props;
  const { current, toggle } = useTheme(props);
  const isOn = current === "light";
  const id = useId().replace(/:/g, "");

  const pathRef = useRef<SVGPathElement>(null);
  const knobRef = useRef<HTMLButtonElement>(null);
  const rope = useRef<Point[]>(createRope());
  const drag = useRef<{ x: number; y: number; startX: number; startY: number; moved: boolean } | null>(null);
  const stretch = useRef({ value: 0, velocity: 0 });
  const frame = useRef(0);

  // Draw directly into the DOM: re-rendering React 60 times a second would be wasteful
  const draw = () => {
    const p = rope.current;
    const end = p[SEGMENTS];
    pathRef.current?.setAttribute("d", toPath(p));
    if (knobRef.current) knobRef.current.style.transform = `translate(${end.x - 22}px, ${end.y - 12}px)`;
  };

  const step = () => {
    const p = rope.current;
    const s = stretch.current;
    const held = drag.current;

    if (held) {
      s.value = Math.max(0, Math.hypot(held.x - ANCHOR.x, held.y - ANCHOR.y) - REST_LEN);
      s.velocity = 0;
    } else {
      // Damped spring: the cord bounces back instead of snapping
      s.velocity += (-260 * s.value - 9 * s.velocity) * STEP;
      s.value += s.velocity * STEP;
    }

    // Verlet integration: velocity is the difference from the previous position
    for (let i = 1; i <= SEGMENTS; i++) {
      const pt = p[i];
      const vx = (pt.x - pt.px) * DAMPING;
      const vy = (pt.y - pt.py) * DAMPING;
      pt.px = pt.x;
      pt.py = pt.y;
      pt.x += vx;
      pt.y += vy + GRAVITY;
    }

    const segment = SEG_LEN + s.value / SEGMENTS;
    for (let k = 0; k < 30; k++) {
      if (held) {
        p[SEGMENTS].x = held.x;
        p[SEGMENTS].y = held.y;
      }
      for (let i = 0; i < SEGMENTS; i++) {
        const a = p[i];
        const b = p[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        const diff = (dist - segment) / dist;
        // Weights: the anchor is fixed, the knob is heavier than the string
        const wa = i === 0 ? 0 : 1;
        const wb = i + 1 === SEGMENTS ? (held ? 0 : 0.35) : 1;
        const total = wa + wb || 1;
        a.x += dx * diff * (wa / total);
        a.y += dy * diff * (wa / total);
        b.x -= dx * diff * (wb / total);
        b.y -= dy * diff * (wb / total);
      }
    }
  };

  // Run the loop only while something is moving
  const wake = useCallback(() => {
    if (frame.current) return;
    let last = performance.now();
    let acc = 0;
    let calm = 0;
    const loop = (now: number) => {
      acc += Math.min((now - last) / 1000, 0.05);
      last = now;
      while (acc >= STEP) {
        step();
        acc -= STEP;
      }
      draw();
      const energy = rope.current.reduce((sum, pt) => sum + Math.abs(pt.x - pt.px) + Math.abs(pt.y - pt.py), 0);
      calm = !drag.current && energy < 0.15 && Math.abs(stretch.current.value) < 0.2 ? calm + 1 : 0;
      frame.current = calm > 30 ? 0 : requestAnimationFrame(loop);
    };
    frame.current = requestAnimationFrame(loop);
  }, []);

  useEffect(() => {
    draw();
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, []);

  // Send an S-shaped sideways kick down the cord: this is the visible wave
  const ripple = (strength: number) => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const side = Math.random() < 0.5 ? -1 : 1;
    rope.current.forEach((pt, i) => {
      pt.px += side * strength * Math.sin((i / SEGMENTS) * Math.PI * 2);
    });
    wake();
  };

  const toLocal = (e: ReactPointerEvent) => {
    const box = e.currentTarget.parentElement!.getBoundingClientRect();
    const scale = box.width / WIDTH; // stays correct if a parent is scaled
    return { x: (e.clientX - box.left) / scale, y: (e.clientY - box.top) / scale };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const { x, y } = toLocal(e);
    const end = rope.current[SEGMENTS];
    drag.current = { x: end.x, y: end.y, startX: x, startY: y, moved: false };
    wake();
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const held = drag.current;
    if (!held) return;
    const { x, y } = toLocal(e);
    if (Math.hypot(x - held.startX, y - held.startY) > 4) held.moved = true;
    if (!held.moved) return;
    const dx = x - ANCHOR.x;
    const dy = y - ANCHOR.y;
    const limit = Math.min(1, (REST_LEN + MAX_PULL) / (Math.hypot(dx, dy) || 1));
    held.x = ANCHOR.x + dx * limit;
    held.y = ANCHOR.y + dy * limit;
  };

  const tug = () => {
    stretch.current.velocity += 520;
    ripple(2.2);
    toggle();
  };

  const release = (cancelled: boolean) => {
    const held = drag.current;
    if (!held) return;
    drag.current = null;
    if (cancelled) return;
    if (!held.moved) return tug(); // a simple tap also works
    ripple(1 + stretch.current.value / 25);
    if (stretch.current.value >= TRIGGER_PULL) toggle();
  };

  return (
    <div className={className} style={{ position: "relative", width: WIDTH, height: HEIGHT, userSelect: "none" }}>
      <svg width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} style={{ overflow: "visible" }} aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-beam`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={glowColor} stopOpacity="0.55" />
            <stop offset="1" stopColor={glowColor} stopOpacity="0" />
          </linearGradient>
          <radialGradient id={`${id}-halo`}>
            <stop offset="0" stopColor={glowColor} stopOpacity="0.9" />
            <stop offset="1" stopColor={glowColor} stopOpacity="0" />
          </radialGradient>
        </defs>

        <g style={{ opacity: isOn ? 1 : 0, transition: "opacity .35s" }}>
          <path d="M 62 122 L 178 122 L 250 400 L -10 400 Z" fill={`url(#${id}-beam)`} />
          <circle cx="120" cy="128" r="56" fill={`url(#${id}-halo)`} />
        </g>

        <line x1="120" y1="0" x2="120" y2="66" stroke="#8a8f98" strokeWidth="3" />
        <circle cx="120" cy="123" r="15" fill={isOn ? "#fff3c4" : "#6b7280"} style={{ transition: "fill .25s" }} />
        <rect x="108" y="58" width="24" height="18" rx="5" fill="#c9a45c" />
        <path d="M 60 122 C 62 90 86 72 120 72 C 154 72 178 90 180 122 Z" fill={shadeColor} />
        <path d="M 74 112 C 80 94 94 83 110 80" stroke="#fff" strokeOpacity=".3" strokeWidth="4" strokeLinecap="round" fill="none" />
        <rect x="58" y="119" width="124" height="6" rx="3" fill="#c9a45c" />

        <path ref={pathRef} fill="none" stroke="#a8a29e" strokeWidth="2.5" strokeLinecap="round" />
      </svg>

      <button
        ref={knobRef}
        type="button"
        role="switch"
        aria-checked={isOn}
        aria-label="Light theme"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => release(false)}
        onPointerCancel={() => release(true)}
        onClick={(e) => e.detail === 0 && tug()} // keyboard only (Enter / Space)
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: 44, // comfortable touch target
          height: 44,
          padding: 0,
          border: 0,
          borderRadius: 22,
          background: "transparent",
          cursor: "grab",
          touchAction: "none",
          display: "flex",
          justifyContent: "center",
        }}
      >
        <span
          style={{
            marginTop: 8,
            width: 16,
            height: 26,
            borderRadius: "8px 8px 10px 10px",
            background: "linear-gradient(90deg,#8d6a2f,#f0d28c 45%,#9a7636)",
            boxShadow: "0 3px 8px rgba(0,0,0,.25)",
          }}
        />
      </button>
    </div>
  );
}
