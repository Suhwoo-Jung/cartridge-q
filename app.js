import * as st from './store.js';
import { S } from './store.js';
import * as drive from './drive.js';
import { syncNow, downloadPacks, importSheet } from './sync.js';
import { buildPack, planPacks } from './pack.js';
import { CONFIG } from './config.js';
import { $, h, toast, toastOff, modal, ask, askText, sheet, fmtBytes, fmtDate, saveFile } from './ui.js';
import { Tool, setTool, attachInk, undoInk, refreshInk } from './ink.js';
import { isRich, richEditor, memoToHtml, memoToText, joinMemo, hydrate, richOf, newImgKey } from './editor.js';

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
const SOURCES = ['UW', 'Amboss', 'CMS', 'NBME'];
const CONF = [['sure', '확실'], ['mid', '애매'], ['guess', '찍음']];
const SPECIAL = [['0', '억지 문제'], ['0?', '억지일 수도'], ['1', '궁금증 남음']];
const DEFAULT_WHY = ['지식 부족', '헷갈림', '잘못 읽음', '실수'];
const CUT = { exp_end_missing: '해설 끝부분이 캡처되지 않았습니다.', exp_end_maybe: '해설 마지막 줄이 잘렸을 수 있습니다.', exp_top_missing: '그림 윗부분이 잘렸습니다.', choices_end_unseen: '보기 목록의 끝이 캡처되지 않았습니다.' };

const U = {
  mode: 'my', ctx: { t: 'sel' }, sel: [], selHist: [], book: true, view: 'list', cur: null, filter: 'all',
  open: new Set(), pick: null, quick: false, list: [], pane: 'side', urls: [], recUrls: [], search: '', more: false,
  srcOff: new Set(), recOpen: false, edit: null, target: 'q',
};
const L = Object.assign({ side: 280, frac: 0.5, exp: 34, sideHidden: false }, JSON.parse(localStorage.getItem('cq_layout') || '{}'));
let flushMemo = null;
let curEd = null; // 오른쪽 메모 입력칸(지금 열려 있는 것)
let io = null;

// ---------- 공통 ----------
const D = () => st.derive();
const Q = (key) => S.questions.get(key);
const rec = (key) => S.ent.q.get(key) || {};
const natural = (a, b) => String(a).localeCompare(String(b), 'ko', { numeric: true });
const uwOrder = (a, b) => natural(Q(a).folder, Q(b).folder) || Q(a).item - Q(b).item || natural(Q(a).id, Q(b).id);
const myOrder = (a, b) => (rec(a).so ?? 1e9) - (rec(b).so ?? 1e9) || uwOrder(a, b);
const today = (ts) => new Date(ts).toDateString();
const whyList = () => S.ent.s.get('why')?.v || DEFAULT_WHY;
const clientId = () => CONFIG.googleClientId || S.meta.clientId || '';
const srcOk = (key) => !U.srcOff.has(Q(key).src);
const allKeys = () => [...S.questions.keys()].filter(srcOk);
const uwPath = (q) => [q.origin === 'Shelf' ? q.src : `${q.src} · ${q.origin}`, q.domain, q.unit, q.chapter];

function lastAttempt(key) { const l = D().att.get(key); return l && l[l.length - 1]; }
function isWrong(key) { const a = lastAttempt(key); return !!a && st.attemptOk(a, Q(key)) === false; }
function nodeOf(key) { const r = rec(key); return r.node && D().alive(r.node) ? r.node : ''; }

async function act(fn) {
  try { await fn(); } catch (e) { console.error(e); toast(`문제가 생겼습니다: ${e.message || e}`, 8000); }
}
async function leaveField() { if (flushMemo) { const f = flushMemo; flushMemo = null; await f(); } }
function debounce(fn, ms) { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; }

function render() { applyLayout(); renderTop(); renderSide(); renderMain(); renderRec(); $('#body').dataset.pane = U.pane; renderTabs(); }
function go(pane) { U.pane = pane; $('#body').dataset.pane = pane; renderTabs(); }

function applyLayout() {
  const b = $('#body');
  b.style.setProperty('--side', `${L.side}px`);
  b.style.setProperty('--fm', `${L.frac}fr`);
  b.style.setProperty('--fr', `${1 - L.frac}fr`);
  b.style.setProperty('--exp', `${L.exp}%`);
  b.classList.toggle('side-hidden', !!L.sideHidden);
  localStorage.setItem('cq_layout', JSON.stringify(L));
}
function dragSplit(el, onMove) {
  el.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    el.setPointerCapture(ev.pointerId);
    el.classList.add('dragging');
    const move = (e) => { onMove(e); applyLayout(); };
    const up = () => { el.classList.remove('dragging'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
}

// ---------- 상단 ----------
function renderTop() {
  const unsent = S.seq - (S.meta.sentSeq || 0);
  const status = [navigator.onLine ? '온라인' : '오프라인', unsent > 0 ? `보낼 기록 ${unsent}건` : '보낼 기록 없음'].join(' · ');
  const top = $('#top');
  const inp = $('#search') || h('input', {
    id: 'search', type: 'search', placeholder: '검색: 문제 ID, 분류, 메모', 'aria-label': '검색',
    oninput: debounce(() => {
      const v = $('#search').value.trim();
      if (v) act(async () => { await leaveField(); U.ctx = { t: 'search', q: v }; U.view = 'list'; U.book = false; go('main'); renderSide(); renderMain(); });
    }, 250),
  });
  const tool = (mode, label, title, color) => h('button', {
    class: `tool ${Tool.mode === mode && (!color || Tool.color === color) ? 'on' : ''}`, title, 'aria-label': title, 'aria-pressed': Tool.mode === mode && (!color || Tool.color === color) ? 'true' : 'false',
    onclick: () => { setTool(mode, color); renderTop(); },
  }, color ? h('span', { class: 'dot', style: `background:${color}` }) : null, label);
  top.replaceChildren(
    h('button', { class: 'ghost', 'aria-label': '목차 접기 또는 펴기', title: '목차 접기/펴기', onclick: () => { if (window.matchMedia('(min-width: 1180px)').matches) { L.sideHidden = !L.sideHidden; applyLayout(); } else $('#body').classList.toggle('side-open'); } }, '☰'),
    h('strong', { class: 'brand' }, 'Cartridge Q'),
    inp,
    h('div', { class: 'inkbar', role: 'toolbar', 'aria-label': '펜슬 표시 도구' },
      tool('off', '끔', '펜슬 표시 끄기'),
      tool('pen', '펜', '빨강 펜', '#d63a2f'),
      tool('pen', '펜', '파랑 펜', '#2456c9'),
      tool('hl', '형광', '형광펜'),
      tool('erase', '지우개', '지우개'),
      h('button', { class: 'tool', title: '마지막 표시 되돌리기', 'aria-label': '마지막 표시 되돌리기', onclick: () => act(async () => { if (!(await undoInk())) toast('되돌릴 표시가 없습니다.'); renderTop(); }) }, '↶'),
      h('button', { class: `tool ${Tool.finger ? 'on' : ''}`, title: '손가락으로도 그리기', 'aria-pressed': Tool.finger ? 'true' : 'false', onclick: () => { Tool.finger = !Tool.finger; renderTop(); } }, '손가락')),
    h('span', { class: 'status', id: 'status' }, status),
    h('button', { class: U.view === 'sheet' ? 'primary' : '', onclick: () => act(async () => { await leaveField(); U.view = U.view === 'sheet' ? 'list' : 'sheet'; go('main'); render(); }) }, U.view === 'sheet' ? '분류표 닫기' : '분류표'),
    h('button', { class: U.view === 'memos' ? 'primary' : '', onclick: () => act(async () => { await leaveField(); U.view = U.view === 'memos' ? 'list' : 'memos'; go('main'); render(); }) }, U.view === 'memos' ? '메모 모음 닫기' : '메모 모음'),
    h('button', { class: U.view === 'settings' ? 'primary' : '', onclick: () => act(async () => { await leaveField(); U.view = U.view === 'settings' ? 'list' : 'settings'; go('main'); render(); }) }, U.view === 'settings' ? '설정 닫기' : '동기화·설정'));
}

function renderTabs() {
  $('#tabs').replaceChildren(...[['side', '목차'], ['main', '문제'], ['rec', '해설·메모']].map(([p, label]) =>
    h('button', { class: U.pane === p ? 'on' : '', onclick: () => go(p) }, label)));
}

// ---------- 왼쪽: 목차 ----------
function setCtx(ctx, book = false) {
  act(async () => {
    await leaveField();
    U.ctx = ctx; U.view = 'list'; U.cap = 200; U.pick = null; U.filter = 'all'; U.book = book;
    U.quick = ctx.t === 'uw';
    $('#body').classList.remove('side-open');
    go('main');
    renderSide(); renderMain();
  });
}
const ctxIs = (c) => JSON.stringify(U.ctx) === JSON.stringify(c) && U.view === 'list';

function subtreeIds(id, out = []) { out.push(id); for (const k of D().kids.get(id) || []) subtreeIds(k.id, out); return out; }
function ancestors(id) { const out = []; let x = S.ent.n.get(id); while (x && x.parent) { out.push(x.parent); x = S.ent.n.get(x.parent); } return out; }

function changeSel(fn) {
  act(async () => {
    await leaveField();
    U.selHist.push([...U.sel]);
    if (U.selHist.length > 50) U.selHist.shift();
    fn();
    U.ctx = { t: 'sel' }; U.view = 'list'; U.book = true; U.pick = null; U.filter = 'all';
    renderSide(); renderMain();
  });
}
function toggleSel(id) {
  changeSel(() => {
    if (U.sel.includes(id)) { U.sel = U.sel.filter((x) => x !== id); return; }
    const inside = new Set(subtreeIds(id));
    U.sel = [...U.sel.filter((x) => !inside.has(x)), id];
  });
}
function undoSel() {
  if (!U.selHist.length) { toast('되돌릴 선택이 없습니다.'); return; }
  act(async () => { await leaveField(); U.sel = U.selHist.pop().filter((id) => D().alive(id)); U.ctx = { t: 'sel' }; U.view = 'list'; U.book = true; renderSide(); renderMain(); });
}

// 길게 누르기: 0.45초 동안 거의 움직이지 않으면 실행한다.
function longPress(el, fn, allow = null) {
  let timer = null, fired = false, sx = 0, sy = 0;
  const cancel = () => { clearTimeout(timer); timer = null; };
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button > 0 || (allow && !allow(ev))) return;
    fired = false; sx = ev.clientX; sy = ev.clientY;
    timer = setTimeout(() => { fired = true; if (navigator.vibrate) navigator.vibrate(10); fn(); }, 450);
  });
  el.addEventListener('pointermove', (ev) => { if (timer && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 10) cancel(); });
  el.addEventListener('pointerup', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('pointerleave', cancel);
  el.addEventListener('contextmenu', (ev) => { ev.preventDefault(); if (allow && !allow(ev)) return; if (!fired) { fired = true; cancel(); fn(); } });
  el.addEventListener('click', (ev) => { if (fired) { ev.stopImmediatePropagation(); ev.preventDefault(); fired = false; } }, true);
}

function renderSide() {
  const d = D();
  const box = $('#side');
  const keepScroll = box.querySelector('.tree')?.scrollTop || 0;
  const seg = h('div', { class: 'seg' },
    h('button', { class: U.mode === 'my' ? 'on' : '', onclick: () => { U.mode = 'my'; renderSide(); } }, '내 분류'),
    h('button', { class: U.mode === 'uw' ? 'on' : '', onclick: () => { U.mode = 'uw'; renderSide(); } }, '단행본 순서'));
  const have = new Set([...S.questions.values()].map((q) => q.src));
  const srcBar = h('div', { class: 'srcbar', role: 'group', 'aria-label': '문제 출처' }, SOURCES.map((s) =>
    h('label', { class: `src ${have.has(s) ? '' : 'off'}` },
      h('input', { type: 'checkbox', checked: have.has(s) && !U.srcOff.has(s), disabled: !have.has(s), onchange: (ev) => act(async () => { await leaveField(); ev.target.checked ? U.srcOff.delete(s) : U.srcOff.add(s); renderSide(); renderMain(); }) }), ` ${s}`)));
  const rows = [];
  const flat = (label, count, ctx) => h('div', { class: `row quiet ${ctxIs(ctx) ? 'on' : ''}`, style: 'padding-left:12px' }, h('span', { class: 'caret' }),
    h('button', { class: 'row-main', onclick: () => setCtx(ctx) }, h('span', { class: 'row-name' }, label), h('span', { class: 'row-count' }, count)));

  if (U.mode === 'my') {
    const keys = allKeys();
    rows.push(flat('미분류', d.un.filter((k) => srcOk(k) && !isInc(k)).length, { t: 'un' }));
    const incN = d.un.filter((k) => srcOk(k) && isInc(k)).length;
    if (incN) rows.push(flat('불완전 분류', incN, { t: 'inc' }));
    rows.push(flat('틀린 문제', keys.filter(isWrong).length, { t: 'wrong' }));
    rows.push(flat('별표 문제', keys.filter((k) => rec(k).star).length, { t: 'star' }));
    if (d.ex.length) rows.push(flat('제외한 문제', d.ex.filter(srcOk).length, { t: 'ex' }));
    rows.push(h('div', { class: 'sep' }));
    const selOn = U.ctx.t === 'sel' && U.view !== 'settings';
    const covered = new Set(selOn ? U.sel.flatMap((id) => subtreeIds(id)) : []);
    const cnt = new Map();
    const count = (id) => { let c = (d.byNode.get(id) || []).filter(srcOk).length; for (const k of d.kids.get(id) || []) c += count(k.id); cnt.set(id, c); return c; };
    for (const k of d.kids.get('') || []) count(k.id);
    const walk = (parent, depth) => {
      for (const n of d.kids.get(parent) || []) {
        const kids = d.kids.get(n.id);
        const open = U.open.has(n.id);
        const toggle = () => { open ? U.open.delete(n.id) : U.open.add(n.id); renderSide(); };
        const name = h('button', { class: 'row-main', title: '길게 누르면 이 섹션 전체를 선택합니다', onclick: () => (kids ? toggle() : toggleSel(n.id)) },
          h('span', { class: 'row-name' }, n.name), h('span', { class: 'row-count' }, cnt.get(n.id) || 0));
        longPress(name, () => toggleSel(n.id));
        const handle = h('button', { class: 'ghost handle', 'aria-label': `${n.name} 끌어서 옮기기`, title: '끌어서 옮기기' }, '≡');
        startDrag(handle, n.id);
        rows.push(h('div', { class: `row ${selOn && U.sel.includes(n.id) ? 'on' : selOn && covered.has(n.id) ? 'cov' : ''}`, 'data-id': n.id, style: `padding-left:${8 + depth * 14}px` },
          kids ? h('button', { class: 'caret', 'aria-label': open ? '접기' : '펼치기', onclick: toggle }, open ? '▾' : '▸') : h('span', { class: 'caret' }),
          name, handle,
          h('button', { class: 'ghost dots', 'aria-label': `${n.name} 편집`, onclick: () => nodeMenu(n.id) }, '⋯')));
        if (kids && open) walk(n.id, depth + 1);
      }
    };
    walk('', 0);
    if (!(d.kids.get('') || []).length) rows.push(h('p', { class: 'hint' }, '아직 분류가 없습니다. 아래에서 추가하거나, 설정에서 분류표를 가져오세요.'));
    else rows.push(h('p', { class: 'hint' }, '섹션을 길게 누르면 하위 전체가 선택됩니다. 여러 섹션을 이어서 선택할 수 있습니다.'));
    rows.push(h('div', { class: 'side-foot' },
      h('button', { onclick: () => addNode('') }, '+ 섹션 추가'),
      d.trash.length ? h('button', { class: 'ghost', onclick: showTrash }, `휴지통 ${d.trash.length}`) : null));
  } else {
    const tree = new Map();
    for (const key of allKeys()) {
      const q = Q(key);
      let m = tree;
      for (const p of uwPath(q)) { if (!m.has(p)) m.set(p, { kids: new Map(), n: 0, done: 0 }); const x = m.get(p); x.n++; if (d.att.has(q.key)) x.done++; m = x.kids; }
    }
    const walk = (m, prefix, depth) => {
      for (const name of [...m.keys()].sort(natural)) {
        const x = m.get(name);
        const path = [...prefix, name];
        const id = `uw|${path.join('|')}`;
        const leaf = depth === 3;
        const open = U.open.has(id);
        const ctx = { t: 'uw', path };
        rows.push(h('div', { class: `row ${ctxIs(ctx) ? 'on' : ''}`, style: `padding-left:${8 + depth * 14}px` },
          leaf ? h('span', { class: 'caret' }) : h('button', { class: 'caret', 'aria-label': open ? '접기' : '펼치기', onclick: () => { open ? U.open.delete(id) : U.open.add(id); renderSide(); } }, open ? '▾' : '▸'),
          h('button', { class: 'row-main', onclick: () => setCtx(ctx) }, h('span', { class: 'row-name' }, name), h('span', { class: 'row-count' }, `${x.done}/${x.n}`))));
        if (!leaf && open) walk(x.kids, path, depth + 1);
      }
    };
    walk(tree, [], 0);
    rows.push(h('p', { class: 'hint' }, tree.size ? '종이로 푼 결과를 넣을 때 씁니다. 숫자는 결과를 입력한 문항 수 / 전체 문항 수입니다.' : '아직 받은 문제가 없습니다. 설정에서 이미지 묶음을 받으세요.'));
  }
  const tree = h('div', { class: 'tree' }, rows);
  box.replaceChildren(seg, srcBar, tree);
  tree.scrollTop = keepScroll;
}

