"""Only packaged routing modules. No production service worker or Native Messaging."""
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory

from playwright.sync_api import sync_playwright


def probe_extension(source, folder):
    manifest = {
        "manifest_version": 3, "name": "MagicProxy local route QA", "version": "1",
        "permissions": ["privacy", "proxy"], "background": {"service_worker": "qa.js", "type": "module"},
    }
    folder.mkdir()
    (folder / "manifest.json").write_text(json.dumps(manifest), "utf-8")
    (folder / "qa.js").write_text(
        'import * as proxy from "./src/lib/proxy.js"; globalThis.proxy = proxy;', "utf-8")
    for module in ["src/common/constants.js", "src/lib/proxy.js", "src/lib/i18n.js"]:
        (folder / module).parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(source / module, folder / module)


def check_routes(source, port, seen, record):
    with TemporaryDirectory(prefix="mp-route-") as work, sync_playwright() as pw:
        ext = Path(work) / "probe"
        probe_extension(source, ext)
        context = pw.chromium.launch_persistent_context(
            Path(work) / "profile", channel="chromium", headless=True,
            args=[f"--disable-extensions-except={ext}", f"--load-extension={ext}",
                  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"])
        context.set_default_timeout(7000)
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
            page = context.pages[0]
            settings = """async () => [
                (await chrome.proxy.settings.get({})).value.mode,
                (await chrome.privacy.network.webRTCIPHandlingPolicy.get({})).value
            ]"""
            previous = worker.evaluate(settings)
            for mode in ["all", "rules"]:
                name = mode + ".invalid"
                args = dict(mode=mode, port=port, rules={"proxyDomains": [name]})
                result = worker.evaluate("args => proxy.apply(args)", args)
                record(mode + " WebRTC policy", result["webrtcGuarded"] and
                       worker.evaluate(settings)[1] == "disable_non_proxied_udp")
                response = page.goto("http://" + name + "/")
                record(mode + " SOCKS receives hostname without local resolution",
                       response.text() == "audit-tunnel" and [name, 80] in seen)
            worker.evaluate("() => proxy.clear()")
            record("OFF restores previous proxy and WebRTC policy", worker.evaluate(settings) == previous)
        finally:
            context.close()
