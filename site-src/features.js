"use strict";
/* Feature layer ported from rtm-journals (Ali, 2026-12-23):
   bookmarks, read state, continue, progress/stats, text highlights,
   Markdown/copy export, personal-data export/import, full chart
   annotation (IndexedDB), advanced viewer, themes/reading lamp,
   focus mode, font size, command palette, shortcuts, offline SW.
   Adapted to archive message entries; identity = stable key
   group:message_id (survives rebuilds). Legacy index-based data is
   migrated on load via entryAt. */
(() => {
const A = window.ArchiveAPI;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const faNum = (n) => Number(n).toLocaleString("fa-IR");
const esc = (s) => (s || "").replace(/[&<>"']/g,
  (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const LS = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const K = { settings: "trex_archive_settings_v1", bookmarks: "trex_bookmarks_v1",
  read: "trex_read_v1", progress: "trex_progress_v1", highlights: "trex_highlights_v1",
  daily: "trex_daily_v1" };
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const cleanSettings = (v) => {
  const d = { theme: "dark", lamp: false, lampTone: "dark",
    lampAuto: false, fontSize: 18, focus: false };
  if (!isObj(v)) return d;
  if (v.theme === "paper" || v.theme === "dark") d.theme = v.theme;
  d.lamp = !!v.lamp; d.lampAuto = !!v.lampAuto; d.focus = !!v.focus;
  if (v.lampTone === "sepia" || v.lampTone === "dark") d.lampTone = v.lampTone;
  const fs = Math.round(+v.fontSize);
  if (fs >= 15 && fs <= 22) d.fontSize = fs;
  return d;
};
const cleanBookmarks = (v) => Array.isArray(v) ? v.filter((b) =>
  isObj(b) && typeof b.key === "string" && b.key.length < 80).slice(0, 5000)
  .map((b) => ({ key: b.key, author: String(b.author || "").slice(0, 120),
    date: typeof b.date === "string" ? b.date : "",
    text: String(b.text || "").slice(0, 600),
    link: typeof b.link === "string" && /^https:\/\//.test(b.link) ? b.link : "",
    group: String(b.group || "").slice(0, 60),
    photos: Array.isArray(b.photos) ? b.photos.filter((p) => typeof p === "string").slice(0, 10) : [] })) : [];
const cleanRead = (v) => new Set(Array.isArray(v)
  ? v.filter((x) => typeof x === "number" || (typeof x === "string" && x.length < 80)).slice(0, 200000) : []);
const cleanHighlights = (v) => {
  const out = {}; if (!isObj(v)) return out;
  for (const [k, arr] of Object.entries(v).slice(0, 5000))
    if (Array.isArray(arr)) out[k] = arr.filter((t) => typeof t === "string" && t.length <= 300).slice(0, 20);
  return out;
};
const cleanDaily = (v) => {
  const out = {}; if (!isObj(v)) return out;
  for (const [k, n] of Object.entries(v))
    if (/^\d{4}-\d{2}-\d{2}$/.test(k) && +n > 0) out[k] = Math.min(10000, +n);
  return out;
};
const settings = cleanSettings(LS.get(K.settings, {}));
// 2026-12-26: dark is the default look; reset earlier saved theme once
if (!LS.get("trex_theme_dark_default_v1", false)) {
  settings.theme = "dark";
  LS.set(K.settings, settings); LS.set("trex_theme_dark_default_v1", true);
}
let bookmarks = cleanBookmarks(LS.get(K.bookmarks, []));
let readSet = cleanRead(LS.get(K.read, []));
let progress = isObj(LS.get(K.progress, null)) ? LS.get(K.progress, null) : null;
let highlights = cleanHighlights(LS.get(K.highlights, {}));
let daily = cleanDaily(LS.get(K.daily, {}));
const saveSettings = () => LS.set(K.settings, settings);
const saveBookmarks = () => LS.set(K.bookmarks, bookmarks);
const saveRead = () => LS.set(K.read, [...readSet]);
const isBookmarked = (key) => !!key && bookmarks.some((b) => b.key === key);
const keyOfCard = (card) => card?.dataset.key || "";
/* migrate legacy index-based identity to stable group:id keys */
async function migrateIdentity() {
  let changed = false;
  const legacyRead = [...readSet].filter((v) => typeof v === "number");
  for (const i of legacyRead) {
    readSet.delete(i); changed = true;
    try { const e = await A.entryAt(i); if (e) readSet.add(`${e.group || ""}:${e.id}`); } catch {}
  }
  for (const k of Object.keys(highlights)) {
    if (/^\d+$/.test(k)) {
      changed = true;
      try { const e = await A.entryAt(+k);
        if (e) highlights[`${e.group || ""}:${e.id}`] = highlights[k]; } catch {}
      delete highlights[k];
    }
  }
  const seen = new Set();
  bookmarks = bookmarks.filter((b) => b && b.key && !seen.has(b.key) && seen.add(b.key));
  if (changed) { saveRead(); LS.set(K.highlights, highlights); }
  saveBookmarks(); decorateAll(); decorateGrid();
}

let toastTimer;
function toast(msg, action) {
  let t = $("#feat-toast");
  if (!t) { t = document.createElement("div"); t.id = "feat-toast";
    t.setAttribute("role", "status"); t.setAttribute("aria-live", "polite");
    document.body.append(t); }
  t.textContent = msg; t.classList.add("show");
  t.classList.toggle("has-action", !!action);
  if (action) {
    const b = document.createElement("button"); b.type = "button";
    b.className = "toast-action"; b.textContent = action.label;
    b.addEventListener("click", () => { action.run(); t.classList.remove("show"); });
    t.append(b);
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), action ? 6000 : 2600);
}
function download(name, text, mime = "text/markdown;charset=utf-8") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function copyText(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg || "کپی شد"); }
  catch { toast("کپی ممکن نشد"); }
}
const localDay = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function bumpDaily() {
  const d = localDay();
  daily[d] = (daily[d] || 0) + 1; LS.set(K.daily, daily);
}
function streak() {
  let n = 0; const d = new Date();
  if (!daily[localDay(d)]) d.setDate(d.getDate() - 1);
  while (daily[localDay(d)]) { n++; d.setDate(d.getDate() - 1); }
  return n;
}

/* ---------- settings: theme / lamp / focus / font ---------- */
function applySettings() {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  const hour = new Date().getHours();
  const lamp = settings.lamp || (settings.lampAuto && (hour >= 19 || hour < 7));
  root.dataset.lamp = lamp ? settings.lampTone : "";
  document.body.classList.toggle("focus-mode", !!settings.focus);
  let exit = $("#focus-exit");
  if (settings.focus && !exit) {
    exit = document.createElement("button");
    exit.id = "focus-exit"; exit.type = "button";
    exit.textContent = "خروج از حالت تمرکز (f)";
    exit.addEventListener("click", () => {
      settings.focus = false; applySettings(); toast("حالت تمرکز خاموش شد");
    });
    document.body.append(exit);
  } else if (!settings.focus && exit) exit.remove();
  root.style.setProperty("--msg-font", settings.fontSize + "px");
  saveSettings();
}

/* ---------- panels ---------- */
let panelReturnFocus = null;
function openPanel(title, html) {
  panelReturnFocus = document.activeElement;
  closePanel();
  const ov = document.createElement("div");
  ov.className = "feat-overlay"; ov.id = "feat-overlay";
  ov.innerHTML = `<div class="feat-panel" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="feat-panel-head"><b>${esc(title)}</b>
    <button type="button" class="feat-x" aria-label="بستن">×</button></div>
    <div class="feat-panel-body">${html}</div></div>`;
  document.body.append(ov);
  document.body.style.overflow = "hidden";
  $(".feat-x", ov)?.focus();
  ov.addEventListener("click", (e) => {
    if (e.target === ov || e.target.closest(".feat-x")) closePanel();
  });
  ov.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const f = [...ov.querySelectorAll("button,input,select,textarea,a[href]")]
      .filter((el) => !el.disabled && el.offsetParent !== null);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  return $(".feat-panel-body", ov);
}
function closePanel() {
  const had = $("#feat-overlay");
  had?.remove();
  if (had && $("#lightbox")?.hidden !== false) document.body.style.overflow = "";
  if (had) panelReturnFocus?.focus?.();
}

/* ---------- entry helpers ---------- */
async function entryMeta(idx) {
  const e = await A.entryAt(idx);
  return { key: `${e.group || ""}:${e.id}`, author: e.author,
    date: e.date, text: (e.text || "").slice(0, 600), link: e.link,
    group: e.group, photos: e.photos || [] };
}
function entryMarkdown(m, fullText) {
  const dd = new Date(m.date || "");
  const date = isNaN(dd) ? "" : new Intl.DateTimeFormat("fa-IR", { dateStyle: "full" }).format(dd);
  const abs = (p) => { try { return new URL(p, location.href).href; } catch { return ""; } };
  return `## ${m.author || "نامشخص"}${date ? " — " + date : ""}\n\n${fullText || m.text || ""}\n\n` +
    (m.photos?.length ? m.photos.map((p) => `![چارت](${abs(p)})`).join("\n") + "\n\n" : "") +
    (m.link ? `[مشاهده در تلگرام](${m.link})\n` : "");
}
async function toggleBookmark(idx, key) {
  const meta = key ? null : await entryMeta(idx);
  const k = key || meta.key;
  if (isBookmarked(k)) {
    bookmarks = bookmarks.filter((b) => b.key !== k); toast("نشان برداشته شد");
  } else {
    bookmarks.unshift(meta || await entryMeta(idx)); toast("نشان شد ★");
  }
  saveBookmarks(); decorateAll(); decorateGrid();
}
function setRead(key, on) {
  if (on) { readSet.add(key); bumpDaily(); } else readSet.delete(key);
  saveRead(); decorateAll();
}
async function touchProgress(idx) {
  const m = await entryMeta(idx);
  progress = { key: m.key, author: m.author, at: Date.now() };
  LS.set(K.progress, progress);
  ensureContinueBtn();
}

/* ---------- card decoration: actions, read state, highlights ---------- */
function decorateCard(card) {
  const idx = +card.dataset.idx, key = keyOfCard(card);
  card.classList.toggle("is-read", readSet.has(key));
  card.classList.toggle("is-bookmarked", isBookmarked(key));
  let bar = $(".feat-actions", card);
  if (!bar) {
    bar = document.createElement("div");
    bar.className = "feat-actions";
    bar.innerHTML = `
      <button type="button" data-feat="bookmark" title="نشان‌کردن">★ نشان</button>
      <button type="button" data-feat="read" title="خوانده‌شده">✓ خواندم</button>
      <button type="button" data-feat="copy" title="کپی متن">کپی متن</button>
      <button type="button" data-feat="link" title="کپی پیوند همین پیام در آرشیو">کپی پیوند آرشیو</button>
      <button type="button" data-feat="md" title="خروجی Markdown">Markdown</button>`;
    $(".card-foot", card)?.append(bar);
  }
  $('[data-feat="bookmark"]', bar).classList.toggle("on", isBookmarked(key));
  $('[data-feat="read"]', bar).classList.toggle("on", readSet.has(key));
  // re-apply saved text highlights
  const texts = highlights[key] || [];
  const textEl = $(".text", card);
  if (textEl && texts.length && !textEl.dataset.hlDone) {
    textEl.dataset.hlDone = "1";
    for (const t of texts) {
      const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode())
        if (!walker.currentNode.parentElement.closest("a,mark")) nodes.push(walker.currentNode);
      for (const node of nodes) {
        const i = node.nodeValue.indexOf(t);
        if (i < 0) continue;
        const mid = node.splitText(i); mid.splitText(t.length);
        const mark = document.createElement("mark");
        mark.className = "user-hl"; mark.textContent = mid.nodeValue;
        mid.replaceWith(mark);
        break;
      }
    }
  }
}
/* small badge on thumbnails that already carry annotations */
let annotatedKeys = new Set();
const annoBadge = () => {
  const b = document.createElement("span");
  b.className = "anno-badge"; b.textContent = "✎";
  b.title = "حاشیه‌نویسی دارد"; b.setAttribute("aria-label", "حاشیه‌نویسی دارد");
  return b;
};
function decoratePhotos() {
  const has = (img) => {
    const src = img.getAttribute("src") || "";
    return annotatedKeys.has(src) ||
      [...annotatedKeys].some((k) => src.endsWith(k) || k.endsWith(src));
  };
  $$("#grid figure img[data-lb]").forEach((img) => {
    const fig = img.closest("figure"); if (!fig) return;
    const old = $(".anno-badge", fig);
    if (has(img) && !old) fig.append(annoBadge());
    else if (!has(img) && old) old.remove();
  });
  $$("#list .photos img[data-lb]").forEach((img) => {
    let wrap = img.parentElement;
    if (!wrap.classList.contains("anno-thumb-wrap")) {
      wrap = document.createElement("span");
      wrap.className = "anno-thumb-wrap";
      img.replaceWith(wrap); wrap.append(img);
    }
    const old = $(".anno-badge", wrap);
    if (has(img) && !old) wrap.append(annoBadge());
    else if (!has(img) && old) old.remove();
  });
}
async function refreshAnnotatedKeys() {
  try {
    const db = await idb();
    const recs = await new Promise((res) => {
      const r = db.transaction("sets").objectStore("sets").getAll();
      r.onsuccess = () => res(r.result || []); r.onerror = () => res([]);
    });
    annotatedKeys = new Set(recs
      .filter((r) => r.passes?.some((p) => p.objects.length))
      .map((r) => r.imageKey));
  } catch {}
  decoratePhotos();
}
function decorateAll() { $$("#list .card").forEach(decorateCard); decoratePhotos(); }
new MutationObserver(() => { cardCursor = -1; decorateAll(); })
  .observe(document.getElementById("list"), { childList: true });
addEventListener("scroll", () => { hlBtn?.remove(); hlBtn = null; }, { passive: true });
function decorateGrid() {
  $$("#grid figure[data-idx]").forEach((fig) => {
    const idx = +fig.dataset.idx, key = fig.dataset.key || "";
    let b = $(".grid-bm", fig);
    if (!b) {
      b = document.createElement("button");
      b.type = "button"; b.className = "grid-bm"; b.textContent = "★";
      b.title = "نشان‌کردن پیام";
      b.addEventListener("click", (ev) => { ev.stopPropagation(); toggleBookmark(idx, key); });
      fig.append(b);
    }
    b.classList.toggle("on", isBookmarked(key));
  });
  decoratePhotos();
}
new MutationObserver(() => decorateGrid())
  .observe(document.getElementById("grid"), { childList: true });

document.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("[data-feat]");
  if (!btn) return;
  const card = btn.closest(".card"); if (!card) return;
  const idx = +card.dataset.idx, act = btn.dataset.feat, key = keyOfCard(card);
  if (act === "bookmark") toggleBookmark(idx, key);
  else if (act === "read") { setRead(key, !readSet.has(key)); touchProgress(idx); }
  else if (act === "copy") { const e = await A.entryAt(idx); copyText(e.text || "", "متن کپی شد"); }
  else if (act === "link") {
    copyText(`${location.origin}${location.pathname}#msg=${encodeURIComponent(key)}`, "پیوند پیام در آرشیو کپی شد");
  } else if (act === "md") {
    const e = await A.entryAt(idx), m = await entryMeta(idx);
    download(`trex-message-${e.id}.md`, entryMarkdown(m, e.text));
    toast("فایل Markdown ساخته شد");
  }
});

