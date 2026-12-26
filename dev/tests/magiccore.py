"""Extra assertions for the extracted magiccore host and its controlled SOCKS peer."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import subprocess
import threading
import time


class LocalSite(BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.hits += 1
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"only-local")

    def log_message(self, *args):
        pass


def next_sample(client, previous=0):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        state = client.request("status")["result"]
        if not state["running"]:
            raise RuntimeError("The core exited while waiting for traffic")
        counters = state["traffic"]
        if counters and counters["elapsedMs"] > previous:
            return counters
        time.sleep(0.15)
    raise TimeoutError("No fresh traffic sample")


def check_magiccore(client, version, payload, seen, work, record):
    if (version.get("engine"), version["host"], version["singbox"]) != ("MagicCore", "0.4.1", "0.1.1"):
        raise ValueError("Not the packaged magiccore")
    port = payload["inbound"]["port"]
    if client.request("ping")["result"].get("coreUpdateApproved") is not False:
        raise ValueError("Unexpected update policy")
    record("updater cannot install a legacy engine", not client.request("updateCore")["ok"])
    reply = client.request("networkAdapters", timeout=15)
    if not reply.get("ok"):
        raise RuntimeError(f"Network adapter query failed: {reply.get('error', 'unknown error')}")
    detected = reply["result"]
    adapters = detected["names"]
    record("physical adapter selection available", isinstance(adapters, list))
    record("Ethernet hint matches an active interface or is empty",
           detected["ethernet"] == "" or detected["ethernet"] in adapters)
    ws = {"type": "vless", "server": "test.invalid", "port": 443,
          "uuid": "11111111-2222-4333-8444-555555555555",
          "transport": {"type": "ws", "host": "test.invalid", "path": "/test"},
          "tls": {"enabled": True, "serverName": "test.invalid", "alpn": ["http/1.1"],
                  "utls": {"enabled": True, "fingerprint": "chrome"}}}
    record("WS over verified TLS accepts Chrome hint", client.request("test", {"profile": ws})["ok"])
    if adapters:
        selected = detected["ethernet"] or adapters[0]
        bound = dict(ws, bindInterface=selected)
        record("bound WS passes core validation", client.request("test", {"profile": bound})["ok"])
    unavailable = dict(ws, bindInterface="UnavailableDummy")
    record("absent adapter fails without system fallback",
           client.request("checkConnection", {"profile": unavailable})["result"]["code"] == "adapter_unavailable")
    invalid = dict(ws, uuid="invalid")
    record("rejected profile is not reported as launch failure",
           client.request("checkConnection", {"profile": invalid})["result"]["code"] == "invalid_config")

    def fetch(url, http=False):
        option = "--proxy" if http else "--socks5-hostname"
        return subprocess.run(["curl.exe", "-q", "--noproxy", "", option, f"127.0.0.1:{port}",
                               "--max-time", "4", "-fsS", url],
                              capture_output=True, timeout=6).stdout

    cfg = json.loads((work / "config.json").read_bytes())
    record("only local mixed inbound", len(cfg["inbounds"]) == 1 and
           cfg["inbounds"][0]["listen"] == "127.0.0.1" and cfg["inbounds"][0]["type"] == "mixed")
    record("system route omits interface binding", "bind_interface" not in cfg["outbounds"][0])
    record("explicit LAN routes and proxy DNS", cfg["route"]["final"] == "proxy" and
           any(r.get("ip_is_private") and r["outbound"] == "direct" for r in cfg["route"]["rules"]) and
           any(".lan" in r.get("domain_suffix", []) and r["outbound"] == "direct" for r in cfg["route"]["rules"]) and
           cfg["dns"]["servers"][0]["detour"] == "proxy")
    for http in (False, True):
        hostname = "http.invalid" if http else "socks.invalid"
        content = fetch("http://" + hostname + "/", http)
        record("upstream receives " + hostname, content == b"audit-tunnel" and [hostname, 80] in seen)

    sample = next_sample(client, next_sample(client)["elapsedMs"])
    record("both directions counted", sample["uploadBytes"] > 0 and sample["downloadBytes"] > 0)
    with HTTPServer(("127.0.0.1", 0), LocalSite) as site:
        site.hits = 0
        threading.Thread(target=site.serve_forever, daemon=True).start()
        try:
            count = len(seen)
            content = fetch(f"http://127.0.0.1:{site.server_port}/")
            after = next_sample(client, sample["elapsedMs"])
            record("local route bypasses peer and counters", content == b"only-local" and
                   len(seen) == count and site.hits == 1 and
                   all(sample[k] == after[k] for k in ("uploadBytes", "downloadBytes")))
        finally:
            site.shutdown()

    bad = {"type": "shadowsocks", "server": "invalid.example", "method": "not-a-cipher",
           "port": 1080, "password": "fixture"}
    for label, change in (
        ("adapter", {"profile": dict(payload["profile"], bindInterface="UnavailableDummy")}),
        ("invalid cipher", {"profile": bad}),
        ("bad DNS", {"routing": {"remoteDns": "invalid.invalid"}}),
    ):
        rejected = client.request("start", dict(payload, **change))
        state = client.request("status")["result"]
        record(label + " refused without changing live session",
               not rejected["ok"] and state["running"] and state["port"] == port and
               next_sample(client)["session"] == sample["session"])
    record("old route still serves bytes after rejected changes",
           fetch("http://retained.invalid/") == b"audit-tunnel" and ["retained.invalid", 80] in seen)
    if adapters:
        for label, change in (
            ("QUIC", {"transport": {"type": "quic"}}),
            ("WireGuard", {"type": "wireguard"}),
            ("ShadowTLS", {"shadowtls": {"version": 3}}),
        ):
            error = client.request("test", {"profile": dict(bound, **change)})
            record(label + " refuses adapter", error.get("code") == "adapter_unsupported")
        started = client.request("start", dict(payload, profile=bound))
        outbound = json.loads((work / "config.json").read_bytes())["outbounds"][0]
        record("core gets original server and adapter without relay", started["ok"] and
               outbound.get("bind_interface") == selected and outbound["server"] == ws["server"] and
               outbound["server_port"] == ws["port"])
        record("core gets native Chrome uTLS and WS parameters",
               outbound.get("tls", {}).get("utls") == ws["tls"]["utls"] and
               outbound["tls"]["server_name"] == ws["tls"]["serverName"] and
               outbound["tls"]["alpn"] == ws["tls"]["alpn"] and
               outbound["transport"]["headers"]["Host"] == ws["transport"]["host"] and
               outbound["transport"]["path"] == ws["transport"]["path"])
    return sample["session"]
