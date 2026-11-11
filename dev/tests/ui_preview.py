"""Serve real extension screens with isolated browser API fixtures, never a live proxy.

Usage: python dev/tests/ui_preview.py --port 8766
The fixture script is injected by this server only. It is not an extension asset.
"""
import argparse
import json
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

ROOT = Path(__file__).resolve().parents[2]
EXTENSION = ROOT / "extension"
FIXTURE = Path(__file__).with_name("ui-fixture.js")

class PreviewHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(EXTENSION), **kwargs)

    def send_content(self, content, content_type):
        data = content.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/__fixture.js":
            locale = parse_qs(urlsplit(self.path).query).get("lang", ["ru"])[0]
            locale = "en" if locale == "en" else "ru"
            messages = (EXTENSION / "_locales" / locale / "messages.json").read_text(encoding="utf-8")
            return self.send_content("const messages = " + messages + ";\n" + FIXTURE.read_text(encoding="utf-8"), "text/javascript; charset=utf-8")
        if path in {"/src/popup/popup.html", "/src/options/options.html", "/src/onboarding/onboarding.html"}:
            locale = parse_qs(urlsplit(self.path).query).get("lang", ["ru"])[0]
            locale = "en" if locale == "en" else "ru"
            content = (EXTENSION / path.lstrip("/")).read_text(encoding="utf-8")
            content = content.replace("<head>", '<head><script src="/__fixture.js?lang=' + locale + '"></script>')
            return self.send_content(content, "text/html; charset=utf-8")
        # Serve only shipped, non-secret extension resources. No directory listing.
        allowlist = json.loads((ROOT / "dev/tests/extension-files.json").read_text())
        if path.lstrip("/") not in allowlist:
            self.send_error(404)
            return
        super().do_GET()

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()
    ThreadingHTTPServer(("127.0.0.1", args.port), PreviewHandler).serve_forever()
