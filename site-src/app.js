"use strict";
const $ = (id) => document.getElementById(id);
const faNum = (n) => Number(n).toLocaleString("fa-IR");
const PAGE = 40, GRID_PAGE = 60;

let M = null;                 // manifest
const shardCache = new Map(); // shard no -> entries[]
let searchIndex = null;       // [[idx, authorKey, year, hasPhoto, normText], ...]
let searchPromise = null;
let results = null;           // null = all entries in order; else entry indices (asc)
let page = 1, sortDesc = false, view = "list", groupFilter = "";
let lbItems = [], lbPos = 0, renderSeq = 0, firstRender = true;
const GROUP_FA = {NPR_Th3:"بازگشت پدرخوانده", trexgodfatherreturn:"سوالات پدرخوانده", ATSTREX98:"سوالات دوره ۹۸"};

const NORM_MAP = {"ي":"ی","ك":"ک","ة":"ه","ؤ":"و","إ":"ا","أ":"ا","‌":" ",
  "٠":"0","١":"1","٢":"2","٣":"3","٤":"4","٥":"5","٦":"6","٧":"7","٨":"8","٩":"9",
  "۰":"0","۱":"1","۲":"2","۳":"3","۴":"4","۵":"5","۶":"6","۷":"7","۸":"8","۹":"9"};
