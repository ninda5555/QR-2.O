/**
 * React Bits Vanilla Motion Engine for EmberPOS
 * Authentic ports of React Bits primitives (reactbits.dev):
 * - Aurora (Soft flowing WebGL-style 2D backdrop)
 * - BlurText (Staggered word blur-to-sharp entrance)
 * - SpotlightCard (Pointer-tracking radial spotlight + masked 1px border glow)
 * - BorderGlow (Conic cursor-angle edge illumination)
 * - ClickSpark (Canvas particle bursts on click)
 * - CountUp (Damped spring numeric roll between values)
 * - Magnet (Subtle magnetic cursor pull on primary CTAs)
 */

const REDUCED_MOTION = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const seenBlurKeys = new Set();
const seenStaggerKeys = new Set();
const prevCountValues = new Map();
let initialized = false;

export function initReactBits() {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;

  if (!REDUCED_MOTION()) {
    startAuroraBackdrop();
    startClickSparkOverlay();
    startPointerEffects();
  }
}

/* ---------------- 1. AURORA BACKDROP ---------------- */
function startAuroraBackdrop() {
  const canvas = document.getElementById('rb-aurora');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let w = 0;
  let h = 0;
  let t = 0;
  let raf = 0;

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    w = Math.floor(window.innerWidth * 0.5);
    h = Math.floor(window.innerHeight * 0.5);
    canvas.width = Math.max(1, Math.floor(w * dpr * 0.5));
    canvas.height = Math.max(1, Math.floor(h * dpr * 0.5));
  };
  resize();
  window.addEventListener('resize', resize, { passive: true });

  const ribbons = [
    { cx: 0.78, cy: 0.14, rx: 0.45, ry: 0.28, color: 'rgba(228, 194, 125, 0.14)', speed: 0.35, phase: 0 },
    { cx: 0.25, cy: 0.84, rx: 0.48, ry: 0.30, color: 'rgba(18, 223, 150, 0.09)', speed: 0.27, phase: 2.1 },
    { cx: 0.52, cy: 0.32, rx: 0.38, ry: 0.22, color: 'rgba(212, 165, 86, 0.08)', speed: 0.42, phase: 4.3 },
  ];

  const tick = () => {
    t += 0.012;
    const cw = canvas.width;
    const ch = canvas.height;
    ctx.clearRect(0, 0, cw, ch);

    for (const r of ribbons) {
      const x = (r.cx + Math.sin(t * r.speed + r.phase) * 0.12) * cw;
      const y = (r.cy + Math.cos(t * r.speed * 0.8 + r.phase) * 0.09) * ch;
      const rad = Math.max(cw, ch) * r.rx;
      const grad = ctx.createRadialGradient(x, y, 0, x, y, rad);
      grad.addColorStop(0, r.color);
      grad.addColorStop(0.55, r.color.replace(/[\d.]+\)$/, '0.03)'));
      grad.addColorStop(1, 'transparent');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, cw, ch);
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) cancelAnimationFrame(raf);
    else raf = requestAnimationFrame(tick);
  });
}