// 끌어서 옮기기: 줄의 위쪽에 놓으면 그 앞, 아래쪽이면 그 뒤, 가운데면 그 안으로 들어간다.
function startDrag(handle, id) {
  handle.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    handle.setPointerCapture(ev.pointerId);
    const tree = $('#side .tree');
    const banned = new Set(subtreeIds(id));
    let target = null;
    const clear = () => tree.querySelectorAll('.drop-before,.drop-after,.drop-in,.dragging').forEach((e) => e.classList.remove('drop-before', 'drop-after', 'drop-in', 'dragging'));
    handle.closest('.row').classList.add('dragging');
    const move = (e) => {
      const r = tree.getBoundingClientRect();
      if (e.clientY < r.top + 40) tree.scrollTop -= 12; else if (e.clientY > r.bottom - 40) tree.scrollTop += 12;
      const row = document.elementFromPoint(r.left + 40, e.clientY)?.closest?.('.row[data-id]');
      clear();
      handle.closest('.row')?.classList.add('dragging');
      target = null;
      if (!row || banned.has(row.dataset.id)) return;
      const b = row.getBoundingClientRect();
      const f = (e.clientY - b.top) / b.height;
      const where = f < 0.28 ? 'before' : f > 0.72 ? 'after' : 'in';
      row.classList.add(`drop-${where}`);
      target = { id: row.dataset.id, where };
    };
    const up = () => {
      handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
      clear();
      if (target) act(() => dropNode(id, target));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
}
async function dropNode(id, { id: tid, where }) {
  const d = D();
  const t = S.ent.n.get(tid);
  if (where === 'in') {
    const ord = (d.kids.get(tid) || []).reduce((m, x) => Math.max(m, x.ord || 0), 0) + 1;
    await st.op(['n', id, { parent: tid, ord }]);
    U.open.add(tid);
  } else {
    const parent = t.parent || '';
    const sib = (d.kids.get(parent) || []).filter((x) => x.id !== id).map((x) => x.id);
    sib.splice(sib.indexOf(tid) + (where === 'after' ? 1 : 0), 0, id);
    const sets = [];
    sib.forEach((sid, i) => {
      const x = S.ent.n.get(sid);
      const set = {};
      if (x.ord !== i + 1) set.ord = i + 1;
      if (sid === id && (x.parent || '') !== parent) set.parent = parent;
      if (Object.keys(set).length) sets.push(['n', sid, set]);
    });
    if (sets.length) await st.op(...sets);
  }
  renderTop(); renderSide(); renderMain();
}

function pickNode(title, { exclude = null, root = false } = {}) {
  return new Promise((res) => {
    const d = D();
    const items = [];
    const walk = (parent, depth) => { for (const n of d.kids.get(parent) || []) { if (n.id === exclude) continue; items.push({ id: n.id, text: st.nodePath(n.id).join(' › '), depth }); walk(n.id, depth + 1); } };
    walk('', 0);
    let closed = false;
    const fin = (v) => { if (!closed) { closed = true; close(); res(v); } };
    const listEl = h('div', { class: 'pick-list' });
    const inp = h('input', { type: 'search', class: 'wide', placeholder: '섹션 이름으로 찾기', 'aria-label': '섹션 이름으로 찾기', oninput: () => draw() });
    const draw = () => {
      const words = inp.value.toLowerCase().split(/\s+/).filter(Boolean);
      const hit = items.filter((it) => words.every((w) => it.text.toLowerCase().includes(w))).slice(0, 300);
      listEl.replaceChildren(...[
        root ? h('button', { class: 'pick', onclick: () => fin('') }, '(맨 위 단계)') : null,
        ...(!root && !words.length ? recent.filter((id) => id !== exclude && d.alive(id)).map((id) => h('button', { class: 'pick recent', onclick: () => fin(id) }, `최근: ${st.nodePath(id).join(' › ')}`)) : []),
        ...hit.map((it) => h('button', { class: 'pick', style: words.length ? '' : `padding-left:${12 + it.depth * 16}px`, onclick: () => fin(it.id) }, words.length ? it.text : it.text.split(' › ').pop())),
        !hit.length ? h('p', { class: 'hint' }, '맞는 섹션이 없습니다.') : null].filter(Boolean));
    };
    draw();
    const close = modal(title, h('div', null, inp, listEl), [
      h('button', { onclick: () => fin(null) }, '취소'),
      h('button', { onclick: async () => { const id = await addNode(null); if (id) fin(id); } }, '+ 새 섹션 만들기'),
    ]);
  });
}

async function addNode(parent) {
  const name = await askText('새 섹션 이름');
  if (!name) return null;
  if (parent === null) {
    parent = await pickNode('어느 섹션 아래에 만들까요?', { root: true });
    if (parent === null) return null;
  }
  const sib = D().kids.get(parent) || [];
  const ord = sib.reduce((m, x) => Math.max(m, x.ord || 0), 0) + 1;
  const id = `n${S.dev}${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
  await st.op(['n', id, { name, parent, ord, del: 0 }]);
  if (parent) U.open.add(parent);
  renderTop(); renderSide();
  return id;
}

async function addByIds(nodeId) {
  const have = [...new Set([...S.questions.values()].map((q) => q.src))];
  const srcs = SOURCES.filter((s) => s !== 'Amboss' || have.includes(s));
  const ta = h('textarea', { class: 'wide', rows: 5, placeholder: '예: 4650 4395, 4054', 'aria-label': 'Q_ID 목록' });
  const sel = h('select', { 'aria-label': '출처' }, srcs.map((s) => h('option', { value: s }, s)));
  let closed = false;
  const run = () => act(async () => {
    const ids = [...new Set(ta.value.split(/[^0-9A-Za-z_.-]+/).filter(Boolean))];
    if (!ids.length) { toast('Q_ID를 적어 주세요.'); return; }
    const keys = ids.map((id) => `${sel.value}:${id}`);
    const moved = keys.filter((k) => nodeOf(k) && nodeOf(k) !== nodeId).length;
    const unknown = ids.filter((id) => !S.questions.has(`${sel.value}:${id}`));
    await st.op(...keys.map((k) => ['q', k, { node: nodeId }]));
    if (!closed) { closed = true; close(); }
    toast(`${ids.length}문항을 "${S.ent.n.get(nodeId).name}"에 넣었습니다.${moved ? ` 그중 ${moved}문항은 다른 섹션에서 옮겨 왔습니다.` : ''}${unknown.length ? ` 이 기기에 아직 없는 ID: ${unknown.slice(0, 8).join(', ')}${unknown.length > 8 ? ' 등' : ''}. 문제를 받으면 나타납니다.` : ''}`, 9000);
    render();
  });
  const close = modal(`"${S.ent.n.get(nodeId).name}"에 Q_ID로 문제 넣기`, h('div', { class: 'stack' },
    h('p', { class: 'hint' }, '띄어쓰기, 쉼표, 줄바꿈으로 구분해 여러 개를 적을 수 있습니다. 다른 섹션에 있던 문제는 이쪽으로 옮겨집니다.'),
    h('label', null, '출처 ', sel), ta), [h('button', { onclick: () => { closed = true; close(); } }, '취소'), h('button', { class: 'primary', onclick: run }, '넣기')]);
  setTimeout(() => ta.focus(), 50);
}

async function nodeMenu(id) {
  const n = S.ent.n.get(id);
  const a = await sheet(st.nodePath(id).join(' › '), [
    { id: 'sel', label: U.sel.includes(id) ? '선택에서 빼기' : '이 섹션 전체 선택 (길게 누르기와 같음)' },
    { id: 'ids', label: 'Q_ID로 문제 넣기' }, { id: 'child', label: '하위 섹션 추가' }, { id: 'rename', label: '이름 바꾸기' },
    { id: 'move', label: '다른 섹션 아래로 옮기기' }, { id: 'merge', label: '다른 섹션과 합치기' }, { id: 'del', label: '삭제 (문제는 미분류로)', danger: true },
  ]);
  if (!a) return;
  await act(async () => {
    const d = D();
    if (a === 'sel') { toggleSel(id); return; }
    if (a === 'ids') { await addByIds(id); return; }
    if (a === 'child') { await addNode(id); return; }
    if (a === 'rename') { const name = await askText('섹션 이름 바꾸기', n.name); if (name && name !== n.name) await st.op(['n', id, { name }]); }
    if (a === 'move') {
      const p = await pickNode('어느 섹션 아래로 옮길까요?', { exclude: id, root: true });
      if (p === null || p === (n.parent || '')) return;
      const ord = (d.kids.get(p) || []).reduce((m, x) => Math.max(m, x.ord || 0), 0) + 1;
      await st.op(['n', id, { parent: p, ord }]);
      if (p) U.open.add(p);
    }
    if (a === 'merge') {
      const t = await pickNode(`"${n.name}"의 문제와 메모를 어느 섹션으로 합칠까요?`, { exclude: id });
      if (!t) return;
      const target = S.ent.n.get(t);
      const sets = (d.byNode.get(id) || []).map((k) => ['q', k, { node: t }]);
      let ord = (d.kids.get(t) || []).reduce((m, x) => Math.max(m, x.ord || 0), 0);
      for (const c of d.kids.get(id) || []) sets.push(['n', c.id, { parent: t, ord: ++ord }]);
      if (n.memo) sets.push(['n', t, { memo: joinMemo(target.memo, n.memo) }]);
      sets.push(['n', id, { del: 1 }]);
      await st.op(...sets);
      U.sel = U.sel.map((x) => (x === id ? t : x)).filter((x, i, l) => l.indexOf(x) === i);
      toast(`"${n.name}"을(를) "${target.name}"에 합쳤습니다.`);
    }
    if (a === 'del') {
      const c = d.total.get(id) || 0;
      if (!(await ask('섹션 삭제', `"${n.name}"을(를) 삭제합니다. 안에 있는 ${c}문항은 미분류로 가고, 휴지통에서 되살리면 다시 돌아옵니다.`, '삭제'))) return;
      await st.op(['n', id, { del: 1 }]);
      const gone = new Set(subtreeIds(id));
      U.sel = U.sel.filter((x) => !gone.has(x));
    }
    render();
  });
}

function showTrash() {
  const body = h('div', { class: 'sheet' }, D().trash.map((n) =>
    h('button', { onclick: () => act(async () => { await st.op(['n', n.id, { del: 0 }]); close(); render(); toast(`"${n.name}"을(를) 되살렸습니다.`); }) }, `되살리기: ${st.nodePath(n.id).join(' › ')}`)));
  const close = modal('휴지통', body);
}

// ---------- 가운데 ----------
function groupsFor(ctx) {
  const d = D();
  const sortUw = (l) => l.filter(srcOk).sort(uwOrder);
  if (ctx.t === 'sel') return sections(U.sel).filter((x) => x.keys.length).map((x) => ({ label: x.path.join(' › '), keys: x.keys }));
  if (ctx.t === 'un') {
    const g = new Map();
    for (const k of d.un) {
      if (isInc(k)) continue;
      const q = Q(k);
      const label = q.uw && q.uw.topic ? `UW Topic: ${q.uw.topic}` : `챕터: ${q.domain} › ${q.chapter}`;
      if (!g.has(label)) g.set(label, []);
      g.get(label).push(k);
    }
    return [...g.keys()].sort(natural).map((label) => ({ label, keys: sortUw(g.get(label)) }));
  }
  if (ctx.t === 'uw') {
    const g = new Map();
    for (const q of S.questions.values()) {
      const path = uwPath(q);
      if (!ctx.path.every((p, i) => path[i] === p)) continue;
      const label = path.slice(ctx.path.length).join(' › ');
      if (!g.has(label)) g.set(label, []);
      g.get(label).push(q.key);
    }
    return [...g.keys()].sort(natural).map((label) => ({ label, keys: sortUw(g.get(label)) }));
  }
  const all = [...S.questions.keys()];
  if (ctx.t === 'inc') {
    const g = new Map();
    for (const k of d.un) { if (!isInc(k)) continue; const label = `불완전: ${rowNames(k).map((x) => x || '(미정)').join(' › ')}`; if (!g.has(label)) g.set(label, []); g.get(label).push(k); }
    return [...g.keys()].sort(natural).map((label) => ({ label, keys: sortUw(g.get(label)) }));
  }
  if (ctx.t === 'wrong') return [{ label: '', keys: sortUw(all.filter(isWrong)) }];
  if (ctx.t === 'ex') return [{ label: '', keys: sortUw(d.ex) }];
  if (ctx.t === 'star') return [{ label: '', keys: sortUw(all.filter((k) => rec(k).star)) }];
  if (ctx.t === 'search') {
    const words = ctx.q.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = all.filter((k) => {
      const q = Q(k), r = rec(k);
      const text = [q.id, q.domain, q.unit, q.chapter, q.uw?.topic, memoToText(r.memo), r.node ? st.nodePath(r.node).join(' ') : ''].join(' ').toLowerCase();
      return words.every((w) => text.includes(w));
    });
    return [{ label: '', keys: sortUw(hit).slice(0, 300) }];
  }
  return [];
}

function ctxTitle(ctx) {
  if (ctx.t === 'sel') return U.sel.length ? '선택한 범위' : '범위를 선택하세요';
  if (ctx.t === 'uw') return ctx.path.join(' › ');
  if (ctx.t === 'search') return `검색: ${ctx.q}`;
  return { un: '미분류', inc: '불완전 분류', wrong: '틀린 문제', star: '별표 문제', ex: '제외한 문제' }[ctx.t] || '';
}

function passFilter(k) {
  if (U.filter === 'wrong') return isWrong(k);
  if (U.filter === 'star') return !!rec(k).star;
  if (U.filter === 'todo') return !D().att.has(k);
  if (U.filter === 'memo') return !!rec(k).memo;
  if (U.filter === 'open') return rec(k).special === '1';
  if (U.filter === 'unsure') return !!rec(k).unsure;
  return true;
}

function marks(key) {
  const q = Q(key);
  return (D().att.get(key) || []).map((a) => {
    const ok = st.attemptOk(a, q);
    return h('span', { class: `mark ${ok === true ? 'ok' : ok === false ? 'no' : 'na'}`, title: ok === true ? '맞음' : ok === false ? '틀림' : '정답 모름' }, ok === true ? '○' : ok === false ? '✕' : '?');
  });
}

function letterButtons(key) {
  const q = Q(key);
  const a = lastAttempt(key);
  const keyAns = st.answerKey(q);
  const n = U.more || (a && LETTERS.indexOf(a.ans) > 5) ? 10 : 6;
  const btns = LETTERS.slice(0, n).map((Lt) => {
    let cls = 'letter';
    if (a && a.ans === Lt) cls += st.attemptOk(a, q) === false ? ' no' : st.attemptOk(a, q) === true ? ' ok' : ' picked';
    else if (a && a.ans && keyAns === Lt) cls += ' key';
    return h('button', { class: cls, 'aria-label': `${q.id}번 답 ${Lt}`, onclick: (ev) => { ev.stopPropagation(); record(key, Lt); } }, Lt);
  });
  if (n === 6) btns.push(h('button', { class: 'letter ghost', 'aria-label': '보기 G부터 J까지 보이기', onclick: (ev) => { ev.stopPropagation(); U.more = true; renderMain(); renderRecHead(); } }, 'G~J'));
  return h('div', { class: 'letters' }, btns);
}

async function record(key, Lt, forceNew = false) {
  await act(async () => {
    const a = lastAttempt(key);
    const same = a && a.ans && !forceNew && today(a.at) === today(Date.now());
    if (same && a.ans === Lt) await st.op(['a', a.id, { del: 1 }]);
    else if (same) await st.op(['a', a.id, { ans: Lt }]);
    else await st.op(['a', `a${S.dev}-${S.seq + 1}`, { q: key, ans: Lt, at: Date.now(), del: 0 }]);
    renderTop();
    if (!refreshCard(key)) renderMain();
    if (U.cur === key) renderRecHead();
    if (U.mode === 'uw') renderSide();
  });
}

function imgWrap(q, im, alt, urls, lazy) {
  const img = h('img', { alt, class: 'shot' });
  const wrap = h('div', { class: 'shotwrap', style: `width:min(100%, ${im.w}px); aspect-ratio:${im.w} / ${im.h}` }, img);
  const load = () => st.getImg(q.src, im.src).then((blob) => {
    if (!blob) { wrap.replaceWith(h('p', { class: 'hint missing' }, '이 문제의 이미지는 아직 이 기기에 없습니다. 설정에서 이 단원의 이미지 묶음을 받으세요.')); return; }
    const u = URL.createObjectURL(blob);
    urls.push(u);
    img.src = u;
    attachInk(wrap, `img:${q.src}:${im.src}`);
  });
  // 길게 누르면 이 이미지를 메모에 넣는다. 펜슬로 표시하는 중에는 끼어들지 않는다.
  longPress(wrap, () => imgToMemo(q, im), (ev) => ev.pointerType !== 'pen' && !(Tool.mode !== 'off' && Tool.finger));
  if (lazy && io) { wrap._load = load; io.observe(wrap); } else load();
  return wrap;
}

// 문제·해설 이미지를 그 문제의 메모에 넣는다. 사본을 만들지 않고 원래 이미지를 가리키므로 용량이 늘지 않는다.
async function imgToMemo(q, im) {
  const key = q.key;
  const pick = await sheet(`${q.src} ${q.id} 이미지`, [{ id: 'memo', label: '이 이미지를 이 문제의 메모에 넣기' }]);
  if (pick !== 'memo') return;
  const html = `<img data-qi="${q.src}|${im.src}" data-k="${newImgKey()}" data-in="1" style="width:40%">`;
  await act(async () => {
    if (curEd && curEd.m.t === 'q' && curEd.m.k === key && curEd.ed.area.isConnected) {
      curEd.ed.insertBlock(html);
      toast('메모 입력칸에 넣었습니다. 이미지를 누르면 크기와 위치를 바꿀 수 있습니다. 다 되면 저장하세요.', 6000);
      return;
    }
    await leaveField();
    await st.op(['q', key, { memo: joinMemo(rec(key).memo || '', richOf(html)) }]);
    toast('이 문제의 메모 끝에 넣었습니다. 메모의 "고치기"에서 이미지를 누르면 크기와 위치를 바꿀 수 있습니다.', 6000);
    renderTop(); refreshCard(key);
    if (U.cur === key) { renderRecMemo(); renderRecInput(); }
  });
}

function cardFoot(key) {
  const atts = D().att.get(key) || [];
  return h('div', { class: 'card-foot' },
    letterButtons(key),
    h('span', { class: 'qmarks' }, marks(key), rec(key).star ? h('span', { class: 'star' }, '★') : null),
    h('span', { class: 'grow' }),
    h('button', { class: 'sec-btn', title: '이 문제의 섹션 정하기', onclick: () => assign([key], true) }, nodeOf(key) && S.ent.n.get(nodeOf(key)) ? `분류: ${S.ent.n.get(nodeOf(key)).name}` : '분류하기'),
    h('button', { class: U.cur === key ? 'primary' : '', onclick: () => selectQ(key) }, atts.length || U.cur === key ? '해설·메모' : '해설·메모 보기'));
}
function card(key, n) {
  const q = Q(key);
  return h('article', { class: `qcard ${U.cur === key ? 'cur' : ''}`, 'data-key': key },
    h('div', { class: 'card-head' }, h('strong', null, `${n}.`), h('span', { class: 'qid' }, `${q.src} ${q.id}`),
      h('span', { class: 'qwhere' }, `${q.origin !== 'Shelf' ? `${q.origin} · ` : ''}${q.domain} › ${q.chapter} · ${q.item}번`)),
    h('div', { class: 'shots' }, q.question.map((im) => imgWrap(q, im, `문제 ${q.id}`, U.urls, true)), (q.question_figs || []).map((im) => imgWrap(q, im, `문제 ${q.id}의 그림`, U.urls, true)),
      !q.question.length ? h('p', { class: 'hint' }, '이 문제는 문제 화면이 캡처되지 않았습니다.') : null),
    cardFoot(key));
}
function refreshCard(key) {
  const el = $(`#main .qcard[data-key="${CSS.escape(key)}"]`);
  if (!el) return false;
  el.querySelector('.card-foot').replaceWith(cardFoot(key));
  return true;
}
function selectQ(key) {
  act(async () => {
    await leaveField();
    const old = U.cur;
    U.cur = key; U.edit = null; U.more = false;
    for (const k of [old, key]) { if (!k) continue; const el = $(`#main .qcard[data-key="${CSS.escape(k)}"]`); if (el) { el.classList.toggle('cur', k === key); refreshCard(k); } }
    renderRec();
    if (window.matchMedia('(max-width: 699px)').matches) go('rec');
  });
}

function renderMain() {
  for (const u of U.urls) URL.revokeObjectURL(u);
  U.urls = [];
  if (io) io.disconnect();
  const box = $('#main');
  document.body.classList.toggle('sheet-on', U.view === 'sheet' || U.view === 'memos');
  if (U.view === 'settings') { box.replaceChildren(settingsView()); return; }
  if (U.view === 'memos') { const y = box.querySelector('.sh-body')?.scrollTop || 0; box.replaceChildren(M.tab === 'note' ? noteView() : collectView()); const b = box.querySelector('.sh-body'); if (b) b.scrollTop = y; return; }
  if (U.view === 'sheet' && SH.mode === 'mine') { const y = box.querySelector('.sh-body')?.scrollTop || 0; box.replaceChildren(orderView()); const b = box.querySelector('.sh-body'); if (b) b.scrollTop = y; return; }
  if (U.view === 'sheet') { const y = box.querySelector('.sh-body')?.scrollTop || 0; box.replaceChildren(sheetView()); const b = box.querySelector('.sh-body'); if (b) b.scrollTop = y; return; }
  io = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting && e.target._load) { const f = e.target._load; e.target._load = null; io.unobserve(e.target); f(); } }, { root: box, rootMargin: '900px 0px' });

  const groups = groupsFor(U.ctx).map((g) => ({ ...g, keys: g.keys.filter(passFilter) })).filter((g) => g.keys.length);
  U.list = groups.flatMap((g) => g.keys);
  const picking = !!U.pick && !U.book;
  const isSel = U.ctx.t === 'sel';
  const head = h('div', { class: 'list-head' },
    h('h2', null, ctxTitle(U.ctx), h('span', { class: 'count' }, ` ${U.list.length}문항`)),
    isSel ? h('div', { class: 'chips selchips' },
      U.sel.filter((id) => D().alive(id)).map((id) => h('button', { class: 'chip on', title: '선택에서 빼기', onclick: () => toggleSel(id) }, `${st.nodePath(id).slice(-2).join(' › ')} ✕`)),
      h('button', { class: 'chip', disabled: !U.selHist.length, onclick: undoSel }, '↶ 선택 되돌리기'),
      U.sel.length ? h('button', { class: 'chip', onclick: () => changeSel(() => { U.sel = []; }) }, '모두 해제') : null) : null,
    h('div', { class: 'chips' },
      [['all', '전체'], ['todo', '안 푼 것'], ['wrong', '틀린 것'], ['star', '별표'], ['memo', '메모 있음'], ['open', '궁금증 남음'], ['unsure', '분류 미확정']].map(([f, label]) =>
        h('button', { class: `chip ${U.filter === f ? 'on' : ''}`, onclick: () => { U.filter = f; renderMain(); } }, label)),
      h('span', { class: 'grow' }),
      h('button', { class: 'chip', onclick: () => { U.book = !U.book; renderMain(); } }, U.book ? '목록으로 보기' : '문제집으로 보기'),
      !U.book ? h('button', { class: `chip ${U.quick ? 'on' : ''}`, onclick: () => { U.quick = !U.quick; renderMain(); } }, '빠른 결과 입력') : null,
      !U.book ? h('button', { class: `chip ${picking ? 'on' : ''}`, onclick: () => { U.pick = picking ? null : new Set(); renderMain(); } }, picking ? '선택 끝내기' : '여러 개 선택') : null),
    picking ? h('div', { class: 'bulk' },
      h('span', null, `${U.pick.size}개 선택`),
      h('button', { onclick: () => { U.list.forEach((k) => U.pick.add(k)); renderMain(); } }, '모두 선택'),
      h('button', { class: 'primary', disabled: !U.pick.size, onclick: () => assign([...U.pick]) }, '섹션으로 옮기기'),
      h('button', { disabled: !U.pick.size, onclick: () => act(async () => { await st.op(...[...U.pick].map((k) => ['q', k, { node: '' }])); U.pick = new Set(); render(); }) }, '미분류로')) : null);

  const body = h('div', { class: U.book ? 'book' : 'list' });
  let n = 0;
  const cap = U.cap || 200;
  for (const g of groups) {
    if (n >= cap) break;
    if (g.label) {
      body.append(h('div', { class: 'group' }, h('span', null, g.label, h('span', { class: 'count' }, ` ${g.keys.length}`)),
        picking ? h('button', { class: 'ghost', onclick: () => { const all = g.keys.every((k) => U.pick.has(k)); g.keys.forEach((k) => (all ? U.pick.delete(k) : U.pick.add(k))); renderMain(); } }, '묶음 선택') : null));
    }
    for (const k of g.keys) {
      if (n >= cap) break;
      n++;
      if (U.book) { body.append(card(k, n)); continue; }
      const q = Q(k), r = rec(k);
      body.append(h('div', { class: `qrow ${picking && U.pick.has(k) ? 'sel' : ''} ${U.cur === k ? 'cur' : ''}`, onclick: () => { if (picking) { U.pick.has(k) ? U.pick.delete(k) : U.pick.add(k); renderMain(); } else { U.book = true; U.cur = null; renderMain(); selectQ(k); requestAnimationFrame(() => $(`#main .qcard[data-key="${CSS.escape(k)}"]`)?.scrollIntoView({ block: 'start' })); } } },
        picking ? h('span', { class: 'check' }, U.pick.has(k) ? '☑' : '☐') : null,
        h('span', { class: 'qno' }, `${q.item}`),
        h('span', { class: 'qid' }, q.id),
        h('span', { class: 'qwhere' }, U.ctx.t === 'uw' ? (nodeOf(k) ? st.nodePath(nodeOf(k)).join(' › ') : '미분류') : `${q.domain} › ${q.chapter}`),
        h('span', { class: 'qmarks' }, marks(k), r.star ? h('span', { class: 'star' }, '★') : null, r.memo ? h('span', { class: 'has-memo', title: '메모 있음' }, '메모') : null),
        U.quick && !picking ? letterButtons(k) : null));
    }
  }
  if (!U.list.length) {
    body.append(h('p', { class: 'hint pad' }, !S.questions.size ? '아직 받은 문제가 없습니다. 오른쪽 위 "동기화·설정"에서 이미지 묶음을 받으세요.'
      : isSel && !U.sel.length ? '왼쪽 목차에서 섹션을 길게 누르면 그 아래 전체가 선택되어 여기에 문제가 이어서 나옵니다. 하위가 없는 섹션은 짧게 눌러도 됩니다.' : '여기에 해당하는 문제가 없습니다.'));
  }
  if (U.list.length > cap) body.append(h('button', { class: 'more', onclick: () => { const y = box.scrollTop; U.cap = cap + 200; renderMain(); box.scrollTop = y; } }, `다음 200문항 더 보기 (남은 ${U.list.length - cap}문항)`));
  box.replaceChildren(head, body);
}

