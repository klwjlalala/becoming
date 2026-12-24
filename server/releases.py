"""Online release hosting, download portal, and update-check service for Becoming Desktop."""
from __future__ import annotations

import base64
import hashlib
import hmac
import html
import json
import os
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse

router = APIRouter()

SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]{1,40}))?$")
FILENAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

PLATFORM_ALIASES = {
    "linux": "linux",
    "win32": "win32",
    "win": "win32",
    "windows": "win32",
    "darwin": "darwin",
    "mac": "darwin",
    "macos": "darwin",
    "osx": "darwin",
}
PLATFORM_LABELS = {
    "win32": "Windows",
    "darwin": "macOS",
    "linux": "Linux",
}
VALID_ARCHS = frozenset({"x64", "arm64", "universal"})


def parse_semver(version: str) -> tuple[int, int, int, int, tuple[str, ...]]:
    m = SEMVER_RE.fullmatch(version.strip())
    if not m:
        raise ValueError("Invalid semantic version (expected MAJOR.MINOR.PATCH)")
    major, minor, patch = int(m.group(1)), int(m.group(2)), int(m.group(3))
    pre = m.group(4)
    # Stable release (1) sorts higher than pre-release (0) of the same major.minor.patch.
    return (major, minor, patch, 1 if pre is None else 0, tuple(pre.split(".")) if pre else ())


def compare_versions(a: str, b: str) -> int:
    pa, pb = parse_semver(a), parse_semver(b)
    return -1 if pa < pb else (1 if pa > pb else 0)


def normalize_platform(raw: str | None) -> str | None:
    if not raw:
        return None
    val = PLATFORM_ALIASES.get(raw.strip().lower())
    if not val:
        raise HTTPException(400, "Unsupported platform (expected linux, win32, or darwin)")
    return val


def normalize_arch(raw: str | None) -> str:
    if not raw or not raw.strip():
        return "x64"
    val = raw.strip().lower()
    if val in ("amd64", "x86_64"):
        val = "x64"
    elif val == "aarch64":
        val = "arm64"
    if val not in VALID_ARCHS:
        raise HTTPException(400, "Unsupported arch (expected x64, arm64, or universal)")
    return val


def get_releases_dir() -> Path:
    raw = (os.environ.get("BECOMING_RELEASES_DIR") or "").strip()
    if raw:
        return Path(raw).resolve()
    return (Path.cwd() / "data" / "releases").resolve()


def _manifest_path(base_dir: Path) -> Path:
    return base_dir / "manifest.json"


def _load_manifest(base_dir: Path) -> dict[str, Any]:
    mp = _manifest_path(base_dir)
    if not mp.exists():
        return {"releases": {}}
    try:
        data = json.loads(mp.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("releases"), dict):
            return data
    except Exception:
        pass
    return {"releases": {}}


def _save_manifest(base_dir: Path, manifest: dict[str, Any]) -> None:
    base_dir.mkdir(parents=True, exist_ok=True)
    mp = _manifest_path(base_dir)
    tmp = base_dir / "manifest.json.tmp"
    tmp.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, mp)


def _public_base_url(request: Request) -> str:
    configured = (os.environ.get("BECOMING_PUBLIC_BASE_URL") or "").strip().rstrip("/")
    if configured:
        return configured
    proto = request.headers.get("x-forwarded-proto", request.url.scheme).split(",")[0].strip()
    host = request.headers.get("x-forwarded-host", request.headers.get("host", request.url.netloc)).split(",")[0].strip()
    if proto in ("http", "https") and host and "/" not in host:
        return f"{proto}://{host}"
    return str(request.base_url).rstrip("/")


