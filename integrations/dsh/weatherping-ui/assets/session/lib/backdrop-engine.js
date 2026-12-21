/**
 * WeatherPing Dynamic Card Backdrop Engine
 * - Combines compressed diffusion WebP backdrop (subtle slow CSS drift)
 *   with a lightweight HTML5 Canvas atmospheric overlay on the right ~40%.
 * - Single global requestAnimationFrame loop, capped at 30fps in calm mode.
 * - Uses IntersectionObserver + document.visibilitychange so off-screen or
 *   background cards consume 0% CPU.
 */

export class WeatherBackdropEngine {
  constructor({ calmFps = 30, activeFps = 60 } = {}) {
    this.cards = new Map(); // canvas -> { kind, visible, particles, seed }
    this.calmMode = true;
    this.calmFps = calmFps;
    this.activeFps = activeFps;
    this.rafId = null;
    this.lastDraw = 0;
    this.elapsed = 0;
    this.motionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)") ?? null;
    this.reducedMotion = this.motionQuery?.matches ?? false;
    this._onMotion = (event) => {
      this.reducedMotion = event.matches;
      for (const rec of this.cards.values()) this._syncPlate(rec);
      this._ensureLoop();
    };
    this.motionQuery?.addEventListener?.("change", this._onMotion);

    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const rec = this.cards.get(entry.target);
          if (rec) {
            rec.visible = entry.isIntersecting;
            this._syncPlate(rec);
          }
        }
        this._ensureLoop();
      },
      { threshold: 0.05 }
    );

    this._onVis = () => {
      for (const rec of this.cards.values()) this._syncPlate(rec);
      this._ensureLoop();
    };
    document.addEventListener("visibilitychange", this._onVis);
  }

  setCalmMode(calm) {
    this.calmMode = Boolean(calm);
  }

  register(canvas, kind = "clear") {
    if (this.cards.has(canvas)) this.unregister(canvas);
    const rec = {
      canvas,
      kind,
      visible: true,
      seed: Math.random() * 100,
      drops: this._makeDrops(kind),
    };
    this.cards.set(canvas, rec);
    this.observer.observe(canvas);
    this._drawOne(canvas, rec, this.elapsed);
    this._syncPlate(rec);
    this._ensureLoop();
    return () => this.unregister(canvas);
  }

  unregister(canvas) {
    const rec = this.cards.get(canvas);
    if (rec) { rec.visible = false; this._syncPlate(rec); }
    this.observer.unobserve(canvas);
    this.cards.delete(canvas);
    this._ensureLoop();
  }

  destroy() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.observer.disconnect();
    document.removeEventListener("visibilitychange", this._onVis);
    this.motionQuery?.removeEventListener?.("change", this._onMotion);
    this.cards.clear();
  }

  _makeDrops(kind) {
    if (kind === "rain") {
      // Mix of fast falling streaks and slow trickling glass beads
      return {
        streaks: Array.from({ length: 16 }, (_, i) => ({
          xRatio: 0.56 + ((i * 37) % 42) / 100,
          yPhase: ((i * 53) % 100) / 100,
          speed: 0.32 + (i % 4) * 0.11,
          len: 10 + (i % 3) * 5,
          alpha: 0.14 + (i % 3) * 0.07,
        })),
        beads: Array.from({ length: 8 }, (_, i) => ({
          xRatio: 0.62 + ((i * 29) % 34) / 100,
          yPhase: ((i * 71) % 100) / 100,
          speed: 0.045 + (i % 3) * 0.02,
          r: 1.3 + (i % 3) * 0.45,
        })),
      };
    }
    if (kind === "clear") {
      return {
        motes: Array.from({ length: 14 }, (_, i) => ({
          xRatio: 0.54 + ((i * 41) % 44) / 100,
          yRatio: 0.12 + ((i * 23) % 76) / 100,
          r: 0.9 + (i % 3) * 0.55,
          phase: i * 1.1,
          speed: 0.45 + (i % 3) * 0.2,
        })),
      };
    }
    // alert / storm
    return {
      sparks: Array.from({ length: 10 }, (_, i) => ({
        xRatio: 0.58 + ((i * 31) % 38) / 100,
        yPhase: ((i * 47) % 100) / 100,
        speed: 0.24 + (i % 3) * 0.08,
        len: 8 + (i % 3) * 4,
      })),
    };
  }

  _hasVisibleCards() {
    if (document.hidden || this.reducedMotion) return false;
    for (const rec of this.cards.values()) {
      if (rec.visible) return true;
    }
    return false;
  }

  _syncPlate(rec) {
    const plate = rec.canvas.parentElement?.querySelector('.wp-card-plate');
    if (plate) plate.style.animationPlayState = rec.visible && !document.hidden && !this.reducedMotion ? 'running' : 'paused';
  }

  _ensureLoop() {
    if (!this._hasVisibleCards()) {
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      return;
    }
    if (this.rafId) return;
    const tick = (now) => {
      if (!this._hasVisibleCards()) {
        this.rafId = null;
        return;
      }
      const interval = 1000 / (this.calmMode ? this.calmFps : this.activeFps);
      if (now - this.lastDraw >= interval) {
        const dt = Math.min(0.08, (now - (this.lastDraw || now)) / 1000);
        this.lastDraw = now;
        this.elapsed += dt * (this.calmMode ? 0.72 : 1.15);
        for (const [canvas, rec] of this.cards.entries()) {
          if (rec.visible) this._drawOne(canvas, rec, this.elapsed);
        }
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _drawOne(canvas, rec, t) {
    const parent = canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    if (rec.kind === "rain") {
      // Soft icy atmospheric shimmer on right edge
      const glow = ctx.createRadialGradient(w * 0.9, h * 0.45, 6, w * 0.9, h * 0.45, w * 0.36);
      const breath = 0.09 + 0.04 * Math.sin(t * 1.1 + rec.seed);
      glow.addColorStop(0, `rgba(125, 211, 252, ${breath.toFixed(3)})`);
      glow.addColorStop(1, "rgba(125, 211, 252, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      // Angled fine rain streaks (right 42%)
      ctx.lineCap = "round";
      for (const s of rec.drops.streaks) {
        const y = ((s.yPhase + t * s.speed) % 1.25 - 0.12) * h;
        const x = s.xRatio * w - (y / h) * 14;
        const grad = ctx.createLinearGradient(x, y, x - 3.5, y + s.len);
        grad.addColorStop(0, "rgba(186, 230, 253, 0)");
        grad.addColorStop(0.65, `rgba(186, 230, 253, ${s.alpha})`);
        grad.addColorStop(1, `rgba(224, 242, 254, ${(s.alpha * 1.5).toFixed(2)})`);
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - 3.2, y + s.len);
        ctx.stroke();
      }

      // Slow trickling glass water droplets with faint trail
      for (const b of rec.drops.beads) {
        const progress = (b.yPhase + t * b.speed) % 1.15;
        const y = progress * h;
        const wobble = Math.sin(y * 0.06 + rec.seed) * 1.4;
        const x = b.xRatio * w + wobble;
        const trail = ctx.createLinearGradient(x, y - 16, x, y);
        trail.addColorStop(0, "rgba(186, 230, 253, 0)");
        trail.addColorStop(1, "rgba(186, 230, 253, 0.22)");
        ctx.strokeStyle = trail;
        ctx.lineWidth = b.r * 0.7;
        ctx.beginPath();
        ctx.moveTo(x - wobble * 0.4, y - 16);
        ctx.lineTo(x, y);
        ctx.stroke();

        ctx.fillStyle = "rgba(224, 242, 254, 0.55)";
        ctx.beginPath();
        ctx.arc(x, y, b.r, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (rec.kind === "alert") {
      // Restrained cloud-internal warm amber & violet atmospheric pulse
      const cycle = (t * 0.42 + rec.seed) % 6.5;
      let flash = 0;
      if (cycle > 4.6 && cycle < 4.78) flash = 0.26;
      else if (cycle > 4.86 && cycle < 5.05) flash = 0.16;

      const baseBreath = 0.12 + 0.05 * Math.sin(t * 1.35 + rec.seed);
      const rad = ctx.createRadialGradient(w * 0.88, h * 0.48, 4, w * 0.88, h * 0.48, w * 0.38);
      rad.addColorStop(0, `rgba(251, 146, 60, ${(baseBreath + flash * 0.65).toFixed(3)})`);
      rad.addColorStop(0.5, `rgba(192, 132, 252, ${(0.06 + flash * 0.45).toFixed(3)})`);
      rad.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = rad;
      ctx.fillRect(0, 0, w, h);

      // Fine slant squall particles on far right
      ctx.strokeStyle = "rgba(253, 186, 116, 0.16)";
      ctx.lineWidth = 1;
      for (const sp of rec.drops.sparks) {
        const y = ((sp.yPhase + t * sp.speed) % 1.2 - 0.1) * h;
        const x = sp.xRatio * w - (y / h) * 18;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - 4.5, y + sp.len);
        ctx.stroke();
      }
    } else {
      // Clear / Wind / Overview: silky luminous wind ribbons + drifting light motes
      for (let i = 0; i < 3; i++) {
        const yBase = h * (0.26 + i * 0.24);
        const phase = t * (0.65 + i * 0.15) + i * 1.9 + rec.seed;
        const grad = ctx.createLinearGradient(w * 0.52, yBase, w, yBase);
        grad.addColorStop(0, "rgba(56, 189, 248, 0)");
        grad.addColorStop(0.55, i === 1 ? "rgba(253, 224, 71, 0.13)" : "rgba(103, 232, 249, 0.18)");
        grad.addColorStop(1, "rgba(165, 243, 252, 0.04)");
        ctx.strokeStyle = grad;
        ctx.lineWidth = i === 1 ? 1.8 : 1.3;
        ctx.beginPath();
        ctx.moveTo(w * 0.52, yBase + Math.sin(phase) * 5);
        ctx.bezierCurveTo(
          w * 0.68, yBase - 12 + Math.cos(phase * 0.9) * 7,
          w * 0.84, yBase + 10 + Math.sin(phase * 1.1) * 6,
          w * 1.02, yBase - 4 + Math.cos(phase) * 5
        );
        ctx.stroke();
      }

      for (const m of rec.drops.motes) {
        const x = ((m.xRatio + Math.sin(t * 0.25 * m.speed + m.phase) * 0.04)) * w;
        const y = m.yRatio * h + Math.cos(t * 0.5 * m.speed + m.phase) * 6;
        const alpha = 0.16 + 0.22 * (0.5 + 0.5 * Math.sin(t * 1.4 + m.phase));
        ctx.fillStyle = `rgba(224, 242, 254, ${alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(x, y, m.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }
}
