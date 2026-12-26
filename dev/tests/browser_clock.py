"""Exercise the actual host via a temporary Chromium. No registration or live profiles."""
from tempfile import TemporaryDirectory
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from uuid import uuid4

from playwright.sync_api import sync_playwright


CLOCK = "[Intl.DateTimeFormat().resolvedOptions().timeZone, -new Date().getTimezoneOffset()]"
PAGE = f"""<script>
window.first = {CLOCK};
const w = new Worker(URL.createObjectURL(new Blob(['postMessage({CLOCK})'],
    {{type: 'text/javascript'}})));
w.onmessage = e => {{window.workerClock = e.data; w.terminate()}};
</script><iframe src="http://child.test/"></iframe>"""


class LocalProbe(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path in ("/shared.js", "/service.js"):
            self.send_response(200)
            self.send_header("Content-Type", "application/javascript")
            self.end_headers()
            event = "onconnect" if self.path == "/shared.js" else "onmessage"
            self.wfile.write(f"const first = {CLOCK}; self.{event} = e => e.ports[0].postMessage(first);".encode())
            return
        language = self.headers.get("Accept-Language", "").split(",")[0].split(";")[0]
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("X-Test-Language", language)
        self.end_headers()
        self.wfile.write(b"<!doctype html><title>Language probe</title>")

    def log_message(self, *args):
        pass


def check_local_page(context, expected, record):
    with ThreadingHTTPServer(("127.0.0.1", 0), LocalProbe) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        page = context.new_page()
        try:
            url = f"http://127.0.0.1:{server.server_port}/"
            context.route(url + "**", lambda route: route.continue_())
            response = page.goto(url)
            http = response.headers["x-test-language"]
            js = page.evaluate("navigator.language")
            record("HTTP and JavaScript language agree", http.lower() == js.lower(), {"http": http, "js": js})
            page.evaluate("""() => { void (async () => {
                const worker = new SharedWorker('/shared.js');
                window.shared = worker;
                worker.port.onmessage = e => window.sharedClock = e.data;
                await navigator.serviceWorker.register('/service.js');
                const registration = await navigator.serviceWorker.ready;
                const channel = new MessageChannel();
                channel.port1.onmessage = e => window.serviceClock = e.data;
                registration.active.postMessage('clock', [channel.port2]);
            })() }""")
            page.wait_for_function("window.sharedClock && window.serviceClock")
            record("shared worker first script", page.evaluate("window.sharedClock") == expected)
            record("service worker first script", page.evaluate("window.serviceClock") == expected)
            page.evaluate("async () => (await navigator.serviceWorker.ready).unregister()")
        finally:
            server.shutdown()
            page.close()


def local_page(route):
    if route.request.url == "http://parent.test/":
        route.fulfill(content_type="text/html", body=PAGE)
    elif route.request.url == "http://child.test/":
        route.fulfill(content_type="text/html", body=f"<script>window.first = {CLOCK}</script>")
    else:
        route.abort()


def check_clock(client, payload, record):
    with TemporaryDirectory(prefix="mp-clock-") as directory, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            directory, channel="chromium", headless=True,
            args=["--remote-debugging-port=0", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"])
        context.set_default_timeout(7000)
        context.route("**/*", local_page)
        other = context.browser.new_context()
        other.route("**/*", local_page)
        other.set_default_timeout(7000)
        try:
            old = context.pages[0]
            old.goto("http://parent.test/")
            baseline = old.evaluate(CLOCK)
            expected = ["Asia/Tokyo", 540] if baseline[0] != "Asia/Tokyo" else ["Asia/Kathmandu", 345]
            marker = "about:blank#magicproxy-timezone-" + str(uuid4())
            tab = context.new_page()
            tab.goto(marker)
            request = dict(marker=marker, dataDir=directory, zone=expected[0])
            started = client.request("browserClockStart", request, timeout=20)
            assert started.get("ok"), started.get("error")
            tab.goto("http://parent.test/")
            tab.wait_for_function("!!window.workerClock")
            record("single tab clock and unrelated tab", tab.evaluate("first") == expected and old.evaluate(CLOCK) == baseline)
            record("single tab worker and cross-site iframe", tab.evaluate("workerClock") == expected
                   and tab.frames[1].evaluate("first") == expected)
            client.request("browserClockStop")
            tab.reload()
            record("manual clock reset", tab.evaluate("first") == baseline)
            tab.goto(marker)
            started = client.request("browserClockStart", dict(request, profile=True, early=True), timeout=20)
            assert started.get("ok"), started.get("error")
            old.reload()
            record("previously open tab after reload", old.evaluate("first") == expected)
            new = context.new_page()
            new.goto("http://parent.test/")
            new.wait_for_function("!!window.workerClock")
            record("first script, worker and cross-site iframe", new.evaluate("first") == expected
                   and new.evaluate("workerClock") == expected and new.frames[1].evaluate("first") == expected)
            control = other.new_page()
            control.goto("http://parent.test/")
            record("separate browser context retains baseline", control.evaluate("first") == baseline)
            check_local_page(context, expected, record)
            client.request("stop")
            new.reload()
            record("proxy OFF restores system clock", new.evaluate("first") == baseline
                   and not client.request("browserClockStatus")["result"]["active"])
            assert client.request("start", payload)["ok"]
        finally:
            client.request("browserClockStop")
            other.close()
            context.close()
