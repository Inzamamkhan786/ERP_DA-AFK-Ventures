import { useEffect, useRef } from 'react';

interface Particle {
  x: number;
  y: number;
  baseX: number;
  baseY: number;
  vx: number;
  vy: number;
  radius: number;
  seed: number;
  color: string;
}

interface Segment {
  text: string;
  color: string;
}

export interface ParticleTextProps {
  /** Wordmark shown as particles. Multi-word strings split into primary + accent colours. */
  text: string;
  className?: string;
  /** Colour of the first word / primary segment. */
  primaryColor?: string;
  /** Colour of later words / accent segment. */
  accentColor?: string;
}

/** Canvas font shorthand needs weight before size: "900 48px Family". */
const FONT_FAMILY = '"Segoe UI", Inter, Arial, sans-serif';
const FONT_WEIGHT = '900';
const ALPHA_MIN = 18;

const fontOf = (size: number) => `${FONT_WEIGHT} ${size}px ${FONT_FAMILY}`;

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

function nearColor(r: number, g: number, b: number, hex: string, tolerance = 48) {
  const h = hex.replace('#', '');
  const tr = parseInt(h.slice(0, 2), 16);
  const tg = parseInt(h.slice(2, 4), 16);
  const tb = parseInt(h.slice(4, 6), 16);
  return Math.abs(r - tr) <= tolerance && Math.abs(g - tg) <= tolerance && Math.abs(b - tb) <= tolerance;
}

function toRgba(hex: string, a = 1) {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
}

function segmentsOf(text: string, primary: string, accent: string): Segment[] {
  const parts = text.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return [{ text: text.trim() || ' ', color: primary }];
  // same colour on both words → one solid wordmark; otherwise first word primary, rest accent
  if (primary.toLowerCase() === accent.toLowerCase()) {
    return [{ text: parts.join(' '), color: primary }];
  }
  return [
    { text: parts[0], color: primary },
    { text: parts.slice(1).join(' '), color: accent },
  ];
}

function fitFontSize(ctx: CanvasRenderingContext2D, segments: Segment[], width: number, height: number) {
  // fill most of the wrapper so a short box still reads as a solid wordmark
  const maxW = width * 0.98;
  const maxH = height * 0.92;
  let size = clamp(Math.min(maxH, width * 0.3), 28, 96);
  for (let i = 0; i < 28; i++) {
    ctx.font = fontOf(size);
    const gap = Math.max(8, size * 0.18);
    const total = segments.reduce((sum, s, idx) => sum + ctx.measureText(s.text).width + (idx ? gap : 0), 0);
    if (total <= maxW && size * 1.05 <= maxH) break;
    size = Math.max(28, size * 0.94);
  }
  return size;
}

function buildParticles(width: number, height: number, segments: Segment[]): Particle[] {
  if (width < 8 || height < 8 || !segments.length) return [];

  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.ceil(width));
  off.height = Math.max(1, Math.ceil(height));
  const ctx = off.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  const fontSize = fitFontSize(ctx, segments, width, height);
  ctx.font = fontOf(fontSize);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const gap = Math.max(8, fontSize * 0.18);
  const widths = segments.map((s) => ctx.measureText(s.text).width);
  const totalW = widths.reduce((sum, w, i) => sum + w + (i ? gap : 0), 0);
  let x = (width - totalW) / 2;
  const y = height / 2;

  for (let i = 0; i < segments.length; i++) {
    ctx.fillStyle = segments[i].color;
    ctx.fillText(segments[i].text, x, y);
    x += widths[i] + gap;
  }

  const { data } = ctx.getImageData(0, 0, off.width, off.height);
  const step = fontSize < 52 ? 1.8 : 2.2;
  const baseRadius = Math.max(1.6, fontSize * 0.032);
  const particles: Particle[] = [];
  const mono = segments.length === 1;

  for (let py = 0; py < off.height; py += step) {
    for (let px = 0; px < off.width; px += step) {
      const i = (Math.floor(py) * off.width + Math.floor(px)) * 4;
      const a = data[i + 3];
      if (a < ALPHA_MIN) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      // solid wordmark: take every opaque pixel; multi-colour: keep only matching ink
      const match = mono ? segments[0] : segments.find((s) => nearColor(r, g, b, s.color));
      if (!match) continue;

      const col = Math.floor(px / step);
      const row = Math.floor(py / step);
      const accentDot = col % 5 === 0 && row % 4 === 2;
      const radius = accentDot ? baseRadius * 1.25 : baseRadius;

      particles.push({
        x: px,
        y: py,
        baseX: px,
        baseY: py,
        vx: 0,
        vy: 0,
        radius,
        seed: Math.random() * Math.PI * 2,
        color: toRgba(match.color, 1),
      });
    }
  }
  return particles;
}

