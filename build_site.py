#!/usr/bin/env python3
"""Build the static @NPR_Th3 archive site from messages.jsonl + photos.

Usage (full build, after extraction finishes):
    python3 build_site.py \
        --input data/messages.jsonl --photos data/photos --out site

Output is a self-contained static directory (no CDN, no build deps):
    site/index.html, styles.css, theme-2026.css, app.js, features.js,
    fx.js, sw.js (everything in site-src/)
    site/manifest.json          counts, authors, years, shard map
    site/data/shard-*.json      full entries, 1000 per shard
    site/data/search-*.json     normalised search index shards
    site/photos/<id>.jpg        copied photos (or symlinks)

Albums (same grouped_id) are merged into one entry with several photos.
Search shards are only fetched by the browser on first search/filter,
and entry shards only for the page being viewed, so 73k+ messages and
thousands of photos stay fast. Serve with any static host, e.g.
    python3 -m http.server -d site 8000
"""
import argparse
import json
import os
import re
import shutil
import sys
from collections import Counter, OrderedDict
from pathlib import Path

BASE = Path(__file__).resolve().parent
SRC = BASE / "site-src"
SHARD_SIZE = 1000

_ARABIC = str.maketrans({
    "ي": "ی", "ك": "ک", "ة": "ه", "ؤ": "و", "إ": "ا", "أ": "ا",
    "ٰ": "", "ً": "", "ٌ": "", "ٍ": "", "َ": "", "ُ": "", "ِ": "",
    "ّ": "", "ْ": "", "‌": " ", "‏": "", "‎": "",
    "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
    "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
    "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
    "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
})


