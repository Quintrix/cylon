'use strict';

//
// ──── Qandyland Forums ──────────────────────────────────────────────────────
//
// Posts/boards/threads live on:  forums:/f/forums/
// Search index lives on:         forums:/s/search/YYYYMMDD.txt
// User profiles live on:         qandy:/p/forums/
//

const crypto = require('crypto');

const FORUMS_DIR      = 'f/forums';
const SEARCH_DIR      = 's/search';
const PROFILES_DIR    = 'p/forums';
const TOS_FILE        = 'a/tos.txt';
const BOARDS_FILE     = FORUMS_DIR + '/a';
const CATS_FILE       = FORUMS_DIR + '/c';
const THREADS_PER_PG  = 20;
const POSTS_PER_PG    = 10;
const SEARCH_PER_PG   = 20;
const VALID_RANKS     = ['Qandy User', 'Moderator', 'DevTeam', 'Admin'];
const VALID_CODE_RE   = /^[a-z0-9][a-z0-9_-]{2,23}$/;
const VALID_AVATAR_RE   = /^([A-P][a-z0-9]){1,12}$/;
const VALID_BG_PRESETS  = new Set([
  'grass', 'que1', 'que2', 'que3', 'que4', 'que5', 'que6',
  'queQ', 'queR', 'queS', 'queT', 'queU', 'queV', 'queW', 'queX', 'queY', 'queZ'
]);
const VALID_BG_TILES_RE = /^([A-Z][A-Za-z0-9_,\-+=;'()\[\]@%{}^]){9}$/;

let DOS = null;
let getPlayerIndex      = () => new Map();
let getKickedMap        = () => new Map();
let kickPlayerHook      = null;
let parseStatusFn       = null;
let parseDurationFn     = null;
let getUserAuthDrive    = null;
let loadUserAuthFn      = null;
let saveUserAuthFn      = null;
let resolveAuthCookieFn = null;
let revokeAuthCookieFn  = null;

const boardQueues     = new Map();
const searchDayQueues = new Map();

function enqueueBoard(code, fn) {
  const key = String(code || '__global__');
  const prev = boardQueues.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  boardQueues.set(key, next);
  const cleanup = () => {
    if (boardQueues.get(key) === next) boardQueues.delete(key);
  };
  next.then(cleanup, cleanup);
  return next;
}

function enqueueSearchDay(dayKey, fn) {
  const key = String(dayKey || '');
  const prev = searchDayQueues.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  searchDayQueues.set(key, next);
  const cleanup = () => {
    if (searchDayQueues.get(key) === next) searchDayQueues.delete(key);
  };
  next.then(cleanup, cleanup);
  return next;
}

function getForumsDrive() {
  return DOS ? DOS.resolveDriveName('forums') : null;
}

function getProfileDrive() {
  if (getUserAuthDrive) {
    const d = getUserAuthDrive('forums');
    if (d) return d;
  }
  const q = DOS ? DOS.resolveDriveName('qandy') : null;
  if (q) return q;
  return getForumsDrive();
}

async function saveWithDirFallback(drive, relPath, content, owner) {
  let res = await DOS.fileSave(drive, '/', relPath, content, 'system', owner || 'system');
  if (!res.success && res.error === 'parent directory not found') {
    const slash = relPath.lastIndexOf('/');
    if (slash > 0) {
      const parts = relPath.substring(0, slash).split('/');
      let cur = '';
      for (let i = 0; i < parts.length; i++) {
        cur = cur ? (cur + '/' + parts[i]) : parts[i];
        await DOS.dirMake(drive, '/', cur, 'system');
      }
      res = await DOS.fileSave(drive, '/', relPath, content, 'system', owner || 'system');
    }
  }
  return res;
}

async function saveForumFile(relPath, content, owner) {
  const fDrive = getForumsDrive();
  if (!fDrive) throw new Error('forums:/ drive is not mounted');
  const clean = String(relPath).replace(/^\/+/, '');
  const res = await saveWithDirFallback(fDrive, clean, content, owner);
  if (!res.success) throw new Error(res.error || 'Failed to save to forums:/');
  return true;
}

async function deleteForumFile(relPath) {
  const fDrive = getForumsDrive();
  if (!fDrive) return;
  const clean = String(relPath).replace(/^\/+/, '');
  await DOS.fileDelete(fDrive, '/', clean, 'system');
}

// ── Daily Disk Search Index (forums:/s/search/YYYYMMDD.txt) ──────────────────

function extractKeywords(text) {
  if (!text) return '';
  const cleaned = String(text)
    .replace(/\[(?:img|youtube)\][\s\S]*?\[\/(?:img|youtube)\]/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\\n/g, ' ')
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ');

  const words = cleaned.split(/\s+/);
  const seen = new Set();
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.length >= 3 && !seen.has(w)) {
      seen.add(w);
      out.push(w);
    }
  }
  return out.join(' ');
}

function sanitizeSearchWords(rawQuery) {
  const cleaned = String(rawQuery == null ? '' : rawQuery)
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .trim();
  if (!cleaned) return [];

  const seen = new Set();
  const out = [];
  for (const w of cleaned.split(/\s+/)) {
    if (w.length >= 3 && !seen.has(w)) {
      seen.add(w);
      out.push(w);
    }
  }
  return out;
}

function dayKeyFromDate(dateStr) {
  const d = String(dateStr || '').replace(/\D/g, '').slice(0, 8);
  return /^\d{8}$/.test(d) ? d : DOS.timestamp().slice(0, 8);
}

function parseSearchLine(line) {
  if (!line) return null;
  const p = line.split('|');
  if (p.length < 9) return null;
  const idParts = p[4].split('-');
  if (idParts.length !== 2) return null;
  const msgnum = parseInt(idParts[0], 10);
  const idx    = parseInt(idParts[1], 10);
  if (isNaN(msgnum) || isNaN(idx)) return null;

  return {
    date:      p[0],
    section:   p[1] || 'forums',
    code:      p[2],
    action:    p[3] || 'read',
    targetId:  p[4],
    msgnum:    msgnum,
    idx:       idx,
    minrank:   parseInt(p[5], 10) || 0,
    topic:     p[6] || '(no title)',
    author:    p[7] || 'Unknown',
    authorKey: (p[7] || '').toLowerCase(),
    keywords:  p[8] || ''
  };
}

function serializeSearchEntry(e) {
  const safeTopic = cleanSingleLine(e.topic, 80);
  const safeUser  = cleanSingleLine(e.author, 30);
  const targetId  = e.targetId || `${e.msgnum}-${e.idx}`;
  return [
    e.date,
    e.section || 'forums',
    e.code,
    e.action || 'read',
    targetId,
    e.minrank != null ? e.minrank : 0,
    safeTopic,
    safeUser,
    e.keywords || ''
  ].join('|');
}

function compareSearchEntriesDesc(a, b) {
  if (a.date !== b.date) return b.date.localeCompare(a.date);
  if (a.msgnum !== b.msgnum) return b.msgnum - a.msgnum;
  return b.idx - a.idx;
}

async function loadSearchDayEntries(dayKey) {
  const fDrive = getForumsDrive();
  if (!fDrive) return [];
  const res = await DOS.fileLoad(fDrive, '/', `${SEARCH_DIR}/${dayKey}.txt`, 'system');
  if (!res.success || !res.content) return [];
  const out = [];
  for (const line of String(res.content).split(/\r?\n/)) {
    const parsed = parseSearchLine(line.trim());
    if (parsed) out.push(parsed);
  }
  out.sort(compareSearchEntriesDesc);
  return out;
}

async function writeSearchDayEntries(dayKey, entries) {
  const relPath = `${SEARCH_DIR}/${dayKey}.txt`;
  if (!entries.length) {
    await deleteForumFile(relPath);
    return;
  }
  entries.sort(compareSearchEntriesDesc);
  const text = entries.map(serializeSearchEntry).join('\n') + '\n';
  await saveForumFile(relPath, text, 'system');
}

