"use strict";
const $ = (id) => document.getElementById(id);
const faNum = (n) => Number(n).toLocaleString("fa-IR");
const PAGE = 40, GRID_PAGE = 60;

let M = null;                 // manifest
const shardCache = new Map(); // shard no -> entries[]
let searchIndex = null;       // [[idx, authorKey, year, hasPhoto, normText], ...]
let searchPromise = null;
let results = null;           // null = all entries in order; else entry indices (asc)
let page = 1, sortDesc = false, view = "list";
let lbItems = [], lbPos = 0;

const NORM_MAP = {"ي":"ی","ك":"ک","ة":"ه","ؤ":"و","إ":"ا","أ":"ا","‌":" ",
  "٠":"0","١":"1","٢":"2","٣":"3","٤":"4","٥":"5","٦":"6","٧":"7","٨":"8","٩":"9",
  "۰":"0","۱":"1","۲":"2","۳":"3","۴":"4","۵":"5","۶":"6","۷":"7","۸":"8","۹":"9"};
const normalize = (s) => (s || "").replace(/[يكؤةإأ‌٠-٩۰-۹]/g, (c) => NORM_MAP[c] || c)
  .replace(/[ً-ٰٟ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const esc = (s) => (s || "").replace(/[&<>"']/g,
  (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const fa = new Intl.DateTimeFormat("fa-IR", {dateStyle: "full", timeStyle: "short"}).format(d);
  const en = new Intl.DateTimeFormat("en-GB", {dateStyle: "medium", timeStyle: "short"}).format(d);
  return `${esc(fa)}<small dir="ltr">${esc(en)}</small>`;
}

async function loadShard(n) {
  if (!shardCache.has(n)) {
    const r = await fetch(M.shards[n].file);
    shardCache.set(n, await r.json());
  }
  return shardCache.get(n);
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
    searchPromise = Promise.all(M.search_shards.map((s) =>
      fetch(s.file).then((r) => r.json())))
      .then((parts) => { searchIndex = parts.flat(); return searchIndex; })
      .finally(() => { $("loading").hidden = true; });
  }
  return searchPromise;
}

function currentFilters() {
  return { q: $("q").value.trim(), author: $("author").value,
           year: $("year").value, photos: $("only-photos").checked };
}
const hasFilters = (f) => f.q || f.author || f.year || f.photos;

async function applyFilters(resetPage = true) {
  const f = currentFilters();
  if (resetPage) page = 1;
  if (!hasFilters(f) && view === "list") {
    results = null;
  } else {
    const idx = await loadSearch();
    const terms = normalize(f.q).split(" ").filter(Boolean);
    results = [];
    for (const [i, akey, year, hasPhoto, text] of idx) {
      if (f.author && akey !== f.author) continue;
      if (f.year && year !== f.year) continue;
      if ((f.photos || view === "grid") && !hasPhoto) continue;
      if (terms.length && !terms.every((t) => text.includes(t))) continue;
      results.push(i);
    }
  }
  updateHash();
  render();
}

function orderedResults() {
  const total = M.total_entries;
  let arr = results === null
    ? Array.from({length: total}, (_, i) => i) : results;
  return sortDesc ? [...arr].reverse() : arr;
}

function textHtml(text, q) {
  let html = esc(text).replace(/(https?:\/\/[^\s<]+)/g,
    '<a href="$1" target="_blank" rel="noopener" dir="ltr">$1</a>');
  for (const term of (q || "").split(/\s+/).filter((t) => t.length > 1)) {
    const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    html = html.replace(re, (m) => `<mark>${m}</mark>`);
  }
  return html;
}

const MEDIA_FA = {
  MessageMediaDocument: "📎 فایل پیوست", MessageMediaWebPage: "🔗 لینک",
  MessageMediaPoll: "📊 نظرسنجی", MessageMediaGeo: "📍 موقعیت",
  MessageMediaContact: "👤 مخاطب", MessageMediaDice: "🎲",
  MessageMediaStory: "⭕ استوری", MessageMediaGiveaway: "🎁",
};

function altText(e) {
  const date = e.date ? new Intl.DateTimeFormat("fa-IR").format(new Date(e.date)) : "";
  const cap = (e.text || "").replace(/\s+/g, " ").trim().slice(0, 160);
  return esc(`عکس چارت از ${e.author}${date ? "، " + date : ""}${cap ? " — " + cap : ""}`);
}

function cardHtml(e, idx, q) {
  const initial = esc([...(e.author || "؟")].find((c) => /[\p{L}\p{N}]/u.test(c)) || "؟");
  let hue = 0; for (const c of (e.author || "")) hue = (hue * 31 + c.codePointAt(0)) % 360;
  const photos = e.photos.length
    ? `<div class="photos${e.photos.length === 1 ? " single" : ""}">` +
      e.photos.map((p) =>
        `<img loading="lazy" src="${esc(p)}" alt="${altText(e)}" data-lb="${idx}">`).join("") +
      "</div>" : "";
  const media = !e.photos.length && e.media_kind
    ? `<span class="media-note">${MEDIA_FA[e.media_kind] || "پیوست رسانه‌ای"}</span>` : "";
  const replyIdx = e.reply_to != null ? M.reply_targets[String(e.reply_to)] : undefined;
  const reply = replyIdx !== undefined
    ? `<div class="reply-box"><button type="button" data-reply="${replyIdx}">↩ در پاسخ به یک پیام دیگر — نمایش</button><div class="reply-body" hidden></div></div>`
    : "";
  return `<article class="card" id="msg-${e.id}">
    <div class="card-head">
      <div class="avatar" style="background:linear-gradient(135deg,hsl(${hue} 72% 52%),hsl(${(hue + 45) % 360} 78% 38%))">${initial}</div>
      <div><div class="author">${esc(e.author)}</div>
      ${e.username ? `<div class="username" dir="ltr">@${esc(e.username)}</div>` : ""}</div>
      <div class="date">${fmtDate(e.date)}</div>
    </div>
    ${e.text ? `<div class="text">${textHtml(e.text, q)}</div>` : ""}
    ${photos}${media}${reply}
    <div class="card-foot">
      <a href="${esc(e.link || "#")}" target="_blank" rel="noopener">مشاهده در تلگرام ↗</a>
      <span>پیام ${faNum(e.id)}${e.ids.length > 1 ? ` تا ${faNum(e.ids[e.ids.length - 1])} (آلبوم)` : ""}</span>
      ${e.views ? `<span>👁 ${faNum(e.views)}</span>` : ""}
    </div></article>`;
}

async function render() {
  const all = orderedResults();
  const per = view === "grid" ? GRID_PAGE : PAGE;
  const pages = Math.max(1, Math.ceil(all.length / per));
  page = Math.min(page, pages);
  const slice = all.slice((page - 1) * per, page * per);
  const entries = await entriesAt(slice);
  const q = $("q").value.trim();

  $("result-info").textContent = all.length
    ? `${faNum(all.length)} ${view === "grid" ? "پیام عکس‌دار" : "پیام"} — صفحه ${faNum(page)} از ${faNum(pages)}`
    : "نتیجه‌ای نیست";
  $("empty").hidden = all.length > 0;
  $("list").hidden = view !== "list";
  $("grid").hidden = view !== "grid";

  lbItems = [];
  entries.forEach((e, i) => e.photos.forEach((p) =>
    lbItems.push({src: p, entry: e, idx: slice[i]})));

  if (view === "list") {
    $("list").innerHTML = entries.map((e, i) => cardHtml(e, slice[i], q)).join("");
  } else {
    $("grid").innerHTML = entries.map((e, i) =>
      e.photos.map((p) => `<figure><img loading="lazy" src="${esc(p)}" alt="${altText(e)}" data-lb="${slice[i]}">
        <figcaption>${esc(e.author)} — ${esc(new Intl.DateTimeFormat("fa-IR").format(new Date(e.date)))}</figcaption></figure>`).join("")
    ).join("");
  }
  renderPager(pages);
  window.scrollTo({top: $("toolbar").offsetTop, behavior: "smooth"});
}

function renderPager(pages) {
  const nums = new Set([1, 2, pages - 1, pages, page - 2, page - 1, page, page + 1, page + 2]);
  let html = `<button ${page <= 1 ? "disabled" : ""} data-page="${page - 1}">قبلی</button>`;
  let last = 0;
  for (const n of [...nums].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b)) {
    if (n - last > 1) html += "<span>…</span>";
    html += `<button data-page="${n}" class="${n === page ? "active" : ""}">${faNum(n)}</button>`;
    last = n;
  }
  html += `<button ${page >= pages ? "disabled" : ""} data-page="${page + 1}">بعدی</button>`;
  $("pager").innerHTML = pages > 1 ? html : "";
}

// Lightbox
function openLb(src) {
  lbPos = Math.max(0, lbItems.findIndex((it) => it.src === src));
  showLb();
  $("lightbox").hidden = false;
}
function showLb() {
  const it = lbItems[lbPos];
  if (!it) return;
  $("lb-img").src = it.src;
  $("lb-img").alt = altText(it.entry);
  $("lb-cap").innerHTML =
    `${esc(it.entry.author)} — ${esc(new Intl.DateTimeFormat("fa-IR", {dateStyle: "long"}).format(new Date(it.entry.date)))}` +
    (it.entry.text ? `<br>${esc(it.entry.text.slice(0, 240))}` : "") +
    ` <a href="${esc(it.entry.link || "#")}" target="_blank" rel="noopener">در تلگرام ↗</a>` +
    ` <span dir="ltr">(${lbPos + 1}/${lbItems.length})</span>`;
}
const stepLb = (d) => { lbPos = (lbPos + d + lbItems.length) % lbItems.length; showLb(); };

function updateHash() {
  const f = currentFilters();
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.author) p.set("author", f.author);
  if (f.year) p.set("year", f.year);
  if (f.photos) p.set("photos", "1");
  if (view === "grid") p.set("view", "grid");
  if (sortDesc) p.set("sort", "desc");
  if (page > 1) p.set("page", page);
  history.replaceState(null, "", p.toString() ? `#${p}` : location.pathname);
}

async function init() {
  M = await (await fetch("manifest.json")).json();
  const range = M.first_date && M.last_date
    ? `${new Intl.DateTimeFormat("fa-IR", {year: "numeric", month: "long"}).format(new Date(M.first_date))} تا ${new Intl.DateTimeFormat("fa-IR", {year: "numeric", month: "long"}).format(new Date(M.last_date))}` : "";
  $("stats").innerHTML = [
    [faNum(M.total_messages), "پیام", "💬"], [faNum(M.total_photos), "عکس و چارت", "🖼️"],
    [faNum(M.authors.length), "نویسنده", "👥"], [range, "بازه تاریخچه", "🗓️"],
  ].map(([v, l, ic]) => `<div class="stat"><div class="ic">${ic}</div><b>${esc(v)}</b><span>${l}</span></div>`).join("");

  $("author").innerHTML = '<option value="">همه نویسنده‌ها</option>' + M.authors.map((a) =>
    `<option value="${esc(a.key)}">${esc(a.name)}${a.username ? ` (@${esc(a.username)})` : ""} — ${faNum(a.count)}</option>`).join("");
  $("year").innerHTML = '<option value="">همه سال‌ها</option>' + M.years.map((y) =>
    `<option value="${y.year}">${faNum(y.year)} — ${faNum(y.count)} پیام</option>`).join("");

  const p = new URLSearchParams(location.hash.slice(1));
  $("q").value = p.get("q") || "";
  $("author").value = p.get("author") || "";
  $("year").value = p.get("year") || "";
  $("only-photos").checked = p.get("photos") === "1";
  view = p.get("view") === "grid" ? "grid" : "list";
  sortDesc = p.get("sort") === "desc";
  page = parseInt(p.get("page") || "1", 10) || 1;
  syncControls();
  await applyFilters(false);
}

function syncControls() {
  $("view-list").classList.toggle("active", view === "list");
  $("view-grid").classList.toggle("active", view === "grid");
  $("sort").textContent = sortDesc ? "جدید ← قدیمی" : "قدیمی ← جدید";
  $("q-clear").hidden = !$("q").value;
}

let debounce;
$("q").addEventListener("input", () => {
  syncControls();
  clearTimeout(debounce);
  debounce = setTimeout(() => applyFilters(), 350);
});
$("q-clear").addEventListener("click", () => { $("q").value = ""; syncControls(); applyFilters(); });
$("author").addEventListener("change", () => applyFilters());
$("year").addEventListener("change", () => applyFilters());
$("only-photos").addEventListener("change", () => applyFilters());
$("sort").addEventListener("click", () => { sortDesc = !sortDesc; page = 1; syncControls(); updateHash(); render(); });
$("view-list").addEventListener("click", () => { view = "list"; syncControls(); applyFilters(); });
$("view-grid").addEventListener("click", () => { view = "grid"; syncControls(); applyFilters(); });
$("pager").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-page]");
  if (!b || b.disabled) return;
  page = parseInt(b.dataset.page, 10);
  updateHash(); render();
});
document.addEventListener("click", async (ev) => {
  const img = ev.target.closest("img[data-lb]");
  if (img) { openLb(img.getAttribute("src")); return; }
  const rb = ev.target.closest("[data-reply]");
  if (rb) {
    const body = rb.parentElement.querySelector(".reply-body");
    if (!body.hidden) { body.hidden = true; return; }
    const target = await entryAt(parseInt(rb.dataset.reply, 10));
    body.innerHTML = `<b>${esc(target.author)}</b> — ${esc((target.text || "📷 عکس").slice(0, 400))}` +
      (target.photos.length ? `<br><img loading="lazy" src="${esc(target.photos[0])}" style="max-width:260px;border-radius:8px;margin-top:6px" alt="${altText(target)}">` : "") +
      ` <a href="${esc(target.link || "#")}" target="_blank" rel="noopener">در تلگرام ↗</a>`;
    body.hidden = false;
  }
});
$("lightbox").addEventListener("click", (ev) => {
  if (ev.target.id === "lightbox" || ev.target.closest(".lb-close")) $("lightbox").hidden = true;
  else if (ev.target.closest(".lb-prev")) stepLb(-1);
  else if (ev.target.closest(".lb-next")) stepLb(1);
});
document.addEventListener("keydown", (ev) => {
  if ($("lightbox").hidden) return;
  if (ev.key === "Escape") $("lightbox").hidden = true;
  if (ev.key === "ArrowLeft") stepLb(1);   // RTL: left = next
  if (ev.key === "ArrowRight") stepLb(-1);
});

init().catch((e) => { $("result-info").textContent = "خطا در بارگذاری آرشیو: " + e.message; });
