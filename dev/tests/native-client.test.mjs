import assert from 'node:assert/strict';
const sessions = [];
globalThis.chrome = {runtime:{lastError:null,connectNative(){
 const messages=[], disconnects=[];
 const session={messages,disconnects,sent:[],
  onMessage:{addListener(fn){messages.push(fn);}},
  onDisconnect:{addListener(fn){disconnects.push(fn);}},
  disconnect(){},postMessage(msg){this.sent.push(msg);}};
 sessions.push(session); return session;
}}};
const client = await import('../../extension/src/lib/native.js');
const first = client.request('ping').catch(error => error);
client.disconnect();
assert.match((await first).message, /disconnected/);
const next = client.request('ping');
const active = sessions.at(-1);
for (const listener of sessions[0].disconnects) listener();
assert.equal(client.connect(), active, 'old disconnect must not invalidate a new session');
for (const listener of sessions[0].messages) listener({event:'state',payload:{running:false}});
for (const listener of active.messages) listener({id:active.sent[0].id,ok:true,result:{pong:true}});
assert.deepEqual(await next,{pong:true});
const timedOut = client.request('updateCore',{},5).catch(error => error);
assert.match((await timedOut).message,/timeout/);
assert.equal(client.isConnected(),false);
const recovered = client.request('ping');
const replacement = sessions.at(-1);
for (const listener of active.disconnects) listener();
assert.equal(client.connect(),replacement);
for (const listener of replacement.messages) listener({id:replacement.sent[0].id,ok:true,result:{pong:true}});
assert.deepEqual(await recovered,{pong:true});
client.disconnect();
console.log('PASS native session isolation, disconnect rejection and update timeout recovery');

const boundProfile = { bindInterface: "Ethernet" };
const legacyStart = client.native.start({ profile: boundProfile }).catch(error => error);
const legacyHost = sessions.at(-1);
const adapterRequest = legacyHost.sent[0];
assert.equal(adapterRequest.type, "checkNetworkAdapter");
legacyHost.messages[0]({ id: adapterRequest.id, ok: false, error: "unknown request type: checkNetworkAdapter" });
assert.equal((await legacyStart).code, "adapter_unsupported");
assert.equal(legacyHost.sent.length, 1, "an older host must never start a bound profile");

client.disconnect();
const boundCheck = client.native.checkConnection(boundProfile, false);
const newHost = sessions.at(-1);
newHost.messages[0]({ id: newHost.sent[0].id, ok: true, result: { available: true } });
await Promise.resolve();
assert.equal(newHost.sent[1].type, "checkConnection");
assert.equal(newHost.sent[1].payload.profile.bindInterface, "Ethernet");
newHost.messages[0]({ id: newHost.sent[1].id, ok: true, result: { code: "probe_failed" } });
assert.deepEqual(await boundCheck, { code: "probe_failed" });
client.disconnect();
console.log("PASS adapter validation precedes bound operations and rejects a legacy host");
