// The page in the Scalpel window: plays the AI's builds, and lets you lay out models and simple shapes.
// three.js 0.170 is kept in vendor/, with direct addresses, because the web engine on macOS 12 has no import maps.
import * as T from '/vendor/three.js';
import {OrbitControls} from '/vendor/OrbitControls.js';
import {TransformControls} from '/vendor/TransformControls.js';
import {GLTFLoader} from '/vendor/GLTFLoader.js';
import {RoomEnvironment} from '/vendor/RoomEnvironment.js';
import {Host, guest, join, lend, atHome, pretty} from '/cowork.js';
import {triangles, clean, toGlb, read, kindOf} from '/mesh.js';

const $ = i => document.getElementById(i), view = $('view'), sleep = ms => new Promise(r => setTimeout(r, ms));
const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z), press = (id, on) => $(id).ariaPressed = on;
const ask = new URLSearchParams(location.search), me = Math.random().toString(36).slice(2), myName = () => localStorage.getItem('my name') || '', main = !ask.has('open') && !ask.has('layout'); // only the main window shows builds of models it does not hold

// ---- settings that shape the page ----
// A guest's window: ?join, with the code kept aside so it is not in the address. Joining comes first, because everything below already talks to the host
const joinCode = sessionStorage.getItem('join') || ''; sessionStorage.removeItem('join');
if (ask.has('join')) {
  if (!joinCode) location.replace('/'); const own = await (await fetch('/settings')).json(); document.documentElement.dataset.theme = own.settings.theme; $('title').textContent = 'Joining'; $('sub').textContent = 'Waiting for your friend to let you in.';
  try { await join(joinCode, myName(), own.version); guest.theme = own.settings.theme; } catch (e) { sessionStorage.setItem('join failed', e.message || String(e)); location.replace('/'); await new Promise(() => {}); }
}
let cfg = await (await fetch('/settings')).json(), who = ''; const PROJECT = cfg.project, tint = n => getComputedStyle(document.documentElement).getPropertyValue('--' + n).trim();
function showWho(n) { who = n || 'AI'; document.querySelectorAll('.ai').forEach(e => e.textContent = who); }
if (guest.on) cfg.settings.theme = guest.theme; document.documentElement.dataset.theme = cfg.settings.theme; showWho(cfg.who);

// ---- scene ----
const r = new T.WebGLRenderer({antialias: true});
const SHARP = Math.min(devicePixelRatio, 2); r.setPixelRatio(SHARP); r.toneMapping = T.ACESFilmicToneMapping; r.toneMappingExposure = .62; view.prepend(r.domElement);
function studio() {
  const s = new T.Scene(); s.background = new T.Color(tint('bg')); s.environment = room; s.environmentIntensity = .55;
  s.add(new T.HemisphereLight(0xe6eeff, 0x5a5148, .9));
  const key = new T.DirectionalLight(0xfff2e2, 2); key.position.set(-1, 1.6, 1); s.add(key);
  const rim = new T.DirectionalLight(0xbcd6ff, 1); rim.position.set(1, .8, -1.2); s.add(rim); return s;
}
const room = new T.PMREMGenerator(r).fromScene(new RoomEnvironment(), .04).texture, sc = studio();
const cam = new T.PerspectiveCamera(30, 1, .001, 50), ctl = new OrbitControls(cam, r.domElement); ctl.enableDamping = true;
const HOME = V(-.62, .42, -.75).normalize(); cam.position.copy(HOME); // never on the target, or there is no direction to look in
let until = 0; const wake = () => until = performance.now() + 700; // draw only while something moves, to leave the Mac's power alone
ctl.addEventListener('change', () => { wake(); turning = performance.now() + 150; }); view.addEventListener('click', wake);
// While the camera turns and frames come late, draw at 70% of the resolution, and sharp again once it stops. late: how long to keep assuming this computer is too slow
let turning = 0, late = 0, soft = false, gap = 16, lastFrame = 0, size = [1, 1];
function pace(now) {
  const g = now - lastFrame; lastFrame = now; if (g > 100) gap = 16; else if (!soft) { gap += (Math.min(g, 40) - gap) * .12; if (gap > 20) late = now + 30000; }
  const want = now < turning && now < late; if (want !== soft) { soft = want; gap = 16; r.setPixelRatio(SHARP * (soft ? .7 : 1)); }
}
const fit = () => { const w = view.clientWidth, h = view.clientHeight; size = [w, h]; cam.aspect = w / h; cam.updateProjectionMatrix(); r.setSize(w, h); wake(); };
new ResizeObserver(fit).observe(view); fit();
let grid; function theme(t) { document.documentElement.dataset.theme = t; sc.background = new T.Color(tint('bg')); const old = grid; grid = new T.GridHelper(2, 40, tint('grid1'), tint('grid2')); if (old) { grid.position.copy(old.position); grid.visible = old.visible; sc.remove(old); old.dispose(); } sc.add(grid); wake(); }
theme(cfg.settings.theme);

// ---- camera ----
let follow = true, goal = null;
function setFollow(on) { follow = on; press('follow', on); }
function look(box, room = 1.15, dir) {
  if (box.isEmpty()) return;
  const c = box.getCenter(V()), s = box.getSize(V()).length() / 2;
  goal = {t: c, p: c.clone().addScaledVector((dir || cam.position.clone().sub(ctl.target)).normalize(), Math.max(s * room / Math.sin(Math.PI / 12) / Math.min(1, cam.aspect), .03))}; wake();
}
ctl.addEventListener('start', () => { goal = null; setFollow(false); });

// ---- boxes and measurements ----
// Payload_ groups are swappable and share one spot, so one shows at a time
const variants = o => { const a = []; o.traverse(n => /^Payload_/.test(n.name) && !a.some(p => p === n.parent) && a.push(n)); return a.filter(n => !/^Payload_/.test(n.parent?.name || '')); };
function boxOf(o) { // parts still waiting to be drawn count, hidden versions do not
  const b = new T.Box3(); o.updateWorldMatrix(true, true);
  (function walk(n) {
    if (n !== o && (n.userData.off || /^Payload_/.test(n.name) && !n.visible)) return;
    if (n.isMesh) { if (!n.geometry.boundingBox) n.geometry.computeBoundingBox(); b.union(n.geometry.boundingBox.clone().applyMatrix4(n.matrixWorld)); }
    n.children.forEach(walk);
  })(o); return b;
}
const everything = () => items.reduce((b, i) => b.union(boxOf(i.holder)), new T.Box3());
const line = color => { const l = new T.LineSegments(new T.BufferGeometry(), new T.LineBasicMaterial({color, depthTest: false, transparent: true})); l.renderOrder = 9; l.frustumCulled = false; sc.add(l); return l; };
const rulers = line(0x0b5cd6), frameBox = line(0xff7a33), labels = [...document.querySelectorAll('.dim')]; let marks = [], showDims = true;
function setLines(l, pts) { l.geometry.dispose(); l.geometry = new T.BufferGeometry().setFromPoints(pts); wake(); }
function measure(box, m) { // m turns the box with the object, so the numbers are its own size
  marks = []; const pts = [];
  if (box && !box.isEmpty()) {
    const a = box.min, b = box.max, g = box.getSize(V()).length() * .07, k = g * .35;
    const add = (p, q, tick, len) => { const all = [p, q, p.clone().sub(tick), p.clone().add(tick), q.clone().sub(tick), q.clone().add(tick)]; if (m) all.forEach(v => v.applyMatrix4(m)); pts.push(...all); marks.push([p.clone().lerp(q, .5), len]); };
    add(V(a.x, a.y - g, a.z), V(b.x, a.y - g, a.z), V(0, k, 0), b.x - a.x); add(V(a.x - g, a.y, a.z), V(a.x - g, a.y, b.z), V(k), b.z - a.z); add(V(b.x + g, a.y, a.z), V(b.x + g, b.y, a.z), V(k), b.y - a.y);
  }
  setLines(rulers, pts); labels.forEach((l, i) => l.textContent = marks[i] ? (marks[i][1] * 1000).toFixed(1) + ' mm' : '');
}
const toScreen = p => { const q = p.clone().project(cam); return [(q.x + 1) / 2 * size[0], (1 - q.y) / 2 * size[1], q.z < 1]; };

// ---- things in the view ----
// item: {id, kind: 'model' or a shape, ref, name, note, color, top, hole, variant, lock, guest, holder, body, base}
// guest = the AI's build that nobody has touched yet: it is not saved, and the next build replaces it
let items = [], sel = null, nextId = 1;
const byId = id => items.find(i => i.id === id), titles = {};
function baseBox(i) { const p = i.body.parent; if (p) p.remove(i.body); const b = boxOf(i.body); if (p) p.add(i.body); i.base = b; }
function setBody(i, body) { if (i.body) i.holder.remove(i.body); i.body = body; setLegs(body, i.legs === 'long'); if (!onDrone(body)) mounts(body, false); const v = variants(body); if (v.length) { if (!v.some(n => n.name === i.variant)) i.variant = v[0].name; v.forEach(n => n.visible = n.name === i.variant); } baseBox(i); i.holder.add(body); wireUp(i); }
function put(props, body) {
  const i = {note: '', name: props.ref ? titleOf(props.ref) : props.kind, lock: props.kind === 'model', ...props, id: props.id || nextId, holder: new T.Group()};
  nextId = Math.max(nextId, i.id + 1); i.holder.userData.item = i; setBody(i, body); sc.add(i.holder); items.push(i); return i;
}
function drop(i) { if (sel === i) select(null); if (playing === i) stopPlay(); sc.remove(i.holder); items = items.filter(x => x !== i); wake(); }
const titleOf = ref => titles[ref] || ref.replace(/_/g, ' ');

// models from the library, loaded once and shared
const cache = new Map();
function load(ref) {
  if (!cache.has(ref)) { const p = new GLTFLoader().loadAsync('/finished.glb?id=' + encodeURIComponent(ref)).then(g => g.scene); p.catch(() => cache.delete(ref)); cache.set(ref, p); }
  return cache.get(ref).then(s => own(s.clone()));
}
// a model can hold two sets of legs, one showing at a time
function setLegs(o, long) { for (const [n, on] of [['FrontLegs', !long], ['FrontTies', !long], ['LongLegs', long], ['LongTies', long]]) { const p = o.getObjectByName('LongLegs') && o.getObjectByName(n); if (p) { p.visible = on; p.userData.off = !on; } } }
// a real-size payload has a holder for each size of carrier, NAME_Mount10 and NAME_Mount15. Away from a carrier the first one shows
const mounts = (o, big) => o.traverse(n => { const m = /_Mount(10|15)$/.exec(n.name); if (m) { n.visible = (m[1] === '15') === big; n.userData.off = !n.visible; } });
const onDrone = o => !!o.getObjectByName('Fitted');
const own = o => { setLegs(o, false); if (!onDrone(o)) mounts(o, false); o.traverse(m => { if (m.isMesh) m.material = m.material.clone(); }); return o; }; // so wireframe on one does not touch the others

