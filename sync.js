// 드라이브 동기화와 분류표 가져오기.
import * as st from './store.js';
import { S } from './store.js';
import * as drive from './drive.js';

const dec = (buf) => JSON.parse(new TextDecoder().decode(buf));
const jsonBlob = (o) => new Blob([JSON.stringify(o)], { type: 'application/json' });

export async function syncNow(say = () => {}) {
  say('드라이브 확인 중');
  const fid = await drive.folder();
  const files = await drive.list(fid);
  const seen = { ...(S.meta.seen || {}) };
  const mineName = `ops-${S.dev}.json`;
  let got = 0;
  for (const f of files) {
    if (!/^ops-.+\.json$/.test(f.name) || f.name === mineName || seen[f.name] === f.md5Checksum) continue;
    say('다른 기기의 기록 받는 중');
    const data = dec(await drive.download(f.id));
    got += await st.mergeOps(data.ops || []);
    seen[f.name] = f.md5Checksum;
  }
  await st.setMeta('seen', seen);

  const mine = files.find((f) => f.name === mineName);
  const sentSeq = S.meta.sentSeq || 0;
  let sent = 0;
  const own = st.ownOps();
  if (own.length && (S.seq > sentSeq || !mine)) {
    say('이 기기의 기록 보내는 중');
    const upTo = S.seq;
    await drive.upload(mineName, jsonBlob({ v: 1, dev: S.dev, label: S.meta.label || '', ops: own }), fid, mine && mine.id);
    sent = own.filter((o) => Number(o.id.slice(o.id.lastIndexOf('-') + 1)) > sentSeq).length;
    await st.setMeta('sentSeq', upTo);
  }

  // 전체 문제 목록(이미지 없음): 한 기기에서 올리면 다른 기기가 받는다.
  const idxName = 'index-UW.json';
  const idxFile = files.find((f) => f.name === idxName);
  if (S.meta.indexDirty) {
    say('문제 목록 보내는 중');
    await drive.upload(idxName, jsonBlob({ v: 1, src: 'UW', questions: st.indexQuestions('UW') }), fid, idxFile && idxFile.id);
    await st.setMeta('indexDirty', 0);
    const again = (await drive.list(fid)).find((f) => f.name === idxName);
    if (again) { seen[idxName] = again.md5Checksum; await st.setMeta('seen', seen); }
  } else if (idxFile && seen[idxName] !== idxFile.md5Checksum) {
    say('문제 목록 받는 중');
    const data = dec(await drive.download(idxFile.id));
    await st.importIndex(data.questions || [], data.src || 'UW');
    seen[idxName] = idxFile.md5Checksum;
    await st.setMeta('seen', seen);
  }

  // 메모에 붙인 사진
  const D = st.derive();
  const local = new Set(await st.blobKeys());
  const remote = new Map(files.filter((f) => /^ph-.+\.jpg$/.test(f.name)).map((f) => [f.name.slice(3, -4), f]));
  let phUp = 0, phDown = 0;
  for (const l of D.photos.values()) {
    for (const p of l) {
      if (local.has(p.id) && !remote.has(p.id)) {
        say('사진 보내는 중');
        await drive.upload(`ph-${p.id}.jpg`, new Blob([await st.getBlob(p.id)], { type: 'image/jpeg' }), fid);
        phUp++;
      } else if (!local.has(p.id) && remote.has(p.id)) {
        say('사진 받는 중');
        await st.putBlob(p.id, await drive.download(remote.get(p.id).id));
        phDown++;
      }
    }
  }

  // 하루 한 번, 그날의 전체 기록을 따로 보관한다.
  const d = new Date();
  const day = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const snap = `snap-${day}-${S.dev}.json`;
  if (S.ops.size && !files.some((f) => f.name === snap)) {
    say('오늘 날짜 백업 올리는 중');
    await drive.upload(snap, jsonBlob({ v: 1, dev: S.dev, at: Date.now(), ops: st.allOps() }), fid);
  }

  const packs = files.filter((f) => /^pack-.+\.cqp$/.test(f.name)).map((f) => ({ id: f.id, name: f.name, size: Number(f.size || 0) }));
  await st.setMeta('drivePacks', packs);
  await st.setMeta('lastSync', Date.now());
  return { sent, got, phUp, phDown, conflicts: S.conflicts.length, packs };
}

