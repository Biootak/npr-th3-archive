#!/usr/bin/env python3
"""Convert archive photos to ONE modern derivative per photo for publishing.

Originals are never modified; they stay as the master copy on the server.
Only the derivatives directory is published (Cloudflare Pages, 20k file
limit, so exactly one file per unique photo — no format pairs, no
separate thumbnails; the UI lazy-loads the same derivative via CSS).

Resumable: existing non-empty derivatives are skipped, so re-running
after new photos arrive only converts the new ones. Parallel via a
process pool. Writes audit.json in the output dir with counts/sizes.

Usage:
    python3 optimize_photos.py --src data/photos --dst data/photos-avif
    python3 optimize_photos.py --src data-questions/photos \
        --dst data-questions/photos-avif
"""
import argparse
import json
import os
import subprocess
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

# Chosen by benchmark on 48 real archive photos (2026-12-23): WebP q75
# method 6 beat AVIF (SVT-AV1 and libaom) on size-at-quality for these
# chart screenshots (avg 48.9KB, -60.5%, SSIM avg 0.9665 / min 0.9352,
# PSNR 39.1dB, 0.13s/photo) and encodes ~6-12x faster. Quality floor:
# avg SSIM >= 0.965 and min SSIM >= 0.93 so small chart text survives;
# WebP q70 failed the min-SSIM floor, AVIF settings failed both.
DEFAULTS = {"format": "webp", "crf": 32, "preset": 6, "quality": 75,
            "max_dim": 1600}


def convert_one(job):
    src, dst, fmt, crf, preset, quality, max_dim = job
    src, dst = Path(src), Path(dst)
    if dst.exists() and dst.stat().st_size > 0:
        return ("skip", src.name, src.stat().st_size, dst.stat().st_size)
    tmp = dst.with_suffix(dst.suffix + ".tmp")
    try:
        if fmt == "avif":
            # pad to even dims (yuv420 requirement), cap longest side
            vf = (f"scale='min({max_dim},iw)':-2,"
                  "pad=ceil(iw/2)*2:ceil(ih/2)*2")
            subprocess.run(
                ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                 "-i", str(src), "-vf", vf, "-frames:v", "1",
                 "-c:v", "libsvtav1", "-crf", str(crf),
                 "-preset", str(preset), "-pix_fmt", "yuv420p",
                 "-f", "avif", str(tmp)],
                check=True, capture_output=True, text=True)
        else:  # webp via PIL
            from PIL import Image
            with Image.open(src) as im:
                im = im.convert("RGB")
                if max(im.size) > max_dim:
                    im.thumbnail((max_dim, max_dim), Image.LANCZOS)
                im.save(tmp, "WEBP", quality=quality, method=6)
        if not tmp.exists() or tmp.stat().st_size == 0:
            raise RuntimeError("empty output")
        os.replace(tmp, dst)
        return ("done", src.name, src.stat().st_size, dst.stat().st_size)
    except Exception as e:  # noqa: BLE001 - report per-file, keep going
        tmp.unlink(missing_ok=True)
        return ("fail", src.name, src.stat().st_size, str(e)[:200])


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--src", required=True, help="originals dir (read-only)")
    ap.add_argument("--dst", required=True, help="derivatives output dir")
    ap.add_argument("--format", choices=["avif", "webp"],
                    default=DEFAULTS["format"])
    ap.add_argument("--crf", type=int, default=DEFAULTS["crf"],
                    help="AVIF CRF (lower=better quality)")
    ap.add_argument("--preset", type=int, default=DEFAULTS["preset"],
                    help="SVT-AV1 preset 0-13 (lower=slower/smaller)")
    ap.add_argument("--quality", type=int, default=DEFAULTS["quality"],
                    help="WebP quality")
    ap.add_argument("--max-dim", type=int, default=DEFAULTS["max_dim"],
                    help="cap longest side in px (originals are <=~1600)")
    ap.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    args = ap.parse_args()

    src_dir, dst_dir = Path(args.src), Path(args.dst)
    if not src_dir.is_dir():
        print(f"src not found: {src_dir}", file=sys.stderr)
        return 2
    if src_dir.resolve() == dst_dir.resolve():
        print("dst must differ from src (originals are never modified)",
              file=sys.stderr)
        return 2
    dst_dir.mkdir(parents=True, exist_ok=True)
    ext = ".avif" if args.format == "avif" else ".webp"
    photos = sorted(p for p in src_dir.iterdir()
                    if p.suffix.lower() in (".jpg", ".jpeg", ".png"))
    jobs = [(str(p), str(dst_dir / (p.stem + ext)), args.format, args.crf,
             args.preset, args.quality, args.max_dim) for p in photos]
    print(f"{len(jobs)} photos -> {dst_dir} "
          f"({args.format} crf={args.crf} preset={args.preset} "
          f"q={args.quality} max_dim={args.max_dim} jobs={args.jobs})")

    counts = {"done": 0, "skip": 0, "fail": 0}
    orig_bytes = out_bytes = 0
    failures = []
    t0 = time.time()
    with ProcessPoolExecutor(max_workers=args.jobs) as pool:
        futures = [pool.submit(convert_one, j) for j in jobs]
        for i, fut in enumerate(as_completed(futures), 1):
            status, name, orig, out = fut.result()
            counts[status] += 1
            orig_bytes += orig
            if status == "fail":
                failures.append({"file": name, "error": out})
            else:
                out_bytes += out
            if i % 500 == 0:
                print(f"  {i}/{len(jobs)} done={counts['done']} "
                      f"skip={counts['skip']} fail={counts['fail']}",
                      flush=True)
    elapsed = time.time() - t0
    audit = {
        "src": str(src_dir), "dst": str(dst_dir), "format": args.format,
        "crf": args.crf, "preset": args.preset, "quality": args.quality,
        "max_dim": args.max_dim, "photos": len(jobs), **counts,
        "original_bytes": orig_bytes, "derivative_bytes": out_bytes,
        "saving_pct": round(100 * (1 - out_bytes / orig_bytes), 1)
        if orig_bytes else 0,
        "avg_derivative_kb": round(out_bytes / max(1, len(jobs)) / 1024, 1),
        "elapsed_s": round(elapsed, 1), "failures": failures[:50],
    }
    (dst_dir / "audit.json").write_text(
        json.dumps(audit, ensure_ascii=False, indent=2), encoding="utf-8")
    print("AUDIT " + json.dumps({k: v for k, v in audit.items()
                                 if k != "failures"}, ensure_ascii=False))
    return 1 if counts["fail"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