// Payloads that can be fitted to a model, all from the project's scalpel.json. payloads and switch: model names. fits: {carrier: how much payloads grow on it}; those with a Mount15 keep their real size.
// only: {payload: [the carriers that may choose it]}, all of them when it is not listed. A saved layout keeps what it has. was: old payload names in saved layouts. seats: payload name to [front, up], where the switch sits in metres on the small carrier; the switch box shows once a payload has one
// switch_arm: {model, at: {carrier: [x, y, z in mm, turn in degrees]}, skip: [payloads without it]}: instead of seats, a model that holds the switch in the same place for every payload, with a NAME_Mount10 and NAME_Mount15 group
const {payloads: PAY = '', switch: SWITCH = '', seats: SEATS = {}, switch_arm: ARM = null, fits: FITS = {}, only: ONLY = {}, was: WAS = {}, payload_names: PNAMES = {}, payload_group: GROUP = {prefix: 'Frag_', title: 'More'}, big_offset: BIG = [0, 0, 0]} = PROJECT;
$('n_switch').textContent = PROJECT.switch_title || 'Switch'; $('n_frags').textContent = GROUP.title + ' type';
const fittedOn = ref => items.filter(i => i.payload && (ref === PAY || [SWITCH, ARM?.model].includes(ref) && hasSwitch(i)));
const takesSwitch = i => ARM ? !!i.payload && !!ARM.at[i.ref] && !ARM.skip.includes(i.payload) : !!SEATS[i.payload], hasSwitch = i => takesSwitch(i) && i.switchOn !== false;
// the payload buttons follow the Payload_ groups in the code, so removing or renaming one there is enough
let payloadsSeen = null, payloadNames = [];
async function payloadList() {
  const all = await load(PAY).catch(() => null), now = cache.get(PAY);
  if (now !== payloadsSeen) { payloadsSeen = now; payloadNames = []; all?.traverse(n => { const m = /^Payload_(.+)/.exec(n.name); if (m && !payloadNames.includes(m[1])) payloadNames.push(m[1]); }); }
  return payloadNames;
}
const allowed = (i, n) => !ONLY[n] || ONLY[n].includes(i.ref);
async function payloadRow() {
  if (!payloadsSeen || cache.get(PAY) !== payloadsSeen) await payloadList(); const row = $('payloads'), can = payloadNames.filter(n => sel && allowed(sel, n)), key = can.join(), frags = can.filter(n => n.startsWith(GROUP.prefix)), now = sel?.payload || '';
  if (row.dataset.key !== key) { row.dataset.key = key; const button = (n, text) => { const b = document.createElement('button'); b.type = 'button'; b.dataset.payload = n; b.textContent = text || PNAMES[n] || n.replace(GROUP.prefix, '').replace(/_/g, ' '); b.onclick = async () => { const i = sel; i.payload = n; refresh(); await fitPayload(i); commit(); }; return b; };
    row.replaceChildren(button('', 'None'), ...can.filter(n => n === frags[0] || !frags.includes(n)).map(n => button(n, n === frags[0] && GROUP.title))); $('frags').replaceChildren(...frags.map(n => button(n))); }
  for (const b of row.children) b.ariaPressed = b.dataset.payload === now || b.dataset.payload === frags[0] && frags.includes(now);
  for (const b of $('frags').children) b.ariaPressed = b.dataset.payload === now; $('l_frags').hidden = !frags.includes(now);
}
const wearLegs = (i, l) => { i.legs = l; setLegs(i.body, l === 'long'); baseBox(i); refresh(); };
async function fitPayload(i) {
  let want = i.payload; const sw = hasSwitch(i), token = i.fitting = {}, k = FITS[i.ref], g = new T.Group(); g.name = 'Fitted';
  if (want) {
    const [all, limit, arm] = await Promise.all([load(PAY), sw ? load(SWITCH) : null, sw && ARM ? load(ARM.model) : null]); if (i.fitting !== token) return; // a newer choice won
    if (WAS[want] && !all.getObjectByName('Payload_' + want)) want = i.payload = WAS[want];
    const p = all.getObjectByName('Payload_' + want);
    if (p) {
      const real = !!p.getObjectByName(want + '_Mount15'); p.name = 'Fitted_' + want; p.visible = true; mounts(p, k > 1); g.add(p);
      if (!real) { p.scale.multiplyScalar(k); p.position.multiplyScalar(k); } else if (k > 1) p.position.add(V(...BIG)); // to the bigger carrier's holder rings
    }
    else { want = i.payload = ''; if (layoutName) save(); } // no longer in the code
    if (p && arm) { const [x, y, z, turn] = ARM.at[i.ref]; mounts(arm, k > 1); limit.position.set(x / 1000, z / 1000, -y / 1000); limit.rotation.y = turn * Math.PI / 180; g.add(arm, limit); }
    else if (p && limit) { limit.position.set(0, SEATS[want][1] * k, -SEATS[want][0] * k); g.add(limit); }
  }
  const old = i.body.getObjectByName('Fitted'); if (old) old.removeFromParent(); if (want) i.body.add(g); baseBox(i); wireUp(i); refresh();
}

const flat = g => { const n = g.index ? g.toNonIndexed() : g; n.computeVertexNormals(); return n; };
const SHAPES = { // every shape is 1 m across and centred, then scaled to its size
  cube(i) { const g = new T.BoxGeometry(1, 1, 1), p = g.attributes.position; for (let k = 0; k < p.count; k++) if (p.getY(k) > 0) { p.setX(k, p.getX(k) * i.top); p.setZ(k, p.getZ(k) * i.top); } return flat(g); },
  cylinder: i => new T.CylinderGeometry(.5 * i.top, .5, 1, 64),
  sphere: () => new T.SphereGeometry(.5, 48, 32),
  tube(i) { const s = new T.Shape().absarc(0, 0, .5, 0, Math.PI * 2), h = new T.Path().absarc(0, 0, .5 * i.hole, 0, Math.PI * 2, true); s.holes.push(h); return new T.ExtrudeGeometry(s, {depth: 1, bevelEnabled: false, curveSegments: 48}).translate(0, 0, -.5).rotateX(-Math.PI / 2); },
  wedge() { const s = new T.Shape([new T.Vector2(-.5, -.5), new T.Vector2(.5, -.5), new T.Vector2(.5, .5)]); return new T.ExtrudeGeometry(s, {depth: 1, bevelEnabled: false}).translate(0, 0, -.5).rotateY(Math.PI / 2); },
};
function shapeBody(i) { return new T.Mesh(SHAPES[i.kind](i), new T.MeshStandardMaterial({color: i.color, roughness: .6, side: T.DoubleSide})); }
const COLORS = ['#d9772b', '#3f8f5a', '#7a5bc4', '#c4405a', '#2a8fb0', '#b5962a'];
function addShape(kind) {
  keepGuests(); const all = everything(), floor = grid.position.y;
  const size = all.isEmpty() ? .1 : Math.max(.01, Math.round(all.getSize(V()).length() * 20) / 100 * .8); // about a sixth of what is there
  const p = {kind: kind === 'cone' ? 'cylinder' : kind, name: kind[0].toUpperCase() + kind.slice(1), color: COLORS[nextId % COLORS.length], top: kind === 'cone' ? 0 : 1, hole: .6};
  const i = put(p, shapeBody(p)); i.holder.scale.setScalar(size); i.holder.position.set(all.isEmpty() ? 0 : all.max.x + size * .7, floor + size / 2, 0);
  commit(); select(i); look(everything());
}
async function addModel(ref) {
  $('sub').textContent = `Opening ${titleOf(ref)}`; const body = await load(ref); keepGuests();
  const all = everything(), i = put({kind: 'model', ref}, body);
  if (!all.isEmpty()) i.holder.position.x = all.max.x - i.base.min.x + all.getSize(V()).length() * .08; // beside what is already here
  settle(); commit(); select(i); setFollow(false); look(everything()); heading();
}
function settle() { const b = everything(); if (!b.isEmpty()) grid.position.y = b.min.y; }
function heading() { if (!playing) { $('title').textContent = layoutName || (items.length === 1 ? items[0].name : 'New layout'); $('sub').textContent = items.length === 1 ? '1 object' : items.length + ' objects'; } document.title = (layoutName || (items.length === 1 && items[0].name) || 'Layout') + ' - Scalpel'; }