/* ---------------- 2. CLICK SPARK OVERLAY ---------------- */
function startClickSparkOverlay() {
  const canvas = document.getElementById('rb-sparks');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const bursts = [];
  const colors = ['#e4c27d', '#fff0c7', '#12df96'];
  let raf = 0;

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize();
  window.addEventListener('resize', resize, { passive: true });

  const spawnBurst = (x, y) => {
    const now = performance.now();
    const count = 9;
    const sparks = Array.from({ length: count }, (_, i) => {
      const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      return {
        angle,
        dist: 24 + Math.random() * 14,
        len: 9 + Math.random() * 5,
        color: colors[i % colors.length],
      };
    });
    bursts.push({ x, y, start: now, duration: 480, sparks });
    if (bursts.length > 24) bursts.shift();
    if (!raf) raf = requestAnimationFrame(draw);
  };

  const draw = (now) => {
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (let b = bursts.length - 1; b >= 0; b--) {
      const burst = bursts[b];
      const p = (now - burst.start) / burst.duration;
      if (p >= 1) {
        bursts.splice(b, 1);
        continue;
      }
      const ease = 1 - Math.pow(1 - p, 3);
      const alpha = 1 - p * p;

      for (const s of burst.sparks) {
        const curDist = ease * s.dist;
        const curLen = s.len * (1 - p);
        const x1 = burst.x + Math.cos(s.angle) * curDist;
        const y1 = burst.y + Math.sin(s.angle) * curDist;
        const x2 = burst.x + Math.cos(s.angle) * (curDist + curLen);
        const y2 = burst.y + Math.sin(s.angle) * (curDist + curLen);

        ctx.strokeStyle = s.color;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    raf = bursts.length ? requestAnimationFrame(draw) : 0;
  };

  document.addEventListener('pointerdown', (e) => {
    const trigger = e.target?.closest?.('.btn, .dish-card, .role-card, .tab, .nav-btn');
    if (trigger) spawnBurst(e.clientX, e.clientY);
  }, { passive: true });
}

/* ---------------- 3. SPOTLIGHT CARD + BORDER GLOW + MAGNET ---------------- */
function startPointerEffects() {
  let activeSpot = null;
  let activeBorder = null;
  let activeMagnet = null;

  document.addEventListener('pointermove', (e) => {
    const spot = e.target?.closest?.('.dish-card, .kpi, .table-card, .kds-card, .role-card, .rb-spotlight');
    if (activeSpot && activeSpot !== spot) {
      activeSpot.style.setProperty('--rb-spot-opacity', '0');
    }
    activeSpot = spot || null;
    if (spot) {
      const rect = spot.getBoundingClientRect();
      spot.style.setProperty('--mx', `${(e.clientX - rect.left).toFixed(1)}px`);
      spot.style.setProperty('--my', `${(e.clientY - rect.top).toFixed(1)}px`);
      spot.style.setProperty('--rb-spot-opacity', '1');
    }

    const borderCard = e.target?.closest?.('.bill-panel, .sticky-cart-bar, .modal, .rb-border-glow');
    if (activeBorder && activeBorder !== borderCard) {
      activeBorder.style.setProperty('--edge-proximity', '0');
    }
    activeBorder = borderCard || null;
    if (borderCard) {
      const rect = borderCard.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = e.clientX - cx;
      const dy = e.clientY - cy;
      let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
      if (deg < 0) deg += 360;
      const distX = Math.min(e.clientX - rect.left, rect.right - e.clientX);
      const distY = Math.min(e.clientY - rect.top, rect.bottom - e.clientY);
      const minDist = Math.max(0, Math.min(distX, distY));
      const prox = Math.max(25, Math.min(100, 100 - minDist * 0.55));
      borderCard.style.setProperty('--cursor-angle', `${deg.toFixed(1)}deg`);
      borderCard.style.setProperty('--edge-proximity', `${prox.toFixed(0)}`);
    }

    const mag = e.target?.closest?.('.btn.primary, .btn.emerald');
    if (activeMagnet && activeMagnet !== mag) {
      activeMagnet.style.removeProperty('--mag-x');
      activeMagnet.style.removeProperty('--mag-y');
    }
    activeMagnet = mag || null;
    if (mag) {
      const rect = mag.getBoundingClientRect();
      const ox = ((e.clientX - (rect.left + rect.width / 2)) / (rect.width / 2)) * 3.5;
      const oy = ((e.clientY - (rect.top + rect.height / 2)) / (rect.height / 2)) * 2.5;
      mag.style.setProperty('--mag-x', `${ox.toFixed(2)}px`);
      mag.style.setProperty('--mag-y', `${oy.toFixed(2)}px`);
    }
  }, { passive: true });
}

/* ---------------- 4. POST-RENDER HYDRATION (BlurText, CountUp, Stagger) ---------------- */
export function applyReactBitsEffects(root = document) {
  const reduced = REDUCED_MOTION();

  // BlurText staggered word reveal (runs once per unique key)
  root.querySelectorAll('[data-rb-blur]').forEach((el) => {
    const key = el.getAttribute('data-rb-blur');
    const text = el.textContent || '';
    const fullKey = `${key}:${text}`;
    if (reduced || seenBlurKeys.has(fullKey)) return;
    seenBlurKeys.add(fullKey);

    const words = text.trim().split(/\s+/);
    el.textContent = '';
    words.forEach((w, idx) => {
      const span = document.createElement('span');
      span.className = 'rb-blur-word';
      span.style.animationDelay = `${idx * 55}ms`;
      span.textContent = w + (idx < words.length - 1 ? '\u00A0' : '');
      el.appendChild(span);
    });
  });

  // Staggered card grid reveal (runs once per view/tab render key)
  root.querySelectorAll('[data-rb-stagger]').forEach((container) => {
    const key = container.getAttribute('data-rb-stagger');
    if (reduced || seenStaggerKeys.has(key)) return;
    seenStaggerKeys.add(key);

    Array.from(container.children).forEach((child, i) => {
      if (i < 18) {
        child.classList.add('rb-stagger-in');
        child.style.animationDelay = `${i * 28}ms`;
      }
    });
  });

  // CountUp smooth numeric roll between previous and current values
  root.querySelectorAll('[data-rb-count]').forEach((el) => {
    const key = el.getAttribute('data-rb-count');
    const target = Number(el.getAttribute('data-rb-val') || 0);
    const prefix = el.getAttribute('data-rb-prefix') ?? '₹';
    const decimals = Number(el.getAttribute('data-rb-decimals') ?? 2);
    const prev = prevCountValues.has(key) ? prevCountValues.get(key) : Math.max(0, target * 0.4);
    prevCountValues.set(key, target);

    if (reduced || Math.abs(target - prev) < 0.01) {
      el.textContent = `${prefix}${target.toFixed(decimals)}`;
      return;
    }

    const start = performance.now();
    const duration = 420;
    const step = (now) => {
      const p = Math.min(1, (now - start) / duration);
      const ease = 1 - Math.pow(1 - p, 3);
      const val = prev + (target - prev) * ease;
      el.textContent = `${prefix}${val.toFixed(decimals)}`;
      if (p < 1) requestAnimationFrame(step);
      else el.textContent = `${prefix}${target.toFixed(decimals)}`;
    };
    requestAnimationFrame(step);
  });
}