const normalize = (s) => (s || "").replace(/[يكؤةإأ‌٠-٩۰-۹]/g, (c) => NORM_MAP[c] || c)
  .replace(/[ً-ٰٟ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
// Persian orthography fixes for topic labels coming from the data build
const LABEL_FIX = {"روانشناسی معامله گر":"روان‌شناسی معامله‌گر","کندل شناسی":"کندل‌شناسی",
  "تایم فریم":"تایم‌فریم",
  "مدیریت سرمایه و ریسک":"مدیریت سرمایه و ریسک"};
const cleanLabel = (s) => LABEL_FIX[s] || s || ""; // keep ZWNJ: proper Persian labels
const esc = (s) => (s || "").replace(/[&<>"']/g,
  (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

const FMT_FA_FULL = new Intl.DateTimeFormat("fa-IR", {dateStyle: "full", timeStyle: "short"});
const FMT_EN = new Intl.DateTimeFormat("en-GB", {dateStyle: "medium", timeStyle: "short"});
const FMT_FA = new Intl.DateTimeFormat("fa-IR");
const FMT_FA_LONG = new Intl.DateTimeFormat("fa-IR", {dateStyle: "long"});
const safeDate = (iso) => { const d = new Date(iso || ""); return isNaN(d) ? null : d; };
function fmtDate(iso) {
  const d = safeDate(iso); if (!d) return "";
  return `${esc(FMT_FA_FULL.format(d))}<small dir="ltr">${esc(FMT_EN.format(d))}</small>`;
}

async function loadShard(n) {
  if (shardCache.has(n)) {
    const v = shardCache.get(n); shardCache.delete(n); shardCache.set(n, v);
    return v;
  }
  const r = await fetch(M.shards[n].file);
  if (!r.ok) throw new Error("shard " + r.status);
  const data = await r.json();
  shardCache.set(n, data);
  while (shardCache.size > 16) shardCache.delete(shardCache.keys().next().value);
  return data;
}
async function entryAt(idx) {
  const shard = await loadShard(Math.floor(idx / M.shard_size));
  return shard[idx % M.shard_size];
}
async function entriesAt(indices) {
  const needed = [...new Set(indices.map((i) => Math.floor(i / M.shard_size)))];
  await Promise.all(needed.map(loadShard));
  return Promise.all(indices.map(entryAt));
}

function loadSearch() {
  if (searchIndex) return Promise.resolve(searchIndex);
  if (!searchPromise) {
    $("loading").hidden = false;
    const files = M.search_shards.map((s) => s.file);
    const parts = new Array(files.length);
    let next = 0, done = 0;
    const worker = async () => {
      while (next < files.length) {
        const i = next++;
        const r = await fetch(files[i]);
        if (!r.ok) throw new Error("search " + r.status);
        parts[i] = await r.json();
        done++;
        if (done % 8 === 0 || done === files.length)
          $("loading").textContent =
            `در حال آماده‌سازی جست‌وجو… ${faNum(Math.round(done / files.length * 100))}٪`;
      }
    };
    searchPromise = Promise.all(Array.from({length: Math.min(6, files.length)}, worker))
      .then(() => { searchIndex = parts.flat(); return searchIndex; })
      .catch((e) => { searchPromise = null; throw e; }) // allow retry
      .finally(() => { $("loading").hidden = true; $("loading").textContent = "در حال جست‌وجو…"; });
  }
  return searchPromise;
}

function currentFilters() {
  return { q: $("q").value.trim(), author: $("author").value,
           year: $("year").value, topic: $("topic").value,
           photos: $("only-photos").checked };
}
const hasFilters = (f) => f.q || f.author || f.year || f.topic || f.photos || groupFilter || window.__featureFilterActive;

async function applyFilters(resetPage = true) {
  const seq = ++renderSeq;
  document.body.classList.add("is-filtering");
  $("result-info").textContent = view === "grid"
    ? "در حال آماده‌سازی گالری عکس…" : "در حال آماده‌سازی پیام‌ها…";
  $("loading").hidden = !!searchIndex;
  const f = currentFilters();
  if (resetPage) page = 1;
  if (!hasFilters(f) && view === "list") {
    results = null;
  } else {
    let idx;
    try { idx = await loadSearch(); } catch (e) {
      if (seq === renderSeq) {
        document.body.classList.remove("is-filtering");
        $("loading").hidden = true;
        $("result-info").innerHTML =
          "خطا در بارگذاری ایندکس جست‌وجو. <button type=\"button\" class=\"tool-btn\" id=\"retry-load\">تلاش دوباره</button>";
      }
      return;
    }
    const terms = normalize(f.q).split(" ").filter(Boolean);
    results = [];
    for (const [i, akey, year, hasPhoto, grp, topicsCsv, text, skey] of idx) {
      if (groupFilter && grp !== groupFilter) continue;
      if (window.__featureFilter && !window.__featureFilter(i, skey)) continue;
      if (f.topic && !(topicsCsv || "").split(",").includes(f.topic)) continue;
      if (f.author && akey !== f.author) continue;
      if (f.year && year !== f.year) continue;
      if ((f.photos || view === "grid") && !hasPhoto) continue;
      if (terms.length && !terms.every((t) => text.includes(t))) continue;
      results.push(i);
    }
  }
  if (seq !== renderSeq) return;
  updateHash(); renderActiveFilters(); updateSearchScope();
  try { await render(); } catch (e) {
    if (seq === renderSeq) $("result-info").innerHTML =
      "خطا در بارگذاری نتایج. <button type=\"button\" class=\"tool-btn\" id=\"retry-load\">تلاش دوباره</button>";
  }
  if (seq === renderSeq) {
    document.body.classList.remove("is-filtering");
    $("loading").hidden = true;
  }
}

function orderedSlice(start, count) {
  // page slice without materialising all 79k indices on every render
  if (results === null) {
    const total = M.total_entries, out = [];
    for (let k = 0; k < count && start + k < total; k++)
      out.push(sortDesc ? total - 1 - (start + k) : start + k);
    return out;
  }
  if (!sortDesc) return results.slice(start, start + count);
  const out = [], n = results.length;
  for (let k = 0; k < count && start + k < n; k++) out.push(results[n - 1 - (start + k)]);
  return out;
}
const resultCount = () => results === null ? M.total_entries : results.length;

/* Per-page scroll memory (Ali, 2026-12-23): a page opened for the
   first time starts at the top of the list; returning to a page
   already visited — via the pager or the browser back button —
   restores the exact scroll position (and header state) left there.
   Keyed by the full filter/view/sort signature + page, so a new
   filter set starts fresh. */
const scrollPositions = new Map();
let programmaticScrollUntil = 0;
let programmaticTarget = null;
let programmaticSmooth = false;
let restoreGuard = null;
function pageStateKey(pg = page) {
  const f = currentFilters();
  return JSON.stringify([f.q, f.author, f.year, f.topic, f.photos,
    groupFilter, view, sortDesc, window.__studyFilterValue || "", pg]);
}
function saveScrollPosition(force = false) {
  if (!M) return;
  const programmatic = Date.now() < programmaticScrollUntil;
  if (programmatic && !force) return;
  // Leaving mid-animation: the destination is the position to remember,
  // not wherever the smooth scroll happens to be right now.
  const y = programmatic && programmaticTarget != null
      && (programmaticSmooth || Math.abs(window.scrollY - programmaticTarget) <= 4)
    ? programmaticTarget : window.scrollY;
  scrollPositions.set(pageStateKey(), {
    y,
    headerHidden: !!$("toolbar")?.classList.contains("header-hidden"),
  });
}
function scrollToPosition(y, smooth = false) {
  programmaticScrollUntil = Date.now() + (smooth ? 1200 : 300);
  programmaticTarget = Math.max(0, y);
  programmaticSmooth = smooth;
  window.scrollTo({top: Math.max(0, y), behavior: smooth ? "smooth" : "auto"});
}
/* Restore an exact position and hold it while lazy photos finish
   loading and the document height settles (otherwise the browser
   clamps the scroll and the reader lands at the top). Any real user
   scroll cancels the hold at once. */
function restoreScrollPosition(y) {
  const key = pageStateKey();
  restoreGuard = { key, y };
  scrollToPosition(y);
  for (const ms of [120, 400, 900]) setTimeout(() => {
    if (!restoreGuard || restoreGuard.key !== key || pageStateKey() !== key) return;
    if (Math.abs(window.scrollY - y) > 4) scrollToPosition(y);
  }, ms);
}
let scrollSaveTicking = false;
// A real user scroll right after a programmatic one (wheel, touch,
// scroll keys) ends the suppression at once, so their position on
// the new page is still remembered.
for (const ev of ["wheel", "touchmove"])
  addEventListener(ev, () => {
    programmaticScrollUntil = 0; programmaticTarget = null; restoreGuard = null;
  }, {passive: true});
addEventListener("keydown", (ev) => {
  if (["PageDown", "PageUp", "ArrowDown", "ArrowUp", "Home", "End", " "]
      .includes(ev.key)) {
    programmaticScrollUntil = 0; programmaticTarget = null; restoreGuard = null;
  }
});
addEventListener("scroll", () => {
  if (restoreGuard && Math.abs(window.scrollY - restoreGuard.y) > 4
      && Date.now() >= programmaticScrollUntil) restoreGuard = null;
  if (scrollSaveTicking) return;
  scrollSaveTicking = true;
  requestAnimationFrame(() => { scrollSaveTicking = false; saveScrollPosition(); });
}, {passive: true});
if ("scrollRestoration" in history) history.scrollRestoration = "manual";

function textHtml(text, q) {
  let html = esc(text).replace(/(https?:\/\/[^\s<]+)/g,
    '<a href="$1" target="_blank" rel="noopener" dir="ltr">$1</a>');
  const parts = html.split(/(<a [^>]*>.*?<\/a>)/g);
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].startsWith("<a ")) continue; // never mark inside links
    for (const term of (q || "").split(/\s+/).filter((t) => t.length > 1)) {
      const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
      parts[i] = parts[i].replace(re, (m) => `<mark>${m}</mark>`);
    }
  }
  html = parts.join("");
  return html;
}

const MEDIA_FA = {
  MessageMediaDocument: "📎 فایل پیوست", MessageMediaWebPage: "🔗 لینک",
  MessageMediaPoll: "📊 نظرسنجی", MessageMediaGeo: "📍 موقعیت",
  MessageMediaContact: "👤 مخاطب", MessageMediaDice: "🎲",
  MessageMediaStory: "⭕ استوری", MessageMediaGiveaway: "🎁",
};

function altText(e) {
  const d = safeDate(e.date); const date = d ? FMT_FA.format(d) : "";
  const cap = (e.text || "").replace(/\s+/g, " ").trim().slice(0, 160);
  return esc(`عکس چارت از ${e.author}${date ? "، " + date : ""}${cap ? " — " + cap : ""}`);
}

function cardHtml(e, idx, q) {
  const initial = esc([...(e.author || "؟")].find((c) => /[\p{L}\p{N}]/u.test(c)) || "؟");
  let hue = 0; for (const c of (e.author || "")) hue = (hue * 31 + c.codePointAt(0)) % 360;
  const photos = e.photos.length
    ? `<div class="photos${e.photos.length === 1 ? " single" : ""}">` +
      e.photos.map((p) =>
        `<img loading="lazy" decoding="async" src="${esc(p)}" alt="${altText(e)}" data-lb="${idx}" onerror="this.classList.add('img-broken');this.alt='عکس در دسترس نیست'">`).join("") +
      "</div>" : "";
  const media = !e.photos.length && e.media_kind
    ? `<span class="media-note">${MEDIA_FA[e.media_kind] || "پیوست رسانه‌ای"}</span>` : "";
  const replyIdx = e.reply_idx != null ? e.reply_idx
    : (e.reply_to != null ? M.reply_targets?.[`${e.group}:${e.reply_to}`] : undefined);
  const reply = replyIdx !== undefined
    ? `<div class="reply-box"><button type="button" data-reply="${replyIdx}" aria-expanded="false">↩ در پاسخ به یک پیام دیگر — نمایش</button><div class="reply-body" hidden></div></div>`
    : "";
  const longText = (e.text || "").length > 1100;
  const sparse = !e.text && !e.photos.length;
  return `<article class="card${sparse ? " sparse" : ""}" id="msg-${esc(e.group || "g")}-${e.id}" data-idx="${idx}" data-key="${esc(e.group || "")}:${e.id}">
    <div class="card-head">
      <div class="avatar" style="background:linear-gradient(135deg,hsl(${36 + hue % 18} 58% 62%),hsl(${32 + hue % 14} 52% 44%))">${initial}</div>
      <div><div class="author">${esc(e.author)}</div>
      ${e.username ? `<div class="username" dir="ltr">@${esc(e.username)}</div>` : ""}</div>
      ${GROUP_FA[e.group] ? `<span class="group-badge">${GROUP_FA[e.group]}</span>` : ""}
      <div class="date">${fmtDate(e.date)}</div>
    </div>
    ${e.text ? `<div class="text${longText ? " clamped" : ""}">${textHtml(e.text, q)}</div>${longText ? `<button type="button" class="expand-text" aria-expanded="false">ادامه متن…</button>` : ""}` : ""}
    ${photos}${media}${reply}
    <div class="card-foot">
      <a href="${esc(e.link || "#")}" target="_blank" rel="noopener">مشاهده در تلگرام ↗</a>
      <span>پیام ${faNum(e.id)}${e.ids.length > 1 ? ` تا ${faNum(e.ids[e.ids.length - 1])} (آلبوم)` : ""}</span>
      ${e.views ? `<span>👁 ${faNum(e.views)}</span>` : ""}
      ${(e.topics || []).map((t) => `<button type="button" class="topic-chip" data-topic="${esc(t)}">${esc(cleanLabel((M.topic_graph?.labels || {})[t] || t))}</button>`).join("")}

    </div></article>`;
}

async function render(scroll = false, restoreY = null) {
  const seq = renderSeq;
  const total = resultCount();
  const per = view === "grid" ? GRID_PAGE : PAGE;
  const pages = Math.max(1, Math.ceil(total / per));
  page = Math.max(1, Math.min(page, pages));
  const slice = orderedSlice((page - 1) * per, per);
  const entries = await entriesAt(slice);
  if (seq !== renderSeq) return;
  if (firstRender) { firstRender = false; const sk = $("skeleton"); if (sk) sk.remove(); }
  const q = $("q").value.trim();

  $("result-info").textContent = total
    ? `${faNum(total)} ${view === "grid" ? "پیام عکس‌دار" : "پیام"} — صفحه ${faNum(page)} از ${faNum(pages)}`
    : "نتیجه‌ای نیست";
  $("empty").hidden = total > 0;
  $("list").hidden = view !== "list";
  $("grid").hidden = view !== "grid";

  lbItems = [];
  entries.forEach((e, i) => e.photos.forEach((p) =>
    lbItems.push({src: p, entry: e, idx: slice[i]})));

  if (view === "list") {
    $("grid").innerHTML = "";
    $("list").innerHTML = entries.map((e, i) => cardHtml(e, slice[i], q)).join("");
    // cards already in/near viewport appear at once: no black flash
    requestAnimationFrame(() => document.querySelectorAll("#list .card:not(.in)").forEach((c) => {
      if (c.getBoundingClientRect().top < innerHeight * 1.2) c.classList.add("in");
    }));
  } else {
    $("list").innerHTML = "";
    $("grid").innerHTML = entries.map((e, i) =>
      e.photos.map((p) => `<figure data-idx="${slice[i]}" data-key="${esc(e.group || "")}:${e.id}"><span class="grid-skel" aria-hidden="true"></span><img loading="lazy" decoding="async" src="${esc(p)}" alt="${altText(e)}" data-lb="${slice[i]}" onload="this.classList.add('loaded');this.parentElement.classList.add('loaded')" onerror="this.parentElement.classList.add('img-error')">
        <figcaption>${esc(e.author)}${safeDate(e.date) ? " — " + esc(FMT_FA.format(safeDate(e.date))) : ""}</figcaption></figure>`).join("")
    ).join("");
  }
  renderPager(pages);
  if (restoreY != null) restoreScrollPosition(restoreY);
  else if (scroll) scrollToPosition(0, true); // full header, from the top
}

function renderPager(pages) {
  const nums = new Set([1, 2, pages - 1, pages, page - 2, page - 1, page, page + 1, page + 2]);
  const pagerHtml = (suffix) => {
    let html = `<button ${page <= 1 ? "disabled" : ""} data-page="${page - 1}">قبلی</button>`;
    let last = 0;
    for (const n of [...nums].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b)) {
      if (n - last > 1) html += "<span>…</span>";
      html += `<button data-page="${n}" class="${n === page ? "active" : ""}"${n === page ? ' aria-current="page"' : ""} aria-label="صفحه ${faNum(n)}">${faNum(n)}</button>`;
      last = n;
    }
    html += `<button ${page >= pages ? "disabled" : ""} data-page="${page + 1}">بعدی</button>`;
    html += `<span class="pager-jump"><label class="sr-only" for="page-jump-${suffix}">رفتن به صفحه</label>
      <input id="page-jump-${suffix}" type="number" min="1" max="${pages}" placeholder="صفحه…" inputmode="numeric">
      <button type="button" data-page-go>برو</button></span>`;
    return html;
  };
  // Same pager above and below the list (Ali, 2026-12-23), always in sync.
  for (const [id, suffix] of [["pager-top", "top"], ["pager", "bottom"]]) {
    const nav = $(id);
    if (!nav) continue;
    nav.innerHTML = pages > 1 ? pagerHtml(suffix) : "";
    nav.hidden = pages <= 1;
  }
}

async function goToPage(next, {push = true, focusNav = null} = {}) {
  saveScrollPosition(true);
  const per = view === "grid" ? GRID_PAGE : PAGE;
  const pages = Math.max(1, Math.ceil(resultCount() / per));
  page = Math.max(1, Math.min(next, pages));
  updateHash(push);
  const saved = scrollPositions.get(pageStateKey());
  await render(!saved, saved ? saved.y : null);
  // A brand-new page starts at the top with the header visible; a
  // revisited page restores its position and header state as left.
  $("toolbar")?.classList.toggle("header-hidden",
    !!saved?.headerHidden && saved.y > 420);
  if (!saved) $("toolbar")?.classList.remove("compact");
  if (focusNav)
    focusNav.querySelector(`[data-page="${page}"]`)?.focus({preventScroll: true});
}

// Lightbox
let lbReturnFocus = null;
function openLb(src, idx) {
  lbPos = Math.max(0, lbItems.findIndex((it) =>
    it.src === src && (idx == null || it.idx === idx)));
  if (lbPos < 0 || (idx != null && lbItems[lbPos]?.idx !== idx))
    lbPos = Math.max(0, lbItems.findIndex((it) => it.src === src));
  lbReturnFocus = document.activeElement;
  showLb();
  $("lightbox").hidden = false;
  document.body.classList.add("lb-open");
  document.body.style.overflow = "hidden";
  document.querySelector(".lb-close")?.focus();
}
function closeLb() {
  $("lightbox").hidden = true;
  document.body.classList.remove("lb-open");
  document.body.style.overflow = "";
  lbReturnFocus?.focus?.();
}
function showLb() {
  const it = lbItems[lbPos];
  if (!it) return;
  $("lb-img").src = it.src;
  $("lb-img").alt = altText(it.entry);
  $("lb-cap").innerHTML =
    `<bdi class="lb-author">${esc(it.entry.author)}</bdi>${safeDate(it.entry.date) ? ` · <span class="lb-date">${esc(FMT_FA_LONG.format(safeDate(it.entry.date)))}</span>` : ""}` +
    (it.entry.text ? `<br><span class="lb-text">${esc(it.entry.text.slice(0, 240))}</span>${it.entry.text.length > 240 ? ` <button type="button" class="lb-more">ادامه…</button>` : ""}` : "") +
    ` <a href="${esc(it.entry.link || "#")}" target="_blank" rel="noopener">در تلگرام ↗</a>` +
    ` <span class="lb-count">عکس ${faNum(lbPos + 1)} از ${faNum(lbItems.length)} در این صفحه</span>`;
}
const stepLb = (d) => { lbPos = (lbPos + d + lbItems.length) % lbItems.length; showLb(); };

function updateHash(push = false) {
  const f = currentFilters();
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.author) p.set("author", f.author);
  if (f.year) p.set("year", f.year);
  if (f.topic) p.set("topic", f.topic);
  if (groupFilter) p.set("group", groupFilter);
  if (window.__studyFilterValue) p.set("study", window.__studyFilterValue);
  if (f.photos) p.set("photos", "1");
  if (view === "grid") p.set("view", "grid");
  if (sortDesc) p.set("sort", "desc");
  if (page > 1) p.set("page", page);
  // Page navigation pushes a history entry so the browser back
  // button returns to the previous page (and its scroll position);
  // filter edits replace the current entry instead of flooding it.
  history[push ? "pushState" : "replaceState"](
    {page}, "", p.toString() ? `#${p}` : location.pathname);
}