async function assign(keys, inCard = false) {
  const id = await pickNode(`${keys.length}문항을 어느 섹션으로 옮길까요?`);
  if (!id) return;
  await act(async () => {
    await st.op(...keys.map((k) => ['q', k, { node: id }]));
    recent = [id, ...recent.filter((x) => x !== id)].slice(0, 6);
    localStorage.setItem('cq_recent', JSON.stringify(recent));
    if (U.pick) U.pick = new Set();
    toast(`${keys.length}문항을 "${st.nodePath(id).join(' › ')}"(으)로 옮겼습니다.`);
    renderTop(); renderSide();
    // 문제집 화면에서 한 문제를 분류할 때는 보던 자리가 움직이지 않게 그 카드만 고친다.
    if (!(inCard && keys.length === 1 && refreshCard(keys[0]))) renderMain();
    renderRec();
  });
}
let recent = [];
try { recent = JSON.parse(localStorage.getItem('cq_recent') || '[]'); } catch { recent = []; }

// ---------- 오른쪽: 해설과 메모 ----------
function renderRec() {
  if (flushMemo) { const f = flushMemo; flushMemo = null; f(); }
  for (const u of U.recUrls) URL.revokeObjectURL(u);
  U.recUrls = [];
  const box = $('#rec');
  const key = U.cur && Q(U.cur) ? U.cur : null;
  if (U.view === 'settings' || (!key && !(U.ctx.t === 'sel' && U.sel.length === 1))) {
    box.replaceChildren(h('p', { class: 'hint pad' }, '가운데에서 문제의 "해설·메모 보기"를 누르면 위에는 해설이, 아래에는 메모와 입력칸이 나옵니다.'));
    return;
  }
  const hs = h('div', { class: 'hsplit', role: 'separator', 'aria-label': '해설과 메모 사이 경계', title: '끌어서 높이 조절' });
  dragSplit(hs, (e) => { const r = box.getBoundingClientRect(); L.exp = Math.round(Math.max(12, Math.min(75, ((e.clientY - r.top - (box.querySelector('.rec-head')?.offsetHeight || 0)) / r.height) * 100))); });
  box.replaceChildren(...[
    h('div', { class: 'rec-head' }), key ? h('div', { class: 'rec-exp' }) : null, key ? hs : null,
    h('div', { class: 'rec-memo' }), h('div', { class: 'rec-input' })].filter(Boolean));
  renderRecHead(); if (key) renderRecExp(); renderRecMemo(); renderRecInput();
}

function renderRecHead() {
  const box = $('#rec .rec-head');
  if (!box) return;
  const key = U.cur && Q(U.cur) ? U.cur : null;
  if (!key) { box.replaceChildren(h('h2', null, st.nodePath(U.sel[0]).join(' › '))); return; }
  const d = D(), q = Q(key), r = rec(key);
  const atts = d.att.get(key) || [];
  const last = atts[atts.length - 1];
  const keyAns = st.answerKey(q);
  const nodeId = nodeOf(key);
  const i = U.list.indexOf(key);
  const chip = (on, label, fn) => h('button', { class: `chip ${on ? 'on' : ''}`, 'aria-pressed': on ? 'true' : 'false', onclick: () => act(async () => { await fn(); renderTop(); renderRecHead(); refreshCard(key); }) }, label);
  const parts = [h('div', { class: 'rec-line' },
    h('strong', null, `${q.src} ${q.id}`), h('span', { class: 'hint' }, i >= 0 ? `${i + 1} / ${U.list.length}` : ''),
    h('span', { class: 'qmarks' }, marks(key)),
    h('span', { class: 'grow' }),
    chip(r.star, r.star ? '★' : '☆', () => st.op(['q', key, { star: r.star ? 0 : 1 }])),
    h('button', { class: `chip ${U.recOpen ? 'on' : ''}`, 'aria-expanded': U.recOpen ? 'true' : 'false', onclick: () => { U.recOpen = !U.recOpen; renderRecHead(); } }, U.recOpen ? '기록 접기' : '기록·분류'))];
  parts.push(h('p', { class: nodeId ? 'path' : 'hint' }, nodeId ? st.nodePath(nodeId).join(' › ') : '미분류'));
  if (U.recOpen) {
    parts.push(h('div', { class: 'block' }, h('strong', null, '내가 고른 답'), letterButtons(key),
      atts.length ? h('div', { class: 'atts' }, atts.map((a, n) => {
        const ok = st.attemptOk(a, q);
        const text = [`${n + 1}회차`, a.src === 'sheet' ? '분류표' : fmtDate(a.at), a.ans ? `내 답 ${a.ans}` : null, a.ans && keyAns ? `정답 ${keyAns}` : null].filter(Boolean).join(' · ');
        return h('div', { class: 'att' }, h('span', null, text), h('span', { class: `mark ${ok === true ? 'ok' : ok === false ? 'no' : 'na'}` }, ok === true ? '맞음' : ok === false ? '틀림' : '정답 모름'),
          h('button', { class: 'ghost', 'aria-label': `${n + 1}회차 삭제`, onclick: () => act(async () => { if (await ask('기록 삭제', `${n + 1}회차 기록을 지웁니다.`, '삭제')) { await st.op(['a', a.id, { del: 1 }]); renderTop(); renderRecHead(); refreshCard(key); } }) }, '지우기'));
      })) : h('p', { class: 'hint' }, '답을 누르면 자동으로 채점됩니다. 같은 날 다시 누르면 고쳐지고, 같은 답을 한 번 더 누르면 취소됩니다.'),
      last ? h('button', { class: 'ghost', onclick: async () => { const a = await sheet('새 회차로 기록할 답', LETTERS.map((x) => ({ id: x, label: x }))); if (a) record(key, a, true); } }, '새 회차로 기록') : null));
    if (!q.answer) {
      parts.push(h('div', { class: 'block' }, h('strong', null, '정답 직접 입력'), h('p', { class: 'hint' }, '이 문제는 정답이 캡처되지 않았습니다.'),
        h('div', { class: 'letters' }, LETTERS.map((x) => h('button', { class: `letter ${r.key === x ? 'picked' : ''}`, 'aria-label': `정답을 ${x}로`, onclick: () => act(async () => { await st.op(['q', key, { key: r.key === x ? '' : x }]); renderTop(); renderRec(); refreshCard(key); }) }, x)))));
    }
    if (last) {
      parts.push(h('div', { class: 'block' }, h('strong', null, '확신도'), h('div', { class: 'chips' }, CONF.map(([v, label]) => chip(last.conf === v, label, () => st.op(['a', last.id, { conf: last.conf === v ? '' : v }]))))));
      if (st.attemptOk(last, q) === false) {
        parts.push(h('div', { class: 'block' }, h('strong', null, '틀린 이유'), h('div', { class: 'chips' }, whyList().map((v) => chip(last.why === v, v, () => st.op(['a', last.id, { why: last.why === v ? '' : v }]))),
          h('button', { class: 'chip ghost', onclick: () => act(async () => { const t = await askText('틀린 이유 목록 (쉼표로 구분)', whyList().join(', ')); if (t) { await st.op(['s', 'why', { v: t.split(',').map((x) => x.trim()).filter(Boolean) }]); renderRecHead(); } }) }, '목록 고치기'))));
      }
    }
    parts.push(h('div', { class: 'block' }, h('strong', null, '문제 표시'), h('div', { class: 'chips' },
      SPECIAL.map(([v, label]) => chip(r.special === v, label, () => st.op(['q', key, { special: r.special === v ? '' : v }]))),
      chip(r.unsure, '분류 미확정', () => st.op(['q', key, { unsure: r.unsure ? 0 : 1 }])),
      h('button', { class: `chip ${r.ex ? 'on' : ''}`, onclick: () => act(async () => { await st.op(['q', key, { ex: r.ex ? 0 : 1 }]); render(); }) }, '분류에서 제외'))));
    parts.push(h('div', { class: 'block' },
      h('button', { onclick: () => assign([key]) }, nodeId ? '섹션 바꾸기' : '섹션 정하기'),
      h('p', { class: 'hint' }, [q.uw && q.uw.topic ? `UW Topic: ${q.uw.topic}` : null, r.loc ? `단행본 위치 ${r.loc}` : null, r.ex && r.exWhy ? `제외 이유: ${r.exWhy}` : null].filter(Boolean).join(' · '))));
  }
  box.replaceChildren(...parts);
}

function renderRecExp() {
  const box = $('#rec .rec-exp');
  const q = Q(U.cur);
  const keyAns = st.answerKey(q);
  const figs = (q.explanation_figs || []).filter((im) => !im.same_as_question_fig);
  box.replaceChildren(...[
    h('div', { class: 'pane-title' }, h('strong', null, '해설'), h('span', { class: 'answer' }, keyAns ? `정답 ${keyAns}` : '정답 미확인'), h('span', { class: 'grow' }),
      h('button', { class: 'chip', 'aria-pressed': String(document.body.classList.contains('exp-big')), onclick: (ev) => { const on = document.body.classList.toggle('exp-big'); ev.currentTarget.textContent = on ? '원래 크기로' : '크게 보기'; ev.currentTarget.setAttribute('aria-pressed', String(on)); } }, document.body.classList.contains('exp-big') ? '원래 크기로' : '크게 보기')),
    h('div', { class: 'shots' }, (q.explanation || []).map((im) => imgWrap(q, im, `해설 ${q.id}`, U.recUrls, false)), figs.map((im) => imgWrap(q, im, `해설 ${q.id}의 그림`, U.recUrls, false))),
    !(q.explanation || []).length ? h('p', { class: 'hint' }, '이 문제는 해설 화면이 캡처되지 않았습니다.') : null,
    ...(q.cut || []).map((c) => (CUT[c] ? h('p', { class: 'hint' }, CUT[c]) : null))].filter(Boolean));
  box.scrollTop = 0;
}

function memoTargets() {
  const key = U.cur && Q(U.cur) ? U.cur : null;
  const out = [];
  if (key) out.push({ t: 'q', e: 'q', k: key, label: '문제 메모', owner: `q:${key}` });
  const nid = key ? nodeOf(key) : U.sel[0];
  if (nid && S.ent.n.get(nid)) out.push({ t: 'n', e: 'n', k: nid, label: `섹션 메모: ${S.ent.n.get(nid).name}`, owner: `n:${nid}` });
  return out;
}