// ---- selecting, moving, turning, scaling ----
const giz = new TransformControls(cam, r.domElement); giz.setSize(.85); sc.add(giz.getHelper()); let from = null;
giz.addEventListener('change', wake);
giz.addEventListener('dragging-changed', e => { ctl.enabled = !e.value; if (e.value) { goal = null; setFollow(false); from = sel.holder.scale.clone(); } else commit(); });
giz.addEventListener('objectChange', () => {
  const s = sel.holder.scale;
  if (giz.mode === 'scale') { if (sel.lock) { const k = ['x', 'y', 'z'].map(a => s[a] / from[a]).sort((a, b) => Math.abs(b - 1) - Math.abs(a - 1))[0]; s.copy(from).multiplyScalar(k); } for (const a of 'xyz') s[a] = Math.max(Math.abs(s[a]), 1e-4); }
  refresh();
});
function mode(m) { giz.setMode(m); giz.setSpace(m === 'translate' ? 'world' : 'local'); press('move', m === 'translate'); press('rotate', m === 'rotate'); press('scale', m === 'scale'); wake(); }
function select(i) { sel = i; if (i) { giz.attach(i.holder); setFollow(false); tab('layout'); } else giz.detach(); refresh(); listItems(); }
const turned = i => { const s = i.holder.scale; return {box: new T.Box3(i.base.min.clone().multiply(s), i.base.max.clone().multiply(s)), m: new T.Matrix4().compose(i.holder.position, i.holder.quaternion, V(1, 1, 1))}; };
const EDGES = [[0, 1], [1, 3], [3, 2], [2, 0], [4, 5], [5, 7], [7, 6], [6, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
const num = v => String(Math.round(v * 100) / 100), deg = T.MathUtils.radToDeg, rad = T.MathUtils.degToRad;
function refresh() { // the orange box, the measurements and the fields
  const i = sel; for (const b of ['move', 'rotate', 'scale']) $(b).disabled = !i; $('undo').disabled = !past.length; $('props').hidden = !i; $('hint').hidden = !!i;
  if (!i) { setLines(frameBox, []); if (!playing) measure(items.length ? everything() : null); return; }
  const {box, m} = turned(i), {min: a, max: b} = box, c = [0, 1, 2, 3, 4, 5, 6, 7].map(k => V(k & 1 ? b.x : a.x, k & 2 ? b.y : a.y, k & 4 ? b.z : a.z).applyMatrix4(m));
  setLines(frameBox, EDGES.flatMap(e => e.map(k => c[k]))); measure(box, m);
  const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v; }, h = i.holder, z = i.base.getSize(V()).multiply(h.scale);
  set('p_name', i.name); set('p_note', i.note);
  set('pos_x', num(h.position.x * 1000)); set('pos_y', num(h.position.y * 1000)); set('pos_z', num(-h.position.z * 1000));
  set('rot_x', num(deg(h.rotation.x))); set('rot_y', num(deg(h.rotation.y))); set('rot_z', num(-deg(h.rotation.z)));
  set('size_x', num(z.x * 1000)); set('size_y', num(z.y * 1000)); set('size_z', num(z.z * 1000)); $('p_lock').checked = i.lock;
  $('f_payload').hidden = !FITS[i.ref]; if (FITS[i.ref]) payloadRow(); document.querySelectorAll('[data-legs]').forEach(b => b.ariaPressed = b.dataset.legs === (i.legs || 'short')); $('p_switch').checked = i.switchOn !== false; $('l_switch').hidden = !takesSwitch(i);
  const v = variants(i.body); $('f_variant').hidden = v.length < 2; $('p_variant').replaceChildren(...v.map(n => new Option(n.name.replace('Payload_', ''), n.name, false, n.name === i.variant)));
  $('f_top').hidden = i.kind !== 'cube' && i.kind !== 'cylinder'; $('f_hole').hidden = i.kind !== 'tube'; $('f_color').hidden = i.kind === 'model';
  if (i.kind !== 'model') { set('p_color', i.color); set('p_top', i.top * 100); set('p_hole', i.hole * 100); $('v_top').textContent = Math.round(i.top * 100) + '%'; $('v_hole').textContent = Math.round(i.hole * 100) + '%'; }
}
function listItems() { $('list').replaceChildren(...items.map(i => { const b = document.createElement('button'), c = document.createElement('i'), n = document.createElement('span'); c.style.background = i.color || '#e0e3e5'; n.textContent = i.name; b.append(c, n); b.ariaPressed = i === sel; b.onclick = () => select(i === sel ? null : i); return b; })); }
const field = (id, use, live) => $(id).addEventListener(live ? 'input' : 'change', e => { if (!sel) return; const v = e.target.type === 'number' ? parseFloat(e.target.value) : e.target.value; if (e.target.type === 'number' && !isFinite(v)) return refresh(); use(sel, v); refresh(); if (!live) commit(); });
field('p_name', (i, v) => { i.name = v.trim() || i.name; listItems(); heading(); }); field('p_note', (i, v) => i.note = v);
field('pos_x', (i, v) => i.holder.position.x = v / 1000); field('pos_y', (i, v) => i.holder.position.y = v / 1000); field('pos_z', (i, v) => i.holder.position.z = -v / 1000);
field('rot_x', (i, v) => i.holder.rotation.x = rad(v)); field('rot_y', (i, v) => i.holder.rotation.y = rad(v)); field('rot_z', (i, v) => i.holder.rotation.z = -rad(v));
for (const a of 'xyz') field('size_' + a, (i, v) => { const s = i.holder.scale, now = i.base.getSize(V())[a] * s[a], k = Math.max(v, .1) / 1000 / now; if (i.lock) s.multiplyScalar(k); else s[a] *= k; });
field('p_variant', (i, v) => { i.variant = v; variants(i.body).forEach(n => n.visible = n.name === v); baseBox(i); });

document.querySelectorAll('[data-legs]').forEach(b => b.onclick = () => { wearLegs(sel, b.dataset.legs); commit(); });
$('p_switch').onchange = async e => { const i = sel; i.switchOn = e.target.checked; await fitPayload(i); commit(); };
const reshape = i => { const old = i.body.geometry; i.body.geometry = SHAPES[i.kind](i); old.dispose(); baseBox(i); };
for (const live of [true, false]) { field('p_top', (i, v) => { i.top = v / 100; reshape(i); }, live); field('p_hole', (i, v) => { i.hole = v / 100; reshape(i); }, live); field('p_color', (i, v) => { i.color = v; i.body.material.color.set(v); listItems(); }, live); }
$('p_lock').onchange = e => { sel.lock = e.target.checked; commit(); }; $('props').onsubmit = e => e.preventDefault();
async function duplicate() {
  const i = sel, s = pack(i), body = i.kind === 'model' ? own(i.body.clone()) : shapeBody(i); keepGuests();
  const n = put({...s, id: nextId, name: i.name + ' copy', guest: false}, body); place(n, s); n.holder.position.x += boxOf(i.holder).getSize(V()).x * 1.1; commit(); select(n); heading();
}
function remove() { const i = sel; if (!i) return; keepGuests(); drop(i); commit(); heading(); }
$('b_dup').onclick = duplicate; $('b_del').onclick = remove; $('b_frame').onclick = () => look(boxOf(sel.holder), 1.4);
$('b_floor').onclick = () => { sel.holder.position.y += grid.position.y - boxOf(sel.holder).min.y; refresh(); commit(); };
$('b_zero').onclick = () => { sel.holder.position.set(0, 0, 0); refresh(); commit(); };

// ---- undo and saving ----
const pack = i => ({id: i.id, kind: i.kind, ref: i.ref, name: i.name, note: i.note, color: i.color, top: i.top, hole: i.hole, variant: i.variant, payload: i.payload, switchOn: i.switchOn, legs: i.legs, lock: i.lock, guest: i.guest, p: i.holder.position.toArray(), q: i.holder.quaternion.toArray(), s: i.holder.scale.toArray()});
const place = (i, d) => { i.holder.position.fromArray(d.p); i.holder.quaternion.fromArray(d.q); i.holder.scale.fromArray(d.s); };
const snap = () => JSON.stringify(items.map(pack)); let past = [], future = [], last = '[]', layoutName = '', queue = Promise.resolve();
function keepGuests() { items.forEach(i => i.guest = false); }
function commit() { keepGuests(); const now = snap(); if (now === last) return; past.push(last); if (past.length > 200) past.shift(); future = []; last = now; $('undo').disabled = false; listItems(); save(); }
async function restore(text) {
  const want = JSON.parse(text), keep = sel?.id; for (const i of [...items]) if (!want.some(d => d.id === i.id)) drop(i);
  for (const d of want) {
    let i = byId(d.id);
    if (!i) { i = put(d, d.kind === 'model' ? await load(d.ref) : shapeBody(d)); if (i.payload) await fitPayload(i); }
    else { const old = {top: i.top, hole: i.hole, variant: i.variant}; Object.assign(i, {name: d.name, note: d.note, color: d.color, top: d.top, hole: d.hole, variant: d.variant, lock: d.lock, guest: d.guest}); if (i.kind !== 'model') { i.body.material.color.set(i.color); if (old.top !== i.top || old.hole !== i.hole) reshape(i); } else if (old.variant !== i.variant) { variants(i.body).forEach(n => n.visible = n.name === i.variant); baseBox(i); } }
    if (i.payload !== d.payload || i.switchOn !== d.switchOn) { i.payload = d.payload; i.switchOn = d.switchOn; await fitPayload(i); }
    if (i.legs !== d.legs) wearLegs(i, d.legs);
    place(i, d);
  }
  items.sort((a, b) => want.findIndex(d => d.id === a.id) - want.findIndex(d => d.id === b.id)); last = snap(); document.activeElement?.blur(); select(byId(keep) || null); heading();
}
let undoing = Promise.resolve();
const step = (a, b) => undoing = undoing.then(async () => { if (!a().length) return; b().push(last); await restore(a().pop()); $('undo').disabled = !past.length; save(); });
const undo = () => step(() => past, () => future), redo = () => step(() => future, () => past);
// What the AI reads. The model files have Z up and the nose along +Y, so positions and turns are written that way.
const TO = new T.Matrix4().set(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1), round = v => Math.round(v * 1000) / 1000;
function forAI(i) {
  const p = i.holder.position, q = new T.Matrix4().makeRotationFromQuaternion(i.holder.quaternion).premultiply(TO).multiply(TO.clone().invert()), e = new T.Euler().setFromRotationMatrix(q, 'ZYX'), z = i.base.getSize(V()).multiply(i.holder.scale), b = boxOf(i.holder);
  const mm = v => [v.x, -v.z, v.y].map(n => round(n * 1000)), lo = mm(b.min), hi = mm(b.max);
  return {name: i.name, what: i.kind === 'cylinder' && !i.top ? 'cone' : i.kind, ...(i.ref && {model: i.ref}), ...(i.variant && {version: i.variant}), ...(i.payload && {payload: i.payload, limit_switch: hasSwitch(i)}), ...(FITS[i.ref] && {legs: i.legs || 'short'}), ...(i.note && {note: i.note}), position_mm: mm(p), rotation_deg: [e.x, e.y, e.z].map(n => round(deg(n))), size_mm: [z.x, z.z, z.y].map(n => round(n * 1000)), ...(i.kind === 'model' && {scale: [i.holder.scale.x, i.holder.scale.z, i.holder.scale.y].map(round)}), ...(['cube', 'cylinder'].includes(i.kind) && {top_width: i.top}), ...(i.kind === 'tube' && {hole: i.hole}), ...(i.color && {color: i.color}), fills_mm: {from: [lo[0], Math.min(lo[1], hi[1]), lo[2]], to: [hi[0], Math.max(lo[1], hi[1]), hi[2]]}, window: pack(i)};
}
const READ = 'Units mm, Z up, nose along +Y, as in the .sculta files. position_mm: the origin of a model, the middle of a shape. rotation_deg: rot(x,y,z), x first. size_mm: x, y, z before turning. top_width and hole: share of the full width. fills_mm: space taken in the world. "window" is only for the Scalpel window.';
let timer; function save() { clearTimeout(timer); timer = setTimeout(flush, 500); }
function flush(rename) {
  clearTimeout(timer); timer = 0;
  return queue = queue.then(async () => {
    const kept = items.filter(i => !i.guest); if (!layoutName && !kept.length) return;
    const was = layoutName, name = typeof rename === 'string' ? rename : was, body = JSON.stringify({how_to_read: READ, items: kept.map(forAI)}, null, 1);
    const a = await (await fetch(`/layout?name=${encodeURIComponent(name)}&was=${encodeURIComponent(was)}&by=${me}`, {method: 'POST', body})).json();
    if (a.error) return note(a.error, true);
    layoutName = a.name; if (!main && !guest.on) history.replaceState(null, '', '/?layout=' + encodeURIComponent(layoutName)); showName(); heading(); note(`Saved as ${layoutName}. Your AI can read it.`);
  }).catch(e => note('Not saved: ' + e, true));
}
function note(text, bad) { $('foot').className = bad ? 'bad' : ''; $('foot').textContent = text; }
function showName() {
  if (showing === 'team') return void ($('file').textContent = 'AI team');
  if (showing === 'message') return void ($('file').textContent = 'Message ' + who);
  if (showing === 'code') return void ($('file').textContent = $('edit').hidden ? codeName : dirty() ? 'Not saved yet' : 'Edit the code, then press Save');
  if (!layoutName) return void ($('file').textContent = items.some(i => !i.guest) ? 'New layout' : 'No layout yet');
  const n = document.createElement('input'); n.value = layoutName; n.maxLength = 60; n.ariaLabel = 'Layout name'; n.style.cssText = 'width:100%;min-height:30px;padding:4px 8px;border:1px solid #434b53;border-radius:5px;background:#0d0f11;color:#fff;font:inherit'; n.onchange = async () => { const v = n.value.trim(); if (v && v !== layoutName) await flush(v); if (n.isConnected) n.value = layoutName; }; $('file').replaceChildren(n);
}
async function openLayout(name) {
  if (timer) await flush(); await queue; const data = await (await fetch('/layout?name=' + encodeURIComponent(name))).json(); if (playing) stopPlay();
  [...items].forEach(drop); await restore(JSON.stringify(data.items.map(d => d.window))); layoutName = name; past = []; future = []; settle(); select(null); setFollow(false); tab('layout'); heading(); look(everything(), 1.15, HOME); note(`Opened ${name}. Changes save by themselves.`);
}

// ---- the Models menu ----
let pick = null;
const when = t => { const m = (Date.now() / 1000 - t) / 60; return m < 2 ? 'just now' : m < 60 ? Math.round(m) + ' minutes ago' : m < 1440 ? Math.round(m / 60) + ' hours ago' : new Date(t * 1000).toLocaleDateString(undefined, {day: 'numeric', month: 'short'}); };
function card(title, small, choose, img) { const b = document.createElement('button'), t = document.createElement('b'), s = document.createElement('small'); t.textContent = title; s.textContent = small; if (img) b.append(img); b.append(t, s); b.onclick = choose; return b; }
const library = async () => { const l = await (await fetch('/library')).json(); l.models.forEach(m => titles[m.id] = m.title); return l; };
async function openMenu() {
  const l = await library(), pics = []; back(); if (!$('lib').open) $('lib').showModal();
  $('cards').replaceChildren(...l.models.map(m => { const img = new Image(); img.alt = ''; pics.push([m, img]); return card(m.title, 'Changed ' + when(m.changed), () => choose({ref: m.id, title: m.title}), img); }));
  $('saved').replaceChildren(...l.layouts.map(y => card(y.name, `${y.count} objects, ${when(y.changed)}`, () => choose({layout: y.name, title: y.name}))));
  if (!l.layouts.length) $('saved').textContent = 'None yet. One is saved as soon as you add or move something.';
  for (const [m, img] of pics) { // pictures are made once per version of a model
    const key = (guest.on ? 'guest pic:' : 'pic2:') + m.id, old = JSON.parse(localStorage.getItem(key) || 'null');
    if (old?.changed === m.changed) { img.src = old.src; continue; }
    try { const src = portrait(await load(m.id)); img.src = src; localStorage.setItem(key, JSON.stringify({changed: m.changed, src})); } catch (e) { img.alt = 'No picture'; }
    if (!$('lib').open) return;
  }
}
function portrait(o, lines, room = 1.95, w = 360) {
  o.traverse(m => { if (m.isMesh) m.material.wireframe = !!lines; }); const v = variants(o); v.forEach((n, k) => n.visible = !k); const s = studio(), b = boxOf(o), t = b.getCenter(V()), d = b.getSize(V()).length() * room, c = new T.PerspectiveCamera(30, 1.5, d / 100, d * 10);
  s.add(o); c.position.copy(t).addScaledVector(HOME, d); c.lookAt(t); let src; offscreen(w, w / 1.5, s, c, () => src = r.domElement.toDataURL('image/jpeg', .8)); return src;
}
function offscreen(w, h, s, c, use) { const ratio = r.getPixelRatio(); r.setPixelRatio(1); r.setSize(w, h, false); r.render(s, c); use(); r.setPixelRatio(ratio); fit(); r.render(sc, cam); }
function choose(p) {
  pick = p; $('browse').hidden = true; $('ask').hidden = false; $('libtitle').textContent = p.title;
  $('asktext').textContent = p.ref ? 'Add it to this view next to what is already open, or open it by itself in a new window?' : 'Open this layout here in place of what is showing, or in a new window? Your current layout is already saved.';
  $('askhere').textContent = p.ref ? 'Add to this view' : 'Open here'; $('askhere').focus();
}
function back() { $('browse').hidden = false; $('ask').hidden = true; $('libtitle').textContent = 'Models'; }
$('models').onclick = openMenu; $('libclose').onclick = () => $('lib').close(); $('askback').onclick = back;
$('askhere').onclick = () => { $('lib').close(); pick.ref ? addModel(pick.ref) : openLayout(pick.layout); };
$('asknew').onclick = () => { $('lib').close(); window.open(pick.ref ? '/?open=' + encodeURIComponent(pick.ref) : '/?layout=' + encodeURIComponent(pick.layout), '_blank'); };

// ---- code panel ----
let rows = [], showing = 'layout', codeName = '';
function tab(t) { showing = t; $('code').hidden = t !== 'code'; $('layout').hidden = t !== 'layout'; $('message').hidden = t !== 'message'; press('tabcode', t === 'code'); press('tablayout', t === 'layout'); press('tabmessage', t === 'message'); $('team').hidden = t !== 'team'; press('tabteam', t === 'team'); if (t === 'message') $('tabmessage').textContent = 'Message'; codePane(); }
$('tabcode').onclick = () => { tab('code'); openCode(); }; $('tablayout').onclick = () => tab('layout');
function showCode(src, name) { codeName = name; filmed = src; showName(); $('code').replaceChildren(); rows = src.split('\n').map((t, i) => { const d = document.createElement('div'); d.className = 'l' + (t.startsWith('#') ? ' c' : ''); const n = document.createElement('i'); n.textContent = i + 1; const c = document.createElement('code'); c.textContent = t; d.append(n, c); $('code').append(d); return {d, c, t}; }); }
// The code of one model, to edit. While the AI's build plays, the lines being typed show instead, unless there are unsaved changes. The user's own save leaves the editor open.
let mySave = '', filmed = ''; // the code saved here last, and the code that is playing
let code = null; // {id, was: the file as opened, previous, made_from}
const dirty = () => !!code && $('src').value !== code.was, draft = id => (guest.on ? 'guest draft:' : 'draft:') + id;
function codePane() { const film = !!playing && !dirty() && filmed !== mySave; $('code').hidden = showing !== 'code' || !film; $('edit').hidden = showing !== 'code' || film; showName(); }
function codeState() {
  const n = $('src').value.split('\n').length; if (+$('nums').dataset.n !== n) { $('nums').dataset.n = n; $('nums').textContent = Array.from({length: n}, (_, i) => i + 1).join('\n'); }
  $('nums').scrollTop = $('src').scrollTop; const d = dirty(); $('e_save').disabled = !d; $('e_save').className = d ? 'go' : ''; $('e_reload').disabled = !d; $('e_prev').disabled = !code || !!code.made_from || code.previous === null || code.previous === $('src').value; showName();
}
function tell(text, bad) { $('e_info').className = bad ? 'bad' : ''; $('e_info').textContent = text; }
let opening = 0;
async function openCode(id) {
  const turn = ++opening;
  const l = (await library()).models.filter(m => m.code), had = !!code && dirty();
  id ||= had ? code.id : l.find(m => m.id === (sel?.ref || code?.id || items.find(i => i.ref)?.ref))?.id || l[0]?.id; if (!id) return tell('No model has code yet.', true);
  $('e_model').replaceChildren(...l.map(m => new Option(m.title, m.id))); $('e_model').value = id; if (had && code.id === id) return codeState();
  const a = await (await fetch('/source?id=' + encodeURIComponent(id))).json(); if (turn !== opening) return; if (a.error) return tell(a.error, true); if (code?.id === id && dirty()) return codeState(); // typed meanwhile
  let kept = null; try { kept = JSON.parse(localStorage.getItem(draft(id))); } catch (e) {}
  code = {id, was: kept ? kept.was : a.source, previous: a.previous, made_from: a.made_from}; $('src').value = kept ? kept.text : a.source; $('src').readOnly = !!a.made_from; $('src').scrollTop = 0;
  tell(a.made_from ? `This one is made from ${titles[a.made_from]}. Edit that instead: lines there that start with #15# count only for this one.` : ''); if (kept) tell('Your unsaved changes are still here.'); codePane(); codeState();
}
async function saveCode() {
  if (!dirty() || $('e_save').disabled) return; const {id, was} = code, text = $('src').value; mySave = text; $('e_save').disabled = true; tell('Checking the code');
  const a = await (await fetch('/source?id=' + encodeURIComponent(id), {method: 'POST', body: JSON.stringify({source: text, was})})).json().catch(e => ({error: 'Not saved: ' + e}));
  if (a.error && !a.error.startsWith('Saved')) { tell(a.error, true); codeState(); return showLine(+/line (\d+)/.exec(a.error)?.[1]); }
  localStorage.removeItem(draft(id)); if (code.id === id) { code.previous = was; code.was = text; } codeState(); tell(a.error || 'Saved. Building it now.', !!a.error);
}
function showLine(n) { if (!n) return; const t = $('src'), all = t.value.split('\n'), at = all.slice(0, n - 1).join('\n').length + (n > 1); t.focus(); t.setSelectionRange(at, at + (all[n - 1] || '').length); t.scrollTop = (n - 1) * 18 - t.clientHeight * .3; t.scrollLeft = 0; }
$('src').oninput = () => { dirty() ? localStorage.setItem(draft(code.id), JSON.stringify({was: code.was, text: $('src').value})) : localStorage.removeItem(draft(code.id)); codeState(); };
$('src').onscroll = () => { $('nums').scrollTop = $('src').scrollTop; }; $('e_model').onchange = () => { $('src').readOnly = true; openCode($('e_model').value); }; $('e_save').onclick = saveCode;
$('e_reload').onclick = () => { localStorage.removeItem(draft(code.id)); $('src').value = code.was; $('src').readOnly = true; openCode(code.id).then(() => tell('Reloaded the saved code.')); };
$('e_prev').onclick = () => { $('src').value = code.previous; $('src').oninput(); tell('This is the code from before the last save here. Press Save to use it.'); };
addEventListener('keydown', e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (showing === 'code') saveCode(); } });
const unlight = () => document.querySelectorAll('.l.on').forEach(e => { e.classList.remove('on'); e.lastChild.classList.remove('typing'); });
async function type(at, ms, token) {
  const w = rows[at]; if (!w) return; unlight();
  w.d.classList.add('on'); w.c.classList.add('typing'); $('code').scrollTo({top: w.d.offsetTop - $('code').offsetTop - $('code').clientHeight * .3, behavior: 'smooth'});
  const t0 = performance.now(); for (let k = 0; k < 1 && token == run;) { k = Math.min((performance.now() - t0) / ms, 1); w.c.textContent = w.t.slice(0, Math.ceil(w.t.length * k)); await sleep(24); } w.c.textContent = w.t;
}

