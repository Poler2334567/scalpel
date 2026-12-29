// Reading model files and making meshes lighter. No page code here, so it can be tested by itself.
import * as T from '/vendor/three.js';
import {GLTFLoader} from '/vendor/GLTFLoader.js';
import {GLTFExporter} from '/vendor/GLTFExporter.js';
import {OBJLoader} from '/vendor/OBJLoader.js';
import {STLLoader} from '/vendor/STLLoader.js';
import {MeshoptSimplifier as S} from '/vendor/MeshSimplifier.js';

export const UNITS = {mm: .001, cm: .01, m: 1, in: .0254};
export const triangles = o => { let n = 0; o.traverse(m => { if (m.isMesh) n += size(m.geometry); }); return n; };
const size = g => (g.index || g.attributes.position)?.count / 3 | 0;

// Same rows get the same number. rows: a Float32Array with `width` numbers for each vertex. Returns [number of each vertex, the first vertex of each number]
function same(rows, width) {
  const n = rows.length / width, bits = new Uint32Array(rows.buffer, rows.byteOffset, rows.length); let room = 1024; while (room < n * 2) room *= 2;
  const table = new Int32Array(room).fill(-1), id = new Uint32Array(n), first = [];
  for (let i = 0; i < n; i++) {
    let h = 17; for (let k = 0; k < width; k++) h = Math.imul(h ^ bits[i * width + k], 0x9e3779b1) ^ h >>> 15;
    for (h &= room - 1; ; h = h + 1 & room - 1) {
      const c = table[h]; if (c < 0) { table[h] = first.length; id[i] = first.length; first.push(i); break; }
      const j = first[c]; let k = 0; while (k < width && bits[i * width + k] === bits[j * width + k]) k++; if (k === width) { id[i] = c; break; }
    }
  }
  return [id, first];
}
// All numbers of a geometry in one table, with equal vertices joined: {index, count, parts: [{name, width, data}]}
function weld(g, skip = []) {
  const parts = Object.entries(g.attributes).filter(([name]) => name !== 'tangent' && !skip.includes(name)).map(([name, a]) => ({name, width: a.itemSize, a})), width = parts.reduce((s, p) => s + p.width, 0), n = g.attributes.position.count, rows = new Float32Array(n * width);
  let at = 0; for (const p of parts) { const fine = p.name === 'position' ? 0 : p.name === 'normal' ? 1e3 : 1e5; for (let i = 0; i < n; i++) for (let k = 0; k < p.width; k++) { const v = p.a.getComponent(i, k); rows[i * width + at + k] = (fine ? Math.round(v * fine) / fine : v) + 0; } at += p.width; } // + 0 turns -0 into 0
  const [id, first] = same(rows, width), index = new Uint32Array(g.index ? g.index.count : n); for (let i = 0; i < index.length; i++) index[i] = id[g.index ? g.index.getX(i) : i];
  return {index, count: first.length, parts: parts.map(({name, width: w, a}) => { const data = new Float32Array(first.length * w); first.forEach((v, i) => { for (let k = 0; k < w; k++) data[i * w + k] = a.getComponent(v, k); }); return {name, width: w, data}; })};
}
function geometry({index, parts}) {
  const [to, count] = S.compactMesh(index), g = new T.BufferGeometry(); // renumbers index and leaves out unused vertices
  for (const {name, width, data} of parts) { const d = new Float32Array(count * width); for (let i = 0; i < to.length; i++) if (to[i] !== 0xffffffff) for (let k = 0; k < width; k++) d[to[i] * width + k] = data[i * width + k]; g.setAttribute(name, new T.BufferAttribute(d, width)); }
  g.setIndex(new T.BufferAttribute(count > 65535 ? index : new Uint16Array(index), 1)); return g;
}
// Round where faces meet at less than `angle` degrees, sharp elsewhere. For files that hold no normals
function smooth(g, angle = 40) {
  const w = weld(g, ['normal']), p = w.parts.find(q => q.name === 'position').data, [spot] = same(p, 3), n = w.index.length, face = new Float32Array(n), a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3(), at = new Map(), limit = Math.cos(angle * Math.PI / 180);
  for (let i = 0; i < n; i += 3) { a.fromArray(p, w.index[i] * 3); b.fromArray(p, w.index[i + 1] * 3).sub(a); c.fromArray(p, w.index[i + 2] * 3).sub(a); b.cross(c).toArray(face, i); for (let k = 0; k < 3; k++) { const s = spot[w.index[i + k]], l = at.get(s); l ? l.push(i) : at.set(s, [i]); } }
  const out = new T.BufferGeometry(), normal = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const f = i - i % 3; a.fromArray(face, f); const la = a.length() || 1; c.set(0, 0, 0); for (const o of at.get(spot[w.index[i]])) { b.fromArray(face, o); if (o === f || a.dot(b) >= limit * la * b.length()) c.add(b); } c.normalize().toArray(normal, i * 3); }
  for (const {name, width, data} of w.parts) { const d = new Float32Array(n * width); for (let i = 0; i < n; i++) for (let k = 0; k < width; k++) d[i * width + k] = data[w.index[i] * width + k]; out.setAttribute(name, new T.BufferAttribute(d, width)); }
  out.setAttribute('normal', new T.BufferAttribute(normal, 3)); return geometry(weld(out));
}