function updateSearchScope() {
  const scope = $("search-scope");
  const label = groupFilter ? `فقط در «${GROUP_FA[groupFilter]}»` : "در هر سه گروه";
  if (scope) scope.textContent = label;
  $("q").placeholder = `جست‌وجو ${label}…`;
}
function renderActiveFilters() {
  const box = $("active-filters"); if (!box) return;
  const f = currentFilters(), chips = [];
  const selText = (id) => { const el = $(id); return el.selectedOptions?.[0]?.textContent?.split(" — ")[0] || el.value; };
  if (groupFilter) chips.push(["group", GROUP_FA[groupFilter] || groupFilter]);
  if (f.q) chips.push(["q", `«${f.q}»`]);
  if (f.author) chips.push(["author", $("author").dataset.label || "نویسنده"]);
  if (f.topic) chips.push(["topic", $("topic").dataset.label || f.topic]);
  if (f.year) chips.push(["year", Number(f.year).toLocaleString("fa-IR", {useGrouping: false})]);
  if (f.photos) chips.push(["photos", "فقط عکس‌دارها"]);
  if (window.__studyFilterValue) chips.push(["study", selText("study-filter")]);
  box.hidden = !chips.length;
  box.innerHTML = chips.length
    ? `<span class="af-label">فیلترهای فعال:</span>` + chips.map(([k, l]) =>
        `<button type="button" class="af-chip" data-clear="${k}" title="حذف این فیلتر">${esc(l)} ×</button>`).join("") +
      `<button type="button" class="af-clear" data-clear="all">پاک‌کردن همه</button>` : "";
  syncFilterSpacer();
}
function clearFilter(kind) {
  if (kind === "all" || kind === "q") $("q").value = "";
  if (kind === "all" || kind === "author") setAuthor("", "");
  if (kind === "all" || kind === "topic") { setTopic("", ""); showRelated(); }
  if (kind === "all" || kind === "year") $("year").value = "";
  if (kind === "all" || kind === "photos") $("only-photos").checked = false;
  if (kind === "all" || kind === "group") {
    groupFilter = "";
    document.querySelectorAll(".group-tabs button").forEach((x) =>
      x.classList.toggle("active", x.dataset.group === ""));
  }
  if ((kind === "all" || kind === "study") && $("study-filter")) {
    $("study-filter").value = "";
    syncControls();
    $("study-filter").dispatchEvent(new Event("change"));
    return;
  }
  syncControls(); applyFilters();
}
const authorLabel = (a) => a.username ? `${a.name} (\u2066@${a.username}\u2069)` : a.name;
function setAuthor(key, label) {
  const hidden = $("author"); if (!hidden) return;
  hidden.value = key || ""; hidden.dataset.label = label || "";
  const input = $("author-search");
  if (input && document.activeElement !== input) input.value = label || "";
  const clr = $("author-clear"); if (clr) clr.hidden = !key;
}
let authorsPromise = null;
function loadAuthors() {
  if (M.authors) return Promise.resolve(M.authors);
  if (!authorsPromise)
    authorsPromise = fetch(M.authors_url || "authors.json")
      .then((r) => { if (!r.ok) throw new Error("authors " + r.status); return r.json(); })
      .then((a) => { a.forEach((x) => x._norm = normalize(`${x.name} ${x.username || ""}`));
      M.authors = a; return a; })
      .catch((e) => { authorsPromise = null; throw e; });
  return authorsPromise;
}
function setupAuthorCombo() {
  const input = $("author-search"), box = $("author-listbox"), clr = $("author-clear");
  if (!input || !box) return;
  const total = M.authors_count || M.authors?.length || 0;
  input.placeholder = "نویسنده‌ها — جست‌وجو…";
  input.title = `جست‌وجو در ${faNum(total)} نویسنده`;
  input.setAttribute("aria-label", `جست‌وجوی نویسنده از میان ${faNum(total)} نویسنده`);
  let items = [], active = -1, openSeq = 0;
  const close = () => { box.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; };
  const render = () => {
    const q = normalize(input.value.trim());
    items = (q ? M.authors.filter((a) => (a._norm || "").includes(q)) : M.authors).slice(0, 30);
    box.innerHTML = items.length ? items.map((a, i) =>
      `<li role="option" id="author-opt-${i}" data-key="${esc(a.key)}" aria-selected="${i === active}">
         <span>${esc(a.name)}${a.username ? ` <bdi class="author-user" dir="ltr">@${esc(a.username)}</bdi>` : ""}</span><small>${faNum(a.count)} پیام</small></li>`).join("")
      : `<li class="author-none">نویسنده‌ای پیدا نشد</li>`;
    box.hidden = false; input.setAttribute("aria-expanded", "true");
  };
  const open = async () => {
    const seq = ++openSeq;
    if (!M.authors) {
      box.innerHTML = `<li class="author-none">در حال بارگذاری نویسنده‌ها…</li>`;
      box.hidden = false; input.setAttribute("aria-expanded", "true");
      try { await loadAuthors(); } catch {
        if (seq === openSeq)
          box.innerHTML = `<li class="author-none">بارگذاری نویسنده‌ها نشد؛ دوباره تلاش کن</li>`;
        return false; }
      if (seq !== openSeq || document.activeElement !== input) return false;
    }
    render(); return true;
  };
  const pick = (a) => { if (!a) return; setAuthor(a.key, authorLabel(a)); input.value = authorLabel(a); close(); applyFilters(); };
  const markActive = () => {
    [...box.children].forEach((li, i) => {
      li.classList.toggle("active", i === active);
      li.setAttribute("aria-selected", String(i === active));
    });
    input.setAttribute("aria-activedescendant", active >= 0 ? `author-opt-${active}` : "");
    box.children[active]?.scrollIntoView({block: "nearest"});
  };
  input.addEventListener("focus", open);
  input.addEventListener("pointerenter", () => { loadAuthors().catch(() => {}); });
  if (window.requestIdleCallback) requestIdleCallback(() => loadAuthors().catch(() => {}), {timeout: 4000});
  else setTimeout(() => loadAuthors().catch(() => {}), 2500);
  input.addEventListener("blur", () => setTimeout(close, 150));
  input.addEventListener("input", () => {
    active = -1;
    if ($("author").value && input.value !== $("author").dataset.label) setAuthor("", "");
    open();
  });
  input.addEventListener("keydown", async (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (box.hidden || !items.length) { if (!await open()) return; }
      active = Math.min(items.length - 1, Math.max(0, active + (ev.key === "ArrowDown" ? 1 : -1)));
      markActive();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      if (box.hidden || !items.length) { if (!await open()) return; }
      pick(items[active >= 0 ? active : 0]);
    }
    else if (ev.key === "Escape" || ev.key === "Tab") close();
  });
  box.addEventListener("mousedown", (ev) => {
    const li = ev.target.closest("[data-key]"); if (!li) return;
    ev.preventDefault(); pick(items.find((a) => a.key === li.dataset.key));
  });
  document.addEventListener("click", (ev) => {
    if (!ev.target.closest("#author-search") && !ev.target.closest("#author-listbox") &&
        !ev.target.closest("#author-clear")) close();
  });
  clr?.addEventListener("click", () => { setAuthor("", ""); input.value = ""; input.focus(); applyFilters(); });
}
function setTopic(code, label) {
  const hidden = $("topic"); if (!hidden) return;
  hidden.value = code || ""; hidden.dataset.label = label || "";
  const input = $("topic-search");
  if (input && document.activeElement !== input) input.value = label || "";
  const clr = $("topic-clear"); if (clr) clr.hidden = !code;
}
function setupTopicCombo() {
  const input = $("topic-search"), box = $("topic-listbox"), clr = $("topic-clear");
  if (!input || !box) return;
  const topics = (M.topics || []).filter((t) => t.count > 0)
    .sort((x, y) => y.count - x.count);
  input.placeholder = "موضوع‌ها — جست‌وجو…"; input.title = `جست‌وجو در ${faNum(topics.length)} موضوع`;
  let items = [], active = -1;
  const close = () => { box.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; };
  const open = () => {
    const q = normalize(input.value.trim());
    items = (q ? topics.filter((t) => normalize(cleanLabel(t.label)).includes(q)) : topics).slice(0, 30);
    box.innerHTML = items.length ? items.map((t, i) =>
      `<li role="option" id="topic-opt-${i}" data-code="${esc(t.code)}" aria-selected="${i === active}">
         <span>${esc(cleanLabel(t.label))}</span><small>${faNum(t.count)} پیام</small></li>`).join("")
      : `<li class="author-none">موضوعی پیدا نشد</li>`;
    box.hidden = false; input.setAttribute("aria-expanded", "true");
  };
  const pick = (t) => { if (!t) return; setTopic(t.code, cleanLabel(t.label));
    input.value = cleanLabel(t.label); close(); showRelated(); applyFilters(); };
  input.addEventListener("focus", open);
  input.addEventListener("blur", () => setTimeout(close, 150));
  input.addEventListener("input", () => {
    active = -1;
    if ($("topic").value && input.value !== $("topic").dataset.label) { setTopic("", ""); showRelated(); }
    open();
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault(); if (box.hidden) open();
      active = Math.min(items.length - 1, Math.max(0, active + (ev.key === "ArrowDown" ? 1 : -1)));
      [...box.children].forEach((li, i) => { li.classList.toggle("active", i === active);
        li.setAttribute("aria-selected", String(i === active)); });
      input.setAttribute("aria-activedescendant", active >= 0 ? `topic-opt-${active}` : "");
      box.children[active]?.scrollIntoView({block: "nearest"});
    } else if (ev.key === "Enter" && active >= 0) { ev.preventDefault(); pick(items[active]); }
    else if (ev.key === "Escape") close();
    else if (ev.key === "Tab") close();
  });
  box.addEventListener("mousedown", (ev) => {
    const li = ev.target.closest("[data-code]"); if (!li) return;
    ev.preventDefault(); pick(items.find((t) => t.code === li.dataset.code));
  });
  document.addEventListener("click", (ev) => {
    if (!ev.target.closest(".topic-combo")) close();
  });
  clr?.addEventListener("click", () => { setTopic("", ""); input.value = "";
    input.focus(); showRelated(); applyFilters(); });
}
async function applyHashState(p) {
  $("q").value = (p.get("q") || "").slice(0, 200);
  if (p.get("author")) {
    try { const authors = await loadAuthors();
      const a = authors.find((x) => x.key === p.get("author"));
      if (a) setAuthor(a.key, authorLabel(a)); else setAuthor("", ""); } catch { setAuthor("", ""); }
  } else setAuthor("", "");
  $("year").value = (M.years || []).some((y) => String(y.year) === p.get("year"))
    ? p.get("year") : "";
  const topic = (M.topics || []).find((x) => x.code === p.get("topic"));
  if (topic) setTopic(topic.code, cleanLabel(topic.label)); else setTopic("", "");
  groupFilter = GROUP_FA[p.get("group")] ? p.get("group") : "";
  document.querySelectorAll(".group-tabs button").forEach((x) =>
    x.classList.toggle("active", x.dataset.group === groupFilter));
  showRelated();
  $("only-photos").checked = p.get("photos") === "1";
  view = p.get("view") === "grid" ? "grid" : "list";
  sortDesc = p.get("sort") === "desc";
  const study = ["bookmarked", "unread", "read"].includes(p.get("study"))
    ? p.get("study") : "";
  if (window.__setStudyFilter) window.__setStudyFilter(study);
  else { window.__studyFilterValue = study; window.__featureFilterActive = !!study; }
  page = Math.min(100000, Math.max(1, parseInt(p.get("page") || "1", 10) || 1));
  syncControls();
}
async function init() {
  const sk = $("skeleton");
  if (sk) sk.innerHTML = Array.from({length: 4}, () =>
    `<div class="card skel"><div class="skel-line w40"></div><div class="skel-line"></div><div class="skel-line w70"></div></div>`).join("");
  try { M = await (await fetch("manifest-lite.json")).json(); }
  catch { M = await (await fetch("manifest.json")).json(); }
  const range = M.first_date && M.last_date
    ? `${new Intl.DateTimeFormat("fa-IR", {year: "numeric", month: "long"}).format(new Date(M.first_date))} تا ${new Intl.DateTimeFormat("fa-IR", {year: "numeric", month: "long"}).format(new Date(M.last_date))}` : "";
  $("stats").innerHTML = [
    [faNum(M.total_messages), "پیام در سه گروه", range],
    [faNum(M.total_entries), "ورودی آرشیو", "پس از حذف تکرار و ادغام آلبوم‌ها"],
    [faNum(M.total_photos), "عکس و چارت", ""],
    [faNum(M.authors_count || M.authors?.length || 0), "نویسنده", ""],
  ].map(([v, l, sub]) => `<div class="stat"><b>${esc(v)}</b><span>${l}</span>${sub ? `<small>${esc(sub)}</small>` : ""}</div>`).join("");
  document.querySelectorAll("[data-count-for]").forEach((el) => {
    const g = el.dataset.countFor;
    const n = g ? (M.groups || {})[g] : M.total_entries;
    el.textContent = n ? faNum(n) : "";
    if (!n) el.remove();
  });

  setupAuthorCombo();
  setupTopicCombo();
  $("year").innerHTML = '<option value="">همه سال‌ها (میلادی)</option>' + M.years.map((y) =>
    `<option value="${y.year}">سال ${Number(y.year).toLocaleString("fa-IR", {useGrouping: false})} میلادی — ${faNum(y.count)} پیام</option>`).join("");

  const p = new URLSearchParams(location.hash.slice(1));
  await applyHashState(p);
  await applyFilters(false);
  const msgParam = p.get("msg") || "";
  if (msgParam.includes(":")) { const i = await idxByKey(msgParam); if (i >= 0) gotoEntry(i); }
  else { const msgIdx = parseInt(msgParam, 10);
    if (Number.isFinite(msgIdx) && msgIdx >= 0) gotoEntry(msgIdx); }
}

