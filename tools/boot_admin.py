#!/usr/bin/env python3
"""Boot screen admin: tune the boot animation and the boot colors live on a board.

Serves a small control page (tools/boot_admin/) on this computer and passes its
requests on to the board (GET/POST /boot/tune, POST /boot/show). The values
change on the board at once, nothing is saved there (a reboot brings the
firmware's defaults back). "Bake" writes the tuned values and the color list
into boot_defaults.h; the next flash (tools/flash.py) gives them to every board.

Usage (from the project folder):
  python3 tools/boot_admin.py                       board at bright.local, page at http://localhost:8075
  python3 tools/boot_admin.py --host bright3479.local
  python3 tools/boot_admin.py --host 192.168.8.65 --user 3479 --password creativecoding3479
  python3 tools/boot_admin.py --mock                no board: the page uses its built-in mock

Needs firmware with /boot/tune (flash once after this tool came in).
"""
import argparse
import json
import re
import sys
import urllib.error
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from flash import Board  # noqa: E402  (login fallback by board id, same as flash.py)

ROOT = Path(__file__).resolve().parent.parent
PAGE_DIR = Path(__file__).resolve().parent / "boot_admin"
DEFAULTS_FILE = ROOT / "boot_defaults.h"
TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "application/javascript"}
FIELD_RE = re.compile(r"X\((\w+),(\s*)(-?[\d.]+),(\s*)(-?[\d.]+),(\s*)(-?[\d.]+)\)")
COLOR_RE = re.compile(r'X\("([a-z0-9-]+)",\s*(\d+),\s*(\d+),\s*(\d+)\)')


def read_defaults():
    """The values of boot_defaults.h: {tune: {key: {value, min, max}}, palette, mixedPercent}."""
    text = DEFAULTS_FILE.read_text()
    tune = {m.group(1): {"value": float(m.group(3)), "min": float(m.group(5)), "max": float(m.group(7))}
            for m in FIELD_RE.finditer(text)}
    block = text[text.index("#define BOOT_PALETTE_DEFAULTS"):]
    block = block[:block.index("\n\n")]
    palette = [{"name": m.group(1), "color": "#%02x%02x%02x" % tuple(int(m.group(i)) for i in (2, 3, 4))}
               for m in COLOR_RE.finditer(block)]
    mixed = int(re.search(r"#define BOOT_MIXED_PERCENT (\d+)", text).group(1))
    return {"tune": tune, "palette": palette, "mixedPercent": mixed}


def number_text(value):
    value = round(float(value), 3)
    return str(int(value)) if value == int(value) else repr(value)


def bake(values):
    """Writes tune values, palette and mixedPercent into boot_defaults.h. Returns the changed keys."""
    text = DEFAULTS_FILE.read_text()
    old = read_defaults()
    changed = []
    tune = values.get("tune", {})

    def replace_field(m):
        key = m.group(1)
        if key not in tune:
            return m.group(0)
        lo, hi = float(m.group(5)), float(m.group(7))
        new = min(max(float(tune[key]), lo), hi)
        if new == old["tune"][key]["value"]:
            return m.group(0)
        changed.append(key)
        width = len(m.group(3)) + 1 + len(m.group(4))   # keep the columns lined up
        cell = (number_text(new) + ",").ljust(max(width, len(number_text(new)) + 2))
        return f"X({key},{m.group(2)}{cell}{m.group(5)},{m.group(6)}{m.group(7)})"
    text = FIELD_RE.sub(replace_field, text)

    if "palette" in values:
        palette = values["palette"]
        if not 1 <= len(palette) <= 12:
            raise ValueError("1 to 12 colors")
        rows = []
        for c in palette:
            name, hex_color = c["name"], c["color"]
            if not re.fullmatch(r"[a-z0-9-]{1,23}", name) or name == "mixed":
                raise ValueError(f"bad color name '{name}'")
            r, g, b = (int(hex_color[i:i + 2], 16) for i in (1, 3, 5))
            rows.append(f'  X("{name}", {r}, {g}, {b})')
        start = text.index("#define BOOT_PALETTE_DEFAULTS(X) \\\n")
        end = text.index("\n\n", start)
        block = "#define BOOT_PALETTE_DEFAULTS(X) \\\n" + " \\\n".join(rows)
        if palette != old["palette"]:
            changed.append("palette")
        text = text[:start] + block + text[end:]
    if "mixedPercent" in values:
        mixed = max(0, min(100, int(values["mixedPercent"])))
        if mixed != old["mixedPercent"]:
            changed.append("mixedPercent")
        text = re.sub(r"#define BOOT_MIXED_PERCENT \d+", f"#define BOOT_MIXED_PERCENT {mixed}", text)
    DEFAULTS_FILE.write_text(text)
    return changed