// ---- playing the AI's builds, part by part ----
const parts = src => { const m = new Map(); src.split('\n').forEach((t, i) => { const k = /^([A-Za-z]\w*) = /.exec(t); if (k) m.set(k[1], i); }); return m; };
const print = o => { let s = ''; o.updateWorldMatrix(true, true); o.traverse(m => { if (m.isMesh) { const p = m.geometry.attributes.position; let h = p.count; for (let i = 0; i < p.array.length; i += 7) h = (h * 31 + Math.round(p.array[i] * 1e6)) | 0; s += h + m.material.color.getHexString() + m.matrixWorld.elements.map(e => e.toFixed(5)); } }); return s; };
const nice = n => n.replace(/_/g, ' ');
const hostPrints = new Map();
let run = 0, playing = null, aim = null, outline = null, built = null; // built: the item last built here
function stopPlay() { run++; playing = null; codePane(); aim = null; $('cursor').style.opacity = 0; if (outline) sc.remove(outline); unlight(); }
async function play(body, src, file, fresh) {
  if (playing) stopPlay(); const me = ++run, ref = file.replace('.sculta', ''), lines = parts(src), nodes = [], prints = new Map();
  let i = items.find(x => x.ref === ref); const plain = body, fitted = fittedOn(ref); await Promise.all(fitted.map(fitPayload)); if (me != run) return;
  const host = !i && fitted[0]; if (host) { i = host; body = host.body.getObjectByName('Fitted') || body; } // a payload or switch plays on the model that carries it
  for (const [n, l] of lines) { const o = body.getObjectByName(n); if (o) { const p = print(plain.getObjectByName(n)); prints.set(n, p); nodes.push({n, l, o, p}); } }
  let old = !fresh && (host ? hostPrints.get(ref) : i?.prints);
  if (!old && !fresh && i && src === mySave) { // saved here, on a model that was not built in this window: compare with the code from before
    const b = await new GLTFLoader().loadAsync('/before.glb').catch(() => null); if (me != run) return; old = new Map(); b?.scene.traverse(o => { if (o.isMesh) old.set(o.name, print(o)); }); // from the model itself: this can run before the save has answered
  }
  old ||= new Map(); const all = nodes.filter(p => old.get(p.n) !== p.p), gone = [...old.keys()].filter(n => !prints.has(n)), known = !!i;
  if (host) { if (host.body !== body.parent) return; } else if (i) { setBody(i, body); if (i.payload) fitPayload(i); } else { items.filter(x => x.guest).forEach(drop); const all = everything(); i = put({kind: 'model', ref, guest: !layoutName}, body); if (!all.isEmpty()) i.holder.position.x = all.max.x - i.base.min.x + all.getSize(V()).length() * .08; if (layoutName) commit(); else last = snap(); } // an open layout keeps what is built
  if (host) hostPrints.set(ref, prints); else { i.prints = prints; i.source = src; i.file = file; built = i; } playing = i; const alone = items.length === 1, swaps = variants(body); if (!known) settle();
  if (code?.id === ref && !dirty()) { code.was = $('src').value = src; codeState(); } showCode(src, file); if (alone && !sel && showing !== 'message') { tab('code'); if (!code) openCode(ref); } codePane(); listItems(); measure(null); if (!known && follow) look(boxOf(i.holder), 1.15, HOME);
  const todo = all.filter(p => !p.o.userData.off); todo.forEach(p => p.o.visible = false);
  const whole = boxOf(i.holder).getSize(V()).length(), ms = Math.max(260, Math.min(1500, 24000 / Math.max(todo.length, 1))); let k = 0;
  for (const p of todo) {
    if (me != run) return; k++;
    const g = swaps.find(n => { let f = false; n.traverse(c => f ||= c === p.o); return f; }); if (g && g.name !== i.variant) { i.variant = g.name; swaps.forEach(n => n.visible = n === g); baseBox(i); }
    const box = boxOf(p.o); if (!sel) measure(null);
    $('title').textContent = (old.has(p.n) ? 'Changing ' : 'Adding ') + nice(p.n); $('sub').textContent = `Part ${k} of ${todo.length}`;
    if (follow) look(box.clone().expandByScalar(whole * .09), 1.25);
    aim = box.getCenter(V()); $('cursor').style.opacity = 1; await type(p.l, ms * .5, me); if (me != run) return;
    // draw the outline first, then fill it in
    outline = new T.Group(); p.o.traverse(m => { if (m.isMesh) { const e = new T.LineSegments(new T.EdgesGeometry(m.geometry, 24), new T.LineBasicMaterial({color: 0xc2410c})); e.matrixAutoUpdate = false; e.matrix.copy(m.matrixWorld); outline.add(e); } }); const o = outline; sc.add(o);
    if (!sel) measure(box);
    const t0 = performance.now(); for (let q = 0; q < 1 && me == run;) { q = Math.min((performance.now() - t0) / (ms * .35), 1); o.children.forEach(e => e.geometry.setDrawRange(0, Math.ceil(e.geometry.attributes.position.count * q / 2) * 2)); await sleep(16); }
    p.o.visible = true; await sleep(ms * .25); sc.remove(o); o.children.forEach(e => { e.geometry.dispose(); e.material.dispose(); });
  }
  if (me != run) return; playing = null; codePane(); aim = null; $('cursor').style.opacity = 0; unlight(); wake(); last = snap(); if (layoutName) save(); // its size may have changed
  refresh(); if (follow) look(everything());
  let tris = 0; body.traverse(m => { if (m.isMesh) tris += (m.geometry.index || m.geometry.attributes.position).count / 3; });
  heading(); if (alone) $('sub').textContent = `${nodes.length} parts, ${Math.round(tris).toLocaleString()} triangles` + (gone.length ? `. Removed ${gone.map(nice).join(', ')}` : '');
}
// textures arrive a little after the shapes: same parts in the same order, so put them on in place
const meshes = o => { const a = []; (function walk(n) { if (n.name === 'Fitted') return; if (n.isMesh) a.push(n); n.children.forEach(walk); })(o); return a; };
function dress(i, scene) { const a = meshes(i.body), b = meshes(scene); if (a.length != b.length) return; a.forEach((m, k) => { m.geometry = b[k].geometry; m.material = b[k].material; }); wireUp(i); wake(); }

