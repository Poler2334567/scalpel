// Cowork: a guest sees and edits the project of a host in their own Scalpel, over a direct encrypted connection between the two windows (WebRTC).
// The guest's window sends its requests to the host's window, which passes on only those listed in ALLOWED. The guest's AIs answer questions of the host's team on the guest's computer.
// A public server (PeerJS) only helps the two find each other. It never gets the second half of the code, and both sides use that half to prove that nobody sits in between.
const home = window.fetch.bind(window), json = d => new TextEncoder().encode(JSON.stringify(d)), parse = b => b.length ? JSON.parse(new TextDecoder().decode(b)) : {};
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', PIECE = 16000;
const ALLOWED = {GET: ['/settings', '/library', '/source', '/finished.glb', '/layout', '/model.glb', '/before.glb', '/textured.glb', '/state', '/messages', '/message.jpg', '/team'], POST: ['/layout', '/source', '/message', '/import', '/team']};
export const cleanCode = t => t.toUpperCase().replace(/[^A-Z0-9]/g, '');
const newCode = () => [...crypto.getRandomValues(new Uint8Array(20))].map(n => LETTERS[n % 32]).join('');
export const pretty = c => c.match(/.{1,5}/g).join('-');
const prints = d => [...d.sdp.matchAll(/^a=fingerprint:(\S+ \S+)/gm)].map(m => m[1].toUpperCase()).sort()[0] || '';
async function proof(secret, side, c) { // both sides know the secret and see the same two certificates, unless somebody sits in between
  const pc = c.peerConnection, mine = prints(pc.localDescription), theirs = prints(pc.remoteDescription); if (!mine || !theirs) throw Error('The connection has no certificate.');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']), sum = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode([side, ...[mine, theirs].sort()].join('|')));
  return [...new Uint8Array(sum)].map(n => n.toString(16).padStart(2, '0')).join('');
}