/* text highlight by selection */
let hlBtn = null, hlTimer = null;
document.addEventListener("selectionchange", () => {
  clearTimeout(hlTimer);
  hlTimer = setTimeout(showHlBtn, 180);
});
function showHlBtn() {
  const sel = getSelection(), text = sel?.toString().trim();
  hlBtn?.remove(); hlBtn = null;
  if (!text || text.length < 3 || text.length > 300) return;
  const node = sel.anchorNode?.parentElement?.closest?.(".card .text");
  if (!node) return;
  const card = node.closest(".card"), key = keyOfCard(card);
  const r = sel.getRangeAt(0).getBoundingClientRect();
  hlBtn = document.createElement("button");
  hlBtn.type = "button"; hlBtn.className = "feat-hl-btn"; hlBtn.textContent = "هایلایت";
  hlBtn.style.left = (r.left + r.width / 2) + "px";
  hlBtn.style.top = (r.top - 8) + "px";
  hlBtn.addEventListener("click", () => {
    highlights[key] = [...new Set([...(highlights[key] || []), text])];
    LS.set(K.highlights, highlights);
    const textEl = $(".text", card); delete textEl.dataset.hlDone;
    decorateCard(card); getSelection().removeAllRanges(); hlBtn.remove();
    toast("هایلایت ذخیره شد");
  });
  document.body.append(hlBtn);
}

/* ---------- study filter (bookmarked / unread / read) ---------- */
let studyFilter = "";
var cardCursor = -1;
window.__featureFilter = (idx, key) =>
  studyFilter === "bookmarked" ? isBookmarked(key)
  : studyFilter === "unread" ? !readSet.has(key)
  : studyFilter === "read" ? readSet.has(key) : true;
function injectStudyFilter() {
  const inner = $(".toolbar-inner"); if (!inner || $("#study-filter")) return;
  const sel = document.createElement("select");
  sel.id = "study-filter"; sel.setAttribute("aria-label", "فیلتر مطالعه");
  sel.innerHTML = `<option value="">همه پیام‌ها</option>
    <option value="bookmarked">فقط نشان‌شده‌ها ★</option>
    <option value="unread">خوانده‌نشده‌ها</option>
    <option value="read">خوانده‌شده‌ها ✓</option>`;
  sel.addEventListener("change", () => {
    studyFilter = sel.value;
    window.__studyFilterValue = studyFilter;
    window.__featureFilterActive = !!studyFilter;
    A.applyFilters();
  });
  // Lets app.js restore the study filter on browser back/forward
  // without firing "change" (which would reset the page).
  window.__setStudyFilter = (v) => {
    sel.value = v || ""; studyFilter = sel.value;
    window.__studyFilterValue = studyFilter;
    window.__featureFilterActive = !!studyFilter;
  };
  inner.insertBefore(sel, inner.querySelector('.view-toggle'));
  const fromHash = new URLSearchParams(location.hash.slice(1)).get("study");
  if (fromHash) {
    sel.value = fromHash; studyFilter = fromHash;
    window.__studyFilterValue = fromHash;
    window.__featureFilterActive = true;
  }
}

/* ---------- saved / stats / notes panels ---------- */
function savedPanel() {
  const body = openPanel("نشان‌شده‌ها ★", bookmarks.length ? `
    <div class="feat-row">
      <button type="button" class="feat-btn" id="saved-md">خروجی Markdown همه</button>
      <button type="button" class="feat-btn feat-danger" id="saved-clear">پاک‌کردن همه نشان‌ها</button>
    </div>` + (bookmarks.length > 100
      ? `<p class="feat-empty">۱۰۰ نشان تازه‌تر نشان داده می‌شود؛ همه ${faNum(bookmarks.length)} نشان در خروجی Markdown هست.</p>` : "")
    + bookmarks.slice(0, 100).map((b) => `
    <div class="feat-item">
      ${b.photos?.length ? `<img class="saved-thumb" loading="lazy" src="${esc(b.photos[0])}" alt="پیش‌نمایش چارت">` : ""}
      <b>${esc(b.author)}</b>
      <small>${b.date ? esc(new Intl.DateTimeFormat("fa-IR").format(new Date(b.date))) : ""}</small>
      <p>${esc((b.text || "📷 عکس").slice(0, 220))}</p>
      <div class="feat-row">
        <button type="button" class="feat-btn" data-jump="${esc(b.key)}">رفتن به پیام</button>
        ${b.link ? `<a class="feat-btn" href="${esc(b.link)}" target="_blank" rel="noopener">در تلگرام ↗</a>` : ""}
        <button type="button" class="feat-btn" data-unbm="${esc(b.key)}">حذف نشان</button>
      </div>
    </div>`).join("")
    : `<p class="feat-empty">هنوز پیامی نشان نکرده‌ای. روی هر پیام دکمه «★ نشان» را بزن.</p>`);
  body.addEventListener("click", async (ev) => {
    const jump = ev.target.closest("[data-jump]");
    const un = ev.target.closest("[data-unbm]");
    if (jump) { closePanel(); jumpToKey(jump.dataset.jump); }
    if (un) { bookmarks = bookmarks.filter((b) => b.key !== un.dataset.unbm);
      saveBookmarks(); decorateAll(); decorateGrid(); savedPanel(); toast("نشان برداشته شد"); }
    if (ev.target.id === "saved-clear") {
      if (!confirm("همه نشان‌شده‌ها پاک شوند؟")) return;
      bookmarks = []; saveBookmarks(); decorateAll(); decorateGrid(); savedPanel();
      toast("نشان‌شده‌ها پاک شدند");
    }
    if (ev.target.id === "saved-md") {
      let out = "# نشان‌شده‌های آرشیو تیرکس\n\n";
      for (const b of bookmarks) out += entryMarkdown(b) + "\n---\n\n";
      download("trex-bookmarks.md", out);
    }
  });
}
async function jumpToKey(key) {
  const idx = A.idxByKey ? await A.idxByKey(key) : -1;
  if (idx >= 0) return jumpToEntry(idx);
  toast("پیام در این نسخه پیدا نشد");
}
async function jumpToEntry(idx) {
  if (A.gotoEntry && await A.gotoEntry(idx)) { touchProgress(idx); return; }
  const e = await A.entryAt(idx);
  const body = openPanel("پیام", `
    <div class="feat-item"><b>${esc(e.author)}</b>
    <small>${e.date ? esc(new Intl.DateTimeFormat("fa-IR", { dateStyle: "full" }).format(new Date(e.date))) : ""}</small>
    <p style="white-space:pre-wrap">${esc(e.text || "")}</p>
    ${(e.photos || []).map((p) => `<img src="${esc(p)}" alt="چارت" style="max-width:100%;border-radius:12px;margin-top:8px">`).join("")}
    <div class="feat-row">
      ${e.link ? `<a class="feat-btn" href="${esc(e.link)}" target="_blank" rel="noopener">در تلگرام ↗</a>` : ""}
      <button type="button" class="feat-btn" id="jump-md">Markdown</button>
    </div></div>`);
  $("#jump-md", body)?.addEventListener("click", async () =>
    download(`trex-message-${e.id}.md`, entryMarkdown(await entryMeta(idx), e.text)));
  touchProgress(idx);
}
function statsPanel() {
  const total = A.manifest()?.total_entries || 0;
  const pct = total ? (readSet.size / total * 100) : 0;
  const body = openPanel("آمار مطالعه", `
    <div class="feat-stats">
      <div><b>${faNum(readSet.size)}</b><span>پیام خوانده‌شده</span></div>
      <div><b>${faNum(bookmarks.length)}</b><span>نشان‌شده ★</span></div>
      <div><b>${faNum(Object.keys(highlights).length)}</b><span>پیام هایلایت‌دار</span></div>
      <div><b>${faNum(streak())}</b><span>روز متوالی مطالعه</span></div>
    </div>
    <div class="feat-progress"><i style="width:${Math.min(100, pct)}%"></i></div>
    <p class="feat-empty">پیشرفت کل آرشیو: ${pct.toLocaleString("fa-IR", {maximumFractionDigits: 2})}٪ از ${faNum(total)} پیام</p>
    ${progress ? `<div class="feat-row"><button type="button" class="feat-btn" id="continue-btn">
      ادامه مطالعه از آخرین پیام (${esc(progress.author || "")})</button></div>` : ""}
    <div class="feat-row">
      <button type="button" class="feat-btn" id="data-export">خروجی داده شخصی JSON</button>
      <button type="button" class="feat-btn" id="data-import">ورود داده شخصی</button>
      <input type="file" id="data-file" accept=".json" hidden>
      <button type="button" class="feat-btn" id="data-reset">بازنشانی تنظیمات</button>
    </div>`);
  $("#continue-btn", body)?.addEventListener("click", () => {
    closePanel(); progress.key ? jumpToKey(progress.key) : jumpToEntry(progress.idx);
  });
  $("#data-export", body)?.addEventListener("click", () =>
    download("trex-personal-data.json", JSON.stringify(
      { settings, bookmarks, read: [...readSet], progress, highlights, daily }, null, 2),
      "application/json"));
  $("#data-import", body)?.addEventListener("click", () => $("#data-file", body).click());
  $("#data-file", body)?.addEventListener("change", async (ev) => {
    try {
      const file = ev.target.files[0];
      if (!file || file.size > 5 * 1024 * 1024) throw new Error("size");
      const d = JSON.parse(await file.text());
      if (!isObj(d)) throw new Error("shape");
      Object.assign(settings, cleanSettings(d.settings));
      if (Array.isArray(d.bookmarks)) bookmarks = cleanBookmarks(d.bookmarks);
      if (Array.isArray(d.read)) readSet = cleanRead(d.read);
      if (isObj(d.progress)) progress = d.progress;
      if (isObj(d.highlights)) highlights = cleanHighlights(d.highlights);
      if (isObj(d.daily)) daily = cleanDaily(d.daily);
      saveSettings(); saveBookmarks(); saveRead(); migrateIdentity();
      LS.set(K.progress, progress); LS.set(K.highlights, highlights); LS.set(K.daily, daily);
      applySettings(); decorateAll(); toast("داده شخصی وارد شد"); statsPanel();
    } catch { toast("فایل معتبر نیست"); }
  });
  $("#data-reset", body)?.addEventListener("click", () => {
    Object.assign(settings, { theme: "dark", lamp: false, lampTone: "dark",
      lampAuto: false, fontSize: 18, focus: false });
    applySettings(); toast("تنظیمات بازنشانی شد");
  });
}

/* ---------- settings panel ---------- */
function settingsPanel() {
  const body = openPanel("تنظیمات", `
    <label class="feat-set">تم
      <select id="set-theme">
        <option value="dark" ${settings.theme === "dark" ? "selected" : ""}>تیره زغالی/طلایی</option>
        <option value="paper" ${settings.theme === "paper" ? "selected" : ""}>کاغذ روشن</option>
      </select></label>
    <label class="feat-set">چراغ مطالعه
      <select id="set-lamp">
        <option value="off" ${!settings.lamp && !settings.lampAuto ? "selected" : ""}>خاموش</option>
        <option value="dark" ${settings.lamp && settings.lampTone === "dark" ? "selected" : ""}>تیره</option>
        <option value="sepia" ${settings.lamp && settings.lampTone === "sepia" ? "selected" : ""}>سپیا</option>
        <option value="auto" ${settings.lampAuto ? "selected" : ""}>خودکار شب</option>
      </select></label>
    <label class="feat-set">اندازه فونت پیام
      <input type="range" id="set-font" min="15" max="22" step="1" value="${settings.fontSize}">
      <span id="set-font-val">${faNum(settings.fontSize)}</span></label>
    <label class="feat-set check"><input type="checkbox" id="set-focus" ${settings.focus ? "checked" : ""}>
      حالت تمرکز (پنهان‌کردن هیرو و تولبار)</label>
    <p class="feat-empty">میانبرها: <kbd>Ctrl+K</kbd> پالت فرمان · <kbd>/</kbd> جست‌وجو ·
      <kbd>j</kbd>/<kbd>k</kbd> پیام بعدی/قبلی · <kbd>f</kbd> تمرکز · <kbd>t</kbd> چراغ مطالعه ·
      <kbd>?</kbd> راهنما · <kbd>Esc</kbd> بستن</p>`);
  $("#set-theme", body).addEventListener("change", (e) => {
    settings.theme = e.target.value; applySettings();
  });
  $("#set-lamp", body).addEventListener("change", (e) => {
    const v = e.target.value;
    settings.lamp = v === "dark" || v === "sepia";
    settings.lampAuto = v === "auto";
    if (settings.lamp) settings.lampTone = v;
    applySettings();
  });
  $("#set-font", body).addEventListener("input", (e) => {
    settings.fontSize = +e.target.value;
    $("#set-font-val", body).textContent = faNum(settings.fontSize);
    applySettings();
  });
  $("#set-focus", body).addEventListener("change", (e) => {
    settings.focus = e.target.checked; applySettings();
  });
}
function helpPanel() {
  openPanel("راهنمای میانبرها", `<div class="feat-item">
    <p><kbd>Ctrl+K</kbd> پالت فرمان</p><p><kbd>/</kbd> جست‌وجو</p>
    <p><kbd>j</kbd> / <kbd>k</kbd> پیام بعدی / قبلی</p>
    <p><kbd>f</kbd> حالت تمرکز</p><p><kbd>t</kbd> چراغ مطالعه</p>
    <p><kbd>?</kbd> همین راهنما</p><p><kbd>Esc</kbd> بستن پنجره‌ها</p>
    <p>در نمایشگر عکس: چرخ ماوس زوم، کشیدن جابه‌جایی، دابل‌کلیک زوم، کلیدهای جهت‌دار قبلی/بعدی.</p>
    <p>حاشیه‌نویسی: <kbd>V</kbd> برگزیدن · <kbd>P</kbd> قلم · <kbd>H</kbd> هایلایتر ·
      <kbd>L</kbd> خط · <kbd>A</kbd> پیکان · <kbd>R</kbd> چارچوب · <kbd>O</kbd> بیضی ·
      <kbd>G</kbd> مسیر · <kbd>T</kbd> متن · <kbd>N</kbd> یادداشت · <kbd>S</kbd> مُهر ·
      <kbd>J</kbd> سطح افقی · <kbd>Z</kbd> ناحیه · <kbd>E</kbd> پاک‌کن · <kbd>Space</kbd> جابه‌جایی عکس</p>
    <p><kbd>۱</kbd> تا <kbd>۹</kbd> رنگ سریع · <kbd>Shift</kbd> زاویهٔ دقیق یا مربع/دایره · <kbd>Alt</kbd> کشیدن از مرکز ·
      مکث در پایان خط قلم = صاف شدن خودکار</p>
    <p><kbd>Delete</kbd> حذف برگزیده · <kbd>Shift+Delete</kbd> پاک کردن همه · <kbd>Ctrl+Z</kbd> واگرد · <kbd>Ctrl+D</kbd> رونوشت ·
      <kbd>[</kbd> <kbd>]</kbd> ضخامت · کلیدهای جهت‌دار جابه‌جایی ریز برگزیده ·
      <kbd>Shift</kbd> هنگام کشیدن: خط راست/مربع کامل · دابل‌کلیک روی متن: ویرایش</p>
    <p>متن پیام را انتخاب کن تا دکمه هایلایت بیاید.</p></div>`);
}