async function addSearchEntry(entry) {
  const dayKey = dayKeyFromDate(entry.date);
  const targetId = `${entry.msgnum}-${entry.idx}`;
  return await enqueueSearchDay(dayKey, async () => {
    const entries = await loadSearchDayEntries(dayKey);
    const filtered = entries.filter(e => !(e.code === entry.code && e.targetId === targetId));
    filtered.push(Object.assign({}, entry, { targetId }));
    await writeSearchDayEntries(dayKey, filtered);
  });
}

async function removeSearchEntriesByDay(removalsMap) {
  // removalsMap: Map<dayKey, Array<{ code, targetId }>>
  for (const [dayKey, targets] of removalsMap.entries()) {
    await enqueueSearchDay(dayKey, async () => {
      const entries = await loadSearchDayEntries(dayKey);
      if (!entries.length) return;
      const targetKeys = new Set(targets.map(t => `${t.code}|${t.targetId}`));
      const kept = entries.filter(e => !targetKeys.has(`${e.code}|${e.targetId}`));
      if (kept.length !== entries.length) {
        await writeSearchDayEntries(dayKey, kept);
      }
    });
  }
}

async function updateSearchDayEntries(dayKey, mutatorFn) {
  return await enqueueSearchDay(dayKey, async () => {
    const entries = await loadSearchDayEntries(dayKey);
    if (!entries.length) return;
    if (mutatorFn(entries) !== false) {
      await writeSearchDayEntries(dayKey, entries);
    }
  });
}

async function listSearchDaysDesc() {
  const fDrive = getForumsDrive();
  if (!fDrive || !(await DOS.dirExists(fDrive, SEARCH_DIR))) return [];
  const dir = await DOS.getDirEntries(fDrive, SEARCH_DIR, { includeSizes: false });
  const days = [];
  for (const f of dir.files || []) {
    const base = DOS.rawBaseName(f.name);
    const m = /^(\d{8})\.txt$/.exec(base);
    if (m) days.push(m[1]);
  }
  days.sort((a, b) => b.localeCompare(a));
  return days;
}

async function rebuildSearchIndex() {
  const fDrive = getForumsDrive();
  if (!fDrive) return 0;
  const driveObj = DOS.getDrive(fDrive);
  if (driveObj && driveObj.readOnly) return 0;

  // Clear existing daily search index files
  const existingDays = await listSearchDaysDesc();
  for (const dayKey of existingDays) {
    await deleteForumFile(`${SEARCH_DIR}/${dayKey}.txt`);
  }

  // Ensure forums:/s/search directory exists even when there are 0 posts
  if (!(await DOS.dirExists(fDrive, 's'))) {
    await DOS.dirMake(fDrive, '/', 's', 'system');
  }
  if (!(await DOS.dirExists(fDrive, SEARCH_DIR))) {
    await DOS.dirMake(fDrive, '/', SEARCH_DIR, 'system');
  }

  const byDay = new Map();
  const boards = await loadBoards();
  let total = 0;

  for (const b of boards) {
    const threads = await loadBoardThreads(b.code);
    for (const t of threads) {
      for (let idx = 0; idx <= t.replies; idx++) {
        const pRes = await DOS.fileLoad(fDrive, '/', `${FORUMS_DIR}/${b.code}/msg-${t.msgnum}-${idx}.txt`, 'system');
        if (!pRes.success) continue;
        const lines  = String(pRes.content || '').split(/\r?\n/);
        const author = lines[1] || 'Unknown';
        const date   = lines[2] || t.date || DOS.timestamp();
        const body   = lines.slice(3).join('\n');
        const dayKey = dayKeyFromDate(date);

        if (!byDay.has(dayKey)) byDay.set(dayKey, []);
        byDay.get(dayKey).push({
          date:      date,
          section:   'forums',
          code:      b.code,
          action:    'read',
          targetId:  `${t.msgnum}-${idx}`,
          msgnum:    t.msgnum,
          idx:       idx,
          minrank:   b.minrank || 0,
          topic:     t.topic,
          author:    author,
          authorKey: author.toLowerCase(),
          keywords:  extractKeywords(body)
        });
        total++;
      }
    }
  }

  for (const [dayKey, entries] of byDay.entries()) {
    await enqueueSearchDay(dayKey, () => writeSearchDayEntries(dayKey, entries));
  }

  console.log('  [Forums] Built ' + byDay.size + ' daily search file(s) (' + total + ' post(s)) in ' + fDrive + ':/' + SEARCH_DIR + '/');
  return total;
}

async function init(deps) {
  DOS                 = deps.dos;
  getPlayerIndex      = deps.getPlayers        || getPlayerIndex;
  getKickedMap        = deps.getKicked         || getKickedMap;
  kickPlayerHook      = deps.removeFromWorld   || null;
  parseStatusFn       = deps.parseStatus       || defaultParseStatus;
  parseDurationFn     = deps.parseDuration     || defaultParseDuration;
  getUserAuthDrive    = deps.getUserAuthDrive  || (() => DOS ? DOS.resolveDriveName('qandy') : null);
  loadUserAuthFn      = deps.loadUserAuth      || null;
  saveUserAuthFn      = deps.saveUserAuth      || null;
  resolveAuthCookieFn = deps.resolveAuthCookie || null;
  revokeAuthCookieFn  = deps.revokeAuthCookie  || null;

  const fDrive = getForumsDrive();
  if (!fDrive) return;

  // One-time migration: only rebuild from msg files if s/search doesn't exist yet
  if (!(await DOS.dirExists(fDrive, SEARCH_DIR))) {
    await rebuildSearchIndex();
  }
}

// ── Helpers & Parsers ─────────────────────────────────────────────────────────

function defaultParseStatus(statusStr) {
  const s = String(statusStr || 'player').trim();
  if (!s || s === 'player') return { type: 'player', until: null, expired: false };
  const parts = s.split(/\s+/);
  const kind = parts[0].toLowerCase();
  if (kind !== 'ban' && kind !== 'mute') return { type: 'player', until: null, expired: false };
  const until = parts[1] || null;
  if (until && /^\d{14}$/.test(until)) {
    if (DOS.timestamp() >= until) return { type: 'player', until: null, expired: true };
    return { type: kind, until, expired: false };
  }
  return { type: kind, until: null, expired: false };
}

function defaultParseDuration(kind, rawDuration) {
  const d = String(rawDuration == null ? '' : rawDuration).trim().toLowerCase();
  if (!d || d === 'perm' || d === 'permanent') return { ok: true, status: kind };
  if (d === '0' || d === 'off' || d === 'unban' || d === 'unmute') return { ok: true, status: 'player' };
  const m = /^(\d+)\s*(m|h|d|w)$/i.exec(d);
  if (!m) return { ok: false, error: 'Use duration like 30m, 2h, 7d, or leave blank for permanent.' };
  const mult = { m: 60000, h: 3600000, d: 86400000, w: 604800000 }[m[2].toLowerCase()];
  const dt = new Date(Date.now() + parseInt(m[1], 10) * mult);
  const p = n => String(n).padStart(2, '0');
  const ts = dt.getFullYear() + p(dt.getMonth() + 1) + p(dt.getDate()) + p(dt.getHours()) + p(dt.getMinutes()) + p(dt.getSeconds());
  return { ok: true, status: kind + ' ' + ts };
}

function normalizeRank(r) {
  const val = String(r || '').trim();
  return VALID_RANKS.includes(val) ? val : 'Qandy User';
}

function isStaffRank(rank) {
  return rank === 'Moderator' || rank === 'DevTeam' || rank === 'Admin';
}

function cleanSingleLine(str, maxLen) {
  return String(str == null ? '' : str)
    .replace(/[\r\n\x00-\x1f\x7f]/g, ' ')
    .replace(/\|/g, '/')
    .trim()
    .slice(0, maxLen || 80);
}

function cleanBodyText(str, maxLen) {
  return String(str == null ? '' : str)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .trim()
    .slice(0, maxLen || 8000);
}

