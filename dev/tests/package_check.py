"""Validate a store ZIP without uploading it. No third-party Python dependencies."""
import argparse, hashlib, json, re, zipfile
from pathlib import Path
parser = argparse.ArgumentParser()
parser.add_argument('zip')
parser.add_argument('--version')
args = parser.parse_args()
errors = []
with zipfile.ZipFile(args.zip) as archive:
    names = archive.namelist()
    allowlist = json.loads((Path(__file__).resolve().parent/'extension-files.json').read_text())
    if set(names) != set(allowlist): errors.append('package differs from extension allowlist')
    if len(names) != len(set(names)): errors.append('duplicate ZIP entries')
    for name in names:
        if '\\' in name or name.startswith('/') or '..' in name.split('/') or re.match(r'^[A-Za-z]:',name):
            errors.append('unsafe/nonportable path: '+name)
        if any(p in {'.git','tools','keys','node_modules'} for p in name.split('/')):
            errors.append('development/private directory: '+name)
        if re.search(r'\.(exe|pem|key|bak|log)$|~$',name,re.I): errors.append('unexpected asset: '+name)
    manifest = json.loads(archive.read('manifest.json').decode('utf-8-sig'))
    expected = {'activeTab','proxy','privacy','storage','nativeMessaging','alarms'}
    if set(manifest.get('permissions',[])) != expected: errors.append('permission set changed')
    if manifest.get('host_permissions') or manifest.get('content_scripts'): errors.append('host permissions/content scripts present')
    if manifest.get('optional_host_permissions') != ['https://*/*']: errors.append('subscription host scope changed')
    if args.version and manifest['version'] != args.version: errors.append('wrong version')
    if 'key' in manifest: errors.append('store package still contains key')
    refs = [manifest['background']['service_worker'], manifest['action']['default_popup'],manifest['options_ui']['page']]
    refs += list(manifest.get('icons',{}).values())
    for ref in refs:
        if ref not in names: errors.append('missing referenced asset: '+ref)
    locales = {locale:json.loads(archive.read(f'_locales/{locale}/messages.json')) for locale in ['en','ru']}
    if set(locales['en']) != set(locales['ru']): errors.append('locale keys differ')
    for name in names:
        if name.endswith(('.html','.js','.json')):
            content = archive.read(name).decode('utf-8-sig')
            if '-----BEGIN PRIVATE KEY-----' in content or '-----BEGIN RSA PRIVATE KEY-----' in content:
                errors.append('private key marker: '+name)
print(json.dumps({'zip':str(Path(args.zip).resolve()),'sha256':hashlib.sha256(Path(args.zip).read_bytes()).hexdigest(),
                  'version':manifest['version'],'files':len(names),'errors':errors},indent=2))
if errors: raise SystemExit(1)