function syncControls() {
  $("view-list").classList.toggle("active", view === "list");
  $("view-grid").classList.toggle("active", view === "grid");
  $("view-list").setAttribute("aria-pressed", String(view === "list"));
  $("view-grid").setAttribute("aria-pressed", String(view === "grid"));
  document.querySelectorAll(".group-tabs button").forEach((x) =>
    x.setAttribute("aria-pressed", String(x.classList.contains("active"))));
  $("sort").textContent = sortDesc ? "جدید ← قدیمی" : "قدیمی ← جدید";
  $("q-clear").hidden = !$("q").value;
  const kbd = document.querySelector(".search-kbd");
  if (kbd) kbd.hidden = !!$("q").value;
}

let debounce;
$("q").addEventListener("input", () => {
  if ($("q").value.length > 200) $("q").value = $("q").value.slice(0, 200);
  syncControls();
  clearTimeout(debounce);
  debounce = setTimeout(() => applyFilters(), 220);
});
$("q-clear").addEventListener("click", () => { $("q").value = ""; syncControls(); applyFilters(); });
$("year").addEventListener("change", () => applyFilters());
$("only-photos").addEventListener("change", () => applyFilters());
$("sort").addEventListener("click", () => { sortDesc = !sortDesc; page = 1; syncControls(); updateHash(); render(true); });
$("view-list").addEventListener("click", () => { view = "list"; syncControls(); applyFilters(); });
$("view-grid").addEventListener("click", () => { view = "grid"; syncControls(); applyFilters(); });
function syncFilterSpacer() {
  /* The open panel expands in flow (pushing the top pager and list
     down, never covering them) and the toggle handler compensates
     scrollY by the exact height delta, so the reading position does
     not move. No spacer margin, no internal panel scroll: the page
     keeps scrolling normally while filters are open. The height var
     lets CSS stick the bar with its bottom edge in view. */
  const wrap = document.querySelector(".wrap"), bar = $("toolbar");
  if (wrap) wrap.style.marginTop = "";
  if (bar) bar.style.setProperty("--toolbar-h", bar.offsetHeight + "px");
}
let filterAnchor = null;
$("filters-toggle")?.addEventListener("click", (ev) => {
  const bar = $("toolbar");
  const beforeH = bar.offsetHeight, beforeY = window.scrollY;
  const wasOpen = bar.classList.contains("filters-open");
  // Anchor = first reading item visible below the bar. Opening the
  // panel must neither cover it nor shove it ~310px: it stays where
  // it was, or moves down only enough to sit below the open panel.
  let anchor = null, anchorTop = null;
  if (!wasOpen && beforeY > 420) {
    const barBottom = bar.getBoundingClientRect().bottom;
    anchor = [...document.querySelectorAll("#list .card, #grid figure")]
      .find((el) => { const r = el.getBoundingClientRect();
        return r.bottom > barBottom && r.top < innerHeight; }) || null;
    if (anchor) anchorTop = anchor.getBoundingClientRect().top;
  }
  const open = bar.classList.toggle("filters-open");
  syncFilterSpacer();
  const delta = bar.offsetHeight - beforeH;
  const jump = (top) => {
    programmaticScrollUntil = Date.now() + 300;
    programmaticTarget = Math.max(0, top);
    window.scrollTo({top: programmaticTarget, behavior: "auto"});
  };
  if (open && anchor && delta) {
    filterAnchor = { el: anchor, top: anchorTop };
    const panelBottom = bar.getBoundingClientRect().bottom;
    const desired = Math.max(anchorTop, panelBottom + 12);
    // Expansion pushed the anchor down by delta in the document;
    // scroll only the excess so it lands at `desired`, uncovered.
    jump(beforeY + (anchorTop + delta) - desired);
  } else if (!open && filterAnchor?.el?.isConnected && delta) {
    const nowTop = filterAnchor.el.getBoundingClientRect().top;
    jump(beforeY + nowTop - filterAnchor.top); // back to the exact spot
    filterAnchor = null;
  } else if (delta && beforeY > 420) {
    filterAnchor = null;
    jump(beforeY + delta);
  }
  ev.currentTarget.setAttribute("aria-expanded", String(open));
  ev.currentTarget.textContent = open ? "بستن فیلترها ▴" : "فیلترها ▾";
  if (open) requestAnimationFrame(() => requestAnimationFrame(syncFilterSpacer));
});
$("active-filters")?.addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-clear]");
  if (b) clearFilter(b.dataset.clear);
});
$("empty-clear")?.addEventListener("click", () => clearFilter("all"));
document.addEventListener("click", (ev) => {
  if (ev.target.id === "retry-load") applyFilters(false);
});
document.querySelectorAll(".group-tabs button").forEach((b) =>
  b.addEventListener("click", () => {
    groupFilter = b.dataset.group;
    document.querySelectorAll(".group-tabs button").forEach((x) =>
      x.classList.toggle("active", x === b));
    applyFilters();
  }));
