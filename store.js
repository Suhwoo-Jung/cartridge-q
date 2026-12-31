// 기기 안 저장소(IndexedDB)와 변경 기록(op) 관리.
// 모든 수정은 "무엇을 언제 바꿨는지"를 한 건씩 기록하고, 화면에 보이는 상태는 그 기록을 시간순으로 다시 적용해 만든다.
import { parsePack } from './pack.js';

let db;
export const S = {
  dev: '', seq: 0, clock: 0,
  ops: new Map(),
  ent: { n: new Map(), q: new Map(), a: new Map(), s: new Map(), x: new Map(), p: new Map(), k: new Map(), t: new Map(), b: new Map() },
  conflicts: [],
  questions: new Map(),
  meta: {},
};
export const D = { dirty: true };
const MEMO_FIELDS = { n: ['memo'], q: ['memo'] };

function req(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
function done(tx) { return new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('저장이 취소되었습니다.')); }); }

export async function init() {
  db = await new Promise((res, rej) => {
    const r = indexedDB.open('cartridge-q', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('meta');
      d.createObjectStore('ops', { keyPath: 'id' });
      d.createObjectStore('q', { keyPath: 'key' });
      d.createObjectStore('img');
      d.createObjectStore('blob');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const tx = db.transaction(['meta', 'ops', 'q']);
  const [mk, mv, ops, qs] = await Promise.all([
    req(tx.objectStore('meta').getAllKeys()), req(tx.objectStore('meta').getAll()),
    req(tx.objectStore('ops').getAll()), req(tx.objectStore('q').getAll()),
  ]);
  mk.forEach((k, i) => { S.meta[k] = mv[i]; });
  if (!S.meta.dev) {
    const a = new Uint8Array(4); crypto.getRandomValues(a);
    await setMeta('dev', [...a].map((x) => x.toString(36).padStart(2, '0')).join('').slice(0, 6));
  }
  S.dev = S.meta.dev;
  for (const o of ops) S.ops.set(o.id, o);
  for (const q of qs) S.questions.set(q.key, q);
  rebuild();
}

export async function setMeta(k, v) {
  S.meta[k] = v;
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put(v, k);
  await done(tx);
}

function cmp(a, b) { return a.ts - b.ts || (a.dev < b.dev ? -1 : a.dev > b.dev ? 1 : 0) || a.n - b.n; }
function opn(o) { return Number(o.id.slice(o.id.lastIndexOf('-') + 1)); }

function ent(e, k) {
  let m = S.ent[e];
  if (!m) m = S.ent[e] = new Map();
  let x = m.get(k);
  if (!x) { x = { id: k, _m: {} }; m.set(k, x); }
  return x;
}

function apply(o, rawConf) {
  const x = ent(o.e, o.k);
  for (const f in o.set) {
    const cur = x._m[f];
    if (rawConf && cur && (MEMO_FIELDS[o.e] || []).includes(f)) {
      const curOp = S.ops.get(cur);
      const baseOp = o.base ? S.ops.get(o.base) : null;
      const baseText = baseOp ? baseOp.set[f] : '';
      if (curOp && curOp.dev !== o.dev && cur !== o.base && x[f] && x[f] !== o.set[f] && baseText !== x[f]) {
        rawConf.push({ id: cur, e: o.e, k: o.k, f, other: x[f], by: curOp.dev, at: curOp.ts });
      }
    }
    x[f] = o.set[f];
    x._m[f] = o.id;
  }
}

export function rebuild() {
  for (const k in S.ent) S.ent[k] = new Map();
  const list = [...S.ops.values()];
  for (const o of list) o.n = opn(o);
  list.sort(cmp);
  const raw = [];
  S.seq = 0; S.clock = 0;
  for (const o of list) {
    apply(o, raw);
    if (o.dev === S.dev && o.n > S.seq) S.seq = o.n;
    if (o.ts > S.clock) S.clock = o.ts;
  }
  // 지금 보이는 글이 거쳐 온 이전 판은 충돌이 아니다. 실제로 밀려난 글만 남긴다.
  S.conflicts = raw.filter((c) => {
    if (S.ent.x.get(c.id)?.done) return false;
    const x = S.ent[c.e].get(c.k);
    if (!x || x[c.f] === c.other) return false;
    let p = x._m[c.f], guard = 0;
    while (p && guard++ < 10000) { if (p === c.id) return false; p = S.ops.get(p)?.base; }
    return true;
  });
  D.dirty = true;
}

// 수정 한 건을 기록한다. sets: [[e, k, {필드: 값}], ...] 를 한 번에 저장할 수 있다.
export async function op(...sets) {
  const made = [];
  for (const [e, k, set, extra] of sets) {
    const ts = Math.max(Date.now(), S.clock + 1);
    S.clock = ts;
    const o = { id: `${S.dev}-${++S.seq}`, dev: S.dev, ts, e, k, set, ...(extra || {}) };
    o.n = S.seq;
    for (const f of MEMO_FIELDS[e] || []) if (f in set) o.base = S.ent[e].get(k)?._m[f] || null;
    S.ops.set(o.id, o);
    apply(o, null);
    made.push(o);
  }
  D.dirty = true;
  const tx = db.transaction('ops', 'readwrite');
  for (const o of made) { const { n, ...rest } = o; tx.objectStore('ops').put(rest); }
  await done(tx);
  return made;
}

// 기준 시각이 정해진 기록(분류표 가져오기 등)을 넣는다. 나중에 한 수정이 항상 이긴다.
export async function opAt(list) {
  const tx = db.transaction('ops', 'readwrite');
  for (const { ts, e, k, set } of list) {
    const o = { id: `${S.dev}-${++S.seq}`, dev: S.dev, ts, e, k, set };
    S.ops.set(o.id, o);
    tx.objectStore('ops').put(o);
  }
  await done(tx);
  rebuild();
}

export async function mergeOps(list) {
  const add = list.filter((o) => o && o.id && o.dev && o.set && !S.ops.has(o.id));
  if (!add.length) return 0;
  const tx = db.transaction('ops', 'readwrite');
  for (const o of add) { const { n, ...rest } = o; S.ops.set(o.id, rest); tx.objectStore('ops').put(rest); }
  await done(tx);
  rebuild();
  return add.length;
}

export function allOps() { return [...S.ops.values()].map(({ n, ...o }) => o); }
export function ownOps() { return allOps().filter((o) => o.dev === S.dev); }

// ---- 화면용 파생 정보 ----
export function derive() {
  if (!D.dirty) return D;
  const N = S.ent.n;
  const alive = new Map();
  const isAlive = (id, depth = 0) => {
    if (alive.has(id)) return alive.get(id);
    const x = N.get(id);
    let v = !!x && !x.del && x.name != null && depth < 50;
    if (v && x.parent) v = isAlive(x.parent, depth + 1);
    alive.set(id, v);
    return v;
  };
  const kids = new Map();
  for (const x of N.values()) {
    if (!isAlive(x.id)) continue;
    const p = x.parent || '';
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(x);
  }
  for (const l of kids.values()) l.sort((a, b) => (a.ord || 0) - (b.ord || 0) || String(a.name).localeCompare(String(b.name)));
  const byNode = new Map(), un = [], ex = [];
  for (const q of S.questions.values()) {
    const r = S.ent.q.get(q.key);
    const nid = r && r.node && isAlive(r.node) ? r.node : '';
    if (r && r.ex) { ex.push(q.key); continue; }
    if (!nid) { un.push(q.key); continue; }
    if (!byNode.has(nid)) byNode.set(nid, []);
    byNode.get(nid).push(q.key);
  }
  const total = new Map();
  const count = (id) => {
    let c = (byNode.get(id) || []).length;
    for (const k of kids.get(id) || []) c += count(k.id);
    total.set(id, c);
    return c;
  };
  for (const k of kids.get('') || []) count(k.id);
  const att = new Map();
  for (const a of S.ent.a.values()) {
    if (a.del || !a.q) continue;
    if (!att.has(a.q)) att.set(a.q, []);
    att.get(a.q).push(a);
  }
  for (const l of att.values()) l.sort((a, b) => (a.at || 0) - (b.at || 0));
  const photos = new Map();
  for (const p of S.ent.p.values()) {
    if (p.del || !p.owner) continue;
    if (!photos.has(p.owner)) photos.set(p.owner, []);
    photos.get(p.owner).push(p);
  }
  const trash = [...N.values()].filter((x) => x.del && x.name != null && (!x.parent || isAlive(x.parent)));
  Object.assign(D, { dirty: false, alive: isAlive, kids, byNode, un, ex, total, att, photos, trash });
  return D;
}

export function nodePath(id) {
  const out = [];
  let x = S.ent.n.get(id), g = 0;
  while (x && g++ < 50) { out.unshift(x.name); x = x.parent ? S.ent.n.get(x.parent) : null; }
  return out;
}

export function answerKey(q) { return S.ent.q.get(q.key)?.key || q.answer || null; }
export function attemptOk(a, q) {
  if (a.ans) { const k = answerKey(q); return k ? a.ans === k : null; }
  return a.ok == null ? null : !!a.ok;
}

// ---- 문제와 이미지 ----
export async function importPack(buf, onProgress) {
  const pack = parsePack(buf);
  const src = pack.header.src || 'UW';
  const B = 60;
  for (let i = 0; i < pack.files.length; i += B) {
    const tx = db.transaction('img', 'readwrite');
    const s = tx.objectStore('img');
    for (const f of pack.files.slice(i, i + B)) s.put(pack.slice(f), `${src}:${f.path}`);
    await done(tx);
    if (onProgress) onProgress(Math.min(i + B, pack.files.length), pack.files.length);
  }
  const tx = db.transaction('q', 'readwrite');
  for (const q of pack.header.questions) {
    const rec = { ...q, src, key: `${src}:${q.id}`, pack: pack.header.name };
    tx.objectStore('q').put(rec);
    S.questions.set(rec.key, rec);
  }
  await done(tx);
  const packs = { ...(S.meta.packs || {}) };
  packs[pack.header.name] = { q: pack.header.questions.length, files: pack.files.length, at: Date.now() };
  await setMeta('packs', packs);
  D.dirty = true;
  return { questions: pack.header.questions.length, files: pack.files.length, name: pack.header.name };
}

// 이미지 없이 문제 목록만 넣는다. 이미 묶음으로 받은 문제는 그대로 둔다.
export async function importIndex(questions, src = 'UW') {
  let added = 0;
  const list = questions.filter((q) => q && q.id != null && !(S.questions.get(`${src}:${q.id}`) || {}).pack);
  for (let i = 0; i < list.length; i += 400) {
    const tx = db.transaction('q', 'readwrite');
    for (const q of list.slice(i, i + 400)) {
      const rec = { ...q, src, key: `${src}:${q.id}`, pack: '' };
      tx.objectStore('q').put(rec);
      if (!S.questions.has(rec.key)) added++;
      S.questions.set(rec.key, rec);
    }
    await done(tx);
  }
  D.dirty = true;
  return { total: questions.length, added };
}
export function indexQuestions(src = 'UW') {
  return [...S.questions.values()].filter((q) => q.src === src).map(({ key, pack, src: _s, ...q }) => q);
}

export async function getImg(src, path) {
  const buf = await req(db.transaction('img').objectStore('img').get(`${src}:${path}`));
  return buf ? new Blob([buf], { type: 'image/webp' }) : null;
}
export async function countImgs() { return req(db.transaction('img').objectStore('img').count()); }

export async function putBlob(id, buf) {
  const tx = db.transaction('blob', 'readwrite');
  tx.objectStore('blob').put(buf, id);
  await done(tx);
}
export async function getBlob(id) { return req(db.transaction('blob').objectStore('blob').get(id)); }
export async function blobKeys() { return req(db.transaction('blob').objectStore('blob').getAllKeys()); }

// 들어 있어야 할 이미지가 모두 있는지 대조한다.
export async function verifyImages() {
  const keys = new Set(await req(db.transaction('img').objectStore('img').getAllKeys()));
  const missing = [];
  for (const q of S.questions.values()) {
    for (const f of ['question', 'answer_view', 'explanation', 'question_figs', 'explanation_figs']) {
      for (const im of q[f] || []) if (!keys.has(`${q.src}:${im.src}`)) missing.push(`${q.id} ${im.src}`);
    }
  }
  return { have: keys.size, missing };
}
