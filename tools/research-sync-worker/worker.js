/**
 * research-sync-worker
 * ─────────────────────────────────────────────────────────────────────────
 * Lets a signed-in MEMBER's browser make a few specific, limited writes to
 * the Research Hub's shared data file (research_data.json in the GitHub
 * repo) without ever handing that browser a GitHub token of its own. The
 * admin still writes directly from the browser (the GitHub token they paste
 * into Drive & Access) — this Worker exists only for the writes a *member*
 * needs to make themselves: saving their own profile, recording or removing
 * their own Drive upload, and sending an access request before they're even
 * a member yet.
 *
 * ADMIN WRITES (adminRead / adminWrite): the signed-in admin's browser can save
 * Civil resources, notices, exams, 3D works and research data through this Worker
 * too, so the admin never has to paste a GitHub token anywhere. The admin proves
 * who they are with the same session token the site already gets from the Google
 * Apps Script admin login; the Worker asks that script ("adminVerify") whether the
 * token is valid before touching anything. Only the files listed in ADMIN_FILES can
 * be written, and a save that would delete more than one item of any list at once
 * is refused.
 *
 * Every call here re-fetches the file fresh from GitHub and only changes the
 * one thing the request asked for, then writes it straight back — so two
 * people saving at the same time can't stomp on each other the way sending
 * a whole stale local copy of the file can.
 * ─────────────────────────────────────────────────────────────────────────
 * Secrets (set with `wrangler secret put <NAME>` — never written to a file
 * or committed anywhere):
 *   GITHUB_TOKEN  — a fine-grained GitHub PAT with Contents: Read & write,
 *                   scoped to ONLY the shaikh800/shaikh800.github.io repo.
 *   CLIENT_KEY    — a random string the site sends on every request, so a
 *                   stranger who stumbles on this URL by itself can't use
 *                   it. It ships inside the site's own JS (anyone can read
 *                   it there), so it's a speed bump against drive-by bots,
 *                   not real security — the member-email checks below are
 *                   the actual guard against someone writing data that
 *                   isn't theirs.
 */

const GITHUB_OWNER  = 'shaikh800';
const GITHUB_REPO   = 'shaikh800.github.io';
const GITHUB_FILE   = 'research_data.json';
const GITHUB_BRANCH = 'main';
const ALLOWED_ORIGINS = ['https://mdshaikh.me', 'https://shaikh800.github.io'];
const GOOGLE_OAUTH_CLIENT_ID = '935407224568-umj6rfh1nsrjureoaih5n26s6i647ced.apps.googleusercontent.com';

function corsHeaders(origin) {
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Client-Key',
    'Vary': 'Origin',
  };
}

function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(origin) },
  });
}

async function ghFetchFile(token, file) {
  const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${file || GITHUB_FILE}?ref=${GITHUB_BRANCH}&_=${Date.now()}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `token ${token}`,
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'research-sync-worker',
    },
  });
  if (!res.ok) throw new Error('github-read-failed:' + res.status);
  const j = await res.json();
  const content = JSON.parse(decodeURIComponent(escape(atob(j.content.replace(/\n/g, '')))));
  return { content, sha: j.sha };
}

