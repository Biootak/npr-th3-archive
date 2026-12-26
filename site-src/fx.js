"use strict";
/* TREX Archive — 2026 "Aurum Depth" visual layer (fx.js).
   Purely visual: never touches archive state, data, hash, search or
   features. Safe to remove — the site keeps working without it.
   1) hero 3D scene: a perspective field of gold candlesticks drifting
      toward the camera, parallax on pointer, fog + gold dust.
   2) pointer spotlight (--mx/--my) on cards, stats, gallery tiles.
   3) gentle 3D tilt on stats and gallery tiles (fine pointers only).
   Respects prefers-reduced-motion, hidden tabs and off-screen hero. */
(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finePointer = matchMedia("(hover: hover) and (pointer: fine)").matches;
  const root = document.documentElement;

  /* ---------------- 1) hero 3D candlestick field ---------------- */
  function heroScene() {
    const hero = document.querySelector(".hero");
    if (!hero) return;
    let cv = document.getElementById("hero-3d");
    if (!cv) {
      cv = document.createElement("canvas");
      cv.id = "hero-3d";
      cv.setAttribute("aria-hidden", "true");
      hero.prepend(cv);
    }
    const ctx = cv.getContext("2d", { alpha: true });
    if (!ctx) return;

    const small = innerWidth < 700;
    const COLS = small ? 16 : 26, ROWS = small ? 16 : 22, GAP_X = 1.0, GAP_Z = 1.15;
    const rows = [];
    // seeded PRNG so the scene looks the same on every visit
    let seed = 20261226;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    function makeRow() {
      const row = []; let p = (rnd() - 0.5) * 1.2;
      for (let c = 0; c < COLS; c++) {
        const open = p;
        p += (rnd() - 0.47) * 1.5;
        const close = p;
        const hi = Math.max(open, close) + rnd() * 0.7;
        const lo = Math.min(open, close) - rnd() * 0.7;
        row.push({ open, close, hi, lo });
      }
      return row;
    }
    for (let r = 0; r < ROWS; r++) rows.push(makeRow());

    const dust = Array.from({ length: 36 }, () => ({
      x: (rnd() - 0.5) * COLS * GAP_X, y: rnd() * 5 - 1, z: rnd() * ROWS * GAP_Z,
      s: 0.5 + rnd() * 1.6, v: 0.15 + rnd() * 0.35,
    }));

    let W = 0, H = 0, dpr = 1, still = false;
    function resize() {
      const r = hero.getBoundingClientRect();
      dpr = 1;
      W = Math.max(1, r.width); H = Math.max(1, r.height);
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (still) requestAnimationFrame(frame);
    }
    resize();
    addEventListener("resize", resize, { passive: true });
    if ("ResizeObserver" in window) new ResizeObserver(resize).observe(hero);

    let tx = 0, ty = 0, mx = 0, my = 0;
    if (finePointer) hero.addEventListener("pointermove", (e) => {
      const r = hero.getBoundingClientRect();
      tx = ((e.clientX - r.left) / r.width - 0.5) * 2;
      ty = ((e.clientY - r.top) / r.height - 0.5) * 2;
    }, { passive: true });
    hero.addEventListener("pointerleave", () => { tx = 0; ty = 0; });

    const paper = () => root.dataset.theme === "paper";
    let offset = 0, last = performance.now(), running = false, visible = true;

    function project(x, y, z, cam) {
      // camera: yaw + pitch, then perspective
      const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw);
      let X = x * cy - z * sy, Z = x * sy + z * cy;
      const cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
      let Y = y - cam.h;
      const Y2 = Y * cp + Z * sp, Z2 = -Y * sp + Z * cp + cam.dist;
      if (Z2 < 0.3) return null;
      const f = cam.fov / Z2;
      return [W / 2 + X * f, H * 0.7 - Y2 * f, Z2];
    }

    let lastDraw = 0;
    const FRAME_MS = 1000 / 30;
    function frame(now) {
      if (running && !reduce && now - lastDraw < FRAME_MS) { requestAnimationFrame(frame); return; }
      lastDraw = now;
      const dt = Math.min(0.05, (now - last) / 1000); last = now;
      if (!reduce) offset += dt * 0.55;
      mx += (tx - mx) * 0.06; my += (ty - my) * 0.06;
      if (offset >= GAP_Z) { offset -= GAP_Z; rows.shift(); rows.push(makeRow()); }

      ctx.clearRect(0, 0, W, H);
      const cam = { yaw: mx * 0.12, pitch: 0.12 + my * 0.035, h: 2.3, dist: 2.0,
        fov: Math.min(W, 1400) * 0.62 };
      const isPaper = paper();
      const far = ROWS * GAP_Z;
      const SCALE = 0.42;

      // far to near
      for (let r = ROWS - 1; r >= 0; r--) {
        const z = r * GAP_Z - offset + 1.2;
        const fog = Math.max(0, Math.min(1, 1 - z / far));
        const near = Math.max(0, Math.min(1, (z - 0.9) / 2.2));
        const alpha = Math.pow(fog, 1.25) * near * (isPaper ? 0.5 : 0.85);
        if (alpha < 0.02) continue;
        const row = rows[r];
        for (let c = 0; c < COLS; c++) {
          const k = row[c];
          const x = (c - (COLS - 1) / 2) * GAP_X;
          const up = k.close >= k.open;
          const yTop = Math.max(k.open, k.close) * SCALE + 1.2;
          const yBot = Math.min(k.open, k.close) * SCALE + 1.2;
          const hw = 0.11, hd = 0.11;
          const pTL = project(x - hw, yTop, z - hd, cam), pTR = project(x + hw, yTop, z - hd, cam);
          const pBL = project(x - hw, yBot, z - hd, cam), pBR = project(x + hw, yBot, z - hd, cam);
          const pTLb = project(x - hw, yTop, z + hd, cam), pTRb = project(x + hw, yTop, z + hd, cam);
          if (!pTL || !pTR || !pBL || !pBR || !pTLb || !pTRb) continue;
          if (pTR[0] < -40 || pTL[0] > W + 40) continue;

          // wick
          const wHi = project(x, k.hi * SCALE + 1.2, z, cam), wLo = project(x, k.lo * SCALE + 1.2, z, cam);
          if (wHi && wLo) {
            ctx.strokeStyle = isPaper ? `rgba(120,90,30,${alpha * 0.5})` : `rgba(232,207,138,${alpha * 0.55})`;
            ctx.lineWidth = Math.max(0.6, 1.2 * fog);
            ctx.beginPath(); ctx.moveTo(wHi[0], wHi[1]); ctx.lineTo(wLo[0], wLo[1]); ctx.stroke();
          }
          // top face (lit)
          ctx.fillStyle = up
            ? (isPaper ? `rgba(184,145,43,${alpha * 0.55})` : `rgba(255,226,140,${alpha})`)
            : (isPaper ? `rgba(110,80,40,${alpha * 0.4})` : `rgba(140,96,52,${alpha * 0.9})`);
          ctx.beginPath();
          ctx.moveTo(pTL[0], pTL[1]); ctx.lineTo(pTR[0], pTR[1]);
          ctx.lineTo(pTRb[0], pTRb[1]); ctx.lineTo(pTLb[0], pTLb[1]); ctx.closePath(); ctx.fill();
          // front face (gradient body)
          ctx.fillStyle = up
            ? (isPaper ? `rgba(184,145,43,${alpha * 0.35})` : `rgba(196,150,52,${alpha * 0.92})`)
            : (isPaper ? `rgba(90,70,40,${alpha * 0.22})` : `rgba(70,50,30,${alpha * 0.92})`);
          ctx.beginPath();
          ctx.moveTo(pTL[0], pTL[1]); ctx.lineTo(pTR[0], pTR[1]);
          ctx.lineTo(pBR[0], pBR[1]); ctx.lineTo(pBL[0], pBL[1]); ctx.closePath(); ctx.fill();
          // rim light on near, rising candles
          if (up && fog > 0.55 && !isPaper) {
            ctx.strokeStyle = `rgba(255,240,200,${(fog - 0.55) * 0.9})`;
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(pTL[0], pTL[1]); ctx.lineTo(pTR[0], pTR[1]); ctx.stroke();
          }
        }
      }

      // gold dust
      for (const d of dust) {
        if (!reduce) { d.y += d.v * dt * 0.6; d.z -= dt * 0.55; }
        if (d.y > 5) d.y = -1;
        if (d.z < 0.2) d.z += far;
        const p = project(d.x, d.y, d.z, cam);
        if (!p) continue;
        const fog = Math.max(0, 1 - d.z / far);
        const rad = d.s * (cam.fov / p[2]) * 0.012 + 0.4;
        ctx.fillStyle = isPaper ? `rgba(150,110,30,${fog * 0.35})` : `rgba(255,222,150,${fog * 0.7})`;
        ctx.beginPath(); ctx.arc(p[0], p[1], rad, 0, Math.PI * 2); ctx.fill();
      }

      if (running && !reduce) requestAnimationFrame(frame);
    }

    function start() {
      if (running || !visible || document.hidden) return;
      running = true; last = performance.now(); requestAnimationFrame(frame);
    }
    function stop() { running = false; }
    // weak devices / data saver: one still frame, no animation loop
    const weak = (navigator.hardwareConcurrency || 8) <= 4 || navigator.connection?.saveData;
    if (reduce || weak) { still = true; requestAnimationFrame(frame); return; }
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(([e]) => { visible = e.isIntersecting; visible ? start() : stop(); })
        .observe(hero);
    }
    document.addEventListener("visibilitychange", () => (document.hidden ? stop() : start()));
    // redraw once when the theme switches (paper <-> dark)
    new MutationObserver(() => { if (!running) requestAnimationFrame(frame); })
      .observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    start();
  }

  /* ---------------- 2) pointer spotlight + 3) tilt ---------------- */
  function pointerFx() {
    if (!finePointer) return;
    const SPOT = ".card, .grid figure, .toolbar-panel, .lp-step, .hero-search";
    const TILT = ".grid figure";
    let current = null, raf = 0, lastEv = null;
    function apply() {
      raf = 0;
      const e = lastEv; if (!e) return;
      const el = e.target instanceof Element ? e.target.closest(SPOT) : null;
      if (current && current !== el) {
        current.style.removeProperty("--rx"); current.style.removeProperty("--ry");
        current.classList.remove("fx-hover");
      }
      current = el;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
      el.style.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
      el.style.setProperty("--my", `${(py * 100).toFixed(1)}%`);
      el.classList.add("fx-hover");
      if (!reduce && el.matches(TILT)) {
        el.style.setProperty("--rx", `${((0.5 - py) * 5).toFixed(2)}deg`);
        el.style.setProperty("--ry", `${((px - 0.5) * 6).toFixed(2)}deg`);
      }
    }
    document.addEventListener("pointermove", (e) => {
      lastEv = e; if (!raf) raf = requestAnimationFrame(apply);
    }, { passive: true });
    document.addEventListener("pointerleave", () => {
      if (current) { current.style.removeProperty("--rx"); current.style.removeProperty("--ry");
        current.classList.remove("fx-hover"); current = null; }
    });
  }


  /* ---------------- hero search + TRex learning path ---------------- */
  const LABEL_FIX = {"روانشناسی معامله گر":"روان‌شناسی معامله‌گر","کندل شناسی":"کندل‌شناسی","تایم فریم":"تایم‌فریم"};
  const fixLabel = (s) => LABEL_FIX[s] || s || "";
  function scrollToResults() {
    const tb = document.getElementById("toolbar");
    if (!tb) return;
    const y = tb.getBoundingClientRect().top + scrollY - 8;
    scrollTo({ top: y, behavior: reduce ? "auto" : "smooth" });
    // the app hides the sticky bar while scrolling down; we just
    // arrived at the results on purpose, so bring it back
    setTimeout(() => tb.classList.remove("header-hidden"), 750);
    setTimeout(() => tb.classList.remove("header-hidden"), 1400);
  }
  function heroSearch() {
    const form = document.getElementById("hero-search");
    const hq = document.getElementById("hero-q"), q = document.getElementById("q");
    if (!form || !hq || !q) return;
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const v = hq.value.trim();
      // a search from the landing area is a fresh question: start clean
      try { window.ArchiveAPI?.clearFilter?.("all"); } catch {}
      q.value = v.slice(0, 200);
      q.dispatchEvent(new Event("input", { bubbles: true }));
      hq.blur();
      scrollToResults();
      if (finePointer) setTimeout(() => q.focus({ preventScroll: true }), 450);
    });
    // keep the two boxes in step when the toolbar search changes
    q.addEventListener("input", () => { if (document.activeElement !== hq) hq.value = q.value; });
    setTimeout(() => { hq.value = q.value; }, 1200);
  }
  function learnPath() {
    const box = document.getElementById("learn-path");
    const api = window.ArchiveAPI;
    if (!box || !api) return;
    let tries = 0;
    const tick = () => {
      const M = api.manifest && api.manifest();
      if (!M) { if (++tries < 120) setTimeout(tick, 150); return; }
      const graph = M.topic_graph || {}, layers = graph.layers || {}, labels = graph.labels || {};
      const counts = Object.fromEntries((M.topics || []).map((t) => [t.code, t.count]));
      const order = ["structure", "movement", "entry", "management"].filter((k) => layers[k]);
      if (!order.length) { box.remove(); return; }
      const esc = api.esc || ((x) => x);
      const fa = api.faNum || ((x) => x);
      box.innerHTML = `<p class="lp-title">مسیر یادگیری تیرکس</p><ol class="lp-steps">` + order.map((k, i) => {
        const L = layers[k];
        const title = String(L.label || k).replace(/^[\d۰-۹]+\)\s*/, "");
        const chips = (L.topics || []).filter((t) => counts[t]).slice(0, 4).map((t) =>
          `<button type="button" class="lp-chip" data-topic="${esc(t)}" data-label="${esc(fixLabel(labels[t] || t))}">${esc(fixLabel(labels[t] || t))}<small>${fa(counts[t])}</small></button>`).join("");
        return `<li class="lp-step"><span class="lp-num">${fa(i + 1)}</span><div class="lp-body"><b>${esc(title)}</b><div class="lp-chips">${chips}</div></div></li>`;
      }).join("") + `</ol>`;
      box.addEventListener("click", (ev) => {
        const b = ev.target.closest(".lp-chip"); if (!b) return;
        api.setTopic(b.dataset.topic, b.dataset.label);
        scrollToResults();
      });
    };
    tick();
  }

  /* ---------------- scroll progress hairline ---------------- */
  function progressBar() {
    const bar = document.createElement("div");
    bar.className = "fx-progress"; bar.setAttribute("aria-hidden", "true");
    document.body.appendChild(bar);
    let ticking = false;
    const upd = () => {
      ticking = false;
      const max = document.documentElement.scrollHeight - innerHeight;
      bar.style.transform = `scaleX(${max > 0 ? Math.min(1, scrollY / max) : 0})`;
    };
    addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(upd); } }, { passive: true });
    upd();
  }

  function boot() {
    root.classList.add("fx-ready");
    try { heroScene(); } catch (e) { console.warn("fx hero", e); }
    try { pointerFx(); } catch (e) { console.warn("fx pointer", e); }
    try { progressBar(); } catch (e) { console.warn("fx progress", e); }
    try { heroSearch(); } catch (e) { console.warn("fx search", e); }
    try { learnPath(); } catch (e) { console.warn("fx path", e); }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