for (const nav of [$("pager-top"), $("pager")]) {
  if (!nav) continue;
  nav.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && ev.target.id.startsWith("page-jump-")) {
      ev.preventDefault(); nav.querySelector("[data-page-go]")?.click();
    }
  });
  nav.addEventListener("click", (ev) => {
    if (ev.target.closest("[data-page-go]")) {
      const v = parseInt(nav.querySelector(".pager-jump input")?.value, 10);
      if (v >= 1) goToPage(v, {focusNav: nav});
      return;
    }
    const b = ev.target.closest("[data-page]");
    if (!b || b.disabled) return;
    goToPage(parseInt(b.dataset.page, 10), {focusNav: nav});
  });
}
// Browser back/forward between pushed page entries: restore the
// page, its filters and the scroll position left there.
addEventListener("popstate", async (ev) => {
  if (!M || !ev.state || typeof ev.state.page !== "number") return;
  saveScrollPosition(true);
  await applyHashState(new URLSearchParams(location.hash.slice(1)));
  await applyFilters(false);
  const saved = scrollPositions.get(pageStateKey());
  if (saved) {
    restoreScrollPosition(saved.y);
    $("toolbar")?.classList.toggle("header-hidden",
      !!saved.headerHidden && saved.y > 420);
  } else {
    scrollToPosition(0, true);
    $("toolbar")?.classList.remove("header-hidden", "compact");
  }
});
function showRelated() {
  const code = $("topic").value;
  const bar = $("related-topics");
  const rel = (M.topic_graph?.relations || {})[code] || [];
  if (!code || !rel.length) { bar.hidden = true; bar.innerHTML = ""; return; }
  const labels = M.topic_graph.labels || {};
  bar.hidden = false;
  bar.innerHTML = `<span>قطعه‌های مرتبط پازل:</span>` + rel.map((r) =>
    `<button type="button" class="topic-chip" data-topic="${esc(r.topic)}" title="${esc(r.why)}">${esc(cleanLabel(labels[r.topic] || r.topic))}</button>`).join("");
}
document.addEventListener("click", async (ev) => {
  const exp = ev.target.closest(".expand-text");
  if (exp) {
    const t = exp.previousElementSibling;
    const open = t.classList.toggle("clamped") === false;
    exp.textContent = open ? "بستن متن" : "ادامه متن…";
    exp.setAttribute("aria-expanded", String(open));
    return;
  }
  const chip = ev.target.closest("[data-topic]");
  if (chip) { const t = (M.topics || []).find((x) => x.code === chip.dataset.topic);
    setTopic(chip.dataset.topic, t ? cleanLabel(t.label) : chip.dataset.topic);
    showRelated(); applyFilters(); return; }
  const img = ev.target.closest("img[data-lb]");
  if (img) { openLb(img.getAttribute("src"), +img.dataset.lb); return; }
  const rb = ev.target.closest("[data-reply]");
  if (rb) {
    const body = rb.parentElement.querySelector(".reply-body");
    if (!body.hidden) { body.hidden = true; rb.setAttribute("aria-expanded", "false"); return; }
    const target = await entryAt(parseInt(rb.dataset.reply, 10));
    body.innerHTML = `<b>${esc(target.author)}</b> — ${esc((target.text || "📷 عکس").slice(0, 400))}` +
      (target.photos.length ? `<br><img loading="lazy" decoding="async" src="${esc(target.photos[0])}" style="max-width:260px;border-radius:8px;margin-top:6px" alt="${altText(target)}">` : "") +
      ` <a href="${esc(target.link || "#")}" target="_blank" rel="noopener">در تلگرام ↗</a>`;
    body.hidden = false; rb.setAttribute("aria-expanded", "true");
  }
});
$("lightbox").addEventListener("click", (ev) => {
  if (ev.target.closest(".lb-more")) {
    const it = lbItems[lbPos];
    ev.target.previousElementSibling.textContent = it.entry.text;
    ev.target.remove(); return;
  }
  if (ev.target.id === "lightbox" || ev.target.closest(".lb-close")) closeLb();
  else if (ev.target.closest(".lb-prev")) stepLb(-1);
  else if (ev.target.closest(".lb-next")) stepLb(1);
});
(() => {
  let tx = null;
  const lb = $("lightbox");
  lb.addEventListener("touchstart", (e) => { tx = e.changedTouches[0].clientX; }, {passive: true});
  lb.addEventListener("touchend", (e) => {
    if (tx === null || window.__annoOn || (window.__lbZoom || 1) > 1) { tx = null; return; }
    const dx = e.changedTouches[0].clientX - tx; tx = null;
    if (Math.abs(dx) > 60) stepLb(dx > 0 ? -1 : 1);
  }, {passive: true});
})();
document.addEventListener("keydown", (ev) => {
  if (ev.key === "/" && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) {
    ev.preventDefault(); $("q").focus(); return;
  }
  if ($("lightbox").hidden) return;
  if (ev.key === "Tab") {
    const f = [...$("lightbox").querySelectorAll("button,a[href],input,select")]
      .filter((el) => !el.disabled && el.offsetParent !== null);
    if (f.length) {
      const first = f[0], last = f[f.length - 1];
      if (ev.shiftKey && document.activeElement === first) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && document.activeElement === last) { ev.preventDefault(); first.focus(); }
    }
    return;
  }
  if (ev.key === "Escape") closeLb();
  // Arrow keys belong to form controls inside the lightbox (e.g. the
  // annotation width slider) when one has focus — don't navigate photos.
  const formFocus = document.activeElement?.closest?.("input,select,textarea,[contenteditable]")
    && $("lightbox").contains(document.activeElement);
  if (formFocus) return;
  if (window.__annoOn && window.__annoSelected) return; // arrows nudge the selection
  if (ev.key === "ArrowLeft") stepLb(1);   // RTL: left = next
  if (ev.key === "ArrowRight") stepLb(-1);
});