export async function downloadPacks(say = () => {}) {
  const packs = (S.meta.drivePacks || []).filter((p) => !(S.meta.packs || {})[p.name]);
  let n = 0;
  for (const p of packs) {
    n++;
    say(`이미지 묶음 ${n}/${packs.length} 받는 중`);
    const buf = await drive.download(p.id);
    await st.importPack(buf, (a, b) => say(`이미지 묶음 ${n}/${packs.length} 저장 중 (${a}/${b})`));
  }
  return packs.length;
}

function fnv(s) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x811c9dc5) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

// 스캔에서 복원한 분류표(classification.json)를 내 분류, 정오, 메모로 넣는다.
// 지난번에 넣은 것과 내용이 같은 행은 건너뛰므로, 앱에서 고친 내용은 그대로 남는다.
// 분류표에서 바뀐 행만 새로 적용한다. 제외 목록(excluded.json)도 같은 버튼으로 넣는다.
export async function importSheet(rows, src = 'UW') {
  const sets = [];
  const made = new Set();
  let ord = [...S.ent.n.values()].reduce((m, x) => Math.max(m, x.ord || 0), 0);
  let assigned = 0, memos = 0, results = 0, skipped = 0, excluded = 0, gaps = 0;
  const stale = new Set();
  for (const r of rows) {
    const key = `${src}:${r.id}`;
    const old = S.ent.q.get(key) || {};
    if (r.reason !== undefined && !r.path) {
      const sh = `x${fnv(JSON.stringify([r.id, r.reason]))}`;
      if (old.sh === sh) { skipped++; continue; }
      sets.push(['q', key, { ex: 1, exWhy: r.reason || '', sh }]);
      excluded++;
      continue;
    }
    const raw = (r.path || []).map((x) => String(x || '').trim());
    while (raw.length && !raw[raw.length - 1]) raw.pop();
    const gap = raw.some((x) => !x);
    const path = raw.filter(Boolean);
    const special = !r.special || r.special === '-' ? '' : r.special === '2' ? '1' : r.special;
    const unsure = r.undecided || (r.green_cells || []).length ? 1 : 0;
    const sh = `s${fnv(JSON.stringify([gap ? ['gap', ...raw] : path, r.memo || '', special, unsure, r.correct || '', r.location || '']))}`;
    if (old.sh === sh || (!old.sh && (old.node || old.memo))) { skipped++; continue; }
    if (gap) {
      // 윗단계가 빈 행: 목차에 넣지 않고 초안으로 둔다. 녹색(미확정)이면 불완전 분류로 표시한다.
      const set = { sh, special, unsure, loc: r.location || '', so: Number(r.row) || 0, dp: raw, node: '', inc: unsure ? 1 : 0 };
      if (r.memo && !old.memo) { set.memo = r.memo; memos++; }
      sets.push(['q', key, set]);
      if (old.node && /^ns/.test(old.node)) stale.add(old.node);
      if (r.correct === '1' || r.correct === '0') { sets.push(['a', `as-${key}`, { q: key, ok: Number(r.correct), at: 0, src: 'sheet', del: 0 }]); results++; }
      gaps++;
      continue;
    }
    let parent = '';
    path.forEach((name, d) => {
      const id = `ns${fnv(path.slice(0, d + 1).join('\u0001'))}`;
      const cur = S.ent.n.get(id);
      if (!made.has(id) && (!cur || cur.name == null)) sets.push(['n', id, { name, parent, ord: ++ord, del: 0 }]);
      made.add(id);
      parent = id;
    });
    const set = { sh, special, unsure, loc: r.location || '', so: Number(r.row) || 0 };
    if (old.dp || old.inc) { set.dp = null; set.inc = 0; }
    if (parent) { set.node = parent; assigned++; }
    if (old.node && /^ns/.test(old.node) && old.node !== parent) stale.add(old.node);
    if (r.memo) { set.memo = r.memo; memos++; }
    sets.push(['q', key, set]);
    if (r.correct === '1' || r.correct === '0') { sets.push(['a', `as-${key}`, { q: key, ok: Number(r.correct), at: 0, src: 'sheet', del: 0 }]); results++; }
  }
  for (let i = 0; i < sets.length; i += 500) await st.op(...sets.slice(i, i + 500));
  // 예전 가져오기가 빈 단계를 붙여서 만든 섹션 중 이제 비어 있는 것은 지운다.
  for (let id of stale) {
    for (;;) {
      const d = st.derive();
      const n = S.ent.n.get(id);
      if (!n || n.del || (d.byNode.get(id) || []).length || (d.kids.get(id) || []).length) break;
      await st.op(['n', id, { del: 1 }]);
      id = n.parent;
      if (!id) break;
    }
  }
  return { rows: rows.length, skipped, assigned, memos, results, excluded, gaps };
}