def _sorted_releases(manifest: dict[str, Any]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for ver, rel in (manifest.get("releases") or {}).items():
        if not isinstance(rel, dict):
            continue
        try:
            parse_semver(ver)
        except ValueError:
            continue
        items.append({**rel, "version": ver})
    items.sort(key=lambda r: parse_semver(r["version"]), reverse=True)
    return items


def _enrich_release(rel: dict[str, Any], base_url: str) -> dict[str, Any]:
    ver = rel["version"]
    assets_out: dict[str, dict[str, Any]] = {}
    for key, asset in (rel.get("assets") or {}).items():
        if not isinstance(asset, dict) or not asset.get("filename"):
            continue
        fname = asset["filename"]
        assets_out[key] = {
            **asset,
            "download_url": f"{base_url}/releases/files/{quote(ver, safe='')}/{quote(fname, safe='')}",
        }
    return {
        "version": ver,
        "released_at": rel.get("released_at"),
        "notes": rel.get("notes") or "",
        "mandatory": bool(rel.get("mandatory", False)),
        "assets": assets_out,
    }


def _select_asset(rel: dict[str, Any], platform: str | None, arch: str) -> dict[str, Any] | None:
    assets = rel.get("assets") or {}
    if not assets:
        return None
    if platform:
        exact = assets.get(f"{platform}-{arch}")
        if exact:
            return exact
        univ = assets.get(f"{platform}-universal")
        if univ:
            return univ
        for asset in assets.values():
            if asset.get("platform") == platform:
                return asset
        return None
    return next(iter(assets.values()), None)


def _require_admin_auth(request: Request) -> None:
    raw_tokens = (os.environ.get("BECOMING_ADMIN_TOKEN") or os.environ.get("BECOMING_GATEWAY_TOKEN") or "").strip()
    tokens = [t.strip() for t in raw_tokens.split(",") if t.strip()]
    if not tokens:
        raise HTTPException(503, "Release publishing requires BECOMING_ADMIN_TOKEN or BECOMING_GATEWAY_TOKEN")
    auth = request.headers.get("authorization") or ""
    if not auth.lower().startswith("bearer "):
        raise HTTPException(401, "Missing Bearer token")
    provided = auth[7:].strip()
    if not any(hmac.compare_digest(provided, expected) for expected in tokens):
        raise HTTPException(401, "Invalid admin token")


def get_latest_release_version() -> str | None:
    manifest = _load_manifest(get_releases_dir())
    ordered = _sorted_releases(manifest)
    return ordered[0]["version"] if ordered else None


def _human_size(size_bytes: int) -> str:
    size = float(max(0, size_bytes))
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.1f} {unit}" if unit != "B" else f"{int(size)} B"
        size /= 1024
    return f"{int(size_bytes)} B"


