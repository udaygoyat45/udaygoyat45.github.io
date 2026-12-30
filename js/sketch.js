/* Perlin flow field ("Random 8") with a soft edge.
   The body of the drawing sits in #sketch. Its lines carry on past that
   box, thin out and fade, and bend around the text column.
   Click, Enter, or Space starts a new seed. ?seed=N repeats a field.
   prefers-reduced-motion draws a still instead of animating. */
(function () {
  "use strict";
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  function rng(seed) {
    let s = seed;
    return function () {
      s |= 0; s = (s + 0x6D2B79F5) | 0;
      let m = Math.imul(s ^ (s >>> 15), 1 | s);
      m = (m + Math.imul(m ^ (m >>> 7), 61 | m)) ^ m;
      return ((m ^ (m >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeNoise(rand) {
    const P = new Float32Array(4096);
    for (let i = 0; i < 4096; i++) P[i] = rand();
    const ci = (a) => 0.5 * (1 - Math.cos(a * Math.PI));
    return function (x, y, oct = 5) {
      if (x < 0) x = -x; if (y < 0) y = -y;
      let xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, v = 0, amp = 0.5;
      for (let o = 0; o < oct; o++) {
        const off = xi + (yi << 4), rx = ci(xf), ry = ci(yf);
        let n1 = P[off & 4095]; n1 += rx * (P[(off + 1) & 4095] - n1);
        let n2 = P[(off + 16) & 4095]; n2 += rx * (P[(off + 17) & 4095] - n2);
        v += (n1 + ry * (n2 - n1)) * amp; amp *= 0.6864;
        xi <<= 1; xf *= 2; yi <<= 1; yf *= 2;
        if (xf >= 1) { xi++; xf--; } if (yf >= 1) { yi++; yf--; }
      }
      return v;
    };
  }

  const D = { density: 1.15, len: [110, 260], alpha: 0.95, width: 0.85, cap: 11, infl: 130, clear: 14, textFade: 45,
    reach: 170, fall: 1.8, densFall: 1.7, soft: 45, detail: 0.8 };

  // One box around everything in the text column.
  function textBox(root) {
    let l = 1e9, t = 1e9, r = -1e9, b = -1e9;
    const add = (q) => { if (q.width < 1) return; l = Math.min(l, q.left); t = Math.min(t, q.top); r = Math.max(r, q.right); b = Math.max(b, q.bottom); };
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), rg = document.createRange();
    let n;
    while ((n = w.nextNode())) {
      if (!n.textContent.trim() || n.parentElement.closest(".sr-only")) continue;
      rg.selectNodeContents(n);
      for (const q of rg.getClientRects()) add(q);
    }
    root.querySelectorAll("img, .pics").forEach((el) => add(el.getBoundingClientRect()));
    return r > l ? { l, t, r, b } : null;
  }

  function blur(a, w, h, r, passes = 2) {
    const tmp = new Float32Array(a.length), n = 2 * r + 1;
    for (let p = 0; p < passes; p++) {
      for (let y = 0; y < h; y++) {
        let s = 0; const row = y * w;
        for (let k = -r; k <= r; k++) s += a[row + clamp(k, 0, w - 1)];
        for (let x = 0; x < w; x++) { tmp[row + x] = s / n; s += a[row + Math.min(w - 1, x + r + 1)] - a[row + Math.max(0, x - r)]; }
      }
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += tmp[clamp(k, 0, h - 1) * w + x];
        for (let y = 0; y < h; y++) { a[y * w + x] = s / n; s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]; }
      }
    }
    return a;
  }

  function boxDist(x, y, r, rad) {
    const cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2, hw = (r.r - r.l) / 2, hh = (r.b - r.t) / 2;
    rad = Math.min(rad, hw, hh);
    const qx = Math.abs(x - cx) - (hw - rad), qy = Math.abs(y - cy) - (hh - rad);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - rad;
  }

  class Sketch {
    constructor(core, aside, textEl) {
      this.coreEl = core; this.aside = aside; this.textEl = textEl;
      // The ink layer keeps finished segments. The tip layer holds the
      // partly drawn head of each line and is redrawn every frame.
      const layer = () => { const c = document.createElement("canvas"); c.className = "sketch-layer"; c.setAttribute("aria-hidden", "true"); aside.prepend(c); return c; };
      this.tip = layer(); this.canvas = layer();
      this.ictx = this.canvas.getContext("2d"); this.tctx = this.tip.getContext("2d");
      this.reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
      this.raf = 0; this.live = [];
    }

    measure() {
      const a = this.aside.getBoundingClientRect(), k = this.coreEl.getBoundingClientRect(), t = this.textEl.getBoundingClientRect();
      const wide = t.left > k.left + k.width * 0.8;
      const vw = document.documentElement.clientWidth, vh = window.innerHeight;
      const S = Math.round(k.width), sc = clamp(S / 400, 0.55, 1.2), pad = Math.ceil((D.reach + 70) * sc);
      // Layers ride inside the aside so they follow it when it sticks.
      const top = a.top;
      const left = Math.max(0, Math.floor(k.left - pad)), right = Math.min(vw, Math.ceil(k.right + pad));
      const bottom = wide ? Math.max(k.bottom + 40, Math.min(a.top + vh, k.bottom + pad)) : k.bottom + pad;
      return { a, k, t, wide, vw, vh, S, sc, left, top, W: Math.round(right - left), H: Math.round(bottom - top) };
    }

    layout() {
      const g = this.measure(), { a, k, t } = g;
      Object.assign(this, { W: g.W, H: g.H, S: g.S, sc: g.sc, wide: g.wide });
      this.dpr = Math.min(devicePixelRatio || 1, 2);
      for (const c of [this.canvas, this.tip]) {
        c.width = Math.round(g.W * this.dpr); c.height = Math.round(g.H * this.dpr);
        Object.assign(c.style, { left: g.left - a.left + "px", top: g.top - a.top + "px", width: g.W + "px", height: g.H + "px" });
      }
      this.cx = Math.round(k.left - g.left); this.cy = Math.round(k.top - g.top);
      const box = textBox(this.textEl);
      this.rects = [];
      if (box) {
        const r = { l: box.l - g.left, t: box.t - g.top, r: box.r - g.left, b: box.b - g.top };
        // When the page scrolls, text slides past the pinned drawing,
        // so keep the whole height of the column clear.
        const scrolls = document.documentElement.scrollHeight > g.vh + 4 || !!this.textEl.querySelector("img");
        if (g.wide && scrolls) { r.t = Math.min(r.t, -g.H); r.b = Math.max(r.b, 2 * g.H); r.l = Math.min(r.l, t.left - g.left); }
        if (!g.wide) r.b = Math.max(r.b, g.H + 400);
        this.rects.push(r);
      }
    }

    build(seed) {
      cancelAnimationFrame(this.raf);
      this.seed = seed;
      this.layout();
      const R = (this.R = rng(seed));
      const noise = makeNoise(R);
      const rr = (this.rr = (a, b) => a + R() * (b - a));
      const a1 = rr(1.225, 3.266), a2 = rr(1.225, 3.266), a3 = rr(1.225, 3.266), a4 = rr(1.225, 3.266);
      rr(2.03, 3.38);
      const S = this.S, sc = this.sc;
      this.tone = (x, y) => noise(((x - this.cx) / S) * a1 * 0.75 + 17, ((y - this.cy) / S) * a2 * 0.75 + 31);

      const G = (this.G = 4), gw = (this.gw = Math.ceil(this.W / G) + 2), gh = (this.gh = Math.ceil(this.H / G) + 2), N = gw * gh;
      this.infl = D.infl * Math.max(sc, 0.7); this.clear = D.clear * Math.max(sc, 0.8);

      const sd = (this.sd = new Float32Array(N));
      for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) sd[j * gw + i] = this.rects.length ? boxDist(i * G, j * G, this.rects[0], 6) : 2000;

      // Beyond the box the lookup drifts away smoothly, so the pattern
      // continues instead of mirroring.
      const drift = (e) => (e * e) / (e + 0.25) * 2.2;
      const fx = (this.fx = new Float32Array(N)), fy = (this.fy = new Float32Array(N)), sp = (this.sp = new Float32Array(N));
      for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
        const nx = (i * G - this.cx) / S, ny = (j * G - this.cy) / S;
        const ex = drift(nx < 0 ? -nx : nx > 1 ? nx - 1 : 0), ey = drift(ny < 0 ? -ny : ny > 1 ? ny - 1 : 0);
        const vx = 1 - 2 * noise(a4 + 4 + a2 * Math.sin(TAU * nx) + ex, a4 + 4 + a2 * Math.sin(TAU * ny) + ey);
        const vy = 1 - 2 * noise(a2 + 4 + a3 * Math.cos(TAU * nx) + ex * 1.3 + ey * 0.5, a4 + 4 + a3 * Math.cos(TAU * ny) + ey * 1.3 + ex * 0.5);
        const an = (noise(a1 + 8 + nx * a3, a1 + 8 + ny * a2) - 0.5) * 2.4696;
        const c = Math.cos(an), s = Math.sin(an);
        const x = vx * c - vy * s, y = vx * s + vy * c, m = Math.hypot(x, y) || 1e-6, k = j * gw + i;
        fx[k] = x / m; fy[k] = y / m; sp[k] = m;
      }
      this.deflect();
      this.strands = [];
      this.generate();
      this.buildMask();
      this.start();
    }

    at(a, x, y) {
      const G = this.G, gw = this.gw;
      const u = clamp(x / G, 0, gw - 1.001), v = clamp(y / G, 0, this.gh - 1.001);
      const i = u | 0, j = v | 0, fu = u - i, fv = v - j, k = j * gw + i;
      return (a[k] * (1 - fu) + a[k + 1] * fu) * (1 - fv) + (a[k + gw] * (1 - fu) + a[k + gw + 1] * fu) * fv;
    }
    inCore(x, y) { return x >= this.cx && y >= this.cy && x <= this.cx + this.S && y <= this.cy + this.S; }
    outDist(x, y) { return Math.hypot(Math.max(this.cx - x, 0, x - this.cx - this.S), Math.max(this.cy - y, 0, y - this.cy - this.S)); }
    border(x, y, e = 70) { return sstep(0, e * this.sc, Math.min(x, y, this.W - x, this.H - y)); }
    textMask(x, y) { return sstep(this.clear * 0.5, this.clear + D.textFade * this.sc, this.at(this.sd, x, y)); }

    // 0 in the dense middle, 1 where the lines have fully faded.
    halo(x, y) {
      const ins = D.soft * this.sc, reach = D.reach * this.sc + ins, h = this.S / 2, r = 60 * this.sc;
      // With little room above the box, squeeze the fade to fit it.
      const full = D.reach * this.sc;
      if (y < this.cy && this.cy < full) y = this.cy - (this.cy - y) * (full / Math.max(this.cy, 1));
      const qx = Math.abs(x - this.cx - h) - (h - r), qy = Math.abs(y - this.cy - h) - (h - r);
      const d = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
      return clamp((d + ins) / reach, 0, 1);
    }

    /* Flow around text. The column is treated as an island in a stream:
       the broad flow follows a potential-flow solution around it and the
       fine wiggle of the field is carried along on top. */
    deflect() {
      const { gw, gh, G, fx, fy, sd, infl, clear } = this;
      const bx = blur(Float32Array.from(fx), gw, gh, 8, 2), by = blur(Float32Array.from(fy), gw, gh, 8, 2);
      const L = infl * 0.42;
      const isl = this.rects.map((r) => {
        let sx = 0, sy = 0, c2 = 0, s2 = 0;
        for (let j = 0; j < gh; j += 3) for (let i = 0; i < gw; i += 3) {
          const dd = boxDist(i * G, j * G, r, 0);
          if (dd > infl * 1.6 || dd < 0) continue;
          const k = j * gw + i; sx += fx[k]; sy += fy[k]; c2 += fx[k] * fx[k] - fy[k] * fy[k]; s2 += 2 * fx[k] * fy[k];
        }
        const an = Math.atan2(s2, c2) / 2;
        let Fx = Math.cos(an), Fy = Math.sin(an);
        if (Fx * sx + Fy * sy < 0) { Fx = -Fx; Fy = -Fy; }
        const hw = (r.r - r.l) / 2, hh = (r.b - r.t) / 2;
        return { r, cx: (r.l + r.r) / 2, cy: (r.t + r.b) / 2, hw, hh, Fx, Fy, rad: Math.min(hw, hh) };
      });
      const detail = D.detail;
      for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
        const k = j * gw + i, x = i * G, y = j * G;
        if (sd[k] > clear + infl * 1.7) continue;
        // keep the square itself untouched
        const guard = this.inCore(x, y) ? 0 : sstep(0, 30 * this.sc, this.outDist(x, y));
        if (guard <= 0) continue;
        let lx = bx[k], ly = by[k], m = Math.hypot(lx, ly) || 1; lx /= m; ly /= m;
        let ax = 0, ay = 0, wsum = 0, wmax = 0;
        for (const o of isl) {
          const d = Math.max(0, boxDist(x, y, o.r, o.rad * 0.8) - clear * 0.4);
          if (d > infl * 1.7) continue;
          const rx = x - o.cx, ry = y - o.cy;
          const rr2 = Math.min(o.hw, o.hh);
          let ex = Math.max(Math.abs(rx) - (o.hw - rr2), 0) * Math.sign(rx), ey = Math.max(Math.abs(ry) - (o.hh - rr2), 0) * Math.sign(ry);
          let qx = rx / (o.hw + L), qy = ry / (o.hh + L); const qm = Math.hypot(qx, qy) || 1; qx /= qm; qy /= qm;
          let em = Math.hypot(ex, ey);
          if (em < 1e-6) { ex = qx; ey = qy; } else { ex /= em; ey /= em; }
          const bl = 0.2 + 0.6 * sstep(0, infl, d);
          ex = lerp(ex, qx, bl); ey = lerp(ey, qy, bl); em = Math.hypot(ex, ey) || 1; ex /= em; ey /= em;
          let Fx = o.Fx, Fy = o.Fy;
          if (Fx * lx + Fy * ly < 0) { Fx = -Fx; Fy = -Fy; }
          const g = 1 - Math.exp(-d / L), dg = Math.exp(-d / L) / L;
          const lim = L * 1.8, s = lim * Math.tanh((Fx * ry - Fy * rx) / lim);
          let vx = g * Fx + s * dg * ey, vy = g * Fy - s * dg * ex;
          m = Math.hypot(vx, vy) || 1;
          const w = Math.exp(-d / (L * 0.7)) + 1e-5;
          ax += (vx / m) * w; ay += (vy / m) * w; wsum += w;
          wmax = Math.max(wmax, 1 - sstep(infl * 0.25, infl * 1.5, d));
        }
        if (!wsum) continue;
        m = Math.hypot(ax, ay) || 1; ax /= m; ay /= m;
        wmax *= guard;
        let vx = fx[k], vy = fy[k];
        if (ax * lx + ay * ly < 0) { ax = -ax; ay = -ay; }
        if (vx * lx + vy * ly < 0) { vx = -vx; vy = -vy; }
        const det = detail * lerp(0.35, 1, sstep(0, infl * 0.7, sd[k] - clear));
        let ux = lerp(vx, ax + (vx - lx) * det, wmax), uy = lerp(vy, ay + (vy - ly) * det, wmax);
        m = Math.hypot(ux, uy) || 1;
        fx[k] = ux / m; fy[k] = uy / m;
      }
    }

    walk(x, y, dir, maxLen, stop, step = 2.5) {
      const pts = [];
      let px = this.at(this.fx, x, y) * dir, py = this.at(this.fy, x, y) * dir;
      let m = Math.hypot(px, py) || 1; px /= m; py /= m;
      const n = Math.ceil(maxLen / step), zone = this.infl * 1.7 + this.clear;
      for (let s = 0; s < n; s++) {
        let vx = this.at(this.fx, x, y) * dir, vy = this.at(this.fy, x, y) * dir;
        m = Math.hypot(vx, vy);
        if (m < 0.15) break;
        vx /= m; vy /= m;
        let dt = vx * px + vy * py;
        if (dt < -0.3 && this.at(this.sd, x, y) < zone) { dir = -dir; vx = -vx; vy = -vy; dt = -dt; }
        if (dt < 0.2) break;
        let hx = this.at(this.fx, x + vx * step * 0.5, y + vy * step * 0.5) * dir, hy = this.at(this.fy, x + vx * step * 0.5, y + vy * step * 0.5) * dir;
        m = Math.hypot(hx, hy) || 1; hx /= m; hy /= m;
        if (hx * vx + hy * vy > 0.5) { vx = hx; vy = hy; }
        px = vx; py = vy;
        x += vx * step; y += vy * step;
        if (x < 1 || y < 1 || x > this.W - 1 || y > this.H - 1) break;
        if (stop(x, y)) break;
        pts.push(x, y);
      }
      return pts;
    }

    join(b, x, y, f) {
      const out = new Array(b.length + 2 + f.length); let o = 0;
      for (let i = b.length - 2; i >= 0; i -= 2) { out[o++] = b[i]; out[o++] = b[i + 1]; }
      out[o++] = x; out[o++] = y;
      for (let i = 0; i < f.length; i++) out[o++] = f[i];
      return out;
    }

    add(pts, o) {
      const n = pts.length / 2;
      if (n < 6) return null;
      const al = new Float32Array(n), wd = new Float32Array(n);
      const tin = o.tin, tout = o.tout, wsc = lerp(0.85, 1, clamp(this.sc, 0, 1));
      for (let i = 0; i < n; i++) {
        const x = pts[2 * i], y = pts[2 * i + 1];
        const taper = Math.min(1, (i + 0.5) / tin, (n - i - 0.5) / tout);
        const thin = clamp(this.at(this.sp, x, y) / 1.1, 0, 1);
        al[i] = o.alpha * taper; wd[i] = Math.max(0.25, o.width * wsc * lerp(1.2, 0.62, thin));
      }
      const mid = (n >> 1) * 2;
      const g = Math.round(clamp(5 + 62 * this.tone(pts[mid], pts[mid + 1]) + this.rr(-11, 11), 0, 255));
      const st = { pts: Float32Array.from(pts), al, wd, n, i: 0, col: `rgb(${g},${g},${g})`, delay: o.delay, speed: this.rr(0.45, 0.85) };
      this.strands.push(st);
      return st;
    }

    occ(C = 8) {
      const cw = Math.ceil(this.W / C) + 1, a = new Float32Array(cw * (Math.ceil(this.H / C) + 1));
      const id = (x, y) => ((y / C) | 0) * cw + ((x / C) | 0);
      return { get: (x, y) => a[id(x, y)], put: (p) => { for (let i = 0; i < p.length; i += 2) a[id(p[i], p[i + 1])] += 2.5 / C; } };
    }

    generate() {
      const { sc, R, S } = this, reach = D.reach * sc, occ = this.occ();
      const tries = Math.round(1150 * D.density * Math.pow(S / 400, 1.7) * ((S + 2 * reach) / S) ** 2);
      const seeds = [];
      for (let q = 0; q < tries; q++) {
        const x = this.rr(this.cx - reach, this.cx + S + reach), y = this.rr(this.cy - reach, this.cy + S + reach);
        if (x < 2 || y < 2 || x > this.W - 2 || y > this.H - 2) continue;
        const t = this.halo(x, y);
        if (R() > Math.pow(1 - t, D.densFall) * this.textMask(x, y) * this.border(x, y)) continue;
        seeds.push([t + R() * 0.05, x, y]);
      }
      seeds.sort((a, b) => a[0] - b[0]);
      for (const [t, x, y] of seeds) {
        const L = this.rr(D.len[0], D.len[1]) * sc * (1 + t * 0.5), slack = this.rr(0.75, 1.3);
        const stop = (x, y) => {
          const t = this.halo(x, y);
          if (t >= 1 || this.at(this.sd, x, y) < this.clear * 0.5) return true;
          return occ.get(x, y) > D.cap * slack * lerp(1, 0.22, Math.sqrt(t));
        };
        const f = this.walk(x, y, 1, L * 0.7, stop), b = this.walk(x, y, -1, L * 0.3, stop);
        const pts = this.join(b, x, y, f); occ.put(pts);
        this.add(pts, { alpha: D.alpha * this.rr(0.75, 1), width: D.width, delay: t * 140 + R() * 120, tin: 6, tout: 14 });
      }
    }

    /* ---------- drawing ---------- */
    buildMask() {
      const r = 4, w = Math.ceil(this.W / r), h = Math.ceil(this.H / r);
      const mc = document.createElement("canvas"); mc.width = w; mc.height = h;
      const c = mc.getContext("2d"), im = c.createImageData(w, h), d = im.data;
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        const x = i * r + r / 2, y = j * r + r / 2;
        d[(j * w + i) * 4 + 3] = clamp(Math.pow(1 - this.halo(x, y), D.fall) * this.textMask(x, y) * this.border(x, y), 0, 1) * 255;
      }
      c.putImageData(im, 0, 0);
      const url = `url(${mc.toDataURL()})`;
      for (const cv of [this.canvas, this.tip]) {
        const st = cv.style;
        st.webkitMaskImage = st.maskImage = url;
        st.webkitMaskSize = st.maskSize = `${w * r}px ${h * r}px`;
        st.webkitMaskRepeat = st.maskRepeat = "no-repeat";
      }
    }

    stroke(ctx, st, a, b) {
      const p = st.pts;
      ctx.strokeStyle = st.col;
      for (let i = a; i < b; i += 3) {
        const e = Math.min(b, i + 3), m = (i + e) >> 1, al = st.al[m];
        if (al < 0.012) continue;
        ctx.globalAlpha = Math.min(1, al); ctx.lineWidth = st.wd[m];
        ctx.beginPath(); ctx.moveTo(p[2 * i], p[2 * i + 1]);
        for (let k = i + 1; k <= e; k++) ctx.lineTo(p[2 * k], p[2 * k + 1]);
        ctx.stroke();
      }
    }
    // The unfinished chunk at the head of a line, ending at fractional index `to`.
    strokeTip(ctx, st, a, to) {
      const p = st.pts, m = (a + Math.min(st.n - 1, a + 3)) >> 1, al = st.al[m];
      if (al < 0.012) return;
      ctx.strokeStyle = st.col; ctx.globalAlpha = Math.min(1, al); ctx.lineWidth = st.wd[m];
      ctx.beginPath(); ctx.moveTo(p[2 * a], p[2 * a + 1]);
      const k1 = Math.floor(to), f = to - k1;
      for (let k = a + 1; k <= k1; k++) ctx.lineTo(p[2 * k], p[2 * k + 1]);
      if (f > 0) ctx.lineTo(lerp(p[2 * k1], p[2 * k1 + 2], f), lerp(p[2 * k1 + 1], p[2 * k1 + 3], f));
      ctx.stroke();
    }
    clearTips() {
      this.tctx.clearRect(0, 0, this.W, this.H);
    }

    start() {
      const d = this.dpr;
      for (const c of [this.ictx, this.tctx]) { c.setTransform(d, 0, 0, d, 0, 0); c.lineCap = "butt"; c.lineJoin = "round"; }
      this.frame = 0; this.live = this.strands.slice();
      if (this.reduce) { this.finish(); return; }
      let last = 0;
      // Advance by elapsed time, so motion is even at any refresh rate.
      const tick = (now) => {
        this.frame += (last ? Math.min(100, now - last) : 16.7) * 0.06; last = now;
        if (this.tick()) this.raf = requestAnimationFrame(tick);
      };
      this.raf = requestAnimationFrame(tick);
    }
    finish() { cancelAnimationFrame(this.raf); this.clearTips(); for (const s of this.strands) { this.stroke(this.ictx, s, s.i, s.n - 1); s.i = s.n - 1; } this.live = []; }
    tick() {
      this.clearTips();
      const live = this.live; let keep = 0;
      for (let q = 0; q < live.length; q++) {
        const s = live[q], age = this.frame - s.delay, end = s.n - 1;
        if (age > 0) {
          const to = age * s.speed;
          if (to >= end) { this.stroke(this.ictx, s, s.i, end); s.i = end; continue; }
          const whole = Math.floor(to / 3) * 3;
          if (whole > s.i) { this.stroke(this.ictx, s, s.i, whole); s.i = whole; }
          if (to - s.i > 0.02) this.strokeTip(this.tctx, s, s.i, to);
        }
        live[keep++] = s;
      }
      live.length = keep;
      return keep > 0;
    }
  }

  function mount() {
    const core = document.getElementById("sketch");
    const aside = core && core.closest("aside.art"), text = document.querySelector(".split .text");
    if (!aside || !text) return;
    const sketch = new Sketch(core, aside, text);
    const fresh = () => (Math.random() * 4294967296) >>> 0;
    const pinned = /[?&]seed=(\d+)/.exec(location.search);
    sketch.build(pinned ? +pinned[1] >>> 0 : fresh());

    core.addEventListener("click", () => sketch.build(fresh()));
    core.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); sketch.build(fresh()); }
    });

    // Rebuild only when the geometry really changes; mobile toolbars
    // resizing the viewport height should not restart the drawing.
    const sig = () => { const g = sketch.measure(); return [g.S, g.W, g.left - g.a.left, g.wide ? g.H : 0, g.t.left - g.k.left]; };
    let last = sig(), timer = 0;
    const check = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const now = sig();
        if (now.every((v, i) => Math.abs(v - last[i]) < 3)) return;
        last = now; sketch.build(sketch.seed);
      }, 150);
    };
    addEventListener("resize", check);
  }

  mount();
})();
