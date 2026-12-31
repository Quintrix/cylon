'use strict';

//
// ──── Qandyland Login, Accounts & Cookie Vault ───────────────────────────────
//
// Manages universal accounts (qandy:/u/user-<name>), persistent multi-account
// login cookies (qandy:/t/<sha256(token)>), Terms of Service lookup, guest
// session migration, and AUTH: requests.
//

const crypto = require('crypto');

const SESSION_COOKIE      = 'q';
const AUTH_TOKEN_TTL_SEC  = 30 * 24 * 60 * 60; // 30 days
const AUTH_TOKEN_TTL_MINS = 30 * 24 * 60;
const MAX_SAVED_ACCOUNTS  = 7;

const AUTH_ERRORS = {
  '03': 'Username must be letters and numbers only.',
  '04': 'Username must be at least 3 characters.',
  '05': 'Username must be under 16 characters.',
  '07': 'Invalid password or email format.',
  '08': 'Password must be at least 4 characters.',
  '09': 'Invalid username or password.',
  '10': 'That username is already taken.',
  '14': 'Server storage error.',
  '16': 'Username must start with a capital letter (A-Z).',
  '17': 'Username cannot start with "guest".',
  '18': 'That username is reserved.',
  '22': 'This account is banned.'
};

let deps = null;

function init(injectedDeps) {
  deps = injectedDeps;
}

// ── Username & Path Normalization (lowercase + user- prefix) ──────────────────

function normalizeUserKey(username) {
  return String(username == null ? '' : username).trim().toLowerCase();
}

function userFilename(username) {
  const key = normalizeUserKey(username);
  return key.startsWith('user-') ? key : ('user-' + key);
}

function getUserAuthPath(userKey) {
  return 'u/' + userFilename(userKey);
}

function getLegacyUserAuthPath(userKey) {
  return 'u/' + normalizeUserKey(userKey).replace(/^user-/, '');
}

function getUserAuthDrive(drive) {
  const DOS = deps.dos;
  const qandyDrive = DOS.resolveDriveName('qandy');
  if (qandyDrive) {
    const qObj = DOS.getDrive(qandyDrive);
    if (qObj && !qObj.readOnly) return qandyDrive;
  }
  if (drive) {
    const dName = DOS.resolveDriveName(drive);
    const dObj = dName ? DOS.getDrive(dName) : null;
    if (dObj && !dObj.readOnly && dObj.type !== 'upstash') return dName;
  }
  const mounted = DOS.mounts();
  for (let i = 0; i < mounted.length; i++) {
    if (!mounted[i].readOnly && mounted[i].type !== 'upstash') return mounted[i].name;
  }
  return null;
}

// ── Record, Status & Password Helpers ─────────────────────────────────────────

function parsePlayerRecord(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const obj = JSON.parse(raw);
    return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : null;
  } catch (e) {
    return null;
  }
}

function serializePlayerRecord(rec) {
  return JSON.stringify(rec, null, 2);
}

function extractAuthFields(rec, fallbackUsername) {
  rec = rec || {};
  return {
    username: String(rec.username || fallbackUsername || '').trim(),
    password: String(rec.password || ''),
    email:    String(rec.email || ''),
    status:   String(rec.status || 'player'),
    created:  String(rec.created || deps.dos.timestamp())
  };
}

function formatTimestampFromMs(ms) {
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  return (
    String(d.getFullYear()) +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    pad(d.getSeconds())
  );
}

function formatTsReadable(ts) {
  if (!ts || ts.length < 14) return ts || '';
  return ts.slice(0, 4) + '-' + ts.slice(4, 6) + '-' + ts.slice(6, 8) + ' ' +
         ts.slice(8, 10) + ':' + ts.slice(10, 12) + ':' + ts.slice(12, 14);
}

function parsePlayerStatus(statusStr) {
  const DOS = deps.dos;
  const s = String(statusStr || 'player').trim();
  if (!s || s === 'player') {
    return { type: 'player', until: null, expired: false };
  }
  const parts = s.split(/\s+/);
  const kind = parts[0].toLowerCase();
  if (kind !== 'ban' && kind !== 'mute') {
    return { type: 'player', until: null, expired: false };
  }
  const until = parts[1] || null;
  if (until && /^\d{14}$/.test(until)) {
    if (DOS.timestamp() >= until) {
      return { type: 'player', until: null, expired: true };
    }
    return { type: kind, until, expired: false };
  }
  return { type: kind, until: null, expired: false };
}