function renderRecMemo() {
  const box = $('#rec .rec-memo');
  if (!box) return;
  box.replaceChildren(...memoTargets().map((m) => {
    const memo = S.ent[m.e].get(m.k)?.memo || '';
    const text = h('div', { class: 'memo-text' });
    text.innerHTML = memoToHtml(memo);
    hydrate(text, U.recUrls);
    return h('section', { class: 'memo' },
      h('div', { class: 'memo-head' }, h('strong', null, m.label),
        memo ? h('button', { class: 'ghost', onclick: () => act(async () => { await leaveField(); U.edit = { e: m.e, k: m.k }; U.target = m.t; renderRecInput(true); }) }, '고치기') : null),
      memo ? text : h('p', { class: 'hint' }, m.t === 'q' ? '아직 메모가 없습니다. 아래 입력칸에 적으세요.' : '이 섹션의 모든 문제에 함께 보이는 정리를 적는 곳입니다.'));
  }));
}

function renderRecInput(focus = false) {
  const box = $('#rec .rec-input');
  if (!box) return;
  if (curEd) { curEd.ed.close(); curEd = null; }
  const targets = memoTargets();
  if (!targets.length) { box.replaceChildren(); return; }
  let m = U.edit ? targets.find((x) => x.e === U.edit.e && x.k === U.edit.k) : targets.find((x) => x.t === U.target);
  if (!m) { U.edit = null; m = targets[0]; }
  const editing = !!U.edit;
  const cur = () => S.ent[m.e].get(m.k)?.memo || '';
  const ed = richEditor({ html: editing ? memoToHtml(cur()) : '', placeholder: '여기에 메모를 적습니다. 펜슬로 쓰면 글자로 바뀝니다.', owner: m.owner, urls: U.recUrls, label: `${m.label} 입력칸` });
  const save = async () => {
    if (flushMemo === save) flushMemo = null;
    if (editing) { const v = ed.isEmpty() ? '' : ed.value(); if (v !== cur()) await st.op([m.e, m.k, { memo: v }]); }
    else if (!ed.isEmpty()) await st.op([m.e, m.k, { memo: joinMemo(cur(), ed.value()) }]);
    else return false;
    return true;
  };
  flushMemo = save;
  curEd = { ed, m };
  const finish = () => act(async () => { await save(); U.edit = null; renderTop(); renderRecMemo(); renderRecInput(); if (m.t === 'q') refreshCard(m.k); });
  box.replaceChildren(
    h('div', { class: 'input-head' },
      editing ? h('strong', null, `${m.label} 고치는 중`) : h('div', { class: 'chips' }, targets.map((x) => h('button', { class: `chip ${x === m ? 'on' : ''}`, onclick: () => act(async () => { await leaveField(); U.target = x.t; renderRecMemo(); renderRecInput(true); }) }, x.t === 'q' ? '문제 메모에' : '섹션 메모에'))),
      h('span', { class: 'grow' }),
      editing ? h('button', { onclick: () => { flushMemo = null; U.edit = null; renderRecInput(); } }, '취소') : null,
      h('button', { class: 'primary', onclick: finish }, editing ? '고친 내용 저장' : '메모에 추가')),
    ed.el);
  if (focus) ed.focus();
}

// ---------- 동기화·설정 ----------
function settingsView() {
  const packs = S.meta.packs || {};
  const drivePacks = S.meta.drivePacks || [];
  const missing = drivePacks.filter((p) => !packs[p.name]);
  const info = h('p', { class: 'hint', id: 'store-info' }, '저장 공간 확인 중');
  (async () => {
    const est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : {};
    const kept = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : false;
    const imgs = await st.countImgs();
    info.textContent = `문제 ${S.questions.size}개, 이미지 ${imgs}개, 기록 ${S.ops.size}건. 이 앱이 쓰는 공간 ${fmtBytes(est.usage)} / 허용 ${fmtBytes(est.quota)}. 자동 삭제 방지: ${kept ? '켜짐' : '꺼짐 (홈 화면에 설치하면 켜집니다)'}.`;
  })();
  const sinceBackup = S.meta.lastBackup ? `${fmtDate(S.meta.lastBackup)}` : '없음';
  const sinceSync = S.meta.lastSync ? `${fmtDate(S.meta.lastSync)}` : '없음';
  const fileBtn = (label, accept, multiple, fn) => h('label', { class: 'btn' }, label, h('input', { type: 'file', accept, multiple, hidden: true, onchange: (ev) => act(async () => { await fn([...ev.target.files]); ev.target.value = ''; }) }));

  const sec = (title, ...kids) => h('section', { class: 'card' }, h('h3', null, title), kids);
  return h('div', { class: 'settings' },
    h('h2', null, '동기화·설정'),
    sec('구글 드라이브 동기화',
      h('p', null, `마지막 동기화: ${sinceSync}. 보낼 기록 ${Math.max(0, S.seq - (S.meta.sentSeq || 0))}건.`),
      h('div', { class: 'btns' },
        h('button', { class: 'primary', onclick: () => doSync() }, '지금 동기화'),
        missing.length ? h('button', { onclick: () => doPacks() }, `이미지 묶음 ${missing.length}개 받기 (${fmtBytes(missing.reduce((a, p) => a + p.size, 0))})`) : null),
      drivePacks.length ? h('p', { class: 'hint' }, `드라이브의 이미지 묶음 ${drivePacks.length}개 중 ${drivePacks.length - missing.length}개를 받았습니다.`) : null,
      !CONFIG.googleClientId ? h('p', { class: 'hint' }, '구글 클라이언트 ID: ', h('input', { type: 'text', class: 'wide', value: S.meta.clientId || '', placeholder: '….apps.googleusercontent.com', onchange: (ev) => st.setMeta('clientId', ev.target.value.trim()) })) : null,
      h('p', { class: 'hint' }, `이 주소를 구글 로그인 설정의 "승인된 리디렉션 URI"에 넣어야 합니다: ${drive.redirectUri()}`)),
    S.conflicts.length ? sec(`확인이 필요한 메모 ${S.conflicts.length}건`, conflictList()) : null,
    sec('백업 파일',
      h('p', null, `마지막 백업 파일: ${sinceBackup}. 인터넷 없이도 저장할 수 있습니다.`),
      h('div', { class: 'btns' },
        h('button', { onclick: () => act(exportBackup) }, '백업 파일 저장'),
        fileBtn('백업 파일 불러오기', '.json,application/json', false, importBackup))),
    sec('문제와 이미지',
      info,
      h('div', { class: 'btns' },
        fileBtn('이미지 묶음 파일 가져오기', '.cqp', true, importPackFiles),
        h('button', { onclick: () => act(async () => { toast('대조 중', 0); const v = await st.verifyImages(); toast(v.missing.length ? `이미지 ${v.missing.length}개가 빠져 있습니다. 예: ${v.missing[0]}` : `빠진 이미지가 없습니다. (${v.have}개 확인)`, 8000); }) }, '빠진 이미지 확인'),
        fileBtn('분류표·제외 목록 가져오기', '.json,application/json', false, importSheetFile)),
      h('p', { class: 'hint' }, '분류표는 한 기기에서만 넣고 동기화로 다른 기기에 보내세요. 앱에서 이미 분류하거나 메모한 문제는 건너뜁니다.'),
      Object.keys(packs).length ? h('p', { class: 'hint' }, `받은 묶음: ${Object.keys(packs).sort().join(', ')}`) : null),
    sec('노트북에서: 추출 폴더로 이미지 묶음 만들기',
      h('p', { class: 'hint' }, 'S2CK_UW_extracted 폴더를 고르면 대단원별 묶음을 만들어 드라이브에 올리거나 파일로 저장합니다. 노트북의 크롬이나 엣지에서 쓰세요.'),
      h('label', { class: 'btn' }, '추출 폴더 고르기', h('input', { type: 'file', webkitdirectory: true, multiple: true, hidden: true, id: 'folder-input', onchange: (ev) => act(() => folderChosen([...ev.target.files])) })),
      h('div', { id: 'folder-box' })),
    sec('이 기기',
      h('p', { class: 'hint' }, `기기 번호 ${S.dev} · 앱 버전 ${CONFIG.version}`),
      h('p', { class: 'hint' }, '기기 이름: ', h('input', { type: 'text', value: S.meta.label || '', placeholder: '예: 아이패드', onchange: (ev) => st.setMeta('label', ev.target.value.trim()) }))));
}

function conflictList() {
  return h('div', null, S.conflicts.map((c) => {
    const x = S.ent[c.e].get(c.k);
    const name = c.e === 'q' ? `문제 ${Q(c.k)?.id || c.k}` : `분류 ${x?.name || ''}`;
    const resolve = async (text) => { const sets = [['x', c.id, { done: 1 }]]; if (text != null) sets.unshift([c.e, c.k, { memo: text }]); await st.op(...sets); st.rebuild(); render(); };
    return h('div', { class: 'conflict' },
      h('strong', null, `${name}의 메모가 두 기기에서 다르게 고쳐졌습니다.`),
      h('div', { class: 'two' }, h('div', null, h('em', null, '지금 쓰는 글'), h('pre', null, memoToText(x?.memo || ''))), h('div', null, h('em', null, `다른 글 (${fmtDate(c.at)})`), h('pre', null, memoToText(c.other)))),
      h('div', { class: 'btns' },
        h('button', { onclick: () => act(() => resolve(null)) }, '지금 글 유지'),
        h('button', { onclick: () => act(() => resolve(c.other)) }, '다른 글로 바꾸기'),
        h('button', { class: 'primary', onclick: () => act(() => resolve(joinMemo(x?.memo || '', c.other))) }, '둘 다 이어 붙이기')));
  }));
}

async function doSync() {
  await leaveField();
  if (!navigator.onLine) { toast('인터넷에 연결되어 있지 않습니다. 기록은 기기에 안전하게 남아 있습니다.'); return; }
  if (!clientId()) { toast('구글 클라이언트 ID가 아직 설정되지 않았습니다.'); return; }
  if (!drive.token()) { drive.login(clientId(), 'sync'); return; }
  try {
    const r = await syncNow((m) => toast(m, 0));
    toastOff();
    render();
    modal('동기화 완료', h('div', null,
      h('p', null, `보낸 기록 ${r.sent}건, 받은 기록 ${r.got}건${r.phUp + r.phDown ? `, 사진 보냄 ${r.phUp}장 · 받음 ${r.phDown}장` : ''}.`),
      r.conflicts ? h('p', null, `확인이 필요한 메모가 ${r.conflicts}건 있습니다. 설정 화면에서 고르세요.`) : h('p', null, '확인이 필요한 것은 없습니다.'),
      r.packs.filter((p) => !(S.meta.packs || {})[p.name]).length ? h('p', null, '아직 받지 않은 이미지 묶음이 있습니다. 설정 화면의 "이미지 묶음 받기"를 누르세요.') : null));
  } catch (e) {
    toastOff();
    if (e.auth) { drive.login(clientId(), 'sync'); return; }
    throw e;
  }
}

async function doPacks() {
  await act(async () => {
    if (!drive.token()) { drive.login(clientId(), 'packs'); return; }
    const n = await downloadPacks((m) => toast(m, 0));
    toast(`이미지 묶음 ${n}개를 받았습니다.`);
    render();
  });
}

async function exportBackup() {
  await leaveField();
  const photos = {};
  for (const id of await st.blobKeys()) {
    const u8 = new Uint8Array(await st.getBlob(id));
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    photos[id] = btoa(s);
  }
  const d = new Date();
  const name = `cartridge-backup-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${S.dev}.json`;
  await saveFile(new Blob([JSON.stringify({ v: 1, dev: S.dev, at: Date.now(), ops: st.allOps(), photos })], { type: 'application/json' }), name);
  await st.setMeta('lastBackup', Date.now());
  renderMain();
}

async function importBackup([file]) {
  if (!file) return;
  const data = JSON.parse(await file.text());
  if (!Array.isArray(data.ops)) throw new Error('백업 파일이 아닙니다.');
  const n = await st.mergeOps(data.ops);
  const have = new Set(await st.blobKeys());
  for (const id in data.photos || {}) {
    if (have.has(id)) continue;
    const bin = atob(data.photos[id]);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    await st.putBlob(id, u8.buffer);
  }
  toast(`백업 파일에서 새 기록 ${n}건을 합쳤습니다.`);
  render();
}

async function importPackFiles(files) {
  let q = 0, f = 0;
  for (const file of files) {
    const r = await st.importPack(await file.arrayBuffer(), (a, b) => toast(`${file.name} 저장 중 (${a}/${b})`, 0));
    q += r.questions; f += r.files;
  }
  toast(`문제 ${q}개, 이미지 ${f}개를 넣었습니다.`);
  render();
}

async function importSheetFile([file]) {
  if (!file) return;
  const rows = JSON.parse(await file.text());
  if (!Array.isArray(rows) || !rows.length || !(rows[0].path || rows[0].reason !== undefined)) throw new Error('분류표 파일이 아닙니다.');
  const r = await importSheet(rows);
  toast(`${r.rows}행 중 새로 적용 ${r.rows - r.skipped}행 (문제 배치 ${r.assigned}건, 메모 ${r.memos}건, 정오 ${r.results}건, 제외 ${r.excluded}건). 이미 넣은 ${r.skipped}행은 건너뛰었습니다.${r.gaps ? ` 윗단계가 빈 ${r.gaps}행은 분류표에서 확인하세요.` : ''}`, 9000);
  render();
}

// 노트북: 추출 폴더에서 묶음 만들기
let folderState = null;
async function folderChosen(files) {
  const rel = (f) => f.webkitRelativePath.split('/').slice(1).join('/');
  const map = new Map(files.map((f) => [rel(f), f]));
  const idx = map.get('questions.json');
  if (!idx) throw new Error('고른 폴더에 questions.json이 없습니다. S2CK_UW_extracted 폴더를 고르세요.');
  const data = JSON.parse(await idx.text());
  const units = new Map();
  for (const q of data.questions) { const u = q.unit.replace(/^\d+\.\s*/, '').replace(/\s*system$/i, ''); if (!units.has(u)) units.set(u, []); units.get(u).push(q); }
  folderState = { map, units, chosen: new Set() };
  const r = await st.importIndex(data.questions, 'UW');
  if (r.added) { await st.setMeta('indexDirty', 1); toast(`전체 문제 목록 ${r.total}개를 넣었습니다. "지금 동기화"를 누르면 다른 기기에도 갑니다.`, 8000); renderTop(); renderSide(); }
  drawFolder();
}
function drawFolder() {
  const { units, chosen } = folderState;
  const names = [...units.keys()].sort(natural);
  $('#folder-box').replaceChildren(
    h('p', null, `문제 ${[...units.values()].reduce((a, l) => a + l.length, 0)}개를 찾았습니다. 묶음으로 만들 대단원을 고르세요.`),
    h('div', { class: 'units' }, names.map((u) => h('label', { class: 'unit' }, h('input', { type: 'checkbox', checked: chosen.has(u), onchange: (ev) => { ev.target.checked ? chosen.add(u) : chosen.delete(u); } }), ` ${u} (${units.get(u).length})`))),
    h('div', { class: 'btns' },
      h('button', { onclick: () => { names.forEach((u) => chosen.add(u)); drawFolder(); } }, '모두 선택'),
      h('button', { class: 'primary', onclick: () => act(() => makePacks('drive')) }, '드라이브에 올리기'),
      h('button', { onclick: () => act(() => makePacks('here')) }, '이 기기에 바로 넣기'),
      h('button', { onclick: () => act(() => makePacks('file')) }, '파일로 저장')));
}
async function makePacks(dest) {
  const { map, units, chosen } = folderState;
  if (!chosen.size) { toast('대단원을 하나 이상 고르세요.'); return; }
  let fid = null, existing = [];
  if (dest === 'drive') {
    if (!clientId()) { toast('구글 클라이언트 ID가 아직 설정되지 않았습니다.'); return; }
    if (!drive.token()) { toast('구글 로그인 후 폴더를 다시 골라 주세요.'); drive.login(clientId(), 'settings'); return; }
    fid = await drive.folder();
    existing = await drive.list(fid);
  }
  let made = 0, lost = 0;
  for (const u of [...chosen].sort(natural)) {
    const qs = units.get(u).slice().sort((a, b) => natural(a.folder, b.folder) || a.item - b.item);
    const plans = planPacks('UW', u, qs, (p) => (map.get(p) ? map.get(p).size : 0));
    for (const p of plans) {
      const files = p.files.filter(([path]) => map.has(path));
      lost += p.files.length - files.length;
      toast(`${p.name} 만드는 중`, 0);
      const blob = new Blob(buildPack({ v: 1, src: 'UW', name: p.name, questions: p.questions, files }, files.map(([path]) => map.get(path))), { type: 'application/octet-stream' });
      if (dest === 'drive') {
        const old = existing.find((f) => f.name === p.name);
        toast(`${p.name} 올리는 중 (${fmtBytes(blob.size)})`, 0);
        await drive.upload(p.name, blob, fid, old && old.id);
      } else if (dest === 'here') {
        await st.importPack(await blob.arrayBuffer(), (x, y) => toast(`${p.name} 넣는 중 (${x}/${y})`, 0));
      } else await saveFile(blob, p.name);
      made++;
    }
  }
  if (dest === 'here') render();
  toast(`묶음 ${made}개를 ${dest === 'drive' ? '드라이브에 올렸습니다' : dest === 'here' ? '이 기기에 넣었습니다' : '저장했습니다'}.${lost ? ` 폴더에 없는 이미지 ${lost}개는 빠졌습니다.` : ''}`, 10000);
}

// ---------- 분류표: 단행본 순서대로 한 줄에 한 문제, 분야와 Sub를 적으면 그 섹션으로 옮긴다 ----------
const SH = { domain: '', unit: '', chapter: '', only: false, gapOnly: false, limit: 300, mode: 'book', top: '', olimit: 300 };
const LEVELS = ['분야', 'Sub1', 'Sub2', 'Sub3', 'Sub4', 'Sub5'];
const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

function kidsByNames(names) {
  const d = D();
  let parent = '';
  for (const name of names) {
    const hit = (d.kids.get(parent) || []).find((n) => same(n.name, name));
    if (!hit) return [];
    parent = hit.id;
  }
  return d.kids.get(parent) || [];
}

