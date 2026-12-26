"""Create a Windows candidate in an empty directory. Never register or publish it."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

from stage_magiccore import EXE_HASH, digest, require, stage

ROOT = Path(__file__).resolve().parents[2]
HOST = "com.magicproxy.host"
ID = "gpkpglcfdlodjbabgjackonmfpemaomg"
DOCS = ["README.md", "LICENSE", "SECURITY.md", "app/README.md", "app/setup.ps1", "app/setup.bat",
        "app/uninstall.bat", "docs/SECURITY.md", "docs/PRIVACY.md", "docs/HOW-IT-WORKS.md",
        "docs/USER-GUIDE-RU.md", "docs/CHANGELOG.md", "docs/README.md", "docs/ARCHITECTURE.md",
        "docs/PROTOCOL.md", "docs/CONTRIBUTING.md"]


def run(*args):
    subprocess.run(args, cwd=ROOT, check=True)


def validate_extension():
    manifest = json.loads((ROOT / "extension/manifest.json").read_text("utf-8"))
    prefix = hashlib.sha256(base64.b64decode(manifest["key"])).hexdigest()[:32]
    require("".join(chr(97 + int(c, 16)) for c in prefix) == ID, "Extension ID changed")
    files = json.loads((ROOT / "dev/tests/extension-files.json").read_text())
    actual = {p.relative_to(ROOT / "extension").as_posix() for p in (ROOT / "extension").rglob("*") if p.is_file()}
    require(set(files) == actual and len(files) == len(actual), "Extension allowlist drift")
    require(f'const NATIVE_HOST_NAME = "{HOST}"' in (ROOT / "extension/src/common/constants.js").read_text("utf-8"),
            "Wrong extension channel")
    return files, manifest["version"]


def compile_installer(compiler, work, assets, version):
    script = work / "app/installer/magicproxy.iss"
    require("{param:ExtractForQA|}" in script.read_text("utf-8"), "Missing extraction mode")
    require("https://github.com/MagicMaxLabs/MagicProxy/releases/tag/v{#AppVersion}" in script.read_text("utf-8"),
            "Installer must open the matching GitHub release")
    run(compiler, "/Q", f"/O{assets}", f"/DAppVersion={version}", f"/DCoreSHA={EXE_HASH}", script)
    installer = assets / f"MagicProxy-Setup-{version}.exe"
    extracted = work.parent / "extracted"
    # InitializeSetup exits before the installation phase, including registry writes.
    result = subprocess.run([installer, "/VERYSILENT", "/SUPPRESSMSGBOXES", f"/ExtractForQA={extracted}"],
                            cwd=work, timeout=90)
    require(result.returncode in (1, 2), f"Unexpected extraction exit {result.returncode}")
    for source in ["app/bin/magicproxy-host.exe", "app/bin/magicproxy-core.exe", f"app/installer/{HOST}.json",
                   "app/MagicCore/THIRD-PARTY-NOTICES.txt", "app/MagicCore/sbom.cdx.json", "LICENSE"]:
        name = "LICENSE.txt" if source == "LICENSE" else Path(source).name
        require(digest(extracted / name) == digest(work / source), "Installer mismatch: " + name)
    native = json.loads((extracted / f"{HOST}.json").read_text("utf-8"))
    require(native["name"] == HOST and native["path"] == "magicproxy-host.exe"
            and native["allowed_origins"] == [f"chrome-extension://{ID}/"], "Incorrect host registration")
    return installer


def build(archive, compiler, output):
    files, version = validate_extension()
    require(version == "0.4.1", "Review the core pins and download URL before changing version")
    require(os.environ.get("GOTOOLCHAIN", "") in ("", "go1.26.12", "local"), "Use Go 1.26.12")
    os.environ.update(GOWORK="off", GOFLAGS="", CGO_ENABLED="0", GOOS="windows", GOARCH="amd64", GOAMD64="v1")
    toolchain = subprocess.check_output(["go", "env", "GOVERSION"], cwd=ROOT / "app/src", text=True).strip()
    require(toolchain == "go1.26.12", "Expected Go 1.26.12")
    require(not output.exists(), "Use a fresh output directory")
    assets, work = output / "github", output / "staging"
    assets.mkdir(parents=True)
    stage(archive, work / "app")
    graphics = [
        "docs/design/banner-dark.png", "docs/design/interface-dark.png", "docs/design/connections-dark.png",
        "docs/design/by-magicmax-dark.svg", "docs/design/by-magicmax-light.svg",
    ]
    for path in DOCS + graphics + ["extension/" + name for name in files]:
        (work / path).parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(ROOT / path, work / path)
    run("pwsh", "-NoProfile", "-File", "dev/scripts/build.ps1", "-Version", version,
        "-OutputDirectory", work / "app/bin")
    portable = assets / f"MagicProxy-windows-amd64-{version}.zip"
    with zipfile.ZipFile(portable, "x", zipfile.ZIP_DEFLATED) as z:
        for path in sorted(work.rglob("*")):
            if path.is_file():
                z.write(path, path.relative_to(work).as_posix())
    (work / "app/installer").mkdir()
    for name in ["magicproxy.iss", f"{HOST}.json"]:
        shutil.copyfile(ROOT / "app/installer" / name, work / "app/installer" / name)
    installer = compile_installer(compiler, work, assets, version)
    # GitHub installs need the public key for the registered native host ID.
    unpacked = assets / f"MagicProxy-Extension-{version}.zip"
    with zipfile.ZipFile(unpacked, "x", zipfile.ZIP_DEFLATED) as z:
        for name in sorted(files):
            z.write(work / "extension" / name, name)
    with zipfile.ZipFile(unpacked) as z:
        require(sorted(z.namelist()) == sorted(files), "Unexpected GitHub extension files")
        for name in files:
            require(z.read(name) == (ROOT / "extension" / name).read_bytes(), "Extension mismatch: " + name)
    store = output / f"MagicProxy-Chrome-Web-Store-{version}.zip"
    run("pwsh", "-NoProfile", "-File", "dev/scripts/pack-extension.ps1", "-OutputPath", store, "-Version", version)
    run(sys.executable, "-B", "dev/tests/package_check.py", store, "--version", version)
    with zipfile.ZipFile(portable) as z, zipfile.ZipFile(store) as web:
        for name in files:
            first, second = z.read("extension/" + name), web.read(name)
            if name == "manifest.json":
                first, second = json.loads(first), json.loads(second)
                first.pop("key")
            require(first == second, "Extension variants differ: " + name)
        require(z.testzip() is None, "Damaged ZIP")
        require(hashlib.sha256(z.read("app/bin/magicproxy-core.exe")).hexdigest() == EXE_HASH, "Wrong engine")
        with zipfile.ZipFile(archive) as upstream:
            for name in upstream.namelist():
                if name not in ("SHA256SUMS.txt", "windows-amd64/magic-core.exe"):
                    require(z.read("app/MagicCore/" + name) == upstream.read(name), "Missing notice: " + name)
    (assets / "SHA256SUMS.txt").write_text("".join(
        f"{digest(path)}  {path.name}\n" for path in [installer, unpacked, portable]), encoding="ascii", newline="\n")
    print("Verified Windows candidate", version)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--core", type=Path, required=True)
    parser.add_argument("--compiler", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    opts = parser.parse_args()
    build(opts.core.resolve(), opts.compiler.resolve(), opts.output.resolve())