def boot_fonts():
    """The boot font choices of the board's own page (web/index.html)."""
    html = (ROOT / "web" / "index.html").read_text()
    block = html[html.index("id='deviceBootFont'"):]
    block = block[:block.index("</select>")]
    return [[v, t] for v, t in re.findall(r"<option value='([^']+)'>([^<]+)</option>", block)]


class Handler(BaseHTTPRequestHandler):
    board = None
    host = ""
    mock = False

    def log_message(self, *args):
        pass

    def reply(self, code, data):
        body = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def body(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length) or b"{}")

    def board_call(self, path, body=None):
        try:
            self.reply(200, Handler.board.call(path, body, timeout=6))
        except urllib.error.HTTPError as error:
            try:
                message = json.loads(error.read().decode()).get("error")
            except Exception:
                message = None
            if error.code == 404:
                message = "this firmware has no " + path + " yet - flash it once (python3 tools/flash.py --keep-name)"
            self.reply(502, {"ok": False, "error": message or f"the board answered {error.code}"})
        except Exception as error:
            self.reply(502, {"ok": False, "error": f"{Handler.host} does not answer ({error.__class__.__name__})"})

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/info":
            return self.reply(200, {"host": Handler.host, "mock": Handler.mock,
                                    "fonts": boot_fonts(), "defaults": read_defaults()})
        if path == "/api/boot":
            return self.board_call("/boot/tune")
        name = "index.html" if path == "/" else path.lstrip("/")
        file = (PAGE_DIR / name).resolve()
        if file.parent != PAGE_DIR.resolve() or not file.is_file():
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", TYPES.get(file.suffix, "application/octet-stream"))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(file.read_bytes())

    def do_POST(self):
        path = self.path.split("?")[0]
        try:
            body = self.body()
        except ValueError:
            return self.reply(400, {"ok": False, "error": "not JSON"})
        if path == "/api/boot/tune":
            return self.board_call("/boot/tune", body)
        if path == "/api/boot/show":
            return self.board_call("/boot/show", body)
        if path == "/api/board-color":   # saves the color on the board, which restarts
            return self.board_call("/device/save", {"bootColor": body.get("bootColor", "")})
        if path == "/api/board":
            host = str(body.get("host", "")).strip()
            if not host:
                return self.reply(400, {"ok": False, "error": "no host"})
            Handler.host = host
            Handler.board = Board(host, body.get("user", ""), body.get("password", ""))
            return self.reply(200, {"ok": True, "host": host})
        if path == "/api/bake":
            try:
                changed = bake(body)
            except (ValueError, KeyError) as error:
                return self.reply(400, {"ok": False, "error": str(error)})
            return self.reply(200, {"ok": True, "changed": changed, "defaults": read_defaults()})
        self.reply(404, {"ok": False, "error": "unknown " + path})


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--host", default="bright.local", help="the board (name.local or IP)")
    parser.add_argument("--user", default="")
    parser.add_argument("--password", default="")
    parser.add_argument("--port", type=int, default=8075)
    parser.add_argument("--mock", action="store_true", help="no board: the page talks to its built-in mock")
    parser.add_argument("--no-open", action="store_true", help="do not open the browser")
    args = parser.parse_args()
    Handler.host = args.host
    Handler.board = Board(args.host, args.user, args.password)
    Handler.mock = args.mock
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    url = f"http://localhost:{args.port}/" + ("?mock" if args.mock else "")
    print(f"boot admin: {url}  (board {args.host}; ctrl+c ends)")
    if not args.no_open:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
