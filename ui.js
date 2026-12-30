// 화면 조각을 만드는 작은 도구들.
export const $ = (s, r = document) => r.querySelector(s);

export function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'value') e.value = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    e.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return e;
}

let toastTimer;
export function toast(msg, ms = 3500) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}
export function toastOff() { $('#toast').classList.remove('on'); }

export function modal(title, body, buttons = []) {
  const root = $('#modal-root');
  const close = () => { wrap.remove(); };
  const wrap = h('div', { class: 'modal-wrap', onclick: (ev) => { if (ev.target === wrap) close(); } },
    h('div', { class: 'modal', role: 'dialog', 'aria-label': title },
      h('div', { class: 'modal-head' }, h('strong', null, title), h('button', { class: 'ghost', 'aria-label': '닫기', onclick: () => close() }, '닫기')),
      h('div', { class: 'modal-body' }, body),
      buttons.length ? h('div', { class: 'modal-foot' }, buttons) : null));
  root.append(wrap);
  return close;
}

export function ask(title, text, okLabel = '확인') {
  return new Promise((res) => {
    let closed = false;
    const fin = (v) => { if (!closed) { closed = true; close(); res(v); } };
    const close = modal(title, h('p', null, text), [
      h('button', { onclick: () => fin(false) }, '취소'),
      h('button', { class: 'primary', onclick: () => fin(true) }, okLabel),
    ]);
  });
}

export function askText(title, initial = '', placeholder = '') {
  return new Promise((res) => {
    let closed = false;
    const fin = (v) => { if (!closed) { closed = true; close(); res(v); } };
    const inp = h('input', { type: 'text', class: 'wide', value: initial, placeholder, onkeydown: (ev) => { if (ev.key === 'Enter') fin(inp.value.trim() || null); } });
    const close = modal(title, inp, [
      h('button', { onclick: () => fin(null) }, '취소'),
      h('button', { class: 'primary', onclick: () => fin(inp.value.trim() || null) }, '확인'),
    ]);
    setTimeout(() => inp.focus(), 50);
  });
}

// 여러 동작 중 하나를 고르는 목록
export function sheet(title, actions) {
  return new Promise((res) => {
    let closed = false;
    const fin = (v) => { if (!closed) { closed = true; close(); res(v); } };
    const close = modal(title, h('div', { class: 'sheet' }, actions.map((a) =>
      h('button', { class: a.danger ? 'danger' : '', onclick: () => fin(a.id) }, a.label))));
  });
}

export function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// 메모 표시: __밑줄__ 과 [초록 기울임: ...] 표기를 모양으로 보여 준다.
export function memoHtml(text) {
  return esc(text)
    .replace(/__([^_\n]+?)__/g, '<u>$1</u>')
    .replace(/\[초록 기울임: ([^\]\n]+)\]/g, '<i class="green">$1</i>');
}

export function fmtBytes(n) {
  if (!n) return '0 MB';
  return n > 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${Math.round(n / 1e6)} MB`;
}
export function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}`;
}

export async function saveFile(blob, name) {
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  const touch = navigator.maxTouchPoints > 1 && /Mac|iP(ad|hone)/.test(navigator.userAgent);
  if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 30000);
}