/* ---------- command palette Ctrl+K ---------- */
function palette() {
  const M = A.manifest();
  const cmds = [
    ["نشان‌شده‌ها ★", savedPanel], ["یادداشت‌های من (چارت‌ها)", notesPanel],
    ["آمار مطالعه و ادامه", statsPanel], ["تنظیمات", settingsPanel],
    ["راهنمای میانبرها", helpPanel],
    ["حالت تمرکز روشن/خاموش", () => { settings.focus = !settings.focus; applySettings(); }],
    ["چراغ مطالعه روشن/خاموش", () => { settings.lamp = !settings.lamp; applySettings(); }],
    ["تم کاغذ/تیره", () => { settings.theme = settings.theme === "dark" ? "paper" : "dark"; applySettings(); }],
    ["فقط نشان‌شده‌ها", () => { const s = $("#study-filter"); if (s) { s.value = "bookmarked"; s.dispatchEvent(new Event("change")); } }],
    ["خوانده‌نشده‌ها", () => { const s = $("#study-filter"); if (s) { s.value = "unread"; s.dispatchEvent(new Event("change")); } }],
    ["همه پیام‌ها", () => { const s = $("#study-filter"); if (s) { s.value = ""; s.dispatchEvent(new Event("change")); } }],
    ["خروجی Markdown نشان‌شده‌ها", () => {
      let out = "# نشان‌شده‌های آرشیو تیرکس\n\n";
      for (const b of bookmarks) out += entryMarkdown(b) + "\n---\n\n";
      download("trex-bookmarks.md", out);
    }],
  ];
  const hist0 = LS.get("trex_search_history_v1", []);
  for (const h of (Array.isArray(hist0) ? hist0.filter((x) => typeof x === "string") : []))
    cmds.push([`جست‌وجوی قبلی: ${h}`, () => {
      const q = $("#q"); q.value = h;
      q.dispatchEvent(new Event("input", { bubbles: true }));
    }]);
  for (const t of (M?.topics || []).filter((x) => x.count > 0))
    cmds.push([`موضوع: ${t.label}`, () => {
      A.setTopic ? A.setTopic(t.code, t.label) : ($("#topic").value = t.code);
    }]);
  const body = openPanel("پالت فرمان", `
    <input id="palette-q" type="text" placeholder="فرمان یا موضوع…  (↑↓ انتخاب، Enter اجرا)" autocomplete="off">
    <div id="palette-list"></div>`);
  body.closest(".feat-panel")?.classList.add("palette-panel");
  const list = $("#palette-list", body), input = $("#palette-q", body);
  const draw = () => {
    const q = input.value.trim();
    const nq = q.replace(/‌/g, "").toLowerCase();
    const items = cmds.map((c, i) => [c[0], i])
      .filter(([label]) => !nq || label.replace(/‌/g, "").toLowerCase().includes(nq)).slice(0, 30);
    const HINTS = {"نشان‌شده‌ها ★":"★","حالت تمرکز روشن/خاموش":"f","چراغ مطالعه روشن/خاموش":"t","راهنمای میانبرها":"?"};
    list.innerHTML = items.map(([label, ci]) =>
      `<button type="button" class="feat-cmd" data-cmd="${ci}"><span>${esc(label)}</span>${HINTS[label] ? `<kbd>${HINTS[label]}</kbd>` : ""}</button>`).join("")
      || `<p class="feat-empty">فرمانی پیدا نشد.</p>`;
  };
  draw(); input.focus();
  input.addEventListener("input", draw);
  list.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-cmd]"); if (!b) return;
    closePanel(); cmds[+b.dataset.cmd][1]();
  });
  let activeCmd = 0;
  const markCmd = () => $$(".feat-cmd", list).forEach((b, i) =>
    b.classList.toggle("cmd-active", i === activeCmd));
  input.addEventListener("input", () => { activeCmd = 0; markCmd(); });
  markCmd();
  input.addEventListener("keydown", (ev) => {
    const items = $$(".feat-cmd", list);
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      activeCmd = Math.min(items.length - 1, Math.max(0,
        activeCmd + (ev.key === "ArrowDown" ? 1 : -1)));
      markCmd(); items[activeCmd]?.scrollIntoView({block: "nearest"});
    } else if (ev.key === "Enter") items[activeCmd]?.click();
  });
}

/* ---------- annotation board + advanced viewer (lightbox) ---------- */
const INKS = ["#1d1b16","#a8532b","#c26a1f","#8a5a16","#8f3524","#a03e63","#3f6b46",
  "#2b6f70","#4a7fa5","#2f5573","#4c4a8a","#6b3f66","#e3b93e","#ffffff"];
const STAMPS = ["SL","TP","EN","IF","FF","FL","HF","OTE","NDB","BOS","CHoCH","Demand","Supply","Liquidity","MB","FTR"];
const TOOLS = [["select","برگزیدن","V"],["hand","جابه‌جایی عکس","Space"],["pen","قلم","P"],
  ["highlight","هایلایتر","H"],["line","خط","L"],["arrow","پیکان","A"],
  ["level","سطح افقی","J"],["zone","ناحیه (زون)","Z"],
  ["rect","چارچوب","R"],["ellipse","بیضی","O"],["path","مسیر چندنقطه‌ای","G"],
  ["text","متن","T"],["note","یادداشت","N"],["pin","شماره","I"],
  ["stamp","مُهر","S"],["erase","پاک‌کن","E"]];
const TOOL_KEY = { v:"select", p:"pen", h:"highlight", l:"line", a:"arrow",
  j:"level", z:"zone", r:"rect", o:"ellipse", g:"path", t:"text", n:"note", i:"pin", s:"stamp", e:"erase" };
const ERASE_PX = { 1: 9, 2: 18, 3: 34 };
const QUICK_INKS = ["#e3b93e", "#ffffff", "#e0473a", "#3fae5a", "#3d8fe0", "#c26a1f", "#a03e63", "#4c4a8a", "#1d1b16"];
const ANNO_PREF_KEYS = ["tool", "color", "width", "dash", "fill", "eraseMode", "eraseSize", "stamp"];
function saveAnnoPrefs() {
  try { localStorage.setItem("trex-anno-prefs",
    JSON.stringify(Object.fromEntries(ANNO_PREF_KEYS.map((k) => [k, anno[k]])))); } catch {}
}
let anno = { tool: "pen", color: "#e3b93e", width: 3, dash: "solid", fill: false,
  objects: [], pass: 0,
  passes: [{ label: "گذر ۱", objects: [] }], selected: null, selectedIds: [],
  undo: [], redo: [], key: null, on: false, panel: null, stamp: "SL",
  pending: null, loadSeq: 0, aspect: 4 / 3, pxY: 1 / 600, cursor: null,
  hover: null, space: false, pathDraft: null,
  eraseMode: "object", eraseSize: 2, eraseMarks: null, eraseTrail: null };
try {
  const p = JSON.parse(localStorage.getItem("trex-anno-prefs") || "null");
  if (p) for (const k of ANNO_PREF_KEYS) if (p[k] !== undefined && p[k] !== null) anno[k] = p[k];
  if (!TOOLS.some((t) => t[0] === anno.tool) || anno.tool === "hand") anno.tool = "pen";
} catch {}
window.__annoObjects = () => anno.objects;
const selIds = () => anno.selectedIds.length ? anno.selectedIds
  : (anno.selected ? [anno.selected] : []);
const setSel = (ids) => { anno.selectedIds = [...new Set(ids.filter(Boolean))];
  anno.selected = anno.selectedIds[anno.selectedIds.length - 1] || null;
  window.__annoSelected = anno.selectedIds.length > 0; };
const selObjects = () => anno.objects.filter((o) => selIds().includes(o.id));
let zoom = 1, panX = 0, panY = 0, flipped = false, slideTimer = null;
/* Lightweight inline SVG icons (Ali: icon buttons, not text labels).
   Every icon button keeps a Persian tooltip (data-tip + title) and
   aria-label, so meaning is never lost. */
const ICON_PATHS = {
  zoomIn: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/>',
  zoomOut: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M8 11h6"/>',
  fit: '<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  flip: '<path d="M12 3v18"/><path d="M8 7 4 12l4 5V7Z" fill="currentColor" stroke="none"/><path d="m16 7 4 5-4 5V7Z" fill="currentColor" opacity=".45" stroke="none"/>',
  full: '<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3M3 8l6 6M21 8l-6 6M3 16l6-6M21 16l-6-6" opacity="0"/><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
  play: '<path d="M7 4.5v15l13-7.5-13-7.5Z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  annotate: '<path d="M17 3a2.8 2.8 0 1 1 4 4L8 20l-5 1 1-5L17 3Z"/><path d="m15 5 4 4"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M4 21h16"/>',
  select: '<path d="m5 3 14 8-6.5 1.5L9 19 5 3Z"/>',
  pen: '<path d="M17 3a2.8 2.8 0 1 1 4 4L8 20l-5 1 1-5L17 3Z"/>',
  highlight: '<path d="m14 4 6 6L10 20H4v-6L14 4Z"/><path d="M4 21h16"/>',
  line: '<path d="M5 19 19 5"/>',
  level: '<path d="M3 12h18"/><circle cx="7" cy="12" r="2" fill="currentColor"/><path d="M3 6h4M3 18h4" opacity=".45"/>',
  zone: '<rect x="3" y="8" width="18" height="8" rx="1.5" fill="currentColor" opacity=".25"/><path d="M3 8h18M3 16h18"/>',
  arrow: '<path d="M5 19 19 5M10 5h9v9"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="1"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="9" ry="6"/>',
  path: '<path d="M4 18c5 0 4-12 8-12s3 8 8 8"/><circle cx="4" cy="18" r="1.6"/><circle cx="20" cy="14" r="1.6"/>',
  text: '<path d="M5 5h14M12 5v14"/>',
  note: '<path d="M6 3h9l5 5v13H6V3Z"/><path d="M15 3v5h5M9 13h6M9 17h4"/>',
  pin: '<path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11Z"/><circle cx="12" cy="10" r="2.6"/>',
  stamp: '<path d="M9 21h6M5 21h14M12 4a2.5 2.5 0 0 1 2.5 2.5c0 2-2.5 2.5-2.5 5 0-2.5-2.5-3-2.5-5A2.5 2.5 0 0 1 12 4ZM6 17h12v4H6v-4Z"/>',
  erase: '<path d="m7 20-4-4L15 4l5 5-8 8H7Z"/><path d="M8 20h13"/>',
  undo: '<path d="M8 6 4 10l4 4"/><path d="M4 10h9a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="m16 6 4 4-4 4"/><path d="M20 10h-9a6 6 0 0 0 0 12h3"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="m4 12.5 5 5L20 6.5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  width: '<path d="M4 8h16M4 16h16"/><circle cx="9" cy="8" r="2"/><circle cx="15" cy="16" r="2"/>',
  hand: '<path d="M8 12V6a1.6 1.6 0 0 1 3.2 0V5a1.6 1.6 0 0 1 3.2 0v1a1.6 1.6 0 0 1 3.2 0v6a7 7 0 0 1-7 7h-.8A7 7 0 0 1 4 12.6V10a1.6 1.6 0 0 1 3.2 0v2"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5A2.5 2.5 0 1 1 12 12v1.5M12 17h.01"/>',
};
const icon = (name) =>
  `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICON_PATHS[name] || ""}</svg>`;
const iconBtn = (attrs, name, label) =>
  `<button type="button" ${attrs} aria-label="${label}" data-tip="${label}">${icon(name)}</button>`;