// ---- buttons, mouse and keys ----
let wire = false; function wireUp(i) { i.body.traverse(m => { if (m.isMesh) m.material.wireframe = wire; }); wake(); }
$('follow').onclick = () => { setFollow(!follow); if (follow) look(everything()); }; $('dims').onclick = () => { showDims = !showDims; press('dims', showDims); };
$('wire').onclick = () => { wire = !wire; press('wire', wire); items.forEach(wireUp); }; $('grid').onclick = () => { grid.visible = !grid.visible; press('grid', grid.visible); };
$('all').onclick = () => { select(null); look(everything(), 1.15, HOME); };
$('replay').onclick = () => { if (built && items.includes(built)) { select(null); setFollow(true); play(built.body, built.source, built.file, true); } };
$('move').onclick = () => mode('translate'); $('rotate').onclick = () => mode('rotate'); $('scale').onclick = () => mode('scale'); $('undo').onclick = undo;
$('snap').onclick = () => { const on = $('snap').ariaPressed !== 'true'; press('snap', on); giz.setTranslationSnap(on ? .005 : null); giz.setRotationSnap(on ? Math.PI / 12 : null); giz.setScaleSnap(on ? .1 : null); };
const shapes = on => { $('shapes').hidden = !on; $('addshape').ariaExpanded = on; };
$('addshape').onclick = () => shapes($('shapes').hidden); $('shapes').onclick = e => { const k = e.target.dataset.shape; if (k) { shapes(false); addShape(k); } };
let down = [0, 0], onGizmo = false;
r.domElement.addEventListener('pointerdown', e => { down = [e.clientX, e.clientY]; onGizmo = !!giz.axis; shapes(false); document.activeElement?.blur(); }, true);
r.domElement.addEventListener('click', e => {
  if (onGizmo || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
  const b = r.domElement.getBoundingClientRect(), ray = new T.Raycaster(); ray.setFromCamera(new T.Vector2((e.clientX - b.left) / b.width * 2 - 1, 1 - (e.clientY - b.top) / b.height * 2), cam);
  const seen = o => { for (; o; o = o.parent) if (!o.visible) return false; return true; }, h = ray.intersectObjects(items.map(i => i.holder), true).find(h => seen(h.object));
  if (!h) return select(null); let o = h.object; while (!o.userData.item) o = o.parent; const i = o.userData.item;
  if (sel !== i) return select(i);
  for (o = h.object; o !== i.holder; o = o.parent) if (i.prints?.has(o.name)) { measure(boxOf(o)); $('sub').textContent = nice(o.name); return; } // a second click measures one part
});
addEventListener('keydown', e => {
  if ($('lib').open || $('settings').open) return; const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && document.activeElement.type !== 'range', k = e.key.toLowerCase(), cmd = e.metaKey || e.ctrlKey; if (typing) { if (k === 'escape') document.activeElement.blur(); return; }
  const go = f => { e.preventDefault(); f(); };
  if (cmd && k === 'z') return go(e.shiftKey ? redo : undo); if (cmd) return;
  if (e.shiftKey && k === 'a') return go(() => shapes(true)); if (k === 'h') return go(() => marking(!$('ink').classList.contains('on'))); if (k === 'escape') return go(() => { shapes(false); marking(false); select(null); }); if (!sel) return;
  if (e.shiftKey && k === 'd') go(duplicate); else if (k === 'g') go(() => mode('translate')); else if (k === 'r') go(() => mode('rotate')); else if (k === 's') go(() => mode('scale')); else if (k === 'f') go(() => look(boxOf(sel.holder), 1.4)); else if (k === 'delete' || k === 'backspace') go(remove);
});

// ---- highlighting an area, and messages to the AI ----
const ink = $('ink'), inkLine = ink.firstElementChild; let stroke = null, area = null; // area: {picture, about} until it is sent
const drawInk = p => inkLine.setAttribute('points', p.map(q => q.join()).join(' '));
function marking(on) { ink.classList.toggle('on', on); press('mark', on); stroke = null; if (on) { drawInk([]); goal = null; setFollow(false); ctl.update(); } }
function setArea(a) { area = a; $('m_area').hidden = $('m_clear').hidden = !a; if (!a) return drawInk([]); $('m_pic').src = a.picture; $('m_parts').textContent = a.about.parts.length ? 'In the area: ' + a.about.parts.slice(0, 6).map(p => nice(p.part)).join(', ') + (a.about.parts.length > 6 ? ' and more' : '') : 'No part is under this area. The picture is still sent.'; }
const inkAt = e => { const b = ink.getBoundingClientRect(); return [Math.round(e.clientX - b.left), Math.round(e.clientY - b.top)]; };
const inside = (x, y, p) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if (p[i][1] > y !== p[j][1] > y && x < (p[j][0] - p[i][0]) * (y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; };
ink.addEventListener('pointerdown', e => { if (e.button) return; e.preventDefault(); goal = null; stroke = [inkAt(e)]; });
addEventListener('pointermove', e => { if (!stroke) return; const p = inkAt(e), q = stroke[stroke.length - 1]; if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 3) { stroke.push(p); drawInk(stroke); } });
addEventListener('pointercancel', () => { if (stroke) { stroke = null; drawInk([]); } });
addEventListener('pointerup', () => {
  if (!stroke) return; let p = stroke; const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
  if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < 12) p = Array.from({length: 24}, (_, k) => [Math.round(p[0][0] + 26 * Math.cos(k * Math.PI / 12)), Math.round(p[0][1] + 26 * Math.sin(k * Math.PI / 12))]); // just a click: a small circle
  marking(false); setArea({about: under(p), picture: photo(p)}); drawInk(p); tab('message'); $('m_text').focus();
});
ctl.addEventListener('change', () => { if (area && !stroke) drawInk([]); }); // the drawing only fits the view it was made in; the picture keeps it
function under(p) { // the parts seen inside the drawing, most of it first
  const W = view.clientWidth, H = view.clientHeight, xs = p.map(q => q[0]), ys = p.map(q => q[1]), x0 = Math.max(0, Math.min(...xs)), x1 = Math.min(W, Math.max(...xs)), y0 = Math.max(0, Math.min(...ys)), y1 = Math.min(H, Math.max(...ys)), step = Math.max(4, Math.sqrt((x1 - x0) * (y1 - y0) / 250));
  const seen = o => { for (; o; o = o.parent) if (!o.visible) return false; return true; }, ray = new T.Raycaster(), found = new Map(); let all = 0; cam.updateMatrixWorld();
  for (let y = y0 + step / 2; y < y1; y += step) for (let x = x0 + step / 2; x < x1; x += step) if (inside(x, y, p)) {
    all++; ray.setFromCamera(new T.Vector2(x / W * 2 - 1, 1 - y / H * 2), cam); const h = ray.intersectObjects(items.map(i => i.holder), true).find(h => seen(h.object)); if (!h) continue;
    let o = h.object, part = '', fitted = ''; for (; !o.userData.item; o = o.parent) { part ||= o.name; if (/^Fitted_/.test(o.name)) fitted = o.name.slice(7); }
    const i = o.userData.item, key = i.id + part, q = i.holder.worldToLocal(h.point.clone()), at = [q.x, -q.z, q.y].map(n => Math.round(n * (i.kind === 'model' ? 1e4 : 1e3)) / (i.kind === 'model' ? 10 : 1e3));
    const f = found.get(key) || found.set(key, {object: i.name, ...(i.ref && {model: fitted ? PAY : i.ref}), ...(fitted && {payload: fitted}), part: part || i.name, hits: 0, from: [...at], to: [...at]}).get(key);
    f.hits++; at.forEach((n, k) => { f.from[k] = Math.min(f.from[k], n); f.to[k] = Math.max(f.to[k], n); });
  }
  const t = ctl.target, d = cam.position.clone().sub(t), short = n => +n.toFixed(4);
  return {how_to_read: 'share: how much of the drawing shows this part. from and to: the seen surface, in mm from the origin of the object, Z up, nose along +Y (for a simple shape: as a share of its size). view: use it in /shot?view= to see the same side.', view: [...d.clone().normalize().toArray(), d.length(), ...t.toArray()].map(short).join(), parts: [...found.values()].sort((a, b) => b.hits - a.hits).map(({hits, ...f}) => ({...f, share: Math.round(hits / all * 100) / 100}))};
}
function photo(p) {
  const hide = [frameBox, giz.getHelper()], was = hide.map(o => o.visible); hide.forEach(o => o.visible = false); r.render(sc, cam); hide.forEach((o, n) => o.visible = was[n]); wake();
  const W = view.clientWidth, H = view.clientHeight, k = Math.min(1, 1400 / W), c = document.createElement('canvas'); c.width = W * k; c.height = H * k; const x = c.getContext('2d'); x.scale(k, k); x.drawImage(r.domElement, 0, 0, W, H);
  x.beginPath(); p.forEach(q => x.lineTo(...q)); x.closePath(); x.lineWidth = 3; x.lineJoin = 'round'; x.strokeStyle = '#ff7a33'; x.stroke(); return c.toDataURL('image/jpeg', .88);
}
let heard = 0; const pics = new Map(), letterPic = id => { if (!pics.has(id)) pics.set(id, fetch('/message.jpg?id=' + id).then(r => r.blob()).then(b => URL.createObjectURL(b))); return pics.get(id); };
const writer = n => !guest.on ? n : n === 'You' ? guest.host : n === guest.name ? 'You' : n; // the host's 'You' is somebody else for a guest
async function loadMail() {
  const {messages: a, listening, who: n} = await (await fetch('/messages')).json(), box = $('letters'), mine = a[a.length - 1];
  showWho(n); if (showing === 'message') showName();
  box.replaceChildren(...a.slice(-60).map(l => { const d = document.createElement('div'), t = document.createElement('span'); d.className = l.sender; if (l.picture) { const img = new Image(); img.alt = 'Highlighted area'; letterPic(l.id).then(u => img.src = u); img.onload = () => box.scrollTop = box.scrollHeight; d.append(img); } t.textContent = l.text; const s = document.createElement('small'); s.textContent = (l.sender === 'user' ? writer((l.who || '').split(' (guest')[0] || (guest.on ? guest.host : 'You')) : l.who || who) + ', ' + when(l.at); d.append(t, s); return d; })); box.scrollTop = box.scrollHeight;
  const said = a.filter(l => l.sender !== 'user').length; if (said > heard && showing !== 'message' && loadMail.ready) $('tabmessage').textContent = 'Message (new)'; heard = said; loadMail.ready = true;
  $('m_state').textContent = mine?.sender === 'user' && mine.read ? `${who} has your message.` : listening ? `${who} is listening.` : `${who} is not listening right now. Your messages are saved here. Tell your AI: wait for messages from Scalpel.`;
}
let sending = false;
async function send() {
  const text = $('m_text').value.trim(), a = area; if (sending) return; if (!text) return $('m_text').focus(); sending = true;
  try { const b = await (await fetch('/message', {method: 'POST', body: JSON.stringify({text, layout: layoutName, area: a?.about, picture: a?.picture || (sharing ? screen(1400) : undefined)})})).json(); if (b.error) $('m_state').textContent = b.error; else { $('m_text').value = ''; if (area === a) setArea(null); await loadMail(); } }
  catch (x) { $('m_state').textContent = 'Not sent, your text is still here: ' + x; } sending = false;
}
$('m_form').onsubmit = e => { e.preventDefault(); send(); };
$('m_text').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } };
$('mark').onclick = () => marking(!ink.classList.contains('on')); $('m_mark').onclick = () => marking(true); $('m_clear').onclick = () => setArea(null); $('tabmessage').onclick = () => { tab('message'); loadMail(); };

