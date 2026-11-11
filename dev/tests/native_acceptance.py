"""Offline sandbox for a host built from audited sources; no browser/registry mutation."""
import argparse, json, os, queue, shutil, socket, struct, subprocess, threading, time
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--host', required=True)
args = parser.parse_args()
results = []
def record(name, ok, details=None):
    results.append({'name': name, 'pass': bool(ok), 'details': details})

def receive(sock, n):
    data = b''
    while len(data) < n:
        part = sock.recv(n-len(data))
        if not part: raise EOFError()
        data += part
    return data

class Client:
    def __init__(self):
        self.p = subprocess.Popen([str(Path(args.host).resolve())], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.q = queue.Queue(); self.events = []; self.seq = 0
        def reader():
            try:
                while True:
                    hdr = self.p.stdout.read(4)
                    if len(hdr) != 4: break
                    n = struct.unpack('<I', hdr)[0]
                    self.q.put(json.loads(self.p.stdout.read(n)))
            except Exception as exc: self.q.put({'reader_error': str(exc)})
        threading.Thread(target=reader, daemon=True).start()
    def request(self, typ, payload=None, timeout=8):
        self.seq += 1; rid = str(self.seq)
        body = json.dumps({'id':rid,'type':typ,'payload':payload or {}}).encode()
        self.p.stdin.write(struct.pack('<I',len(body))+body); self.p.stdin.flush()
        until = time.monotonic()+timeout
        while time.monotonic() < until:
            msg = self.q.get(timeout=max(.01,until-time.monotonic()))
            if msg.get('event'): self.events.append(msg)
            elif msg.get('id') == rid: return msg
        raise TimeoutError(typ)
    def close(self):
        if self.p.poll() is None:
            self.p.stdin.close()
            try: self.p.wait(timeout=5)
            except subprocess.TimeoutExpired: self.p.kill(); self.p.wait(timeout=5)

upstream = socket.socket(); upstream.bind(('127.0.0.1',0)); upstream.listen()
upstream_port = upstream.getsockname()[1]
probe_upstream = socket.socket(); probe_upstream.bind(('127.0.0.1',0)); probe_upstream.listen()
seen = []; seen_probes = []; stop = threading.Event()
def connection(sock, observations):
    try:
        sock.settimeout(5)
        version, methods = receive(sock,2); receive(sock,methods)
        sock.sendall(b'\x05\x00')
        ver, cmd, _, atyp = receive(sock,4)
        if atyp == 1: address = socket.inet_ntoa(receive(sock,4))
        elif atyp == 3: address = receive(sock,receive(sock,1)[0]).decode()
        elif atyp == 4: address = socket.inet_ntop(socket.AF_INET6,receive(sock,16))
        else: raise ValueError(atyp)
        port = struct.unpack('!H',receive(sock,2))[0]; observations.append([address,port])
        sock.sendall(b'\x05\x00\x00\x01\x7f\x00\x00\x01\x00\x50')
        sock.recv(4096)
        sock.sendall(b'HTTP/1.1 200 OK\r\nContent-Length: 12\r\nConnection: close\r\n\r\naudit-tunnel')
    except (OSError,EOFError): pass
    finally: sock.close()
def accept(listener, observations):
    listener.settimeout(.3)
    while not stop.is_set():
        try: sock,_ = listener.accept()
        except socket.timeout: continue
        except OSError: break
        threading.Thread(target=connection,args=(sock,observations),daemon=True).start()
for listener, observations in ((upstream, seen), (probe_upstream, seen_probes)):
    threading.Thread(target=accept, args=(listener, observations), daemon=True).start()

clients = []
try:
    c = Client(); clients.append(c)
    record('version response',c.request('version').get('ok'))
    profile = {'type':'socks','server':'127.0.0.1','port':upstream_port,'socksVersion':'5'}
    record('valid config check',c.request('test',{'profile':profile}).get('ok'))
    work = Path(os.environ['TEMP'])/'magicproxy'/('host-'+str(c.p.pid))
    record('check.json removed',not (work/'check.json').exists())
    payload = {'profile':profile,'inbound':{'listen':'127.0.0.1','port':0},'routing':{'final':'proxy'}}
    start = c.request('start',payload); port = start['result']['port']
    time.sleep(.25)
    record('core listening',c.request('status')['result']['running'])
    curl = subprocess.run(['curl.exe','--noproxy','','--socks5-hostname',f'127.0.0.1:{port}',
                           '--max-time','5','-sS','http://198.51.100.10/'],capture_output=True,text=True,timeout=8)
    record('HTTP body traverses controlled upstream',curl.returncode == 0 and curl.stdout=='audit-tunnel',{'upstream_requests':seen})
    payload['inbound']['port'] = port
    again = c.request('start',payload)
    record('restart keeps port',again.get('result',{}).get('port')==port)
    seen_before = len(seen)
    result = c.request('checkConnection', {'profile': profile, 'activeOnly': True}, timeout=15)
    record('active connection check traverses existing tunnel and rejects non-TLS response',
           result.get('result', {}).get('code') == 'probe_failed'
           and ['api64.ipify.org', 443] in seen[seen_before:]
           and c.request('status')['result']['port'] == port)
    other_profile = {**profile, 'port': probe_upstream.getsockname()[1]}
    result = c.request('checkConnection', {'profile': other_profile}, timeout=35)
    active = c.request('status')['result']
    record('checking another profile leaves the active core running',
           result.get('result', {}).get('code') == 'probe_failed'
           and ['api64.ipify.org', 443] in seen_probes
           and active['running'] and active['port'] == port
           and not list(work.glob('connection-*')))
    record('deliberate stop no unexpected state',not any(e.get('event')=='state' for e in c.events))
    record('stop response',c.request('stop').get('ok'))
    record('config removed on stop',not (work/'config.json').exists())
    seen_before = len(seen)
    result = c.request('checkConnection', {'profile': profile}, timeout=35)
    record('offline profile check uses temporary core and cleans up',
           result.get('result', {}).get('code') == 'probe_failed'
           and ['api64.ipify.org', 443] in seen[seen_before:]
           and not c.request('status')['result']['running']
           and not list(work.glob('connection-*')))
    c.close(); record('work directory removed on EOF',not work.exists())
    c2 = Client(); clients.append(c2)
    start2 = c2.request('start',payload); port2 = start2['result']['port']; time.sleep(.25)
    c2.p.kill(); c2.p.wait(timeout=5); time.sleep(.3)
    with socket.socket() as s:
        s.settimeout(.5); record('Job Object closes core after host kill',s.connect_ex(('127.0.0.1',port2)) != 0)
    # Defect observation, not expected PASS: start replies before core rejects config.
    c3 = Client(); clients.append(c3)
    bad = {'type':'shadowsocks','server':'proxy.example','port':443,'method':'not-a-cipher','password':'dummy'}
    bad_reply = c3.request('start',{'profile':bad,'inbound':{'port':0}})
    time.sleep(.4); bad_status = c3.request('status')['result']
    record('invalid startup is rejected before success',not bad_reply.get('ok') and not bad_status['running'],
           {'start_ok':bad_reply.get('ok'),'running_after':bad_status['running'],'expectation':'start returns an error for invalid core config'})
finally:
    for c in clients:
        c.close()
        work_parent = (Path(os.environ['TEMP'])/'magicproxy').resolve()
        own_work = (work_parent/('host-'+str(c.p.pid))).resolve()
        # Only the directories belonging to processes created by this invocation.
        if c.p.poll() is not None and own_work.parent == work_parent and own_work.name == f'host-{c.p.pid}' and own_work.is_dir():
            shutil.rmtree(own_work)
    stop.set(); upstream.close(); probe_upstream.close()

print(json.dumps({'results':results},ensure_ascii=False,indent=2))
if any(not r['pass'] for r in results): raise SystemExit(1)
