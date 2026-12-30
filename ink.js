// 펜슬 표시: 문제·해설 이미지 위, 그리고 메모 안의 그림 칸에 선을 그린다.
// 선은 그림이 아니라 좌표 목록으로 저장하므로 용량이 작고 다른 기기로 동기화된다.
import * as st from './store.js';
import { S } from './store.js';

export const Tool = { mode: 'off', color: '#d63a2f', finger: false };
const live = new Set();
const undoStack = [];
const HAS_TOUCH_TYPE = typeof Touch !== 'undefined' && 'touchType' in Touch.prototype;

export function setTool(mode, color) {
  Tool.mode = mode;
  if (color) Tool.color = color;
  document.body.dataset.ink = mode === 'off' ? 'off' : 'on';
}
export const strokesOf = (id) => S.ent.k.get(id)?.d || [];

function paint(c, strokes) {
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (const s of strokes) {
    const hl = s.t === 'h';
    g.globalAlpha = hl ? 0.35 : 1;
    g.strokeStyle = s.c || '#d63a2f';
    g.lineWidth = Math.max(hl ? 8 : 1.5, c.width * (hl ? 0.022 : 0.0032));
    g.beginPath();
    for (let i = 0; i < s.p.length; i += 2) {
      const x = (s.p[i] / 10000) * c.width, y = (s.p[i + 1] / 10000) * c.height;
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();
  }
  g.globalAlpha = 1;
}

export function attachInk(host, id) {
  const c = document.createElement('canvas');
  c.className = 'ink';
  c.setAttribute('aria-hidden', 'true');
  host.append(c);
  let strokes = strokesOf(id).slice();
  let cur = null, erasing = false, before = null, touchId = null;
  const draw = () => paint(c, cur ? [...strokes, cur] : strokes);
  const fit = () => {
    const r = host.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(r.width * dpr), hh = Math.round(r.height * dpr);
    if (w && hh && (c.width !== w || c.height !== hh)) { c.width = w; c.height = hh; }
    draw();
  };
  const entry = { id, c, reload: () => { strokes = strokesOf(id).slice(); draw(); } };
  live.add(entry);
  new ResizeObserver(fit).observe(host);

  const pos = (x, y) => {
    const r = c.getBoundingClientRect();
    const f = (v) => Math.round(Math.max(0, Math.min(1, v)) * 10000);
    return [f((x - r.left) / r.width), f((y - r.top) / r.height)];
  };
  const eraseAt = (x, y) => {
    const r = c.getBoundingClientRect();
    const [px, py] = [x - r.left, y - r.top];
    const keep = strokes.filter((s) => {
      for (let i = 0; i < s.p.length; i += 2) {
        if (Math.hypot((s.p[i] / 10000) * r.width - px, (s.p[i + 1] / 10000) * r.height - py) < 14) return false;
      }
      return true;
    });
    if (keep.length !== strokes.length) { strokes = keep; draw(); }
  };
  const commit = () => {
    undoStack.push({ id, prev: before });
    if (undoStack.length > 100) undoStack.shift();
    st.op(['k', id, { d: strokes }]);
    for (const e of live) if (e !== entry && e.id === id) e.reload();
    document.dispatchEvent(new CustomEvent('cq-changed'));
  };
  const begin = (x, y) => {
    before = strokes;
    if (Tool.mode === 'erase') { erasing = true; eraseAt(x, y); return; }
    cur = { t: Tool.mode === 'hl' ? 'h' : 'p', c: Tool.mode === 'hl' ? '#f5c400' : Tool.color, p: pos(x, y) };
    draw();
  };
  const move = (x, y) => {
    if (erasing) eraseAt(x, y);
    else if (cur) { cur.p.push(...pos(x, y)); draw(); }
  };
  const end = () => {
    if (erasing) { erasing = false; if (strokes !== before) commit(); return; }
    if (!cur) return;
    if (cur.p.length === 2) cur.p.push(cur.p[0] + 8, cur.p[1] + 8);
    strokes = [...strokes, cur];
    cur = null;
    commit();
    draw();
  };

  // 아이패드: 펜슬 터치만 선으로 받고 손가락은 그대로 화면을 넘긴다.
  const wanted = (t) => Tool.mode !== 'off' && (HAS_TOUCH_TYPE ? (t.touchType === 'stylus' || Tool.finger) : Tool.finger);
  c.addEventListener('touchstart', (ev) => {
    const t = [...ev.changedTouches].find(wanted);
    if (!t || touchId !== null) return;
    ev.preventDefault();
    touchId = t.identifier;
    begin(t.clientX, t.clientY);
  }, { passive: false });
  c.addEventListener('touchmove', (ev) => {
    const t = [...ev.changedTouches].find((x) => x.identifier === touchId);
    if (!t) return;
    ev.preventDefault();
    move(t.clientX, t.clientY);
  }, { passive: false });
  const touchEnd = (ev) => {
    if ([...ev.changedTouches].some((x) => x.identifier === touchId)) { touchId = null; end(); }
  };
  c.addEventListener('touchend', touchEnd);
  c.addEventListener('touchcancel', touchEnd);
  // 컴퓨터: 마우스로 그린다.
  c.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType !== 'mouse' || Tool.mode === 'off' || ev.button !== 0) return;
    ev.preventDefault();
    c.setPointerCapture(ev.pointerId);
    begin(ev.clientX, ev.clientY);
  });
  c.addEventListener('pointermove', (ev) => { if (ev.pointerType === 'mouse' && (cur || erasing)) move(ev.clientX, ev.clientY); });
  c.addEventListener('pointerup', (ev) => { if (ev.pointerType === 'mouse') end(); });
  fit();
  return entry;
}

export async function undoInk() {
  const u = undoStack.pop();
  if (!u) return false;
  await st.op(['k', u.id, { d: u.prev }]);
  refreshInk(u.id);
  return true;
}

export function refreshInk(id) {
  for (const e of [...live]) {
    if (!e.c.isConnected) { live.delete(e); continue; }
    if (!id || e.id === id) e.reload();
  }
}
