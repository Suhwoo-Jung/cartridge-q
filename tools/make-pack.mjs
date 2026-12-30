// 사용: node make-pack.mjs <추출 폴더> <저장 폴더> <대단원 이름에 들어가는 글자> [...]
import fs from 'node:fs';
import path from 'node:path';
import { buildPack, planPacks } from '../pack.js';
const [root, out, ...units] = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(path.join(root, 'questions.json'), 'utf8'));
fs.mkdirSync(out, { recursive: true });
const norm = (u) => u.replace(/^\d+\.\s*/, '').replace(/\s*system$/i, '');
const groups = new Map();
for (const q of data.questions) { const u = norm(q.unit); if (units.length && !units.some((x) => u.includes(x))) continue; if (!groups.has(u)) groups.set(u, []); groups.get(u).push(q); }
const nat = (a, b) => String(a).localeCompare(String(b), 'ko', { numeric: true });
for (const [u, qs] of groups) {
  qs.sort((a, b) => nat(a.folder, b.folder) || a.item - b.item);
  const size = (p) => { try { return fs.statSync(path.join(root, p)).size; } catch { return 0; } };
  for (const p of planPacks('UW', u, qs, size)) {
    const files = p.files.filter(([, s]) => s > 0);
    const parts = buildPack({ v: 1, src: 'UW', name: p.name, questions: p.questions, files }, files.map(([f]) => fs.readFileSync(path.join(root, f))));
    fs.writeFileSync(path.join(out, p.name), Buffer.concat(parts.map((x) => Buffer.from(x.buffer || x, x.byteOffset || 0, x.byteLength))));
    console.log(p.name, p.questions.length, 'questions', files.length, 'files', p.files.length - files.length, 'missing');
  }
}