async function loadProfile(userKey) {
  const key = String(userKey || '').trim().toLowerCase();
  if (!key) return null;
  const pDrive = getProfileDrive();
  if (!pDrive) return null;

  const res = await DOS.fileLoad(pDrive, '/', PROFILES_DIR + '/' + key, 'system');
  if (!res.success || !res.content) return null;

  try {
    const obj = JSON.parse(res.content);
    obj.rank = normalizeRank(obj.rank);
    obj.status = obj.status || 'player';
    return obj;
  } catch (e) {
    return null;
  }
}

async function saveProfile(userKey, rec) {
  const pDrive = getProfileDrive();
  if (!pDrive) throw new Error('qandy:/ drive is not mounted');
  const key = String(userKey || '').trim().toLowerCase();
  const payload = JSON.stringify(rec, null, 2);
  const res = await saveWithDirFallback(pDrive, PROFILES_DIR + '/' + key, payload, key);
  if (!res.success) throw new Error(res.error || 'Failed to save forum profile');
}

async function getTosText() {
  const qDrive = DOS ? DOS.resolveDriveName('qandy') : null;
  if (qDrive) {
    const qRes = await DOS.fileLoad(qDrive, '/', TOS_FILE, 'system');
    if (qRes.success && qRes.content != null) {
      return { tos: String(qRes.content), missing: false };
    }
  }
  const fDrive = getForumsDrive();
  if (fDrive) {
    const tRes = await DOS.fileLoad(fDrive, '/', TOS_FILE, 'system');
    if (tRes.success && tRes.content != null) {
      return { tos: String(tRes.content), missing: false };
    }
  }
  return { tos: 'I agree to the Terms of Service.', missing: true };
}

async function getPublicPost(code, msgnum, idx) {
  const fDrive = getForumsDrive();
  if (!fDrive) return null;
  const boards = await loadBoards();
  const board = boards.find(b => b.code === code);
  if (!board || board.membersonly || board.minrank !== 0) return null;

  const threads = await loadBoardThreads(code);
  const thread = threads.find(t => t.msgnum === msgnum);
  if (!thread) return null;

  const pRes = await DOS.fileLoad(fDrive, '/', `${FORUMS_DIR}/${code}/msg-${msgnum}-${idx}.txt`, 'system');
  if (!pRes.success) return null;

  const lines = String(pRes.content || '').split(/\r?\n/);
  return {
    code,
    boardName: board.name,
    msgnum,
    idx,
    topic:  thread.topic,
    title:  lines[0] || thread.topic,
    author: lines[1] || 'Unknown',
    date:   lines[2] || '',
    body:   lines.slice(3).join('\n')
  };
}

async function onPlayerLogin(player) {
  const pDrive = getProfileDrive();
  if (!player || !player.userKey || !pDrive) return;

  const existing = await loadProfile(player.userKey);
  player.prevLastLogin = (existing && existing.lastLogin) ? existing.lastLogin : '';

  const rec = Object.assign({
    username:  player.username || player.userKey,
    rank:      'Qandy User',
    status:    player.status || 'player',
    avatar:    player.avatar || '',
    avatarBg:  player.avatarBg || '',
    signature: '',
    created:   player.created || DOS.timestamp(),
    lastLogin: DOS.timestamp()
  }, existing || {}, {
    username:  player.username || (existing && existing.username) || player.userKey,
    status:    player.status || (existing && existing.status) || 'player',
    lastLogin: DOS.timestamp()
  });
  rec.rank = normalizeRank(rec.rank);

  const pObj = DOS.getDrive(pDrive);
  if (pObj && !pObj.readOnly) {
    await saveProfile(player.userKey, rec);
  }
}

async function loadCategories() {
  const fDrive = getForumsDrive();
  const res = await DOS.fileLoad(fDrive, '/', CATS_FILE, 'system');
  if (!res.success || !res.content) return [];
  return res.content.split(/\r?\n/).filter(Boolean).map(line => {
    const parts = line.split('|');
    return { idx: parseInt(parts[0], 10) || 0, name: parts[1] || 'General' };
  });
}

async function loadBoards() {
  const fDrive = getForumsDrive();
  const res = await DOS.fileLoad(fDrive, '/', BOARDS_FILE, 'system');
  if (!res.success || !res.content) return [];
  const boards = [];
  for (const line of res.content.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const p = line.split('|');
    boards.push({
      catIdx:      parseInt(p[0], 10) || 0,
      name:        p[1] || p[3],
      desc:        p[2] || '',
      code:        p[3] || '',
      readonly:    parseInt(p[4], 10) || 0,
      openforum:   parseInt(p[5], 10) || 0,
      minrank:     parseInt(p[6], 10) || 0,
      membersonly: parseInt(p[7], 10) || 0
    });
  }
  return boards;
}

async function saveBoards(boards) {
  const text = boards.map(b =>
    [b.catIdx, b.name, b.desc, b.code, b.readonly, b.openforum, b.minrank, b.membersonly].join('|')
  ).join('\n') + (boards.length ? '\n' : '');
  await saveForumFile(BOARDS_FILE, text, 'admin');
}

async function loadBoardLib(code) {
  const fDrive = getForumsDrive();
  const res = await DOS.fileLoad(fDrive, '/', FORUMS_DIR + '/' + code + '.lib', 'system');
  if (res.success && res.content) {
    try { return JSON.parse(res.content); } catch (e) {}
  }
  return { topics: 0, replies: 0, lastdate: '', lastpost: '', nextmsg: 1 };
}

async function saveBoardLib(code, lib) {
  await saveForumFile(FORUMS_DIR + '/' + code + '.lib', JSON.stringify(lib), 'system');
}

async function loadBoardThreads(code) {
  const fDrive = getForumsDrive();
  const res = await DOS.fileLoad(fDrive, '/', FORUMS_DIR + '/' + code + '.txt', 'system');
  if (!res.success || !res.content) return [];
  const list = [];
  for (const line of res.content.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const p = line.split('|');
    list.push({
      stick:   p[0] === '1' ? 1 : 0,
      date:    p[1] || '',
      topic:   p[2] || '(no title)',
      poster:  p[3] || '',
      msgnum:  parseInt(p[4], 10) || 0,
      replies: parseInt(p[5], 10) || 0,
      starter: p[6] || '',
      lock:    p[7] === '1' ? 1 : 0
    });
  }
  list.sort((a, b) => {
    if (a.stick !== b.stick) return b.stick - a.stick;
    return b.date.localeCompare(a.date);
  });
  return list;
}

async function saveBoardThreads(code, threads) {
  threads.sort((a, b) => {
    if (a.stick !== b.stick) return b.stick - a.stick;
    return b.date.localeCompare(a.date);
  });
  const text = threads.map(t =>
    [t.stick ? 1 : 0, t.date, t.topic, t.poster, t.msgnum, t.replies, t.starter, t.lock ? 1 : 0].join('|')
  ).join('\n') + (threads.length ? '\n' : '');
  await saveForumFile(FORUMS_DIR + '/' + code + '.txt', text, 'system');
}

function canReadBoard(board, viewer) {
  if (!board) return false;
  if (viewer && viewer.banned) return false;
  if (board.membersonly && !(viewer && viewer.userKey)) return false;
  const rank = viewer ? viewer.rank : 'Qandy User';
  if (board.minrank === 99) return rank === 'Admin';
  if (board.minrank === 98) return isStaffRank(rank);
  if (board.minrank === 97) return rank === 'DevTeam' || rank === 'Admin';
  return true;
}

function canPostBoard(board, viewer, isNewTopic) {
  if (!viewer || !viewer.userKey) return { ok: false, error: 'Please log in to post.' };
  if (viewer.banned) return { ok: false, error: 'Your account is banned.' };
  if (viewer.muted) return { ok: false, error: 'You are muted and cannot post or reply.' };
  if (!canReadBoard(board, viewer)) return { ok: false, error: 'Access denied to this board.' };
  if (board.readonly === 2 && !isStaffRank(viewer.rank)) {
    return { ok: false, error: 'Only Moderators or Admins may post in this board.' };
  }
  if (board.readonly === 1 && isNewTopic && !isStaffRank(viewer.rank)) {
    return { ok: false, error: 'Only Moderators or Admins may start new topics here.' };
  }
  return { ok: true };
}