// ---- settings ----
const post = async (path, d) => { try { return (await (await fetch(path, {method: 'POST', body: JSON.stringify(d)})).json()).error; } catch (e) { return 'It did not work: ' + e; } };
const say = (t, bad) => { $('s_state').textContent = t || ''; $('s_state').className = bad ? 'bad' : ''; };
async function set(d, done) { const e = await post('/settings', d); if (e) { say(e, true); return false; } Object.assign(cfg.settings, d); say(done); return true; }
const app = () => window.chrome?.webview; let later = '';
function showUpdate() {
  const u = cfg.update, dev = cfg.settings.dev, ready = u.state === 'ready', can = u.state === 'available';
  $('s_version').textContent = `You have version ${cfg.version}. ` + (dev ? 'This is the dev copy, so it does not update itself.' : {checking: 'Checking.', current: 'It is up to date.', available: `Version ${u.version} is available.`, downloading: `Downloading version ${u.version}.`, ready: `Version ${u.version} is ready. It installs when Scalpel closes.`}[u.state] || '');
  $('s_auto').parentElement.hidden = $('s_check').hidden = dev; $('s_check').disabled = ['checking', 'downloading', 'ready'].includes(u.state); $('s_install').hidden = !ready && !can; $('s_install').textContent = ready ? 'Restart now' : 'Install'; $('s_notes').textContent = u.error || (can || ready ? u.notes : '');
  $('news').hidden = dev || !(ready || can && !cfg.settings.auto_update) || later === u.state + u.version; $('n_text').textContent = ready ? `Scalpel ${u.version} is ready.` : `Scalpel ${u.version} is available.`; $('n_go').textContent = $('s_install').textContent;
  const s = cfg.sending, done = s.version && !s.busy, text = !done ? '' : s.ok ? `Version ${s.version} was sent. Other copies find it within about 30 minutes, or when they press Check now.` : `Version ${s.version} was not sent.`;
  $('s_dev').hidden = !dev; $('s_send').disabled = s.busy; $('s_log').textContent = s.busy ? `Building and sending version ${s.version}.` : text + (done && !s.ok ? '\n' + s.log : '');
  if (done && s.ok && $('s_new').value === s.version) { $('s_new').value = s.version.replace(/\d+$/, n => +n + 1); $('s_changes').value = ''; }
  $('n_go').hidden = dev; $('n_later').textContent = dev ? 'OK' : 'Later'; showProgress(); if (dev && done && later !== 'sent' + s.version + s.log) { $('news').hidden = false; $('n_text').textContent = text; } // also seen when Settings is closed
}
// The bar moves by the clock inside a step and never past it, because only the end of a step is certain
let stepAt = 0, stepName = '';
function showProgress() {
  const s = cfg.sending, open = $('settings').open; $('s_bar').hidden = !s.busy; $('n_bar').hidden = !s.busy || open; if (!s.busy) return void (stepName = '');
  if (s.step !== stepName) { stepName = s.step; stepAt = performance.now(); } const gone = (performance.now() - stepAt) / 1000, share = s.takes ? Math.min(.97, gone / s.takes) : 0, value = Math.min(99, Math.round(((s.before || 0) + (s.part || 0) * share) * 100));
  const left = Math.max(0, (s.takes || 0) - gone) + (s.left || 0), end = new Date(Date.now() + left * 1000).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'}), text = !s.takes ? `${s.step || 'Working'}.` : `${s.step}, ${value}%. ` + (gone > s.takes * 1.2 + 3 ? 'This step takes longer than last time.' : left < 5 ? 'Nearly done.' : `About ${left < 60 ? Math.ceil(left / 5) * 5 + ' seconds' : Math.ceil(left / 60) + ' minutes'} left, done around ${end}.`);
  for (const id of ['s_bar', 'n_bar']) { $(id).firstChild.value = value; $(id).lastChild.textContent = text; }
}
setInterval(showProgress, 500);
async function install() { if (cfg.update.state !== 'ready') return void await post('/update', {install: true}); if (timer) await flush(); await queue; if (app()) app().postMessage('restart'); else say('Close and reopen Scalpel to finish.'); }
$('s_install').onclick = $('n_go').onclick = install; $('n_later').onclick = () => { later = cfg.settings.dev ? 'sent' + cfg.sending.version + cfg.sending.log : cfg.update.state + cfg.update.version; $('news').hidden = true; };
$('s_check').onclick = () => post('/update', {install: cfg.settings.auto_update}); $('s_auto').onchange = async e => { if (await set({auto_update: e.target.checked})) { if (e.target.checked) post('/update', {install: true}); } else e.target.checked = cfg.settings.auto_update; showUpdate(); };
const showTheme = () => document.querySelectorAll('[data-theme-name]').forEach(b => b.ariaPressed = b.dataset.themeName === cfg.settings.theme);
document.querySelectorAll('[data-theme-name]').forEach(b => b.onclick = async () => { if (await set({theme: b.dataset.themeName})) { theme(cfg.settings.theme); showTheme(); } });
$('s_send').onclick = async () => { const version = $('s_new').value.trim(); $('s_send').disabled = true; const e = await post('/release', {version, notes: $('s_changes').value}); if (e) { $('s_send').disabled = false; $('s_log').textContent = e; } };
$('s_save').onclick = async () => { const folder = $('s_folder').value.trim(); await set({folder}, 'Saved. Close and reopen Scalpel to use that folder.'); };
$('s_copy').onclick = () => { $('s_json').select(); document.execCommand('copy'); say('Copied.'); };
async function showClients() {
  $('s_clients').textContent = 'Looking for AI programs.'; const c = await (await fetch('/connections')).json(); $('s_json').value = c.json;
  $('s_clients').replaceChildren(...c.clients.map(p => { const d = document.createElement('div'), n = document.createElement('b'), t = document.createElement('span'); n.textContent = p.title; t.textContent = !p.found ? 'Not installed' : p.connected ? 'Connected' : 'Not connected'; d.append(n, t);
    if (p.found) { const b = document.createElement('button'); b.textContent = p.connected ? 'Disconnect' : 'Connect'; b.className = p.connected ? '' : 'go'; b.ariaLabel = `${b.textContent} ${p.title}`; b.onclick = async () => { b.disabled = true; t.textContent = 'One moment.'; const e = await post('/connect', {id: p.id, on: !p.connected}); say(e || (p.connected ? `${p.title} is disconnected.` : `${p.title} is connected. Restart it, then ask it to use Scalpel.`), !!e); showClients(); }; d.append(b); } return d; }));
}
$('opensettings').onclick = async () => { cfg = await (await fetch('/settings')).json(); say(cfg.sculta_path ? '' : 'The sculta program was not found, so models cannot be built.', true); $('s_auto').checked = cfg.settings.auto_update; $('s_folder').value = cfg.folder; if (!$('s_new').value) $('s_new').value = cfg.version.replace(/\d+$/, n => +n + 1); showTheme(); showUpdate(); $('settings').showModal(); showClients(); };
$('s_close').onclick = () => $('settings').close(); showUpdate();

addEventListener('pagehide', () => timer && flush());

// ---- every frame ----
let cur = [200, 200];
function frame() {
  ctl.update(); if (goal || aim) wake(); const now = performance.now(); if (now > until) return; pace(now);
  if (goal) { cam.position.lerp(goal.p, .09); ctl.target.lerp(goal.t, .09); if (cam.position.distanceTo(goal.p) < goal.p.distanceTo(goal.t) * .002) goal = null; }
  const d = cam.position.distanceTo(ctl.target); cam.near = d / 200; cam.far = d * 50; cam.updateProjectionMatrix(); rulers.visible = showDims; r.render(sc, cam);
  labels.forEach((l, i) => { const m = marks[i], s = m && toScreen(m[0].clone()); l.hidden = !showDims || !m || !s[2]; if (m) l.style.transform = `translate(${s[0]}px,${s[1]}px) translate(-50%,-50%)`; });
  if (aim) { const s = toScreen(aim); cur[0] += (s[0] - cur[0]) * .16; cur[1] += (s[1] - cur[1]) * .16; $('cursor').style.transform = `translate(${cur[0]}px,${cur[1]}px)`; }
}
mode('translate'); setFollow(true); tab('layout'); refresh(); wake(); r.setAnimationLoop(frame);

// ---- pictures for the AI: ?view=x,y,z,distance[,tx,ty,tz] (metres, y up), &layout=NAME for the window with that layout ----
async function picture(text) {
  const q = new URLSearchParams(text), want = q.get('layout'); if (want ? want !== layoutName : !main) return;
  const v = (q.get('view') || '').split(',').map(Number), W = 1400, H = 1000, c = new T.PerspectiveCamera(30, W / H, .001, 50);
  if (v.length >= 4) { const t = v.length >= 7 ? V(v[4], v[5], v[6]) : everything().getCenter(V()); c.position.copy(t).addScaledVector(V(v[0], v[1], v[2]).normalize(), v[3]); c.lookAt(t); } else { c.copy(cam); c.aspect = W / H; c.updateProjectionMatrix(); }
  const hide = [frameBox, giz.getHelper(), ...(q.has('dims') ? [] : [rulers])], was = hide.map(o => o.visible); hide.forEach(o => o.visible = false);
  let blob; offscreen(W, H, sc, c, () => blob = new Promise(f => r.domElement.toBlob(f))); hide.forEach((o, k) => o.visible = was[k]); wake(); await fetch('/shot', {method: 'POST', body: await blob});
}

// ---- the AI's changes to the open layout: [{add: 'cube', name, ...}, {change: NAME, ...}, {remove: NAME}, {reload: MODEL}], fields as in the layout file ----
const three = (d, k) => { const a = d[k]; if (a === undefined) return null; if (!Array.isArray(a) || a.length !== 3 || !a.every(Number.isFinite)) throw Error(`${k} needs three numbers`); return a; };
const named = n => { const a = items.filter(i => i.name === n); if (a.length !== 1) throw Error(a.length ? `More than one object is called ${n}` : `Nothing is called ${n}`); return a[0]; };
async function setFields(i, d, glide) {
  const h = i.holder, p = three(d, 'position_mm'), t = three(d, 'rotation_deg'), z = three(d, 'size_mm'), k = three(d, 'scale'), was = {p: h.position.clone(), q: h.quaternion.clone(), s: h.scale.clone()}, to = {p: was.p.clone(), q: was.q.clone(), s: was.s.clone()};
  if ((z && z.some(n => n <= 0)) || (k && k.some(n => n <= 0))) throw Error('Sizes must be above 0');
  if (d.payload !== undefined && (!FITS[i.ref] || !['', ...await payloadList()].includes(d.payload) || !allowed(i, d.payload))) throw Error(`${i.name} cannot carry ${d.payload}`);
  if (d.name) i.name = d.name; if (d.note !== undefined) i.note = d.note;
  if (i.kind !== 'model') { if (d.color) { i.color = d.color; i.body.material.color.set(d.color); } if (d.top_width !== undefined || d.hole !== undefined) { i.top = d.top_width ?? i.top; i.hole = d.hole ?? i.hole; reshape(i); } }
  if (d.payload !== undefined || d.limit_switch !== undefined) { i.payload = d.payload ?? i.payload; i.switchOn = d.limit_switch ?? i.switchOn; await fitPayload(i); }
  if (d.legs !== undefined) { if (!FITS[i.ref] || !['short', 'long'].includes(d.legs)) throw Error(`${i.name} has no ${d.legs} legs`); wearLegs(i, d.legs); }
  if (p) to.p.set(p[0], p[2], -p[1]).divideScalar(1000);
  if (t) to.q.setFromRotationMatrix(new T.Matrix4().makeRotationFromEuler(new T.Euler(...t.map(rad), 'ZYX')).premultiply(TO.clone().invert()).multiply(TO));
  if (z) { const b = i.base.getSize(V()); to.s.set(z[0] / b.x, z[2] / b.y, z[1] / b.z).divideScalar(1000); } else if (k) to.s.set(k[0], k[2], k[1]);
  const t0 = performance.now(); for (let q = glide ? 0 : 1; ; q = Math.min((performance.now() - t0) / 500, 1)) { h.position.lerpVectors(was.p, to.p, q); h.quaternion.slerpQuaternions(was.q, to.q, q); h.scale.lerpVectors(was.s, to.s, q); aim = boxOf(h).getCenter(V()); refresh(); wake(); if (q === 1) break; await sleep(16); }
}
async function aiEdits({layout, changes}) {
  if (layout ? layout !== layoutName : !main) return; let answer;
  while (playing || giz.dragging) await sleep(50); await undoing; commit(); const before = snap(); giz.enabled = false; $('cursor').style.opacity = 1;
  try {
    for (const d of changes) {
      if (d.add) {
        const model = !!d.model, cone = d.add === 'cone', kind = model ? 'model' : cone ? 'cylinder' : d.add; if (!model && !SHAPES[kind]) throw Error(`There is no shape called ${d.add}`);
        $('title').textContent = 'Adding ' + (d.name || d.model || d.add); const a = model ? {kind, ref: d.model} : {kind, color: d.color || COLORS[nextId % COLORS.length], top: cone ? 0 : 1, hole: .6};
        const i = put({...a, ...(d.name && {name: d.name})}, model ? await load(d.model) : shapeBody(a)); if (!model && !d.size_mm) i.holder.scale.setScalar(.05); await setFields(i, d); await sleep(350);
      } else if (d.change) { const i = named(d.change); $('title').textContent = 'Changing ' + i.name; await setFields(i, d, true); }
      else if (d.remove) { const i = named(d.remove); $('title').textContent = 'Removing ' + i.name; aim = boxOf(i.holder).getCenter(V()); await sleep(350); drop(i); }
      else if (d.reload) { cache.delete(d.reload); for (const i of items.filter(i => i.ref === d.reload)) { setBody(i, await load(d.reload)); if (i.payload) await fitPayload(i); } await Promise.all(fittedOn(d.reload).map(fitPayload)); }
      else throw Error('Each change needs add, change, remove or reload'); listItems();
    }
    commit(); await flush(); answer = {layout: layoutName, objects: items.map(i => i.name)};
  } catch (x) { await restore(before); answer = {error: `Nothing changed. ${x.message}`}; }
  giz.enabled = true; aim = null; $('cursor').style.opacity = 0; refresh(); heading(); await fetch('/edited', {method: 'POST', body: JSON.stringify(answer)});
}

// ---- are you sure ----
function sure(title, text, yes) { return new Promise(done => { $('sure_title').textContent = title; $('sure_text').textContent = text; $('sure_yes').textContent = yes; let ok = false; $('sure_yes').onclick = () => { ok = true; $('sure').close(); }; $('sure_no').onclick = () => $('sure').close(); $('sure').onclose = () => done(ok); $('sure').showModal(); $('sure_no').focus(); }); }

