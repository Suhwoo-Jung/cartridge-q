// 메모 입력칸: 글자, 기호, 들여쓰기, 밑줄·색, 사진, 그림 칸을 한 공간에서 쓴다.
// 펜슬로 글 영역에 쓰면 아이패드의 손글씨 인식(Scribble)이 글자로 바꿔 넣는다.
import * as st from './store.js';
import { S } from './store.js';
import { h, memoHtml } from './ui.js';
import { attachInk } from './ink.js';

const RICH = '\u0002';
const SYMBOLS = ['↳', '•', '→', '←', '⇒', '↑', '↓', '↔', '∴', '±', '≥', '≤', 'Δ', '※'];
const OK_TAGS = new Set(['DIV', 'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'SPAN', 'FONT', 'IMG', 'UL', 'OL', 'LI', 'TABLE', 'TBODY', 'TR', 'TD', 'TH']);

export const isRich = (m) => typeof m === 'string' && m.startsWith(RICH);
export function memoToHtml(m) { return !m ? '' : isRich(m) ? sanitize(m.slice(1)) : memoHtml(m); }
export function memoToText(m) {
  if (!m) return '';
  if (!isRich(m)) return m;
  const d = new DOMParser().parseFromString(m.slice(1).replace(/<(br|\/div|\/p|\/li|\/tr)>/gi, '$&\n').replace(/<\/t[dh]>/gi, '$& '), 'text/html');
  return d.body.textContent || '';
}
export const richOf = (html) => RICH + html;
export function joinMemo(a, b) {
  if (!a) return b;
  if (!b) return a;
  return `${RICH}<div>${memoToHtml(a)}</div><div>${memoToHtml(b)}</div>`;
}

export function sanitize(html) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const walk = (node) => {
    for (const el of [...node.children]) {
      if (!OK_TAGS.has(el.tagName)) {
        if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'CANVAS'].includes(el.tagName)) { el.remove(); continue; }
        walk(el);
        el.replaceWith(...el.childNodes);
        continue;
      }
      const keep = {};
      if (el.tagName === 'IMG') {
        // data-ph = 메모에 올린 사진, data-qi = 문제·해설 이미지를 가리킴("출처|경로")
        const qi = el.dataset.qi;
        if (el.dataset.ph) keep['data-ph'] = el.dataset.ph;
        else if (qi && /^[^"<>|]+\|[^"<>|]+$/.test(qi)) keep['data-qi'] = qi;
        else { el.remove(); continue; }
        if (el.dataset.al === 'c' || el.dataset.al === 'r') keep['data-al'] = el.dataset.al;
        if (el.dataset.in === '1') keep['data-in'] = '1';
        if (/^[\w:-]{4,60}$/.test(el.dataset.k || '')) keep['data-k'] = el.dataset.k;
      }
      if (el.tagName === 'DIV' && el.dataset.ink) { keep['data-ink'] = el.dataset.ink; keep.class = 'inkblk'; keep.contenteditable = 'false'; }
      else if (el.classList.contains('green')) keep.class = 'green';
      const color = el.style.color || el.getAttribute('color');
      const css = [];
      if (color && /^[#a-z0-9(), .]+$/i.test(color)) css.push(`color:${color}`);
      const pad = el.tagName === 'DIV' ? el.style.paddingLeft : '';
      if (/^\d+(\.\d+)?em$/.test(pad)) css.push(`padding-left:${pad}`);
      const iw = el.tagName === 'IMG' ? el.style.width : '';
      if (/^\d+(\.\d+)?%$/.test(iw)) css.push(`width:${iw}`);
      if (el.tagName === 'TD' || el.tagName === 'TH') {
        if (/^\d+(\.\d+)?%$/.test(el.style.width)) css.push(`width:${el.style.width}`);
        if (/^\d+(\.\d+)?em$/.test(el.style.height)) css.push(`height:${el.style.height}`);
      }
      if (css.length) keep.style = css.join(';');
      for (const a of [...el.attributes]) el.removeAttribute(a.name);
      for (const k in keep) el.setAttribute(k, keep[k]);
      if (keep['data-ink']) el.replaceChildren(); else walk(el);
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}

// 저장된 메모 안의 사진과 그림 칸을 실제 내용으로 채운다.
export function hydrate(root, urls) {
  for (const img of root.querySelectorAll('img[data-ph]')) {
    if (img.src) continue;
    img.alt = '메모 사진';
    st.getBlob(img.dataset.ph).then((buf) => {
      if (!buf) { img.alt = '사진은 동기화하면 받아집니다.'; return; }
      const u = URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' }));
      if (urls) urls.push(u);
      img.src = u;
    });
  }
  for (const img of root.querySelectorAll('img[data-qi]')) {
    if (img.src) continue;
    img.alt = '문제 이미지';
    const [src, path] = img.dataset.qi.split('|');
    st.getImg(src, path).then((blob) => {
      if (!blob) { img.alt = '이 이미지는 이 기기에 아직 없습니다. 설정에서 이 단원의 이미지 묶음을 받으세요.'; return; }
      const u = URL.createObjectURL(blob);
      if (urls) urls.push(u);
      img.src = u;
    });
  }
  // 저장된 메모의 이미지에는 펜슬 필기 판을 얹는다. 고치는 중인 입력칸에서는 얹지 않는다(글 편집과 부딪치지 않게).
  if (root.getAttribute('contenteditable') !== 'true') {
    for (const img of root.querySelectorAll('img[data-k]')) {
      if (img.parentNode.classList?.contains('imgink')) continue;
      const wrap = document.createElement('span');
      wrap.className = 'imgink';
      if (img.dataset.al) wrap.dataset.al = img.dataset.al;
      if (img.dataset.in) wrap.dataset.in = '1';
      if (img.style.width) { wrap.style.width = img.style.width; wrap.classList.add('w'); }
      img.replaceWith(wrap);
      wrap.append(img);
      attachInk(wrap, `mi:${img.dataset.k}`);
    }
  }
  for (const b of root.querySelectorAll('div.inkblk[data-ink]')) {
    if (!b.querySelector('canvas')) attachInk(b, b.dataset.ink);
  }
}

async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
  const c = h('canvas', { width: Math.round(bmp.width * s), height: Math.round(bmp.height * s) });
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.82));
  return blob.arrayBuffer();
}