// 이름들의 경로로 문제를 옮긴다. 없는 섹션은 만든다. 빈 경로는 미분류로 돌린다.
async function applyPath(keys, names) {
  names = names.map((x) => String(x || '').trim());
  const cut = names.findIndex((x) => !x);
  if (cut >= 0) names = names.slice(0, cut);
  const d = D();
  const sets = [];
  let parent = '', fresh = false;
  let ord = [...S.ent.n.values()].reduce((m, x) => Math.max(m, x.ord || 0), 0);
  for (const name of names) {
    const hit = fresh ? null : (d.kids.get(parent) || []).find((n) => same(n.name, name));
    if (hit) { parent = hit.id; continue; }
    const id = `n${S.dev}${Date.now().toString(36)}${Math.floor(Math.random() * 46656).toString(36)}${sets.length}`;
    sets.push(['n', id, { name, parent, ord: ++ord, del: 0 }]);
    parent = id; fresh = true;
  }
  let moved = 0;
  for (const k of keys) if ((nodeOf(k) || '') !== parent || fresh) { sets.push(['q', k, rec(k).so != null ? { node: parent, so: null } : { node: parent }]); moved++; }
  if (sets.length) await st.op(...sets);
  return { node: parent, moved, made: sets.length - moved };
}

// 깊이 i(0 = 분야)에 있는 살아 있는 섹션들
function nodesAtDepth(i) {
  const d = D();
  const out = [];
  const walk = (parent, depth, path) => { for (const n of d.kids.get(parent) || []) { const p = [...path, n.name]; if (depth === i) out.push({ id: n.id, path: p }); else walk(n.id, depth + 1, p); } };
  walk('', 0, []);
  return out;
}
// 아랫단계만 적힌 경우 윗단계를 채운다. 예: Sub2에 "Ca"만 적으면 그 섹션의 Sub1과 분야가 채워진다.
function fillUp(names) {
  names = names.map((x) => String(x || '').trim());
  for (let i = names.length - 1; i > 0; i--) {
    if (!names[i] || names.slice(0, i).every(Boolean)) continue;
    const hits = nodesAtDepth(i).filter((n) => same(n.path[i], names[i]) && names.slice(0, i).every((v, j) => !v || same(v, n.path[j])));
    if (hits.length === 1) { for (let j = 0; j <= i; j++) names[j] = hits[0].path[j]; break; }
  }
  return names;
}

const SHS = { rows: new Set(), col: null };
// 윗단계가 비어 있는 분류(예: Sub2만 있고 Sub1이 없음)는 목차에 넣을 수 없어 문제에 초안(dp)으로 적어 둔다.
// inc = 사용자가 "아직 확정 못함"으로 표시한 것(녹색 영역). 그렇지 않은 초안은 입력 누락으로 보고 경고한다.
const trimTail = (names) => { names = names.map((x) => String(x || '').trim()); while (names.length && !names[names.length - 1]) names.pop(); return names; };
const hasGap = (names) => trimTail(names).some((x) => !x);
function rowNames(k) { return nodeOf(k) ? st.nodePath(nodeOf(k)) : (Array.isArray(rec(k).dp) ? rec(k).dp : []); }
function isDraft(k) { return !nodeOf(k) && Array.isArray(rec(k).dp) && rec(k).dp.some(Boolean); }
function isInc(k) { return isDraft(k) && !!rec(k).inc; }
async function putRow(k, names) {
  names = trimTail(names);
  if (hasGap(names)) { await st.op(['q', k, { dp: names, node: '' }]); return 'gap'; }
  await applyPath([k], names);
  if (rec(k).dp || rec(k).inc) await st.op(['q', k, { dp: null, inc: 0 }]);
  return names.length ? 'ok' : 'empty';
}
async function setGreen(keys, on) {
  const l = keys.filter(isDraft);
  if (l.length) await st.op(...l.map((k) => ['q', k, { inc: on ? 1 : 0 }]));
  return l.length;
}

// 자동완성 목록. 기기 기본 자동완성(datalist)은 아이패드에서 늦게 닫히고 입력을 막아서, 가벼운 자체 목록을 쓴다.
// 목록은 제안만 한다: 글자를 치는 것을 막지 않고, 맞는 이름이 없으면 바로 사라지며, 눌러야만 들어간다.
const AC = { box: null, input: null, names: [], onPick: null };
function acHide() { if (AC.box) AC.box.hidden = true; AC.input = null; }
function acShow(input, names, onPick) {
  if (!AC.box) {
    AC.box = h('div', { class: 'sh-ac', role: 'listbox', hidden: true });
    document.body.append(AC.box);
    window.addEventListener('scroll', (ev) => { if (AC.input && !AC.box.contains(ev.target)) acPlace(); }, true);
    window.addEventListener('resize', acHide);
  }
  AC.input = input; AC.names = names; AC.onPick = onPick;
  acFilter();
}
function acPlace() {
  if (!AC.input || !AC.input.isConnected) { acHide(); return; }
  const r = AC.input.getBoundingClientRect();
  const vv = window.visualViewport;
  const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  const room = bottom - r.bottom - 8;
  AC.box.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - 228))}px`;
  AC.box.style.minWidth = `${Math.max(r.width, 150)}px`;
  if (room < 120 && r.top > 200) { AC.box.style.top = ''; AC.box.style.bottom = `${window.innerHeight - r.top + 2}px`; AC.box.style.maxHeight = `${Math.min(260, r.top - 8)}px`; }
  else { AC.box.style.bottom = ''; AC.box.style.top = `${r.bottom + 2}px`; AC.box.style.maxHeight = `${Math.max(96, Math.min(260, room))}px`; }
}
function acFilter() {
  const input = AC.input;
  if (!input) return;
  const v = input.value.trim().toLowerCase();
  const pre = [], mid = [];
  for (const n of AC.names) {
    const l = String(n).toLowerCase();
    if (v && l === v) continue;
    if (!v || l.startsWith(v)) pre.push(n); else if (l.includes(v)) mid.push(n);
    if (pre.length >= 40) break;
  }
  const list = [...pre, ...mid].slice(0, 40);
  if (!list.length) { AC.box.hidden = true; return; }
  AC.box.replaceChildren(...list.map((n) => h('button', { type: 'button', class: 'sh-ac-item', role: 'option', tabindex: '-1',
    onpointerdown: (ev) => ev.preventDefault(), onmousedown: (ev) => ev.preventDefault(),
    onclick: () => { const f = AC.onPick; acHide(); f(n); } }, n)));
  AC.box.hidden = false;
  AC.box.scrollTop = 0;
  acPlace();
}

function pathInputs(values, onDone, hl = () => false) {
  const inputs = LEVELS.map((label, i) => h('input', {
    class: `sh-in ${i === 0 ? 'sh-f' : ''} ${hl(i) ? 'hl' : ''}`, value: values[i] || '', placeholder: label, 'aria-label': label, autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false',
    onfocus: (ev) => {
      const up = inputs.slice(0, i).map((x) => x.value.trim());
      const names = up.every(Boolean) ? kidsByNames(up).map((n) => n.name) : [...new Set(nodesAtDepth(i).filter((n) => up.every((v, j) => !v || same(v, n.path[j]))).map((n) => n.path[i]))].sort(natural);
      acShow(ev.target, names, (name) => { ev.target.value = name; const next = inputs[i + 1]; if (next) next.focus(); else ev.target.blur(); });
    },
    oninput: (ev) => { if (AC.input === ev.target) acFilter(); },
    onblur: (ev) => { if (AC.input === ev.target) acHide(); },
    onkeydown: (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); ev.target.blur(); } else if (ev.key === 'Escape') acHide(); },
  }));
  const box = h('span', { class: 'sh-path' }, inputs);
  let last = JSON.stringify(inputs.map((x) => x.value.trim()));
  const read = () => inputs.map((x) => x.value.trim());
  box.addEventListener('focusout', (ev) => {
    if (box.contains(ev.relatedTarget)) return;
    if (JSON.stringify(read()) === last || !onDone) return;
    const filled = fillUp(read());
    inputs.forEach((x, i) => { x.value = filled[i] || ''; });
    last = JSON.stringify(read());
    onDone(read());
  });
  return { box, inputs, read, set: (v) => { inputs.forEach((x, i) => { x.value = v[i] || ''; }); last = JSON.stringify(read()); } };
}

// 분류표의 Memo 칸: 누르면 문제 화면과 같은 입력칸(기호, 들여쓰기, 사진, 그림)이 뜬다.
function memoCell(k) {
  const text = () => memoToText(rec(k).memo || '').replace(/\s+/g, ' ').trim();
  const cell = h('button', { class: 'sh-memo sh-memo-btn', title: '메모 적기', onclick: () => {
    const ed = richEditor({ html: memoToHtml(rec(k).memo || ''), placeholder: '여기에 메모를 적습니다. 펜슬로 쓰면 글자로 바뀝니다.', owner: `q:${k}`, urls: U.urls, label: `문제 ${Q(k).id} 메모` });
    const save = () => act(async () => {
      const v = ed.isEmpty() ? '' : ed.value();
      if (v !== (rec(k).memo || '')) await st.op(['q', k, { memo: v }]);
      close();
      draw();
      renderTop();
    });
    const close = modal(`${Q(k).src} ${Q(k).id} 메모`, h('div', { class: 'memo-modal' }, ed.el), [
      h('button', { onclick: () => close() }, '취소'),
      h('button', { class: 'primary', onclick: save }, '저장')]);
    const wrap = ed.el.closest('.modal-wrap');
    if (wrap) wrap.addEventListener('click', (ev) => { if (ev.target === wrap) { ev.stopPropagation(); save(); } }, true);
    requestAnimationFrame(() => ed.focus());
  } });
  const draw = () => { const t = text(); cell.textContent = t || 'Memo'; cell.classList.toggle('empty', !t); };
  draw();
  return cell;
}

// 여러 줄을 고른 뒤 열 제목을 누르면 그 열을 한 번에 채운다.
function bulkFill(col) {
  const keys = [...SHS.rows].filter((k) => Q(k));
  if (!keys.length) { toast('먼저 Q_ID를 눌러 줄을 고르세요. 여러 줄을 고를 수 있습니다.'); return; }
  SHS.col = col; renderMain();
  let close = () => {};
  const end = () => { close(); SHS.col = null; renderTop(); renderSide(); renderMain(); };
  const run = (fn) => act(async () => { const msg = await fn(); end(); if (msg) toast(msg, 6000); });
  const namesOf = (k) => rowNames(k);
  const pad = (a, n) => [...a, ...Array(Math.max(0, n - a.length)).fill('')];
  let body;
  if (typeof col === 'number') {
    const all = nodesAtDepth(col).sort((a, b) => natural(a.path[col], b.path[col]) || natural(a.path.join(' '), b.path.join(' ')));
    const listEl = h('div', { class: 'pick-list' });
    const inp = h('input', { type: 'search', class: 'wide', placeholder: `${LEVELS[col]} 이름 찾기 또는 새 이름`, 'aria-label': `${LEVELS[col]} 이름`, oninput: () => draw() });
    const setNode = (n) => run(async () => {
      for (const k of keys) await putRow(k, [...n.path, ...namesOf(k).slice(col + 1)]);
      return `${keys.length}줄의 ${LEVELS[col]}에 "${n.path[col]}"을(를) 넣었습니다.`;
    });
    // fill = 이름 하나로 윗단계를 정할 수 있으면 채운다. 단독 입력은 이 칸만 바꾼다.
    const setNew = (name, fill = true) => run(async () => {
      let gap = 0;
      for (const k of keys) {
        const old = pad(namesOf(k), col + 1);
        let next = [...old.slice(0, col), name, ...old.slice(col + 1)];
        if (fill) next = fillUp(next);
        if ((await putRow(k, next)) === 'gap') gap++;
      }
      return `${keys.length}줄의 ${LEVELS[col]}에 "${name}"을(를) 넣었습니다.${gap ? ` 윗단계가 비어 있는 줄이 ${gap}개 있습니다. 채우거나 "녹색 영역 만들기"로 표시하세요.` : ''}`;
    });
    const clear = () => run(async () => { for (const k of keys) await putRow(k, namesOf(k).slice(0, col)); return `${keys.length}줄의 ${LEVELS[col]}부터 아래를 비웠습니다.`; });
    const draw = () => {
      const words = inp.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const hit = all.filter((n) => words.every((w) => n.path.join(' ').toLowerCase().includes(w))).slice(0, 400);
      const typed = inp.value.trim();
      listEl.replaceChildren(...[
        typed && !all.some((n) => same(n.path[col], typed)) ? h('button', { class: 'pick recent', onclick: () => setNew(typed) }, `새 이름 "${typed}"(으)로 넣기`) : null,
        ...hit.map((n) => h('button', { class: 'pick', onclick: () => setNode(n) }, h('strong', null, n.path[col]), col ? h('span', { class: 'count' }, `  ${n.path.slice(0, col).join(' › ')}`) : null)),
        !hit.length && !typed ? h('p', { class: 'hint' }, '아직 이 단계에 섹션이 없습니다. 위 칸에 새 이름을 적으세요.') : null].filter(Boolean));
    };
    draw();
    body = h('div', null, inp, listEl);
    close = modal(`${keys.length}줄의 ${LEVELS[col]} 한 번에 넣기`, body, [h('button', { onclick: end }, '취소'), h('button', { onclick: clear }, '비우기'),
      h('button', { class: 'primary', title: '윗단계는 건드리지 않고 이 칸만 채웁니다', onclick: () => { const v = inp.value.trim(); if (!v) { toast('위 칸에 넣을 이름을 적은 뒤 누르세요.'); return; } setNew(v, false); } }, '단독 입력')]);
  } else {
    const opts = col === 'special' ? [['0', '0 (억지)'], ['0?', '0? (억지일 수도)'], ['1', '1 (궁금증 남음)'], ['', '비우기']] : [['1', '1 (맞음)'], ['0', '0 (틀림)'], ['', '비우기']];
    const put = (v) => run(async () => {
      if (col === 'special') await st.op(...keys.map((k) => ['q', k, { special: v }]));
      else {
        const sets = keys.map((k) => (v === '' ? (S.ent.a.get(`as-${k}`) ? ['a', `as-${k}`, { del: 1 }] : null) : ['a', `as-${k}`, { q: k, ok: Number(v), ans: '', at: Date.now(), src: 'sheet', del: 0 }])).filter(Boolean);
        if (sets.length) await st.op(...sets);
      }
      return `${keys.length}줄의 ${col === 'special' ? '특수' : '정합'}을 바꿨습니다.`;
    });
    body = h('div', { class: 'pick-list' }, opts.map(([v, t]) => h('button', { class: 'pick', onclick: () => put(v) }, t)));
    close = modal(`${keys.length}줄의 ${col === 'special' ? '특수' : '정합'} 한 번에 넣기`, body, [h('button', { onclick: end }, '취소')]);
  }
  const wrap = body.closest('.modal-wrap');
  if (wrap) wrap.addEventListener('click', (ev) => { if (ev.target === wrap || ev.target.closest('.modal-head button')) { SHS.col = null; requestAnimationFrame(renderMain); } }, true);
}

function refreshWarn() {
  const n = allKeys().filter((k) => isDraft(k) && !isInc(k)).length;
  const el = $('#main .sh-warn span');
  if (!!n !== !!el && !SH.gapOnly) { renderMain(); return; }
  if (el && n) el.textContent = `⚠ 윗단계가 비어 있는 줄이 ${n}개 있습니다. 빈 칸을 채우거나, 아직 정하지 못한 것이면 녹색 영역으로 표시하세요.`;
}

function sheetView() {
  const keys = allKeys().sort(uwOrder);
  const opts = (level, pre) => [...new Set(keys.filter((k) => pre.every((v, i) => !v || uwPath(Q(k))[i + 1] === v)).map((k) => uwPath(Q(k))[level + 1]))].sort(natural);
  const pick = (label, field, list, reset) => h('label', { class: 'sh-pick' }, label, h('select', { 'aria-label': label, onchange: (ev) => { SH[field] = ev.target.value; reset.forEach((f) => { SH[f] = ''; }); SH.limit = 300; renderMain(); } },
    h('option', { value: '' }, '전체'), list.map((v) => h('option', { value: v, selected: SH[field] === v }, v))));
  const scope = keys.filter((k) => { const p = uwPath(Q(k)); return (!SH.domain || p[1] === SH.domain) && (!SH.unit || p[2] === SH.unit) && (!SH.chapter || p[3] === SH.chapter) && (!SH.only || !nodeOf(k)) && (!SH.gapOnly || (isDraft(k) && !isInc(k))) && !rec(k).ex; });
  const gaps = keys.filter((k) => isDraft(k) && !isInc(k));
  const done = keys.filter((k) => nodeOf(k)).length;

  // 위쪽: Q_ID로 바로 옮기기
  const ids = h('input', { class: 'sh-ids', placeholder: 'Q_ID (여러 개는 빈칸이나 쉼표로)', 'aria-label': 'Q_ID', inputmode: 'numeric', autocomplete: 'off' });
  const quick = pathInputs([], null);
  const go1 = () => act(async () => {
    const want = ids.value.split(/[\s,]+/).filter(Boolean);
    if (!want.length) { toast('Q_ID를 적으세요.'); return; }
    const found = [], missing = [];
    for (const id of want) { const k = keys.find((x) => String(Q(x).id) === id); k ? found.push(k) : missing.push(id); }
    if (!quick.read()[0]) { toast('분야를 적으세요.'); return; }
    const r = found.length ? await applyPath(found, quick.read()) : { node: '' };
    toast(`${found.length}문항을 "${r.node ? st.nodePath(r.node).join(' › ') : ''}"(으)로 옮겼습니다.${missing.length ? ` 목록에 없는 ID: ${missing.join(', ')}` : ''}`, 6000);
    ids.value = '';
    renderTop(); renderSide(); renderMain();
    requestAnimationFrame(() => $('#main .sh-ids')?.focus());
  });

  const rows = [];
  let prevCh = null, prevPath = null;
  for (const k of scope.slice(0, SH.limit)) {
    const q = Q(k), r = rec(k), p = uwPath(q);
    const ch = `${p[1]} › ${p[2].replace(/^\d+\.\s*/, '')} › ${p[3]}`;
    if (ch !== prevCh) { rows.push(h('div', { class: 'sh-group' }, ch)); prevCh = ch; prevPath = null; }
    const on = SHS.rows.has(k);
    const mark = h('button', { class: 'sh-mark ghost', onclick: () => act(async () => {
      if (!isDraft(k)) return;
      await setGreen([k], !rec(k).inc);
      toast(rec(k).inc ? '녹색 영역으로 표시했습니다. "불완전 분류"에 들어갑니다.' : '녹색 표시를 풀었습니다.');
      paint(); renderSide(); refreshWarn();
    }) });
    const paint = () => {
      const st0 = nodeOf(k) ? 'ok' : isInc(k) ? 'inc' : isDraft(k) ? 'gap' : '';
      mark.textContent = { ok: '✓', inc: '●', gap: '⚠', '': '' }[st0];
      mark.title = { ok: '분류됨', inc: '녹색 영역(아직 확정 못함). 누르면 풉니다.', gap: '윗단계가 비어 있습니다. 채우거나, 아직 못 정했으면 눌러서 녹색 영역으로 표시하세요.', '': '' }[st0];
      row.dataset.st = st0;
      const names = rowNames(k);
      pi.inputs.forEach((x, i) => x.classList.toggle('miss', (st0 === 'gap' || st0 === 'inc') && !names[i] && names.slice(i + 1).some(Boolean)));
    };
    const pi = pathInputs(rowNames(k), (names) => act(async () => {
      const r0 = await putRow(k, names);
      row._path = rowNames(k).some(Boolean) ? rowNames(k) : null;
      pi.set(row._path || []);
      paint();
      if (r0 === 'gap') toast('윗단계가 비어 있습니다. 채우거나, 아직 정하지 못했으면 ⚠를 눌러 녹색 영역으로 표시하세요.', 7000);
      renderTop(); renderSide(); refreshWarn();
    }), (i) => on && SHS.col === i);
    const la = lastAttempt(k);
    const okNow = la ? st.attemptOk(la, q) : null;
    const open = () => act(async () => { U.view = 'list'; U.ctx = { t: 'uw', path: p }; U.book = true; U.cur = null; render(); selectQ(k); requestAnimationFrame(() => $(`#main .qcard[data-key="${CSS.escape(k)}"]`)?.scrollIntoView({ block: 'start' })); });
    const row = h('div', { class: `sh-row ${on ? 'sel' : ''}` },
      h('button', { class: 'sh-no ghost', title: '이 문제의 문제·해설 보기', 'aria-label': `${q.item}번 문제 보기`, onclick: () => peekQuestion(k, scope.slice(0, SH.limit)) }, `${q.item}`),
      h('button', { class: 'sh-id ghost', title: '줄 고르기', 'aria-pressed': String(on), onclick: () => { SHS.rows.has(k) ? SHS.rows.delete(k) : SHS.rows.add(k); row.classList.toggle('sel', SHS.rows.has(k)); const c = $('#main .sh-selcount'); if (c) { c.textContent = SHS.rows.size ? `${SHS.rows.size}줄 고름 · 선택 해제` : ''; c.hidden = !SHS.rows.size; } } }, `${q.id}`),
      mark,
      h('button', { class: 'sh-up ghost', title: '윗줄과 같은 분류', 'aria-label': '윗줄과 같은 분류', onclick: () => { const src = row.previousElementSibling && row.previousElementSibling._path; if (!src || !src[0]) { toast('윗줄에 분류가 없습니다.'); return; } pi.set(src); act(async () => { await putRow(k, src); row._path = rowNames(k); pi.set(row._path); paint(); renderTop(); renderSide(); refreshWarn(); }); } }, '〃'),
      pi.box,
      h('select', { class: `sh-sel ${on && SHS.col === 'special' ? 'hl' : ''}`, 'aria-label': '특수', title: '특수: 0 억지, 0? 억지일 수도, 1 궁금증 남음', onchange: (ev) => act(() => st.op(['q', k, { special: ev.target.value }])) },
        [['', '특수'], ['0', '0'], ['0?', '0?'], ['1', '1']].map(([v, t]) => h('option', { value: v, selected: (r.special || '') === v }, t))),
      h('select', { class: `sh-sel ${on && SHS.col === 'ok' ? 'hl' : ''}`, 'aria-label': '정합', title: '정합: 1 맞음, 0 틀림', onchange: (ev) => act(async () => {
        const v = ev.target.value;
        if (v === '') { if (S.ent.a.get(`as-${k}`)) await st.op(['a', `as-${k}`, { del: 1 }]); }
        else await st.op(['a', `as-${k}`, { q: k, ok: Number(v), ans: '', at: Date.now(), src: 'sheet', del: 0 }]);
        renderSide();
      }) }, [['', '정합'], ['1', '1'], ['0', '0']].map(([v, t]) => h('option', { value: v, selected: okNow == null ? v === '' : String(Number(okNow)) === v }, t))),
      memoCell(k));
    row._path = rowNames(k).some(Boolean) ? rowNames(k) : null;
    paint();
    prevPath = row._path;
    rows.push(row);
  }

  return h('div', { class: 'shv' },
    h('div', { class: 'list-head' },
      h('h2', null, '분류표', h('span', { class: 'count' }, ` 전체 ${keys.length}문항 중 ${done}문항 분류됨`)),
      sheetModeSeg(),
      h('div', { class: 'sh-quick' }, h('strong', null, 'Q_ID로 바로'), ids, quick.box, h('button', { class: 'primary', onclick: go1 }, '옮기기')),
      h('div', { class: 'sh-filters' },
        pick('권', 'domain', opts(0, []), ['unit', 'chapter']),
        pick('대단원', 'unit', opts(1, [SH.domain]), ['chapter']),
        pick('챕터', 'chapter', opts(2, [SH.domain, SH.unit]), []),
        h('label', { class: 'sh-pick' }, h('input', { type: 'checkbox', checked: SH.only, onchange: (ev) => { SH.only = ev.target.checked; renderMain(); } }), ' 미분류만'),
        h('span', { class: 'count' }, `${scope.length}문항`),
        h('button', { class: 'chip sh-selcount', hidden: !SHS.rows.size, onclick: () => { SHS.rows.clear(); renderMain(); } }, SHS.rows.size ? `${SHS.rows.size}줄 고름 · 선택 해제` : ''),
        SHS.rows.size ? h('button', { class: 'chip green', onclick: () => act(async () => { const n = await setGreen([...SHS.rows], true); toast(n ? `${n}줄을 녹색 영역으로 표시했습니다.` : '고른 줄 중 윗단계가 빈 줄이 없습니다.'); renderSide(); renderMain(); }) }, '고른 줄 녹색 영역 만들기') : null,
        h('span', { class: 'hint' }, 'Q_ID를 눌러 줄을 고르고 열 제목을 누르면 한 번에 넣습니다.')),
      gaps.length || SH.gapOnly ? h('div', { class: 'sh-warn', role: 'alert' },
        h('span', null, gaps.length ? `⚠ 윗단계가 비어 있는 줄이 ${gaps.length}개 있습니다. 빈 칸을 채우거나, 아직 정하지 못한 것이면 녹색 영역으로 표시하세요.` : '윗단계가 빈 줄을 모두 처리했습니다.'),
        h('button', { class: 'chip', onclick: () => { SH.gapOnly = !SH.gapOnly; if (SH.gapOnly) { SH.domain = SH.unit = SH.chapter = ''; SH.only = false; } renderMain(); } }, SH.gapOnly ? '전체 보기' : '이 줄들만 보기'),
        gaps.length ? h('button', { class: 'chip green', onclick: () => act(async () => { if (!(await ask('녹색 영역 만들기', `윗단계가 빈 ${gaps.length}줄을 모두 "아직 확정 못함"으로 표시할까요? 실수로 비운 줄이 섞여 있지 않은지 먼저 확인하세요.`, '모두 표시'))) return; await setGreen(gaps, true); renderSide(); renderMain(); }) }, '모두 녹색 영역 만들기') : null) : null),
    h('div', { class: 'sh-body' },
      h('div', { class: 'sh-row sh-headrow' }, h('span', { class: 'sh-no' }, 'No.'), h('span', { class: 'sh-id' }, 'Q_ID'), h('span', { class: 'sh-mark' }), h('span', { class: 'sh-up' }),
        h('span', { class: 'sh-path' }, LEVELS.map((l, i) => h('button', { class: 'sh-in sh-hbtn', title: `고른 줄의 ${l} 한 번에 넣기`, onclick: () => bulkFill(i) }, l))), h('button', { class: 'sh-sel sh-hbtn', onclick: () => bulkFill('special') }, '특수'), h('button', { class: 'sh-sel sh-hbtn', onclick: () => bulkFill('ok') }, '정합'), h('span', { class: 'sh-memo' }, 'Memo')),
      rows,
      !scope.length ? h('p', { class: 'hint pad' }, keys.length ? '조건에 맞는 문제가 없습니다.' : '아직 문제 목록이 없습니다. 노트북의 설정에서 추출 폴더를 고르면 전체 목록이 들어옵니다.') : null,
      scope.length > SH.limit ? h('button', { class: 'more', onclick: () => { SH.limit += 300; renderMain(); } }, `다음 300문항 더 보기 (남은 ${scope.length - SH.limit}문항)`) : null));
}