async function resolveViewer(req, session) {
  const players = getPlayerIndex();
  const cookieUser = resolveAuthCookieFn ? await resolveAuthCookieFn(req, 'forums') : null;

  if (cookieUser && cookieUser.banned) {
    if (session) players.delete(session);
    if (revokeAuthCookieFn) await revokeAuthCookieFn(req, null, 'forums');
    return { banned: true, kicked: true };
  }

  if (!cookieUser) {
    if (session && players.has(session)) {
      const old = players.get(session);
      if (old && old.drive === 'forums') players.delete(session);
    }
    return null;
  }

  let activeSession = session;
  let p = activeSession ? players.get(activeSession) : null;

  if (!p || p.drive !== 'forums' || p.userKey !== cookieUser.userKey) {
    activeSession = crypto.randomBytes(12).toString('hex');
    const nowMs = Date.now();
    const nowTs = DOS.timestamp();
    p = {
      drive:      'forums',
      fullPath:   null,
      map:        '',
      z:          0,
      item:       'Sa',
      avatar:     '',
      pubId:      '',
      username:   cookieUser.username,
      userKey:    cookieUser.userKey,
      status:     cookieUser.status || 'player',
      created:    cookieUser.created || nowTs,
      lastLogin:  nowTs,
      tickMs:     0,
      idleOffMs:  86400000,
      lastSeen:   nowMs,
      lastActive: nowMs
    };
    players.set(activeSession, p);
    await onPlayerLogin(p);
  } else {
    p.lastSeen   = Date.now();
    p.lastActive = p.lastSeen;
  }

  let prof = await loadProfile(p.userKey);
  const pDriveObj = DOS.getDrive(getProfileDrive());
  if (!prof) {
    prof = {
      username: p.username || p.userKey,
      rank: 'Qandy User',
      status: p.status || 'player',
      signature: '',
      avatar: '',
      avatarBg: '',
      created: p.created || DOS.timestamp(),
      lastLogin: DOS.timestamp()
    };
    if (pDriveObj && !pDriveObj.readOnly) {
      await saveProfile(p.userKey, prof);
    }
  }

  const stInfo = parseStatusFn(prof.status);
  if (stInfo.expired) {
    prof.status = 'player';
    p.status = 'player';
    if (pDriveObj && !pDriveObj.readOnly) {
      await saveProfile(p.userKey, prof);
    }
  } else {
    p.status = prof.status;
  }

  if (stInfo.type === 'ban') {
    players.delete(activeSession);
    getKickedMap().set(activeSession, { msg: 'S^LO--LE22^S', at: Date.now() });
    if (kickPlayerHook) await kickPlayerHook(p, activeSession);
    return { banned: true, kicked: true };
  }

  return {
    session:       activeSession,
    userKey:       p.userKey,
    username:      prof.username || p.username || p.userKey,
    rank:          normalizeRank(prof.rank),
    status:        prof.status,
    muted:         stInfo.type === 'mute',
    banned:        false,
    signature:     prof.signature || '',
    avatar:        prof.avatar || '',
    avatarBg:      prof.avatarBg || '',
    prevLastLogin: p.prevLastLogin || ''
  };
}

async function kickUserSessions(targetKey, msg) {
  const players = getPlayerIndex();
  const kicked  = getKickedMap();
  const key = String(targetKey || '').toLowerCase();
  for (const [sess, p] of Array.from(players.entries())) {
    if (p && p.userKey === key) {
      players.delete(sess);
      kicked.set(sess, { msg: msg || 'S^LO--^S', at: Date.now() });
      if (kickPlayerHook) await kickPlayerHook(p, sess);
    }
  }
}

// ── Main HTTP Request Handler (FORUM:...) ─────────────────────────────────────

