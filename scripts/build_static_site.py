"""Export the dashboard as a static site (for GitHub Pages) into _site/.

GitHub Pages cannot run Python, so the work is split in two:
* everything that never changes (HTML, layout, callback list, JavaScript, assets) is written to files here;
* the callbacks run in the visitor's browser: web/worker.js starts Pyodide (Python compiled to WebAssembly),
  unpacks python.zip (this app, its data and the pure-Python packages) and answers the callback requests that
  web/runtime.js intercepts.

    python scripts/build_static_site.py [--base /olympic-athletes-explorer/]
"""
from __future__ import annotations

import argparse
import os
import shutil
import sys
import zipfile
from importlib import metadata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# Pure-Python packages that Pyodide does not ship; the others are loaded by name in web/worker.js
BUNDLED = ["dash", "dash-ag-grid", "dash-bootstrap-components", "plotly", "flask", "werkzeug", "blinker",
           "itsdangerous", "janus", "retrying", "nest-asyncio", "importlib-metadata", "lazy-importer", "zipp", "comm"]
BROWSER_ONLY = {".js", ".map", ".css", ".ts", ".tsx"}
APP_FILES = ["app.py", "dashboard/**/*.py", "assets/**/*", "data/processed/*.parquet", "data/reference/*.csv"]


def write(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def export_pages(out: Path, base: str) -> None:
    """Save what the Dash server would send for the page, its scripts and its layout."""
    os.environ["DASH_REQUESTS_PATHNAME_PREFIX"] = base
    sys.path.insert(0, str(ROOT))
    import app as dash_app
    from dash.fingerprint import check_fingerprint

    client = dash_app.server.test_client()

    def get(url: str) -> bytes:
        r = client.get(url)
        if r.status_code != 200:
            raise RuntimeError(f"{url}: HTTP {r.status_code}")
        return r.data

    html = get("/").decode()
    head = f'<head>\n        <script src="{base}runtime.js" data-base="{base}"></script>'
    write(out / "index.html", html.replace("<head>", head, 1).encode())
    write(out / "_dash-layout.json", get("/_dash-layout"))
    write(out / "_dash-dependencies.json", get("/_dash-dependencies"))
    write(out / "_favicon.ico", get("/_favicon.ico"))

    # Scripts named in the page carry a version fingerprint (name.v1_2m345.js); chunks loaded later get the
    # fingerprint of the script that loads them, so every file is saved with and without it.
    suites = "_dash-component-suites"
    tags = {part.split('"')[0] for part in html.split(f'"{base}{suites}/')[1:]}
    prints = {}
    for tag in tags:
        plain, _ = check_fingerprint(tag)
        prints.setdefault(tag.split("/")[0], set()).add(tag.rsplit("/", 1)[1].split(".")[1])
        write(out / suites / tag, get(f"/{suites}/{plain}"))
    for package, paths in list(dash_app.app.registered_paths.items()):
        for rel in paths:
            if rel.endswith(".map"):
                continue
            data = get(f"/{suites}/{package}/{rel}")
            write(out / suites / package / rel, data)
            folder, _, name = rel.rpartition("/")
            stem, ext = name.split(".", 1)
            for fp in prints.get(package, ()):
                write(out / suites / package / folder / f"{stem}.{fp}.{ext}", data)


def bundle_python(target: Path) -> None:
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        for pattern in APP_FILES:
            for f in sorted(ROOT.glob(pattern)):
                if f.is_file():
                    z.write(f, f.relative_to(ROOT))
        for name in BUNDLED:
            for f in metadata.files(name) or []:
                if ".." in f.parts or f.suffix == ".pyc" or not f.locate().is_file():
                    continue
                if f.suffix in BROWSER_ONLY:       # Dash checks that these exist but never reads them here
                    z.writestr(f.as_posix(), b"")
                else:
                    z.write(f.locate(), f.as_posix())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", default="/olympic-athletes-explorer/", help="URL path the site is served under")
    parser.add_argument("--out", type=Path, default=ROOT / "_site")
    args = parser.parse_args()
    base = "/" + args.base.strip("/") + "/" if args.base.strip("/") else "/"

    shutil.rmtree(args.out, ignore_errors=True)
    args.out.mkdir(parents=True)
    export_pages(args.out, base)
    shutil.copytree(ROOT / "assets", args.out / "assets", ignore=shutil.ignore_patterns(".*"))
    for f in (ROOT / "web").glob("*.js"):
        shutil.copy(f, args.out)
    bundle_python(args.out / "python.zip")
    size = sum(f.stat().st_size for f in args.out.rglob("*") if f.is_file()) / 1e6
    print(f"{args.out}: {size:.0f} MB, python.zip {(args.out / 'python.zip').stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