// ---------- 내 분류 순서 표 · 메모 모음 · 이론 노트 ----------
// 목차 순서대로 섹션을 훑는다. roots가 없으면 전체, 있으면 그 섹션들과 그 아래.
// 3분할 화면, 내 분류 순서 표, 메모 모음이 모두 이 순서를 쓴다.
function sections(roots) {
  const d = D();
  const out = [], seen = new Set(), order = [];
  const all = (parent) => { for (const n of d.kids.get(parent) || []) { order.push(n.id); all(n.id); } };
  all('');
  const walk = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ id, path: st.nodePath(id), keys: (d.byNode.get(id) || []).filter(srcOk).sort(myOrder) });
    for (const k of d.kids.get(id) || []) walk(k.id);
  };
  const list = roots ? [...roots].filter((id) => d.alive(id)).sort((a, b) => order.indexOf(a) - order.indexOf(b)) : (d.kids.get('') || []).map((n) => n.id);
  for (const id of list) walk(id);
  return out;
}

// 한 섹션 안에서 문제 순서를 다시 매긴다. keys를 beforeKey 앞(없으면 맨 끝)에 놓는다. 다른 섹션에서 온 문제는 섹션도 바꾼다.
async function placeIn(node, keys, beforeKey = null) {
  const moved = new Set(keys);
  const cur = (D().byNode.get(node) || []).filter((k) => !moved.has(k)).sort(myOrder);
  let i = beforeKey ? cur.indexOf(beforeKey) : -1;
  if (i < 0) i = cur.length;
  cur.splice(i, 0, ...keys);
  const sets = [];
  cur.forEach((k, j) => {
    const set = {};
    if (rec(k).so !== j + 1) set.so = j + 1;
    if (moved.has(k) && nodeOf(k) !== node) set.node = node;
    if (moved.has(k) && (rec(k).dp || rec(k).inc)) { set.dp = null; set.inc = 0; }
    if (Object.keys(set).length) sets.push(['q', k, set]);
  });
  if (sets.length) await st.op(...sets);
}

