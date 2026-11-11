"""Check downloaded release checksums and portable contents; never run installer."""
import argparse, hashlib, json, re, zipfile
from pathlib import Path
parser=argparse.ArgumentParser(); parser.add_argument('directory'); parser.add_argument('--version',required=True)
args=parser.parse_args(); folder=Path(args.directory); errors=[]; hashes=[]
raw=(folder/'SHA256SUMS.txt').read_bytes()
if b'\r' in raw: errors.append('checksum file must use LF only')
expected = {
    'MagicProxy-Setup.exe': 'installer',
    'MagicProxy-windows-amd64.zip': 'portable',
    'MagicProxy-Core-source.zip': '.',
}
required = {'MagicProxy-Setup.exe', 'MagicProxy-windows-amd64.zip'}
seen = set()
for line in raw.decode('ascii').splitlines():
    match=re.fullmatch(r'([0-9a-fA-F]{64})\s+\*?([A-Za-z0-9._-]+)',line)
    if not match: errors.append('malformed checksum line'); continue
    sha, name = match.groups()
    if name not in expected:
        errors.append('unexpected checksum entry: '+name)
        continue
    if name in seen:
        errors.append('duplicate checksum entry: '+name)
        continue
    seen.add(name)
    f = folder/name
    if not f.exists():
        f = folder/expected[name]/name
    actual=hashlib.sha256(f.read_bytes()).hexdigest() if f.exists() else None
    hashes.append({'file':name,'matches':actual==sha.lower(),'sha256':actual})
    if actual!=sha.lower(): errors.append('checksum mismatch '+name)
portable=folder/'portable/MagicProxy-windows-amd64.zip'
if not portable.exists(): portable=folder/'MagicProxy-windows-amd64.zip'
with zipfile.ZipFile(portable) as z:
    names=z.namelist(); manifest=json.loads(z.read('extension/manifest.json'))
    if manifest['version']!=args.version: errors.append('portable version mismatch')
    core_files = {'app/bin/sing-box.exe', 'app/bin/magicproxy-core.exe'} & set(names)
    if len(core_files) != 1: errors.append('portable package must contain one core executable')
    if 'app/bin/magicproxy-core.exe' in core_files:
        required.add('MagicProxy-Core-source.zip')
    for f in ['app/bin/magicproxy-host.exe','app/setup.ps1','app/core-download.ps1','app/setup.bat','app/uninstall.bat',
              'app/third-party/sing-box/LICENSE','app/third-party/sing-box/GPL-3.0.txt','app/third-party/sing-box/README.md','app/third-party/sing-box/VERSION']:
        if f not in names: errors.append('missing '+f)
    for name in names:
        if '\\' in name or '..' in name.split('/') or name.startswith('/'): errors.append('bad path '+name)
        if any(p in {'.git','keys','tools','scripts','workspace','dev','_launch'} for p in name.split('/')): errors.append('private/dev path '+name)
    if len(names)!=len(set(names)): errors.append('duplicate ZIP entries')
    notices=z.read('app/third-party/sing-box/VERSION').decode().strip()
for name in sorted(required - seen):
    errors.append('missing checksum entry: '+name)
if 'MagicProxy-Core-source.zip' in required and (folder/'MagicProxy-Core-source.zip').is_file():
    with zipfile.ZipFile(folder/'MagicProxy-Core-source.zip') as archive:
        for name in ['LICENSE', 'GPL-3.0.txt', 'go.mod', 'go.sum', 'MAGICPROXY-BUILD.md', 'MAGICPROXY-BUILD.json']:
            if name not in archive.namelist(): errors.append('missing core source file: '+name)
        if 'MAGICPROXY-BUILD.json' in archive.namelist():
            build = json.loads(archive.read('MAGICPROXY-BUILD.json'))
            with zipfile.ZipFile(portable) as bundle:
                with bundle.open('app/bin/magicproxy-core.exe') as core:
                    actual = hashlib.file_digest(core, 'sha256').hexdigest()
            if build.get('binarySHA256') != actual or build.get('version') != notices.removeprefix('v'):
                errors.append('bundled core does not match corresponding source metadata')
print(json.dumps({'version':manifest['version'],'bundledCore':notices,'hashes':hashes,
                  'checksumLFOnly':b'\r' not in raw,'errors':errors},indent=2))
if errors: raise SystemExit(1)