async function ghWriteFile(token, data, sha, file, message) {
  const url = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${file || GITHUB_FILE}`;
  const body = {
    message: message || ('Research hub sync: ' + new Date().toISOString()),
    content: btoa(unescape(encodeURIComponent(JSON.stringify(data, null, 2)))),
    sha,
    branch: GITHUB_BRANCH,
  };
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `token ${token}`,
      Accept: 'application/vnd.github.v3+json',
      'Content-Type': 'application/json',
      'User-Agent': 'research-sync-worker',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('github-write-failed:' + res.status);
  return res.json();
}

function isMember(data, email) {
  email = (email || '').toLowerCase();
  return (data.members || []).some((m) => (m.email || '').toLowerCase() === email);
}

// A roster entry alone is not Research access.  Upload-only accounts may
// submit through Team Uploads, but cannot browse the private Research hub;
// members with viewing switched off cannot enter until an admin restores it.
function canAccessResearch(data, email) {
  email = (email || '').toLowerCase();
  return (data.members || []).some((member) =>
    String(member.email || '').toLowerCase() === email &&
    member.view !== false && !member.uploadOnly
  );
}

function validEmail(e) {
  return typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

// ── Gemini tracker: narrowly-scoped co-manager access ──────────────────────
// A co-manager is deliberately *not* a Research/Drive admin. Their Google
// account is checked by Google before they can change only Gemini payments and
// the subscription cycle. This prevents an email typed into the public gate
// from becoming an authority credential.
function geminiSnapshot(data) {
  return {
    geminiPayments: data.geminiPayments || {},
    geminiCycleStart: typeof data.geminiCycleStart === 'string' ? data.geminiCycleStart : '',
    geminiCycleEnd: typeof data.geminiCycleEnd === 'string' ? data.geminiCycleEnd : '',
    geminiMonthlyFee: Number(data.geminiMonthlyFee) || 0,
    geminiManagers: Array.isArray(data.geminiManagers) ? data.geminiManagers : [],
    geminiRoster: Array.isArray(data.geminiRoster) ? data.geminiRoster : [],
    updated: data.updated || new Date().toISOString(),
  };
}

function isGeminiManager(data, email) {
  email = String(email || '').toLowerCase();
  return (data.geminiManagers || []).some((manager) => String(manager || '').toLowerCase() === email);
}

async function googleEmailForToken(token) {
  if (!token || typeof token !== 'string') return '';
  // Google Identity Services returns an ID credential (a JWT), whereas the
  // Drive uploader uses an OAuth access token. Support both, but validate the
  // ID token audience before trusting its email.
  if (token.split('.').length === 3) {
    const res = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token));
    const data = await res.json().catch(() => ({}));
    const verified = data.email_verified === true || data.email_verified === 'true';
    return res.ok && data.aud === GOOGLE_OAUTH_CLIENT_ID && verified && validEmail(data.email) ? data.email.toLowerCase() : '';
  }
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json().catch(() => ({}));
  return res.ok && data.email_verified && validEmail(data.email) ? data.email.toLowerCase() : '';
}

function approvedGeminiMember(data, email) {
  email = String(email || '').toLowerCase();
  return (data.members || []).some((member) =>
    String(member.email || '').toLowerCase() === email && member.view !== false && !member.uploadOnly
  );
}

function normalizeGeminiState(state, source) {
  const fallback = geminiSnapshot(source);
  const clean = (state && typeof state === 'object') ? state : fallback;
  if (!clean.geminiPayments || typeof clean.geminiPayments !== 'object') clean.geminiPayments = fallback.geminiPayments;
  if (!Array.isArray(clean.geminiRoster)) clean.geminiRoster = fallback.geminiRoster;
  if (!Array.isArray(clean.geminiManagers)) clean.geminiManagers = fallback.geminiManagers;
  if (typeof clean.geminiCycleStart !== 'string') clean.geminiCycleStart = fallback.geminiCycleStart;
  if (typeof clean.geminiCycleEnd !== 'string') clean.geminiCycleEnd = fallback.geminiCycleEnd;
  clean.geminiMonthlyFee = Number(clean.geminiMonthlyFee) || 0;
  clean.updated = clean.updated || fallback.updated || new Date().toISOString();
  return clean;
}

function geminiParticipantKeys(data, state) {
  const roster = new Map((state.geminiRoster || []).filter((entry) => entry && entry.key).map((entry) => [String(entry.key), entry]));
  const keys = new Set();
  (data.members || []).forEach((member) => {
    const key = String(member.email || '').toLowerCase();
    const entry = roster.get(key);
    if (key && !member.uploadOnly && !(entry && entry.hidden)) keys.add(key);
  });
  (state.geminiRoster || []).forEach((entry) => {
    if (entry && entry.type === 'record' && entry.key && !entry.archived) keys.add(String(entry.key));
  });
  return keys;
}

function rosterEntry(state, key) {
  return (state.geminiRoster || []).find((entry) => entry && String(entry.key) === String(key));
}

async function loadGeminiState(env, latest) {
  const stored = await env.DRIVE_SYNC_STATE.get('gemini:live-state', 'json');
  const state = stored && stored.updated
    ? normalizeGeminiState(stored, latest.content)
    : geminiSnapshot(latest.content);
  if (!(stored && stored.updated)) await env.DRIVE_SYNC_STATE.put('gemini:live-state', JSON.stringify(state));

  // The first secure read migrates legacy Gemini fields out of the public
  // GitHub Pages JSON file and into KV. KV is written first, so a failed
  // cleanup can never lose payment history; later reads retry the cleanup.
  const legacyKeys = ['geminiPayments', 'geminiCycleStart', 'geminiCycleEnd', 'geminiMonthlyFee', 'geminiRoster'];
  if (legacyKeys.some((key) => Object.prototype.hasOwnProperty.call(latest.content, key))) {
    const publicData = { ...latest.content };
    legacyKeys.forEach((key) => { delete publicData[key]; });
    publicData.updated = new Date().toISOString();
    try {
      await ghWriteFile(env.GITHUB_TOKEN, publicData, latest.sha, GITHUB_FILE, 'Move Gemini data into protected state');
    } catch (error) {
      // The already-written KV state is authoritative; retry cleanup next time
      // only if the Worker is redeployed before this request finishes.
      console.error('Gemini public-data cleanup failed:', error && error.message);
    }
  }
  return state;
}

async function handleGemini(action, payload, env, origin) {
  if (!env.DRIVE_SYNC_STATE) return json({ ok: false, error: 'live-state-not-configured' }, 503, origin);
  const latest = await ghFetchFile(env.GITHUB_TOKEN, GITHUB_FILE);
  const adminTokens = Array.isArray(payload.adminTokens) ? payload.adminTokens.filter(Boolean) : [];
  const isPrimaryAdmin = adminTokens.length ? await verifyAdmin(env, adminTokens) : false;
  const googleEmail = isPrimaryAdmin ? '' : await googleEmailForToken(payload.googleToken);
  const canView = isPrimaryAdmin || approvedGeminiMember(latest.content, googleEmail);
  const canManage = isPrimaryAdmin || isGeminiManager(latest.content, googleEmail);
  if (!canView) {
    return json({ ok: false, error: 'not-approved-gemini-member' }, 403, origin);
  }

  let state = await loadGeminiState(env, latest);
  if (action === 'geminiRead') return json({ ok: true, data: state }, 200, origin);
  if (!canManage) return json({ ok: false, error: 'not-gemini-manager' }, 403, origin);

  const kind = String(payload.kind || '');
  if (kind === 'setPayment') {
    const participantKey = String(payload.participantKey || '').toLowerCase();
    const month = String(payload.month || '');
    const amount = Number(payload.amount);
    if (!geminiParticipantKeys(latest.content, state).has(participantKey) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !Number.isFinite(amount) || amount < 0 || amount > 1000000) {
      return json({ ok: false, error: 'bad-gemini-payment' }, 400, origin);
    }
    state.geminiPayments[participantKey] = state.geminiPayments[participantKey] || {};
    state.geminiPayments[participantKey][month] = amount;
  } else if (kind === 'setCycle') {
    const start = String(payload.start || '');
    const end = String(payload.end || '');
    const fee = Number(payload.fee) || 0;
    const monthOk = (value) => !value || /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
    if (!monthOk(start) || !monthOk(end) || !!start !== !!end || (start && start > end) || fee < 0 || fee > 1000000) {
      return json({ ok: false, error: 'bad-gemini-cycle' }, 400, origin);
    }
    state.geminiCycleStart = start;
    state.geminiCycleEnd = end;
    state.geminiMonthlyFee = fee;
  } else if (kind === 'addParticipant') {
    const key = String(payload.participantKey || '');
    const name = String(payload.name || '').trim().slice(0, 80);
    if (!/^record_[a-z0-9]{6,32}$/i.test(key) || !name || rosterEntry(state, key)) return json({ ok: false, error: 'bad-gemini-participant' }, 400, origin);
    state.geminiRoster.push({ key, type: 'record', name, createdAt: new Date().toISOString() });
  } else if (kind === 'renameParticipant') {
    const key = String(payload.participantKey || '').toLowerCase();
    const name = String(payload.name || '').trim().slice(0, 80);
    if (!name || !geminiParticipantKeys(latest.content, state).has(key)) return json({ ok: false, error: 'bad-gemini-participant' }, 400, origin);
    let entry = rosterEntry(state, key);
    if (entry && entry.type === 'record') entry.name = name;
    else if (entry) { entry.name = name; entry.hidden = false; }
    else state.geminiRoster.push({ key, type: 'team', name, hidden: false });
  } else if (kind === 'removeParticipant') {
    const key = String(payload.participantKey || '').toLowerCase();
    const entry = rosterEntry(state, key);
    if (!geminiParticipantKeys(latest.content, state).has(key)) return json({ ok: false, error: 'bad-gemini-participant' }, 400, origin);
    if (entry && entry.type === 'record') entry.archived = true;
    else if (entry) entry.hidden = true;
    else state.geminiRoster.push({ key, type: 'team', hidden: true });
  } else {
    return json({ ok: false, error: 'unknown-gemini-action' }, 400, origin);
  }

  state.updated = new Date().toISOString();
  await env.DRIVE_SYNC_STATE.put('gemini:live-state', JSON.stringify(state));
  return json({ ok: true, data: state }, 200, origin);
}

async function handleResearchVerify(payload, env, origin) {
  const latest = await ghFetchFile(env.GITHUB_TOKEN, GITHUB_FILE);
  const email = await googleEmailForToken(payload.googleToken);
  if (!canAccessResearch(latest.content, email)) return json({ ok: false, error: 'not-approved-research-member' }, 403, origin);
  return json({ ok: true, email }, 200, origin);
}

// Research Files are listed through this Worker, not the visitor's Drive OAuth
// grant. The service account is shared only with the Research root folder and
// every request must carry a Google identity token for an approved member.
async function isApprovedResearchMember(payload, env) {
  const latest = await ghFetchFile(env.GITHUB_TOKEN, GITHUB_FILE);
  const adminTokens = Array.isArray(payload.adminTokens) ? payload.adminTokens.filter(Boolean) : [];
  if (adminTokens.length && await verifyAdmin(env, adminTokens)) return { admin: true, email: '' };
  const email = await googleEmailForToken(payload.googleToken);
  const member = (latest.content.members || []).find((entry) => String(entry.email || '').toLowerCase() === email);
  if (!member || member.view === false || member.uploadOnly) throw new Error('not-approved-research-member');
  return { admin: false, email, canDownload: member.download !== false };
}
async function isResearchDescendant(env, folderId) {
  const rootId = String(env.RESEARCH_DRIVE_ROOT_FOLDER_ID || '');
  let current = String(folderId || rootId);
  if (!rootId || !current) return false;
  for (let hops = 0; hops < 20; hops += 1) {
    if (current === rootId) return true;
    const meta = await driveRequest(env, 'GET', `/files/${encodeURIComponent(current)}?fields=parents`);
    current = (meta.parents || [])[0] || '';
    if (!current) return false;
  }
  return false;
}
async function handleResearchDriveList(payload, env, origin) {
  await isApprovedResearchMember(payload, env);
  const rootId = String(env.RESEARCH_DRIVE_ROOT_FOLDER_ID || '');
  if (!rootId) return json({ ok: false, error: 'research-drive-not-configured' }, 503, origin);
  const folderId = String(payload.folderId || rootId);
  if (!(await isResearchDescendant(env, folderId))) return json({ ok: false, error: 'research-folder-not-allowed' }, 403, origin);
  const query = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
  const fields = encodeURIComponent('files(id,name,mimeType,modifiedTime,size)');
  const data = await driveRequest(env, 'GET', `/files?q=${query}&fields=${fields}&orderBy=folder,name&pageSize=200`);
  return json({ ok: true, rootId, folderId, files: data.files || [] }, 200, origin);
}
async function handleResearchDriveFile(payload, env, origin) {
  const access = await isApprovedResearchMember(payload, env);
  const rootId = String(env.RESEARCH_DRIVE_ROOT_FOLDER_ID || '');
  if (!rootId) return json({ ok: false, error: 'research-drive-not-configured' }, 503, origin);
  const fileId = String(payload.fileId || '');
  if (!fileId || !(await isResearchDescendant(env, fileId))) return json({ ok: false, error: 'research-file-not-allowed' }, 403, origin);
  if (payload.download && !access.admin && !access.canDownload) return json({ ok: false, error: 'research-download-not-allowed' }, 403, origin);
  const meta = await driveRequest(env, 'GET', `/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType`);
  if (meta.mimeType === 'application/vnd.google-apps.folder') return json({ ok: false, error: 'research-file-is-folder' }, 400, origin);
  const token = await getDriveAccessToken(env);
  const upstream = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, { headers: { Authorization: `Bearer ${token}` } });
  if (!upstream.ok) return json({ ok: false, error: 'research-file-unavailable' }, upstream.status, origin);
  return new Response(upstream.body, {
    status: 200,
    headers: { ...corsHeaders(origin), 'Content-Type': meta.mimeType || upstream.headers.get('Content-Type') || 'application/octet-stream', 'Cache-Control': 'private, no-store' },
  });
}
async function handleResearchDriveSetup(payload, env, origin) {
  if (!(await verifyAdmin(env, payload.adminTokens))) return json({ ok: false, error: 'not-admin' }, 401, origin);
  const serviceAccountEmail = String(env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  if (!serviceAccountEmail) return json({ ok: false, error: 'service-account-not-configured' }, 503, origin);
  return json({ ok: true, serviceAccountEmail }, 200, origin);
}

function applyAction(data, action, payload) {
  data.members = data.members || [];
  data.uploads = data.uploads || [];
  data.pendingRequests = data.pendingRequests || [];

  switch (action) {
    case 'updateProfile': {
      const email = (payload.email || '').toLowerCase();
      if (!isMember(data, email)) throw new Error('not-a-member');
      const name = (payload.name || '').toString().trim().slice(0, 80);
      if (!name) throw new Error('missing-name');
      const whatsapp = (payload.whatsapp || '').toString().trim().slice(0, 40);
      const photo = typeof payload.photo === 'string' ? payload.photo.slice(0, 200000) : undefined;
      const m = data.members.find((x) => (x.email || '').toLowerCase() === email);
      m.name = name;
      m.whatsapp = whatsapp;
      m.initials = name.slice(0, 2).toUpperCase();
      if (photo) m.photo = photo;
      return data;
    }
    case 'addUpload': {
      const email = (payload.uploaderEmail || '').toLowerCase();
      if (!isMember(data, email)) throw new Error('not-a-member');
      if (!payload.id || !payload.title || !payload.link) throw new Error('missing-fields');
      data.uploads = data.uploads.filter((u) => u.id !== payload.id); // no dupes on a retry
      data.uploads.unshift({
        id: String(payload.id).slice(0, 100),
        title: String(payload.title).slice(0, 200),
        category: String(payload.category || 'Other').slice(0, 60),
        visibility: payload.visibility === 'public' ? 'public' : 'private',
        uploaderName: String(payload.uploaderName || '').slice(0, 100),
        uploaderEmail: email,
        link: String(payload.link).slice(0, 300),
        date: payload.date || new Date().toISOString(),
      });
      return data;
    }
    case 'removeUpload': {
      const email = (payload.email || '').toLowerCase();
      if (!isMember(data, email)) throw new Error('not-a-member');
      const upload = data.uploads.find((u) => u.id === payload.id);
      if (!upload) return data; // already gone -- nothing to do
      const me = data.members.find((m) => (m.email || '').toLowerCase() === email);
      const isOwner = (upload.uploaderEmail || '').toLowerCase() === email;
      const isAdmin = me && me.role === 'admin';
      if (!isOwner && !isAdmin) throw new Error('not-owner');
      data.uploads = data.uploads.filter((u) => u.id !== payload.id);
      return data;
    }
    case 'addPendingRequest': {
      const email = (payload.email || '').toLowerCase();
      if (!validEmail(email)) throw new Error('bad-email');
      if (isMember(data, email)) throw new Error('already-a-member');
      const name = String(payload.name || email.split('@')[0]).slice(0, 80);
      const existing = data.pendingRequests.find((r) => r.email === email);
      if (existing) { existing.name = name; existing.requestedAt = new Date().toISOString(); }
      else data.pendingRequests.push({ email, name, requestedAt: new Date().toISOString() });
      return data;
    }
    default:
      throw new Error('unknown-action');
  }
}

// ── ADMIN WRITES ───────────────────────────────────────────────────────────
// Files the admin may read/write here, and the shape each must keep.
const ADMIN_FILES = {
  'civil_data.json':    { semesters: 'object', notices: 'array', exams: 'array' },
  'modeling_data.json': { works: 'array' },
  'research_data.json': {},
};

async function verifyAdmin(env, tokens) {
  if (!env.GAS_URL) throw new Error('gas-not-configured');
  const list = (Array.isArray(tokens) ? tokens : []).filter((t) => typeof t === 'string' && t).slice(0, 3);
  for (const t of list) {
    try {
      const res = await fetch(env.GAS_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ action: 'adminVerify', token: t }),
        redirect: 'follow',
      });
      const j = await res.json();
      if (j && j.status === 'success' && j.valid === true) return true;
    } catch (e) { /* try the next token */ }
  }
  return false;
}

function checkShape(file, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('bad-data');
  const shape = ADMIN_FILES[file];
  Object.keys(shape).forEach((k) => {
    const want = shape[k];
    const v = data[k];
    const okType = want === 'array' ? Array.isArray(v) : (v && typeof v === 'object' && !Array.isArray(v));
    if (!okType) throw new Error('bad-data');
  });
}

// Item count per top-level key (a list = its length, an object of lists = all items in it).
function countItems(d) {
  const out = {};
  Object.keys(d || {}).forEach((k) => {
    const v = d[k];
    if (Array.isArray(v)) out[k] = v.length;
    else if (v && typeof v === 'object') {
      let n = 0, any = false;
      Object.values(v).forEach((x) => { if (Array.isArray(x)) { n += x.length; any = true; } });
      if (any) out[k] = n;
    }
  });
  return out;
}

async function handleAdmin(action, payload, env, origin) {
  const file = payload.file;
  if (!ADMIN_FILES[file]) return json({ ok: false, error: 'bad-file' }, 400, origin);
  if (!(await verifyAdmin(env, payload.adminTokens))) return json({ ok: false, error: 'not-admin' }, 401, origin);

  const latest = await ghFetchFile(env.GITHUB_TOKEN, file);

  if (action === 'adminRead') return json({ ok: true, data: latest.content, sha: latest.sha }, 200, origin);

  // adminWrite
  const data = payload.data;
  checkShape(file, data);
  if (payload.sha && payload.sha !== latest.sha) return json({ ok: false, error: 'conflict' }, 409, origin);

  const before = countItems(latest.content), after = countItems(data);
  const allow = Array.isArray(payload.allowShrink) ? payload.allowShrink : [];
  for (const k of Object.keys(before)) {
    if (allow.indexOf(k) === -1 && before[k] - (after[k] || 0) > 1) {
      return json({ ok: false, error: 'blocked', message: `Blocked: this save would remove ${before[k] - (after[k] || 0)} ${k} item(s) at once. Nothing was written.` }, 400, origin);
    }
  }
  data.updated = new Date().toISOString();
  const message = String(payload.message || 'Update data').slice(0, 100);
  await ghWriteFile(env.GITHUB_TOKEN, data, latest.sha, file, message);
  return json({ ok: true }, 200, origin);
}

// ── Semester Resources: 24/7 Google Drive mirror ───────────────────────────
// The service account is granted Editor only on DRIVE_ROOT_FOLDER_ID, never on
// the owner's full Drive. State is stored in the DRIVE_SYNC_STATE KV binding.
let driveAccessToken = null;
let driveAccessTokenExpiry = 0;
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_SYNC_SCAN_STATE_KEY_ = 'semester-resources-scan-v1';
const DRIVE_SYNC_PUBLIC_QUEUE_KEY_ = 'semester-resources-public-queue-v1';
const DRIVE_SYNC_SCAN_PAGES_PER_RUN_ = 12;
const DRIVE_SYNC_PUBLIC_FILES_PER_RUN_ = 5;
const DRIVE_SYNC_SEMESTER4_ENTRIES_PER_RUN_ = 10;
const DRIVE_PUBLIC_ACTION_BATCH_SIZE_ = 10;

function b64url(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return btoa(unescape(encodeURIComponent(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function b64urlBytes(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function pemBytes(pem) {
  const b64 = String(pem || '').replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s/g, '');
  const raw = atob(b64);
  return Uint8Array.from(raw, c => c.charCodeAt(0)).buffer;
}
async function getDriveAccessToken(env) {
  if (driveAccessToken && Date.now() < driveAccessTokenExpiry) return driveAccessToken;
  if (!env.GOOGLE_SERVICE_ACCOUNT_EMAIL || !env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || (!env.DRIVE_ROOT_FOLDER_ID && !env.RESEARCH_DRIVE_ROOT_FOLDER_ID)) throw new Error('drive-not-configured');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({ iss: env.GOOGLE_SERVICE_ACCOUNT_EMAIL, scope: DRIVE_SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3500 })}`;
  const key = await crypto.subtle.importKey('pkcs8', pemBytes(env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const jwt = `${unsigned}.${b64urlBytes(new Uint8Array(sig))}`;
  const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }) });
  const body = await res.json();
  if (!res.ok || !body.access_token) throw new Error('drive-auth-failed');
  driveAccessToken = body.access_token;
  driveAccessTokenExpiry = Date.now() + ((body.expires_in || 3600) - 60) * 1000;
  return driveAccessToken;
}
async function driveRequest(env, method, path, body) {
  const token = await getDriveAccessToken(env);
  const res = await fetch(`https://www.googleapis.com/drive/v3${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data && data.error && data.error.message) || `drive-${res.status}`);
  return data;
}
async function driveDownload(env, id) {
  const token = await getDriveAccessToken(env);
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`drive-download-${res.status}`);
  return res;
}
function cleanSegments(folder, semester) {
  const parts = String(folder || '').split('/').map(s => s.trim()).filter(Boolean);
  while (parts.length && (/^my\s*drive$/i.test(parts[0]) || /^semester\s*resources$/i.test(parts[0]) || /^semester\s*\d+$/i.test(parts[0]))) parts.shift();
  return parts.length ? parts : ['General'];
}
async function findFolder(env, parentId, name) {
  const q = `name='${String(name).replace(/'/g, "\\'")}' and mimeType='${DRIVE_FOLDER_MIME}' and '${parentId}' in parents and trashed=false`;
  const data = await driveRequest(env, 'GET', `/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=10`);
  return data.files && data.files[0];
}
async function ensureResourceFolder(env, semester, folder, cache = new Map()) {
  let parent = env.DRIVE_ROOT_FOLDER_ID;
  if (!parent) throw new Error('drive-root-not-configured');
  for (const name of [`Semester ${semester}`, ...cleanSegments(folder, semester)]) {
    const cacheKey = `${parent}:${name}`;
    let child = cache.get(cacheKey);
    if (!child) child = await findFolder(env, parent, name);
    if (!child) child = await driveRequest(env, 'POST', '/files', { name, mimeType: DRIVE_FOLDER_MIME, parents: [parent] });
    cache.set(cacheKey, child);
    parent = child.id;
  }
  return parent;
}
async function ensureSemesterRoot(env, semester) {
  if (!env.DRIVE_ROOT_FOLDER_ID) throw new Error('drive-root-not-configured');
  const name = `Semester ${semester}`;
  let folder = await findFolder(env, env.DRIVE_ROOT_FOLDER_ID, name);
  if (!folder) folder = await driveRequest(env, 'POST', '/files', { name, mimeType: DRIVE_FOLDER_MIME, parents: [env.DRIVE_ROOT_FOLDER_ID] });
  return folder.id;
}
function driveId(item) {
  if (item && item.driveFileId) return item.driveFileId;
  const m = String(item && item.src || '').match(/\/file\/d\/([\w-]+)/);
  return m ? m[1] : '';
}
async function moveDriveFile(env, id, parentId) {
  const meta = await driveRequest(env, 'GET', `/files/${encodeURIComponent(id)}?fields=parents`);
  if ((meta.parents || []).includes(parentId)) return meta;
  const removeParents = (meta.parents || []).join(',');
  const q = `addParents=${encodeURIComponent(parentId)}${removeParents ? `&removeParents=${encodeURIComponent(removeParents)}` : ''}&fields=id,parents`;
  return driveRequest(env, 'PATCH', `/files/${encodeURIComponent(id)}?${q}`, {});
}
async function makeDriveFilePublic(env, id) {
  const meta = await driveRequest(env, 'GET', `/files/${encodeURIComponent(id)}?fields=permissions(id,type,role)`);
  const anyone = (meta.permissions || []).find(permission => permission.type === 'anyone');
  if (anyone && anyone.role === 'reader') return false;
  if (anyone) {
    await driveRequest(env, 'PATCH', `/files/${encodeURIComponent(id)}/permissions/${encodeURIComponent(anyone.id)}`, { role: 'reader', allowFileDiscovery: false });
  } else {
    await driveRequest(env, 'POST', `/files/${encodeURIComponent(id)}/permissions?sendNotificationEmail=false`, { type: 'anyone', role: 'reader', allowFileDiscovery: false });
  }
  return true;
}
async function publishCivilResources(env, data, cursor = 0) {
  // Shortcut-mirrored Semester 4 files retain the public source file's URL.
  // A shortcut cannot independently change the source file permission, so do
  // not waste requests (or report a misleading permission failure) on it.
  const skippedShortcuts = Object.values(data.semesters || {}).flat().filter(entry => entry.driveSourceFileId).length;
  const allResources = Object.values(data.semesters || {}).flat()
    .filter(entry => !entry.driveSourceFileId)
    .map(entry => ({ entry, id: driveId(entry) })).filter(hit => hit.id);
  const start = Math.max(0, Math.min(allResources.length, Number(cursor) || 0));
  const resources = allResources.slice(start, start + DRIVE_PUBLIC_ACTION_BATCH_SIZE_);
  const nextCursor = start + resources.length < allResources.length ? start + resources.length : null;
  const report = {
    total: allResources.length, processed: resources.length, nextCursor, skippedShortcuts,
    published: 0, alreadyPublic: 0, failed: 0, failures: [],
  };
  for (const { entry, id } of resources) {
    try {
      if (await makeDriveFilePublic(env, id)) report.published++;
      else report.alreadyPublic++;
    } catch (error) {
      report.failed++;
      report.failures.push({ id, title: entry.title || id, error: (error && error.message) || 'drive-access-failed' });
    }
  }
  return report;
}
async function handleDriveAction(action, payload, env, origin) {
  if (!(await verifyAdmin(env, payload.adminTokens))) return json({ ok: false, error: 'not-admin' }, 401, origin);
  if (!env.DRIVE_SYNC_STATE) return json({ ok: false, error: 'drive-state-not-configured' }, 503, origin);
  if (action === 'driveSyncNow') {
    const data = await syncDriveMirror(env);
    return json({ ok: true, data }, 200, origin);
  }
  const latest = await ghFetchFile(env.GITHUB_TOKEN, 'civil_data.json');
  const data = latest.content;
  data.semesters = data.semesters || {};
  if (action === 'driveMakeCivilPublic') {
    const report = await publishCivilResources(env, data, payload.cursor);
    return json({ ok: true, report }, 200, origin);
  }
  if (action === 'driveBootstrap') {
    const folderCache = new Map();
    for (let semester = 1; semester <= 8; semester++) {
      const list = data.semesters[String(semester)] || [];
      for (const entry of list) {
        const id = driveId(entry);
        if (!id) continue;
        const folderId = await ensureResourceFolder(env, semester, entry.folder, folderCache);
        await moveDriveFile(env, id, folderId);
        entry.driveFileId = id; entry.driveFolderId = folderId; entry.driveManaged = true;
        entry.folder = `Semester ${semester}/${cleanSegments(entry.folder, semester).join('/')}`;
      }
    }
    data.updated = new Date().toISOString();
    await ghWriteFile(env.GITHUB_TOKEN, data, latest.sha, 'civil_data.json', 'Organize Semester Resources in Drive');
    await env.DRIVE_SYNC_STATE.put('semester-resources-active', 'true');
    return json({ ok: true, data }, 200, origin);
  }
  const sem = String(payload.semester || '');
  const items = data.semesters[sem] || [];
  const deleteIds = action === 'driveDelete' ? [payload.id] : (action === 'driveDeleteBatch' ? payload.ids : null);
  if (deleteIds) {
    if (!Array.isArray(deleteIds) || !deleteIds.length) return json({ ok: false, error: 'resource-not-found' }, 404, origin);
    const selected = items.filter(item => deleteIds.includes(item.id));
    if (selected.length !== deleteIds.length) return json({ ok: false, error: 'resource-not-found' }, 404, origin);
    for (const entry of selected) {
      const id = driveId(entry);
      if (!id) return json({ ok: false, error: 'not-a-drive-resource' }, 400, origin);
      await driveRequest(env, 'PATCH', `/files/${encodeURIComponent(id)}`, { trashed: true });
    }
    const selectedIds = new Set(deleteIds);
    data.semesters[sem] = items.filter(item => !selectedIds.has(item.id));
  } else if (action === 'driveMove') {
    const item = items.find(x => x.id === payload.id);
    if (!item) return json({ ok: false, error: 'resource-not-found' }, 404, origin);
    const id = driveId(item);
    if (!id) return json({ ok: false, error: 'not-a-drive-resource' }, 400, origin);
    const targetSem = String(payload.targetSemester || sem);
    if (!/^[1-8]$/.test(targetSem)) return json({ ok: false, error: 'bad-semester' }, 400, origin);
    const targetFolder = cleanSegments(payload.targetFolder, targetSem).join('/');
    const folderId = await ensureResourceFolder(env, targetSem, targetFolder);
    await moveDriveFile(env, id, folderId);
    data.semesters[sem] = items.filter(x => x.id !== item.id);
    const moved = { ...item, driveFileId: id, driveFolderId: folderId, driveManaged: true, folder: `Semester ${targetSem}/${targetFolder}` };
    (data.semesters[targetSem] ||= []).push(moved);
  } else return json({ ok: false, error: 'unknown-drive-action' }, 400, origin);
  data.updated = new Date().toISOString();
  await ghWriteFile(env.GITHUB_TOKEN, data, latest.sha, 'civil_data.json', `Sync Semester Resources: ${action}`);
  return json({ ok: true, data }, 200, origin);
}

