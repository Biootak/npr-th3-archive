#!/usr/bin/env python3
"""Auto-deploy ONLY the frontend of npr-th3-archive to Cloudflare Pages,
preserving every data/photo asset already deployed.

Why: the full archive data (79,387 entries, 18,500 photos) is NOT in this
repo. Connecting Pages directly to git would deploy only repo files and
delete the archive from the live site. Instead this script:
  1. loads deploy-manifest.json (path -> asset hash for the FULL current
     deployment, data and photos included),
  2. hashes the frontend files in site-src/ and overrides their entries
     (new files such as theme-2026.css / fx.js are added),
  3. uploads only assets Cloudflare reports missing,
  4. creates a production deployment with the complete manifest.
No data file is ever removed: the manifest always carries every path.

Secrets come from the environment (GitHub Actions secrets), never code:
  CLOUDFLARE_API_TOKEN  (Account > Cloudflare Pages > Edit, this account)
  CLOUDFLARE_ACCOUNT_ID
"""
import base64, hashlib, json, mimetypes, os, sys, urllib.request
from pathlib import Path

API = "https://api.cloudflare.com/client/v4"
PROJECT = "npr-th3-archive"
ROOT = Path(__file__).resolve().parent
FRONTEND = ROOT / "site-src"
MANIFEST_FILE = ROOT / "deploy-manifest.json"


def req(method, url, token, body=None, ctype="application/json"):
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    r = urllib.request.Request(url, data=data, method=method, headers={
        "Authorization": f"Bearer {token}", "Content-Type": ctype})
    with urllib.request.urlopen(r, timeout=300) as resp:
        return json.loads(resp.read())


def main() -> int:
    token = os.environ.get("CLOUDFLARE_API_TOKEN", "")
    account = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "")
    if not token or not account:
        print("missing CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID", file=sys.stderr)
        return 2
    manifest = json.loads(MANIFEST_FILE.read_text())
    before = len(manifest)
    assets = {}
    for p in sorted(FRONTEND.iterdir()):
        if not p.is_file():
            continue
        data = p.read_bytes()
        h = hashlib.sha256(data).hexdigest()[:32]
        manifest["/" + p.name] = h
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        assets[h] = {"key": h, "value": base64.b64encode(data).decode(),
                     "metadata": {"contentType": ctype}, "base64": True}
    print(f"manifest paths: {before} -> {len(manifest)}; frontend assets: {len(assets)}")
    assert len(manifest) >= before, "manifest must never shrink (data protection)"

    up = req("GET", f"{API}/accounts/{account}/pages/projects/{PROJECT}/upload-token", token)
    jwt = up["result"]["jwt"]
    hashes = list(assets)
    missing = req("POST", f"{API}/pages/assets/check-missing", jwt,
                  {"hashes": hashes}).get("result") or []
    print(f"missing frontend assets to upload: {len(missing)}")
    if missing:
        batch = [assets[h] for h in missing]
        r = req("POST", f"{API}/pages/assets/upload", jwt, batch)
        if not r.get("success"):
            print("upload error", json.dumps(r)[:500], file=sys.stderr)
            return 1
        req("POST", f"{API}/pages/assets/upsert-hashes", jwt, {"hashes": missing})

    boundary = "----biotakboundary7MA4YWxkTrZu0gW"
    body = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"manifest\"\r\n\r\n"
        f"{json.dumps(manifest)}\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"branch\"\r\n\r\n"
        f"main\r\n--{boundary}--\r\n").encode()
    d = req("POST", f"{API}/accounts/{account}/pages/projects/{PROJECT}/deployments",
            token, body, ctype=f"multipart/form-data; boundary={boundary}")
    res = d.get("result") or {}
    print("DEPLOYMENT", json.dumps({"success": d.get("success"), "id": res.get("id"),
                                     "url": res.get("url")}))
    return 0 if d.get("success") else 1


if __name__ == "__main__":
    raise SystemExit(main())
