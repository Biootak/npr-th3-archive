#!/usr/bin/env python3
"""Deploy a built site dir to Cloudflare Pages via direct-upload API.

The API token arrives on stdin (first line) and is never stored or printed.
Usage: echo "$TOKEN" | python3 deploy_token.py --site /tmp/preview-site
"""
import argparse
import base64
import hashlib
import json
import mimetypes
import sys
import urllib.request
from pathlib import Path

ACCOUNT = "b57efbbba34b738474c2e3fae5998011"
PROJECT = "npr-th3-archive"
API = "https://api.cloudflare.com/client/v4"
BATCH_RAW_BYTES = 8_000_000


def req(method, url, token, body=None, ctype="application/json"):
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    r = urllib.request.Request(url, data=data, method=method, headers={
        "Authorization": f"Bearer {token}", "Content-Type": ctype})
    with urllib.request.urlopen(r, timeout=300) as resp:
        return json.loads(resp.read())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--site", required=True)
    args = ap.parse_args()
    token = sys.stdin.readline().strip()
    if not token:
        print("token not received on stdin", file=sys.stderr)
        return 2
    site = Path(args.site)
    files = sorted(p for p in site.rglob("*") if p.is_file() and p.name != "audit.json")
    manifest, assets = {}, {}
    total = 0
    for p in files:
        rel = "/" + p.relative_to(site).as_posix()
        data = p.read_bytes()
        total += len(data)
        h = hashlib.sha256(data).hexdigest()[:32]
        manifest[rel] = h
        ctype = "image/webp" if p.suffix == ".webp" else (
            mimetypes.guess_type(p.name)[0] or "application/octet-stream")
        assets[h] = {"key": h, "value": base64.b64encode(data).decode(),
                     "metadata": {"contentType": ctype}, "base64": True,
                     "_raw": len(data)}
    print(f"{len(files)} files, {total/1e6:.1f} MB, {len(assets)} unique assets", flush=True)

    # verify token + get upload JWT
    v = req("GET", f"{API}/user/tokens/verify", token)
    print("token verify:", v.get("success"), (v.get("result") or {}).get("status"), flush=True)
    up = req("GET", f"{API}/accounts/{ACCOUNT}/pages/projects/{PROJECT}/upload-token", token)
    jwt = up["result"]["jwt"]

    hashes = list(assets)
    missing = []
    for i in range(0, len(hashes), 1000):
        m = req("POST", f"{API}/pages/assets/check-missing", jwt,
                {"hashes": hashes[i:i+1000]})
        missing += m.get("result") or []
    print(f"missing assets: {len(missing)}", flush=True)

    batches, cur, cur_bytes = [], [], 0
    for h in missing:
        a = assets[h]
        if cur and cur_bytes + a["_raw"] > BATCH_RAW_BYTES:
            batches.append(cur); cur, cur_bytes = [], 0
        cur.append({k: val for k, val in a.items() if not k.startswith("_")})
        cur_bytes += a["_raw"]
    if cur:
        batches.append(cur)
    for i, batch in enumerate(batches, 1):
        r = req("POST", f"{API}/pages/assets/upload", jwt, batch)
        if not r.get("success"):
            print("upload error", json.dumps(r)[:500], file=sys.stderr)
            return 1
        req("POST", f"{API}/pages/assets/upsert-hashes", jwt,
            {"hashes": [b["key"] for b in batch]})
        print(f"batch {i}/{len(batches)} ok", flush=True)

    boundary = "----biotakboundary7MA4YWxkTrZu0gW"
    body = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"manifest\"\r\n\r\n"
        f"{json.dumps(manifest)}\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"branch\"\r\n\r\n"
        f"main\r\n--{boundary}--\r\n").encode()
    d = req("POST", f"{API}/accounts/{ACCOUNT}/pages/projects/{PROJECT}/deployments",
            token, body, ctype=f"multipart/form-data; boundary={boundary}")
    res = d.get("result") or {}
    print("DEPLOYMENT", json.dumps({"success": d.get("success"), "id": res.get("id"),
          "url": res.get("url"), "stage": (res.get("latest_stage") or {})}))
    return 0 if d.get("success") else 1


if __name__ == "__main__":
    raise SystemExit(main())