// ---- share my view: the AI gets a picture once the view has been still for a moment, and the last movement as frames ----
let sharing = false, sharedAt = 0, frames = [], lastPic = 0;
function screen(width) { // what the window shows, as a JPEG
  const hide = [giz.getHelper()], was = hide.map(o => o.visible); hide.forEach(o => o.visible = false); r.render(sc, cam); hide.forEach((o, n) => o.visible = was[n]);
  const c = document.createElement('canvas'), k = Math.min(1, width / view.clientWidth); c.width = view.clientWidth * k; c.height = view.clientHeight * k; c.getContext('2d').drawImage(r.domElement, 0, 0, c.width, c.height); return width > 600 ? c.toDataURL('image/jpeg', .85) : c;
}
const sendView = async (src, strip = '') => fetch('/view' + strip, {method: 'POST', body: src && await (await fetch(src)).blob()}).catch(() => {});
setInterval(() => {
  if (!sharing) return; const now = performance.now(), moving = now < until - 100;
  if (moving) { if (now - lastPic > 450) { lastPic = now; frames.push(screen(460)); frames = frames.slice(-6); } sharedAt = 0; return; }
  if (sharedAt) return; sharedAt = now; sendView(screen(1400));
  if (frames.length > 1) { const w = frames[0].width, h = frames[0].height, c = document.createElement('canvas'); c.width = w * 3; c.height = h * Math.ceil(frames.length / 3); const x = c.getContext('2d'); x.font = '600 20px sans-serif'; frames.forEach((f, n) => { x.drawImage(f, n % 3 * w, Math.floor(n / 3) * h); x.fillStyle = '#ff7a33'; x.fillText(n + 1, n % 3 * w + 8, Math.floor(n / 3) * h + 24); }); sendView(c.toDataURL('image/jpeg', .8), '?strip=1'); }
  frames = [];
}, 150);
$('share').onclick = () => { sharing = !sharing; press('share', sharing); $('share').textContent = sharing ? 'Sharing my view' : 'Share my view'; sharedAt = 0; frames = []; if (sharing) { wake(); note('Your AI can now see this view. Press again to stop.'); } else { sendView(''); note('Your view is private again.'); } };

// ---- import ----
const thousands = n => n.toLocaleString('en'), mm = o => boxOf(o).getSize(V()).toArray().map(n => n < 1 ? (n * 1000).toFixed(1) + ' mm' : n.toFixed(2) + ' m').join(' x ');
const keep = async (name, data) => { const a = await (await fetch('/import?name=' + encodeURIComponent(name), {method: 'POST', body: data})).json(); if (a.error) throw Error(a.error); return a.name; };
let file = null, brought = null;
async function readFile() {
  const f = file; brought = null; $('i_go').disabled = true; if (!f) return; $('i_state').className = ''; $('i_state').textContent = 'Reading the file.'; await sleep(30);
  try {
    if (f.size > 200e6) throw Error('This file is over 200 MB. Make it smaller first.');
    const kind = kindOf(f.name), b = await read(f.name, await f.arrayBuffer(), {unit: $('i_unit').value, up: $('i_up').value}); if (f !== file) return;
    brought = b; $('i_more').hidden = false; $('l_unit').hidden = $('l_up').hidden = kind === 'glb'; $('i_pic').src = portrait(own(b.model.clone())); const n = triangles(b.model);
    $('i_state').textContent = `${thousands(n)} triangles, ${mm(b.model)}.` + (n > 60000 ? ' That is heavy. Clean it up after importing.' : ''); $('i_go').disabled = false;
  } catch (e) { $('i_state').className = 'bad'; $('i_state').textContent = 'This file could not be read: ' + (e.message || e); }
}
function take(f) { file = f; $('i_more').hidden = true; $('i_name').value = f.name.replace(/\.\w+$/, ''); $('i_up').value = /\.obj$/i.test(f.name) ? 'y' : 'z'; if (!$('bring').open) $('bring').showModal(); return readFile(); }
$('import').onclick = () => { $('lib').close(); file = brought = null; $('i_file').value = ''; $('i_more').hidden = true; $('i_go').disabled = true; $('i_state').className = $('i_state').textContent = ''; $('bring').showModal(); };
$('i_file').onchange = e => e.target.files[0] && take(e.target.files[0]); $('i_unit').onchange = $('i_up').onchange = readFile; $('i_close').onclick = () => $('bring').close();
addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer?.files[0]; if (f) take(f); });
$('i_go').onclick = async () => { if (!brought) return; $('i_go').disabled = true; try { const id = await keep($('i_name').value, brought.glb); await library(); $('bring').close(); await addModel(id); note(`Imported as ${titleOf(id)}.`); } catch (e) { $('i_state').className = 'bad'; $('i_state').textContent = e.message; $('i_go').disabled = false; } };

// ---- clean up ----
let tidied = null, tidying = 0, wait = 0;
async function tidy() {
  const turn = ++tidying, id = $('c_model').value, o = {keep: +$('c_keep').value, detail: +$('c_detail').value, loose: $('c_loose').checked, borders: $('c_borders').checked}, lines = $('c_wire').checked; tidied = null; $('c_go').disabled = true;
  $('v_keep').textContent = o.keep + '%'; $('v_detail').textContent = o.detail < 30 ? 'low' : o.detail < 65 ? 'medium' : o.detail < 90 ? 'high' : 'very high'; $('c_state').className = ''; $('c_state').textContent = 'Working.';
  try {
    const was = await load(id), done = await clean(was, o, () => turn === tidying); if (!done || turn !== tidying) return; tidied = {id, ...done, model: done.model};
    $('c_before').src = portrait(was, lines, 1.15, 900); $('c_after').src = portrait(own(done.model.clone()), lines, 1.15, 900); $('c_n1').textContent = `Before: ${thousands(done.before)} triangles`; $('c_n2').textContent = `After: ${thousands(done.after)} triangles, ${Math.round(done.after / done.before * 100)}%`;
    $('c_state').textContent = (done.after > done.before * o.keep / 100 * 1.1 ? 'It stopped early to protect the shape. Keep less detail to go further.' : 'Your original stays as it is.') + (done.skipped ? ` ${done.skipped} animated or special parts were left alone.` : ''); $('c_go').disabled = done.after >= done.before;
  } catch (e) { if (turn === tidying) { $('c_state').className = 'bad'; $('c_state').textContent = 'That did not work: ' + (e.message || e); } }
}
$('tidy').onclick = async () => { const l = (await library()).models; if (!l.length) return note('There is no model to clean up yet.'); $('c_model').replaceChildren(...l.map(m => new Option(m.title, m.id))); $('c_model').value = sel?.ref || items.find(i => i.ref)?.ref || l[0].id; $('clean').showModal(); tidy(); };
for (const n of ['c_model', 'c_keep', 'c_detail', 'c_loose', 'c_borders', 'c_wire']) $(n).oninput = () => { clearTimeout(wait); tidying++; tidied = null; $('c_go').disabled = true; wait = setTimeout(tidy, 200); }; $('c_close').onclick = () => $('clean').close(); $('clean').onclose = () => { tidying++; tidied = null; };
$('c_go').onclick = async () => { const t = tidied; if (!t) return; $('c_go').disabled = true; try { const id = await keep(t.id + '_clean', await toGlb(t.model)); await library(); $('clean').close(); await addModel(id); note(`Saved as ${titleOf(id)}, with ${thousands(t.after)} triangles instead of ${thousands(t.before)}.`); } catch (e) { $('c_state').className = 'bad'; $('c_state').textContent = 'Not saved: ' + (e.message || e); $('c_go').disabled = false; } };