function parseDurationToStatus(kind, rawDuration) {
  if (rawDuration === undefined || rawDuration === null || String(rawDuration).trim() === '') {
    return { ok: true, status: kind };
  }
  const d = String(rawDuration).trim().toLowerCase();
  if (d === '0' || d === 'off' || d === 'none' || d === 'clear' || d === 'unban' || d === 'unmute') {
    return { ok: true, status: 'player' };
  }
  if (d === 'perm' || d === 'permanent' || d === 'forever') {
    return { ok: true, status: kind };
  }
  if (/^\d{14}$/.test(d)) {
    return { ok: true, status: kind + ' ' + d };
  }
  const m = /^(\d+)\s*(s|m|h|d|w)$/i.exec(d);
  if (!m) {
    return { ok: false, error: 'Invalid duration "' + rawDuration + '". Use e.g. 30m, 12h, 7d, 0/off, or omit for permanent.' };
  }
  const n = parseInt(m[1], 10);
  if (n <= 0) return { ok: true, status: 'player' };
  const mult = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 }[m[2].toLowerCase()];
  return { ok: true, status: kind + ' ' + formatTimestampFromMs(Date.now() + n * mult) };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return salt + ':' + hash;
}

function verifyPassword(password, stored) {
  if (!stored || stored.indexOf(':') === -1) return false;
  const parts = stored.split(':');
  const salt = parts[0];
  const expectedHex = parts[1];
  if (!salt || !expectedHex) return false;
  const actualBuf = crypto.scryptSync(String(password), salt, 32);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function validateCredentials(username, password, email, opts) {
  opts = opts || {};
  if (!username || username.length < 3) return '04';
  if (username.length >= 16) return '05';
  if (!/^[A-Za-z0-9]+$/.test(username)) return '03';
  if (!opts.isLogin) {
    if (!/^[A-Z]/.test(username)) return '16';
    if (/^guest/i.test(username)) return '17';
    if (/^(admin|sysop)$/i.test(username)) return '18';
  }
  if (!password || password.length < 4) return '08';
  if (/[\r\n]/.test(password) || password.indexOf('--') !== -1) return '07';
  if (email && (email.length > 120 || /[\r\n]/.test(email) || email.indexOf('--') !== -1 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return '07';
  }
  return null;
}

async function userAuthExists(authDrive, userKey) {
  const DOS = deps.dos;
  const primary = await DOS.fileExists(authDrive, '/', getUserAuthPath(userKey));
  if (!primary.success) return { success: false, exists: false, error: primary.error };
  if (primary.exists) return { success: true, exists: true, path: getUserAuthPath(userKey) };

  const legacyPath = getLegacyUserAuthPath(userKey);
  if (legacyPath !== getUserAuthPath(userKey)) {
    const leg = await DOS.fileExists(authDrive, '/', legacyPath);
    if (!leg.success) return { success: false, exists: false, error: leg.error };
    if (leg.exists) return { success: true, exists: true, path: legacyPath, legacy: true };
  }
  return { success: true, exists: false };
}

async function loadUserAuthRecord(authDrive, userKey) {
  const DOS = deps.dos;
  const primaryPath = getUserAuthPath(userKey);
  const res = await DOS.fileLoad(authDrive, '/', primaryPath, 'system');
  if (res.success) {
    return {
      success: true,
      path: primaryPath,
      legacy: false,
      record: parsePlayerRecord(res.content)
    };
  }
  if (res.error && res.error !== 'file not found') {
    return { success: false, storageError: true, error: res.error };
  }

  const legacyPath = getLegacyUserAuthPath(userKey);
  if (legacyPath !== primaryPath) {
    const legRes = await DOS.fileLoad(authDrive, '/', legacyPath, 'system');
    if (legRes.success) {
      return {
        success: true,
        path: legacyPath,
        legacy: true,
        record: parsePlayerRecord(legRes.content)
      };
    }
    if (legRes.error && legRes.error !== 'file not found') {
      return { success: false, storageError: true, error: legRes.error };
    }
  }

  return { success: false, storageError: false, error: 'file not found' };
}

async function saveUserAuthRecord(authDrive, userKey, authRec, createOnly) {
  const DOS = deps.dos;
  await deps.ensureDirPath(authDrive, 'u');

  if (createOnly) {
    const ex = await userAuthExists(authDrive, userKey);
    if (!ex.success) return { success: false, error: ex.error || 'storage error' };
    if (ex.exists) return { success: false, exists: true, error: 'file already exists' };
  }

  const targetPath = getUserAuthPath(userKey);
  const payload = serializePlayerRecord(extractAuthFields(authRec, userKey));
  const saved = await DOS.fileSave(
    authDrive, '/', targetPath, payload,
    'system', 'system', null,
    createOnly ? { createOnly: true } : undefined
  );

  // Clean up legacy u/<user> file once migrated to u/user-<user>
  if (saved.success && !createOnly) {
    const legacyPath = getLegacyUserAuthPath(userKey);
    if (legacyPath !== targetPath) {
      const legEx = await DOS.fileExists(authDrive, '/', legacyPath);
      if (legEx.success && legEx.exists) {
        await DOS.fileDelete(authDrive, '/', legacyPath, 'system');
      }
    }
  }

  return saved;
}

// ── Cookie & Persistent Multi-Account Vault ───────────────────────────────────

function parseCookies(req) {
  const out = Object.create(null);
  const header = req && req.headers && req.headers.cookie;
  if (!header || typeof header !== 'string') return out;
  const parts = header.split(';');
  for (let i = 0; i < parts.length; i++) {
    const idx = parts[i].indexOf('=');
    if (idx <= 0) continue;
    const k = parts[i].slice(0, idx).trim();
    const v = parts[i].slice(idx + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch (e) { out[k] = v; }
  }
  return out;
}

function isHttpsRequest(req) {
  if (!req) return false;
  if (req.socket && req.socket.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function setAuthCookieHeader(req, res, token, maxAgeSec) {
  if (!res || res.headersSent) return;
  const flags = [
    SESSION_COOKIE + '=' + encodeURIComponent(token || ''),
    'Path=/',
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (typeof maxAgeSec === 'number') {
    flags.push('Max-Age=' + Math.max(0, Math.floor(maxAgeSec)));
  }
  if (isHttpsRequest(req)) {
    flags.push('Secure');
  }
  res.setHeader('Set-Cookie', flags.join('; '));
}

function hashAuthToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken || '')).digest('hex');
}

function normalizeVaultAccounts(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = Object.create(null);
  const out = [];
  for (let i = 0; i < rawList.length; i++) {
    const entry = rawList[i];
    if (!entry || !entry.userKey || !entry.username) continue;
    const uk = normalizeUserKey(entry.userKey);
    if (seen[uk]) continue;
    seen[uk] = true;
    out.push({
      username: String(entry.username).trim(),
      userKey:  uk,
      created:  String(entry.created || ''),
      saved:    !!entry.saved
    });
    if (out.length >= MAX_SAVED_ACCOUNTS) break;
  }
  return out;
}

function publicAccountsList(accounts) {
  return (accounts || []).map(a => ({ username: a.username, saved: !!a.saved }));
}

async function loadAuthVault(req, driveHint) {
  const DOS = deps.dos;
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE];
  if (!rawToken || !/^[a-f0-9]{32,128}$/i.test(rawToken)) return null;

  const authDrive = getUserAuthDrive(driveHint);
  if (!authDrive) return null;

  const tokenHash = hashAuthToken(rawToken);
  const tPath = 't/' + tokenHash;
  const tLoad = await DOS.fileLoad(authDrive, '/', tPath, 'system');
  if (!tLoad.success || !tLoad.content) return null;

  const tRec = parsePlayerRecord(tLoad.content);
  if (!tRec || (tRec.expiresAt && Date.now() > tRec.expiresAt)) {
    await DOS.fileDelete(authDrive, '/', tPath, 'system');
    return null;
  }

  let accounts = normalizeVaultAccounts(tRec.accounts);
  if (!Array.isArray(tRec.accounts) && tRec.userKey) {
    accounts = [{
      username: String(tRec.username || tRec.userKey).trim(),
      userKey:  normalizeUserKey(tRec.userKey),
      created:  String(tRec.created || ''),
      saved:    false
    }];
  }

  return {
    rawToken,
    tokenHash,
    authDrive,
    tRec,
    accounts
  };
}

async function saveAuthVault(req, res, authDrive, rawToken, tRec, accounts) {
  const DOS = deps.dos;
  const token = rawToken || crypto.randomBytes(32).toString('hex');
  const tokenHash = hashAuthToken(token);
  const expTs = 'X' + DOS.futureTimestamp(AUTH_TOKEN_TTL_MINS);
  const payload = JSON.stringify({
    username:  tRec.username || null,
    userKey:   tRec.userKey || null,
    created:   tRec.created || '',
    expiresAt: Date.now() + (AUTH_TOKEN_TTL_SEC * 1000),
    accounts:  normalizeVaultAccounts(accounts)
  });

  await deps.ensureDirPath(authDrive, 't');
  const saveRes = await DOS.fileSave(authDrive, '/', 't/' + tokenHash, payload, 'system', 'system', expTs);
  if (!saveRes.success) return null;

  setAuthCookieHeader(req, res, token, AUTH_TOKEN_TTL_SEC);
  return token;
}

async function issueAuthCookie(req, res, authDrive, userRec, opts) {
  const DOS = deps.dos;
  authDrive = authDrive || getUserAuthDrive(null);
  if (!authDrive || !userRec || !userRec.userKey) return null;
  opts = opts || {};

  const userKey = normalizeUserKey(userRec.userKey);
  const username = String(userRec.username || userKey).trim();
  const created = userRec.created || DOS.timestamp();

  const existing = await loadAuthVault(req, authDrive);
  let accounts = existing ? existing.accounts.slice() : [];
  const prevEntry = accounts.filter(a => a.userKey === userKey)[0];
  const saveUser = (opts.saveUser !== undefined) ? !!opts.saveUser : true;
  const keepSaved = saveUser && ((opts.savePassword !== undefined)
    ? !!opts.savePassword
    : (prevEntry ? !!prevEntry.saved : false));

  accounts = accounts.filter(a => a.userKey !== userKey);
  if (saveUser) {
    accounts.unshift({
      username,
      userKey,
      created,
      saved: keepSaved
    });
    accounts = accounts.slice(0, MAX_SAVED_ACCOUNTS);
  }

  const savedToken = await saveAuthVault(
    req,
    res,
    authDrive,
    existing ? existing.rawToken : null,
    { username, userKey, created },
    accounts
  );
  return {
    token:    savedToken,
    accounts: publicAccountsList(accounts)
  };
}

async function resolveAuthVault(req, driveHint) {
  const vault = await loadAuthVault(req, driveHint);
  if (!vault) return { active: null, accounts: [] };

  let accounts = vault.accounts.slice();
  let active = null;

  if (vault.tRec.userKey) {
    const activeKey = normalizeUserKey(vault.tRec.userKey);
    const uLoad = await loadUserAuthRecord(vault.authDrive, activeKey);
    if (uLoad.success && uLoad.record) {
      const authRec = uLoad.record;
      const gSt = parsePlayerStatus(authRec.status);
      if (gSt.expired) {
        authRec.status = 'player';
        await saveUserAuthRecord(vault.authDrive, activeKey, authRec, false);
      }
      if (gSt.type === 'ban') {
        accounts = accounts.filter(a => a.userKey !== activeKey);
        active = { banned: true, userKey: activeKey };
      } else {
        active = {
          tokenHash: vault.tokenHash,
          userKey:   activeKey,
          username:  String(authRec.username || vault.tRec.username || activeKey).trim(),
          created:   authRec.created || vault.tRec.created || '',
          status:    authRec.status || 'player',
          authRec
        };
      }
    }
  }

  return {
    rawToken:  vault.rawToken,
    tokenHash: vault.tokenHash,
    authDrive: vault.authDrive,
    active,
    accounts
  };
}

async function resolveAuthCookie(req, driveHint) {
  const v = await resolveAuthVault(req, driveHint);
  return v.active;
}

async function revokeAuthCookie(req, res, driveHint) {
  const DOS = deps.dos;
  const vault = await loadAuthVault(req, driveHint);
  if (vault && vault.accounts.length > 0) {
    await saveAuthVault(
      req, res, vault.authDrive, vault.rawToken,
      { username: null, userKey: null, created: '' },
      vault.accounts
    );
    return publicAccountsList(vault.accounts);
  }
  if (vault) {
    await DOS.fileDelete(vault.authDrive, '/', 't/' + vault.tokenHash, 'system');
  }
  setAuthCookieHeader(req, res, '', 0);
  return [];
}

async function forgetAuthAccount(req, res, driveHint, username) {
  const DOS = deps.dos;
  const targetKey = normalizeUserKey(username);
  const vault = await loadAuthVault(req, driveHint);
  if (!vault || !targetKey) return { ok: true, user: null, accounts: [] };

  const nextAccounts = vault.accounts.filter(a => a.userKey !== targetKey);
  const isCurrent = (normalizeUserKey(vault.tRec.userKey) === targetKey);
  const nextUserRec = isCurrent
    ? { username: null, userKey: null, created: '' }
    : { username: vault.tRec.username || null, userKey: vault.tRec.userKey || null, created: vault.tRec.created || '' };

  if (nextAccounts.length === 0 && !nextUserRec.userKey) {
    await DOS.fileDelete(vault.authDrive, '/', 't/' + vault.tokenHash, 'system');
    setAuthCookieHeader(req, res, '', 0);
  } else {
    await saveAuthVault(req, res, vault.authDrive, vault.rawToken, nextUserRec, nextAccounts);
  }

  return {
    ok: true,
    user: nextUserRec.userKey ? { username: nextUserRec.username, created: nextUserRec.created } : null,
    accounts: publicAccountsList(nextAccounts)
  };
}

// ── Terms of Service Lookup ───────────────────────────────────────────────────

async function loadTosText() {
  const DOS = deps.dos;
  const Forums = deps.forums;

  const qDrive = DOS.resolveDriveName('qandy');
  if (qDrive) {
    const qRes = await DOS.fileLoad(qDrive, '/', 'a/tos.txt', 'system');
    if (qRes.success && qRes.content != null) {
      return { tos: String(qRes.content), missing: false };
    }
  }

  if (Forums && typeof Forums.getTosText === 'function') {
    return await Forums.getTosText();
  }

  const fDrive = DOS.resolveDriveName('forums');
  if (fDrive) {
    const fRes = await DOS.fileLoad(fDrive, '/', 'a/tos.txt', 'system');
    if (fRes.success && fRes.content != null) {
      return { tos: String(fRes.content), missing: false };
    }
  }

  return { tos: 'I agree to the Terms of Service.', missing: true };
}

// ── HTTP Request Handler (AUTH:...) ───────────────────────────────────────────

async function handleRequest(req, res, rawPayload, session) {
  function send(ok, data) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(Object.assign({ ok: !!ok }, data || {})));
  }

  if (!deps) {
    return send(false, { error: 'Login module is not initialized.' });
  }

  let body;
  try {
    body = JSON.parse(rawPayload);
  } catch (e) {
    return send(false, { error: 'Invalid AUTH request payload.' });
  }

  const action = String(body.action || '').toLowerCase();
  const DOS = deps.dos;

  try {
    switch (action) {
      case 'status':
      case 'init': {
        const vault = await resolveAuthVault(req, null);
        const accounts = publicAccountsList(vault.accounts);

        if (vault.active && vault.active.banned) {
          const fRes = await forgetAuthAccount(req, res, null, vault.active.userKey);
          return send(true, {
            user: null,
            accounts: fRes.accounts || [],
            kicked: true,
            error: AUTH_ERRORS['22']
          });
        }

        if (!vault.active) {
          return send(true, { user: null, accounts });
        }

        return send(true, {
          user: {
            username: vault.active.username,
            created:  vault.active.created || ''
          },
          accounts
        });
      }

      case 'tos': {
        const tRes = await loadTosText();
        return send(true, { tos: tRes.tos, missing: !!tRes.missing });
      }

      case 'readmsg': {
        const ref = String(body.ref || '').trim();
        const m = /^([a-z0-9][a-z0-9_-]*)-(\d+)-(\d+)$/i.exec(ref);
        if (!m) return send(false, { error: 'Invalid message reference.' });
        if (!deps.forums || typeof deps.forums.getPublicPost !== 'function') {
          return send(false, { error: 'Forums reader is not available on this server.' });
        }
        const post = await deps.forums.getPublicPost(m[1].toLowerCase(), parseInt(m[2], 10), parseInt(m[3], 10));
        if (!post) return send(false, { error: 'Post not found or requires forum login.' });
        return send(true, { post });
      }

      case 'login': {
        const uName = String(body.username || '').trim();
        const uPass = String(body.password || '');
        const useSaved = !!body.savedLogin;
        const saveUser = useSaved ? true : (body.saveUser !== undefined ? !!body.saveUser : true);
        const savePassword = saveUser && (useSaved ? true : !!body.savePassword);

        const authDrive = getUserAuthDrive(null);
        if (!authDrive) {
          return send(false, { code: '14', error: AUTH_ERRORS['14'] });
        }

        const userKey = normalizeUserKey(uName);

        if (useSaved) {
          if (!/^[A-Za-z0-9]{3,15}$/.test(uName)) {
            return send(false, { code: '09', error: 'Saved login unavailable. Enter your password.' });
          }
          const vault = await resolveAuthVault(req, authDrive);
          const entry = (vault.accounts || []).find(a => a.userKey === userKey && a.saved);
          if (!entry) {
            return send(false, { code: '09', error: 'Saved password expired. Please enter your password.' });
          }
        } else {
          const credErr = validateCredentials(uName, uPass, '', { isLogin: true });
          if (credErr) {
            return send(false, { code: credErr, error: AUTH_ERRORS[credErr] || ('Auth error ' + credErr) });
          }
        }

        const uLoad = await loadUserAuthRecord(authDrive, userKey);
        if (!uLoad.success) {
          const code = uLoad.storageError ? '14' : '09';
          return send(false, { code, error: AUTH_ERRORS[code] });
        }

        const authRec = uLoad.record;
        if (!authRec) {
          return send(false, { code: '09', error: AUTH_ERRORS['09'] });
        }

        if (!useSaved && !verifyPassword(uPass, String(authRec.password || '').trim())) {
          return send(false, { code: '09', error: AUTH_ERRORS['09'] });
        }

        const gSt = parsePlayerStatus(authRec.status);
        if (gSt.expired) {
          authRec.status = 'player';
          await saveUserAuthRecord(authDrive, userKey, authRec, false);
        } else if (gSt.type === 'ban') {
          await forgetAuthAccount(req, res, authDrive, userKey);
          return send(false, { code: '22', error: AUTH_ERRORS['22'] });
        } else if (uLoad.legacy) {
          // Migrate legacy u/<user> file to u/user-<user> on successful login
          await saveUserAuthRecord(authDrive, userKey, authRec, false);
        }

        const exactName = String(authRec.username || uName).trim();

        const issued = await issueAuthCookie(req, res, authDrive, {
          username: exactName,
          userKey,
          created:  authRec.created || DOS.timestamp()
        }, { saveUser, savePassword });

        const accounts = (issued && Array.isArray(issued.accounts)) ? issued.accounts : [];

        return send(true, {
          user: {
            username: exactName,
            created:  authRec.created || ''
          },
          accounts
        });
      }

      case 'forget': {
        const targetUser = String(body.username || '').trim();
        if (!targetUser) {
          return send(false, { error: 'Username is required.' });
        }
        const fRes = await forgetAuthAccount(req, res, null, targetUser);
        return send(true, {
          user: fRes.user || null,
          accounts: Array.isArray(fRes.accounts) ? fRes.accounts : []
        });
      }

      case 'register': {
        const uName  = String(body.username || '').trim();
        const uPass  = String(body.password || '');
        const uEmail = String(body.email || '').trim();

        const credErr = validateCredentials(uName, uPass, uEmail);
        if (credErr) {
          return send(false, { code: credErr, error: AUTH_ERRORS[credErr] || ('Auth error ' + credErr) });
        }

        const authDrive = getUserAuthDrive(null);
        if (!authDrive) {
          return send(false, { code: '14', error: AUTH_ERRORS['14'] });
        }

        const userKey = normalizeUserKey(uName);
        const lockKey = 'user:' + userKey;

        deps.inFlightUsers.add(lockKey);
        try {
          const exAuth = await userAuthExists(authDrive, userKey);
          if (!exAuth.success) {
            return send(false, { code: '14', error: AUTH_ERRORS['14'] });
          }
          if (exAuth.exists) {
            return send(false, { code: '10', error: AUTH_ERRORS['10'] });
          }

          const nowTs = DOS.timestamp();
          const createdAuth = await saveUserAuthRecord(authDrive, userKey, {
            username: uName,
            password: hashPassword(uPass),
            email:    uEmail,
            status:   'player',
            created:  nowTs
          }, true);

          if (!createdAuth.success) {
            const code = createdAuth.exists ? '10' : '14';
            return send(false, { code, error: AUTH_ERRORS[code] });
          }

          const guestList = Array.isArray(body.guestSessions) ? body.guestSessions : [];
          const players = deps.getPlayers();
          const kicked  = deps.getKicked();
          const kickedSessionsList = [];
          const seenSess = new Set();

          for (let i = 0; i < guestList.length; i++) {
            const entry = guestList[i];
            const gSess = (entry && typeof entry === 'object')
              ? String(entry.session || '').trim()
              : String(entry || '').trim();
            if (!gSess || seenSess.has(gSess)) continue;
            seenSess.add(gSess);

            const guest = players.get(gSess);
            if (!guest || guest.userKey) continue;

            if (guest.drive && guest.drive !== 'cpanel') {
              const appCfg = await deps.getDriveAppConfig(guest.drive);
              if (appCfg.world && !appCfg.lazyProfile && guest.item && !guest.item.startsWith('Za')) {
                const tempPlayer = Object.assign({}, guest, {
                  username:  uName,
                  userKey,
                  status:    'player',
                  lastLogin: nowTs,
                  server:    ''
                });
                await deps.saveUserSnapshot(tempPlayer, gSess, { server: '' });
              }
              guest.skipSaveOnExit = true;
              players.delete(gSess);
              kicked.set(gSess, { msg: 'S^LC' + uName + '--LO--^S', at: Date.now() });
              if (deps.removeFromWorld) {
                await deps.removeFromWorld(guest, gSess);
              }
              kickedSessionsList.push(gSess);
            }
          }

          return send(true, {
            created: true,
            username: uName,
            kickedGuestSessions: kickedSessionsList
          });
        } finally {
          deps.inFlightUsers.delete(lockKey);
        }
      }

      case 'logout': {
        if (deps.messages && typeof deps.messages.emptyTrash === 'function') {
          try {
            const cookieUser = await resolveAuthCookie(req, null);
            if (cookieUser && !cookieUser.banned && cookieUser.userKey) {
              await deps.messages.emptyTrash(cookieUser.userKey);
            }
          } catch (e) {}
        }
        const accounts = await revokeAuthCookie(req, res, null);
        const players = deps.getPlayers();
        if (session && players.has(session)) {
          const old = players.get(session);
          if (old && old.drive === 'cpanel') players.delete(session);
        }
        return send(true, {
          user: null,
          accounts: Array.isArray(accounts) ? accounts : []
        });
      }

      default:
        return send(false, { error: 'Unknown AUTH action: ' + action });
    }
  } catch (err) {
    return send(false, { error: err && err.message ? err.message : String(err) });
  }
}

module.exports = {
  AUTH_ERRORS,
  SESSION_COOKIE,
  MAX_SAVED_ACCOUNTS,
  init,
  handleRequest,
  normalizeUserKey,
  userFilename,
  getUserAuthDrive,
  getUserAuthPath,
  getLegacyUserAuthPath,
  userAuthExists,
  loadUserAuthRecord,
  saveUserAuthRecord,
  parsePlayerRecord,
  serializePlayerRecord,
  extractAuthFields,
  formatTimestampFromMs,
  formatTsReadable,
  parsePlayerStatus,
  parseDurationToStatus,
  hashPassword,
  verifyPassword,
  validateCredentials,
  parseCookies,
  isHttpsRequest,
  setAuthCookieHeader,
  issueAuthCookie,
  resolveAuthVault,
  resolveAuthCookie,
  revokeAuthCookie,
  forgetAuthAccount,
  publicAccountsList,
  loadTosText
};
