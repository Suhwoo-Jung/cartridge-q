// 메모 입력칸: 글자, 기호, 들여쓰기, 밑줄·색, 사진, 그림 칸을 한 공간에서 쓴다.
// 펜슬로 글 영역에 쓰면 아이패드의 손글씨 인식(Scribble)이 글자로 바꿔 넣는다.
import * as st from './store.js';
import { S } from './store.js';
import { h, memoHtml } from './ui.js';
import { attachInk } from './ink.js';

const RICH = '\u0002';
const SYMBOLS = ['↳', '•', '→', '⇒', '↑', '↓', '↔', '∴', '±', '≥', '≤', 'Δ', '※'];
const OK_TAGS = new Set(['DIV', 'P', 'BR', 'B', 'STRONG', 'I', 'EM', 'U', 'SPAN', 'FONT', 'IMG', 'UL', 'OL', 'LI']);

export const isRich = (m) => typeof m === 'string' && m.startsWith(RICH);
export function memoToHtml(m) { return !m ? '' : isRich(m) ? sanitize(m.slice(1)) : memoHtml(m); }
export function memoToText(m) {
  if (!m) return '';
  if (!isRich(m)) return m;
  const d = new DOMParser().parseFromString(m.slice(1).replace(/<(br|\/div|\/p|\/li)>/gi, '$&\n'), 'text/html');
  return d.body.textContent || '';
}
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
        if (!el.dataset.ph) { el.remove(); continue; }
        keep['data-ph'] = el.dataset.ph;
      }
      if (el.tagName === 'DIV' && el.dataset.ink) { keep['data-ink'] = el.dataset.ink; keep.class = 'inkblk'; keep.contenteditable = 'false'; }
      else if (el.classList.contains('green')) keep.class = 'green';
      const color = el.style.color || el.getAttribute('color');
      const css = [];
      if (color && /^[#a-z0-9(), .]+$/i.test(color)) css.push(`color:${color}`);
      const pad = el.tagName === 'DIV' ? el.style.paddingLeft : '';
      if (/^\d+(\.\d+)?em$/.test(pad)) css.push(`padding-left:${pad}`);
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
      insertBlock(`<img data-ph="${id}"><div><br></div>`);
    }
    ev.target.value = '';
  } });
  // 지정한 글자(또는 커서)가 시작하는 가로 위치에 맞춰, 그 줄 바로 아래에 새 줄을 만든다.
  // 커서가 있는 줄(맨 바깥 블럭)
  const curBlock = () => {
    const sel = document.getSelection();
    if (!sel.rangeCount || !area.contains(sel.anchorNode)) return null;
    let b = sel.anchorNode;
    if (b === area) b = area.childNodes[Math.max(0, sel.anchorOffset - 1)] || null;
    while (b && b.parentNode !== area) b = b.parentNode;
    return b && b.nodeType === 1 ? b : null;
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
    const cs = getComputedStyle(area);
    const box = area.getBoundingClientRect();
    const px = Math.max(0, rect.left - box.left - parseFloat(cs.paddingLeft) - parseFloat(cs.borderLeftWidth) + area.scrollLeft);
    const em = Math.round((px / parseFloat(cs.fontSize)) * 100) / 100;
    let top = r.startContainer === area ? area.childNodes[Math.max(0, r.startOffset - 1)] || null : r.startContainer;
    while (top && top.parentNode !== area) top = top.parentNode;
    const line = document.createElement('div');
    if (em > 0) line.style.paddingLeft = `${em}em`;
    line.append(document.createElement('br'));
    const isBlock = (n) => n && n.nodeType === 1 && ['DIV', 'P', 'UL', 'OL'].includes(n.tagName);
    if (!top) area.append(line);
    else if (isBlock(top)) top.after(line);
    else {
      let n = top.nextSibling;
      while (n && !isBlock(n) && !(n.nodeType === 1 && n.tagName === 'BR')) n = n.nextSibling;
      if (!n) area.append(line); else if (isBlock(n)) n.before(line); else n.after(line);
    }
    const c = document.createRange(); c.setStart(line, 0); c.collapse(true);
    sel.removeAllRanges(); sel.addRange(c); area.focus();
    line.scrollIntoView({ block: 'nearest' });
    area.dispatchEvent(new Event('input', { bubbles: true }));
    lightDetail();
  };
  const detailBtn = btn('아래 디테일', '지정한 글자 바로 아래 줄에 맞춰 적기. 불이 켜져 있을 때 다시 누르면 맨 왼쪽부터 적습니다.', detail);
  const bar = h('div', { class: 'ed-bar', role: 'toolbar', 'aria-label': '메모 도구' },
    SYMBOLS.map((s) => btn(s, `${s} 넣기`, () => cmd('insertText', s === '•' || s === '↳' ? `${s} ` : s))),
    h('span', { class: 'ed-gap' }),
    btn('⇥', '들여쓰기', () => cmd('insertText', '\t')),
    btn('⇤', '내어쓰기', () => {
      const s = document.getSelection();
      if (!s.rangeCount || !area.contains(s.anchorNode)) return;
      const n = s.anchorNode, o = s.anchorOffset;
      let blk = n; while (blk && blk.parentNode !== area) blk = blk.parentNode;
      if (blk && blk.nodeType === 1 && blk.style.paddingLeft && !(n.nodeType === 3 && o > 0 && n.data[o - 1] === '\t')) { blk.style.paddingLeft = ''; return; }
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
    btn('그림', '그림 칸 넣기', () => insertBlock(`<div class="inkblk" data-ink="blk:${rid()}" contenteditable="false"></div><div><br></div>`)),
    fileInput);
  area.addEventListener('keydown', (ev) => { if (ev.key === 'Tab') { ev.preventDefault(); document.execCommand('insertText', false, '\t'); } });
  area.addEventListener('paste', (ev) => { ev.preventDefault(); document.execCommand('insertText', false, (ev.clipboardData || window.clipboardData).getData('text/plain')); });
  const onSel = () => { if (!area.isConnected) { if (seen) document.removeEventListener('selectionchange', onSel); return; } seen = true; lightDetail(); };
  let seen = false;
  document.addEventListener('selectionchange', onSel);
  const el = h('div', { class: 'editor' }, bar, area);
  return {
    el, area,
    isEmpty: () => !area.textContent.trim() && !area.querySelector('img,.inkblk'),
    value: () => {
      const clone = area.cloneNode(true);
      clone.querySelectorAll('img[data-ph]').forEach((i) => i.removeAttribute('src'));
      return RICH + sanitize(clone.innerHTML);
    },
    set: (html2) => { area.innerHTML = html2; hydrate(area, urls); },
    focus: () => area.focus(),
  };
}