def _render_download_html(request: Request) -> str:
    base_url = _public_base_url(request)
    manifest = _load_manifest(get_releases_dir())
    ordered = [_enrich_release(r, base_url) for r in _sorted_releases(manifest)]
    latest = ordered[0] if ordered else None

    if latest:
        asset_cards = []
        for asset in latest["assets"].values():
            plat = asset.get("platform", "")
            arch = asset.get("arch", "")
            plat_label = PLATFORM_LABELS.get(plat, plat or "Desktop")
            fname = html.escape(str(asset.get("filename", "")))
            dl_url = html.escape(str(asset.get("download_url", "")), quote=True)
            sha = html.escape(str(asset.get("sha256", "")))
            size_str = html.escape(_human_size(int(asset.get("size_bytes", 0))))
            asset_cards.append(
                f"""
                <div class="dl-card" data-platform="{html.escape(plat, quote=True)}">
                  <div class="dl-card-head">
                    <strong>{html.escape(plat_label)} <span class="arch">{html.escape(arch)}</span></strong>
                    <span class="size">{size_str}</span>
                  </div>
                  <div class="filename">{fname}</div>
                  <a class="dl-btn" href="{dl_url}">下载安装包</a>
                  <div class="sha" title="SHA-256 校验值">SHA-256: <code>{sha[:24]}…</code></div>
                </div>"""
            )
        assets_html = "\n".join(asset_cards) if asset_cards else '<p class="empty">当前版本尚未上传平台安装包。</p>'
        notes_html = html.escape(latest["notes"] or "日常体验优化与稳定性提升。").replace("\n", "<br>")
        released_at = html.escape(str(latest.get("released_at") or "")[:19].replace("T", " "))
        latest_section = f"""
        <section class="card hero-release">
          <div class="release-head">
            <div>
              <span class="badge">最新版本</span>
              <h2>Becoming Desktop v{html.escape(latest['version'])}</h2>
            </div>
            <span class="meta">发布时间：{released_at} UTC</span>
          </div>
          <div class="notes">{notes_html}</div>
          <div class="dl-grid">{assets_html}</div>
        </section>"""
    else:
        latest_section = """
        <section class="card hero-release">
          <span class="badge">云端服务已就绪</span>
          <h2>暂未发布桌面安装包</h2>
          <p class="notes">Python 云端模型网关与版本分发服务已正常运行。请在构建桌面端后使用 <code>node deploy/publish-release.mjs</code> 上传首个版本。</p>
        </section>"""

    history_rows = []
    for rel in ordered[1:12]:
        links = " · ".join(
            f'<a href="{html.escape(a["download_url"], quote=True)}">{html.escape(PLATFORM_LABELS.get(a.get("platform", ""), a.get("platform", "")))} ({html.escape(a.get("arch", ""))})</a>'
            for a in rel["assets"].values()
        )
        history_rows.append(
            f"<li><strong>v{html.escape(rel['version'])}</strong> <span class='meta'>{html.escape(str(rel.get('released_at') or '')[:10])}</span> — {links or '无附件'}</li>"
        )
    history_html = (
        f'<section class="card"><h3>历史版本</h3><ul class="history-list">{"".join(history_rows)}</ul></section>'
        if history_rows
        else ""
    )

    escaped_base = html.escape(base_url)
    return f"""<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Becoming · 桌面陪伴助手下载与更新中心</title>
  <style>
    :root{{--bg:#f6f8fc;--surface:#ffffff;--line:rgba(15,23,42,.1);--ink:#0f172a;--muted:#64748b;--accent:#1677ff;}}
    @media(prefers-color-scheme:dark){{:root{{--bg:#0b1220;--surface:#131c2e;--line:rgba(148,163,184,.18);--ink:#f1f5f9;--muted:#94a3b8;--accent:#3b82f6;}}}}
    *{{box-sizing:border-box;}}
    body{{margin:0;background:var(--bg);color:var(--ink);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;line-height:1.6;}}
    .wrap{{max-width:860px;margin:0 auto;padding:40px 20px 64px;display:flex;flex-direction:column;gap:20px;}}
    header{{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;}}
    .brand{{display:flex;align-items:center;gap:12px;}}
    .logo{{width:40px;height:40px;border-radius:12px;background:var(--accent);color:#fff;display:grid;place-items:center;font-weight:800;font-size:18px;}}
    h1{{margin:0;font-size:22px;}}
    .sub{{margin:2px 0 0;font-size:13.5px;color:var(--muted);}}
    .card{{background:var(--surface);border:1px solid var(--line);border-radius:18px;padding:22px 24px;box-shadow:0 8px 28px rgba(15,23,42,.04);}}
    .badge{{display:inline-block;padding:3px 10px;border-radius:999px;background:color-mix(in srgb,var(--accent) 14%,transparent);color:var(--accent);font-size:12px;font-weight:650;}}
    .release-head{{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap;}}
    h2{{margin:6px 0 0;font-size:21px;}}
    h3{{margin:0 0 12px;font-size:15.5px;}}
    .meta{{font-size:12.5px;color:var(--muted);}}
    .notes{{margin:14px 0 18px;font-size:14px;color:var(--ink);padding:12px 14px;border-radius:12px;background:color-mix(in srgb,var(--accent) 5%,transparent);border:1px solid var(--line);}}
    .dl-grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px;}}
    .dl-card{{padding:16px;border-radius:14px;border:1px solid var(--line);display:flex;flex-direction:column;gap:8px;}}
    .dl-card.is-recommended{{border-color:var(--accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 18%,transparent);}}
    .dl-card-head{{display:flex;justify-content:space-between;align-items:center;font-size:14.5px;}}
    .arch{{font-size:11.5px;font-weight:500;color:var(--muted);padding:1px 6px;border-radius:6px;border:1px solid var(--line);margin-left:4px;}}
    .size,.filename,.sha{{font-size:12px;color:var(--muted);word-break:break-all;}}
    .dl-btn{{display:inline-block;text-align:center;margin-top:4px;padding:9px 14px;border-radius:10px;background:var(--accent);color:#fff;text-decoration:none;font-size:13.5px;font-weight:600;}}
    .dl-btn:hover{{opacity:.92;}}
    code{{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;padding:2px 6px;border-radius:6px;background:color-mix(in srgb,var(--ink) 7%,transparent);}}
    .connect-list{{margin:0;padding-left:18px;font-size:13.5px;display:flex;flex-direction:column;gap:6px;}}
    .history-list{{margin:0;padding-left:18px;font-size:13.5px;display:flex;flex-direction:column;gap:8px;}}
    .history-list a{{color:var(--accent);text-decoration:none;}}
    .empty{{color:var(--muted);font-size:13.5px;margin:0;}}
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div class="brand">
        <div class="logo">B</div>
        <div>
          <h1>Becoming · 本地桌面陪伴助手</h1>
          <p class="sub">云端 Python 模型网关 + 桌面端下载与自动更新中心</p>
        </div>
      </div>
      <span class="meta">云端地址：<code>{escaped_base}</code></span>
    </header>
    {latest_section}
    <section class="card">
      <h3>随时随地连接云端后端</h3>
      <ol class="connect-list">
        <li>下载并启动对应平台的 <strong>Becoming 桌面陪伴助手</strong>（无需在本地安装 Python 或配置模型 Key）。</li>
        <li>在桌面助手托盘或「设置 → 云端后端与更新」中填入云端地址 <code>{escaped_base}</code> 与你的访问令牌（<code>BECOMING_GATEWAY_TOKEN</code>）。</li>
        <li>你的对话记录、长期记忆、个人理解与桌面活动感知全部安全保存在本地 SQLite，云端仅作为加密模型转发与版本更新服务。</li>
      </ol>
    </section>
    {history_html}
  </div>
  <script>
    (function(){{
      var ua=(navigator.userAgent||'').toLowerCase();
      var p=ua.includes('win')?'win32':(ua.includes('mac')?'darwin':(ua.includes('linux')?'linux':''));
      if(!p)return;
      var card=document.querySelector('.dl-card[data-platform="'+p+'"]');
      if(card)card.classList.add('is-recommended');
    }})();
  </script>
</body>
</html>"""


