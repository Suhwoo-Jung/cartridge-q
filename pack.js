// 이미지 묶음(.cqp) 형식: 'CQP1' + 헤더 길이(uint32 LE) + 헤더 JSON + 파일 바이트를 순서대로 이어 붙인 것.
// 헤더: { v:1, src, name, questions:[...], files:[[경로, 크기], ...] }
const MAGIC = [0x43, 0x51, 0x50, 0x31];

export function buildPack(header, parts) {
  // parts: 헤더의 files 순서와 같은 Uint8Array | Blob 목록
  const enc = new TextEncoder().encode(JSON.stringify(header));
  const head = new Uint8Array(8);
  head.set(MAGIC, 0);
  new DataView(head.buffer).setUint32(4, enc.length, true);
  return [head, enc, ...parts];
}

export function parsePack(buf) {
  const u8 = new Uint8Array(buf);
  for (let i = 0; i < 4; i++) if (u8[i] !== MAGIC[i]) throw new Error('이미지 묶음 파일이 아닙니다.');
  const n = new DataView(buf).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + n)));
  let off = 8 + n;
  const files = header.files.map(([path, size]) => {
    const f = { path, start: off, size };
    off += size;
    return f;
  });
  if (off !== u8.length) throw new Error('이미지 묶음 파일이 끝까지 받아지지 않았습니다.');
  return { header, files, slice: (f) => buf.slice(f.start, f.start + f.size) };
}

export const IMG_FIELDS = ['question', 'answer_view', 'explanation', 'question_figs', 'explanation_figs'];

export function imagePaths(q) {
  const out = [];
  for (const k of IMG_FIELDS) for (const im of q[k] || []) out.push(im.src);
  return out;
}

export function slug(s) {
  return String(s).normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'x';
}

// 문제 목록을 약 limit 바이트 단위의 묶음 계획으로 나눈다. sizeOf(경로) -> 크기
export function planPacks(src, unitName, questions, sizeOf, limit = 40 * 1024 * 1024) {
  const plans = [];
  let cur = null;
  const seen = new Set();
  for (const q of questions) {
    const paths = imagePaths(q).filter((p) => !seen.has(p));
    const bytes = paths.reduce((a, p) => a + sizeOf(p), 0);
    if (!cur || (cur.bytes + bytes > limit && cur.questions.length)) {
      cur = { questions: [], files: [], bytes: 0 };
      plans.push(cur);
    }
    cur.questions.push(q);
    for (const p of paths) { seen.add(p); cur.files.push([p, sizeOf(p)]); }
    cur.bytes += bytes;
  }
  plans.forEach((p, i) => {
    p.name = `pack-${src}-${slug(unitName)}-${String(i + 1).padStart(2, '0')}of${String(plans.length).padStart(2, '0')}.cqp`;
  });
  return plans;
}