async function gotoEntry(idx) {
  clearFilterSilent();
  view = "list"; sortDesc = false;
  page = Math.floor(idx / PAGE) + 1;
  syncControls(); updateHash(); renderActiveFilters();
  results = null; ++renderSeq;
  await render(false);
  const card = document.querySelector(`#list .card[data-idx="${idx}"]`);
  if (card) {
    card.classList.add("in", "flash");
    card.scrollIntoView({behavior: "smooth", block: "center"});
    setTimeout(() => card.classList.remove("flash"), 2600);
  }
  return !!card;
}
function clearFilterSilent() {
  $("q").value = ""; setAuthor("", ""); setTopic("", "");
  $("year").value = ""; $("only-photos").checked = false; groupFilter = "";
  document.querySelectorAll(".group-tabs button").forEach((x) =>
    x.classList.toggle("active", x.dataset.group === ""));
  showRelated();
  if ($("study-filter") && $("study-filter").value) {
    $("study-filter").value = "";
    window.__studyFilterValue = ""; window.__featureFilterActive = false;
  }
}
async function idxByKey(key) {
  try { const idx = await loadSearch();
    const row = idx.find((r) => r[7] === key); return row ? row[0] : -1;
  } catch { return -1; }
}
window.ArchiveAPI = { entryAt, entriesAt, manifest: () => M, gotoEntry, clearFilter, idxByKey,
  lb: () => ({ items: lbItems, pos: lbPos }), stepLb, openLb,
  applyFilters, faNum, esc,
  setTopic: (code, label) => { setTopic(code, label); showRelated(); applyFilters(); } };