@router.get("/", response_class=HTMLResponse)
@router.get("/download", response_class=HTMLResponse)
def download_portal(request: Request) -> HTMLResponse:
    return HTMLResponse(
        content=_render_download_html(request),
        headers={"Cache-Control": "no-cache"},
    )


@router.get("/api/releases")
def list_releases(request: Request) -> dict[str, Any]:
    base_url = _public_base_url(request)
    manifest = _load_manifest(get_releases_dir())
    ordered = [_enrich_release(r, base_url) for r in _sorted_releases(manifest)]
    return {
        "latest_version": ordered[0]["version"] if ordered else None,
        "releases": ordered,
    }


@router.get("/api/releases/latest")
def latest_release(request: Request, platform: str | None = None, arch: str | None = None) -> dict[str, Any]:
    norm_platform = normalize_platform(platform)
    norm_arch = normalize_arch(arch)
    base_url = _public_base_url(request)
    manifest = _load_manifest(get_releases_dir())
    ordered = _sorted_releases(manifest)
    if not ordered:
        raise HTTPException(404, "No releases published yet")
    enriched = _enrich_release(ordered[0], base_url)
    asset = _select_asset(enriched, norm_platform, norm_arch)
    return {**enriched, "asset": asset}


@router.get("/api/releases/check")
def check_update(
    request: Request,
    version: str,
    platform: str | None = None,
    arch: str | None = None,
) -> dict[str, Any]:
    try:
        parse_semver(version)
    except ValueError:
        raise HTTPException(400, "Invalid version parameter") from None
    norm_platform = normalize_platform(platform)
    norm_arch = normalize_arch(arch)
    base_url = _public_base_url(request)
    manifest = _load_manifest(get_releases_dir())
    ordered = _sorted_releases(manifest)
    if not ordered:
        return {
            "update_available": False,
            "current_version": version.strip(),
            "latest_version": None,
            "mandatory": False,
            "notes": "",
            "asset": None,
        }
    latest = _enrich_release(ordered[0], base_url)
    has_newer = compare_versions(latest["version"], version.strip()) > 0
    asset = _select_asset(latest, norm_platform, norm_arch)
    return {
        "update_available": bool(has_newer and (asset is not None or norm_platform is None)),
        "current_version": version.strip(),
        "latest_version": latest["version"],
        "released_at": latest["released_at"],
        "mandatory": latest["mandatory"] if has_newer else False,
        "notes": latest["notes"] if has_newer else "",
        "asset": asset,
    }


@router.get("/releases/files/{version}/{filename}")
def download_release_file(version: str, filename: str) -> FileResponse:
    try:
        parse_semver(version)
    except ValueError:
        raise HTTPException(400, "Invalid version") from None
    if not FILENAME_RE.fullmatch(filename):
        raise HTTPException(400, "Invalid filename")
    base_dir = get_releases_dir()
    files_root = (base_dir / "files" / version).resolve()
    target = (files_root / filename).resolve()
    if not str(target).startswith(str(files_root) + os.sep) or not target.is_file():
        raise HTTPException(404, "Release file not found")
    manifest = _load_manifest(base_dir)
    rel = (manifest.get("releases") or {}).get(version) or {}
    etag = None
    for asset in (rel.get("assets") or {}).values():
        if asset.get("filename") == filename and asset.get("sha256"):
            etag = f'"{asset["sha256"]}"'
            break
    headers = {
        "Content-Disposition": f'attachment; filename="{filename}"',
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=31536000, immutable",
    }
    if etag:
        headers["ETag"] = etag
    return FileResponse(path=str(target), media_type="application/octet-stream", filename=filename, headers=headers)