export const newImgKey = () => rid();
const rid = () => `${S.dev}${Date.now().toString(36)}${Math.floor(Math.random() * 46656).toString(36)}`;

export function richEditor({ html = '', placeholder = '', owner = '', urls = null, label = '메모 입력' }) {
  const area = h('div', { class: 'ed-area', contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, 'data-placeholder': placeholder });
  area.innerHTML = html;
  hydrate(area, urls);
  const cmd = (name, val) => { area.focus(); document.execCommand(name, false, val); };
  const keepSel = (ev) => ev.preventDefault();
  const btn = (text, title, fn, cls = '') => h('button', { type: 'button', class: `ed-btn ${cls}`, title, 'aria-label': title, onpointerdown: keepSel, onmousedown: keepSel, onclick: fn }, text);
  const insertBlock = (html2) => { area.focus(); if (!area.contains(document.getSelection().anchorNode)) { const r = document.createRange(); r.selectNodeContents(area); r.collapse(false); const s = document.getSelection(); s.removeAllRanges(); s.addRange(r); } document.execCommand('insertHTML', false, html2); hydrate(area, urls); };
  const fileInput = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async (ev) => {
    for (const f of ev.target.files) {
      const id = rid();
      await st.putBlob(id, await shrink(f));
      await st.op(['p', id, { owner, del: 0 }]);
      insertBlock(`<img data-ph="${id}" data-k="${rid()}" data-in="1" style="width:40%">`);
    }
    ev.target.value = '';
  } });
  // 지정한 글자(또는 커서)가 시작하는 가로 위치에 맞춰, 그 줄 바로 아래에 새 줄을 만든다.
  // 글이 놓이는 바탕: 표 안이면 그 칸, 아니면 입력칸 전체. 줄 단위 기능은 이 바탕을 기준으로 움직인다.
  const rootOf = (node) => { let n = node && node.nodeType === 1 ? node : node?.parentNode; while (n && n !== area) { if (n.tagName === 'TD' || n.tagName === 'TH') return n; n = n.parentNode; } return area; };
  const cellOf = () => { const sel = document.getSelection(); if (!sel.rangeCount || !area.contains(sel.anchorNode)) return null; const r = rootOf(sel.anchorNode); return r === area ? null : r; };
  // 커서가 있는 줄(바탕 바로 아래 블럭)
  const curBlock = () => {
    const sel = document.getSelection();
    if (!sel.rangeCount || !area.contains(sel.anchorNode)) return null;
    const root = rootOf(sel.anchorNode);
    let b = sel.anchorNode;
    if (b === root) b = root.childNodes[Math.max(0, sel.anchorOffset - 1)] || null;
    while (b && b.parentNode !== root) b = b.parentNode;
    return b && b.nodeType === 1 && b.tagName !== 'TABLE' ? b : null;
  };
  const detailOn = () => { const b = curBlock(); return !!(b && b.style.paddingLeft); };
  const lightDetail = () => { const on = detailOn(); detailBtn.classList.toggle('on', on); detailBtn.setAttribute('aria-pressed', String(on)); };
  // 불이 켜진 상태에서 누르면 끈다: 빈 줄이면 그 줄을, 글이 있으면 그 아래 새 줄을 맨 왼쪽에서 시작하게 한다.
  const detailOff = () => {
    const b = curBlock();
    const sel = document.getSelection();
    let line = b;
    if (b.textContent.replace(/\u200b/g, '').trim() || b.querySelector('img,.inkblk')) {
      line = document.createElement('div');
      line.append(document.createElement('br'));
      b.after(line);
    } else b.style.paddingLeft = '';
    if (!line.getAttribute('style')) line.removeAttribute('style');
    const c = document.createRange(); c.setStart(line, 0); c.collapse(true);
    sel.removeAllRanges(); sel.addRange(c); area.focus();
    line.scrollIntoView({ block: 'nearest' });
    area.dispatchEvent(new Event('input', { bubbles: true }));
    lightDetail();
  };
  const detail = () => {
    const sel = document.getSelection();
    if (!sel.rangeCount || !area.contains(sel.anchorNode)) { area.focus(); return; }
    if (sel.isCollapsed && detailOn()) { detailOff(); return; }
    const r = sel.getRangeAt(0).cloneRange();
    let rect = r.getClientRects()[0];
    if (!rect) { const m = document.createElement('span'); m.textContent = '\u200b'; r.insertNode(m); rect = m.getBoundingClientRect(); m.remove(); area.normalize(); }
    const root = rootOf(r.startContainer);
    const cs = getComputedStyle(root);
    const box = root.getBoundingClientRect();
    const px = Math.max(0, rect.left - box.left - parseFloat(cs.paddingLeft) - parseFloat(cs.borderLeftWidth) + root.scrollLeft);
    const em = Math.round((px / parseFloat(cs.fontSize)) * 100) / 100;
    let top = r.startContainer === root ? root.childNodes[Math.max(0, r.startOffset - 1)] || null : r.startContainer;
    while (top && top.parentNode !== root) top = top.parentNode;
    const line = document.createElement('div');
    if (em > 0) line.style.paddingLeft = `${em}em`;
    line.append(document.createElement('br'));
    const isBlock = (n) => n && n.nodeType === 1 && ['DIV', 'P', 'UL', 'OL', 'TABLE'].includes(n.tagName);
    if (!top) root.append(line);
    else if (isBlock(top)) top.after(line);
    else {
      let n = top.nextSibling;
      while (n && !isBlock(n) && !(n.nodeType === 1 && n.tagName === 'BR')) n = n.nextSibling;
      if (!n) root.append(line); else if (isBlock(n)) n.before(line); else n.after(line);
    }
    const c = document.createRange(); c.setStart(line, 0); c.collapse(true);
    sel.removeAllRanges(); sel.addRange(c); area.focus();
    line.scrollIntoView({ block: 'nearest' });
    area.dispatchEvent(new Event('input', { bubbles: true }));
    lightDetail();
  };
  // ---- 표 ----
  const caretIn = (node) => { const c = document.createRange(); c.selectNodeContents(node); c.collapse(true); const sel = document.getSelection(); sel.removeAllRanges(); sel.addRange(c); area.focus(); };
  const newCell = () => { const td = document.createElement('td'); td.append(document.createElement('br')); return td; };
  const changed = () => { area.dispatchEvent(new Event('input', { bubbles: true })); lightDetail(); };
  // 표가 맨 끝이나 맨 앞에 있으면 커서를 둘 빈 줄이 없으므로 만들어 둔다.
  const padTables = () => {
    for (const t of area.querySelectorAll('table')) {
      const line = () => { const d = document.createElement('div'); d.append(document.createElement('br')); return d; };
      const next = t.nextSibling;
      if (!next || (next.nodeType === 1 && next.tagName === 'TABLE')) t.after(line());
      let top = t; while (top.parentNode && top.parentNode !== area) top = top.parentNode;
      if (top === t && !t.previousSibling) t.before(line());
    }
  };
  const insertTable = () => {
    const sel = document.getSelection();
    if (cellOf()) return;
    const table = document.createElement('table');
    const body = document.createElement('tbody');
    for (let i = 0; i < 2; i++) { const tr = document.createElement('tr'); tr.append(newCell(), newCell()); body.append(tr); }
    table.append(body);
    const s2 = document.getSelection();
    let at = s2.rangeCount && area.contains(s2.anchorNode) ? s2.anchorNode : null;
    if (at === area) at = area.childNodes[Math.max(0, s2.anchorOffset - 1)] || null;
    while (at && at.parentNode !== area) at = at.parentNode;
    if (at) at.after(table); else area.append(table);
    padTables();
    caretIn(table.rows[0].cells[0]);
    table.scrollIntoView({ block: 'nearest' });
    changed();
  };
  // 열 너비(%)는 그 열의 모든 칸에, 행 높이(em)는 그 행의 모든 칸에 적어 둔다. 행·열을 넣고 빼도 유지된다.
  const colWidths = (table) => { const first = table.rows[0]; if (!first || ![...first.cells].some((c) => c.style.width)) return null; const tw = table.getBoundingClientRect().width || 1; return [...first.cells].map((c) => (c.getBoundingClientRect().width / tw) * 100); };
  const setWidths = (table, w) => { const sum = w.reduce((a, b) => a + b, 0) || 1; for (const r of table.rows) [...r.cells].forEach((c, i) => { if (w[i] != null) c.style.width = `${Math.round((w[i] / sum) * 1000) / 10}%`; }); };
  let tg = null; // { col, row } 손잡이
  // 다른 곳을 누른 뒤에는 손잡이 자리를 다시 본다(창이 닫혔으면 치운다).
  const tblLater = (ev) => { if (tg && ev.target !== tg.col && ev.target !== tg.row) setTimeout(tblPlace, 200); };
  const tblPlace = () => {
    const cell = area.isConnected ? cellOf() : null;
    if (!cell) { tg?.col.remove(); tg?.row.remove(); tg = null; document.removeEventListener('pointerdown', tblLater, true); return; }
    if (!tg) {
      tg = { col: h('div', { class: 'tbl-grip col', title: '끌어서 열 너비 바꾸기' }), row: h('div', { class: 'tbl-grip row', title: '끌어서 행 높이 바꾸기' }) };
      document.body.append(tg.col, tg.row);
      document.addEventListener('pointerdown', tblLater, true);
      const dragger = (el, start) => el.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        const c0 = tg.cell;
        if (!c0 || !c0.isConnected) return;
        el.setPointerCapture(ev.pointerId);
        const step = start(c0, ev);
        if (!step) return;
        let raf = 0, last = ev;
        const apply = () => { raf = 0; step(last); tblPlace(); };
        const move = (e) => { last = e; if (!raf) raf = requestAnimationFrame(apply); };
        const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); changed(); };
        el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
      });
      // 세로선: 이 칸과 옆 칸의 경계를 옮긴다(두 열의 합은 그대로). 마지막 열에서는 왼쪽 경계를 옮긴다.
      dragger(tg.col, (c0) => {
        const table = c0.closest('table'), tr = c0.parentNode, n = tr.cells.length;
        if (n < 2) return null;
        const a = c0.cellIndex < n - 1 ? c0.cellIndex : c0.cellIndex - 1;
        const tw = table.getBoundingClientRect().width || 1;
        const w = [...table.rows[0].cells].map((c) => (c.getBoundingClientRect().width / tw) * 100);
        const left = table.rows[0].cells[a].getBoundingClientRect().left, pair = w[a] + w[a + 1], min = Math.min(6, pair / 2);
        return (e) => { const wa = Math.max(min, Math.min(pair - min, ((e.clientX - left) / tw) * 100)); w[a] = wa; w[a + 1] = pair - wa; setWidths(table, w); };
      });
      // 가로선: 이 행의 높이(내용이 더 길면 내용에 맞춰 늘어난다).
      dragger(tg.row, (c0, ev0) => {
        const tr = c0.parentNode, fs = parseFloat(getComputedStyle(area).fontSize) || 15;
        const h0 = tr.getBoundingClientRect().height, y0 = ev0.clientY;
        return (e) => { const em = Math.max(1.6, Math.min(60, (h0 + e.clientY - y0) / fs)); for (const c of tr.cells) c.style.height = `${Math.round(em * 10) / 10}em`; };
      });
    }
    tg.cell = cell;
    const r = cell.getBoundingClientRect(), a = area.getBoundingClientRect();
    const n = cell.parentNode.cells.length, lastCol = cell.cellIndex === n - 1;
    const x = lastCol ? r.left : r.right, cy = Math.max(r.top, a.top) + (Math.min(r.bottom, a.bottom) - Math.max(r.top, a.top)) / 2;
    tg.col.hidden = n < 2 || r.bottom < a.top + 6 || r.top > a.bottom - 6;
    tg.col.style.left = `${x - 7}px`; tg.col.style.top = `${cy - 17}px`;
    tg.row.hidden = r.bottom < a.top + 4 || r.bottom > a.bottom + 8;
    tg.row.style.left = `${r.left + r.width / 2 - 17}px`; tg.row.style.top = `${r.bottom - 7}px`;
  };
  const tableOp = (what) => {
    const cell = cellOf();
    if (!cell) return;
    const tr = cell.parentNode, table = tr.closest('table'), ci = cell.cellIndex;
    const rows = [...table.rows];
    let go = cell;
    if (what === 'row+') { const n = document.createElement('tr'); for (let i = 0; i < tr.cells.length; i++) { const c = newCell(); if (tr.cells[i].style.width) c.style.width = tr.cells[i].style.width; n.append(c); } tr.after(n); go = n.cells[Math.min(ci, n.cells.length - 1)]; }
    else if (what === 'col+') { const w = colWidths(table); for (const r of rows) { const c = r.cells[Math.min(ci, r.cells.length - 1)]; const n = newCell(); if (r.cells[0]?.style.height) n.style.height = r.cells[0].style.height; c ? c.after(n) : r.append(n); } if (w) { w.splice(ci, 1, w[ci] / 2, w[ci] / 2); setWidths(table, w); } go = tr.cells[ci + 1]; }
    else if (what === 'row-') { if (rows.length < 2) { tableOp('del'); return; } go = (rows[tr.rowIndex + 1] || rows[tr.rowIndex - 1]).cells[0]; tr.remove(); }
    else if (what === 'col-') { if (tr.cells.length < 2) { tableOp('del'); return; } const w = colWidths(table); for (const r of rows) r.cells[ci]?.remove(); if (w) { w.splice(ci, 1); setWidths(table, w); } go = tr.cells[Math.max(0, ci - 1)]; }
    else if (what === 'del') { const next = table.nextSibling || table.previousSibling; table.remove(); go = null; if (next) { const c = document.createRange(); c.selectNodeContents(next); c.collapse(true); const sel = document.getSelection(); sel.removeAllRanges(); sel.addRange(c); } area.focus(); }
    if (go) caretIn(go);
    changed();
  };
  const tblBar = h('span', { class: 'ed-tbl', hidden: true },
    btn('행+', '아래에 행 넣기', () => tableOp('row+')), btn('열+', '오른쪽에 열 넣기', () => tableOp('col+')),
    btn('행−', '이 행 지우기', () => tableOp('row-')), btn('열−', '이 열 지우기', () => tableOp('col-')), btn('표 지우기', '표 전체 지우기', () => tableOp('del')));
  // ---- 메모 안의 이미지: 누르면 고르고, 모서리 손잡이로 크기를, 끌어서 줄 사이 위치를 바꾼다 ----
  let selImg = null, grip = null, marker = null;
  const place = () => {
    if (!selImg || !selImg.isConnected || !area.isConnected) { pickImg(null); return; }
    const r = selImg.getBoundingClientRect(), a = area.getBoundingClientRect();
    const out = r.bottom < a.top + 4 || r.bottom > a.bottom + 14;
    grip.hidden = out;
    grip.style.left = `${r.right - 15}px`; grip.style.top = `${r.bottom - 15}px`;
  };
  // 입력칸과 도구 밖을 누르면 이미지 고르기를 푼다(창이 닫혀도 손잡이가 남지 않게).
  const offTap = (ev) => { if (!area.isConnected || !(area.contains(ev.target) || bar.contains(ev.target) || ev.target === grip)) pickImg(null); };
  const pickImg = (img) => {
    if (selImg) selImg.classList.remove('sel');
    selImg = img && img.isConnected ? img : null;
    imgBar.hidden = !selImg;
    document.removeEventListener('pointerdown', offTap, true);
    if (!selImg) { grip?.remove(); grip = null; return; }
    document.addEventListener('pointerdown', offTap, true);
    selImg.classList.add('sel');
    selImg.draggable = false;
    if (!selImg.dataset.k) selImg.dataset.k = rid();
    lightImg();
    if (!grip) {
      grip = h('div', { class: 'img-grip', title: '끌어서 크기 바꾸기' });
      document.body.append(grip);
      grip.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        grip.setPointerCapture(ev.pointerId);
        const img0 = selImg;
        const left = img0.getBoundingClientRect().left;
        const full = img0.parentNode.getBoundingClientRect().width || 1;
        let raf = 0, x = ev.clientX;
        const apply = () => { raf = 0; const pct = Math.max(8, Math.min(100, ((x - left) / full) * 100)); img0.style.width = `${Math.round(pct * 10) / 10}%`; place(); };
        const move = (e) => { x = e.clientX; if (!raf) raf = requestAnimationFrame(apply); };
        const up = () => { grip?.removeEventListener('pointermove', move); grip?.removeEventListener('pointerup', up); grip?.removeEventListener('pointercancel', up); changed(); };
        grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
      });
    }
    place();
  };
  const imgSize = (d) => { if (!selImg) return; const full = selImg.parentNode.getBoundingClientRect().width || 1; const cur = (selImg.getBoundingClientRect().width / full) * 100; selImg.style.width = `${Math.max(8, Math.min(100, Math.round((cur + d) / 5) * 5))}%`; place(); changed(); };
  const imgAlign = (v) => { if (!selImg) return; if (v) selImg.dataset.al = v; else delete selImg.dataset.al; place(); changed(); };
  // 이미지가 놓일 수 있는 자리: 같은 바탕(입력칸 또는 표의 칸) 안의 줄과 줄 사이
  const slots = (root, skip) => [...root.childNodes].filter((n) => n !== skip && (n.nodeType === 1 ? n.tagName !== 'BR' : n.data.trim()));
  const imgStep = (dir) => {
    if (!selImg) return;
    const root = rootOf(selImg);
    let top = selImg; while (top.parentNode !== root) top = top.parentNode;
    if (top !== selImg) { dir < 0 ? top.before(selImg) : top.after(selImg); }
    else { const l = slots(root, null); const t = l[l.indexOf(selImg) + dir]; if (!t) return; dir < 0 ? t.before(selImg) : t.after(selImg); }
    selImg.scrollIntoView({ block: 'nearest' }); place(); changed();
  };
  // 글자처럼: 이미지를 줄 안의 글자 하나처럼 놓는다. 글 사이에 끼우거나 한 줄에 여러 장을 나란히 둘 수 있다.
  const inBtn = btn('글자처럼', '글자처럼 줄 안에 놓기 (한 줄에 여러 장을 나란히 둘 수 있습니다). 다시 누르면 한 줄을 통째로 차지합니다.', () => {
    if (!selImg) return;
    if (selImg.dataset.in) delete selImg.dataset.in;
    else { selImg.dataset.in = '1'; delete selImg.dataset.al; if (!selImg.style.width) selImg.style.width = '40%'; }
    lightImg(); place(); changed();
  });
  const lightImg = () => { const on = !!(selImg && selImg.dataset.in); inBtn.classList.toggle('on', on); inBtn.setAttribute('aria-pressed', String(on)); };
  const imgBar = h('span', { class: 'ed-tbl ed-img', hidden: true },
    btn('작게', '이미지 작게', () => imgSize(-10)), btn('크게', '이미지 크게', () => imgSize(10)),
    btn('왼쪽', '왼쪽에 붙이기', () => imgAlign('')), btn('가운데', '가운데에 놓기', () => imgAlign('c')), btn('오른쪽', '오른쪽에 붙이기', () => imgAlign('r')),
    inBtn, btn('위로', '한 줄 위로 옮기기', () => imgStep(-1)), btn('아래로', '한 줄 아래로 옮기기', () => imgStep(1)),
    btn('이미지 지우기', '메모에서 이 이미지 지우기', () => { if (!selImg) return; const x = selImg; pickImg(null); x.remove(); changed(); }));
  area.addEventListener('click', (ev) => { pickImg(ev.target.tagName === 'IMG' ? ev.target : null); });
  area.addEventListener('scroll', () => { if (selImg) place(); if (tg) tblPlace(); });
  area.addEventListener('input', () => { if (selImg) requestAnimationFrame(place); if (tg) requestAnimationFrame(tblPlace); });
  area.addEventListener('blur', () => setTimeout(() => { if (tg && (!area.isConnected || !area.contains(document.activeElement))) tblPlace(); }, 150));
  // 고른 이미지를 끌면 줄 사이로 옮긴다.
  area.addEventListener('pointerdown', (ev) => {
    const img = ev.target;
    if (img.tagName !== 'IMG' || img !== selImg || ev.button > 0) return;
    ev.preventDefault();
    const root = rootOf(img);
    const sx = ev.clientX, sy = ev.clientY;
    let moving = false, target = null;
    const caretAt = (x, y) => {
      let r = null;
      if (document.caretRangeFromPoint) r = document.caretRangeFromPoint(x, y);
      else if (document.caretPositionFromPoint) { const c = document.caretPositionFromPoint(x, y); if (c) { r = document.createRange(); r.setStart(c.offsetNode, c.offset); r.collapse(true); } }
      if (!r || !area.contains(r.startContainer) || r.startContainer === img) return null;
      const host = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentNode;
      if (host.closest('.inkblk')) return null;
      return r;
    };
    const move = (e) => {
      if (!moving && Math.hypot(e.clientX - sx, e.clientY - sy) < 8) return;
      if (img.dataset.in) {
        if (!moving) { moving = true; img.classList.add('moving'); marker = h('div', { class: 'img-marker v' }); document.body.append(marker); }
        const a0 = area.getBoundingClientRect();
        if (e.clientY < a0.top + 24) area.scrollTop -= 10; else if (e.clientY > a0.bottom - 24) area.scrollTop += 10;
        const r = caretAt(e.clientX, e.clientY);
        target = r ? { range: r } : null;
        marker.hidden = !r;
        if (r) {
          let b = r.getClientRects()[0];
          if (!b) { const n = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentNode; const nb = n.getBoundingClientRect(); b = { left: nb.left + 2, top: nb.top, height: Math.max(18, Math.min(nb.height, 28)) }; }
          marker.style.left = `${b.left - 2}px`; marker.style.top = `${b.top}px`; marker.style.height = `${Math.max(18, b.height)}px`; marker.style.width = '';
        }
        return;
      }
      if (!moving) { moving = true; img.classList.add('moving'); marker = h('div', { class: 'img-marker' }); document.body.append(marker); }
      const a = area.getBoundingClientRect();
      if (e.clientY < a.top + 24) area.scrollTop -= 10; else if (e.clientY > a.bottom - 24) area.scrollTop += 10;
      let top = img; while (top.parentNode !== root) top = top.parentNode;
      let best = null;
      for (const n of slots(root, top === img ? img : null)) {
        let r;
        if (n.nodeType === 1) r = n.getBoundingClientRect(); else { const g = document.createRange(); g.selectNodeContents(n); r = g.getBoundingClientRect(); }
        if (!r.height) continue;
        for (const [y, where] of [[r.top, 'before'], [r.bottom, 'after']]) { const d = Math.abs(e.clientY - y); if (!best || d < best.d) best = { d, y, where, n }; }
      }
      target = best;
      const rr = root.getBoundingClientRect();
      if (best) { marker.hidden = best.y < a.top || best.y > a.bottom; marker.style.left = `${rr.left + 4}px`; marker.style.width = `${rr.width - 8}px`; marker.style.top = `${best.y - 2}px`; }
    };
    const up = () => {
      area.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
      marker?.remove(); marker = null;
      img.classList.remove('moving');
      if (moving && target && target.range) { target.range.insertNode(img); area.normalize(); changed(); }
      else if (moving && target && target.n !== img) { target.where === 'before' ? target.n.before(img) : target.n.after(img); changed(); }
      if (moving) requestAnimationFrame(place);
    };
    area.setPointerCapture?.(ev.pointerId);
    area.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  });
  const tblBtn = btn('표', '표 넣기 (2×2로 시작, 표 안에서 행·열을 늘립니다)', insertTable);
  const lightTable = () => { const inT = !!cellOf(); tblBar.hidden = !inT; tblBtn.disabled = inT; tblPlace(); };
  const detailBtn = btn('아래 디테일', '지정한 글자 바로 아래 줄에 맞춰 적기. 불이 켜져 있을 때 다시 누르면 맨 왼쪽부터 적습니다.', detail);
  const bar = h('div', { class: 'ed-bar', role: 'toolbar', 'aria-label': '메모 도구' },
    SYMBOLS.map((s) => btn(s, `${s} 넣기`, () => cmd('insertText', s === '•' || s === '↳' ? `${s} ` : s))),
    h('span', { class: 'ed-gap' }),
    btn('⇥', '들여쓰기', () => cmd('insertText', '\t')),
    btn('⇤', '내어쓰기', () => {
      const s = document.getSelection();
      if (!s.rangeCount || !area.contains(s.anchorNode)) return;
      const n = s.anchorNode, o = s.anchorOffset;
      const blk = curBlock();
      if (blk && blk.style.paddingLeft && !(n.nodeType === 3 && o > 0 && n.data[o - 1] === '\t')) { blk.style.paddingLeft = ''; return; }
      if (n.nodeType === 3 && o > 0 && n.data[o - 1] === '\t') { s.modify('extend', 'backward', 'character'); document.execCommand('delete'); }
    }),
    detailBtn,
    btn('굵게', '굵게', () => cmd('bold'), 'b'),
    btn('밑줄', '밑줄', () => cmd('underline'), 'u'),
    btn('초록', '초록 글자', () => cmd('foreColor', '#1a7f37'), 'green'),
    btn('빨강', '빨강 글자', () => cmd('foreColor', '#c0362c'), 'red'),
    btn('기본', '서식 지우기', () => cmd('removeFormat')),
    h('span', { class: 'ed-gap' }),
    btn('사진', '사진 넣기', () => fileInput.click()),
    tblBtn, tblBar, imgBar,
    btn('그림', '그림 칸 넣기', () => insertBlock(`<div class="inkblk" data-ink="blk:${rid()}" contenteditable="false"></div><div><br></div>`)),
    fileInput);
  area.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Tab') return;
    ev.preventDefault();
    const cell = cellOf();
    if (!cell) { document.execCommand('insertText', false, '\t'); return; }
    // 표 안에서는 Tab으로 다음 칸, Shift+Tab으로 앞 칸. 마지막 칸에서는 새 행을 만든다.
    const cells = [...cell.closest('table').querySelectorAll('td,th')].filter((c) => c.closest('table') === cell.closest('table'));
    const i = cells.indexOf(cell) + (ev.shiftKey ? -1 : 1);
    if (i < 0) return;
    if (i >= cells.length) { tableOp('row+'); const tr = cell.parentNode.nextSibling; if (tr) caretIn(tr.cells[0]); return; }
    caretIn(cells[i]);
  });
  area.addEventListener('paste', (ev) => { ev.preventDefault(); document.execCommand('insertText', false, (ev.clipboardData || window.clipboardData).getData('text/plain')); });
  const onSel = () => { if (!area.isConnected) { if (seen) { document.removeEventListener('selectionchange', onSel); pickImg(null); tblPlace(); } return; } seen = true; lightDetail(); lightTable(); if (selImg && !selImg.isConnected) pickImg(null); };
  let seen = false;
  document.addEventListener('selectionchange', onSel);
  padTables();
  for (const im of area.querySelectorAll('img:not([data-k])')) im.dataset.k = rid();
  const el = h('div', { class: 'editor' }, bar, area);
  return {
    el, area, insertBlock,
    isEmpty: () => !area.textContent.trim() && !area.querySelector('img,.inkblk'),
    close: () => { pickImg(null); tg?.col.remove(); tg?.row.remove(); tg = null; document.removeEventListener('pointerdown', tblLater, true); },
    value: () => {
      const clone = area.cloneNode(true);
      clone.querySelectorAll('img[data-ph], img[data-qi]').forEach((i) => i.removeAttribute('src'));
      // 표 앞뒤에 커서용으로 둔 빈 줄은 저장하지 않는다.
      const blank = (n) => n && n.nodeType === 1 && n.tagName === 'DIV' && !n.textContent && !n.querySelector('img,.inkblk,table') && !n.getAttribute('style');
      if (blank(clone.lastChild) && clone.lastChild.previousSibling?.tagName === 'TABLE') clone.lastChild.remove();
      if (blank(clone.firstChild) && clone.firstChild.nextSibling?.tagName === 'TABLE') clone.firstChild.remove();
      return RICH + sanitize(clone.innerHTML);
    },
    set: (html2) => { area.innerHTML = html2; hydrate(area, urls); padTables(); },
    focus: () => area.focus(),
  };
}