/**
 * Brand wordmark as dense circular particles: readable at rest, soft organic drift, and a snappy
 * mouse/touch scatter with a red glow under the pointer.
 */
export function ParticleText({
  text,
  className = '',
  primaryColor = '#000000',
  accentColor = '#ff0033',
}: ParticleTextProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const particlesRef = useRef<Particle[]>([]);
  const pointerRef = useRef<{ x: number; y: number; active: boolean }>({ x: 0, y: 0, active: false });
  const sizeRef = useRef({ w: 0, h: 0 });
  const textRef = useRef(text);
  const colorsRef = useRef({ primaryColor, accentColor });
  textRef.current = text;
  colorsRef.current = { primaryColor, accentColor };

  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let alive = true;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const syncSize = () => {
      const rect = wrap.getBoundingClientRect();
      const w = Math.max(1, rect.width);
      const h = Math.max(1, rect.height);
      sizeRef.current = { w, h };
      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      // buffer only — CSS keeps the visible box at the wrapper's rem height
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = '';
      canvas.style.height = '';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const { primaryColor: p, accentColor: a } = colorsRef.current;
      particlesRef.current = buildParticles(w, h, segmentsOf(textRef.current, p, a));
    };

    const rebuild = () => {
      void document.fonts.ready.then(() => {
        if (alive) syncSize();
      });
      syncSize();
    };

    const setPointer = (e: PointerEvent, active: boolean) => {
      const rect = wrap.getBoundingClientRect();
      pointerRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top, active };
    };

    const onMove = (e: PointerEvent) => setPointer(e, true);
    const onDown = (e: PointerEvent) => {
      wrap.setPointerCapture(e.pointerId);
      setPointer(e, true);
    };
    const onUp = (e: PointerEvent) => {
      if (wrap.hasPointerCapture(e.pointerId)) wrap.releasePointerCapture(e.pointerId);
      pointerRef.current.active = false;
    };
    const onLeave = () => {
      pointerRef.current.active = false;
    };

    wrap.addEventListener('pointermove', onMove);
    wrap.addEventListener('pointerdown', onDown);
    wrap.addEventListener('pointerup', onUp);
    wrap.addEventListener('pointercancel', onUp);
    wrap.addEventListener('pointerleave', onLeave);

    const ro = new ResizeObserver(rebuild);
    ro.observe(wrap);
    rebuild();

    const tick = (t: number) => {
      if (!alive) return;
      const { w, h } = sizeRef.current;
      ctx.clearRect(0, 0, w, h);

      const pointer = pointerRef.current;
      const interactDist = clamp(w * 0.24, 55, 95);

      if (pointer.active) {
        const glowR = clamp(w * 0.24, 50, 100);
        const glow = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, glowR);
        glow.addColorStop(0, 'rgba(255,46,76,0.34)');
        glow.addColorStop(0.45, 'rgba(255,46,76,0.12)');
        glow.addColorStop(1, 'rgba(255,46,76,0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(pointer.x, pointer.y, glowR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.beginPath();
        ctx.arc(pointer.x, pointer.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      for (const p of particlesRef.current) {
        if (pointer.active) {
          const dx = p.x - pointer.x;
          const dy = p.y - pointer.y;
          const d = Math.hypot(dx, dy) || 0.0001;
          if (d < interactDist) {
            const force = (1 - d / interactDist) * 1.9;
            const ux = dx / d;
            const uy = dy / d;
            p.vx += ux * force * 1.9;
            p.vy += uy * force * 1.9;
          }
        }

        if (!reduceMotion) {
          const driftX = Math.sin(t * 0.0013 + p.seed) * 0.5;
          const driftY = Math.cos(t * 0.0011 + p.seed) * 0.4;
          p.vx += (p.baseX + driftX - p.x) * 0.02;
          p.vy += (p.baseY + driftY - p.y) * 0.02;
        }

        p.vx += (p.baseX - p.x) * 0.08;
        p.vy += (p.baseY - p.y) * 0.08;
        p.x += p.vx;
        p.y += p.vy;
        p.vx *= 0.73;
        p.vy *= 0.73;

        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fill();
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      wrap.removeEventListener('pointermove', onMove);
      wrap.removeEventListener('pointerdown', onDown);
      wrap.removeEventListener('pointerup', onUp);
      wrap.removeEventListener('pointercancel', onUp);
      wrap.removeEventListener('pointerleave', onLeave);
    };
  }, [text, primaryColor, accentColor]);

  return (
    <div
      ref={wrapRef}
      className={`particle-text ${className}`.trim()}
      aria-label={text}
      role="img"
    >
      <span className="sr-only">{text}</span>
      <canvas ref={canvasRef} aria-hidden="true" />
    </div>
  );
}