init().catch((e) => {
  $("skeleton")?.remove();
  $("result-info").innerHTML = "خطا در بارگذاری آرشیو. <button type=\"button\" class=\"tool-btn\" onclick=\"location.reload()\">تلاش دوباره</button>";
});
(() => {
  const b = $("to-top"); if (!b) return;
  addEventListener("scroll", () => {
    b.hidden = scrollY < 900 || !$("lightbox").hidden;
  }, {passive: true});
  addEventListener("resize", () => syncFilterSpacer(), {passive: true});
  b.addEventListener("click", () => scrollTo({top: 0, behavior: "smooth"}));
})();

/* ---- modern redesign effects (2026-12-23): reveal, spotlight, parallax.
   Pure decoration; no data/filter logic touched. ---- */
(() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fine = matchMedia("(pointer: fine)").matches;
  const reveal = reduced || !("IntersectionObserver" in window) ? null
    : new IntersectionObserver((es) => es.forEach((e) => {
        if (e.isIntersecting) { e.target.classList.add("in"); reveal.unobserve(e.target); }
      }), {rootMargin: "0px 0px -6% 0px", threshold: 0.04});
  const watch = (root) => root.querySelectorAll(".card:not(.in)").forEach((c) => {
    if (reveal) reveal.observe(c); else c.classList.add("in");
  });
  watch(document);
  new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => {
    if (n.nodeType === 1) watch(n.parentNode || document);
  }))).observe($("list"), {childList: true});
  // safety: never leave a card invisible
  setInterval(() => document.querySelectorAll(".card:not(.in)").forEach((c) => {
    const r = c.getBoundingClientRect();
    if (r.top < innerHeight) c.classList.add("in");
  }), 1200);
  if (!fine || reduced) return;
  document.addEventListener("pointermove", (ev) => {
    const hero = $("hero-inner");
    if (hero && scrollY < 700) {
      const x = (ev.clientX / innerWidth - .5), y = (ev.clientY / innerHeight - .5);
      hero.style.transform = `rotateY(${x * 2.5}deg) rotateX(${-y * 2}deg) translateZ(0)`;
    }
  }, {passive: true});
})();