// 끌어서 줄 옮기기(표의 줄, 노트의 블럭 공용). rowSel에 맞는 줄 위·아래 절반으로 앞/뒤를 정한다.
function dragList(handle, row, rowSel, onDrop) {
  handle.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    handle.setPointerCapture(ev.pointerId);
    const box = row.closest('.sh-body');
    let target = null;
    const clear = () => box.querySelectorAll('.drop-before,.drop-after').forEach((e) => e.classList.remove('drop-before', 'drop-after'));
    row.classList.add('dragging');
    const move = (e) => {
      const r = box.getBoundingClientRect();
      if (e.clientY < r.top + 60) box.scrollTop -= 14; else if (e.clientY > r.bottom - 50) box.scrollTop += 14;
      const x = Math.min(Math.max(e.clientX, r.left + 24), r.right - 24);
      const el = document.elementFromPoint(x, e.clientY)?.closest?.(rowSel);
      clear();
      target = null;
      if (!el || el === row || !box.contains(el)) return;
      const b = el.getBoundingClientRect();
      const where = el.dataset.node ? 'after' : (e.clientY - b.top) / b.height < 0.5 ? 'before' : 'after';
      el.classList.add(`drop-${where}`);
      target = { el, where };
    };
    const up = () => {
      handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
      clear();
      row.classList.remove('dragging');
      if (target) act(() => onDrop(target.el, target.where));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
}

function sheetModeSeg() {
  const set = (m) => act(async () => { await leaveField(); SH.mode = m; SHS.rows.clear(); renderMain(); });
  return h('div', { class: 'seg sh-seg', role: 'group', 'aria-label': '분류표 보기 방식' },
    h('button', { class: SH.mode !== 'mine' ? 'on' : '', onclick: () => set('book') }, '단행본 순서 (분류 입력)'),
    h('button', { class: SH.mode === 'mine' ? 'on' : '', onclick: () => set('mine') }, '내 분류 순서 (순서 조정)'));
}

function specialSel(k) {
  return h('select', { class: 'sh-sel', 'aria-label': '특수', title: '특수: 0 억지, 0? 억지일 수도, 1 궁금증 남음', onchange: (ev) => act(() => st.op(['q', k, { special: ev.target.value }])) },
    [['', '특수'], ['0', '0'], ['0?', '0?'], ['1', '1']].map(([v, t]) => h('option', { value: v, selected: (rec(k).special || '') === v }, t)));
}
function okSel(k) {
  const la = lastAttempt(k);
  const okNow = la ? st.attemptOk(la, Q(k)) : null;
  return h('select', { class: 'sh-sel', 'aria-label': '정합', title: '정합: 1 맞음, 0 틀림', onchange: (ev) => act(async () => {
    const v = ev.target.value;
    if (v === '') { if (S.ent.a.get(`as-${k}`)) await st.op(['a', `as-${k}`, { del: 1 }]); }
    else await st.op(['a', `as-${k}`, { q: k, ok: Number(v), ans: '', at: Date.now(), src: 'sheet', del: 0 }]);
    renderSide();
  }) }, [['', '정합'], ['1', '1'], ['0', '0']].map(([v, t]) => h('option', { value: v, selected: okNow == null ? v === '' : String(Number(okNow)) === v }, t)));
}
function openQuestion(k) {
  return act(async () => {
    const node = nodeOf(k);
    U.view = 'list'; U.book = true; U.cur = null; U.filter = 'all';
    if (node) { U.ctx = { t: 'sel' }; if (!U.sel.some((id) => subtreeIds(id).includes(node))) U.sel = [node]; for (const a of ancestors(node)) U.open.add(a); }
    else U.ctx = { t: 'uw', path: uwPath(Q(k)) };
    U.cap = Math.max(200, groupsFor(U.ctx).flatMap((g) => g.keys).indexOf(k) + 50);
    render(); selectQ(k);
    requestAnimationFrame(() => $(`#main .qcard[data-key="${CSS.escape(k)}"]`)?.scrollIntoView({ block: 'start' }));
  });
}

// 분류표에서 한 문제만 띄워 보는 창: 왼쪽 문제, 오른쪽 해설과 메모. 분류 칸도 함께 있어 보면서 바로 분류할 수 있다.
function peekQuestion(k0, list) {
  let k = k0, dirty = false;
  const box = h('div', { class: 'peek' });
  const title = h('strong', null, '');
  const urls = [];
  const free = () => { for (const u of urls.splice(0)) URL.revokeObjectURL(u); };
  const shut = () => { free(); wrap.remove(); acHide(); renderTop(); renderSide(); renderMain(); };
  const draw = () => {
    free();
    const q = Q(k), i = list.indexOf(k);
    const p = uwPath(q);
    title.textContent = `${q.src} ${q.id}`;
    const keyAns = st.answerKey(q);
    const figs = (q.explanation_figs || []).filter((im) => !im.same_as_question_fig);
    const pi = pathInputs(rowNames(k), (names) => act(async () => {
      const r0 = await putRow(k, names);
      pi.set(rowNames(k));
      if (r0 === 'gap') toast('윗단계가 비어 있습니다. 채우거나, 분류표에서 ⚠를 눌러 녹색 영역으로 표시하세요.', 6000);
    }));
    const memoBox = h('div', { class: 'peek-memo' });
    const drawMemo = () => {
      const memo = rec(k).memo || '';
      memoBox.replaceChildren(
        h('div', { class: 'memo-head' }, h('strong', null, '문제 메모'), h('button', { class: 'ghost', onclick: () => editMemo(`${q.src} ${q.id} 메모`, rec(k).memo, `q:${k}`, async (v) => { if (v !== (rec(k).memo || '')) await st.op(['q', k, { memo: v }]); drawMemo(); }) }, memo ? '고치기' : '메모 적기')),
        memo ? memoBody(memo, urls) : h('p', { class: 'hint' }, '아직 메모가 없습니다.'));
    };
    drawMemo();
    const step = (d) => h('button', { disabled: i + d < 0 || i + d >= list.length || i < 0, onclick: () => act(async () => { await leaveField(); document.activeElement?.blur?.(); k = list[i + d]; draw(); }) }, d < 0 ? '◀ 윗줄' : '아랫줄 ▶');
    box.replaceChildren(
      h('div', { class: 'peek-bar' },
        h('span', { class: 'count' }, `${p.slice(1).join(' › ')} · ${q.item}번`), h('span', { class: 'grow' }),
        step(-1), step(1),
        h('button', { onclick: () => { shut(); openQuestion(k); } }, '3분할 화면에서 열기')),
      h('div', { class: 'sh-row peek-path' }, pi.box, specialSel(k), okSel(k)),
      h('div', { class: 'peek-cols' },
        h('section', { class: 'peek-col' },
          h('div', { class: 'pane-title' }, h('strong', null, '문제')),
          h('div', { class: 'shots' }, q.question.map((im) => imgWrap(q, im, `문제 ${q.id}`, urls, false)), (q.question_figs || []).map((im) => imgWrap(q, im, `문제 ${q.id}의 그림`, urls, false)),
            !q.question.length ? h('p', { class: 'hint' }, '이 문제는 문제 화면이 캡처되지 않았습니다.') : null)),
        h('section', { class: 'peek-col' },
          h('div', { class: 'pane-title' }, h('strong', null, '해설'), h('span', { class: 'answer' }, keyAns ? `정답 ${keyAns}` : '정답 미확인')),
          h('div', { class: 'shots' }, (q.explanation || []).map((im) => imgWrap(q, im, `해설 ${q.id}`, urls, false)), figs.map((im) => imgWrap(q, im, `해설 ${q.id}의 그림`, urls, false)),
            !(q.explanation || []).length ? h('p', { class: 'hint' }, '이 문제는 해설 화면이 캡처되지 않았습니다.') : null),
          memoBox)));
    for (const c of box.querySelectorAll('.peek-col')) c.scrollTop = 0;
  };
  const wrap = h('div', { class: 'modal-wrap peek-wrap', onclick: (ev) => { if (ev.target === wrap) shut(); } },
    h('div', { class: 'modal peek-modal', role: 'dialog', 'aria-label': '문제 보기' },
      h('div', { class: 'modal-head' }, title, h('button', { class: 'primary', onclick: () => shut() }, '닫기')),
      box));
  $('#modal-root').append(wrap);
  draw();
}

// 다른 섹션으로 옮길 때: 분야와 Sub를 다시 확인(입력)받은 뒤 옮긴다.
function askPath(keys, names, note) {
  return new Promise((res) => {
    let closed = false;
    const fin = (v) => { if (!closed) { closed = true; close(); res(v); } };
    const pi = pathInputs(names, null);
    const ok = () => {
      const v = trimTail(fillUp(pi.read()));
      if (!v.length) { toast('분야를 적으세요.'); return; }
      if (hasGap(v)) { pi.set(v); toast('윗단계가 비어 있습니다. 분야부터 차례로 채우세요.'); return; }
      fin(v);
    };
    const close = modal('다른 섹션으로 옮기기', h('div', { class: 'askpath' },
      h('p', null, `${keys.length === 1 ? `${Q(keys[0]).src} ${Q(keys[0]).id}` : `${keys.length}문항`}의 분류가 아래처럼 바뀝니다. 맞으면 "이 분류로 옮기기"를 누르고, 다르면 칸을 고치세요.`),
      h('div', { class: 'sh-row askpath-row' }, pi.box),
      h('p', { class: 'hint' }, note || '')), [
      h('button', { onclick: () => fin(null) }, '취소'),
      h('button', { class: 'primary', onclick: ok }, '이 분류로 옮기기')]);
    const wrap = pi.box.closest('.modal-wrap');
    if (wrap) wrap.addEventListener('click', (ev) => { if (ev.target === wrap) fin(null); });
  });
}

// keys를 target 섹션의 beforeKey 앞으로 옮긴다. 섹션이 바뀌는 문제가 있으면 분류를 다시 확인받는다.
async function moveRows(keys, node, beforeKey) {
  if (keys.every((k) => nodeOf(k) === node)) { await placeIn(node, keys, beforeKey); return true; }
  const names = await askPath(keys, st.nodePath(node), '칸을 고쳐 다른 섹션을 적으면 그 섹션의 맨 끝으로 갑니다. 없는 이름을 적으면 새 섹션이 만들어집니다.');
  if (!names) return false;
  const r = await applyPath([], names);
  await placeIn(r.node, keys, r.node === node ? beforeKey : null);
  toast(`${keys.length}문항을 "${st.nodePath(r.node).join(' › ')}"(으)로 옮겼습니다.`);
  return true;
}

async function moveSection(id, dir) {
  const x = S.ent.n.get(id);
  const sib = (D().kids.get(x.parent || '') || []).map((n) => n.id);
  const i = sib.indexOf(id), j = i + dir;
  if (j < 0 || j >= sib.length) { toast(dir < 0 ? '같은 단계에서 이미 맨 위입니다.' : '같은 단계에서 이미 맨 아래입니다.'); return; }
  sib.splice(i, 1); sib.splice(j, 0, id);
  const sets = [];
  sib.forEach((sid, n) => { if (S.ent.n.get(sid).ord !== n + 1) sets.push(['n', sid, { ord: n + 1 }]); });
  if (sets.length) await st.op(...sets);
  renderSide(); renderMain();
}

function orderView() {
  const d = D();
  const tops = d.kids.get('') || [];
  if (SH.top && !d.alive(SH.top)) SH.top = '';
  const secs = sections(SH.top ? [SH.top] : null).filter((x) => x.keys.length);
  const total = secs.reduce((n, x) => n + x.keys.length, 0);
  const after = () => { renderTop(); renderSide(); renderMain(); };
  const rows = [];
  let n = 0, prev = [];
  for (const sec of secs) {
    if (n >= SH.olimit) break;
    // 윗줄과 같은 윗단계는 흐리게 적어, 스캔본 표처럼 어디서 갈라지는지 보이게 한다.
    let common = 0;
    while (common < sec.path.length - 1 && common < prev.length && prev[common] === sec.path[common]) common++;
    prev = sec.path;
    rows.push(h('div', { class: 'sh-group or-group', 'data-node': sec.id },
      h('span', { class: 'or-path' }, sec.path.map((name, i) => [i ? h('span', { class: 'or-sep' }, ' › ') : null, h('span', { class: i < common ? 'or-dim' : '' }, name)])),
      h('span', { class: 'count' }, ` ${sec.keys.length}문항`),
      h('button', { class: 'ghost or-mv', title: '이 섹션을 같은 단계에서 위로', 'aria-label': `${sec.path.join(' › ')} 섹션 위로`, onclick: () => act(() => moveSection(sec.id, -1)) }, '섹션 ▲'),
      h('button', { class: 'ghost or-mv', title: '이 섹션을 같은 단계에서 아래로', 'aria-label': `${sec.path.join(' › ')} 섹션 아래로`, onclick: () => act(() => moveSection(sec.id, 1)) }, '섹션 ▼')));
    sec.keys.forEach((k, idx) => {
      if (n++ >= SH.olimit) return;
      const q = Q(k);
      const on = SHS.rows.has(k);
      const step = (dir) => act(async () => {
        const j = idx + dir;
        if (j < 0 || j >= sec.keys.length) { toast(`이 섹션의 맨 ${dir < 0 ? '위' : '아래'}입니다. 다른 섹션으로 보내려면 줄을 끌어다 놓거나 분야·Sub 칸을 고치세요.`, 6000); return; }
        const rest = sec.keys.filter((x) => x !== k);
        await placeIn(sec.id, [k], rest[j] || null);
        renderMain(); renderTop();
      });
      const pi = pathInputs(sec.path, (names) => act(async () => {
        names = trimTail(names);
        if (!names.length) { if (!(await ask('미분류로 돌리기', `${q.src} ${q.id}의 분류를 모두 지워 미분류로 돌릴까요?`, '미분류로'))) { pi.set(sec.path); return; } await putRow(k, []); after(); return; }
        if (hasGap(names)) { pi.set(sec.path); toast('윗단계가 비어 있습니다. 분야부터 차례로 채우세요. (아직 못 정한 문제는 "단행본 순서" 표에서 녹색 영역으로 표시합니다.)', 7000); return; }
        const r = await applyPath([], names);
        if (r.node !== sec.id) { await placeIn(r.node, [k], null); toast(`"${st.nodePath(r.node).join(' › ')}"의 맨 끝으로 옮겼습니다.`); }
        after();
      }));
      const handle = h('button', { class: 'ghost handle or-h', title: '끌어서 순서 바꾸기', 'aria-label': `${q.id} 끌어서 옮기기` }, '≡');
      const p = uwPath(q);
      const row = h('div', { class: `sh-row or-row ${on ? 'sel' : ''}`, 'data-key': k },
        handle,
        h('button', { class: 'ghost or-step', title: '한 줄 위로', 'aria-label': `${q.id} 한 줄 위로`, onclick: () => step(-1) }, '▲'),
        h('button', { class: 'ghost or-step', title: '한 줄 아래로', 'aria-label': `${q.id} 한 줄 아래로`, onclick: () => step(1) }, '▼'),
        h('button', { class: 'ghost or-src', title: `${p.join(' › ')} ${q.item}번${rec(k).loc ? ` · 위치 ${rec(k).loc}` : ''} (누르면 문제·해설 보기)`, onclick: () => peekQuestion(k, secs.flatMap((x) => x.keys)) }, `${p[3]} · ${q.item}`),
        h('button', { class: 'sh-id ghost', title: '줄 고르기 (고른 줄은 함께 끌려 옵니다)', 'aria-pressed': String(on), onclick: () => { SHS.rows.has(k) ? SHS.rows.delete(k) : SHS.rows.add(k); renderMain(); } }, `${q.id}`),
        pi.box, specialSel(k), okSel(k), memoCell(k));
      dragList(handle, row, '.or-row[data-key], .or-group[data-node]', async (el, where) => {
        const shown = secs.flatMap((x) => x.keys);
        const keys = SHS.rows.has(k) ? shown.filter((x) => SHS.rows.has(x)) : [k];
        let node, before;
        if (el.dataset.node) { node = el.dataset.node; before = (D().byNode.get(node) || []).filter((x) => !keys.includes(x)).sort(myOrder)[0] || null; }
        else {
          const tk = el.dataset.key;
          if (keys.includes(tk)) return;
          node = nodeOf(tk);
          const rest = (D().byNode.get(node) || []).filter((x) => !keys.includes(x)).sort(myOrder);
          before = rest[rest.indexOf(tk) + (where === 'after' ? 1 : 0)] || null;
        }
        if (await moveRows(keys, node, before)) SHS.rows.clear();
        after();
      });
      rows.push(row);
    });
  }
  const keysAll = allKeys();
  return h('div', { class: 'shv orv' },
    h('div', { class: 'list-head' },
      h('h2', null, '분류표', h('span', { class: 'count' }, ` 분류된 ${keysAll.filter((k) => nodeOf(k)).length}문항 (내 분류 순서)`)),
      sheetModeSeg(),
      h('div', { class: 'sh-filters' },
        h('label', { class: 'sh-pick' }, '분야', h('select', { 'aria-label': '분야', onchange: (ev) => { SH.top = ev.target.value; SH.olimit = 300; renderMain(); } },
          h('option', { value: '' }, '전체'), tops.map((t) => h('option', { value: t.id, selected: SH.top === t.id }, t.name)))),
        h('span', { class: 'count' }, `${total}문항`),
        SHS.rows.size ? h('button', { class: 'chip', onclick: () => { SHS.rows.clear(); renderMain(); } }, `${SHS.rows.size}줄 고름 · 선택 해제`) : null,
        h('span', { class: 'hint' }, '≡를 끌거나 ▲▼로 줄을 옮기면 3분할 화면과 메모 모음의 순서도 함께 바뀝니다. 다른 섹션으로 옮길 때는 분류를 다시 확인합니다.'))),
    h('div', { class: 'sh-body' },
      h('div', { class: 'sh-row sh-headrow or-row' }, h('span', { class: 'or-h' }), h('span', { class: 'or-step' }), h('span', { class: 'or-step' }), h('span', { class: 'or-src' }, 'Ch. · No.'), h('span', { class: 'sh-id' }, 'Q_ID'),
        h('span', { class: 'sh-path' }, LEVELS.map((l) => h('span', { class: 'sh-in' }, l))), h('span', { class: 'sh-sel' }, '특수'), h('span', { class: 'sh-sel' }, '정합'), h('span', { class: 'sh-memo' }, 'Memo')),
      rows,
      !total ? h('p', { class: 'hint pad' }, '아직 분류된 문제가 없습니다. "단행본 순서 (분류 입력)"에서 먼저 분류하세요.') : null,
      total > SH.olimit ? h('button', { class: 'more', onclick: () => { SH.olimit += 300; renderMain(); } }, `다음 300문항 더 보기 (남은 ${total - SH.olimit}문항)`) : null));
}

// ---- 메모 모음 ----
const M = { tab: 'col', scope: null, pick: new Set(), note: '', limit: 150 };
const liveNotes = () => [...S.ent.t.values()].filter((t) => !t.del && t.name != null).sort((a, b) => (a.ord || 0) - (b.ord || 0) || natural(a.id, b.id));
const noteBlocks = (id) => [...S.ent.b.values()].filter((b) => b.note === id && !b.del).sort((a, b) => (a.ord || 0) - (b.ord || 0) || natural(a.id, b.id));
const newId = (p) => `${p}${S.dev}${Date.now().toString(36)}${Math.floor(Math.random() * 46656).toString(36)}`;
const hasMemo = (k) => { const m = rec(k).memo || ''; return !!m && (isRich(m) ? /<img|inkblk/.test(m) || !!memoToText(m).trim() : !!m.trim()); };

function memoBody(memo, urls) {
  const text = h('div', { class: 'memo-text' });
  text.innerHTML = memoToHtml(memo || '');
  hydrate(text, urls);
  return text;
}
// 메모 고치는 창. 저장을 누르거나 창 밖을 누르면 저장한다.
function editMemo(title, memo, owner, onSave) {
  const ed = richEditor({ html: memoToHtml(memo || ''), placeholder: '여기에 적습니다. 펜슬로 쓰면 글자로 바뀝니다.', owner, urls: U.urls, label: title });
  const save = () => act(async () => { const v = ed.isEmpty() ? '' : ed.value(); close(); await onSave(v); });
  const close = modal(title, h('div', { class: 'memo-modal' }, ed.el), [
    h('button', { onclick: () => close() }, '취소'),
    h('button', { class: 'primary', onclick: save }, '저장')]);
  const wrap = ed.el.closest('.modal-wrap');
  if (wrap) wrap.addEventListener('click', (ev) => { if (ev.target === wrap) { ev.stopPropagation(); save(); } }, true);
  requestAnimationFrame(() => ed.focus());
}
function memoTabs() {
  const set = (t) => act(async () => { await leaveField(); M.tab = t; renderMain(); });
  return h('div', { class: 'seg sh-seg', role: 'group', 'aria-label': '메모 모음 보기' },
    h('button', { class: M.tab !== 'note' ? 'on' : '', onclick: () => set('col') }, '메모만 모아보기'),
    h('button', { class: M.tab === 'note' ? 'on' : '', onclick: () => set('note') }, `이론 노트 ${liveNotes().length || ''}`));
}

async function toNote(keys) {
  if (!keys.length) { toast('뺄 메모가 없습니다.'); return; }
  const notes = liveNotes();
  let id = notes.length ? await sheet(`메모 ${keys.length}개를 어느 이론 노트로 뺄까요?`, [...notes.map((t) => ({ id: t.id, label: `${t.name} (지금 ${noteBlocks(t.id).length}블럭)` })), { id: '+', label: '+ 새 이론 노트 만들기' }]) : '+';
  if (!id) return;
  const sets = [];
  if (id === '+') {
    const name = await askText('새 이론 노트 이름', '', '예: 전해질 정리');
    if (!name) return;
    id = newId('t');
    sets.push(['t', id, { name, ord: notes.reduce((m, t) => Math.max(m, t.ord || 0), 0) + 1, del: 0 }]);
  }
  const cur = noteBlocks(id);
  const had = new Set(cur.filter((b) => b.kind === 'q').map((b) => b.q));
  let ord = cur.reduce((m, b) => Math.max(m, b.ord || 0), 0);
  const add = keys.filter((k) => !had.has(k));
  add.forEach((k, i) => sets.push(['b', `${newId('b')}${i}`, { note: id, kind: 'q', q: k, ord: ++ord, del: 0 }]));
  if (sets.length) await st.op(...sets);
  M.pick.clear(); M.note = id; M.tab = 'note';
  toast(`${add.length}블럭을 "${S.ent.t.get(id).name}"에 넣었습니다.${keys.length - add.length ? ` 이미 들어 있던 ${keys.length - add.length}개는 건너뛰었습니다.` : ''}`, 5000);
  renderTop(); renderMain();
}

function collectView() {
  const d = D();
  const tops = d.kids.get('') || [];
  const selIds = U.sel.filter((id) => d.alive(id));
  if (M.scope == null) M.scope = selIds.length ? 'sel' : 'all';
  if (M.scope === 'sel' && !selIds.length) M.scope = 'all';
  if (M.scope !== 'sel' && M.scope !== 'all' && !d.alive(M.scope)) M.scope = 'all';
  const secs = sections(M.scope === 'all' ? null : M.scope === 'sel' ? selIds : [M.scope]).map((x) => ({ ...x, keys: x.keys.filter(hasMemo) })).filter((x) => x.keys.length);
  const keys = secs.flatMap((x) => x.keys);
  for (const k of [...M.pick]) if (!keys.includes(k)) M.pick.delete(k);
  const btn = h('button', { class: 'primary mm-out', onclick: () => act(() => toNote(M.pick.size ? keys.filter((k) => M.pick.has(k)) : keys)) });
  const cnt = () => { btn.textContent = M.pick.size ? `메모로 빼기 (고른 ${M.pick.size}개)` : `메모로 빼기 (보이는 ${keys.length}개 모두)`; btn.disabled = !keys.length; };
  cnt();
  const rows = [];
  let n = 0;
  for (const sec of secs) {
    if (n >= M.limit) break;
    rows.push(h('div', { class: 'sh-group mm-group' }, sec.path.join(' › '), h('span', { class: 'count' }, ` ${sec.keys.length}`)));
    for (const k of sec.keys) {
      if (n++ >= M.limit) break;
      const q = Q(k);
      const body = h('div', { class: 'mm-body' }, memoBody(rec(k).memo, U.urls));
      const blk = h('section', { class: `mblk ${M.pick.has(k) ? 'sel' : ''}`, 'data-key': k },
        h('div', { class: 'mblk-head' },
          h('label', { class: 'mm-chk' }, h('input', { type: 'checkbox', checked: M.pick.has(k), 'aria-label': `${q.id} 메모 고르기`, onchange: (ev) => { ev.target.checked ? M.pick.add(k) : M.pick.delete(k); blk.classList.toggle('sel', ev.target.checked); cnt(); } }), h('strong', null, ` ${q.src} ${q.id}`)),
          h('span', { class: 'grow' }),
          h('button', { class: 'ghost', onclick: () => openQuestion(k) }, '문제 보기'),
          h('button', { class: 'ghost', onclick: () => editMemo(`${q.src} ${q.id} 메모`, rec(k).memo, `q:${k}`, async (v) => { if (v !== (rec(k).memo || '')) await st.op(['q', k, { memo: v }]); renderTop(); renderMain(); }) }, '고치기')),
        body);
      rows.push(blk);
    }
  }
  return h('div', { class: 'shv mmv' },
    h('div', { class: 'list-head' },
      h('h2', null, '메모 모음', h('span', { class: 'count' }, ` 메모 ${keys.length}개`)),
      memoTabs(),
      h('div', { class: 'sh-filters' },
        h('label', { class: 'sh-pick' }, '범위', h('select', { 'aria-label': '범위', onchange: (ev) => { M.scope = ev.target.value; M.limit = 150; M.pick.clear(); renderMain(); } },
          h('option', { value: 'all', selected: M.scope === 'all' }, '전체'),
          selIds.length ? h('option', { value: 'sel', selected: M.scope === 'sel' }, `왼쪽에서 고른 섹션 (${selIds.length})`) : null,
          tops.map((t) => h('option', { value: t.id, selected: M.scope === t.id }, t.name)))),
        h('button', { class: 'chip', onclick: () => { const all = keys.length && keys.every((k) => M.pick.has(k)); all ? M.pick.clear() : keys.forEach((k) => M.pick.add(k)); renderMain(); } }, keys.length && keys.every((k) => M.pick.has(k)) ? '모두 해제' : '모두 고르기'),
        btn,
        h('span', { class: 'hint' }, '분류표(내 분류 순서)와 같은 순서로 나옵니다.'))),
    h('div', { class: 'sh-body mm-list' },
      rows,
      !keys.length ? h('p', { class: 'hint pad' }, '이 범위에는 메모가 적힌 문제가 없습니다.') : null,
      keys.length > M.limit ? h('button', { class: 'more', onclick: () => { M.limit += 150; renderMain(); } }, `다음 150개 더 보기 (남은 ${keys.length - M.limit}개)`) : null));
}

// ---- 이론 노트 ----
// 블럭 종류: q = 문제 메모를 그대로 비추는 블럭(원본을 고치면 여기도 바뀐다), c = 노트에만 있는 글.
async function addComment(note, beforeId, side = 'right') {
  editMemo(side === 'left' ? '왼쪽 열에 글 넣기' : '오른쪽 열에 글 넣기', '', `t:${note}`, async (v) => {
    if (!v) return;
    const list = noteBlocks(note).map((b) => b.id);
    const id = newId('b');
    let i = beforeId ? list.indexOf(beforeId) : -1;
    if (i < 0) i = list.length;
    list.splice(i, 0, id);
    const sets = [['b', id, side === 'left' ? { note, kind: 'c', memo: '', left: v, ord: i + 1, del: 0 } : { note, kind: 'c', memo: v, ord: i + 1, del: 0 }]];
    list.forEach((bid, j) => { if (bid !== id && S.ent.b.get(bid).ord !== j + 1) sets.push(['b', bid, { ord: j + 1 }]); });
    await st.op(...sets);
    renderTop(); renderMain();
  });
}
// 이론 노트 안에서 이미지 보내기. 블럭의 글 종류: memo(본문; 문제 블럭이면 문제의 원래 메모), add(덧메모), left(왼쪽 칸).
const blkGet = (b, f) => (f === 'memo' && b.kind === 'q' ? rec(b.q).memo || '' : b[f] || '');
const blkSet = (b, f, v) => (f === 'memo' && b.kind === 'q' ? ['q', b.q, { memo: v }] : ['b', b.id, { [f]: v }]);
async function sendImage(note, b, field, idx) {
  const doc = new DOMParser().parseFromString(`<body>${memoToHtml(blkGet(b, field))}</body>`, 'text/html');
  const img = doc.body.querySelectorAll('img')[idx];
  if (!img) return;
  let html = img.outerHTML;
  const to = await sheet('이 이미지를 어디로 보낼까요?', [
    field !== 'left' ? { id: 'left', label: '이 줄의 왼쪽 칸으로' } : { id: 'right', label: b.kind === 'q' ? '이 줄 오른쪽 블럭의 덧메모로' : '이 줄의 오른쪽 글로' },
    { id: 'newL', label: '바로 아래 새 줄의 왼쪽 글로' },
    { id: 'newR', label: '바로 아래 새 줄의 오른쪽 글로' }]);
  if (!to) return;
  const linked = field === 'memo' && b.kind === 'q';
  const how = await sheet('원래 자리의 이미지는 어떻게 할까요?', [
    { id: 'copy', label: '그대로 두기 (복사)' },
    { id: 'move', label: linked ? '원래 자리에서 빼기 (문제의 원래 메모에서도 빠집니다)' : '원래 자리에서 빼기 (옮기기)' }]);
  if (!how) return;
  // 복사본은 필기 판을 따로 갖는다. 옮길 때는 필기도 함께 간다.
  if (how === 'copy') { const c = img.cloneNode(true); c.dataset.k = newImgKey(); html = c.outerHTML; }
  const sets = [];
  if (to === 'left') sets.push(blkSet(b, 'left', joinMemo(b.left || '', richOf(html))));
  else if (to === 'right') { const f = b.kind === 'q' ? 'add' : 'memo'; sets.push(blkSet(b, f, joinMemo(b[f] || '', richOf(html)))); }
  else {
    const list = noteBlocks(note).map((x) => x.id);
    const id = newId('b');
    list.splice(list.indexOf(b.id) + 1, 0, id);
    list.forEach((bid, j) => {
      if (bid === id) sets.push(['b', id, to === 'newL' ? { note, kind: 'c', memo: '', left: richOf(html), ord: j + 1, del: 0 } : { note, kind: 'c', memo: richOf(html), ord: j + 1, del: 0 }]);
      else if (S.ent.b.get(bid).ord !== j + 1) sets.push(['b', bid, { ord: j + 1 }]);
    });
  }
  if (how === 'move') { img.remove(); sets.push(blkSet(b, field, doc.body.textContent.trim() || doc.body.querySelector('img,.inkblk,table') ? richOf(doc.body.innerHTML) : '')); }
  await st.op(...sets);
  toast(how === 'move' ? '이미지를 옮겼습니다.' : '이미지를 복사해 넣었습니다.');
  renderTop(); renderMain();
}
async function orderBlocks(note, ids, beforeId) {
  const list = noteBlocks(note).map((b) => b.id).filter((x) => !ids.includes(x));
  let i = beforeId ? list.indexOf(beforeId) : -1;
  if (i < 0) i = list.length;
  list.splice(i, 0, ...ids);
  const sets = [];
  list.forEach((bid, j) => { if (S.ent.b.get(bid).ord !== j + 1) sets.push(['b', bid, { ord: j + 1 }]); });
  if (sets.length) await st.op(...sets);
}

function noteView() {
  const notes = liveNotes();
  if (!notes.some((t) => t.id === M.note)) M.note = notes[0]?.id || '';
  const note = M.note ? S.ent.t.get(M.note) : null;
  const blocks = note ? noteBlocks(note.id) : [];
  const again = () => { renderTop(); renderMain(); };
  const newNote = () => act(async () => {
    const name = await askText('새 이론 노트 이름', '', '예: 전해질 정리');
    if (!name) return;
    const id = newId('t');
    await st.op(['t', id, { name, ord: notes.reduce((m, t) => Math.max(m, t.ord || 0), 0) + 1, del: 0 }]);
    M.note = id; again();
  });
  const ins = (beforeId) => h('div', { class: 'nb-insrow' },
    h('button', { class: 'nb-ins ghost', title: '여기에 새 줄을 만들고 왼쪽 열에 글 넣기', onclick: () => addComment(note.id, beforeId, 'left') }, '＋ 여기 왼쪽에 글 넣기'),
    h('button', { class: 'nb-ins ghost', title: '여기에 새 줄을 만들고 오른쪽 열에 글 넣기', onclick: () => addComment(note.id, beforeId, 'right') }, '＋ 여기 오른쪽에 글 넣기'));
  const rows = [];
  blocks.forEach((b, idx) => {
    const isQ = b.kind === 'q';
    const q = isQ ? Q(b.q) : null;
    const memo = isQ ? rec(b.q).memo || '' : b.memo || '';
    const handle = h('button', { class: 'ghost handle', title: '끌어서 순서 바꾸기', 'aria-label': '블럭 끌어서 옮기기' }, '≡');
    const step = (dir) => act(async () => {
      const j = idx + dir;
      if (j < 0 || j >= blocks.length) return;
      const rest = blocks.map((x) => x.id).filter((x) => x !== b.id);
      await orderBlocks(note.id, [b.id], rest[j] || null);
      again();
    });
    const edit = () => {
      if (isQ) editMemo(`${q ? `${q.src} ${q.id}` : b.q} 메모 (문제의 원래 메모도 함께 바뀝니다)`, memo, `q:${b.q}`, async (v) => { if (v !== memo) await st.op(['q', b.q, { memo: v }]); again(); });
      else editMemo('노트 글 고치기', memo, `t:${note.id}`, async (v) => { if (v !== memo) await st.op(['b', b.id, { memo: v }]); again(); });
    };
    const more = () => act(async () => {
      const a = await sheet('이 블럭', [
        { id: 'add', label: b.add ? '덧메모 고치기' : '덧메모 달기 (블럭 아래에 붙는 내 글)' },
        isQ ? { id: 'cut', label: '원본과 떼어 노트 전용 글로 바꾸기' } : null,
        isQ && q ? { id: 'open', label: '문제 보기' } : null,
        S.ent.k.get(`b:${b.id}`)?.d?.length ? { id: 'ink', label: '이 블럭 위의 펜 필기 지우기' } : null,
].filter(Boolean));
      if (a === 'add') editMemo('덧메모', b.add || '', `t:${note.id}`, async (v) => { if (v !== (b.add || '')) await st.op(['b', b.id, { add: v }]); again(); });
      else if (a === 'cut') { if (await ask('원본과 떼기', '이 블럭을 지금 내용 그대로 노트 전용 글로 바꿉니다. 이후에는 문제 메모를 고쳐도 이 블럭은 바뀌지 않고, 이 블럭을 고쳐도 문제 메모는 그대로입니다.', '떼기')) { await st.op(['b', b.id, { kind: 'c', memo }]); again(); } }
      else if (a === 'open') openQuestion(b.q);
      else if (a === 'ink') { await st.op(['k', `b:${b.id}`, { d: [] }]); again(); }
    });
    // 노트에서만 지운다. 문제에 적힌 원래 메모(분류표, 3분할 화면)는 건드리지 않는다.
    const drop = () => act(async () => {
      if ((!isQ || b.left) && !(await ask('블럭 삭제', isQ ? '이 줄의 왼쪽 열에 적은 글도 함께 사라집니다. 문제의 원래 메모는 남습니다. 지울까요?' : '이 글은 이 노트에만 있어서, 지우면 내용도 사라집니다. 지울까요?', '삭제'))) return;
      await st.op(['b', b.id, { del: 1 }]);
      toast(isQ ? '이 노트에서만 지웠습니다. 문제의 원래 메모는 그대로 있습니다.' : '블럭을 지웠습니다.', 5000);
      again();
    });
    const body = h('div', { class: 'nb-body' },
      memo ? memoBody(memo, U.urls) : isQ ? h('p', { class: 'hint' }, '이 문제의 메모가 지금은 비어 있습니다.') : h('button', { class: 'nb-ins ghost', onclick: () => edit() }, '＋ 오른쪽에 글 넣기'),
      b.add ? h('div', { class: 'nb-add' }, memoBody(b.add, U.urls)) : null);
    const blk = h('section', { class: `nblk ${isQ ? 'nb-q' : 'nb-c'}`, 'data-b': b.id },
      h('div', { class: 'mblk-head' }, handle,
        h('button', { class: 'ghost or-step', title: '위로', 'aria-label': '블럭 위로', onclick: () => step(-1) }, '▲'),
        h('button', { class: 'ghost or-step', title: '아래로', 'aria-label': '블럭 아래로', onclick: () => step(1) }, '▼'),
        isQ ? h('strong', null, q ? `${q.src} ${q.id}` : `${b.q}`) : h('strong', { class: 'nb-mine' }, '내 글'),
        isQ && nodeOf(b.q) ? h('span', { class: 'count nb-where' }, st.nodePath(nodeOf(b.q)).join(' › ')) : null,
        h('span', { class: 'grow' }),
        h('button', { class: 'ghost', onclick: edit }, '고치기'),
        h('button', { class: 'ghost nb-del', title: '이 노트에서 블럭 삭제 (문제의 원래 메모는 남습니다)', onclick: drop }, '삭제'),
        h('button', { class: 'ghost', 'aria-label': '블럭 더 보기', onclick: more }, '⋯')),
      body);
    // 블럭 안의 이미지를 길게 누르면 다른 칸이나 새 글로 보낼 수 있다.
    const hook = (root, field) => root && root.querySelectorAll('img').forEach((im, i) => longPress(im, () => act(() => sendImage(note.id, b, field, i)), (ev) => ev.pointerType !== 'pen' && !(Tool.mode !== 'off' && Tool.finger)));
    hook(body.querySelector(':scope > .memo-text'), 'memo');
    hook(body.querySelector(':scope > .nb-add'), 'add');
    attachInk(body, `b:${b.id}`);
    dragList(handle, blk, '.nblk[data-b]', async (el, where) => {
      const rest = blocks.map((x) => x.id).filter((x) => x !== b.id);
      await orderBlocks(note.id, [b.id], rest[rest.indexOf(el.dataset.b) + (where === 'after' ? 1 : 0)] || null);
      again();
    });
    // 왼쪽 칸: 이 블럭에 대응하는 다른 자료의 내용. 같은 줄에 묶여 있어 높이가 함께 맞춰진다.
    const editLeft = () => editMemo('왼쪽 열 글', b.left || '', `t:${note.id}`, async (v) => { if (v !== (b.left || '')) await st.op(['b', b.id, { left: v }]); again(); });
    const leftBody = h('div', { class: 'nb-body' }, b.left ? memoBody(b.left, U.urls) : h('button', { class: 'nb-ins ghost nb-leftadd', onclick: editLeft }, '＋ 글 넣기'));
    const left = h('section', { class: `nleft ${b.left ? '' : 'empty'}` },
      b.left ? h('div', { class: 'mblk-head' }, h('span', { class: 'count' }, '다른 자료'), h('span', { class: 'grow' }), h('button', { class: 'ghost', onclick: editLeft }, '고치기')) : null,
      leftBody);
    if (b.left) { hook(leftBody, 'left'); attachInk(leftBody, `bl:${b.id}`); }
    rows.push(ins(b.id), h('div', { class: 'nrow' }, left, blk));
  });
  return h('div', { class: 'shv mmv ntv' },
    h('div', { class: 'list-head' },
      h('h2', null, '메모 모음', h('span', { class: 'count' }, note ? ` ${note.name} · ${blocks.length}블럭` : '')),
      memoTabs(),
      h('div', { class: 'sh-filters' },
        notes.map((t) => h('button', { class: `chip ${t.id === M.note ? 'on' : ''}`, onclick: () => { M.note = t.id; renderMain(); } }, t.name)),
        h('button', { class: 'chip', onclick: newNote }, '+ 새 노트'),
        note ? h('button', { class: 'chip', onclick: () => act(async () => { const name = await askText('노트 이름 바꾸기', note.name); if (name && name !== note.name) { await st.op(['t', note.id, { name }]); again(); } }) }, '이름 바꾸기') : null,
        note ? h('button', { class: 'chip', onclick: () => act(async () => { if (!(await ask('노트 지우기', `"${note.name}" 노트를 지울까요? 문제에 적힌 메모는 그대로 남고, 이 노트에만 적은 글과 순서는 사라집니다.`, '지우기'))) return; await st.op(['t', note.id, { del: 1 }]); M.note = ''; again(); }) }, '노트 지우기') : null),
      note ? h('p', { class: 'hint' }, '이미지를 길게 누르면 다른 칸이나 새 글로 보낼 수 있습니다. 오른쪽 열은 문제 메모 블럭, 왼쪽 열은 다른 자료에서 모은 내용을 적는 칸입니다. 좌우는 한 줄로 묶여 높이가 함께 맞춰집니다. ≡를 끌거나 ▲▼로 줄 순서를 바꿉니다. 위쪽 펜 도구를 켜면 블럭 위에 겹쳐서 필기할 수 있습니다. 문제 메모 블럭은 원본과 이어져 있어 어느 쪽에서 고쳐도 같이 바뀝니다.') : null),
    h('div', { class: 'sh-body mm-list nt-list' },
      !note ? h('p', { class: 'hint pad' }, '아직 이론 노트가 없습니다. "메모만 모아보기"에서 메모를 고르고 "메모로 빼기"를 누르거나, 위의 "+ 새 노트"로 빈 노트를 만드세요.') : null,
      rows,
      note ? ins(null) : null));
}

// ---------- 시작 ----------
async function boot() {
  await st.init();
  const back = drive.handleRedirect();
  setTool('off');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  window.addEventListener('online', renderTop);
  window.addEventListener('offline', renderTop);
  window.addEventListener('pagehide', () => { leaveField(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) leaveField(); });
  document.addEventListener('cq-changed', renderTop);
  dragSplit($('#sp1'), (e) => { L.side = Math.round(Math.max(180, Math.min(520, e.clientX - $('#body').getBoundingClientRect().left))); });
  dragSplit($('#sp2'), (e) => {
    const m = $('#main').getBoundingClientRect(), r = $('#rec').getBoundingClientRect();
    L.frac = Math.round(Math.max(0.25, Math.min(0.75, (e.clientX - m.left) / (r.right - m.left))) * 100) / 100;
  });
  U.pane = S.questions.size ? 'side' : 'main';
  if (!S.questions.size) U.view = 'settings';
  render();
  if (back && back.error) toast(`구글 로그인이 완료되지 않았습니다 (${back.error}).`, 8000);
  else if (back && back.ok) {
    U.view = 'settings'; go('main'); render();
    if (back.after === 'sync') act(doSync);
    else if (back.after === 'packs') doPacks();
    else toast('구글 로그인이 되었습니다.');
  }
  const day = 24 * 3600 * 1000;
  const lastSafe = Math.max(S.meta.lastBackup || 0, S.meta.lastSync || 0);
  if (S.seq - (S.meta.sentSeq || 0) > 0 && lastSafe && Date.now() - lastSafe > day) toast('마지막 백업이나 동기화 뒤 하루가 지났습니다. 설정에서 백업 파일을 저장해 두세요.', 8000);
}

window.__cq = { st, S, U, render, Tool, setTool, refreshInk, sections, groupsFor, M, SH };
boot().catch((e) => { console.error(e); document.body.append(h('p', { class: 'hint pad' }, `앱을 시작하지 못했습니다: ${e.message || e}`)); });