function idb() {
  return new Promise((res, rej) => {
    const req = indexedDB.open("trex-annotations", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("sets", { keyPath: "imageKey" });
    req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error);
  });
}
async function annoLoad(key) {
  const seq = ++anno.loadSeq;
  anno.key = key; setSel([]); anno.undo = []; anno.redo = [];
  anno.panel = null; anno.pending = null; anno.pathDraft = null; anno.marquee = null; closeTextEditor();
  try {
    const db = await idb();
    const rec = await new Promise((res) => {
      const r = db.transaction("sets").objectStore("sets").get(key);
      r.onsuccess = () => res(r.result); r.onerror = () => res(null);
    });
    if (seq !== anno.loadSeq) return; // a newer photo already took over
    anno._savedPass = rec?.pass;
    anno.passes = rec?.passes?.length ? rec.passes : [{ label: "گذر ۱", objects: [] }];
  } catch { if (seq !== anno.loadSeq) return;
    anno.passes = [{ label: "گذر ۱", objects: [] }]; }
  anno.passes = anno.passes.map((p) => ({ label: String(p.label || "گذر"),
    objects: Array.isArray(p.objects) ? p.objects.filter((o) => o && o.type) : [] }));
  const savedPass = anno._savedPass;
  anno.pass = (Number.isInteger(savedPass) && anno.passes[savedPass])
    ? savedPass
    : Math.max(0, anno.passes.map((p, i) => p.objects.length ? i : -1)
        .reduce((a, b) => Math.max(a, b), anno.passes.length - 1));
  anno.objects = anno.passes[anno.pass].objects;
  sizeCanvas(); annoPaint(); annoBar();
}
async function annoSave() {
  if (!anno.key) return;
  anno.passes[anno.pass].objects = anno.objects;
  if (anno.passes.some((p) => p.objects.length)) annotatedKeys.add(anno.key);
  else annotatedKeys.delete(anno.key);
  decoratePhotos();
  annoBar(); // reflect counts/disabled states now, not after IndexedDB
  try {
    const db = await idb();
    const it = A.lb().items[A.lb().pos] || {};
    db.transaction("sets", "readwrite").objectStore("sets").put({
      imageKey: anno.key, passes: anno.passes, pass: anno.pass,
      author: it.entry?.author, link: it.entry?.link,
      entryIdx: it.idx, updated: Date.now() });
  } catch {}
  annoBar();
}
const annoSnapshot = () => {
  anno.undo.push(JSON.stringify(anno.objects));
  if (anno.undo.length > 50) anno.undo.shift(); // bound memory on long sessions
  anno.redo = [];
};
function annoBBox(o) {
  if (o.pts) { const xs = o.pts.map((p) => p[0]), ys = o.pts.map((p) => p[1]);
    return { x: Math.min(...xs), y: Math.min(...ys),
      w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; }
  if (o.x2 !== undefined) return { x: Math.min(o.x, o.x2), y: Math.min(o.y, o.y2),
    w: Math.abs(o.x2 - o.x), h: Math.abs(o.y2 - o.y) };
  if (o.w !== undefined && (o.type === "rect" || o.type === "ellipse"))
    return { x: Math.min(o.x, o.x + o.w), y: Math.min(o.y, o.y + o.h),
      w: Math.abs(o.w), h: Math.abs(o.h) };
  const fs = o.fs || 1;
  /* Painted text extents, converted from height units to x-normalized
     units via the aspect ratio, so the selection frame sits exactly
     around the glyphs/pill that annoPaint draws (stamp font is
     H*.049*fs, text/note font H*.028*fs). */
  const asp = Math.max(.5, anno.aspect || 4 / 3);
  if (o.type === "stamp") {
    const w = Math.max(.05, ((o.text || "").length * .031 + .045) * fs / asp);
    return { x: o.x - .022 * fs / asp, y: o.y - .042 * fs, w, h: .066 * fs };
  }
  const w = o.type === "pin" ? .045 * fs
    : Math.max(.04, ((o.text || "").length * .015 +
        (o.type === "note" ? .032 : .008)) * fs / asp);
  return { x: o.type === "pin" ? o.x - w / 2 : o.x, y: o.y - .03 * fs,
    w, h: .044 * fs };
}
const annoCenter = (o) => { const b = annoBBox(o);
  return [b.x + b.w / 2, b.y + b.h / 2]; };
/* selection handles in normalized coords; rotate handle floats above */
function annoHandles(o) {
  const b = annoBBox(o);
  return { nw: [b.x, b.y], ne: [b.x + b.w, b.y],
    se: [b.x + b.w, b.y + b.h], sw: [b.x, b.y + b.h],
    rot: [b.x + b.w / 2, b.y - 30 * anno.pxY], bbox: b };
}
function annoTransform(o, fn) {
  if (o.pts) o.pts = o.pts.map(([x, y]) => fn(x, y));
  else if (o.x2 !== undefined) { [o.x, o.y] = fn(o.x, o.y); [o.x2, o.y2] = fn(o.x2, o.y2); }
  else if (o.type === "rect" || o.type === "ellipse") {
    const [x1, y1] = fn(o.x, o.y), [x2, y2] = fn(o.x + o.w, o.y + o.h);
    o.x = Math.min(x1, x2); o.y = Math.min(y1, y2);
    o.w = Math.abs(x2 - x1); o.h = Math.abs(y2 - y1);
  } else [o.x, o.y] = fn(o.x, o.y);
}
function annoPaint(ctx, W, H) {
  const cv = $("#lb-canvas"); if (!cv && !ctx) return;
  const onMain = !ctx;
  ctx = ctx || cv.getContext("2d"); if (!ctx) return;
  W = W || cv.width; H = H || cv.height;
  if (onMain) ctx.clearRect(0, 0, W, H);
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
  const X = (v) => v * W, Y = (v) => v * H;
  const drawObj = (o) => {
    ctx.save();
    if (o.rot) { const [cx, cy] = annoCenter(o);
      ctx.translate(X(cx), Y(cy)); ctx.rotate(o.rot); ctx.translate(-X(cx), -Y(cy)); }
    ctx.strokeStyle = o.color; ctx.fillStyle = o.color;
    const baseW = Math.max(1.5, (o.width || 3) * H / 600);
    ctx.lineWidth = o.type === "highlight"
      ? Math.max(baseW * 6.5, H * .022) : baseW;
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.setLineDash(o.dash === "dash" ? [10, 7] : o.dash === "dot" ? [2, 6] : []);
    ctx.globalAlpha = o.type === "highlight" ? .38 : 1;
    ctx.beginPath();
    if (["pen", "highlight", "path"].includes(o.type)) {
      const pts = o.pts;
      if (pts.length === 1) { ctx.arc(X(pts[0][0]), Y(pts[0][1]), ctx.lineWidth / 2, 0, 7); ctx.fill(); }
      else if (o.type === "path") {
        pts.forEach(([x, y], i) => i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y)));
        ctx.stroke();
      } else { // smoothed freehand: quadratic through midpoints
        ctx.moveTo(X(pts[0][0]), Y(pts[0][1]));
        for (let i = 1; i < pts.length - 1; i++) {
          const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
          ctx.quadraticCurveTo(X(pts[i][0]), Y(pts[i][1]), X(mx), Y(my));
        }
        ctx.lineTo(X(pts[pts.length - 1][0]), Y(pts[pts.length - 1][1]));
        ctx.stroke();
      }
    } else if (o.type === "line" || o.type === "arrow") {
      ctx.moveTo(X(o.x), Y(o.y)); ctx.lineTo(X(o.x2), Y(o.y2)); ctx.stroke();
      if (o.type === "arrow") {
        ctx.setLineDash([]);
        const a = Math.atan2(Y(o.y2) - Y(o.y), X(o.x2) - X(o.x));
        const len = Math.hypot(X(o.x2) - X(o.x), Y(o.y2) - Y(o.y));
        /* head proportional to stroke width and shaft length: about
           four stroke widths long (a 4px shaft gets a ~16px head, not
           50px), and never more than 40% of a short shaft */
        const sz = Math.min(Math.max(baseW * 4, 9 * H / 600),
          Math.max(8 * H / 600, len * .4));
        ctx.beginPath(); ctx.moveTo(X(o.x2), Y(o.y2));
        ctx.lineTo(X(o.x2) - sz * Math.cos(a - .5), Y(o.y2) - sz * Math.sin(a - .5));
        ctx.lineTo(X(o.x2) - sz * Math.cos(a + .5), Y(o.y2) - sz * Math.sin(a + .5));
        ctx.closePath(); ctx.fill();
      }
    } else if (o.type === "rect" || o.type === "ellipse") {
      const b = annoBBox(o);
      ctx.beginPath();
      if (o.type === "rect") ctx.rect(X(b.x), Y(b.y), X(b.w), Y(b.h));
      else ctx.ellipse(X(b.x + b.w / 2), Y(b.y + b.h / 2),
        Math.abs(X(b.w / 2)), Math.abs(Y(b.h / 2)), 0, 0, 7);
      if (o.fill) { ctx.globalAlpha = .18; ctx.fill(); ctx.globalAlpha = 1; }
      ctx.stroke();
    } else if (["text", "note", "pin", "stamp"].includes(o.type)) {
      ctx.setLineDash([]);
      const fs = Math.max(11, H * .028 * (o.fs || 1) *
        (o.type === "stamp" ? 1.75 : 1));
      ctx.font = `700 ${fs}px Vazirmatn, sans-serif`;
      /* The page is RTL, so canvas direction inherits "rtl" and
         textAlign "start" meant RIGHT: glyphs grew leftwards from
         o.x while the pill/selection box grew rightwards — the stamp
         pill covered the second letter and text sat outside its
         dashed frame. Pin direction+alignment so the painted box
         starts exactly at o.x (bidi still shapes Persian correctly). */
      ctx.direction = "ltr"; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      if (o.type === "note") {
        const w = ctx.measureText(o.text).width + 18;
        ctx.globalAlpha = .94; ctx.fillStyle = "#fff8dc";
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(X(o.x), Y(o.y) - fs - 8, w, fs + 16, 8);
        else ctx.rect(X(o.x), Y(o.y) - fs - 8, w, fs + 16);
        ctx.fill(); ctx.strokeStyle = o.color; ctx.lineWidth = 1.6; ctx.stroke();
        ctx.fillStyle = "#1d1b16"; ctx.globalAlpha = 1;
      }
      if (o.type === "pin") {
        ctx.beginPath(); ctx.arc(X(o.x), Y(o.y), fs * .78, 0, 7); ctx.fill();
        ctx.fillStyle = "#fff"; ctx.textAlign = "center";
      }
      if (o.type === "stamp") { // solid pill so the term reads on any chart
        const w = ctx.measureText(o.text).width + fs * .9;
        ctx.globalAlpha = .95; ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(X(o.x) - fs * .45, Y(o.y) - fs * .82, w, fs * 1.3, fs * .32);
        else ctx.rect(X(o.x) - fs * .45, Y(o.y) - fs * .82, w, fs * 1.3);
        ctx.fill(); ctx.globalAlpha = 1;
        ctx.fillStyle = ["#ffffff", "#e3b93e"].includes(String(o.color).toLowerCase())
          ? "#1d1b16" : "#fff";
      }
      if (o.type === "text") {
        ctx.shadowColor = "rgba(0,0,0,.55)"; ctx.shadowBlur = 3;
      }
      ctx.fillText(o.text, X(o.x) + (o.type === "note" ? 9 : 0),
        Y(o.y) + (o.type === "pin" ? fs * .35 : 0));
      ctx.shadowBlur = 0; ctx.textAlign = "left";
    }
    ctx.restore();
  };
  const marks = anno.eraseMarks;
  for (const o of anno.objects) {
    if (marks && marks.has(o.id)) { ctx.save(); ctx.globalAlpha = .22; drawObj(o); ctx.restore(); }
    else drawObj(o);
  }
  if (!onMain) { ctx.restore(); return; }
  /* path draft preview */
  if (anno.pathDraft?.pts?.length) {
    const d = anno.pathDraft;
    ctx.save(); ctx.strokeStyle = d.color; ctx.fillStyle = d.color;
    ctx.lineWidth = Math.max(1.5, d.width * H / 600); ctx.setLineDash([7, 5]);
    ctx.beginPath();
    d.pts.forEach(([x, y], i) => i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y)));
    if (anno.cursor) ctx.lineTo(X(anno.cursor[0]), Y(anno.cursor[1]));
    ctx.stroke(); ctx.setLineDash([]);
    for (const [x, y] of d.pts) { ctx.beginPath(); ctx.arc(X(x), Y(y), 4, 0, 7); ctx.fill(); }
    ctx.restore();
  }
  /* marquee */
  if (anno.marquee) {
    const m = anno.marquee;
    ctx.save(); ctx.strokeStyle = "#e3b93e"; ctx.fillStyle = "rgba(227,185,62,.12)";
    ctx.setLineDash([6, 4]); ctx.lineWidth = 1.4;
    const x = Math.min(m.x1, m.x2), y = Math.min(m.y1, m.y2);
    ctx.fillRect(X(x), Y(y), X(Math.abs(m.x2 - m.x)), Y(Math.abs(m.y2 - m.y)));
    ctx.strokeRect(X(x), Y(y), X(Math.abs(m.x2 - m.x)), Y(Math.abs(m.y2 - m.y)));
    ctx.restore();
  }
  /* eraser ring */
  if (anno.on && anno.tool === "erase") {
    const rPx = ERASE_PX[anno.eraseSize] * anno.pxY * H;
    const tr = anno.eraseTrail;
    if (tr && tr.length > 1) { /* fading laser trail like modern whiteboards */
      ctx.save(); ctx.lineCap = "round"; ctx.lineJoin = "round";
      for (let i = 1; i < tr.length; i++) {
        const a = i / tr.length;
        ctx.strokeStyle = `rgba(255,120,90,${.12 + a * .45})`;
        ctx.lineWidth = Math.max(2, rPx * 2 * (.35 + a * .65));
        ctx.beginPath(); ctx.moveTo(X(tr[i - 1][0]), Y(tr[i - 1][1]));
        ctx.lineTo(X(tr[i][0]), Y(tr[i][1])); ctx.stroke();
      }
      ctx.restore();
    }
    if (anno.cursor) {
      ctx.save(); ctx.lineWidth = 1.5;
      ctx.fillStyle = "rgba(255,120,90,.10)"; ctx.strokeStyle = "rgba(255,240,230,.95)";
      ctx.beginPath(); ctx.arc(X(anno.cursor[0]), Y(anno.cursor[1]), rPx, 0, 7);
      ctx.fill(); ctx.stroke(); ctx.restore();
    }
  }
  /* selection frame + handles (single) / frames (multi) */
  const ids = selIds();
  for (const id of ids) {
    const o = anno.objects.find((z) => z.id === id); if (!o) continue;
    const b = annoBBox(o);
    ctx.save();
    if (o.rot) { const [cx, cy] = annoCenter(o);
      ctx.translate(X(cx), Y(cy)); ctx.rotate(o.rot); ctx.translate(-X(cx), -Y(cy)); }
    ctx.strokeStyle = "#e3b93e"; ctx.setLineDash([6, 4]); ctx.lineWidth = 1.6;
    ctx.strokeRect(X(b.x) - 7, Y(b.y) - 7, X(b.w) + 14, Y(b.h) + 14);
    ctx.setLineDash([]);
    if (ids.length === 1 && anno.on && anno.tool === "select") {
      const hs = annoHandles(o), r = Math.max(6, 7 * anno.pxY * H);
      /* rotate stem: dark underlay + solid gold on top so the handle
         never looks detached/floating after a large rotation, with an
         attachment dot where it meets the frame */
      const stem = () => { ctx.beginPath();
        ctx.moveTo(X(b.x + b.w / 2), Y(b.y) - 7);
        ctx.lineTo(X(hs.rot[0]), Y(hs.rot[1])); ctx.stroke(); };
      ctx.strokeStyle = "rgba(10,8,5,.85)"; ctx.lineWidth = 3.6; stem();
      ctx.strokeStyle = "#e3b93e"; ctx.lineWidth = 1.8; stem();
      ctx.beginPath(); ctx.arc(X(b.x + b.w / 2), Y(b.y) - 7, 3, 0, 7);
      ctx.fillStyle = "#e3b93e"; ctx.fill();
      for (const k of ["nw", "ne", "se", "sw", "rot"]) {
        ctx.beginPath(); ctx.arc(X(hs[k][0]), Y(hs[k][1]), r, 0, 7);
        ctx.fillStyle = k === "rot" ? "#e3b93e" : "#161410"; ctx.fill();
        ctx.strokeStyle = "#e3b93e"; ctx.lineWidth = 2; ctx.stroke();
      }
    }
    ctx.restore();
  }
  ctx.restore(); // photo-frame clip
}
function sizeCanvas() {
  const img = $("#lb-img"), cv = $("#lb-canvas");
  if (!img || !cv) return;
  /* Layout size, NOT getBoundingClientRect: the media wrapper carries the
     zoom/pan transform, so rect size would double-scale the canvas and
     throw every coordinate off as soon as the user zooms. Canvas and
     image share the transform; normalized 0..1 coords stay exact. */
  const w = img.offsetWidth, h = img.offsetHeight;
  if (!w || !h) return;
  anno.aspect = w / h; anno.pxY = 1 / h;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const W = Math.max(2, Math.round(w * dpr)), H = Math.max(2, Math.round(h * dpr));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  cv.style.width = w + "px"; cv.style.height = h + "px";
  cv.style.left = img.offsetLeft + "px"; cv.style.top = img.offsetTop + "px";
  cv.style.right = "auto"; cv.style.bottom = "auto"; cv.style.margin = "0";
}
/* Compact one-row annotation bar (Ali 2026-12-23: annotation took too
   much space). Hidden until the annotate icon is pressed; colours,
   width, stamps, passes and export expand INLINE inside the same row
   (horizontal scroll on mobile) — no second row, no popover over the
   photo, and closing the bar returns the full stage to the chart. */
function annoExportPNG() {
  const img = $("#lb-img"), out = document.createElement("canvas");
  if (!img?.naturalWidth) { toast("عکس هنوز آماده نیست"); return; }
  out.width = img.naturalWidth; out.height = img.naturalHeight;
  const ctx = out.getContext("2d");
  try {
    if (flipped) { ctx.translate(out.width, 0); ctx.scale(-1, 1); }
    ctx.drawImage(img, 0, 0);
    if (flipped) ctx.setTransform(1, 0, 0, 1, 0, 0);
    const sel = selIds(); setSel([]);
    annoPaint(ctx, out.width, out.height); setSel(sel);
    const a = document.createElement("a");
    a.href = out.toDataURL("image/png");
    a.download = "trex-chart-annotated.png"; a.click();
    toast("PNG دانلود شد");
  } catch { toast("دانلود مستقیم ممکن نشد"); }
}
function annoExportMD() {
  const it = A.lb().items[A.lb().pos] || {};
  let out = "# حاشیه‌نویسی چارت — آرشیو تیرکس\n\n";
  if (it.entry?.author) out += `- نویسنده: ${it.entry.author}\n`;
  if (it.entry?.link) out += `- [پیام در تلگرام](${it.entry.link})\n`;
  if (anno.key) out += `\n![چارت](${new URL(anno.key, location.href).href})\n`;
  anno.passes.forEach((p, i) => {
    out += `\n## ${p.label}\n\n`;
    const objs = i === anno.pass ? anno.objects : p.objects;
    if (!objs.length) out += "—\n";
    for (const o of objs)
      out += o.text ? `- ${o.text}\n` : `- ${TOOLS.find(([v]) => v === o.type)?.[1] || o.type}\n`;
  });
  download("trex-chart-annotation.md", out);
  toast("Markdown دانلود شد");
}
/* Modern floating-style dock (Ali 2026-12-23: editing inside the photo
   was hard). Grouped pill in its own grid row so the chart is never
   covered; colour/width/stamps/passes open as small popovers above the
   dock instead of expanding the row and forcing horizontal scroll. */