async function handleRequest(req, res, rawPayload, session) {
  function send(ok, data) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(Object.assign({ ok: !!ok }, data || {})));
  }

  if (!getForumsDrive()) {
    return send(false, { error: 'Forums drive (forums:/) is not mounted.' });
  }

  let body;
  try {
    body = JSON.parse(rawPayload);
  } catch (e) {
    return send(false, { error: 'Invalid FORUM request payload.' });
  }

  const action = String(body.action || '').toLowerCase();
  const viewer = await resolveViewer(req, session);
  if (viewer && viewer.kicked) {
    return send(false, { error: 'Your account is banned.', kicked: true });
  }

  try {
    switch (action) {
      case 'init': {
        const [cats, boards] = await Promise.all([loadCategories(), loadBoards()]);
        const visibleBoards = [];
        for (const b of boards) {
          if (!canReadBoard(b, viewer)) continue;
          const lib = await loadBoardLib(b.code);
          visibleBoards.push(Object.assign({}, b, {
            topics:   lib.topics   || 0,
            replies:  lib.replies  || 0,
            lastdate: lib.lastdate || '',
            lastpost: lib.lastpost || ''
          }));
        }

        return send(true, {
          session: viewer ? viewer.session : null,
          user: viewer ? {
            username:  viewer.username,
            rank:      viewer.rank,
            isStaff:   isStaffRank(viewer.rank),
            isAdmin:   viewer.rank === 'Admin',
            muted:     viewer.muted,
            status:    viewer.status,
            avatar:    viewer.avatar,
            avatarBg:  viewer.avatarBg,
            signature: viewer.signature
          } : null,
          categories: cats,
          boards: visibleBoards
        });
      }

      case 'board': {
        const code = String(body.code || '').toLowerCase();
        const boards = await loadBoards();
        const board = boards.find(b => b.code === code);
        if (!board || !canReadBoard(board, viewer)) {
          return send(false, { error: 'Board not found or access denied.' });
        }
        const threads = await loadBoardThreads(code);
        const page = Math.max(1, parseInt(body.page, 10) || 1);
        const totalPages = Math.max(1, Math.ceil(threads.length / THREADS_PER_PG));
        const curPage = Math.min(page, totalPages);
        const start = (curPage - 1) * THREADS_PER_PG;

        return send(true, {
          board,
          page: curPage,
          totalPages,
          totalThreads: threads.length,
          threads: threads.slice(start, start + THREADS_PER_PG)
        });
      }

      case 'thread': {
        const code = String(body.code || '').toLowerCase();
        const msgnum = parseInt(body.msgnum, 10);
        const boards = await loadBoards();
        const board = boards.find(b => b.code === code);
        if (!board || !canReadBoard(board, viewer)) {
          return send(false, { error: 'Board not found or access denied.' });
        }
        const threads = await loadBoardThreads(code);
        const thread = threads.find(t => t.msgnum === msgnum);
        if (!thread) return send(false, { error: 'Thread not found.' });

        const page = Math.max(1, parseInt(body.page, 10) || 1);
        const totalPosts = thread.replies + 1;
        const totalPages = Math.max(1, Math.ceil(totalPosts / POSTS_PER_PG));
        const curPage = Math.min(page, totalPages);
        const startIdx = (curPage - 1) * POSTS_PER_PG;
        const endIdx = Math.min(thread.replies, startIdx + POSTS_PER_PG - 1);

        const fDrive = getForumsDrive();
        const posts = [];
        const profileCache = new Map();

        for (let idx = startIdx; idx <= endIdx; idx++) {
          const pRes = await DOS.fileLoad(fDrive, '/', `${FORUMS_DIR}/${code}/msg-${msgnum}-${idx}.txt`, 'system');
          if (!pRes.success) continue;
          const lines = String(pRes.content || '').split(/\r?\n/);
          const title  = lines[0] || '';
          const author = lines[1] || 'Unknown';
          const date   = lines[2] || '';
          const text   = lines.slice(3).join('\n');

          const aKey = author.toLowerCase();
          if (!profileCache.has(aKey)) {
            const prof = await loadProfile(aKey);
            profileCache.set(aKey, prof ? {
              rank:      normalizeRank(prof.rank),
              signature: prof.signature || '',
              avatar:    prof.avatar || '',
              avatarBg:  prof.avatarBg || ''
            } : { rank: 'Qandy User', signature: '', avatar: '', avatarBg: '' });
          }
          const aInfo = profileCache.get(aKey);
          posts.push({
            idx,
            title,
            author,
            date,
            body: text,
            rank: aInfo.rank,
            signature: aInfo.signature,
            avatar: aInfo.avatar,
            avatarBg: aInfo.avatarBg
          });
        }

        return send(true, {
          board,
          thread,
          page: curPage,
          totalPages,
          totalPosts,
          posts
        });
      }

      case 'tos': {
        const tRes = await getTosText();
        return send(true, { tos: tRes.tos, missing: !!tRes.missing });
      }

      case 'saveavatar': {
        if (!viewer || !viewer.userKey) return send(false, { error: 'Login required.' });
        if (viewer.muted) return send(false, { error: 'Muted users cannot update their avatar.' });
        const prof = await loadProfile(viewer.userKey);
        if (!prof) return send(false, { error: 'Profile not found.' });

        if (body.avatar !== undefined) {
          const av = String(body.avatar || '').split('-')[0].trim();
          if (av !== '' && !VALID_AVATAR_RE.test(av)) {
            return send(false, { error: 'Invalid avatar format.' });
          }
          prof.avatar = av;
        }

        if (body.avatarBg !== undefined) {
          const bg = String(body.avatarBg || '').trim();
          if (bg !== '' && !VALID_BG_PRESETS.has(bg) && !VALID_BG_TILES_RE.test(bg)) {
            return send(false, { error: 'Invalid avatar background.' });
          }
          prof.avatarBg = bg;
        }

        await saveProfile(viewer.userKey, prof);
        return send(true, {
          avatar:   prof.avatar || '',
          avatarBg: prof.avatarBg || ''
        });
      }

      case 'search': {
        const rawQ        = String(body.q || '').trim();
        const boardFilter = String(body.board || '').trim().toLowerCase();
        const userFilter  = String(body.user || '').trim().toLowerCase();
        const newOnly     = !!body.newOnly;
        const recentOnly  = !!body.recentOnly;
        const searchWords = sanitizeSearchWords(rawQ);

        if (rawQ && searchWords.length === 0 && !userFilter && !newOnly && !recentOnly) {
          return send(false, { error: 'Keywords must contain at least 3 alphanumeric characters.' });
        }
        if (!searchWords.length && !userFilter && !newOnly && !recentOnly && !boardFilter) {
          return send(false, { error: 'Enter keywords (3+ characters), a username, or choose New Posts.' });
        }

        const boards = await loadBoards();
        const readableBoards = new Map();
        for (const b of boards) {
          if (canReadBoard(b, viewer)) readableBoards.set(b.code, b);
        }

        if (boardFilter && !readableBoards.has(boardFilter)) {
          return send(false, { error: 'Board not found or access denied.' });
        }

        const sinceDate = (newOnly && viewer && viewer.prevLastLogin) ? viewer.prevLastLogin : '';
        const sinceDay  = sinceDate ? sinceDate.slice(0, 8) : '';

        const allDays = await listSearchDaysDesc();
        const curDay  = (body.cursor && /^\d{8}$/.test(String(body.cursor.day || '')))
          ? String(body.cursor.day)
          : null;
        const curSkip = (body.cursor && body.cursor.skip > 0)
          ? (parseInt(body.cursor.skip, 10) || 0)
          : 0;

        let startFileIdx = 0;
        if (curDay) {
          startFileIdx = allDays.findIndex(d => d <= curDay);
          if (startFileIdx === -1) startFileIdx = allDays.length;
        }

        const results = [];
        let hasMore = false;
        let nextCursor = null;

        for (let di = startFileIdx; di < allDays.length; di++) {
          const dayKey = allDays[di];
          if (sinceDay && dayKey < sinceDay) break;

          const dayEntries = await loadSearchDayEntries(dayKey);
          const skipTarget = (curDay && dayKey === curDay) ? curSkip : 0;
          let matchedInDay = 0;
          let hitSinceCutoff = false;

          for (let i = 0; i < dayEntries.length; i++) {
            const entry = dayEntries[i];

            if (sinceDate && entry.date <= sinceDate) {
              hitSinceCutoff = true;
              break;
            }

            const boardObj = readableBoards.get(entry.code);
            if (!boardObj) continue;
            if (boardFilter && entry.code !== boardFilter) continue;
            if (userFilter && entry.authorKey !== userFilter) continue;

            if (searchWords.length > 0) {
              const titleKw = extractKeywords(entry.topic);
              const haystack = ' ' + entry.keywords + (titleKw ? (' ' + titleKw) : '') + ' ';
              let allMatched = true;
              for (let k = 0; k < searchWords.length; k++) {
                if (haystack.indexOf(' ' + searchWords[k]) === -1) {
                  allMatched = false;
                  break;
                }
              }
              if (!allMatched) continue;
            }

            if (matchedInDay < skipTarget) {
              matchedInDay++;
              continue;
            }

            if (results.length < SEARCH_PER_PG) {
              results.push({
                code:       entry.code,
                boardName:  boardObj.name,
                msgnum:     entry.msgnum,
                idx:        entry.idx,
                threadPage: Math.floor(entry.idx / POSTS_PER_PG) + 1,
                topic:      entry.topic,
                author:     entry.author,
                date:       entry.date
              });
              matchedInDay++;
            } else {
              // Found a 21st match -> we know another page exists, stop immediately
              hasMore = true;
              nextCursor = { day: dayKey, skip: matchedInDay };
              break;
            }
          }

          if (hasMore || hitSinceCutoff) break;
        }

        const page = Math.max(1, parseInt(body.page, 10) || 1);
        return send(true, {
          page,
          hasMore,
          nextCursor,
          sinceDate,
          results
        });
      }

      case 'post': {
        const code = String(body.code || '').toLowerCase();
        const title = cleanSingleLine(body.title, 60);
        const text  = cleanBodyText(body.body, 8000);
        if (!title) return send(false, { error: 'Please enter a topic title.' });
        if (!text)  return send(false, { error: 'Please enter a message.' });

        return await enqueueBoard(code, async () => {
          const boards = await loadBoards();
          const board = boards.find(b => b.code === code);
          const perm = canPostBoard(board, viewer, true);
          if (!perm.ok) return send(false, { error: perm.error });

          const threads = await loadBoardThreads(code);
          const dup = threads.find(t => t.topic === title && t.starter.toLowerCase() === viewer.userKey);
          if (dup) return send(false, { error: 'You already posted a topic with that title here.' });

          const lib = await loadBoardLib(code);
          const msgnum = lib.nextmsg || 1;
          const ts = DOS.timestamp();

          lib.topics   = (lib.topics || 0) + 1;
          lib.nextmsg  = msgnum + 1;
          lib.lastdate = ts;
          lib.lastpost = viewer.username;

          threads.unshift({
            stick: 0, date: ts, topic: title, poster: viewer.username,
            msgnum, replies: 0, starter: viewer.username, lock: 0
          });

          const fileContent = `${title}\n${viewer.username}\n${ts}\n${text}`;
          await saveForumFile(`${FORUMS_DIR}/${code}/msg-${msgnum}-0.txt`, fileContent, viewer.username);
          await saveBoardThreads(code, threads);
          await saveBoardLib(code, lib);

          await addSearchEntry({
            date:      ts,
            section:   'forums',
            code:      board.code,
            action:    'read',
            msgnum:    msgnum,
            idx:       0,
            minrank:   board.minrank || 0,
            topic:     title,
            author:    viewer.username,
            authorKey: viewer.userKey,
            keywords:  extractKeywords(text)
          });

          return send(true, { msgnum });
        });
      }

      case 'reply': {
        const code = String(body.code || '').toLowerCase();
        const msgnum = parseInt(body.msgnum, 10);
        const text = cleanBodyText(body.body, 8000);
        if (!text) return send(false, { error: 'Please enter a reply.' });

        return await enqueueBoard(code, async () => {
          const boards = await loadBoards();
          const board = boards.find(b => b.code === code);
          const perm = canPostBoard(board, viewer, false);
          if (!perm.ok) return send(false, { error: perm.error });

          const threads = await loadBoardThreads(code);
          const thread = threads.find(t => t.msgnum === msgnum);
          if (!thread) return send(false, { error: 'Thread not found.' });
          if (thread.lock && !isStaffRank(viewer.rank)) {
            return send(false, { error: 'This thread is locked.' });
          }

          const fDrive = getForumsDrive();
          if (thread.replies >= 0) {
            const lastRes = await DOS.fileLoad(fDrive, '/', `${FORUMS_DIR}/${code}/msg-${msgnum}-${thread.replies}.txt`, 'system');
            if (lastRes.success) {
              const lLines = String(lastRes.content || '').split(/\r?\n/);
              if ((lLines[1] || '').toLowerCase() === viewer.userKey && lLines.slice(3).join('\n').trim() === text) {
                return send(false, { error: 'Duplicate reply detected.' });
              }
            }
          }

          const nextReply = thread.replies + 1;
          const ts = DOS.timestamp();
          const lib = await loadBoardLib(code);
          lib.replies  = (lib.replies || 0) + 1;
          lib.lastdate = ts;
          lib.lastpost = viewer.username;

          thread.replies = nextReply;
          thread.date    = ts;
          thread.poster  = viewer.username;

          const fileContent = `Re: ${thread.topic}\n${viewer.username}\n${ts}\n${text}`;
          await saveForumFile(`${FORUMS_DIR}/${code}/msg-${msgnum}-${nextReply}.txt`, fileContent, viewer.username);
          await saveBoardThreads(code, threads);
          await saveBoardLib(code, lib);

          await addSearchEntry({
            date:      ts,
            section:   'forums',
            code:      board.code,
            action:    'read',
            msgnum:    msgnum,
            idx:       nextReply,
            minrank:   board.minrank || 0,
            topic:     thread.topic,
            author:    viewer.username,
            authorKey: viewer.userKey,
            keywords:  extractKeywords(text)
          });

          return send(true, { replyIdx: nextReply, totalPages: Math.max(1, Math.ceil((nextReply + 1) / POSTS_PER_PG)) });
        });
      }

      case 'editpost': {
        const code = String(body.code || '').toLowerCase();
        const msgnum = parseInt(body.msgnum, 10);
        const idx = parseInt(body.idx, 10);
        const text = cleanBodyText(body.body, 8000);
        const newTitle = body.title !== undefined ? cleanSingleLine(body.title, 60) : null;
        if (!text) return send(false, { error: 'Message cannot be empty.' });
        if (!viewer || !viewer.userKey) return send(false, { error: 'Login required.' });
        if (viewer.muted) return send(false, { error: 'Muted users cannot edit posts.' });

        return await enqueueBoard(code, async () => {
          const boards = await loadBoards();
          const board = boards.find(b => b.code === code);
          if (!board || !canReadBoard(board, viewer)) return send(false, { error: 'Access denied.' });

          const threads = await loadBoardThreads(code);
          const thread = threads.find(t => t.msgnum === msgnum);
          if (!thread) return send(false, { error: 'Thread not found.' });

          const fDrive = getForumsDrive();
          const pathRel = `${FORUMS_DIR}/${code}/msg-${msgnum}-${idx}.txt`;
          const pRes = await DOS.fileLoad(fDrive, '/', pathRel, 'system');
          if (!pRes.success) return send(false, { error: 'Post not found.' });

          const lines  = String(pRes.content || '').split(/\r?\n/);
          const title  = (idx === 0 && newTitle) ? newTitle : (lines[0] || '');
          const author = lines[1] || '';
          const date   = lines[2] || DOS.timestamp();

          const isAuthor = author.toLowerCase() === viewer.userKey;
          if (!isStaffRank(viewer.rank) && !(isAuthor && !thread.lock)) {
            return send(false, { error: 'Permission denied.' });
          }

          await saveForumFile(pathRel, `${title}\n${author}\n${date}\n${text}`, author);

          const topicRenamed = (idx === 0 && newTitle && newTitle !== thread.topic);
          if (topicRenamed) {
            thread.topic = newTitle;
            await saveBoardThreads(code, threads);
          }

          const postDayKey = dayKeyFromDate(date);
          const updatedKeywords = extractKeywords(text);
          await updateSearchDayEntries(postDayKey, entries => {
            let changed = false;
            for (const e of entries) {
              if (e.code === code && e.msgnum === msgnum && e.idx === idx) {
                if (topicRenamed) e.topic = newTitle;
                e.keywords = updatedKeywords;
                changed = true;
              } else if (topicRenamed && e.code === code && e.msgnum === msgnum) {
                e.topic = newTitle;
                changed = true;
              }
            }
            return changed;
          });

          if (topicRenamed && thread.replies > 0) {
            const replyDays = new Set();
            for (let r = 1; r <= thread.replies; r++) {
              const rRes = await DOS.fileLoad(fDrive, '/', `${FORUMS_DIR}/${code}/msg-${msgnum}-${r}.txt`, 'system');
              if (rRes.success) {
                const rDate = String(rRes.content || '').split(/\r?\n/)[2];
                if (rDate) {
                  const rDay = dayKeyFromDate(rDate);
                  if (rDay !== postDayKey) replyDays.add(rDay);
                }
              }
            }
            for (const rDay of replyDays) {
              await updateSearchDayEntries(rDay, entries => {
                let changed = false;
                for (const e of entries) {
                  if (e.code === code && e.msgnum === msgnum) {
                    e.topic = newTitle;
                    changed = true;
                  }
                }
                return changed;
              });
            }
          }

          return send(true, {});
        });
      }

      case 'delreply': {
        if (!viewer || !isStaffRank(viewer.rank)) return send(false, { error: 'Moderator access required.' });
        const code = String(body.code || '').toLowerCase();
        const msgnum = parseInt(body.msgnum, 10);
        const idx = parseInt(body.idx, 10);
        if (isNaN(idx) || idx < 1) return send(false, { error: 'Cannot delete the opening post; delete the thread instead.' });

        return await enqueueBoard(code, async () => {
          const threads = await loadBoardThreads(code);
          const thread = threads.find(t => t.msgnum === msgnum);
          if (!thread || idx > thread.replies) return send(false, { error: 'Reply not found.' });

          const fDrive = getForumsDrive();
          const oldReplies = thread.replies;
          const delPath = `${FORUMS_DIR}/${code}/msg-${msgnum}-${idx}.txt`;
          const delRes  = await DOS.fileLoad(fDrive, '/', delPath, 'system');
          const delDate = delRes.success ? String(delRes.content || '').split(/\r?\n/)[2] : '';
          await deleteForumFile(delPath);

          const shiftsByDay = new Map(); // dayKey -> Array<{ oldId, newId }>
          for (let j = idx + 1; j <= oldReplies; j++) {
            const nextFile = await DOS.fileLoad(fDrive, '/', `${FORUMS_DIR}/${code}/msg-${msgnum}-${j}.txt`, 'system');
            if (nextFile.success) {
              await saveForumFile(`${FORUMS_DIR}/${code}/msg-${msgnum}-${j - 1}.txt`, nextFile.content, 'system');
              await deleteForumFile(`${FORUMS_DIR}/${code}/msg-${msgnum}-${j}.txt`);
              const rDate = String(nextFile.content || '').split(/\r?\n/)[2];
              const rDay  = dayKeyFromDate(rDate);
              if (!shiftsByDay.has(rDay)) shiftsByDay.set(rDay, []);
              shiftsByDay.get(rDay).push({ oldId: `${msgnum}-${j}`, newId: `${msgnum}-${j - 1}` });
            }
          }

          thread.replies = Math.max(0, oldReplies - 1);
          const lib = await loadBoardLib(code);
          lib.replies = Math.max(0, (lib.replies || 0) - 1);
          await saveBoardThreads(code, threads);
          await saveBoardLib(code, lib);

          if (delDate) {
            const remMap = new Map([[dayKeyFromDate(delDate), [{ code, targetId: `${msgnum}-${idx}` }]]]);
            await removeSearchEntriesByDay(remMap);
          }
          for (const [sDay, shifts] of shiftsByDay.entries()) {
            const mapOldToNew = new Map(shifts.map(s => [s.oldId, s.newId]));
            await updateSearchDayEntries(sDay, entries => {
              let changed = false;
              for (const e of entries) {
                if (e.code === code && mapOldToNew.has(e.targetId)) {
                  const nextId = mapOldToNew.get(e.targetId);
                  e.targetId = nextId;
                  e.idx = parseInt(nextId.split('-')[1], 10);
                  changed = true;
                }
              }
              return changed;
            });
          }

          return send(true, {});
        });
      }

      case 'delthread': {
        if (!viewer || !isStaffRank(viewer.rank)) return send(false, { error: 'Moderator access required.' });
        const code = String(body.code || '').toLowerCase();
        const msgnum = parseInt(body.msgnum, 10);

        return await enqueueBoard(code, async () => {
          const threads = await loadBoardThreads(code);
          const idx = threads.findIndex(t => t.msgnum === msgnum);
          if (idx === -1) return send(false, { error: 'Thread not found.' });
          const removed = threads.splice(idx, 1)[0];

          const fDrive = getForumsDrive();
          const remMap = new Map();
          for (let r = 0; r <= removed.replies; r++) {
            const rel = `${FORUMS_DIR}/${code}/msg-${msgnum}-${r}.txt`;
            const pRes = await DOS.fileLoad(fDrive, '/', rel, 'system');
            if (pRes.success) {
              const pDate = String(pRes.content || '').split(/\r?\n/)[2] || removed.date;
              const dKey = dayKeyFromDate(pDate);
              if (!remMap.has(dKey)) remMap.set(dKey, []);
              remMap.get(dKey).push({ code, targetId: `${msgnum}-${r}` });
            }
            await deleteForumFile(rel);
          }
          const lib = await loadBoardLib(code);
          lib.topics  = Math.max(0, (lib.topics || 0) - 1);
          lib.replies = Math.max(0, (lib.replies || 0) - removed.replies);
          await saveBoardThreads(code, threads);
          await saveBoardLib(code, lib);
          await removeSearchEntriesByDay(remMap);

          return send(true, {});
        });
      }

      case 'stick':
      case 'lock': {
        if (!viewer || !isStaffRank(viewer.rank)) return send(false, { error: 'Moderator access required.' });
        const code = String(body.code || '').toLowerCase();
        const msgnum = parseInt(body.msgnum, 10);

        return await enqueueBoard(code, async () => {
          const threads = await loadBoardThreads(code);
          const thread = threads.find(t => t.msgnum === msgnum);
          if (!thread) return send(false, { error: 'Thread not found.' });
          if (action === 'stick') thread.stick = thread.stick ? 0 : 1;
          else thread.lock = thread.lock ? 0 : 1;
          await saveBoardThreads(code, threads);
          return send(true, { stick: thread.stick, lock: thread.lock });
        });
      }

      case 'move': {
        if (!viewer || !isStaffRank(viewer.rank)) return send(false, { error: 'Moderator access required.' });
        const srcCode  = String(body.code || '').toLowerCase();
        const destCode = String(body.destCode || '').toLowerCase();
        const msgnum   = parseInt(body.msgnum, 10);
        if (!destCode || srcCode === destCode) return send(false, { error: 'Choose a different destination board.' });

        return await enqueueBoard('__move__', async () => {
          const boards = await loadBoards();
          if (!boards.some(b => b.code === srcCode) || !boards.some(b => b.code === destCode)) {
            return send(false, { error: 'Source or destination board not found.' });
          }

          const srcThreads = await loadBoardThreads(srcCode);
          const idx = srcThreads.findIndex(t => t.msgnum === msgnum);
          if (idx === -1) return send(false, { error: 'Thread not found.' });
          const moved = srcThreads.splice(idx, 1)[0];

          const srcLib  = await loadBoardLib(srcCode);
          const destLib = await loadBoardLib(destCode);
          const newMsgNum = destLib.nextmsg || 1;
          destLib.nextmsg = newMsgNum + 1;
          destLib.topics  = (destLib.topics || 0) + 1;
          destLib.replies = (destLib.replies || 0) + moved.replies;
          destLib.lastdate = moved.date;
          destLib.lastpost = moved.poster;

          srcLib.topics  = Math.max(0, (srcLib.topics || 0) - 1);
          srcLib.replies = Math.max(0, (srcLib.replies || 0) - moved.replies);

          const destBoard = boards.find(b => b.code === destCode);
          const fDrive = getForumsDrive();
          const remMap = new Map();
          const adds = [];

          for (let r = 0; r <= moved.replies; r++) {
            const oldRel = `${FORUMS_DIR}/${srcCode}/msg-${msgnum}-${r}.txt`;
            const newRel = `${FORUMS_DIR}/${destCode}/msg-${newMsgNum}-${r}.txt`;
            const fRes = await DOS.fileLoad(fDrive, '/', oldRel, 'system');
            if (fRes.success) {
              await saveForumFile(newRel, fRes.content, 'system');
              await deleteForumFile(oldRel);

              const lines  = String(fRes.content || '').split(/\r?\n/);
              const author = lines[1] || 'Unknown';
              const pDate  = lines[2] || moved.date;
              const body   = lines.slice(3).join('\n');
              const dKey   = dayKeyFromDate(pDate);

              if (!remMap.has(dKey)) remMap.set(dKey, []);
              remMap.get(dKey).push({ code: srcCode, targetId: `${msgnum}-${r}` });

              adds.push({
                date:      pDate,
                section:   'forums',
                code:      destCode,
                action:    'read',
                msgnum:    newMsgNum,
                idx:       r,
                minrank:   destBoard ? (destBoard.minrank || 0) : 0,
                topic:     moved.topic,
                author:    author,
                authorKey: author.toLowerCase(),
                keywords:  extractKeywords(body)
              });
            }
          }

          const destThreads = await loadBoardThreads(destCode);
          destThreads.unshift(Object.assign({}, moved, { msgnum: newMsgNum }));

          await saveBoardThreads(srcCode, srcThreads);
          await saveBoardLib(srcCode, srcLib);
          await saveBoardThreads(destCode, destThreads);
          await saveBoardLib(destCode, destLib);

          await removeSearchEntriesByDay(remMap);
          for (const a of adds) await addSearchEntry(a);

          return send(true, { destCode, msgnum: newMsgNum });
        });
      }

      case 'profile': {
        const targetName = String(body.username || '').trim();
        const targetKey  = targetName.toLowerCase();
        if (!targetKey) return send(false, { error: 'Username required.' });

        const prof = await loadProfile(targetKey);
        if (!prof) return send(false, { error: 'User profile not found.' });

        const st = parseStatusFn(prof.status);
        return send(true, {
          profile: {
            username:   prof.username || targetName,
            rank:       normalizeRank(prof.rank),
            status:     st.expired ? 'player' : prof.status,
            statusType: st.expired ? 'player' : st.type,
            signature:  prof.signature || '',
            avatar:     prof.avatar || '',
            avatarBg:   prof.avatarBg || '',
            created:    prof.created || '',
            lastLogin:  prof.lastLogin || ''
          }
        });
      }

      case 'savesig': {
        if (!viewer || !viewer.userKey) return send(false, { error: 'Login required.' });
        if (viewer.muted) return send(false, { error: 'Muted users cannot edit their signature.' });
        const sig = cleanBodyText(body.signature, 255);
        const prof = await loadProfile(viewer.userKey);
        if (!prof) return send(false, { error: 'Profile not found.' });
        prof.signature = sig;
        await saveProfile(viewer.userKey, prof);
        return send(true, { signature: sig });
      }

      case 'setstatus': {
        if (!viewer || !isStaffRank(viewer.rank)) return send(false, { error: 'Moderator access required.' });
        const targetKey = String(body.username || '').trim().toLowerCase();
        const kind = String(body.kind || '').toLowerCase();
        if (!targetKey || !['mute', 'unmute', 'ban', 'unban'].includes(kind)) {
          return send(false, { error: 'Invalid status action.' });
        }
        const prof = await loadProfile(targetKey);
        if (!prof) return send(false, { error: 'User profile not found.' });

        const targetRank = normalizeRank(prof.rank);
        if (targetKey === viewer.userKey) return send(false, { error: 'You cannot mute or ban yourself.' });
        if (targetRank === 'Admin' && viewer.rank !== 'Admin') {
          return send(false, { error: 'Only an Admin can change an Admin status.' });
        }

        let newStatus = 'player';
        if (kind === 'mute' || kind === 'ban') {
          const parsed = parseDurationFn(kind, body.duration);
          if (!parsed.ok) return send(false, { error: parsed.error });
          newStatus = parsed.status;
        }

        prof.status = newStatus;
        await saveProfile(targetKey, prof);

        if (kind === 'ban' || kind === 'unban') {
          const authDrive = getUserAuthDrive('forums');
          if (authDrive) {
            if (loadUserAuthFn && saveUserAuthFn) {
              const uLoad = await loadUserAuthFn(authDrive, targetKey);
              if (uLoad.success && uLoad.record) {
                uLoad.record.status = newStatus;
                await saveUserAuthFn(authDrive, targetKey, uLoad.record, false);
              }
            } else {
              const uLoad = await DOS.fileLoad(authDrive, '/', 'u/user-' + targetKey, 'system');
              if (uLoad.success && uLoad.content) {
                try {
                  const uRec = JSON.parse(uLoad.content);
                  uRec.status = newStatus;
                  await DOS.fileSave(authDrive, '/', 'u/user-' + targetKey, JSON.stringify(uRec, null, 2), 'system', 'system');
                } catch (e) {}
              }
            }
          }
        }

        await kickUserSessions(targetKey, kind === 'ban' ? 'S^LO--LE22^S' : 'S^LO--^S');
        return send(true, { status: newStatus });
      }

      case 'setrank': {
        if (!viewer || viewer.rank !== 'Admin') return send(false, { error: 'Admin access required.' });
        const targetKey = String(body.username || '').trim().toLowerCase();
        const newRank = String(body.rank || '').trim();
        if (!targetKey || !VALID_RANKS.includes(newRank)) {
          return send(false, { error: 'Valid ranks: ' + VALID_RANKS.join(', ') });
        }
        const prof = await loadProfile(targetKey);
        if (!prof) return send(false, { error: 'User profile not found.' });

        prof.rank = newRank;
        await saveProfile(targetKey, prof);
        await kickUserSessions(targetKey, 'S^LO--^S');
        return send(true, { rank: newRank });
      }

      case 'addboard': {
        if (!viewer || viewer.rank !== 'Admin') return send(false, { error: 'Admin access required.' });
        const catIdx = parseInt(body.catIdx, 10) || 0;
        const name   = cleanSingleLine(body.name, 40);
        const desc   = cleanSingleLine(body.desc, 120);
        const code   = String(body.code || '').trim().toLowerCase();
        const readonly    = parseInt(body.readonly, 10) ? 1 : 0;
        const membersonly = parseInt(body.membersonly, 10) ? 1 : 0;

        if (!name || !VALID_CODE_RE.test(code)) {
          return send(false, { error: 'Board name and lowercase code (2-24 chars: a-z, 0-9, _, -) required.' });
        }

        return await enqueueBoard('__admin__', async () => {
          const boards = await loadBoards();
          if (boards.some(b => b.code === code)) return send(false, { error: 'Board code already exists.' });
          boards.push({ catIdx, name, desc, code, readonly, openforum: 0, minrank: 0, membersonly });
          await saveBoards(boards);
          await saveBoardLib(code, { topics: 0, replies: 0, lastdate: '', lastpost: '', nextmsg: 1 });
          await saveForumFile(`${FORUMS_DIR}/${code}.txt`, '', 'admin');
          return send(true, { code });
        });
      }

      case 'editboard': {
        if (!viewer || viewer.rank !== 'Admin') return send(false, { error: 'Admin access required.' });
        const code   = String(body.code || '').trim().toLowerCase();
        const catIdx = parseInt(body.catIdx, 10) || 0;
        const name   = cleanSingleLine(body.name, 40);
        const desc   = cleanSingleLine(body.desc, 120);
        const readonly    = parseInt(body.readonly, 10) ? 1 : 0;
        const membersonly = parseInt(body.membersonly, 10) ? 1 : 0;

        if (!name) return send(false, { error: 'Board name required.' });

        return await enqueueBoard('__admin__', async () => {
          const boards = await loadBoards();
          const b = boards.find(x => x.code === code);
          if (!b) return send(false, { error: 'Board not found.' });
          b.catIdx = catIdx;
          b.name = name;
          b.desc = desc;
          b.readonly = readonly;
          b.membersonly = membersonly;
          await saveBoards(boards);
          return send(true, {});
        });
      }

      case 'moveboard': {
        if (!viewer || viewer.rank !== 'Admin') return send(false, { error: 'Admin access required.' });
        const code = String(body.code || '').trim().toLowerCase();
        const dir  = body.dir === 'up' ? -1 : 1;

        return await enqueueBoard('__admin__', async () => {
          const boards = await loadBoards();
          const idx = boards.findIndex(b => b.code === code);
          if (idx === -1) return send(false, { error: 'Board not found.' });
          const swapIdx = idx + dir;
          if (swapIdx < 0 || swapIdx >= boards.length) return send(true, {});
          const tmp = boards[idx];
          boards[idx] = boards[swapIdx];
          boards[swapIdx] = tmp;
          await saveBoards(boards);
          return send(true, {});
        });
      }

      case 'delboard': {
        if (!viewer || viewer.rank !== 'Admin') return send(false, { error: 'Admin access required.' });
        const code = String(body.code || '').trim().toLowerCase();
        return await enqueueBoard('__admin__', async () => {
          const boards = await loadBoards();
          const idx = boards.findIndex(b => b.code === code);
          if (idx === -1) return send(false, { error: 'Board not found.' });
          const threads = await loadBoardThreads(code);
          for (const t of threads) {
            for (let r = 0; r <= t.replies; r++) {
              await deleteForumFile(`${FORUMS_DIR}/${code}/msg-${t.msgnum}-${r}.txt`);
            }
          }
          await deleteForumFile(`${FORUMS_DIR}/${code}.txt`);
          await deleteForumFile(`${FORUMS_DIR}/${code}.lib`);
          boards.splice(idx, 1);
          await saveBoards(boards);

          const allDays = await listSearchDaysDesc();
          for (const dKey of allDays) {
            await updateSearchDayEntries(dKey, entries => {
              const prevLen = entries.length;
              for (let i = entries.length - 1; i >= 0; i--) {
                if (entries[i].code === code) entries.splice(i, 1);
              }
              return entries.length !== prevLen;
            });
          }

          return send(true, {});
        });
      }

      default:
        return send(false, { error: 'Unknown FORUM action: ' + action });
    }
  } catch (err) {
    return send(false, { error: err && err.message ? err.message : String(err) });
  }
}

module.exports = {
  init,
  handleRequest,
  onPlayerLogin,
  loadProfile,
  saveProfile,
  getTosText,
  getPublicPost
};