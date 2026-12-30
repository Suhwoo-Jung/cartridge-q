// 구글 드라이브 연결. 앱이 직접 만든 파일에만 접근하는 권한(drive.file)을 쓴다.
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const BASE = globalThis.__cqDriveBase || 'https://www.googleapis.com';
const API = `${BASE}/drive/v3`;
const UP = `${BASE}/upload/drive/v3`;
const FOLDER = 'CartridgeQ';

export function redirectUri() { return new URL('./', location.href).href.split('#')[0].split('?')[0]; }

export function token() {
  try {
    const t = JSON.parse(localStorage.getItem('cq_tok') || 'null');
    return t && t.exp > Date.now() + 60000 ? t.tok : null;
  } catch { return null; }
}

export function login(clientId, after) {
  const a = new Uint8Array(12); crypto.getRandomValues(a);
  const state = [...a].map((x) => x.toString(16).padStart(2, '0')).join('');
  localStorage.setItem('cq_oauth', JSON.stringify({ state, after: after || '' }));
  const p = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri(), response_type: 'token', scope: SCOPE, state,
    include_granted_scopes: 'true',
  });
  location.href = `${AUTH}?${p}`;
}

// 로그인 화면에서 돌아왔을 때 주소 뒤에 붙은 결과를 읽는다.
export function handleRedirect() {
  const hash = location.hash.slice(1);
  if (!/(^|&)(access_token|error)=/.test(hash)) return null;
  const p = new URLSearchParams(hash);
  history.replaceState(null, '', location.pathname + location.search);
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('cq_oauth') || 'null'); } catch { /* 없음 */ }
  localStorage.removeItem('cq_oauth');
  if (p.get('error')) return { error: p.get('error') };
  if (!saved || saved.state !== p.get('state')) return { error: 'state_mismatch' };
  const exp = Date.now() + Number(p.get('expires_in') || 3600) * 1000;
  localStorage.setItem('cq_tok', JSON.stringify({ tok: p.get('access_token'), exp }));
  return { ok: true, after: saved.after };
}

export function logout() { localStorage.removeItem('cq_tok'); }

async function call(url, opt = {}) {
  const tok = token();
  if (!tok) { const e = new Error('구글 로그인이 필요합니다.'); e.auth = true; throw e; }
  const r = await fetch(url, { ...opt, headers: { Authorization: `Bearer ${tok}`, ...(opt.headers || {}) } });
  if (r.status === 401) { logout(); const e = new Error('구글 로그인이 만료되었습니다.'); e.auth = true; throw e; }
  if (!r.ok) throw new Error(`드라이브 오류 ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r;
}

export async function folder() {
  const q = `name='${FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const r = await (await call(`${API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`)).json();
  if (r.files && r.files.length) return r.files[0].id;
  const c = await call(`${API}/files?fields=id`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }),
  });
  return (await c.json()).id;
}

export async function list(folderId) {
  const out = [];
  let page = '';
  do {
    const q = `'${folderId}' in parents and trashed=false`;
    const u = `${API}/files?q=${encodeURIComponent(q)}&pageSize=1000&fields=nextPageToken,files(id,name,size,md5Checksum,modifiedTime)${page ? `&pageToken=${page}` : ''}`;
    const r = await (await call(u)).json();
    out.push(...(r.files || []));
    page = r.nextPageToken || '';
  } while (page);
  return out;
}

export async function download(id) { return (await call(`${API}/files/${id}?alt=media`)).arrayBuffer(); }

// 작은 파일(기록, 사진)은 한 번에, 큰 파일(이미지 묶음)은 이어 올리기 방식으로 올린다.
export async function upload(name, blob, folderId, existingId) {
  const meta = existingId ? { name } : { name, parents: [folderId] };
  const base = existingId ? `${UP}/files/${existingId}` : `${UP}/files`;
  const method = existingId ? 'PATCH' : 'POST';
  if (blob.size < 4 * 1024 * 1024) {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
    form.append('file', blob);
    return (await call(`${base}?uploadType=multipart&fields=id,md5Checksum`, { method, body: form })).json();
  }
  const start = await call(`${base}?uploadType=resumable&fields=id,md5Checksum`, {
    method, headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/octet-stream' },
    body: JSON.stringify(meta),
  });
  const loc = start.headers.get('Location');
  if (!loc) throw new Error('드라이브가 올릴 주소를 주지 않았습니다.');
  return (await call(loc, { method: 'PUT', body: blob })).json();
}