// ---- the AI team ----
let crew = {agents: [], log: [], jobs: []}, lines = 0;
const el = (tag, text = '', props = {}) => Object.assign(document.createElement(tag), {textContent: text}, props), teamSet = () => ({lead: '', parallel: 3, rounds: 6, calls: 60, review: 1, change_existing: false, ...cfg.settings.team, agents: {...cfg.settings.team?.agents}});
const agentSet = id => ({on: false, model: '', effort: '', copies: 1, plugins: false, subagents: false, access: 'project', url: '', ...teamSet().agents[id]});
const blindText = a => agentSet(a.id).access === 'none' ? `${a.title} has no access to your files, so it cannot see the models. What it makes may be inaccurate.` : a.blind ? `${a.title} cannot see pictures with this model. What it makes may be inaccurate.` : '';
async function loadTeam() {
  crew = await (await fetch('/team')).json(); const on = crew.agents.filter(a => a.remote || agentSet(a.id).on), warn = on.map(blindText).filter(Boolean), end = $('t_log').scrollHeight - $('t_log').scrollTop - $('t_log').clientHeight < 60;
  $('t_warn').hidden = !warn.length; $('t_warn').className = 'warn'; $('t_warn').textContent = warn.join('\n');
  $('t_jobs').replaceChildren(...crew.jobs.map(j => { const d = el('div'); d.append(el('b', nice(j.model)), el('small', j.who), el('span', j.state)); d.title = j.note; return d; }));
  $('t_log').replaceChildren(...crew.log.map(l => { const d = el('div', '', {className: l.kind === 'user' && writer(l.who) === 'You' ? 'you' : l.kind}); if (!['saved', 'info'].includes(l.kind)) d.append(el('b', l.kind === 'user' ? writer(l.who) : l.who)); d.append(el('span', l.kind === 'saved' ? `${l.who}: ${l.text}` : l.text)); return d; })); if (end) $('t_log').scrollTop = $('t_log').scrollHeight;
  if (crew.log.length > lines && showing !== 'team' && loadTeam.ready) $('tabteam').textContent = 'Team (new)'; lines = crew.log.length; loadTeam.ready = true;
  $('t_send').textContent = crew.running ? 'Send' : 'Start'; $('t_stop').hidden = !crew.running; $('t_stop').disabled = crew.stopping; $('t_text').placeholder = crew.running ? 'Say something to the team' : 'What should the team build?';
  $('t_state').textContent = crew.running ? `${crew.stopping ? 'Stopping.' : 'Working.'} ${crew.used} of at most ${crew.calls} questions used.` : on.length ? 'Team: ' + on.map(a => a.title + (a.ready ? '' : ' (not ready)')).join(', ') : 'Choose your AIs in Team settings first.';
}
$('tabteam').onclick = () => { tab('team'); $('tabteam').textContent = 'Team'; loadTeam(); };
$('t_form').onsubmit = async e => { e.preventDefault(); const text = $('t_text').value.trim(); if (!text) return $('t_text').focus(); $('t_send').disabled = true; const bad = await post('/team', {text}); $('t_send').disabled = false; if (bad) $('t_state').textContent = bad; else { $('t_text').value = ''; await loadTeam(); } };
$('t_text').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('t_send').click(); } }; $('t_stop').onclick = () => post('/team', {stop: true});
const page = p => { for (const n of ['general', 'team']) $('page_' + n).hidden = n !== p; document.querySelectorAll('[data-page]').forEach(b => b.ariaPressed = b.dataset.page === p); }; document.querySelectorAll('[data-page]').forEach(b => b.onclick = () => page(b.dataset.page));
async function saveTeam(change) { const t = {...teamSet(), ...change}, e = await post('/settings', {team: t}); if (e) { say(e, true); return false; } cfg.settings.team = t; say(''); await loadTeam(); return true; }
const saveAgent = (id, change) => saveTeam({agents: {...teamSet().agents, [id]: {...agentSet(id), ...change}}});
const pickOne = (label, value, options, save) => { const l = el('label', label), s = el('select'); s.append(...options.map(([v, t]) => new Option(t, v))); s.value = value; s.onchange = () => save(s.value, s); l.append(s); return l; };
const tick = (label, value, save) => { const l = el('label', '', {className: 'row'}), i = el('input', '', {type: 'checkbox', checked: value}); i.onchange = async () => { if (await save(i.checked) === false) i.checked = !i.checked; }; l.append(i, label); return l; };
const entry = (label, value, props, save) => { const l = el('label', label), i = el('input', '', {value, ...props}); i.onchange = () => save(i.value.trim(), i); l.append(i); return l; };
const FULL = a => `${a.title} will be able to ${a.cli ? 'open, change and delete any file your account can, and run commands' : 'read any file your account can'}. It may make mistakes, and files it opens are sent to the company behind it, which can include passwords and private photos. A backup brings files back, but it cannot take back what was sent.`;
function showAgents() {
  $('g_agents').replaceChildren(...crew.agents.map(a => {
    const s = agentSet(a.id), d = el('div'), top = el('div', '', {className: 'row'}), again = p => p.then(ok => { if (ok) showAgents(); return ok; }); if (a.remote) { d.append(el('b', a.title), el('p', 'Shared by your guest. It runs on their computer.')); return d; } top.append(tick(a.title, s.on, v => again(saveAgent(a.id, {on: v}))), el('small', a.ready ? 'Ready' : 'Needs ' + a.needs)); d.append(top); d.dataset.agent = a.id;
    if (a.hint) d.append(el('p', a.hint)); if (!s.on && a.ready) return d;
    const g = el('div', '', {className: 'pair'}); g.append(entry('Model', s.model, {placeholder: a.model || 'its own default', maxLength: 200}, v => again(saveAgent(a.id, {model: v}))), pickOne('Thinking level', s.effort, [['', 'its own default'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Very high'], ['max', 'Highest']], v => saveAgent(a.id, {effort: v})));
    g.append(pickOne('Files it can use', s.access, [['none', 'None: it works blind'], ['project', 'Project folder, read only'], ['full', 'Everything on this computer']], async (v, box) => { if (v === 'full' && !await sure(`Give ${a.title} full access to your files?`, FULL(a), 'Yes, give full access')) { box.value = s.access; return; } await again(saveAgent(a.id, {access: v})); }));
    g.append(entry('How many of it (swarm)', s.copies, {type: 'number', min: 1, max: 4}, v => again(saveAgent(a.id, {copies: +v}))));
    if (a.id === 'custom') g.append(entry('Address', s.url, {placeholder: 'https://.../v1'}, v => again(saveAgent(a.id, {url: v}))));
    if (a.key) g.append(entry('Key' + (a.has_key ? ', saved' : ''), '', {type: 'password', placeholder: a.has_key ? 'Type a new one to replace it' : 'Paste it here', autocomplete: 'off'}, async (v, i) => { if (!v) return; const e = await post('/key', {id: a.id, key: v}); i.value = ''; say(e || 'Key saved.', !!e); await loadTeam(); showAgents(); }));
    d.append(g); const more = el('div', '', {className: 'row'}); if (a.can.includes('plugins')) more.append(tick('Its own plugins', s.plugins, v => saveAgent(a.id, {plugins: v}))); if (a.can.includes('subagents')) more.append(tick('Subagents', s.subagents, v => saveAgent(a.id, {subagents: v})));
    if (a.has_key) more.append(el('button', 'Forget the key', {onclick: async () => { await post('/key', {id: a.id, key: ''}); await loadTeam(); showAgents(); }})); d.append(more);
    const w = blindText(a); if (w) d.append(el('p', w, {className: 'warn'})); if (s.access === 'full') d.append(el('p', 'It has full access to your files.', {className: 'warn'})); return d;
  }));
  const t = teamSet(); $('g_lead').replaceChildren(new Option('The first one that is ready', ''), ...crew.agents.filter(a => !a.remote).map(a => new Option(a.title, a.id))); $('g_lead').value = t.lead; for (const n of ['parallel', 'rounds', 'review', 'calls']) $('g_' + n).value = t[n]; $('g_change_existing').checked = t.change_existing;
}
$('g_lead').onchange = e => saveTeam({lead: e.target.value}); $('g_change_existing').onchange = e => saveTeam({change_existing: e.target.checked}); for (const n of ['parallel', 'rounds', 'review', 'calls']) $('g_' + n).onchange = async e => { if (!await saveTeam({[n]: +e.target.value})) e.target.value = teamSet()[n]; };
document.querySelector('[data-page=team]').addEventListener('click', async () => { await loadTeam(); showAgents(); });
$('t_set').onclick = async () => { if (guest.on) return $('cowork').onclick(); await $('opensettings').onclick(); document.querySelector('[data-page=team]').click(); };

// ---- cowork ----
// The other one saved the layout that is open here. Not while something is being dragged, and undo starts afresh so it cannot take back their work
let following = Promise.resolve(), switchLine = Promise.resolve(), switching = 0, catching = false; // a build may play for long, or wait in a hidden window, so opening a layout does not queue behind it
function follows(name) { const was = layoutName; following = following.then(async () => { while (giz.dragging || playing || timer || switching) await sleep(100); await queue; const gone = () => switching || ![was, name].includes(layoutName); if (gone()) return; const r = await fetch('/layout?name=' + encodeURIComponent(name)); if (!r.ok) return; const data = await r.json(); if (gone() || timer) return; if (giz.dragging || playing) return void follows(name); catching = true; layoutName = name; const typing = document.activeElement?.matches?.('input,textarea') ? document.activeElement : null; await restore(JSON.stringify(data.items.map(d => d.window))); past = []; future = []; $('undo').disabled = true; settle(); if (typing?.isConnected) typing.focus(); showName(); }).catch(e => note('The other change could not be shown: ' + e, true)).finally(() => catching = false); }
let host = null, withThem = false, people = [], askLine = Promise.resolve();
const coSay = (t, bad) => { $('co_state').textContent = t || ''; $('co_state').className = bad ? 'bad' : ''; }, others = () => guest.on ? [guest.host] : host?.people.map(p => p.name) || [];
function coShow() {
  const hosting = !!host?.on; $('co_start').hidden = hosting || guest.on; $('co_hosting').hidden = !hosting; $('co_guest').hidden = !guest.on; if (hosting) { $('co_show').value = pretty(host.code); $('co_people').textContent = host.people.length ? 'Here now: ' + host.people.map(p => p.name + (p.agents.length ? ` with ${p.agents.map(a => a.title.split(' (')[0]).join(', ')}` : '')).join('; ') : 'Nobody has joined yet.'; }
  const o = others(); $('cowork').textContent = guest.on ? `In ${guest.host}'s project` : hosting ? o.length ? 'Cowork: ' + o.length : 'Cowork: waiting' : 'Cowork'; $('cowork').classList.toggle('go', guest.on || hosting); $('with').hidden = !o.length; $('with').textContent = 'Follow ' + (o[0] || ''); if (!o.length) setWith(false); if (guest.on) $('co_used').textContent = `${guest.asked} answered so far.`;
}
const setWith = on => { withThem = on; press('with', on); }; $('with').onclick = () => { setWith(!withThem); if (withThem) setFollow(false); }; ctl.addEventListener('start', () => setWith(false)); r.domElement.addEventListener('wheel', () => setWith(false), {passive: true});
async function hear(name, d) { // which layout the other one opened, and where they look
  if (typeof d.open === 'string' && d.open) { host?.people.forEach(p => p.name !== name && p.link.tell({open: d.open})); switching++; switchLine = switchLine.then(async () => { while (giz.dragging || catching) await sleep(100); if (d.open === layoutName) return void (told = d.open); const was = showing; await openLayout(d.open); told = layoutName; tab(was); note(`${name} opened ${d.open}.`); }).catch(e => note(`The layout ${name} opened could not be shown: ` + e, true)).finally(() => switching--); return; }
  if (!withThem || name !== others()[0] || !Array.isArray(d.look) || d.look.length !== 6 || !d.look.every(Number.isFinite)) return; const [a, b, c, x, y, z] = d.look; goal = null; cam.position.set(a, b, c); ctl.target.set(x, y, z); ctl.update(); wake();
}
let lookSent = '', told = ''; setInterval(() => { if (!others().length) return void (told = ''); const tell = d => guest.on ? guest.link.tell(d) : host.tell(d);
  if (layoutName && layoutName !== told) { told = layoutName; tell({open: layoutName}); } // both always have the same layout open, or a new shape would only be seen by the one who made it
  if (withThem) return; const look = [...cam.position.toArray(), ...ctl.target.toArray()].map(n => +n.toFixed(4)), d = {look}, t = JSON.stringify(d); if (t === lookSent) return; lookSent = t; tell(d); }, 120);
$('cowork').onclick = async () => { $('co_name').value = myName(); coSay(''); coShow(); $('co').showModal(); if (guest.on) await lendList(); }; $('co_close').onclick = () => $('co').close(); $('co_name').onchange = e => localStorage.setItem('my name', e.target.value.trim());
const needName = () => { if ($('co_name').value.trim()) { localStorage.setItem('my name', $('co_name').value.trim()); return true; } coSay('Write your name first.', true); $('co_name').focus(); return false; };
const letIn = name => askLine = askLine.catch(() => {}).then(async () => { while ($('sure').open) await sleep(200); return sure(`Let ${name} in?`, `${name} has your code. They will see and can change the models, layouts, code and messages in this project, and give tasks to your AI team, which uses your plan or credits. Models and pictures also go to the AIs they share. While they are here your team AIs have no full file access and no plugins. If an AI of yours listens to the Message tab, it can read what they write there.`, 'Let them in'); });
$('co_host').onclick = async () => { if (!needName()) return; $('co_host').disabled = true; coSay('Starting.'); host = new Host(myName(), cfg.version, letIn, t => { coShow(); lookSent = told = ''; if (t) note(t); }, hear); try { await host.start(); coSay(''); } catch (e) { host = null; coSay('It could not start: ' + e.message, true); } $('co_host').disabled = false; coShow(); };
$('co_copy').onclick = () => { $('co_show').select(); document.execCommand('copy'); coSay('Copied.'); }; $('co_stop').onclick = async () => { const h = host; host = null; await h.stop(); coSay('The session has ended.'); coShow(); };
$('co_join').onclick = async () => { if (!needName()) return; const code = $('co_code').value; if (code.toUpperCase().replace(/[^A-Z0-9]/g, '').length !== 20) return coSay('A code has 20 letters and numbers.', true); if (timer) await flush(); await queue; sessionStorage.setItem('join', code); location.href = '/?join'; };
$('co_leave').onclick = () => location.href = '/'; $('co_most').onchange = e => guest.most = Math.max(1, +e.target.value || 40);
async function lendList() { const c = await (await atHome('/team')).json(); $('co_agents').replaceChildren(...c.agents.filter(a => a.ready && !a.remote).map(a => tick(a.title, guest.agents.some(g => g.id === a.id), on => { lend(on ? [...guest.agents, {id: a.id, title: a.title}] : guest.agents.filter(g => g.id !== a.id)); }))); if (!$('co_agents').children.length) $('co_agents').textContent = 'None of your AIs is ready. Set them up in Settings in your own project first.'; }
if (guest.on) {
  for (const id of ['opensettings', 'share', 'asknew']) $(id).hidden = true; $('t_set').textContent = 'Share my AIs'; guest.notice = d => hear(guest.host, d); guest.changed = coShow; setWith(true);
  guest.ended = () => { note(`The session with ${guest.host} has ended.`, true); sessionStorage.setItem('join failed', `The session with ${guest.host} has ended.`); setTimeout(() => location.replace('/'), 2500); }; if (guest.lost) guest.ended();
}
coShow(); if (guest.on) setWith(true); const failed = sessionStorage.getItem('join failed'); if (failed && !guest.on) { sessionStorage.removeItem('join failed'); $('co_name').value = myName(); $('co').showModal(); coSay(failed, true); }

// ---- start, then wait for new versions ----
$('title').textContent = 'Nothing open'; $('sub').textContent = 'Press Models or Add shape, or ask your AI to model something. Connect it in Settings.'; await library();
if (ask.has('open')) await addFirst(ask.get('open')); else if (ask.has('layout')) await openLayout(ask.get('layout'));
async function addFirst(ref) { const i = put({kind: 'model', ref, guest: true}, await load(ref)); last = snap(); settle(); listItems(); refresh(); heading(); look(boxOf(i.holder), 1.15, HOME); note('Opened by itself. Add or move something to start a layout.'); }
let v = -1, s = 0, e = 0, m = 0, n = 0, first = true, seenSource = '';
for (;;) {
  try {
    const st = await (await fetch(`/state?v=${v}&s=${s}&e=${e}&m=${m}&n=${n}&w=${me}&layout=${encodeURIComponent(layoutName)}`)).json();
    if (first) { first = false; v = st.version; s = st.shot.id; e = st.edit?.id || 0; m = st.mail; n = st.news.id; await loadMail(); await loadTeam(); seenSource = st.file + st.source; continue; } { if (st.edit?.id > e) { e = st.edit.id; await aiEdits(st.edit); } if (st.shot.id > s) { s = st.shot.id; await picture(st.shot.view); } }
    if (st.news.id > n) { n = st.news.id; if (st.news.by !== me && layoutName && [st.news.name, st.news.was].includes(layoutName)) follows(st.news.name); }
    if (st.mail !== m) { m = st.mail; cfg.update = st.update; cfg.sending = st.sending; showUpdate(); await loadMail(); await loadTeam(); }
    if (st.version == v) continue; v = st.version; const ref = st.file.replace('.sculta', ''), here = items.some(i => i.ref === ref) || fittedOn(ref).length > 0;
    if (!main && !here) { seenSource = st.file + st.source; continue; } // other windows only follow later changes to models they hold
    if (st.building || st.error || !layoutName) note(st.building ? `Building ${st.file}` : st.error || (st.textured ? 'Up to date with the saved file, with textures.' : 'Up to date with the saved file. Textures follow shortly.'), !!st.error);
    if (!st.building && !st.error && st.source && st.file + st.source !== seenSource) { seenSource = st.file + st.source; const g = await new GLTFLoader().loadAsync('/model.glb?v=' + v); cache.set(ref, Promise.resolve(g.scene.clone())); play(g.scene, st.source, st.file, false); }
    if (st.textured) {
      const done = (await new GLTFLoader().loadAsync('/textured.glb?v=' + v)).scene; cache.set(ref, Promise.resolve(done.clone())); items.filter(x => x.ref === ref).forEach(i => dress(i, done));
      if (fittedOn(ref).length) (async () => { while (playing) await sleep(100); fittedOn(ref).forEach(fitPayload); })();
    }
  } catch (x) { note('Lost contact with the model server. Close and reopen this window.\n' + x, true); await sleep(1000); }
}
