"""Create a portable source ZIP and a single-file offline dashboard.

Run from the repository: python tools/package_project.py
The ZIP contains the three readable source files at its root, with data/vendor.
"""

from pathlib import Path
from urllib.parse import unquote
import base64
import json
import mimetypes
import re
import zipfile


ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "dist" if (ROOT / "dist").is_dir() else ROOT
OUTPUT = APP / "downloads"
PROJECT_FILES = [
    "README.md", "NOTES.md", "requirements.txt", "EVALUATION_TEMPLATE.csv",
    "TEST_RESULTS.md", "HOW_TO_RUN.txt", ".prettierrc.json",
]


def embeddable_asset(path, name=None):
    return {
        "name": name or path.name,
        "mime": mimetypes.guess_type(path.name)[0] or "application/octet-stream",
        "base64": base64.b64encode(path.read_bytes()).decode("ascii"),
    }


def asset_script(assets):
    """Break encoded bytes into short lines; never generate one giant code line."""
    lines = ["window.GDP_EMBEDDED_FILES = {"]
    for key, asset in assets.items():
        lines.append(f"  {json.dumps(key)}: {{")
        lines.append(f"    name: {json.dumps(asset['name'])},")
        lines.append(f"    mime: {json.dumps(asset['mime'])},")
        lines.append("    base64: [")
        encoded = asset["base64"]
        for start in range(0, len(encoded), 76):
            lines.append(f'      "{encoded[start:start + 76]}",')
        lines.append('    ].join(""),')
        lines.append("  },")
    lines.append("};")
    return "\n".join(lines)


def safe_inline(script):
    return script.replace("</script", "<\\/script")


def build():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    index = (APP / "index.html").read_text(encoding="utf-8")
    origin_match = re.search(r'data-site-origin="([^"]+)"', index)
    if not origin_match:
        raise ValueError("The website needs its registered origin before packaging.")
    origin = origin_match.group(1)
    source_index = index.replace(
        'href="downloads/', f'href="{origin}/downloads/'
    )
    archive = OUTPUT / "Vietnam_GDP_Project.zip"

    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as bundle:
        for path in sorted(APP.rglob("*")):
            relative = path.relative_to(APP)
            if not path.is_file() or relative.parts[0] == "downloads":
                continue
            if any(part.startswith("__qa") for part in relative.parts):
                continue
            target = "Vietnam_GDP_Project/" + relative.as_posix()
            if relative.as_posix() == "index.html":
                bundle.writestr(target, source_index)
            else:
                bundle.write(path, target)

        for name in PROJECT_FILES:
            path = ROOT / name
            if path.exists():
                bundle.write(path, "Vietnam_GDP_Project/" + name)
        for folder in ("tools", "tests"):
            for path in sorted((ROOT / folder).rglob("*")):
                if path.is_file() and "__pycache__" not in path.parts:
                    bundle.write(path, "Vietnam_GDP_Project/" + path.relative_to(ROOT).as_posix())

    assets = {}
    for path in sorted((APP / "data").rglob("*")):
        if path.is_file() and path.suffix not in (".js",):
            assets[path.relative_to(APP).as_posix()] = embeddable_asset(path)
    assets["downloads/Vietnam_GDP_Project.zip"] = embeddable_asset(archive)

    standalone = re.sub(
        r"<html\b", '<html data-standalone="true"', index, count=1
    )
    standalone = standalone.replace(
        '<link rel="stylesheet" href="style.css" />',
        "<style>\n" + (APP / "style.css").read_text() + "\n</style>",
    )
    icon = base64.b64encode((APP / "favicon.svg").read_bytes()).decode("ascii")
    standalone = standalone.replace('href="favicon.svg"', f'href="data:image/svg+xml;base64,{icon}"')

    for name in ("vendor/d3.v7.js", "data/snapshot.js", "script.js"):
        tag = f'<script src="{name}" defer></script>'
        code = safe_inline((APP / name).read_text(encoding="utf-8"))
        if name == "script.js":
            code = safe_inline(asset_script(assets)) + "\n" + code
        standalone = standalone.replace(tag, "<script>\n" + code + "\n</script>")

    target = OUTPUT / "Vietnam_GDP_Standalone.html"
    target.write_text(standalone, encoding="utf-8")
    with zipfile.ZipFile(archive) as verify:
        if verify.testzip() is not None:
            raise ValueError("ZIP integrity check failed.")
        required = ["index.html", "script.js", "style.css", "data/snapshot.js", "vendor/d3.v7.js"]
        assert all("Vietnam_GDP_Project/" + name in verify.namelist() for name in required)

    print(f"Source ZIP: {archive.stat().st_size:,} bytes")
    print(f"Standalone HTML: {target.stat().st_size:,} bytes")
    print(f"Embedded offline download assets: {len(assets)}")


if __name__ == "__main__":
    build()