function closeTextEditor() { $("#anno-text-editor")?.remove(); anno.pending = null; }
function openTextEditor(x, y, kind, existing) {
  closeTextEditor();
  const lb = $("#lightbox"), cv = $("#lb-canvas");
  if (!lb || !cv) return;
  const r = cv.getBoundingClientRect(), lr = lb.getBoundingClientRect();
  let cx = r.left + (flipped ? 1 - x : x) * r.width - lr.left;
  let cy = r.top + y * r.height - lr.top;
  const ed = document.createElement("div");
  ed.id = "anno-text-editor"; ed.className = "anno-text-editor";
  ed.innerHTML = `<input type="text" id="anno-text" spellcheck="false"
      placeholder="${kind === "note" ? "متن یادداشت…" : "متن…"}"
      value="${existing ? esc(existing.text) : ""}">
    ${iconBtn('id="anno-text-ok" class="icon-btn"', "check", "ثبت")}
    ${iconBtn('id="anno-text-cancel" class="icon-btn"', "x", "انصراف")}`;
  lb.append(ed);
  const ew = ed.offsetWidth || 230, eh = ed.offsetHeight || 44;
  /* editor sits exactly at the click point (its left edge and vertical
     centre on the click), clamped only at the lightbox edges */
  if (lb.clientWidth > ew + 16) cx = Math.max(8, Math.min(cx, lb.clientWidth - ew - 8));
  cy -= eh / 2;
  if (lb.clientHeight > eh + 16) cy = Math.max(8, Math.min(cy, lb.clientHeight - eh - 8));
  ed.style.left = cx + "px"; ed.style.top = cy + "px";
  anno.pending = { kind, x, y, existingId: existing?.id || null };
  const inp = $("#anno-text", ed);
  inp.focus(); inp.select();
  const commit = () => {
    const v = inp.value.trim(), pend = anno.pending;
    closeTextEditor();
    if (!pend) return;
    if (pend.existingId) {
      const o = anno.objects.find((z) => z.id === pend.existingId);
      if (o && v && v !== o.text) { annoSnapshot(); o.text = v; annoPaint(); annoSave(); }
      else annoBar();
    } else if (v) {
      annoSnapshot();
      const o = { id: "o" + Date.now().toString(36), type: pend.kind,
        x: pend.x, y: pend.y, text: v, color: anno.color, width: anno.width,
        fs: 1.5 }; // larger default text (was fs 1 = H*.028, too small)
      anno.objects.push(o); setSel([o.id]); annoPaint(); annoSave();
    } else annoBar();
  };
  $("#anno-text-ok", ed).addEventListener("click", commit);
  $("#anno-text-cancel", ed).addEventListener("click", () => { closeTextEditor(); annoBar(); });
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") commit();
    if (e.key === "Escape") { closeTextEditor(); annoBar(); }
    e.stopPropagation();
  });
  inp.addEventListener("pointerdown", (e) => e.stopPropagation());
}
function annoClearAll() {
  if (!anno.objects.length) return;
  const n = anno.objects.length;
  annoSnapshot(); anno.objects = []; setSel([]);
  anno.eraseMarks = null; annoPaint(); annoSave();
  toast(`${faNum(n)} شکل پاک شد`, { label: "واگرد", run: () => annoUndoRedo(anno.undo, anno.redo) });
}
function annoDeleteSelected() {
  const ids = selIds(); if (!ids.length) return;
  annoSnapshot();
  anno.objects = anno.objects.filter((o) => !ids.includes(o.id));
  setSel([]); annoPaint(); annoSave();
}
function annoDuplicateSelected() {
  const src = selObjects(); if (!src.length) return;
  annoSnapshot();
  const copies = src.map((o) => {
    const c = JSON.parse(JSON.stringify(o));
    c.id = "o" + Date.now().toString(36) + Math.floor(Math.random() * 1e5);
    annoTransform(c, (x, y) => [x + .02, y + .02]);
    anno.objects.push(c); return c.id;
  });
  setSel(copies); annoPaint(); annoSave();
}
function annoUndoRedo(from, to) {
  if (!from.length) return;
  to.push(JSON.stringify(anno.objects));
  anno.objects = JSON.parse(from.pop());
  setSel([]); annoPaint(); annoSave();
}
function setAnnoTool(t) {
  if (anno.pathDraft) finishPath();
  const prev = anno.tool;
  anno.tool = t;
  anno.panel = t === "stamp" ? (anno.panel === "stamp" ? null : "stamp")
    : t === "erase" ? (prev === "erase" && anno.panel === "erase" ? null : "erase") : null;
  anno.eraseMarks = null; anno.eraseTrail = null;
  closeTextEditor();
  const cv = $("#lb-canvas");
  if (cv) cv.dataset.tool = t;
  annoBar();
}
function finishPath() {
  const d = anno.pathDraft; anno.pathDraft = null;
  if (d && d.pts.length >= 2) {
    annoSnapshot();
    const o = { id: "o" + Date.now().toString(36), type: "path",
      pts: d.pts, color: d.color, width: d.width, dash: d.dash };
    anno.objects.push(o); setSel([o.id]); annoPaint(); annoSave();
  } else annoPaint();
}
function annoBar() {
  const bar = $("#anno-bar"); if (!bar) return;
  window.__annoOn = anno.on;
  bar.hidden = !anno.on;
  if (!anno.on) { anno.panel = null; closeTextEditor(); $("#anno-hud")?.remove(); return; }
  const panel = anno.panel;
  saveAnnoPrefs();
  const toolBtn = ([v, l, k]) => iconBtn(
    `data-tool="${v}" class="icon-btn ${anno.tool === v ? "active" : ""}" aria-pressed="${anno.tool === v}"`,
    v, v === "stamp" ? `مُهر ${anno.stamp} · S` : `${l} · ${k}`);
  const group = (tools) =>
    `<span class="anno-group">${tools.map((t) => toolBtn(TOOLS.find((x) => x[0] === t))).join("")}</span>`;
  let pop = "";
  if (panel === "ink") pop =
    `<div class="anno-popover anno-pop-ink" role="group" aria-label="رنگ و ضخامت">
      <div class="anno-inks">${INKS.map((c) =>
        `<button type="button" data-ink="${c}" class="ink ${anno.color === c ? "active" : ""}" style="background:${c}" aria-label="رنگ" data-tip="رنگ"></button>`).join("")}
        <label class="ink-custom" data-tip="رنگ دلخواه"><input type="color" id="anno-custom" value="${anno.color}" aria-label="رنگ دلخواه"></label></div>
      <label class="anno-width"><span>ضخامت</span>
        <input type="range" id="anno-width" min="1" max="12" value="${anno.width}" aria-label="ضخامت قلم">
        <b id="anno-width-val">${faNum(anno.width)}</b></label>
      <div class="anno-seg" role="group" aria-label="سبک خط">
        ${[["solid", "توپر"], ["dash", "خط‌چین"], ["dot", "نقطه‌چین"]].map(([v, l]) =>
          `<button type="button" data-dash="${v}" class="${anno.dash === v ? "active" : ""}">${l}</button>`).join("")}
        <button type="button" id="anno-fill" class="${anno.fill ? "active" : ""}"
          aria-pressed="${anno.fill}">پرکردن شکل</button>
      </div></div>`;
  else if (panel === "erase") pop =
    `<div class="anno-popover anno-pop-erase" role="group" aria-label="پاک‌کن">
      <div class="anno-seg" role="group" aria-label="روش پاک کردن">
        <button type="button" data-erase-mode="object" class="${anno.eraseMode === "object" ? "active" : ""}">کل شکل</button>
        <button type="button" data-erase-mode="partial" class="${anno.eraseMode === "partial" ? "active" : ""}">بخشی از خط</button>
      </div>
      <div class="anno-seg" role="group" aria-label="اندازهٔ پاک‌کن">
        ${[[1, "ریز"], [2, "متوسط"], [3, "درشت"]].map(([v, l]) =>
          `<button type="button" data-erase-size="${v}" class="${anno.eraseSize === v ? "active" : ""}">${l}</button>`).join("")}
      </div>
      <button type="button" id="anno-clear-all" class="anno-clear-all" ${anno.objects.length ? "" : "disabled"}>
        ${icon("trash")}<span>پاک کردن همه (${faNum(anno.objects.length)})</span></button>
    </div>`;
  else if (panel === "stamp") pop =
    `<div class="anno-popover anno-pop-stamp" role="group" aria-label="مُهر اصطلاح‌ها">` +
    STAMPS.map((t) => `<button type="button" data-stamp-pick="${t}" class="anno-stamp ${anno.stamp === t ? "active" : ""}">${t}</button>`).join("") + `</div>`;
  else if (panel === "more") pop =
    `<div class="anno-popover anno-pop-more" role="group" aria-label="گذر و خروجی">
     <select id="anno-pass" aria-label="گذر حاشیه‌نویسی">${anno.passes.map((p, i) =>
       `<option value="${i}" ${i === anno.pass ? "selected" : ""}>${esc(p.label)} (${faNum(p.objects.length)})</option>`).join("")}</select>
     ${iconBtn('id="anno-new-pass" class="icon-btn"', "plus", "گذر تازه")}
     ${iconBtn('id="anno-export-png" class="icon-btn"', "download", "خروجی PNG")}
     ${iconBtn('id="anno-export-md" class="icon-btn"', "note", "خروجی Markdown")}
     ${iconBtn('id="anno-help" class="icon-btn"', "help", "میانبرها")}
     <span class="anno-count">${faNum(anno.objects.length)} یادداشت</span></div>`;
  const cur = TOOLS.find((t) => t[0] === anno.tool);
  bar.innerHTML =
    `<div class="anno-scroll">` +
    group(["select", "hand"]) + `<span class="anno-sep"></span>` +
    group(["pen", "highlight", "line", "arrow", "level", "zone", "rect", "ellipse", "path"]) +
    `<span class="anno-sep"></span>` +
    group(["text", "note", "pin", "stamp", "erase"]) +
    `<span class="anno-sep"></span>` +
    `<button type="button" id="anno-ink-btn" class="icon-btn anno-ink-btn ${panel === "ink" ? "active" : ""}"
       aria-label="رنگ و ضخامت" data-tip="رنگ و ضخامت" aria-expanded="${panel === "ink"}">
       <span class="anno-dot" style="background:${anno.color}"></span></button>` +
    iconBtn(`id="anno-undo" class="icon-btn" ${anno.undo.length ? "" : "disabled"}`, "undo", "واگرد · Ctrl+Z") +
    iconBtn(`id="anno-redo" class="icon-btn" ${anno.redo.length ? "" : "disabled"}`, "redo", "بازگرد · Ctrl+Shift+Z") +
    iconBtn(`id="anno-dup" class="icon-btn" ${selIds().length ? "" : "disabled"}`, "copy", "رونوشت · Ctrl+D") +
    iconBtn(`id="anno-del" class="icon-btn" ${selIds().length ? "" : "disabled"}`, "trash", "حذف برگزیده · Delete") +
    iconBtn(`id="anno-more" class="icon-btn ${panel === "more" ? "active" : ""}" aria-expanded="${panel === "more"}"`, "layers", "گذر و خروجی") +
    `<span class="anno-tool-name">${esc(cur ? cur[1] : "")}` +
    (cur ? ` <kbd class="anno-tool-key">${esc(cur[2])}</kbd>` : "") + `</span>` +
    iconBtn('id="anno-close" class="icon-btn"', "x", "بستن حاشیه‌نویسی") +
    `</div>` + pop;
  if (!bar.dataset.popGuard) { bar.dataset.popGuard = "1";
    bar.addEventListener("pointerdown", (e) => e.stopPropagation()); }
  bar.querySelectorAll("[data-tool]").forEach((b) =>
    b.addEventListener("click", () => setAnnoTool(b.dataset.tool)));
  $("#anno-ink-btn", bar).addEventListener("click", () => {
    anno.panel = panel === "ink" ? null : "ink"; annoBar();
  });
  const applyToSel = (fn, snapshot = true) => {
    const objs = selObjects(); if (!objs.length) return;
    if (snapshot) annoSnapshot();
    objs.forEach(fn); annoPaint();
  };
  bar.querySelectorAll("[data-ink]").forEach((b) => b.addEventListener("click", () => {
    anno.color = b.dataset.ink;
    const ids = selIds();
    applyToSel((o) => { o.color = anno.color; });
    anno.panel = "ink"; annoSave(); setSel(ids); annoPaint();
  }));
  let customSnapped = false;
  $("#anno-custom", bar)?.addEventListener("input", (e) => {
    if (selObjects().length && !customSnapped) { annoSnapshot(); customSnapped = true; }
    anno.color = e.target.value;
    applyToSel((o) => { o.color = anno.color; }, false);
  });
  $("#anno-custom", bar)?.addEventListener("change", () => annoSave());
  let widthSnapped = false;
  $("#anno-width", bar)?.addEventListener("input", (e) => {
    anno.width = +e.target.value;
    const v = $("#anno-width-val", bar); if (v) v.textContent = faNum(anno.width);
    if (selObjects().length && !widthSnapped) { annoSnapshot(); widthSnapped = true; }
    applyToSel((o) => { o.width = anno.width; }, false);
  });
  $("#anno-width", bar)?.addEventListener("change", () => {
    const ids = selIds(); anno.panel = "ink"; annoSave(); setSel(ids); annoPaint();
  });
  bar.querySelectorAll("[data-dash]").forEach((b) => b.addEventListener("click", () => {
    anno.dash = b.dataset.dash;
    const ids = selIds();
    applyToSel((o) => { o.dash = anno.dash; });
    anno.panel = "ink"; annoSave(); setSel(ids); annoPaint();
  }));
  $("#anno-fill", bar)?.addEventListener("click", () => {
    anno.fill = !anno.fill;
    const ids = selIds();
    applyToSel((o) => { if (o.type === "rect" || o.type === "ellipse") o.fill = anno.fill; });
    anno.panel = "ink"; annoSave(); setSel(ids); annoPaint();
  });
  bar.querySelectorAll("[data-stamp-pick]").forEach((b) =>
    b.addEventListener("click", () => {
      anno.stamp = b.dataset.stampPick; anno.tool = "stamp"; anno.panel = null;
      annoBar(); toast(`مُهر ${anno.stamp} — روی عکس بزن`);
    }));
  bar.querySelectorAll("[data-erase-mode]").forEach((b) => b.addEventListener("click", () => {
    anno.eraseMode = b.dataset.eraseMode; anno.panel = "erase"; annoBar();
  }));
  bar.querySelectorAll("[data-erase-size]").forEach((b) => b.addEventListener("click", () => {
    anno.eraseSize = +b.dataset.eraseSize; anno.panel = "erase"; annoBar(); annoPaint();
  }));
  $("#anno-clear-all", bar)?.addEventListener("click", () => { anno.panel = "erase"; annoClearAll(); });
  $("#anno-undo", bar).addEventListener("click", () => annoUndoRedo(anno.undo, anno.redo));
  $("#anno-redo", bar).addEventListener("click", () => annoUndoRedo(anno.redo, anno.undo));
  $("#anno-del", bar).addEventListener("click", annoDeleteSelected);
  $("#anno-dup", bar).addEventListener("click", annoDuplicateSelected);
  $("#anno-more", bar).addEventListener("click", () => {
    anno.panel = panel === "more" ? null : "more"; annoBar();
  });
  $("#anno-help", bar)?.addEventListener("click", helpPanel);
  $("#anno-pass", bar)?.addEventListener("change", (e) => {
    anno.passes[anno.pass].objects = anno.objects;
    anno.pass = +e.target.value; anno.objects = anno.passes[anno.pass].objects;
    setSel([]); anno.undo = []; anno.redo = []; anno.pathDraft = null;
    annoPaint(); annoSave();
  });
  $("#anno-new-pass", bar)?.addEventListener("click", () => {
    anno.passes[anno.pass].objects = anno.objects;
    anno.passes.push({ label: "گذر " + faNum(anno.passes.length + 1), objects: [] });
    anno.pass = anno.passes.length - 1; anno.objects = [];
    setSel([]); anno.undo = []; anno.redo = []; anno.pathDraft = null;
    annoPaint(); annoSave(); toast("گذر تازه ساخته شد");
  });
  $("#anno-export-png", bar)?.addEventListener("click", annoExportPNG);
  $("#anno-export-md", bar)?.addEventListener("click", annoExportMD);
  $("#anno-close", bar).addEventListener("click", () => $("#lb-anno")?.click());
}
function applyZoom() {
  const fig = $("#lb-media") || $("#lightbox figure");
  if (fig) fig.style.transform =
    `translate(${panX}px,${panY}px) scale(${zoom}) scaleX(${flipped ? -1 : 1})`;
  window.__lbZoom = zoom;
  const v = $("#lb-zoom-val"); if (v) v.textContent = faNum(Math.round(zoom * 100)) + "٪";
}
const setZoom = (z) => { zoom = Math.min(8, Math.max(.2, z)); window.__lbZoom = zoom; applyZoom(); };
function currentLbKey() {
  const it = A.lb().items[A.lb().pos];
  return it ? it.src : null;
}
function injectViewer() {
  const lb = $("#lightbox"); if (!lb || $("#lb-tools")) return;
  const fig = $("figure", lb);
  if (!fig.parentNode.classList.contains("lb-stage")) {
    const wrap = document.createElement("div");
    wrap.className = "lb-stage"; fig.parentNode.insertBefore(wrap, fig); wrap.append(fig);
  }
  const media = document.createElement("div");
  media.id = "lb-media"; media.className = "lb-media";
  const imgEl = $("#lb-img", fig), capEl = $("figcaption", fig);
  fig.insertBefore(media, capEl); media.append(imgEl);
  const cv = document.createElement("canvas");
  cv.id = "lb-canvas"; media.append(cv);
  const tools = document.createElement("div");
  tools.id = "lb-tools"; tools.className = "lb-tools";
  tools.innerHTML =
    iconBtn('id="lb-zoom-out" class="icon-btn"', "zoomOut", "کوچک‌نمایی") +
    `<span id="lb-zoom-val" aria-live="polite">۱۰۰٪</span>` +
    iconBtn('id="lb-zoom-in" class="icon-btn"', "zoomIn", "بزرگ‌نمایی") +
    iconBtn('id="lb-zoom-reset" class="icon-btn"', "fit", "اندازه صفحه") +
    `<button type="button" id="lb-zoom-actual" class="icon-btn lb-actual" aria-label="اندازه واقعی یک‌به‌یک" data-tip="اندازه واقعی ۱:۱">۱:۱</button>` +
    iconBtn('id="lb-flip" class="icon-btn"', "flip", "وارونه") +
    iconBtn('id="lb-full" class="icon-btn"', "full", "تمام‌صفحه") +
    iconBtn('id="lb-slide" class="icon-btn"', "play", "اسلایدشو") +
    iconBtn('id="lb-anno" class="icon-btn"', "annotate", "حاشیه‌نویسی") +
    iconBtn('id="lb-save" class="icon-btn"', "download", "دانلود PNG");
  lb.append(tools);
  const bar = document.createElement("div");
  bar.id = "anno-bar"; bar.className = "anno-bar"; bar.hidden = true;
  lb.append(bar);

  $("#lb-zoom-in", tools).addEventListener("click", () => setZoom(zoom * 1.25));
  $("#lb-zoom-out", tools).addEventListener("click", () => setZoom(zoom / 1.25));
  $("#lb-zoom-reset", tools).addEventListener("click", () => {
    zoom = 1; panX = panY = 0; flipped = false; applyZoom();
  });
  $("#lb-zoom-actual", tools).addEventListener("click", () => {
    const img = $("#lb-img");
    const shown = img.getBoundingClientRect().width / zoom;
    if (img.naturalWidth && shown > 0) { panX = panY = 0; setZoom(img.naturalWidth / shown); }
  });
  $("#lb-flip", tools).addEventListener("click", (e) => {
    flipped = !flipped; e.currentTarget.classList.toggle("active", flipped); applyZoom();
  });
  $("#lb-full", tools).addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else lb.requestFullscreen?.();
  });
  $("#lb-slide", tools).addEventListener("click", (e) => {
    const btn = e.currentTarget;
    if (slideTimer) { clearInterval(slideTimer); slideTimer = null;
      btn.classList.remove("active"); btn.innerHTML = icon("play"); }
    else {
      slideTimer = setInterval(() => A.stepLb(1), 3000);
      btn.classList.add("active"); btn.innerHTML = icon("pause");
    }
  });
  $("#lb-anno", tools).addEventListener("click", (e) => {
    anno.on = !anno.on;
    window.__annoOn = anno.on;
    e.currentTarget.classList.toggle("active", anno.on);
    cv.classList.toggle("drawing", anno.on);
    cv.dataset.tool = anno.tool;
    if (anno.on) annoLoad(currentLbKey());
    else { setSel([]); anno.pathDraft = null; closeTextEditor(); annoPaint(); }
    annoBar();
  });
  $("#lb-save", tools).addEventListener("click", annoExportPNG);

  // zoom / pan (when not annotating)
  let drag = null;
  fig.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = fig.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const ox = (e.clientX - cx - panX) / zoom, oy = (e.clientY - cy - panY) / zoom;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dy = Math.max(-60, Math.min(60, e.deltaY * unit));
    setZoom(zoom * Math.exp(-dy * .0016));
    panX = e.clientX - cx - ox * zoom; panY = e.clientY - cy - oy * zoom;
    applyZoom();
  }, { passive: false });
  fig.addEventListener("dblclick", () => { if (!anno.on) setZoom(zoom > 1 ? 1 : 2); });
  const pointers = new Map(); let pinch = null;
  fig.addEventListener("pointerdown", (e) => {
    pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom };
      drag = null; return;
    }
    if (anno.on || zoom <= 1) return;
    drag = { x: e.clientX, y: e.clientY, panX, panY };
  });
  addEventListener("pointermove", (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.d > 0) setZoom(pinch.zoom * d / pinch.d);
      return;
    }
    if (!drag) return;
    panX = drag.panX + e.clientX - drag.x;
    panY = drag.panY + e.clientY - drag.y;
    applyZoom();
  });
  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!pointers.size) drag = null;
  };
  addEventListener("pointerup", endPointer);
  addEventListener("pointercancel", endPointer);

  // annotation pointer handling: normalized 0..1 coords from the canvas
  // rect, so drawing is exact at every zoom/pan/flip and on touch+mouse.
  let annoDrag = null;
  const annoPointers = new Set();
  const pos = (e) => { const r = cv.getBoundingClientRect();
    let x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    if (flipped) x = 1 - x;
    return [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))]; };
  /* distances in y-normalized units (x scaled by aspect) so hit
     tolerance is the same number of screen pixels in both axes */
  const dist = (x1, y1, x2, y2) =>
    Math.hypot((x1 - x2) * anno.aspect, y1 - y2);
  const segDist = (x, y, x1, y1, x2, y2) => {
    const ax = x1 * anno.aspect, bx = x2 * anno.aspect, px = x * anno.aspect;
    const dx = bx - ax, dy = y2 - y1, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (y - y1) * dy) / L)) : 0;
    return Math.hypot(px - (ax + t * dx), y - (y1 + t * dy));
  };
  const TOL = () => Math.max(.012, 14 * anno.pxY);
  const unrotate = (o, x, y) => {
    if (!o.rot) return [x, y];
    const [cx, cy] = annoCenter(o);
    const dx = (x - cx) * anno.aspect, dy = y - cy;
    const c = Math.cos(-o.rot), sn = Math.sin(-o.rot);
    return [cx + (dx * c - dy * sn) / anno.aspect, cy + dx * sn + dy * c];
  };
  const hit = (x, y) => {
    for (let i = anno.objects.length - 1; i >= 0; i--) {
      const o = anno.objects[i], [hx, hy] = unrotate(o, x, y);
      if (o.pts) {
        for (let j = 1; j < o.pts.length; j++)
          if (segDist(hx, hy, ...o.pts[j - 1], ...o.pts[j]) < TOL()) return o;
        if (o.pts.length === 1 && dist(hx, hy, ...o.pts[0]) < TOL()) return o;
      } else if (o.type === "line" || o.type === "arrow") {
        if (segDist(hx, hy, o.x, o.y, o.x2, o.y2) < TOL()) return o;
      } else {
        const b = annoBBox(o), t = TOL() / 2;
        if (hx >= b.x - t && hx <= b.x + b.w + t &&
            hy >= b.y - t && hy <= b.y + b.h + t) return o;
      }
    } return null;
  };
  const hitHandle = (x, y) => {
    const ids = selIds();
    if (ids.length !== 1 || anno.tool !== "select") return null;
    const o = anno.objects.find((z) => z.id === ids[0]); if (!o) return null;
    const [hx, hy] = unrotate(o, x, y), hs = annoHandles(o);
    /* nearest handle wins: on small/flat shapes the rotate handle is
       within tolerance of a corner, and first-match used to grab the
       corner instead — a small "rotate" drag then resized (exploded)
       the shape. */
    let best = null, bestD = Math.max(.02, 22 * anno.pxY);
    for (const k of ["nw", "ne", "se", "sw", "rot"]) {
      const d = dist(hx, hy, ...hs[k]);
      if (d < bestD) { bestD = d; best = k; }
    }
    return best ? { o, handle: best } : null;
  };
  const newId = () => "o" + Date.now().toString(36) + Math.floor(Math.random() * 1e4);
  const hud = (text, e) => {
    let el = $("#anno-hud");
    if (!text) { el?.remove(); return; }
    if (!el) { el = document.createElement("div"); el.id = "anno-hud";
      el.className = "anno-hud"; lb.append(el); }
    el.textContent = text;
    const lr = lb.getBoundingClientRect();
    let hx, hy;
    if (e && e.clientX !== undefined) { hx = e.clientX - lr.left; hy = e.clientY - lr.top; }
    else if (anno.cursor) { const r = cv.getBoundingClientRect();
      hx = r.left + anno.cursor[0] * r.width - lr.left;
      hy = r.top + anno.cursor[1] * r.height - lr.top; }
    if (hx !== undefined) {
      el.style.left = Math.max(56, Math.min(hx, lb.clientWidth - 56)) + "px";
      el.style.top = Math.max(34, Math.min(hy - 16, lb.clientHeight - 12)) + "px";
    }
  };
  const cancelDrag = () => {
    if (!annoDrag) return;
    if (annoDrag.drawing) {
      anno.objects = anno.objects.filter((z) => z.id !== annoDrag.o.id);
      anno.undo.pop();
    } else if (annoDrag.snapped) {
      anno.objects = JSON.parse(anno.undo.pop() || "[]");
    }
    anno.eraseMarks = null; anno.eraseTrail = null;
    annoDrag = null; anno.marquee = null; hud(null); annoPaint(); annoBar();
  };
  /* Hold-to-straighten (QuickShape): pause ~0.55s at the end of a
     freehand stroke and it snaps into a clean straight line. */
  let straightenTimer = null;
  const armStraighten = () => {
    clearTimeout(straightenTimer);
    straightenTimer = setTimeout(() => {
      const d = annoDrag; if (!d || !d.drawing || !d.o.pts || d.straight) return;
      const p = d.o.pts; if (p.length < 6) return;
      const a = p[0], b = anno.cursor || p[p.length - 1];
      if (dist(...a, ...b) < .03) return;
      d.o.pts = [a, b]; d.straight = true;
      hud("صاف شد ✓", null); annoPaint();
      setTimeout(() => hud(null), 700);
    }, 550);
  };
  /* Ramer–Douglas–Peucker: fewer points, same shape, smaller saves */
  const simplify = (pts, eps) => {
    if (pts.length < 3) return pts;
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [i, j] = stack.pop(); let md = 0, mi = -1;
      for (let k = i + 1; k < j; k++) {
        const d = segDist(...pts[k], ...pts[i], ...pts[j]);
        if (d > md) { md = d; mi = k; }
      }
      if (md > eps && mi > 0) { keep[mi] = 1; stack.push([i, mi], [mi, j]); }
    }
    return pts.filter((_, i) => keep[i]);
  };
  /* Modern eraser.
     • "object" mode (default): every shape the swipe touches is marked
       (faded preview) and removed together on release — one undo step.
       Hit-testing follows each shape's real outline, so an empty box is
       only erased on its border, not when you rub a line inside it.
     • "partial" mode: freehand/path strokes split around the ring.
     The swipe is interpolated between pointer samples, so fast strokes
     never skip a thin line. */
  const eraseR = () => Math.max(.006, ERASE_PX[anno.eraseSize] * anno.pxY);
  const touches = (o, x, y, R) => {
    const [hx, hy] = unrotate(o, x, y);
    const pad = R + Math.max(1.5, o.width || 3) * anno.pxY *
      (o.type === "highlight" ? 3.5 : .5);
    if (o.pts) {
      if (o.pts.length === 1) return dist(hx, hy, ...o.pts[0]) < pad;
      for (let j = 1; j < o.pts.length; j++)
        if (segDist(hx, hy, ...o.pts[j - 1], ...o.pts[j]) < pad) return true;
      return false;
    }
    if (o.type === "line" || o.type === "arrow")
      return segDist(hx, hy, o.x, o.y, o.x2 ?? o.x, o.y2 ?? o.y) < pad;
    const b = annoBBox(o);
    if (o.type === "rect" && !o.fill) {
      const x1 = b.x, y1 = b.y, x2 = b.x + b.w, y2 = b.y + b.h;
      return Math.min(segDist(hx, hy, x1, y1, x2, y1), segDist(hx, hy, x2, y1, x2, y2),
        segDist(hx, hy, x2, y2, x1, y2), segDist(hx, hy, x1, y2, x1, y1)) < pad;
    }
    if (o.type === "ellipse") {
      const rx = b.w / 2 * anno.aspect, ry = b.h / 2;
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      const dx = (hx - cx) * anno.aspect, dy = hy - cy;
      if (rx < 1e-4 || ry < 1e-4) return Math.hypot(dx, dy) < pad;
      const k = Math.hypot(dx / rx, dy / ry);
      if (o.fill && k <= 1) return true;
      return Math.abs(k - 1) * Math.min(rx, ry) < pad;
    }
    const t = R;
    return hx >= b.x - t / anno.aspect && hx <= b.x + b.w + t / anno.aspect &&
      hy >= b.y - t && hy <= b.y + b.h + t;
  };
  const sweep = (from, to, fn) => { // call fn at points spaced ≤ R/2 apart
    const R = eraseR();
    const d = from ? dist(...from, ...to) : 0;
    const n = Math.max(1, Math.ceil(d / (R * .5)));
    for (let i = from ? 1 : 0; i <= n; i++) {
      const k = from ? i / n : 1;
      fn(from ? from[0] + (to[0] - from[0]) * k : to[0],
         from ? from[1] + (to[1] - from[1]) * k : to[1], R);
    }
  };
  const markAt = (x, y, R) => {
    let any = false;
    for (const o of anno.objects)
      if (!anno.eraseMarks.has(o.id) && touches(o, x, y, R)) { anno.eraseMarks.add(o.id); any = true; }
    return any;
  };
  const splitAt = (x, y, R) => {
    let changed = false; const out = [];
    for (const o of anno.objects) {
      if (o.pts && o.pts.length > 1) {
        const [hx, hy] = unrotate(o, x, y);
        if (!touches(o, x, y, R)) { out.push(o); continue; }
        /* densify so long straight segments split cleanly too */
        const dense = [o.pts[0]];
        for (let j = 1; j < o.pts.length; j++) {
          const a = o.pts[j - 1], b = o.pts[j];
          const m = Math.max(1, Math.ceil(dist(...a, ...b) / (R * .4)));
          for (let i = 1; i <= m; i++) dense.push([a[0] + (b[0] - a[0]) * i / m, a[1] + (b[1] - a[1]) * i / m]);
        }
        let run = [];
        const flush = () => { if (run.length >= 2) out.push({ ...o, id: newId(), pts: run }); run = []; };
        for (const pt of dense) { if (dist(hx, hy, ...pt) < R) flush(); else run.push(pt); }
        flush(); changed = true;
      } else if (touches(o, x, y, R)) changed = true; // shapes go whole
      else out.push(o);
    }
    if (changed) anno.objects = out;
    return changed;
  };
  const eraseStep = (pt) => {
    const d = annoDrag, prev = d.last; d.last = pt;
    anno.eraseTrail = [...(anno.eraseTrail || []), pt].slice(-14);
    if (anno.eraseMode === "partial") {
      sweep(prev, pt, (x, y, R) => {
        const before = d.snapped ? null : JSON.stringify(anno.objects);
        if (splitAt(x, y, R) && !d.snapped) {
          anno.undo.push(before); anno.redo = []; d.snapped = true;
        }
      });
    } else sweep(prev, pt, markAt);
    annoPaint();
  };
  cv.addEventListener("pointerdown", (e) => {
    if (!anno.on) return;
    annoPointers.add(e.pointerId);
    if (annoPointers.size > 1) { cancelDrag(); return; } // pinch takes over
    if (e.button !== undefined && e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    try { cv.setPointerCapture(e.pointerId); } catch {}
    const [x, y] = pos(e), t = anno.tool;
    anno.cursor = [x, y];
    if (t === "hand" || anno.space || e.button === 1) {
      annoDrag = { panning: true, cx: e.clientX, cy: e.clientY, panX, panY };
      cv.dataset.tool = "hand"; return;
    }
    const hh = hitHandle(x, y);
    if (hh) {
      annoSnapshot();
      const b = annoBBox(hh.o);
      annoDrag = { o: hh.o, handle: hh.handle, snapped: true,
        orig: JSON.parse(JSON.stringify(hh.o)), bbox: b,
        cx: b.x + b.w / 2, cy: b.y + b.h / 2,
        startAngle: Math.atan2((y - (b.y + b.h / 2)), (x - (b.x + b.w / 2)) * anno.aspect) };
      return;
    }
    if (t === "select") {
      const o = hit(x, y);
      if (o) {
        if (e.shiftKey) {
          const ids = selIds().includes(o.id)
            ? selIds().filter((id) => id !== o.id) : [...selIds(), o.id];
          setSel(ids); annoPaint(); annoBar(); return;
        }
        if (!selIds().includes(o.id)) setSel([o.id]);
        annoDrag = { moveIds: selIds(), dx: x, dy: y, moved: false,
          snapped: false, alt: e.altKey };
      } else {
        if (!e.shiftKey) setSel([]);
        annoDrag = { marquee: true, x1: x, y1: y, additive: e.shiftKey,
          base: e.shiftKey ? selIds() : [] };
        anno.marquee = { x1: x, y1: y, x2: x, y2: y };
      }
      annoPaint(); annoBar(); return;
    }
    if (t === "erase") {
      if (anno.panel === "erase") { anno.panel = null; annoBar(); }
      annoDrag = { erasing: true, snapped: false, last: null };
      anno.eraseMarks = new Set(); anno.eraseTrail = [];
      eraseStep([x, y]);
      return;
    }
    if (t === "text" || t === "note") { openTextEditor(x, y, t); return; }
    if (t === "pin" || t === "stamp") {
      annoSnapshot();
      const o = { id: newId(), type: t, x, y,
        text: t === "pin"
          ? String(anno.objects.filter((o) => o.type === "pin").length + 1)
          : anno.stamp,
        color: anno.color, width: anno.width };
      anno.objects.push(o); setSel([o.id]);
      if (t === "stamp") anno.panel = null; // popover closes itself on place
      annoPaint(); annoSave(); return;
    }
    if (t === "path") {
      if (!anno.pathDraft) anno.pathDraft =
        { pts: [], color: anno.color, width: anno.width, dash: anno.dash };
      anno.pathDraft.pts.push([x, y]); annoPaint();
      hud(`مسیر: ${faNum(anno.pathDraft.pts.length)} نقطه — Enter یا دابل‌کلیک پایان، Esc لغو`, e);
      return;
    }
    annoSnapshot();
    const o = { id: newId(), type: t, color: anno.color, width: anno.width,
      dash: anno.dash, fill: anno.fill };
    if (t === "level") { // TradingView-style horizontal level across the chart
      o.type = "line"; o.level = true; delete o.fill;
      o.x = 0; o.x2 = 1; o.y = y; o.y2 = y; o.w = 1; o.h = 0;
    } else if (t === "zone") { // full-width supply/demand band
      o.type = "rect"; o.zone = true; o.fill = true;
      o.x = 0; o.x2 = 1; o.y = y; o.y2 = y; o.w = 1; o.h = 0;
    } else if (["pen", "highlight"].includes(t)) o.pts = [[x, y]];
    else { o.x = x; o.y = y; o.x2 = x; o.y2 = y; o.w = 0; o.h = 0; }
    anno.objects.push(o); setSel([o.id]);
    annoDrag = { o, drawing: true, sx: x, sy: y, ink: [x, y], still: [x, y] };
    if (o.pts) armStraighten();
    annoPaint();
  });
  cv.addEventListener("pointermove", (e) => {
    if (!anno.on) return;
    const [x, y] = pos(e);
    anno.cursor = [x, y];
    if (!annoDrag) {
      if (anno.tool === "erase" || anno.pathDraft) annoPaint();
      if (anno.tool === "select") {
        const hh = hitHandle(x, y);
        cv.style.cursor = hh
          ? (hh.handle === "rot" ? "grab"
            : (hh.handle === "nw" || hh.handle === "se") ? "nwse-resize" : "nesw-resize")
          : hit(x, y) ? "move" : "default";
      } else cv.style.cursor = "";
      return;
    }
    if (annoDrag.panning) {
      panX = annoDrag.panX + e.clientX - annoDrag.cx;
      panY = annoDrag.panY + e.clientY - annoDrag.cy;
      applyZoom(); return;
    }
    if (annoDrag.erasing) {
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      if (evs.length > 1) evs.forEach((ce) => eraseStep(pos(ce)));
      else eraseStep([x, y]);
      return;
    }
    if (annoDrag.marquee) {
      anno.marquee.x2 = x; anno.marquee.y2 = y;
      const mx = Math.min(anno.marquee.x1, x), my = Math.min(anno.marquee.y1, y);
      const mw = Math.abs(x - anno.marquee.x1), mh = Math.abs(y - anno.marquee.y1);
      const tol = 8 * anno.pxY, tolX = tol / anno.aspect;
      const inBox = (px, py) => px >= mx - tolX && px <= mx + mw + tolX &&
        py >= my - tol && py <= my + mh + tol;
      const inside = anno.objects.filter((o) => {
        const b = annoBBox(o);
        if (b.x >= mx - tolX && b.y >= my - tol &&
            b.x + b.w <= mx + mw + tolX && b.y + b.h <= my + mh + tol) return true;
        /* freehand strokes: most points inside counts, even when the
           stroke's bbox pokes a hair outside the marquee */
        if (o.pts?.length)
          return o.pts.filter(([px, py]) => inBox(px, py)).length >= o.pts.length * .8;
        const ox = Math.max(0, Math.min(b.x + b.w, mx + mw) - Math.max(b.x, mx));
        const oy = Math.max(0, Math.min(b.y + b.h, my + mh) - Math.max(b.y, my));
        return b.w * b.h > 0 && ox * oy >= b.w * b.h * .6;
      }).map((o) => o.id);
      setSel([...annoDrag.base, ...inside]);
      annoPaint(); return;
    }
    const o = annoDrag.o;
    if (annoDrag.handle) {
      const orig = annoDrag.orig, b = annoDrag.bbox;
      Object.assign(o, JSON.parse(JSON.stringify(orig)));
      if (annoDrag.handle === "rot") {
        /* Controlled rotation, exactly proportional to cursor angle:
           - unwrap the angle delta into [-PI, PI]; the raw difference
             jumped by a full turn when the cursor crossed the atan2
             branch cut (pointing left of centre), and the old
             per-pointermove damping then chased that phantom turn
             event after event, spinning the shape on a small drag.
           - no per-event damping at all: rotation is a pure function
             of cursor position, so repeated move events at one point
             change nothing.
           - ignore moves too close to the centre, where angle is
             ill-defined and a 1px jitter is tens of degrees. */
        const last = annoDrag.lastRot ?? (orig.rot || 0);
        let rot = last;
        if (dist(x, y, annoDrag.cx, annoDrag.cy) > 24 * anno.pxY) {
          const ang = Math.atan2(y - annoDrag.cy, (x - annoDrag.cx) * anno.aspect);
          const delta = Math.atan2(Math.sin(ang - annoDrag.startAngle),
            Math.cos(ang - annoDrag.startAngle));
          rot = (orig.rot || 0) + delta;
          const step = Math.PI / 12; // snap to 15° steps when close (Shift: always)
          const snapped = Math.round(rot / step) * step;
          if (e.shiftKey || Math.abs(rot - snapped) < .03) rot = snapped;
        }
        annoDrag.lastRot = rot;
        o.rot = rot;
        /* Keep the rotated shape inside the photo frame: shift it by
           the smallest amount that brings its rotated (padded) bbox
           back inside; if it is larger than the frame, centre it.
           Recomputed from `orig` every move, so it never accumulates. */
        const pad = 10 * anno.pxY;
        const c = Math.cos(rot), sn = Math.sin(rot);
        const corners = [[b.x - pad / anno.aspect, b.y - pad],
          [b.x + b.w + pad / anno.aspect, b.y - pad],
          [b.x - pad / anno.aspect, b.y + b.h + pad],
          [b.x + b.w + pad / anno.aspect, b.y + b.h + pad]]
          .map(([px, py]) => {
            const dx = (px - annoDrag.cx) * anno.aspect, dy = py - annoDrag.cy;
            return [annoDrag.cx + (dx * c - dy * sn) / anno.aspect,
              annoDrag.cy + dx * sn + dy * c];
          });
        const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
        const minX = Math.min(...xs), maxX = Math.max(...xs);
        const minY = Math.min(...ys), maxY = Math.max(...ys);
        const shift = (lo, hi) => hi - lo >= 1 ? .5 - (lo + hi) / 2
          : lo < 0 ? -lo : hi > 1 ? 1 - hi : 0;
        const shX = shift(minX, maxX), shY = shift(minY, maxY);
        if (shX || shY) annoTransform(o, (px, py) => [px + shX, py + shY]);
        hud(`چرخش ${faNum(Math.round(rot * 180 / Math.PI))}°`, e);
      } else {
        const anchor = { nw: [b.x + b.w, b.y + b.h], ne: [b.x, b.y + b.h],
          se: [b.x, b.y], sw: [b.x + b.w, b.y] }[annoDrag.handle];
        const corner = { nw: [b.x, b.y], ne: [b.x + b.w, b.y],
          se: [b.x + b.w, b.y + b.h], sw: [b.x, b.y + b.h] }[annoDrag.handle];
        let sx = (x - anchor[0]) / ((corner[0] - anchor[0]) || .001);
        let sy = (y - anchor[1]) / ((corner[1] - anchor[1]) || .001);
        if (e.shiftKey || !o.pts && o.x2 === undefined) {
          const k = Math.max(Math.abs(sx), Math.abs(sy)) * Math.sign(sx || 1);
          sx = k; sy = k * Math.sign((corner[1] - anchor[1]) * (y - anchor[1]) || 1);
          if (!o.pts && o.x2 === undefined) o.fs = Math.max(.4, Math.min(4, (orig.fs || 1) * Math.abs(k)));
        }
        sx = Math.max(-3, Math.min(3, sx)); sy = Math.max(-3, Math.min(3, sy));
        annoTransform(o, (px, py) =>
          [anchor[0] + (px - anchor[0]) * sx, anchor[1] + (py - anchor[1]) * sy]);
        hud(`اندازه ${faNum(Math.round(Math.abs(sx) * 100))}٪`, e);
      }
      annoPaint(); return;
    }
    if (annoDrag.moveIds) {
      let dx = x - annoDrag.dx, dy = y - annoDrag.dy;
      if (!dx && !dy) return;
      if (!annoDrag.snapped) {
        annoSnapshot(); annoDrag.snapped = true;
        if (annoDrag.alt) { // Alt+drag leaves a copy behind
          const copies = annoDrag.moveIds.map((id) => {
            const src = anno.objects.find((z) => z.id === id);
            const c = JSON.parse(JSON.stringify(src)); c.id = newId();
            anno.objects.push(c); return c.id;
          });
          annoDrag.moveIds = copies; setSel(copies);
        }
      }
      annoDrag.dx = x; annoDrag.dy = y; annoDrag.moved = true;
      for (const id of annoDrag.moveIds) {
        const m = anno.objects.find((z) => z.id === id);
        if (m) annoTransform(m, (px, py) => [px + dx, py + dy]);
      }
      annoPaint(); return;
    }
    if (annoDrag.drawing) {
      if (o.level) {
        o.y = o.y2 = y; hud("سطح افقی", e); annoPaint(); return;
      }
      if (o.zone) {
        o.y = Math.min(annoDrag.sy, y); o.y2 = Math.max(annoDrag.sy, y); o.h = o.y2 - o.y;
        hud(`ناحیه · ${faNum(Math.round(o.h * 100))}٪ ارتفاع`, e); annoPaint(); return;
      }
      if (o.pts) {
        if (annoDrag.straight) return;
        /* streamline: ink trails the pointer a little, which irons out
           hand jitter without lag you can feel */
        const k = o.type === "highlight" ? .55 : .6;
        const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
        for (const ce of (evs.length ? evs.map(pos) : [[x, y]])) {
          annoDrag.ink = [annoDrag.ink[0] + (ce[0] - annoDrag.ink[0]) * k,
            annoDrag.ink[1] + (ce[1] - annoDrag.ink[1]) * k];
          const last = o.pts[o.pts.length - 1];
          if (!last || dist(...annoDrag.ink, ...last) > .0012) o.pts.push(annoDrag.ink);
        }
        if (dist(x, y, ...annoDrag.still) > .004) { annoDrag.still = [x, y]; armStraighten(); }
      } else {
        let ex = x, ey = y;
        const dx = ex - annoDrag.sx, dy = ey - annoDrag.sy;
        if (o.type === "line" || o.type === "arrow") {
          const ang = Math.atan2(dy, dx * anno.aspect);
          const snap = e.shiftKey ? Math.PI / 4 : Math.PI / 2;
          const snapped = Math.round(ang / snap) * snap;
          const didSnap = e.shiftKey || Math.abs(ang - snapped) < .14;
          if (didSnap) {
            const len = Math.hypot(dx * anno.aspect, dy);
            ex = annoDrag.sx + Math.cos(snapped) * len / anno.aspect;
            ey = annoDrag.sy + Math.sin(snapped) * len;
          }
          const deg = Math.round(Math.abs(Math.atan2(ey - annoDrag.sy,
            (ex - annoDrag.sx) * anno.aspect) * 180 / Math.PI));
          hud(`${faNum(deg)}°` + (didSnap
            ? (deg === 0 || deg === 180 ? " · افقی" : deg === 90 ? " · عمودی" : " · اسنپ")
            : ""), e);
        } else if (e.shiftKey) { // square / circle
          const side = Math.max(Math.abs(dx) * anno.aspect, Math.abs(dy));
          ex = annoDrag.sx + Math.sign(dx || 1) * side / anno.aspect;
          ey = annoDrag.sy + Math.sign(dy || 1) * side;
        }
        if (e.altKey && (o.type === "rect" || o.type === "ellipse")) { // draw from centre
          o.x = 2 * annoDrag.sx - ex; o.y = 2 * annoDrag.sy - ey;
        } else if (o.type === "rect" || o.type === "ellipse") { o.x = annoDrag.sx; o.y = annoDrag.sy; }
        if (o.type === "rect" || o.type === "ellipse")
          hud(`${faNum(Math.round(Math.abs(ex - annoDrag.sx) * 100))}٪ × ${faNum(Math.round(Math.abs(ey - annoDrag.sy) * 100))}٪`, e);
        o.x2 = ex; o.y2 = ey; o.w = ex - o.x; o.h = ey - o.y;
      }
      annoPaint();
    }
  });
  const annoEnd = (e) => {
    annoPointers.delete(e.pointerId);
    if (!anno.on || !annoDrag) { annoDrag = null; return; }
    hud(null);
    if (annoDrag.drawing) {
      const o = annoDrag.o;
      clearTimeout(straightenTimer);
      if (o.pts && o.pts.length > 3 && !annoDrag.straight) {
        o.pts.push(pos(e)); o.pts = simplify(o.pts, .7 * anno.pxY);
      }
      const tiny = o.level ? false : o.zone ? Math.abs(o.h || 0) < .006 : o.pts ? o.pts.length < 2
        : Math.abs(o.w || 0) < .004 && Math.abs(o.h || 0) < .004;
      if (tiny && o.type !== "pen" && o.type !== "highlight") {
        anno.objects = anno.objects.filter((z) => z.id !== o.id);
        anno.undo.pop(); setSel([]); annoPaint(); annoBar();
      } else {
        if (o.type === "rect" || o.type === "ellipse") {
          const b = annoBBox(o); o.x = b.x; o.y = b.y; o.w = b.w; o.h = b.h;
          delete o.x2; delete o.y2;
        }
        annoSave();
      }
    } else if (annoDrag.erasing) {
      const marks = anno.eraseMarks;
      if (anno.eraseMode === "object" && marks && marks.size) {
        annoSnapshot();
        anno.objects = anno.objects.filter((o) => !marks.has(o.id));
        annoDrag.snapped = true;
      }
      anno.eraseMarks = null; anno.eraseTrail = null;
      if (annoDrag.snapped) {
        const keep = new Set(anno.objects.map((o) => o.id));
        setSel(selIds().filter((id) => keep.has(id)));
        annoSave(); annoBar();
      }
      annoPaint();
    } else if (annoDrag.marquee) {
      anno.marquee = null; annoPaint(); annoBar();
    } else if (annoDrag.handle || annoDrag.moved) annoSave();
    annoDrag = null;
  };
  cv.addEventListener("pointerup", annoEnd);
  cv.addEventListener("pointercancel", annoEnd);
  cv.addEventListener("pointerleave", () => {
    anno.cursor = null;
    if (anno.tool === "erase" || anno.pathDraft) annoPaint();
  });
  cv.addEventListener("dblclick", (e) => {
    if (!anno.on) return;
    e.preventDefault();
    if (anno.pathDraft) { finishPath(); hud(null); return; }
    const [x, y] = pos(e), o = hit(x, y);
    if (o && ["text", "note", "stamp"].includes(o.type)) {
      setSel([o.id]); openTextEditor(o.x, o.y, o.type === "note" ? "note" : "text", o);
    }
  });
  /* annotation keyboard shortcuts (capture: before photo navigation) */
  document.addEventListener("keydown", (ev) => {
    if (!anno.on || $("#lightbox").hidden) return;
    const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || "")
      || document.activeElement?.isContentEditable;
    if (typing && !(ev.key === "Escape" && !$("#anno-text-editor"))) return;
    const mod = ev.ctrlKey || ev.metaKey, k = ev.key.toLowerCase();
    if (ev.key === " ") { anno.space = true; cv.dataset.tool = "hand"; ev.preventDefault(); return; }
    if (mod && k === "z") { ev.preventDefault(); ev.stopPropagation();
      ev.shiftKey ? annoUndoRedo(anno.redo, anno.undo) : annoUndoRedo(anno.undo, anno.redo); return; }
    if (mod && k === "y") { ev.preventDefault(); annoUndoRedo(anno.redo, anno.undo); return; }
    if (mod && k === "d") { ev.preventDefault(); ev.stopPropagation(); annoDuplicateSelected(); return; }
    if (mod) return;
    if (ev.shiftKey && (ev.key === "Delete" || ev.key === "Backspace")) {
      ev.preventDefault(); ev.stopPropagation(); annoClearAll(); return;
    }
    if (ev.key === "Delete" || ev.key === "Backspace") {
      if (selIds().length) { ev.preventDefault(); ev.stopPropagation(); annoDeleteSelected(); }
      return;
    }
    if (ev.key === "Enter" && anno.pathDraft) { ev.preventDefault(); finishPath(); hud(null); return; }
    if (ev.key === "Escape") {
      ev.stopPropagation();
      if (anno.pathDraft) { anno.pathDraft = null; hud(null); annoPaint(); }
      else if (anno.panel) { anno.panel = null; annoBar(); }
      else if (selIds().length) { setSel([]); annoPaint(); annoBar(); }
      else $("#lb-anno")?.click();
      return;
    }
    if (ev.key === "[" || ev.key === "]") {
      anno.width = Math.max(1, Math.min(12, anno.width + (ev.key === "]" ? 1 : -1)));
      const objs = selObjects();
      if (objs.length) { annoSnapshot(); objs.forEach((o) => { o.width = anno.width; }); annoPaint(); annoSave(); }
      else annoBar();
      toast(`ضخامت ${faNum(anno.width)}`);
      return;
    }
    if (ev.key.startsWith("Arrow") && selIds().length) {
      ev.preventDefault(); ev.stopPropagation();
      const step = (ev.shiftKey ? 10 : 1) * anno.pxY;
      const dx = ev.key === "ArrowLeft" ? -step / anno.aspect
        : ev.key === "ArrowRight" ? step / anno.aspect : 0;
      const dy = ev.key === "ArrowUp" ? -step : ev.key === "ArrowDown" ? step : 0;
      annoSnapshot();
      selObjects().forEach((o) => annoTransform(o, (px, py) => [px + dx, py + dy]));
      annoPaint(); annoSave();
      return;
    }
    if (/^[1-9]$/.test(ev.key)) { // quick colours
      ev.preventDefault();
      anno.color = QUICK_INKS[+ev.key - 1];
      const objs = selObjects();
      if (objs.length) { annoSnapshot(); objs.forEach((o) => { o.color = anno.color; }); annoPaint(); annoSave(); }
      else annoBar();
      saveAnnoPrefs(); return;
    }
    if (TOOL_KEY[k]) { ev.preventDefault(); setAnnoTool(TOOL_KEY[k]); }
  }, true);
  document.addEventListener("keyup", (ev) => {
    if (ev.key === " ") { anno.space = false; cv.dataset.tool = anno.tool; }
  }, true);

  // reload annotations when the shown photo changes
  const img = $("#lb-img");
  new MutationObserver(() => {
    zoom = 1; panX = panY = 0; applyZoom();
    annoLoad(currentLbKey());
  }).observe(img, { attributes: true, attributeFilter: ["src"] });
  img.addEventListener("load", () => { sizeCanvas(); annoPaint(); });
  new MutationObserver(() => {
    if (lb.hidden && slideTimer) {
      clearInterval(slideTimer); slideTimer = null;
      const sb = $("#lb-slide", tools);
      if (sb) { sb.classList.remove("active"); sb.innerHTML = icon("play"); }
    }
  }).observe(lb, { attributes: true, attributeFilter: ["hidden"] });
  addEventListener("resize", () => { sizeCanvas(); annoPaint(); });
}

