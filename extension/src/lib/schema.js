// Validate before storage; sing-box check remains the authority for runtime support.
const TYPES = new Set(['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria2', 'hysteria', 'tuic', 'anytls', 'wireguard', 'ssh', 'socks', 'http']);
const STRINGS = new Set(['id','name','type','server','uuid','password','username','method','flow','socksVersion','privateKey','hostKey','serverName','fingerprint','publicKey','shortId','path','host','serviceName','congestionControl','udpRelayMode','peerPublicKey','preSharedKey','authStr']);
const NUMBERS = new Set(['port','alterId','upMbps','downMbps','mtu','version']);
const BOOLS = new Set(['enabled','insecure']);
const OBJECTS = new Set(['tls','utls','reality','transport','hysteria2','hysteria1','tuic','wireguard','shadowtls','obfs']);
export function normalizeHost(host) {
  return typeof host === 'string' ? host.trim().replace(/^\[([^\]]+)\]$/, '$1') : host;
}
function fail(field) { const e = new Error(`Invalid profile field: ${field}`); e.code = 'invalid_profile'; throw e; }
function fields(obj, prefix = '') {
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    const path = prefix + key;
    if (STRINGS.has(key) && typeof value !== 'string') fail(path);
    if (NUMBERS.has(key) && (!Number.isInteger(value) || value < 0)) fail(path);
    if (BOOLS.has(key) && typeof value !== 'boolean') fail(path);
    if (OBJECTS.has(key)) {
      // Hysteria v1 uses a string obfs, v2 uses an object.
      if (key === 'obfs' && prefix === 'hysteria1.' && typeof value === 'string') continue;
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path);
      fields(value, path + '.');
    }
    if (['alpn','localAddress'].includes(key) && (!Array.isArray(value) || value.some(v => typeof v !== 'string' || !v))) fail(path);
    if (key === 'reserved' && (!Array.isArray(value) || value.length !== 3 || value.some(v => !Number.isInteger(v) || v < 0 || v > 255))) fail(path);
    if (key === 'headers' && (!value || typeof value !== 'object' || Array.isArray(value) || Object.values(value).some(v => typeof v !== 'string'))) fail(path);
  }
}
export function validateProfile(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('profile');
  const p = structuredClone(input);
  if (p.bindInterface !== undefined && typeof p.bindInterface !== "string") fail("bindInterface");
  fields(p);
  p.server = normalizeHost(p.server);
  if (!TYPES.has(p.type)) fail('type');
  if (!p.server || /[\s\[\]\/\\?#@]/.test(p.server)) fail('server');
  if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535) fail('port');
  if (['vless','vmess','tuic'].includes(p.type) && !p.uuid) fail('uuid');
  if (['trojan','shadowsocks','hysteria2','tuic','anytls'].includes(p.type) && !p.password) fail('password');
  if (p.type === 'shadowsocks' && !p.method) fail('method');
  if (p.type === 'socks' && !['5','4','4a'].includes(p.socksVersion || '5')) fail('socksVersion');
  if (p.type === 'ssh' && (!p.hostKey || (!p.password && !p.privateKey))) fail('ssh credentials/hostKey');
  if (p.type === 'wireguard' && (!p.wireguard?.privateKey || !p.wireguard?.peerPublicKey || !p.wireguard?.localAddress?.length)) fail('wireguard');
  if (p.transport?.type && !['tcp','raw','none','ws','grpc','http','h2','httpupgrade','quic'].includes(p.transport.type)) fail('transport.type');
  if (p.transport && ['tcp','raw','none'].includes(p.transport.type)) delete p.transport;
  if (p.transport?.type === 'h2') p.transport.type = 'http';
  return p;
}
export function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => [k, canonical(value[k])]));
  return value;
}
export function connectionFingerprint(profile) {
  const { id, name, ...connection } = profile;
  return JSON.stringify(canonical(connection));
}

// Missing means inherit; an explicitly empty value means use the system route.
export function withDefaultAdapter(profile, { name, automatic }) {
  const { bindInterface: selected, ...connection } = profile;
  // MagicCore 0.1.1 cannot bind UDP transports or a ShadowTLS chain.
  // Only automatic mode chooses the system route on their behalf.
  const unsupported = ["wireguard", "tuic", "hysteria", "hysteria2"].includes(profile.type)
    || profile.transport?.type === "quic" || Boolean(profile.shadowtls);
  const bindInterface = selected ?? (automatic && unsupported ? "" : name);
  return bindInterface ? { ...connection, bindInterface } : connection;
}