async function listDriveChildren(env, parentId, pageToken = '') {
  const q = `'${parentId}' in parents and trashed=false`;
  const data = await driveRequest(env, 'GET', `/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(id,name,mimeType,parents,appProperties,shortcutDetails(targetId,targetMimeType))&orderBy=name&pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`);
  return { files: data.files || [], nextPageToken: data.nextPageToken || '' };
}

const DRIVE_SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
function isCivilImageMime(mime) {
  return /^image\/(avif|bmp|gif|jpe?g|png|svg\+xml|webp|x-icon)$/i.test(String(mime || '').trim());
}
function driveQueryValue(value) { return String(value || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }
async function cleanupStaleSemester4SourceShortcuts(env, semester4Id, shouldStart) {
  const sourceRoot = String(env.SEMESTER_4_SOURCE_FOLDER_ID || '').trim();
  const stateKey = 'semester4-stale-shortcut-cleanup-v1';
  let state;
  try { state = JSON.parse(await env.DRIVE_SYNC_STATE.get(stateKey) || 'null'); } catch (_) { state = null; }
  if (!state || state.sourceRoot !== sourceRoot || state.targetRoot !== semester4Id) {
    if (!shouldStart) return null;
    state = { sourceRoot, targetRoot: semester4Id, queue: [{ parentId: semester4Id, offset: 0, pageToken: '' }] };
  }
  if (!state.queue.length) return { scanned: 0, trashed: 0, pendingFolders: 0, finished: true };

  const current = state.queue[0];
  const page = await listDriveChildren(env, current.parentId, current.pageToken || '');
  const start = Math.max(0, Number(current.offset) || 0);
  let scanned = 0;
  let trashed = 0;
  let index = start;
  for (; index < page.files.length && scanned < 100; index++) {
    const file = page.files[index];
    const properties = file.appProperties || {};
    const isStaleWorkerShortcut = file.mimeType === DRIVE_SHORTCUT_MIME &&
      properties.semester4SourceFileId &&
      properties.semester4SourceRoot &&
      properties.semester4SourceRoot !== sourceRoot;
    if (isStaleWorkerShortcut) {
      if (trashed >= 5) break;
      await driveRequest(env, 'PATCH', `/files/${encodeURIComponent(file.id)}`, { trashed: true });
      trashed++;
    }
    if (file.mimeType === DRIVE_FOLDER_MIME) {
      state.queue.push({ parentId: file.id, offset: 0, pageToken: '' });
    }
    scanned++;
  }
  current.offset = index;
  if (current.offset >= page.files.length) {
    if (page.nextPageToken) {
      current.pageToken = page.nextPageToken;
      current.offset = 0;
    } else {
      state.queue.shift();
    }
  }
  await env.DRIVE_SYNC_STATE.put(stateKey, JSON.stringify(state));
  return {
    scanned,
    trashed,
    pendingFolders: state.queue.length,
    finished: state.queue.length === 0,
  };
}
async function findSemester4ImportedChild(env, parentId, property, sourceId) {
  const q = `'${parentId}' in parents and trashed=false and appProperties has { key='${property}' and value='${driveQueryValue(sourceId)}' }`;
  const data = await driveRequest(env, 'GET', `/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,parents,appProperties,shortcutDetails(targetId,targetMimeType))&pageSize=10`);
  return data.files && data.files[0];
}
async function findSemester4ImportedShortcut(env, sourceId) {
  const q = `mimeType='${DRIVE_SHORTCUT_MIME}' and trashed=false and appProperties has { key='semester4SourceFileId' and value='${driveQueryValue(sourceId)}' }`;
  const data = await driveRequest(env, 'GET', `/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,parents,appProperties,shortcutDetails(targetId,targetMimeType))&pageSize=10`);
  return data.files || [];
}
async function ensureSemester4ImportedFolder(env, parentId, sourceFolder) {
  let target = await findSemester4ImportedChild(env, parentId, 'semester4SourceFolderId', sourceFolder.id);
  if (!target) target = await driveRequest(env, 'POST', '/files', {
    name: sourceFolder.name, mimeType: DRIVE_FOLDER_MIME, parents: [parentId],
    appProperties: { semester4SourceFolderId: sourceFolder.id, semester4SourceRoot: env.SEMESTER_4_SOURCE_FOLDER_ID },
  });
  else if (target.name !== sourceFolder.name ||
    !target.appProperties || target.appProperties.semester4SourceRoot !== env.SEMESTER_4_SOURCE_FOLDER_ID) {
    target = await driveRequest(env, 'PATCH', `/files/${encodeURIComponent(target.id)}`, {
      name: sourceFolder.name,
      appProperties: {
        ...(target.appProperties || {}),
        semester4SourceFolderId: sourceFolder.id,
        semester4SourceRoot: env.SEMESTER_4_SOURCE_FOLDER_ID,
      },
    });
  }
  return target;
}
async function placeSemester4Shortcut(env, parentId, sourceFile, existingFiles) {
  const existing = existingFiles.find(file => (file.parents || []).includes(parentId)) || existingFiles[0];
  const appProperties = {
    ...(existing && existing.appProperties || {}),
    semester4SourceFileId: sourceFile.id,
    semester4SourceRoot: env.SEMESTER_4_SOURCE_FOLDER_ID,
    semester4Nested: 'true',
  };
  if (!existing) {
    return driveRequest(env, 'POST', '/files', {
      name: sourceFile.name, mimeType: DRIVE_SHORTCUT_MIME, parents: [parentId],
      shortcutDetails: { targetId: sourceFile.shortcutTargetId || sourceFile.id }, appProperties,
    });
  }
  const parents = existing.parents || [];
  const query = [];
  if (!parents.includes(parentId)) {
    query.push(`addParents=${encodeURIComponent(parentId)}`);
    if (parents.length) query.push(`removeParents=${encodeURIComponent(parents.join(','))}`);
  }
  if (query.length || existing.name !== sourceFile.name ||
    !existing.appProperties || existing.appProperties.semester4Nested !== 'true' ||
    existing.appProperties.semester4SourceRoot !== env.SEMESTER_4_SOURCE_FOLDER_ID) {
    const suffix = query.length ? `?${query.join('&')}` : '';
    await driveRequest(env, 'PATCH', `/files/${encodeURIComponent(existing.id)}${suffix}`, {
      name: sourceFile.name, appProperties,
    });
  }
  for (const duplicate of existingFiles.filter(file => file.id !== existing.id).slice(0, 1)) {
    await driveRequest(env, 'PATCH', `/files/${encodeURIComponent(duplicate.id)}`, { trashed: true });
  }
  return existing;
}
async function resolveSemester4SelectedSourceFolder(env, configuredRoot, configuredPath) {
  const cacheKey = 'semester4-selected-source-folder-v2';
  const cached = String(await env.DRIVE_SYNC_STATE.get(cacheKey) || '').trim();
  const pathSegments = configuredPath.split('/').filter(Boolean);
  if (!pathSegments.length) {
    if (cached !== configuredRoot) await env.DRIVE_SYNC_STATE.put(cacheKey, configuredRoot);
    return { id: configuredRoot, isSelectedRoot: true };
  }
  if (cached && (cached !== configuredRoot || !pathSegments.length)) {
    return { id: cached, isSelectedRoot: true };
  }
  if (cached && pathSegments.length) {
    try {
      const rootMeta = await driveRequest(env, 'GET', `/files/${encodeURIComponent(cached)}?fields=name`);
      return {
        id: cached,
        isSelectedRoot: String(rootMeta.name || '').trim() === pathSegments[pathSegments.length - 1],
      };
    } catch (error) {
      console.warn('Semester 4 cached source-root lookup failed:', (error && error.message) || error);
      return { id: cached, isSelectedRoot: false };
    }
  }
  if (pathSegments.length) {
    try {
      const rootMeta = await driveRequest(env, 'GET', `/files/${encodeURIComponent(configuredRoot)}?fields=name`);
      if (String(rootMeta.name || '').trim() === pathSegments[pathSegments.length - 1]) {
        await env.DRIVE_SYNC_STATE.put(cacheKey, configuredRoot);
        return { id: configuredRoot, isSelectedRoot: true };
      }
    } catch (error) {
      console.warn('Semester 4 source-root lookup failed:', (error && error.message) || error);
    }
  }
  // Earlier mirrors already hold a mapped copy of the selected folder. Its
  // appProperty contains the original shared-folder ID, which is accessible
  // to the service account even when the user's browser-only parent link is not.
  try {
    const latest = await ghFetchFile(env.GITHUB_TOKEN, 'civil_data.json');
    const item = (latest.content.semesters && latest.content.semesters['4'] || []).find(entry => {
      const folder = String(entry.folder || '').replace(/^Semester\s*4\/?/i, '').replace(/^\/+/, '');
      return entry.driveFolderId && folder === configuredPath;
    });
    if (!item) return configuredRoot;
    const meta = await driveRequest(env, 'GET', `/files/${encodeURIComponent(item.driveFolderId)}?fields=appProperties`);
    const sourceId = String(meta.appProperties && meta.appProperties.semester4SourceFolderId || '').trim();
    if (sourceId) { await env.DRIVE_SYNC_STATE.put(cacheKey, sourceId); return { id: sourceId, isSelectedRoot: true }; }
  } catch (error) { console.warn('Semester 4 source-folder resolution failed:', (error && error.message) || error); }
  return { id: configuredRoot, isSelectedRoot: false };
}
async function mirrorSemester4SourceShortcuts(env) {
  const configuredRoot = String(env.SEMESTER_4_SOURCE_FOLDER_ID || '').trim();
  if (!configuredRoot || !env.DRIVE_ROOT_FOLDER_ID) return { enabled: false };
  const configuredPath = String(env.SEMESTER_4_SOURCE_PATH || '').split('/').map(x => x.trim()).filter(Boolean).join('/');
  const resolvedSource = await resolveSemester4SelectedSourceFolder(env, configuredRoot, configuredPath);
  const sourceRoot = resolvedSource.id;
  const allowedPath = resolvedSource.isSelectedRoot ? [] : configuredPath.split('/').filter(Boolean);
  const scope = allowedPath.join('/');
  const stateKey = 'semester4-shortcut-import-v4';
  let state;
  try { state = JSON.parse(await env.DRIVE_SYNC_STATE.get(stateKey) || 'null'); } catch (_) { state = null; }
  const semester4Id = await ensureSemesterRoot(env, 4);
  const queue = state && state.sourceRoot === sourceRoot && state.scope === scope && state.mode === 'nested' && Array.isArray(state.queue) && state.queue.length
    ? state.queue : [{ sourceId: sourceRoot, targetId: semester4Id, offset: 0 }];
  const current = queue[0];
  const page = await listDriveChildren(env, current.sourceId, current.pageToken || '');
  const children = page.files;
  const start = Math.max(0, Number(current.offset) || 0);
  const report = {
    enabled: true,
    sourcePath: (current.segments || []).join('/'),
    processed: Math.min(DRIVE_SYNC_SEMESTER4_ENTRIES_PER_RUN_, Math.max(0, children.length - start)),
    total: children.length,
    offset: start,
    folders: 0,
    shortcuts: 0,
    existing: 0,
    errors: [],
  };
  for (const source of children.slice(start, start + DRIVE_SYNC_SEMESTER4_ENTRIES_PER_RUN_)) {
    try {
      const sourceFolderId = source.mimeType === DRIVE_FOLDER_MIME
        ? source.id
        : source.mimeType === DRIVE_SHORTCUT_MIME &&
          source.shortcutDetails && source.shortcutDetails.targetMimeType === DRIVE_FOLDER_MIME
          ? String(source.shortcutDetails.targetId || '')
          : '';
      if (sourceFolderId) {
        const segments = [...(current.segments || []), source.name];
        const isAllowedPrefix = !allowedPath.length ||
          (segments.length < allowedPath.length && segments.every((segment, index) => allowedPath[index] === segment)) ||
          allowedPath.every((segment, index) => segments[index] === segment);
        if (!isAllowedPrefix) continue;
        const currentSegments = current.segments || [];
        const isWithinSelectedFolder = !allowedPath.length || (
          currentSegments.length >= allowedPath.length &&
          allowedPath.every((segment, index) => currentSegments[index] === segment)
        );
        const target = isWithinSelectedFolder
          ? await ensureSemester4ImportedFolder(env, current.targetId, source)
          : { id: current.targetId };
        queue.push({ sourceId: sourceFolderId, targetId: target.id, offset: 0, segments }); report.folders++;
      } else {
        const currentPath = (current.segments || []).join('/');
        const isWithinSelectedFolder = !allowedPath.length || (
          (current.segments || []).length >= allowedPath.length &&
          allowedPath.every((segment, index) => current.segments[index] === segment)
        );
        if (!isWithinSelectedFolder) continue;
        const targetId = source.mimeType === DRIVE_SHORTCUT_MIME
          ? String(source.shortcutDetails && source.shortcutDetails.targetId || '')
          : '';
        const targetMime = source.mimeType === DRIVE_SHORTCUT_MIME
          ? String(source.shortcutDetails && source.shortcutDetails.targetMimeType || '')
          : source.mimeType;
        if ((source.mimeType === DRIVE_SHORTCUT_MIME && !targetId) ||
          !targetMime || targetMime === DRIVE_FOLDER_MIME) continue;
        let existing = await findSemester4ImportedShortcut(env, source.id);
        if (!existing.length && targetId && targetId !== source.id) {
          existing = await findSemester4ImportedShortcut(env, targetId);
        }
        if (existing.length) report.existing++;
        await placeSemester4Shortcut(env, current.targetId, { ...source, shortcutTargetId: targetId }, existing);
        if (!existing.length) report.shortcuts++;
      }
    } catch (error) { report.errors.push({ id: source.id, name: source.name, error: (error && error.message) || 'shortcut-failed' }); }
  }
  current.offset = start + Math.min(DRIVE_SYNC_SEMESTER4_ENTRIES_PER_RUN_, Math.max(0, children.length - start));
  if (current.offset >= children.length) {
    if (page.nextPageToken) {
      current.pageToken = page.nextPageToken;
      current.offset = 0;
    } else {
      queue.shift();
    }
  }
  report.offset = current.offset;
  report.pendingFolders = queue.length;
  report.finished = queue.length === 0;
  await env.DRIVE_SYNC_STATE.put(stateKey, JSON.stringify({ sourceRoot, scope, mode: 'nested', queue, updated: new Date().toISOString() }));
  const cleanup = await cleanupStaleSemester4SourceShortcuts(env, semester4Id, report.finished);
  if (cleanup) report.cleanup = cleanup;
  if (report.errors.length) console.warn('Semester 4 shortcut mirror incomplete:', JSON.stringify(report.errors));
  return report;
}

function newDriveScanState(rootId) {
  return {
    rootId,
    queue: [{ parentId: rootId, semester: '', segments: [], pageToken: '' }],
    found: [],
  };
}

async function readDriveScanState(env, rootId) {
  try {
    const state = JSON.parse(await env.DRIVE_SYNC_STATE.get(DRIVE_SYNC_SCAN_STATE_KEY_) || 'null');
    if (state && state.rootId === rootId && Array.isArray(state.queue) && Array.isArray(state.found)) return state;
  } catch (_) {}
  return newDriveScanState(rootId);
}

async function processCivilPublicQueue(env) {
  let queue;
  try { queue = JSON.parse(await env.DRIVE_SYNC_STATE.get(DRIVE_SYNC_PUBLIC_QUEUE_KEY_) || '[]'); }
  catch (_) { queue = []; }
  if (!Array.isArray(queue) || !queue.length) return null;

  const batch = queue.splice(0, DRIVE_SYNC_PUBLIC_FILES_PER_RUN_);
  const report = { processed: batch.length, remaining: queue.length, published: 0, alreadyPublic: 0, failed: 0, failures: [] };
  const retry = [];
  for (const item of batch) {
    try {
      if (await makeDriveFilePublic(env, item.id)) report.published++;
      else report.alreadyPublic++;
    } catch (error) {
      report.failed++;
      report.failures.push({ id: item.id, title: item.title || item.id, error: (error && error.message) || 'drive-access-failed' });
      const attempts = (Number(item.attempts) || 0) + 1;
      if (attempts < 3) retry.push({ ...item, attempts });
    }
  }
  queue.push(...retry);
  report.remaining = queue.length;
  if (queue.length) await env.DRIVE_SYNC_STATE.put(DRIVE_SYNC_PUBLIC_QUEUE_KEY_, JSON.stringify(queue));
  else await env.DRIVE_SYNC_STATE.delete(DRIVE_SYNC_PUBLIC_QUEUE_KEY_);
  if (report.failures.length) console.warn('Civil public access repair incomplete:', JSON.stringify(report.failures));
  return report;
}

async function enqueueCivilPublicChecks(env, ids) {
  if (!ids.length) return;
  let queue;
  try { queue = JSON.parse(await env.DRIVE_SYNC_STATE.get(DRIVE_SYNC_PUBLIC_QUEUE_KEY_) || '[]'); }
  catch (_) { queue = []; }
  if (!Array.isArray(queue)) queue = [];
  const queued = new Set(queue.map(item => item.id));
  for (const item of ids) {
    if (!queued.has(item.id)) {
      queue.push(item);
      queued.add(item.id);
    }
  }
  await env.DRIVE_SYNC_STATE.put(DRIVE_SYNC_PUBLIC_QUEUE_KEY_, JSON.stringify(queue));
}

async function syncDriveMirror(env) {
  // The connected Semester Resources folder is the source of truth. Always
  // mirror it on the schedule; a browser should never need a manual sync.
  if (!env.DRIVE_SYNC_STATE || !env.DRIVE_ROOT_FOLDER_ID) return { phase: 'disabled' };
  let semester4Report;
  try { semester4Report = await mirrorSemester4SourceShortcuts(env); }
  catch (error) {
    const message = (error && error.message) || String(error);
    console.warn('Semester 4 shortcut mirror failed:', message);
    semester4Report = { enabled: true, error: message };
  }

  const publicReport = await processCivilPublicQueue(env);
  if (publicReport) return { phase: 'public-access', ...publicReport, semester4: semester4Report };

  const state = await readDriveScanState(env, env.DRIVE_ROOT_FOLDER_ID);
  let pagesProcessed = 0;
  const semester4SourcePath = String(env.SEMESTER_4_SOURCE_PATH || '').split('/').map(x => x.trim()).filter(Boolean).join('/');
  while (state.queue.length && pagesProcessed < DRIVE_SYNC_SCAN_PAGES_PER_RUN_) {
    const current = state.queue[0];
    const page = await listDriveChildren(env, current.parentId, current.pageToken || '');
    for (const f of page.files) {
      if (f.mimeType === DRIVE_FOLDER_MIME) {
        const match = !current.semester && f.name.match(/^semester\s*([1-8])$/i);
        state.queue.push({
          parentId: f.id,
          semester: match ? match[1] : current.semester,
          segments: match ? [] : (current.semester ? [...current.segments, f.name] : current.segments),
          pageToken: '',
        });
      } else {
        const targetMime = f.mimeType === DRIVE_SHORTCUT_MIME ? String(f.shortcutDetails && f.shortcutDetails.targetMimeType || '') : f.mimeType;
        const isSemester4SourceShortcut = current.semester === '4' && f.appProperties && f.appProperties.semester4SourceRoot;
        const isStaleSemester4SourceShortcut = isSemester4SourceShortcut &&
          f.appProperties.semester4SourceRoot !== String(env.SEMESTER_4_SOURCE_FOLDER_ID || '').trim();
        const isNestedSemester4Shortcut = isSemester4SourceShortcut && f.appProperties.semester4Nested === 'true';
        const isFlatSemester4Shortcut = isSemester4SourceShortcut && f.appProperties.semester4Flat === 'true' && !isNestedSemester4Shortcut;
        const sourcePath = current.segments.join('/');
        const matchesSelectedSemester4Path = sourcePath === semester4SourcePath || sourcePath.startsWith(`${semester4SourcePath}/`) || sourcePath.endsWith(`/${semester4SourcePath}`) || sourcePath.includes(`/${semester4SourcePath}/`);
        const isOutOfScopeSemester4Shortcut = isSemester4SourceShortcut && !isFlatSemester4Shortcut && !isNestedSemester4Shortcut && semester4SourcePath && !matchesSelectedSemester4Path;
        if (!isStaleSemester4SourceShortcut && !isOutOfScopeSemester4Shortcut && current.semester &&
          targetMime && targetMime !== DRIVE_FOLDER_MIME) {
          const folderSegments = [...current.segments];
          const configuredPathSegments = semester4SourcePath.split('/').filter(Boolean);
          if (isSemester4SourceShortcut && configuredPathSegments.length &&
            configuredPathSegments.every((segment, index) => folderSegments[index] === segment)) {
            folderSegments.splice(0, configuredPathSegments.length);
          }
          state.found.push({
            file: f,
            contentId: f.mimeType === DRIVE_SHORTCUT_MIME ? f.shortcutDetails.targetId : f.id,
            contentMime: targetMime,
            semester: current.semester,
            folder: folderSegments.length ? `Semester ${current.semester}/${folderSegments.join('/')}` : `Semester ${current.semester}`,
            folderId: current.parentId,
            isSemester4SourceShortcut: Boolean(isSemester4SourceShortcut),
            isNestedSemester4Shortcut: Boolean(isNestedSemester4Shortcut),
            isFlatSemester4Shortcut: Boolean(isFlatSemester4Shortcut),
          });
        }
      }
    }
    if (page.nextPageToken) current.pageToken = page.nextPageToken;
    else state.queue.shift();
    pagesProcessed++;
  }
  if (state.queue.length) {
    await env.DRIVE_SYNC_STATE.put(DRIVE_SYNC_SCAN_STATE_KEY_, JSON.stringify(state));
    return { phase: 'scan', pagesProcessed, pendingFolders: state.queue.length, found: state.found.length, semester4: semester4Report };
  }

  const latest = await ghFetchFile(env.GITHUB_TOKEN, 'civil_data.json');
  const data = latest.content; data.semesters = data.semesters || {};
  const before = JSON.stringify(data);
  const byDriveId = new Map();
  Object.values(data.semesters).flat().forEach(item => { const id = driveId(item); if (id) byDriveId.set(id, item); });
  const nestedSourceIds = new Set(state.found.filter(hit => hit.isNestedSemester4Shortcut).map(hit => hit.contentId));
  const visibleFound = state.found.filter(hit => !hit.isFlatSemester4Shortcut || !nestedSourceIds.has(hit.contentId));
  const foundIds = new Set(visibleFound.map(x => x.file.id));
  for (let n = 1; n <= 8; n++) data.semesters[n] = (data.semesters[n] || []).filter(item => !item.driveManaged || foundIds.has(driveId(item)));
  const publicChecks = [];
  for (const hit of visibleFound) {
    const old = byDriveId.get(hit.file.id);
    const isImage = isCivilImageMime(hit.contentMime);
    const isPreviewable = hit.contentMime === 'application/pdf' || isImage;
    const title = isPreviewable ? hit.file.name.replace(/\.[^.]+$/, '') : hit.file.name;
    const item = old || { id: `drv_${hit.file.id}`, desc: '', hidden: false };
    if (hit.file.mimeType === DRIVE_SHORTCUT_MIME) item.driveSourceFileId = hit.contentId;
    else {
      if (!old || old.driveSourceFileId) publicChecks.push({ id: hit.contentId, title });
      delete item.driveSourceFileId;
    }
    item.title = title;
    item.type = hit.contentMime === 'application/pdf' ? 'pdf' : isImage ? 'image' : 'drive';
    item.driveMimeType = hit.contentMime;
    item.src = hit.contentMime === 'application/pdf'
      ? `https://drive.google.com/file/d/${hit.contentId}/preview?usp=sharing`
      : isImage
        ? `https://drive.google.com/uc?export=view&id=${encodeURIComponent(hit.contentId)}`
        : `https://drive.google.com/file/d/${hit.contentId}/view?usp=sharing`;
    item.folder = hit.folder; item.driveFileId = hit.file.id; item.driveFolderId = hit.folderId; item.driveManaged = true;
    for (let n = 1; n <= 8; n++) data.semesters[n] = (data.semesters[n] || []).filter(x => x !== item);
    (data.semesters[hit.semester] ||= []).push(item);
  }
  if (JSON.stringify(data) !== before) {
    data.updated = new Date().toISOString();
    await ghWriteFile(env.GITHUB_TOKEN, data, latest.sha, 'civil_data.json', 'Mirror Semester Resources from Drive');
  }
  await enqueueCivilPublicChecks(env, publicChecks);
  await env.DRIVE_SYNC_STATE.put(DRIVE_SYNC_SCAN_STATE_KEY_, JSON.stringify(newDriveScanState(env.DRIVE_ROOT_FOLDER_ID)));
  return { phase: 'complete', resources: visibleFound.length, publicChecksQueued: publicChecks.length, semester4: semester4Report };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';

    if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders(origin) });
    if (request.method === 'GET') {
      const url = new URL(request.url);
      const id = url.pathname === '/print-file' ? String(url.searchParams.get('id') || '') : '';
      if (!/^[a-zA-Z0-9_-]{10,}$/.test(id)) return json({ ok: false, error: 'bad-file-id' }, 400, origin);
      try {
        const driveFile = await driveDownload(env, id);
        const headers = { 'Content-Type': driveFile.headers.get('Content-Type') || 'application/octet-stream', ...corsHeaders(origin) };
        const contentLength = driveFile.headers.get('Content-Length');
        if (contentLength) headers['Content-Length'] = contentLength;
        return new Response(driveFile.body, {
          headers,
        });
      } catch (error) {
        return json({ ok: false, error: (error && error.message) || 'download-failed' }, 502, origin);
      }
    }
    if (request.method !== 'POST') return json({ ok: false, error: 'method-not-allowed' }, 405, origin);

    if (!env.CLIENT_KEY || request.headers.get('X-Client-Key') !== env.CLIENT_KEY) {
      return json({ ok: false, error: 'unauthorized' }, 401, origin);
    }

    let body;
    try { body = await request.json(); } catch { return json({ ok: false, error: 'bad-json' }, 400, origin); }
    const { action, payload } = body || {};
    if (!action || typeof payload !== 'object' || !payload) {
      return json({ ok: false, error: 'bad-request' }, 400, origin);
    }

    try {
      if (action === 'adminRead' || action === 'adminWrite') return await handleAdmin(action, payload, env, origin);
      if (action === 'driveDelete' || action === 'driveDeleteBatch' || action === 'driveMove' || action === 'driveBootstrap' || action === 'driveSyncNow' || action === 'driveMakeCivilPublic') return await handleDriveAction(action, payload, env, origin);
      if (action === 'geminiRead' || action === 'geminiUpdate') return await handleGemini(action, payload, env, origin);
      if (action === 'researchVerify') return await handleResearchVerify(payload, env, origin);
      if (action === 'researchDriveList') return await handleResearchDriveList(payload, env, origin);
      if (action === 'researchDriveFile') return await handleResearchDriveFile(payload, env, origin);
      if (action === 'researchDriveSetup') return await handleResearchDriveSetup(payload, env, origin);
      const { content, sha } = await ghFetchFile(env.GITHUB_TOKEN);
      const updated = applyAction(content, action, payload);
      updated.updated = new Date().toISOString();
      await ghWriteFile(env.GITHUB_TOKEN, updated, sha);
      return json({ ok: true }, 200, origin);
    } catch (e) {
      const msg = (e && e.message) || 'error';
      const knownClientErrors = [
        'not-a-member', 'missing-name', 'missing-fields', 'not-owner',
        'bad-email', 'already-a-member', 'unknown-action',
        'bad-file', 'bad-data', 'not-admin', 'conflict', 'gas-not-configured',
        'not-approved-gemini-member', 'not-approved-research-member', 'not-gemini-manager',
        'bad-gemini-payment', 'bad-gemini-cycle', 'bad-gemini-participant',
      ];
      return json({ ok: false, error: msg }, knownClientErrors.includes(msg) ? 400 : 502, origin);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(syncDriveMirror(env)
      .then(report => console.log('Drive mirror progress:', JSON.stringify(report)))
      .catch(err => console.error('Drive mirror failed:', err && err.message)));
  },
};