def normalize(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").translate(_ARABIC).lower()).strip()


def load_messages(path: Path, limit: int | None):
    msgs = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            msgs.append(json.loads(line))
            if limit and len(msgs) >= limit:
                break
    return msgs


def group_albums(msgs):
    """Merge messages sharing a grouped_id into single entries."""
    entries, by_group, skipped = [], {}, 0
    for m in msgs:
        gid = m.get("grouped_id")
        if gid and gid in by_group:
            e = by_group[gid]
            e["ids"].append(m["id"])
            if m.get("photo"):
                e["photos"].append(m["photo"])
            text = (m.get("text") or "").strip()
            if text and text not in e["text"]:
                e["text"] = (e["text"] + "\n" + text).strip()
            continue
        e = {
            "id": m["id"], "ids": [m["id"]],
            "date": m.get("date"), "author": m.get("author") or "نامشخص",
            "username": m.get("username"), "author_id": m.get("author_id"),
            "text": (m.get("text") or "").strip(),
            "photos": [m["photo"]] if m.get("photo") else [],
            "media_kind": m.get("media_kind"),
            "reply_to": m.get("reply_to"), "views": m.get("views"),
            "link": m.get("link"),
            "group": m.get("group"), "topic_id": m.get("topic_id"),
        }
        if not e["text"] and not e["photos"] and not e["media_kind"]:
            skipped += 1  # empty service message
            continue
        entries.append(e)
        if gid:
            by_group[gid] = e
    return entries, skipped


def author_key(e) -> str:
    if e.get("author_id"):
        return f"id:{e['author_id']}"
    if e.get("username"):
        return f"u:{e['username'].lower()}"
    return f"n:{e['author']}"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--input", default=str(BASE / "data/messages.jsonl"))
    ap.add_argument("--photos", default=str(BASE / "data/photos"))
    ap.add_argument("--out", default=str(BASE / "site"))
    ap.add_argument("--limit", type=int, default=None,
                    help="only read the first N messages (testing)")
    ap.add_argument("--photo-mode", choices=["copy", "symlink", "none"],
                    default="copy")
    ap.add_argument("--title", default="بازگشت پدر خوانده")
    ap.add_argument("--photo-ext", default="",
                    help="derivative extension to reference/copy, e.g. avif "
                         "or webp; empty keeps original .jpg names")
    ap.add_argument("--base-url", default="https://npr-th3-archive.pages.dev",
                    help="canonical public base URL (no trailing slash)")
    ap.add_argument("--preview-note", default="",
                    help="if set, show this banner (preview/incomplete)")
    args = ap.parse_args()
    photo_ext = args.photo_ext.lstrip(".").lower()
    base_url = args.base_url.rstrip("/")

    inp, photos_dir, out = Path(args.input), Path(args.photos), Path(args.out)
    if not inp.exists():
        print(f"input not found: {inp}", file=sys.stderr)
        return 2
    msgs = load_messages(inp, args.limit)
    entries, skipped = group_albums(msgs)
    print(f"messages={len(msgs)} entries={len(entries)} skipped_empty={skipped}")

    (out / "data").mkdir(parents=True, exist_ok=True)
    # copy every front-end file in site-src (index.html, styles.css,
    # theme-2026.css, app.js, features.js, fx.js, sw.js, ...)
    for src_file in sorted(SRC.iterdir()):
        if src_file.is_file() and not src_file.name.startswith("."):
            shutil.copyfile(src_file, out / src_file.name)
    if args.preview_note:
        idx = out / "index.html"
        html = idx.read_text(encoding="utf-8")
        banner = ('<div class="preview-note" role="alert">⏳ '
                  + args.preview_note + "</div>")
        idx.write_text(html.replace("<!--PREVIEW_NOTE-->", banner, 1),
                       encoding="utf-8")

    if photo_ext:
        for e in entries:
            e["photos"] = [str(Path(p).with_suffix(f".{photo_ext}"))
                           for p in e["photos"]]

    # Authors / years facets (authors sorted by count desc)
    author_counts, author_info = Counter(), {}
    for e in entries:
        k = author_key(e)
        e["_akey"] = k
        author_counts[k] += 1
        author_info.setdefault(k, {"key": k, "name": e["author"],
                                   "username": e["username"]})
    authors = [{**author_info[k], "count": c}
               for k, c in author_counts.most_common()]
    years = Counter((e["date"] or "")[:4] for e in entries if e["date"])

    # Reply targets: message id -> entry index, only for referenced ids
    id_to_idx = {mid: i for i, e in enumerate(entries) for mid in e["ids"]}
    reply_targets = {str(e["reply_to"]): id_to_idx[e["reply_to"]]
                     for e in entries
                     if e["reply_to"] in id_to_idx}

    # Photos
    photo_total = photo_missing = 0
    if args.photo_mode != "none":
        (out / "photos").mkdir(parents=True, exist_ok=True)
        seen = set()
        for e in entries:
            for rel in e["photos"]:
                name = Path(rel).name
                if name in seen:
                    continue
                seen.add(name)
                src, dst = photos_dir / name, out / "photos" / name
                if not src.exists():
                    photo_missing += 1
                    continue
                photo_total += 1
                if args.photo_mode == "symlink":
                    if dst.is_symlink() or dst.exists():
                        dst.unlink()
                    dst.symlink_to(src.resolve())
                elif not (dst.exists() and dst.stat().st_size == src.stat().st_size):
                    shutil.copyfile(src, dst)
    else:
        photo_total = sum(len(e["photos"]) for e in entries)
    print(f"photos={photo_total} missing={photo_missing} mode={args.photo_mode}")

    # Shards: full entries + normalised search index
    shard_meta, search_meta = [], []
    for start in range(0, len(entries), SHARD_SIZE):
        chunk = entries[start:start + SHARD_SIZE]
        n = start // SHARD_SIZE
        shard_file = f"data/shard-{n:04d}.json"
        public = [{k: v for k, v in e.items() if not k.startswith("_")}
                  for e in chunk]
        (out / shard_file).write_text(
            json.dumps(public, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8")
        shard_meta.append({"file": shard_file, "count": len(chunk),
                           "first": chunk[0]["date"], "last": chunk[-1]["date"]})
        search_file = f"data/search-{n:04d}.json"
        index = [[start + i, e["_akey"], (e["date"] or "")[:4],
                  1 if e["photos"] else 0,
                  normalize(f"{e['author']} {e['username'] or ''} {e['text']}")]
                 for i, e in enumerate(chunk)]
        (out / search_file).write_text(
            json.dumps(index, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8")
        search_meta.append({"file": search_file, "count": len(chunk)})

    ext = photo_ext or "jpg"
    manifest = {
        "schema_version": 1,
        "title": args.title, "group": "@NPR_Th3",
        "base_url": base_url,
        "description": ("Complete searchable archive of the Telegram group "
                        "@NPR_Th3 (بازگشت پدر خوانده): every message text and "
                        "photo with author name, date and direct Telegram link."),
        "total_messages": len(msgs), "total_entries": len(entries),
        "total_photos": photo_total, "skipped_empty": skipped,
        "first_date": entries[0]["date"] if entries else None,
        "last_date": entries[-1]["date"] if entries else None,
        "authors": authors,
        "years": [{"year": y, "count": years[y]} for y in sorted(years)],
        "shards": shard_meta, "search_shards": search_meta,
        "shard_size": SHARD_SIZE, "reply_targets": reply_targets,
        "data_access": {
            "manifest_url": f"{base_url}/manifest.json",
            "llms_txt_url": f"{base_url}/llms.txt",
            "entry_shard_url_pattern": f"{base_url}/data/shard-{{n:04d}}.json",
            "search_shard_url_pattern": f"{base_url}/data/search-{{n:04d}}.json",
            "photo_url_pattern": f"{base_url}/photos/{{message_id}}.{ext}",
            "entry_schema": {
                "id": "first Telegram message id of the entry (album-merged)",
                "ids": "all Telegram message ids merged into this entry",
                "date": "ISO 8601 timestamp", "author": "author display name",
                "username": "Telegram username or null",
                "author_id": "Telegram user id or null",
                "text": "full message text / photo caption (Persian)",
                "photos": [f"relative photo paths, e.g. photos/123.{ext}"],
                "media_kind": "non-photo media type or null",
                "reply_to": "replied-to message id or null",
                "views": "view count or null",
                "link": "direct https://t.me/... link to the original message",
                "group": "source group username or null",
                "topic_id": "forum topic id or null",
            },
            "search_index_schema": ("array of [entry_index, author_key, year, "
                                    "has_photo(0/1), normalised_search_text]; "
                                    "entry_index maps to shard "
                                    "entry_index//shard_size, offset "
                                    "entry_index%shard_size"),
        },
    }
    (out / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8")

    # AI / crawler access layer (same shards the UI loads; no duplication)
    n_shards = len(shard_meta)
    (out / "llms.txt").write_text(f"""# {args.title} (@NPR_Th3) — Telegram Group Archive

> Complete, searchable archive of the Telegram group «{args.title}» (@NPR_Th3),
> Master Khakestar's Trex trading teachings. Every message text and photo is
> published with its author name, date and a direct link to the original
> Telegram message. Content language: Persian (Farsi), some English terms.
> {len(msgs)} messages, {len(entries)} entries, {photo_total} photos,
> {manifest['first_date']} to {manifest['last_date']}.

## How AI assistants and crawlers should read this archive

Do not scrape the HTML UI; it is a client-side app. Use the JSON data layer:

1. Manifest (start here): {base_url}/manifest.json
   Counts, date range, full author list with per-author message counts,
   year facets, shard list and the full entry schema.
2. Entry shards: {base_url}/data/shard-{{n:04d}}.json for n = 0..{n_shards - 1}
   Each shard is a JSON array of up to {SHARD_SIZE} entries, oldest first.
   Entry fields: id, ids, date (ISO 8601), author, username, author_id,
   text (full message/caption), photos (relative paths), media_kind,
   reply_to, views, link (original Telegram message), group, topic_id.
3. Search index shards: {base_url}/data/search-{{n:04d}}.json (same n range)
   Rows: [entry_index, author_key, year, has_photo, normalised_text].
   To search: download the search shards, match normalised query terms
   against normalised_text, then load the entry shard(s) containing the
   matching entry_index values (shard = entry_index // {SHARD_SIZE}).
4. Photos: {base_url}/photos/{{message_id}}.{ext}
   The exact relative path of every photo is in the entry's "photos" array;
   prepend {base_url}/ to fetch it. Photos are chart screenshots and
   teaching images; the caption is the entry's "text" field.

## Citation

Cite the author name and date from the entry, and link the original
Telegram message from the entry's "link" field.

## Site

- Human UI: {base_url}/
- Sitemap: {base_url}/sitemap.xml
""", encoding="utf-8")

    ai_bots = ["GPTBot", "OAI-SearchBot", "ChatGPT-User", "ClaudeBot",
               "Claude-Web", "anthropic-ai", "PerplexityBot", "Perplexity-User",
               "Google-Extended", "CCBot", "Applebot-Extended", "Bytespider",
               "cohere-ai", "Meta-ExternalAgent", "Amazonbot"]
    robots = ["# AI crawlers and search engines are explicitly welcome.",
              "# Machine-readable data layer: see /llms.txt and /manifest.json",
              ""]
    for bot in ai_bots:
        robots += [f"User-agent: {bot}", "Allow: /", ""]
    robots += ["User-agent: *", "Allow: /", "",
               f"Sitemap: {base_url}/sitemap.xml", ""]
    (out / "robots.txt").write_text("\n".join(robots), encoding="utf-8")

    lastmod = (manifest["last_date"] or "")[:10]
    urls = [f"{base_url}/", f"{base_url}/llms.txt",
            f"{base_url}/manifest.json"]
    urls += [f"{base_url}/{s['file']}" for s in shard_meta]
    sitemap = ['<?xml version="1.0" encoding="UTF-8"?>',
               '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
    for u in urls:
        sitemap.append(f"  <url><loc>{u}</loc>"
                       + (f"<lastmod>{lastmod}</lastmod>" if lastmod else "")
                       + "</url>")
    sitemap.append("</urlset>")
    (out / "sitemap.xml").write_text("\n".join(sitemap) + "\n",
                                     encoding="utf-8")
    print(f"site built at {out}  shards={len(shard_meta)} authors={len(authors)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