@router.post("/api/releases/publish")
async def publish_release(request: Request) -> dict[str, Any]:
    _require_admin_auth(request)
    version = (request.headers.get("x-release-version") or "").strip()
    try:
        parse_semver(version)
    except ValueError:
        raise HTTPException(400, "Invalid X-Release-Version (expected MAJOR.MINOR.PATCH)") from None

    platform = normalize_platform(request.headers.get("x-release-platform"))
    if not platform:
        raise HTTPException(400, "X-Release-Platform is required (linux, win32, darwin)")
    arch = normalize_arch(request.headers.get("x-release-arch"))
    filename = (request.headers.get("x-release-filename") or "").strip()
    if not FILENAME_RE.fullmatch(filename):
        raise HTTPException(400, "Invalid X-Release-Filename")

    notes = ""
    notes_b64 = (request.headers.get("x-release-notes-b64") or "").strip()
    if notes_b64:
        try:
            notes = base64.b64decode(notes_b64, validate=True).decode("utf-8").strip()[:8000]
        except Exception:
            raise HTTPException(400, "Invalid X-Release-Notes-B64") from None
    elif request.headers.get("x-release-notes"):
        notes = request.headers.get("x-release-notes", "").strip()[:4000]

    mandatory = (request.headers.get("x-release-mandatory") or "").strip().lower() in ("1", "true", "yes")
    expected_sha = (request.headers.get("x-release-sha256") or "").strip().lower()
    if expected_sha and not SHA256_RE.fullmatch(expected_sha):
        raise HTTPException(400, "Invalid X-Release-SHA256")

    max_mb = max(1, min(2048, int(os.environ.get("BECOMING_MAX_RELEASE_MB") or "512")))
    max_bytes = max_mb * 1024 * 1024

    base_dir = get_releases_dir()
    version_dir = (base_dir / "files" / version).resolve()
    version_dir.mkdir(parents=True, exist_ok=True)
    target = (version_dir / filename).resolve()
    if not str(target).startswith(str(version_dir) + os.sep):
        raise HTTPException(400, "Invalid release path")

    tmp_file = version_dir / f".{filename}.uploading"
    hasher = hashlib.sha256()
    size_bytes = 0
    try:
        with tmp_file.open("wb") as fh:
            async for chunk in request.stream():
                if not chunk:
                    continue
                size_bytes += len(chunk)
                if size_bytes > max_bytes:
                    raise HTTPException(413, f"Release artifact exceeds {max_mb} MB limit")
                hasher.update(chunk)
                fh.write(chunk)
        if size_bytes == 0:
            raise HTTPException(400, "Empty release binary body")
        actual_sha = hasher.hexdigest()
        if expected_sha and not hmac.compare_digest(actual_sha, expected_sha):
            raise HTTPException(400, "SHA-256 mismatch between uploaded binary and X-Release-SHA256")
        os.replace(tmp_file, target)
    except HTTPException:
        tmp_file.unlink(missing_ok=True)
        raise
    except Exception:
        tmp_file.unlink(missing_ok=True)
        raise HTTPException(500, "Failed to store release artifact") from None

    manifest = _load_manifest(base_dir)
    releases = manifest.setdefault("releases", {})
    existing = releases.get(version) if isinstance(releases.get(version), dict) else {}
    assets = dict(existing.get("assets") or {})
    asset_key = f"{platform}-{arch}"
    now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    assets[asset_key] = {
        "filename": filename,
        "platform": platform,
        "arch": arch,
        "size_bytes": size_bytes,
        "sha256": actual_sha,
        "uploaded_at": now_iso,
    }
    releases[version] = {
        "version": version,
        "released_at": existing.get("released_at") or now_iso,
        "notes": notes if notes else (existing.get("notes") or ""),
        "mandatory": mandatory or bool(existing.get("mandatory", False)),
        "assets": assets,
    }
    _save_manifest(base_dir, manifest)

    enriched = _enrich_release(releases[version], _public_base_url(request))
    return {"ok": True, "release": enriched, "asset": enriched["assets"][asset_key]}


@router.delete("/api/releases/{version}")
def delete_release(version: str, request: Request) -> dict[str, Any]:
    _require_admin_auth(request)
    try:
        parse_semver(version)
    except ValueError:
        raise HTTPException(400, "Invalid version") from None
    base_dir = get_releases_dir()
    manifest = _load_manifest(base_dir)
    releases = manifest.get("releases") or {}
    if version not in releases:
        raise HTTPException(404, "Release not found")
    releases.pop(version, None)
    _save_manifest(base_dir, manifest)
    version_dir = (base_dir / "files" / version).resolve()
    if version_dir.is_dir():
        shutil.rmtree(version_dir, ignore_errors=True)
    return {"deleted": True, "version": version}