// Collapse the sticky toolbar to a slim row once the user scrolls
// past the hero, then hide it entirely while scrolling down so the
// messages get the full viewport; it returns on scroll up or at the
// top (Ali, 2026-12-23: «وقتی اسکرول می‌کنم هدر بره دیده نشه»).
// Hiding is transform-only: the sticky bar keeps its layout space,
// so the content never jumps.
(() => {
  const bar = document.getElementById("toolbar");
  if (!bar) return;
  let ticking = false;
  let lastY = window.scrollY;
  let travel = 0; // accumulated px in the current scroll direction
  const show = () => bar.classList.remove("header-hidden");
  const update = () => {
    const y = window.scrollY;
    const was = bar.classList.contains("compact");
    bar.classList.toggle("compact", y > 420 || bar.classList.contains("filters-open"));
    syncFilterSpacer();
    if (!was && bar.classList.contains("compact"))
      bar.querySelector(".group-tabs button.active")
        ?.scrollIntoView({block: "nearest", inline: "center"});

    const dy = y - lastY;
    lastY = y;
    // Direction changes restart the accumulator, so small jitter or a
    // rubber-band bounce never flips the header.
    if ((dy > 0 && travel < 0) || (dy < 0 && travel > 0)) travel = 0;
    travel += dy;

    // Only the open filter panel (or the lightbox) pins the header.
    // Focus inside it must not: a focused search box kept the whole
    // toolbar on screen in the real browser, and the sticky bar's
    // offsetTop grows with scroll, so it can never gate hiding.
    const pinned = bar.classList.contains("filters-open")
      || !$("lightbox")?.hidden;
    if (pinned || y <= 420) {
      show();
      travel = 0;
    } else if (travel >= 10) {
      bar.classList.add("header-hidden");
      travel = 0;
    } else if (travel <= -10) {
      show();
      travel = 0;
    }
    ticking = false;
  };
  addEventListener("scroll", () => {
    if (!ticking) { ticking = true; requestAnimationFrame(update); }
  }, {passive: true});
  // Keyboard/programmatic focus (e.g. the "/" search shortcut) always
  // brings the header back before the user interacts with it.
  bar.addEventListener("focusin", () => { show(); travel = 0; });
  update();
})();
