#!/usr/bin/env python3
"""Local test server for the web page: no flashing needed to try changes in web/.

    python3 tools/serve_page.py                         # page only
    python3 tools/serve_page.py --board matrix3479.local   # page + a real board

Then open http://localhost:8000 . The page (/, /style.css, /app.js, /fonts.js) is made fresh from web/ (and the font headers) on
every request, exactly as tools/build_web_page.py packs it for the board, so a
reload in the browser shows every edit.

Everything else (/state, /image, /drawing/save, ...) goes to the board given
with --board: the page then works as on the board itself (panels,
saving drawings), only with the page code from this folder. A board login
(user + password) is asked by the browser as usual.

Without --board those requests get an error (503, "no board"): the page shows its
"the board answered with an error" note, Pixels cannot save on the board, but drawing, the tools, layers, undo, downloads
and the browser's own copy of the drawing all work.

Run python3 tools/build_web_page.py (and flash) only when the board itself
should get the new page.
"""
import argparse
import http.client
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_web_page as page  # noqa: E402  (its writing only runs as a script)

ROUTES = {
    "/": ("PAGE_HTML", "text/html; charset=utf-8"),
    "/index.html": ("PAGE_HTML", "text/html; charset=utf-8"),
    "/settings": ("PAGE_HTML", "text/html; charset=utf-8"),
    "/style.css": ("PAGE_CSS", "text/css; charset=utf-8"),
    "/app.js": ("PAGE_JS", "application/javascript; charset=utf-8"),
    "/fonts.js": ("PAGE_FONTS", "application/javascript; charset=utf-8"),
    "/licenses": ("PAGE_LICENSES", "text/plain; charset=utf-8"),
}
# headers that belong to one connection, not passed on
HOP = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailers",
       "transfer-encoding", "upgrade", "host", "content-length", "accept-encoding"}


class Handler(BaseHTTPRequestHandler):
    board = None
    lang = page.DEFAULT_LANG
    timeout_s = 25

    def log_message(self, fmt, *args):
        if not self.path.startswith(("/state", "/image")):   # these come many times a second
            sys.stderr.write("%s %s\n" % (self.command, self.path))

    def send(self, status, body, content_type, extra=None):
        data = body.encode("utf-8") if isinstance(body, str) else body
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for key, value in (extra or []):
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def page(self):
        path = self.path.split("?")[0]
        if path in ROUTES:
            name, content_type = ROUTES[path]
            try:
                text = page.page_parts(self.lang)[name]
            except Exception as error:   # a broken font header or so: say it on the page
                return self.send(500, "build failed: %s" % error, "text/plain; charset=utf-8") or True
            self.send(200, text, content_type)
            return True
        return False

    def to_board(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        if not self.board:
            # plain text, not JSON: the page takes it like a board that is not there
            # (a JSON {"ok": false} would be read as the answer)
            return self.send(503, "no board: start tools/serve_page.py with --board <name>.local", "text/plain; charset=utf-8")
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
        try:
            connection = http.client.HTTPConnection(self.board, timeout=self.timeout_s)
            connection.request(self.command, self.path, body=body, headers=headers)
            reply = connection.getresponse()
            data = reply.read()
        except OSError as error:
            return self.send(502, json.dumps({"ok": False, "error": "the board %s does not answer (%s)" % (self.board, error)}),
                             "application/json")
        extra = [(k, v) for k, v in reply.getheaders() if k.lower() not in HOP and k.lower() != "content-type"]
        self.send(reply.status, data, reply.getheader("Content-Type", "application/octet-stream"), extra)
        connection.close()

    def do_GET(self):
        if not self.page():
            self.to_board()

    def do_HEAD(self):
        self.do_GET()

    def do_POST(self):
        self.to_board()

    def do_PUT(self):
        self.to_board()

    def do_DELETE(self):
        self.to_board()


def main():
    parser = argparse.ArgumentParser(description="Serve the web page from web/ locally (optionally with a real board behind it).")
    parser.add_argument("--board", help="the board's address, e.g. matrix3479.local or 192.168.4.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--lang", default=page.DEFAULT_LANG, choices=page.languages(), help="language of the page (default %(default)s)")
    parser.add_argument("--host", default="127.0.0.1", help="0.0.0.0 to open it from other devices too")
    args = parser.parse_args()
    Handler.board = args.board
    Handler.lang = args.lang
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    where = "with the board " + args.board if args.board else "without a board (saving / panels give an error)"
    print("Page from web/ at http://%s:%d  -  %s. Ctrl + C stops." % ("localhost" if args.host == "127.0.0.1" else args.host, args.port, where))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