/* ---------- notes panel: annotated charts ---------- */
async function notesPanel() {
  let recs = [];
  try {
    const db = await idb();
    recs = await new Promise((res) => {
      const r = db.transaction("sets").objectStore("sets").getAll();
      r.onsuccess = () => res(r.result || []); r.onerror = () => res([]);
    });
  } catch {}
  recs = recs.filter((r) => r.passes?.some((p) => p.objects.length));
  const body = openPanel("یادداشت‌های من", `
    <div class="feat-row">
      <button type="button" class="feat-btn" id="anno-backup">پشتیبان همه</button>
      <button type="button" class="feat-btn" id="anno-restore">بازگردانی از فایل</button>
      <input type="file" id="anno-file" accept=".json" hidden>
      <button type="button" class="feat-btn" id="anno-md">خروجی Markdown</button>
    </div>` + (recs.length ? `<div class="feat-notes">` + recs.map((r) => `
      <figure data-note-src="${esc(r.imageKey)}">
        <img loading="lazy" src="${esc(r.imageKey)}" alt="چارت یادداشت‌دار">
        <figcaption>${esc(r.author || "")} · ${faNum(r.passes.reduce((s, p) => s + p.objects.length, 0))} یادداشت ·
        ${faNum(r.passes.length)} گذر</figcaption></figure>`).join("") + `</div>`
      : `<p class="feat-empty">هنوز روی چارتی چیزی ننوشته‌ای. عکس را باز کن و «✎ حاشیه‌نویسی» را بزن.</p>`));
  $("#anno-backup", body).addEventListener("click", () =>
    download("trex-annotations-backup.json", JSON.stringify(recs, null, 2), "application/json"));
  $("#anno-restore", body).addEventListener("click", () => $("#anno-file", body).click());
  $("#anno-file", body).addEventListener("change", async (ev) => {
    try {
      const file = ev.target.files[0];
      if (!file || file.size > 10 * 1024 * 1024) throw new Error("size");
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data)) throw new Error("shape");
      const db = await idb();
      const store = db.transaction("sets", "readwrite").objectStore("sets");
      for (const r of data.slice(0, 5000))
        if (isObj(r) && typeof r.imageKey === "string" && Array.isArray(r.passes)) store.put(r);
      toast("بازگردانی شد"); refreshAnnotatedKeys(); notesPanel();
    } catch { toast("فایل معتبر نیست"); }
  });
  $("#anno-md", body).addEventListener("click", () => {
    let out = "# یادداشت‌های من — آرشیو تیرکس\n\n";
    for (const r of recs) {
      out += `## ${r.author || "چارت"}\n\n![چارت](${new URL(r.imageKey, location.href).href})\n\n`;
      if (r.link) out += `[پیام در تلگرام](${r.link})\n\n`;
      for (const p of r.passes) {
        out += `### ${p.label}\n\n`;
        for (const o of p.objects) if (o.text) out += `- ${o.text}\n`;
        out += "\n";
      }
    }
    download("trex-notes.md", out);
  });
  body.addEventListener("click", (ev) => {
    const fig = ev.target.closest("[data-note-src]");
    if (fig) { closePanel(); A.openLb(fig.dataset.noteSrc); }
  });
}