// One mesh. error: how far the surface may move, in the units of the mesh
function lighter(g, {keep, detail, borders, loose}, error) {
  const w = weld(g), get = name => w.parts.find(p => p.name === name), pos = get('position').data, goal = Math.max(12, Math.floor(size(g) * keep / 100)) * 3;
  const extra = w.parts.filter(p => /^(normal|uv\d?|color)$/.test(p.name)), width = extra.reduce((s, p) => s + p.width, 0), rows = new Float32Array(w.count * width), weights = [], hard = new Uint8Array(w.count);
  let at = 0; for (const p of extra) { for (let k = 0; k < p.width; k++) weights.push((p.name === 'normal' ? .5 : 1) * (.2 + detail / 100)); for (let i = 0; i < w.count; i++) for (let k = 0; k < p.width; k++) rows[i * width + at + k] = p.data[i * p.width + k]; at += p.width; }
  const [spot, first] = same(pos, 3), seam = new Uint8Array(first.length), paint = extra.filter(p => p.name !== 'normal'); // a seam in the painting stays in place, or the picture would smear
  for (let i = 0; i < w.count; i++) for (const p of paint) for (let k = 0; k < p.width; k++) if (Math.abs(p.data[i * p.width + k] - p.data[first[spot[i]] * p.width + k]) > 1e-5) seam[spot[i]] = 1;
  for (let i = 0; i < w.count; i++) hard[i] = seam[spot[i]] * 2;
  const flags = ['ErrorAbsolute', 'Permissive', ...(borders ? ['LockBorder'] : []), ...(loose ? ['Prune'] : [])];
  const [index] = width ? S.simplifyWithAttributes(w.index, pos, 3, rows, width, weights, hard, goal, error, flags) : S.simplify(w.index, pos, 3, goal, error, flags);
  return index.length ? geometry({index: new Uint32Array(index), parts: w.parts}) : null;
}
const breath = () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); }); // lets the page react. Timers wait a second when the window is in the background
// A lighter copy of a model. The original is not touched. keep: percent of the triangles to aim for. detail: 0 to 100, how closely the shape is followed; it wins over keep. going: returns false to give up
export async function clean(model, options, going = () => true) {
  await S.ready; const o = model.clone(), done = new Map(), gone = []; let skipped = 0, rest = 0; o.updateMatrixWorld(true);
  const diagonal = new T.Box3().setFromObject(o).getSize(new T.Vector3()).length() || 1, error = diagonal * .03 * (.0002 / .03) ** (options.detail / 100), scale = new T.Vector3(), meshes = []; o.traverse(m => { m.userData = {}; if (m.isMesh) meshes.push(m); });
  for (const m of meshes) {
    if (m.isSkinnedMesh || Object.keys(m.geometry.morphAttributes).length || m.geometry.groups.length || !size(m.geometry)) { skipped++; continue; }
    if (!done.has(m.geometry)) { if (performance.now() - rest > 40) { await breath(); rest = performance.now(); } if (!going()) return null; m.getWorldScale(scale); const g = lighter(m.geometry, options, error / (Math.max(...scale.toArray().map(Math.abs)) || 1)); done.set(m.geometry, g && size(g) < size(m.geometry) ? g : g ? m.geometry : null); }
    const g = done.get(m.geometry); if (g) m.geometry = g; else gone.push(m);
  }
  if (gone.length < meshes.length) gone.forEach(m => m.children.length ? m.geometry = new T.BufferGeometry() : m.removeFromParent());
  return {model: o, before: triangles(model), after: triangles(o), removed: gone.length, skipped};
}

export const toGlb = o => { const s = new T.Scene(); s.children = [...o.children]; return new GLTFExporter().parseAsync(s, {binary: true, onlyVisible: false}); }; // a scene, or the exporter wraps it in one more group
export const kindOf = name => /\.(glb|obj|stl)$/i.exec(name)?.[1].toLowerCase();
// A file from another program: {model, glb}. unit and up count for obj and stl, which do not say it themselves
export async function read(name, buffer, {unit = 'mm', up = 'z'} = {}) {
  const kind = kindOf(name); if (!kind) throw Error('Scalpel can import .glb, .obj and .stl files.');
  if (kind === 'glb') { const model = (await new GLTFLoader().parseAsync(buffer, '')).scene; if (!triangles(model)) throw Error('There is no mesh in this file.'); return {model, glb: buffer}; }
  await S.ready; const model = new T.Group(), text = kind === 'obj' ? new TextDecoder().decode(buffer) : '', turn = new T.Matrix4().makeScale(UNITS[unit], UNITS[unit], UNITS[unit]); if (up === 'z') turn.premultiply(new T.Matrix4().makeRotationX(-Math.PI / 2));
  const add = (g, name, old) => { if (!size(g)) return; g.deleteAttribute('uv1'); g.applyMatrix4(turn); const m = new T.Mesh(kind === 'stl' || !/^vn /m.test(text) ? smooth(g) : geometry(weld(g)), new T.MeshStandardMaterial({name: old?.name || 'Grey', color: old?.color || 0x9a9fa3, roughness: .6, vertexColors: !!g.attributes.color})); m.name = name; model.add(m); };
  if (kind === 'stl') add(new STLLoader().parse(buffer), 'Part'); else new OBJLoader().parse(text).traverse(m => {
    if (!m.isMesh) return; const all = [m.material].flat(), g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry;
    if (g.groups.length < 2) return add(g, m.name || 'Part', all[0]);
    for (const {start, count, materialIndex} of g.groups) { const part = new T.BufferGeometry(); for (const [n, a] of Object.entries(g.attributes)) part.setAttribute(n, new T.BufferAttribute(a.array.slice(start * a.itemSize, (start + count) * a.itemSize), a.itemSize)); add(part, (m.name || 'Part') + '_' + (all[materialIndex]?.name || materialIndex), all[materialIndex]); }
  });
  if (!triangles(model)) throw Error('There is no mesh in this file.'); return {model, glb: await toGlb(model)};
}