// Requests in both directions over one channel. A frame: number of the request, kind (0 request, 1 its body, 2 answer, 3 its body, 4 a short notice), data
class Link {
  constructor(c, serve, notice) { Object.assign(this, {c, serve, notice, next: 1, waiting: new Map(), coming: new Map(), open: true}); c.on('data', d => { try { this.take(new Uint8Array(d)); } catch (e) { c.close(); } }); const end = () => { if (!this.open) return; this.open = false; for (const w of this.waiting.values()) w.no(Error('The connection was closed.')); this.waiting.clear(); this.ended?.(); }; c.on('close', end); c.on('error', end); c.on('iceStateChanged', s => ['failed', 'closed'].includes(s) && end()); }
  async send(id, kind, data = new Uint8Array()) {
    const ch = this.c.dataChannel; while (this.open && ch.bufferedAmount > 1e6) await new Promise(r => setTimeout(r, 15)); if (!this.open || ch.readyState !== 'open') throw Error('The connection was closed.');
    const f = new Uint8Array(5 + data.length); new DataView(f.buffer).setUint32(0, id); f[4] = kind; f.set(data, 5); this.c.send(f.buffer);
  }
  async body(id, kind, data) { for (let i = 0; i < data.length; i += PIECE) await this.send(id, kind, data.subarray(i, i + PIECE)); }
  tell(d) { if (this.open) this.send(0, 4, json(d)).catch(() => {}); }
  async call(method, path, body = new Uint8Array()) { const id = this.next++, done = new Promise((ok, no) => this.waiting.set(id, {ok, no})); done.catch(() => {}); await this.send(id, 0, json({method, path, size: body.length})); await this.body(id, 1, body); return done; }
  take(f) {
    const id = new DataView(f.buffer, f.byteOffset).getUint32(0), kind = f[4], data = f.slice(5); if (kind === 4) return this.notice?.(parse(data));
    const w = this.waiting.get(id), box = kind < 2 ? this.coming : null;
    if (kind === 0 || kind === 2) {
      const head = parse(data), size = +head.size || 0; if (size < 0 || size > (kind ? 400e6 : 60e6) || kind === 0 && this.coming.size > 20) throw Error('Too big.');
      const part = {head, size, got: 0, all: []}; if (kind === 0) box.set(id, part); else if (w) w.part = part; if (!size) this.done(id, kind, part); return;
    }
    const part = kind === 1 ? box.get(id) : w?.part; if (!part) return; part.all.push(data); part.got += data.length; if (part.got > part.size) throw Error('Too much data.'); if (part.got === part.size) this.done(id, kind, part);
  }
  async done(id, kind, part) {
    const body = new Uint8Array(part.size); let at = 0; for (const p of part.all) { body.set(p, at); at += p.length; }
    if (kind >= 2) { const w = this.waiting.get(id); this.waiting.delete(id); return w?.ok({...part.head, body}); }
    this.coming.delete(id); let a; try { a = await this.serve(part.head.method, String(part.head.path), body); } catch (e) { a = {status: 500, type: 'application/json', body: json({error: String(e.message || e)})}; }
    try { await this.send(id, 2, json({status: a.status, type: a.type, size: a.body.length})); await this.body(id, 3, a.body); } catch (e) {} // gone meanwhile
  }
}
const no = (error, status = 403) => ({status, type: 'application/json', body: json({error})});
const local = async (method, path, body) => { const r = await home(path, {method, ...(method === 'POST' && {body})}); return {status: r.status, type: r.headers.get('Content-Type') || '', body: new Uint8Array(await r.arrayBuffer())}; };
async function connect(id) {
  await import('/vendor/Peer.js'); return new Promise((ok, bad) => { const p = new window.Peer(id, {debug: 0}); p.once('open', () => ok(p)); p.once('error', e => { p.destroy(); bad(Error(e.type === 'network' || e.type === 'server-error' ? 'There is no connection to the meeting server. Check the internet.' : e.message)); }); });
}
const opened = (c, ms) => new Promise((ok, bad) => { const t = setTimeout(() => bad(Error('No connection could be made. A strict network or firewall may be in the way.')), ms); c.on('open', () => { clearTimeout(t); ok(); }); c.on('error', bad); });
const first = c => new Promise((ok, bad) => { const t = setTimeout(() => bad(Error('No answer.')), 15000); c.once('data', d => { clearTimeout(t); try { ok(parse(new Uint8Array(d))); } catch (e) { bad(e); } }); });
const name30 = t => String(t || '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 30) || 'Guest';

// ---- the host ----
export class Host {
  constructor(name, version, asks, changed, notice) { Object.assign(this, {name: name30(name), version, asks, changed, notice, people: [], code: '', on: false}); }
  async start() {
    this.code = newCode(); this.peer = await connect('scalpel-' + this.code.slice(0, 8).toLowerCase()); this.on = true; this.peer.on('connection', c => this.greet(c).catch(() => c.close())); this.peer.on('disconnected', () => setTimeout(() => { if (this.on && this.peer.disconnected && !this.peer.destroyed) this.peer.reconnect(); }, 3000)); this.peer.on('error', () => {});
    await this.share(); this.carry(); this.changed();
  }
  async greet(c) {
    const hello = first(c); hello.catch(() => {}); await opened(c, 20000); const h = await hello, secret = this.code.slice(8), say = d => c.send(json(d).buffer); // hello and this answer are plain; everything after goes through Link
    if (h.proof !== await proof(secret, 'guest', c)) return c.close();
    if (h.version !== this.version) { say({error: `Both of you need the same version of Scalpel. The host has ${this.version}, you have ${String(h.version).slice(0, 20)}.`}); return setTimeout(() => c.close(), 1000); }
    let name = name30(h.name); while ([this.name, 'You', 'Scalpel', ...this.people.map(p => p.name)].includes(name)) name += ' 2';
    if (this.people.length >= 2 || !await this.asks(name)) { say({error: this.people.length >= 2 ? 'This session is full.' : 'The host did not let you in.'}); return setTimeout(() => c.close(), 1000); }
    if (!this.on || !c.open || this.people.length >= 2) return c.close();
    const p = {name, agents: []}; p.link = new Link(c, (m, path, body) => this.serve(p, m, path, body), d => this.hear(p, d)); p.link.ended = () => { this.people = this.people.filter(x => x !== p); this.share(); this.changed(name + ' left.'); };
    say({ok: true, proof: await proof(secret, 'host', c), host: this.name, name}); this.people.push(p); await this.share(); this.changed(name + ' joined.'); // said first: whatever comes before it would be read as the answer
  }
  hear(p, d) {
    if (Array.isArray(d.agents)) { p.agents = d.agents.slice(0, 6).map(a => ({id: `${p.name}:${String(a.id).slice(0, 20)}`, kind: String(a.id).slice(0, 20), title: `${String(a.title).slice(0, 20)} (${p.name})`})); return void this.share().then(() => this.changed()); }
    this.notice(p.name, d);
  }
  share() { return local('POST', '/cowork', JSON.stringify({on: this.people.length > 0, agents: this.people.flatMap(p => p.agents.map(({id, title}) => ({id, title})))})); }
  async serve(p, method, path, body) {
    const url = new URL(path, 'http://x'), q = url.searchParams; if (!ALLOWED[method]?.includes(url.pathname) || !path.startsWith('/') || path.startsWith('//')) return no('Guests cannot do that.');
    if (url.pathname === '/settings') { const d = await (await home('/settings')).json(); return {status: 200, type: 'application/json', body: json({settings: {team: {agents: Object.fromEntries(Object.entries(d.settings.team?.agents || {}).map(([k, a]) => [k, {on: a.on, access: a.access}]))}, dev: false, auto_update: false}, project: d.project, version: d.version, who: d.who, sculta_path: 'x', folder: '', update: {state: ''}, sending: {busy: false}})}; }
    if (url.pathname === '/state') { for (const k of ['s', 'e']) q.set(k, '1000000000000'); q.delete('w'); const a = await local('GET', '/state?' + q), d = parse(a.body); return {...a, body: json({...d, shot: {id: 0}, edit: {id: 0}, update: {state: ''}, sending: {busy: false}})}; } // pictures and AI edits are the host's window's work
    if (url.pathname === '/messages') { const a = await local('GET', '/messages'), d = parse(a.body); return {...a, body: json({...d, messages: d.messages.map(({picture, ...l}) => ({...l, picture: !!picture}))})}; }
    if (method === 'POST' && ['/message', '/team'].includes(url.pathname)) body = json({...parse(body), by: p.name});
    return local(method, url.pathname + (q.size === 0 ? '' : '?' + q), body);
  }
  async carry() { // brings the team's questions to the guest who owns that AI, and the answers back
    while (this.on) {
      let all = []; try { all = await (await home('/cowork')).json(); } catch (e) { await new Promise(r => setTimeout(r, 1000)); }
      for (const {n, kind, ...ask} of all) (async () => {
        const p = this.people.find(x => x.agents.some(a => a.id === kind)); let d;
        try { if (!p) throw Error('Its owner left.'); d = parse((await p.link.call('POST', '/ask', json({...ask, kind: p.agents.find(a => a.id === kind).kind}))).body); } catch (e) { d = {error: e.message}; }
        await home('/cowork', {method: 'POST', body: JSON.stringify({answer: n, text: d.text, error: d.error, blind: d.blind})});
      })();
    }
  }
  tell(d) { this.people.forEach(p => p.link.tell(d)); }
  stop() { this.on = false; this.people.forEach(p => p.link.c.close()); this.people = []; this.peer?.destroy(); this.code = ''; return this.share(); }
}

// ---- the guest ----
export const guest = {on: false, host: '', name: '', agents: [], asked: 0, most: 40, notice: null, ended: null, lost: false};
export async function join(code, name, version) {
  code = cleanCode(code); if (code.length !== 20) throw Error('A code has 20 letters and numbers.'); const peer = await connect(undefined);
  try {
    const c = peer.connect('scalpel-' + code.slice(0, 8).toLowerCase(), {reliable: true, serialization: 'raw'}); await Promise.race([opened(c, 20000), new Promise((_, bad) => peer.once('error', e => bad(Error(e.type === 'peer-unavailable' ? 'Nobody has a session with this code right now.' : e.message))))]);
    const answer = new Promise((ok, bad) => { c.once('data', d => { try { ok(parse(new Uint8Array(d))); } catch (e) { bad(e); } }); c.once('close', () => bad(Error('The host closed the connection. Check the code.'))); }); c.send(json({proof: await proof(code.slice(8), 'guest', c), name: name30(name), version}).buffer);
    const a = await answer; if (!a.ok) throw Error(String(a.error || 'The host did not let you in.').slice(0, 300)); if (a.proof !== await proof(code.slice(8), 'host', c)) throw Error('This is not the host the code belongs to, so nothing was sent.');
    const link = guest.link = new Link(c, answerHost, d => guest.notice?.(d)); link.ended = () => { guest.lost = true; home('/cowork', {method: 'POST', body: '{"drop":true}'}); guest.ended?.(); }; Object.assign(guest, {on: true, host: name30(a.host), name: name30(a.name)});
    window.fetch = async (input, options = {}) => { // from here on this window talks to the host's Scalpel
      const url = new URL(input instanceof Request ? input.url : input, location.href); if (url.origin !== location.origin || !/^https?:$/.test(url.protocol)) return home(input, options);
      const b = options.body, body = b === undefined || b === null ? undefined : new Uint8Array(await new Response(b).arrayBuffer()), r = await link.call(options.method || 'GET', url.pathname + url.search, body); return new Response(r.body, {status: r.status, headers: {'Content-Type': r.type || 'application/octet-stream'}});
    };
  } catch (e) { peer.destroy(); throw e; }
}
async function answerHost(method, path, body) { // the only thing a host can ask of this computer
  if (method !== 'POST' || path !== '/ask') return no('Not allowed.'); const d = parse(body); if (!guest.agents.some(a => a.id === d.kind)) return no('This AI is not shared.');
  if (guest.asked >= guest.most) return no(`The limit of ${guest.most} questions for shared AIs is used up.`); guest.asked++; guest.changed?.(); return local('POST', '/ask', JSON.stringify({kind: d.kind, prompt: d.prompt, pictures: d.pictures}));
}
export const lend = agents => { guest.agents = agents; guest.link.tell({agents: agents.map(({id, title}) => ({id, title}))}); };
export const atHome = home;