/* ---------- topbar wiring + shortcuts + init ---------- */
function ensureContinueBtn() {
  const wrap = $("#feat-topbar");
  if (!wrap || !progress || $("#top-continue")) return;
  const b = document.createElement("button");
  b.type = "button"; b.id = "top-continue";
  b.textContent = "ادامه مطالعه ←";
  b.addEventListener("click", () => progress.key ? jumpToKey(progress.key) : jumpToEntry(progress.idx));
  wrap.prepend(b);
}
function injectTopbar() {
  const links = $(".topbar-links"); if (!links || $("#feat-topbar")) return;
  const wrap = document.createElement("span");
  wrap.id = "feat-topbar"; wrap.className = "feat-topbar";
  wrap.innerHTML = `
    <button type="button" id="top-saved">★ نشان‌شده‌ها</button>
    <button type="button" id="top-notes">✎ یادداشت‌ها</button>
    <button type="button" id="top-stats">آمار مطالعه</button>
    <button type="button" id="top-settings">تنظیمات</button>
    <button type="button" id="top-palette" title="پالت فرمان">⌘K</button>`;
  links.append(wrap);
  $("#top-saved").addEventListener("click", savedPanel);
  $("#top-notes").addEventListener("click", notesPanel);
  $("#top-stats").addEventListener("click", statsPanel);
  $("#top-settings").addEventListener("click", settingsPanel);
  $("#top-palette").addEventListener("click", palette);
  ensureContinueBtn();
}
cardCursor = -1;
document.addEventListener("keydown", (ev) => {
  const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || "");
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") {
    ev.preventDefault(); palette(); return;
  }
  if (ev.key === "Escape") { closePanel(); return; }
  if (typing || !$("#lightbox").hidden) return;
  if (ev.key === "?") { ev.preventDefault(); helpPanel(); }
  else if (ev.key === "f") { settings.focus = !settings.focus; applySettings(); }
  else if (ev.key === "t") { settings.lamp = !settings.lamp; applySettings(); }
  else if (ev.key === "j" || ev.key === "k") {
    const cards = $$("#list .card"); if (!cards.length) return;
    cardCursor = Math.min(cards.length - 1, Math.max(0,
      cardCursor + (ev.key === "j" ? 1 : -1)));
    cards.forEach((c, i) => c.classList.toggle("cursor", i === cardCursor));
    cards[cardCursor].scrollIntoView({ behavior: "smooth", block: "center" });
    touchProgress(+cards[cardCursor].dataset.idx);
  }
});
$("#q")?.addEventListener("change", () => {
  const v = $("#q").value.trim(); if (v.length < 2) return;
  const prev = LS.get("trex_search_history_v1", []);
  const hist = [v, ...(Array.isArray(prev) ? prev : [])
    .filter((x) => typeof x === "string" && x !== v)].slice(0, 8);
  LS.set("trex_search_history_v1", hist);
});
applySettings();
(async () => { for (let i = 0; i < 100 && !A.manifest?.(); i++)
  await new Promise((r) => setTimeout(r, 100)); migrateIdentity(); })();
injectTopbar();
injectStudyFilter();
injectViewer();
decorateAll();
refreshAnnotatedKeys();
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  let swReloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (swReloaded || !navigator.serviceWorker.controller) return;
    try {
      if (sessionStorage.getItem("trex_sw_reloaded")) return;
      sessionStorage.setItem("trex_sw_reloaded", "1");
    } catch {}
    swReloaded = true; location.reload();
  });
  navigator.serviceWorker.register("sw.js", {updateViaCache: "none"})
    .then((r) => r.update()).catch(() => {});
}
})();
