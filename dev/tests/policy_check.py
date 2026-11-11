import argparse, hashlib, json, re
from pathlib import Path
root = Path(__file__).resolve().parents[2]
policy = (root/'app/src/internal/updater/policy.go').read_text(encoding='utf8')
parser = argparse.ArgumentParser()
parser.add_argument('--require-approved', action='store_true')
parser.add_argument('--bundle-dir', type=Path)
args = parser.parse_args()
approved = re.search(r'ApprovedForDistribution\s*=\s*(true|false)',policy)[1] == 'true'
status = (root/'app/third-party/sing-box/DISTRIBUTION-STATUS').read_text().strip()
assert status in {'approved','blocked'} and approved == (status == 'approved'), 'Distribution approval drift'
bundle = json.loads((root/'app/third-party/sing-box/BUNDLE.json').read_text(encoding='utf-8'))
assert bundle['status'] in {'candidate', 'approved'}, 'Unknown bundle status'
assert re.fullmatch(r'[0-9a-f]{64}', bundle['binarySHA256']), 'Invalid bundle SHA-256'
if args.require_approved:
    assert bundle['status'] == 'approved', 'Publication blocked: Windows core bundle has not passed release acceptance'
if args.bundle_dir:
    build = json.loads((args.bundle_dir/'build.json').read_text(encoding='utf-8-sig'))
    assert build['version'] == bundle['version'], 'Built core version differs from bundle policy'
    with (args.bundle_dir/'magicproxy-core.exe').open('rb') as executable:
        actual = hashlib.file_digest(executable, 'sha256').hexdigest()
    assert build['binarySHA256'] == actual == bundle['binarySHA256'], 'Built core hash differs from bundle policy'
version = re.search(r'ApprovedVersion\s*=\s*"([^"]+)"',policy)[1]
digest = re.search(r'ApprovedSHA256\s*=\s*"([^"]+)"',policy)[1]
assert version == (root/'app/third-party/sing-box/VERSION').read_text().strip().removeprefix('v'), 'Core version policy drift'
assert digest == (root/'app/third-party/sing-box/SHA256-windows-amd64').read_text().strip(), 'Archive hash policy drift'
files = json.loads((root/'dev/tests/extension-files.json').read_text())
assert len(files) == len(set(files)), 'Duplicate package paths'
actual = {p.relative_to(root/'extension').as_posix() for p in (root/'extension').rglob('*') if p.is_file() and 'tools' not in p.parts}
assert actual == set(files), 'Authored extension differs from packaging allowlist'
print('Core policy and extension allowlist PASS')
