"""Local diagnostics tests. Pass an unpacked extension path to test the release ZIP."""
import argparse
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
import ui_preview


class LocalUI(ui_preview.PreviewHandler):
    def log_message(self, *args):
        pass


def check_default_theme(page, base):
    page.emulate_media(color_scheme="light")
    page.goto(f"{base}#advanced")
    select = page.locator("#themeSelect")
    root = page.locator("html")
    expect(select).to_have_value("dark")
    expect(root).to_have_attribute("data-magic-theme", "dark")
    for choice in ("light", "system"):
        select.select_option(choice)
        page.reload()
        expect(select).to_have_value(choice)
        expect(root).to_have_attribute("data-magic-theme", "light")
    page.emulate_media(color_scheme="dark")
    expect(root).to_have_attribute("data-magic-theme", "dark")
    page.emulate_media(color_scheme="light")
    expect(root).to_have_attribute("data-magic-theme", "light")
    print("PASS dark default and saved light/system themes")


def check_page(page, base, lang, theme):
    page.set_default_timeout(5000)
    get = lambda name: page.locator("#" + name)
    page.set_viewport_size({"width": 360, "height": 640})
    page.goto(f"{base}?state=on&theme={theme}&lang={lang}#servers")
    for button, field in [("addBtn", "editorName"), ("openImport", "importBox")]:
        get(button).focus()
        page.keyboard.press("Enter")
        expect(get(field)).to_be_focused()
        assert page.locator("dialog[open]").evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        if field == "importBox":
            get(field).fill("https://subscriptions.example/test")
            page.evaluate("chrome.permissions = {request: () => new Promise(resolve => window.grant = resolve)}")
            get("importBtn").click()
        page.keyboard.press("Escape")
        expect(get(button)).to_be_focused()
    page.evaluate("window.grant(true)")
    get("openImport").click()
    expect(get("importBox")).to_have_value("")
    expect(get("importBtn")).to_be_enabled()
    page.keyboard.press("Escape")
    page.set_viewport_size({"width": 1024, "height": 768})
    page.goto(f"{base}?state=on&theme={theme}&lang={lang}&clockTimeout#diagnostics")
    expect(get("clock-message")).to_be_visible()
    expect(get("clock-retry")).to_contain_text("Asia/Tokyo")
    get("clock-retry").click()
    expect(get("browser-clock-status")).to_contain_text("Asia/Tokyo")
    expect(get("clock-alert")).to_be_hidden()
    get("browser-clock-stop").click()
    expect(get("browser-clock-status")).to_be_empty()
    page.goto(f"{base}?state=on&theme={theme}&lang={lang}&ipv6#diagnostics")
    expect(get("auto-geo-zone")).to_be_enabled()
    get("auto-geo-zone").check()
    get("environment-check").click()
    expect(get("expected-zone")).to_have_value("Asia/Tokyo")
    expect(get("environment-check")).to_be_enabled()
    expect(get("webrtc-verdict")).not_to_be_empty()
    get("tab-ip").evaluate("el => el.closest('details').open = true")
    for value, key in [("2001:0db8:0::1", "environmentIpMatch"), ("192.0.2.1", "environmentIpFamilies"),
                       ("2001:db8::2", "environmentIpMismatch"), ("127.0.0.999", "environmentIpInvalid")]:
        get("tab-ip").fill(value)
        expect(get("tab-comparison")).to_have_text(page.evaluate("k => chrome.i18n.getMessage(k)", key))
    page.locator("#clock-controls summary").first.click()
    get("browser-clock-start").click()
    expect(get("trial-comparison")).not_to_be_empty()
    get("browser-clock-stop").click()
    expect(get("trial-comparison")).to_be_empty()
    get("environment-check").click()
    expect(get("environment-check")).to_be_enabled()
    expect(get("expected-zone")).to_have_value("Asia/Tokyo")
    get("zone-search").fill("new york")
    get("expected-zone").select_option("America/New_York")
    expect(get("auto-geo-zone")).not_to_be_checked()
    get("environment-check").click()
    expect(get("environment-check")).to_be_enabled()
    expect(get("expected-zone")).to_have_value("America/New_York")
    get("use-geo-zone").click()
    page.evaluate("() => {on=false; geoClockId=undefined}")
    expect(get("expected-zone")).to_have_value("")
    expect(get("browser-clock-start")).to_be_disabled()
    expect(get("exit-ip")).not_to_contain_text("2001:db8")
    page.locator('[data-section="advanced"]').click()
    expect(get("defaultAdapter")).to_have_value("@auto")
    expect(page.locator("#defaultAdapter option:checked")).to_contain_text("Ethernet")
    get("defaultAdapter").select_option("Ethernet")
    get("reloadAdapters").click()
    expect(get("reloadAdapters")).to_be_enabled()
    expect(get("defaultAdapter")).to_have_value("Ethernet")
    expect(get("adapterVersionWarning")).to_be_hidden()
    page.goto(f"{base}?state=on&lang={lang}&wifiOnly#advanced")
    expect(page.locator("#defaultAdapter option:checked")).to_contain_text(
        page.evaluate("chrome.i18n.getMessage('adapterSystem')"))
    page.locator('[data-section="servers"]').click()
    expect(get("autoConnectionCheck")).to_be_checked()
    get("autoConnectionCheck").uncheck()
    expect(get("autoConnectionCheck")).not_to_be_checked()
    page.goto(f"{base}?state=on&lang={lang}&adapter=&checksOff#advanced")
    expect(get("defaultAdapter")).to_be_enabled()
    expect(get("defaultAdapter")).to_have_value("")
    page.locator('[data-section="servers"]').click()
    expect(get("autoConnectionCheck")).to_be_enabled()
    expect(get("autoConnectionCheck")).not_to_be_checked()
    page.goto(f"{base}?state=on&lang={lang}&store#advanced")
    expect(get("adapterVersionWarning")).to_contain_text("0.3.0")
    expect(get("adapterVersionWarning")).to_contain_text("0.4.1")
    page.goto(f"{base}?state=on&lang={lang}&geoFail#diagnostics")
    get("auto-geo-zone").check()
    get("environment-check").click()
    expect(get("environment-check")).to_be_enabled()
    expect(get("expected-zone")).to_have_value("")
    expect(get("geo-action")).to_be_hidden()
    get("expected-zone").select_option("Etc/GMT-5")
    expect(get("expected-time")).to_be_visible()
    print("PASS", lang, theme, "clock, automatic/manual, stale IP, IPv6, ICE, adapters, GeoIP fallback")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--extension", type=Path, default=ui_preview.EXTENSION)
    ui_preview.EXTENSION = parser.parse_args().extension.resolve()
    with ThreadingHTTPServer(("127.0.0.1", 0), LocalUI) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(channel="chromium")
        errors = []
        page = browser.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        check_default_theme(page, f"http://127.0.0.1:{server.server_port}/src/options/options.html")
        for locale, appearance in [("ru", "dark"), ("en", "light")]:
            check_page(page, f"http://127.0.0.1:{server.server_port}/src/options/options.html", locale, appearance)
        assert not errors, errors
        browser.close()
        server.shutdown()
