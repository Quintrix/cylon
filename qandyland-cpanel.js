'use strict';

//
// ──── Qandy.net Universal Account, Cookie Auth & Control Panel ───────────────
//
// Manages universal accounts (qandy:/u/<user>), persistent multi-account
// login cookies (qandy:/t/<sha256(token)>), Terms of Service lookup, guest
// session migration, and remote Control Panel (CPANEL:) switches.
//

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
  '22': 'This account is banned.'
};

const WORLD_SWITCH_KEYS = [
  'gfxRandomDrop',
  'gfxRandomDropRate',
  'gfxLoginMsg',
  'gfxServerMsg',
  'gfxAutoSave',
  'gfxCycle',
  'gfxTickRate',
  'gfxIdleOff',
  'gfxRoundWorld',
  'gfxLowerBound',
  'gfxSpawn',
  'gfxSpawnZ'
];

let deps = null;

function init(injectedDeps) {
  deps = injectedDeps;
}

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

async function isCpanelAdmin(userKey) {
  if (!userKey) return false;
  const DOS = deps.dos;
  const key = String(userKey).toLowerCase();

  const qDrive = DOS.resolveDriveName('qandy');
  if (qDrive) {
    const admLoad = await DOS.fileLoad(qDrive, '/', 'a/cpanelAdmins', 'system');
    if (admLoad.success && admLoad.content) {
      const list = admLoad.content.split(/\r?\n/).map(s => s.trim().toLowerCase()).filter(Boolean);
      if (list.includes(key)) return true;
    }
  }

  if (deps.forums && typeof deps.forums.loadProfile === 'function') {
    try {
      const prof = await deps.forums.loadProfile(key);
      if (prof && prof.rank === 'Admin') return true;
    } catch (e) {}
  }

  return false;
}

async function getAuthorizedWorldDrives(userKey, isAdmin) {
  const DOS = deps.dos;
  const mnts = DOS.mounts();
  const allowed = [];

  for (const m of mnts) {
    if (m.readOnly || m.type === 'upstash') continue;
    const isWorldDir = await DOS.dirExists(m.name, 'w');
    if (!isWorldDir) continue;
    const cfg = await deps.getDriveAppConfig(m.name);
    if (!cfg.world) continue;

    if (isAdmin) {
      allowed.push(m.name);
    } else if (userKey && deps.isDevTeamMember && (await deps.isDevTeamMember(m.name, userKey))) {
      allowed.push(m.name);
    }
  }
  return allowed;
}

async function readDriveSwitchFiles(drive, includeAdminFields) {
  const DOS = deps.dos;
  const files = {};
  const keys = includeAdminFields
    ? WORLD_SWITCH_KEYS.concat(['playerDevTeam'])
    : WORLD_SWITCH_KEYS;

  for (const k of keys) {
    const res = await DOS.fileLoad(drive, '/', 'a/' + k, 'system');
    files[k] = (res.success && res.content != null) ? String(res.content) : '';
  }
  return files;
}

function countOnlineOnDrive(drive) {
  let count = 0;
  deps.getPlayers().forEach(p => {
    if (p && p.drive === drive && p.item && !p.item.startsWith('Za')) count++;
  });
  return count;
}

function toPublicAccounts(accounts) {
  if (typeof deps.publicAccountsList === 'function') {
    return deps.publicAccountsList(accounts);
  }
  return (accounts || []).map(a => ({ username: a.username, saved: !!a.saved }));
}

async function handleRequest(req, res, rawPayload, session) {
  function send(ok, data) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(Object.assign({ ok: !!ok }, data || {})));
  }

  if (!deps) {
    return send(false, { error: 'Auth module is not initialized.' });
  }

  let body;
  try {
    body = JSON.parse(rawPayload);
  } catch (e) {
    return send(false, { error: 'Invalid AUTH/CPANEL request payload.' });
  }

  const action = String(body.action || '').toLowerCase();
  const DOS = deps.dos;

  try {
    switch (action) {
      case 'status':
      case 'init': {
        if (typeof deps.resolveAuthVault === 'function') {
          const vault = await deps.resolveAuthVault(req, null);
          const accounts = toPublicAccounts(vault.accounts);

          if (vault.active && vault.active.banned) {
            let nextAccounts = accounts;
            if (typeof deps.forgetAuthAccount === 'function') {
              const fRes = await deps.forgetAuthAccount(req, res, null, vault.active.userKey);
              nextAccounts = fRes.accounts || [];
            } else {
              await deps.revokeAuthCookie(req, res, null);
            }
            return send(true, { user: null, accounts: nextAccounts, kicked: true, error: AUTH_ERRORS['22'] });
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

        const cookieUser = await deps.resolveAuthCookie(req, null);
        if (cookieUser && cookieUser.banned) {
          await deps.revokeAuthCookie(req, res, null);
          return send(true, { user: null, accounts: [], kicked: true, error: AUTH_ERRORS['22'] });
        }
        if (!cookieUser) {
          return send(true, { user: null, accounts: [] });
        }
        return send(true, {
          user: {
            username: cookieUser.username,
            created:  cookieUser.created || ''
          },
          accounts: []
        });
      }

      case 'cpanel_status': {
        const cookieUser = await deps.resolveAuthCookie(req, null);
        if (cookieUser && cookieUser.banned) {
          await deps.revokeAuthCookie(req, res, null);
          return send(true, { user: null, isAdmin: false, devDrives: [], kicked: true, error: AUTH_ERRORS['22'] });
        }
        if (!cookieUser) {
          return send(true, { user: null, isAdmin: false, devDrives: [] });
        }
        const isAdmin = await isCpanelAdmin(cookieUser.userKey);
        const devDrives = await getAuthorizedWorldDrives(cookieUser.userKey, isAdmin);
        return send(true, {
          user: {
            username: cookieUser.username,
            created:  cookieUser.created || ''
          },
          isAdmin,
          devDrives,
          server: (isAdmin || devDrives.length > 0)
            ? { id: deps.serverId || '', port: deps.port || '' }
            : null
        });
      }

      case 'get_drive': {
        const cookieUser = await deps.resolveAuthCookie(req, null);
        if (!cookieUser || cookieUser.banned) return send(false, { error: 'Login required.' });
        const isAdmin = await isCpanelAdmin(cookieUser.userKey);
        const devDrives = await getAuthorizedWorldDrives(cookieUser.userKey, isAdmin);
        const drive = DOS.resolveDriveName(body.drive || '');
        if (!drive || !devDrives.includes(drive)) {
          return send(false, { error: 'DevTeam or Admin access required for this drive.' });
        }

        const files = await readDriveSwitchFiles(drive, isAdmin);
        const upNs = deps.upstashAdmin ? await deps.upstashAdmin.getNamespace(drive) : null;
        return send(true, {
          drive,
          isAdmin,
          upstashEnabled: !!upNs,
          onlineCount: countOnlineOnDrive(drive),
          files,
          randomDropStatus: deps.getRandomDropStatus ? deps.getRandomDropStatus(drive) : null
        });
      }

      case 'save_drive': {
        const cookieUser = await deps.resolveAuthCookie(req, null);
        if (!cookieUser || cookieUser.banned) return send(false, { error: 'Login required.' });
        const isAdmin = await isCpanelAdmin(cookieUser.userKey);
        const devDrives = await getAuthorizedWorldDrives(cookieUser.userKey, isAdmin);
        const drive = DOS.resolveDriveName(body.drive || '');
        if (!drive || !devDrives.includes(drive)) {
          return send(false, { error: 'DevTeam or Admin access required for this drive.' });
        }

        const patch = (body.files && typeof body.files === 'object') ? body.files : {};
        const validated = [];
        let dropChanged = false;

        for (const [key, rawVal] of Object.entries(patch)) {
          const val = String(rawVal == null ? '' : rawVal).trim();

          if (key === 'playerDevTeam') {
            if (!isAdmin) return send(false, { error: 'Only Admins can edit playerDevTeam.' });
            const lines = val ? val.split(/\r?\n/).map(s => s.trim()).filter(Boolean) : [];
            const cleanUsers = [];
            for (const u of lines) {
              if (!/^[A-Za-z0-9]{3,15}$/.test(u) || /^guest/i.test(u)) {
                return send(false, { error: `Invalid DevTeam username "${u}".` });
              }
              const low = u.toLowerCase();
              if (!cleanUsers.includes(low)) cleanUsers.push(low);
            }
            validated.push({ key, value: cleanUsers.length ? (cleanUsers.join('\n') + '\n') : '' });
            continue;
          }

          if (!WORLD_SWITCH_KEYS.includes(key)) {
            return send(false, { error: `Unsupported switch key: ${key}` });
          }

          if (key === 'gfxRandomDrop') {
            if (val) {
              const parsed = deps.parseRandomDropLines(val);
              if (parsed.errors.length > 0) {
                return send(false, { error: parsed.errors[0] });
              }
              const normalized = parsed.entries
                .map(e => e.message ? `${e.item} ${e.message}` : e.item)
                .join('\n');
              validated.push({ key, value: normalized });
            } else {
              validated.push({ key, value: '' });
            }
            dropChanged = true;
          } else if (key === 'gfxRandomDropRate') {
            if (val) {
              const rate = deps.parseRandomDropRate(val);
              if (!rate.ok) return send(false, { error: rate.error });
              validated.push({ key, value: rate.label });
            } else {
              validated.push({ key, value: '' });
            }
            dropChanged = true;
          } else if (key === 'gfxLoginMsg') {
            validated.push({ key, value: val ? deps.sanitizeBroadcastMsg(val) : '' });
          } else if (key === 'gfxServerMsg') {
            validated.push({
              key,
              value: val ? deps.sanitizeBroadcastMsg(val) : '',
              ts: val ? ('X' + DOS.futureTimestamp(1)) : null
            });
          } else if (key === 'gfxAutoSave') {
            if (!val) {
              validated.push({ key, value: '' });
            } else {
              const low = val.toLowerCase();
              if (['true', 'false', 'on', 'off', 'yes', 'no', '0', '1'].includes(low)) {
                validated.push({ key, value: low });
              } else if (/^\d+$/.test(val) && parseInt(val, 10) >= 250) {
                validated.push({ key, value: val });
              } else {
                return send(false, { error: 'gfxAutoSave must be true, false, or milliseconds >= 250.' });
              }
            }
          } else if (key === 'gfxRoundWorld') {
            if (!val) {
              validated.push({ key, value: '' });
            } else {
              const low = val.toLowerCase();
              if (low !== 'true' && low !== 'false') {
                return send(false, { error: 'gfxRoundWorld must be true or false.' });
              }
              validated.push({ key, value: low });
            }
          } else if (key === 'gfxCycle') {
            if (!val) {
              validated.push({ key, value: '' });
            } else {
              const n = parseFloat(val);
              if (isNaN(n) || n < 0.05 || n > 60) {
                return send(false, { error: 'gfxCycle must be seconds between 0.05 and 60.' });
              }
              validated.push({ key, value: String(n) });
            }
          } else if (key === 'gfxTickRate' || key === 'gfxIdleOff') {
            if (!val) {
              validated.push({ key, value: '' });
            } else if (!/^\d+$/.test(val)) {
              return send(false, { error: `${key} must be a non-negative integer (ms).` });
            } else {
              validated.push({ key, value: val });
            }
          } else if (key === 'gfxLowerBound') {
            if (val && !/^[A-Z][a-z]$/.test(val)) {
              return send(false, { error: 'gfxLowerBound must be a 2-char sector ID like Hh.' });
            }
            validated.push({ key, value: val });
          } else if (key === 'gfxSpawn') {
            if (val && !deps.validSectorIdRe.test(val)) {
              return send(false, { error: 'gfxSpawn must be a valid 2-char sector ID (e.g. Bc).' });
            }
            validated.push({ key, value: val });
          } else if (key === 'gfxSpawnZ') {
            if (!val) {
              validated.push({ key, value: '' });
            } else if (/^\d+$/.test(val)) {
              const zBase = await deps.getDriveZBase(drive);
              validated.push({ key, value: deps.encodeZ(parseInt(val, 10), zBase) });
            } else if (val.length === 2) {
              validated.push({ key, value: val });
            } else {
              return send(false, { error: 'gfxSpawnZ must be a 2-char Z code or integer.' });
            }
          }
        }

        await deps.ensureDirPath(drive, 'a');
        for (const item of validated) {
          if (item.value === '') {
            await DOS.fileDelete(drive, '/', 'a/' + item.key, 'system');
          } else {
            const sv = await DOS.fileSave(
              drive, '/', 'a/' + item.key, item.value,
              'system', cookieUser.username, item.ts || null
            );
            if (!sv.success) return send(false, { error: sv.error || ('Failed to save ' + item.key) });
          }
        }

        if (dropChanged && deps.rescheduleRandomDrop) {
          await deps.rescheduleRandomDrop(drive);
        }

        let upstashSaved = false;
        let upstashError = '';
        if (body.saveUpstash && deps.upstashAdmin) {
          const uRes = await deps.upstashAdmin.saveGfx(drive);
          if (uRes.ok) upstashSaved = true;
          else upstashError = uRes.error || 'Upstash save failed';
        }

        return send(true, {
          drive,
          files: await readDriveSwitchFiles(drive, isAdmin),
          randomDropStatus: deps.getRandomDropStatus ? deps.getRandomDropStatus(drive) : null,
          upstashSaved,
          upstashError
        });
      }

      case 'drop_now': {
        const cookieUser = await deps.resolveAuthCookie(req, null);
        if (!cookieUser || cookieUser.banned) return send(false, { error: 'Login required.' });
        const isAdmin = await isCpanelAdmin(cookieUser.userKey);
        const devDrives = await getAuthorizedWorldDrives(cookieUser.userKey, isAdmin);
        const drive = DOS.resolveDriveName(body.drive || '');
        if (!drive || !devDrives.includes(drive)) {
          return send(false, { error: 'DevTeam or Admin access required for this drive.' });
        }

        let item = body.item ? String(body.item).trim() : '';
        let msg  = body.message != null ? String(body.message) : '';
        if (!item) {
          const dropLoad = await DOS.fileLoad(drive, '/', 'a/gfxRandomDrop', 'system');
          const parsed = deps.parseRandomDropLines(dropLoad.success ? dropLoad.content : '');
          if (!parsed.entries.length) {
            return send(false, { error: 'a/gfxRandomDrop has no valid drop entries.' });
          }
          const pick = parsed.entries[Math.floor(Math.random() * parsed.entries.length)];
          item = pick.item;
          msg  = pick.message;
        }
        const dRes = await deps.executeWorldDrop(drive, item, msg, 'system', cookieUser.username);
        if (!dRes.ok) return send(false, { error: dRes.error });
        if (dRes.message && deps.getPlayers) {
          deps.getPlayers().forEach(p => {
            if (p && p.drive === drive) p.lastSmsg = '';
          });
        }
        if (deps.rescheduleRandomDrop) {
          await deps.rescheduleRandomDrop(drive);
        }

        return send(true, {
          item: dRes.item,
          count: dRes.count,
          sectors: dRes.sectors,
          message: dRes.message,
          onlineCount: dRes.onlineCount,
          randomDropStatus: deps.getRandomDropStatus ? deps.getRandomDropStatus(drive) : null
        });
      }

      case 'save_upstash': {
        const cookieUser = await deps.resolveAuthCookie(req, null);
        if (!cookieUser || cookieUser.banned) return send(false, { error: 'Login required.' });
        const isAdmin = await isCpanelAdmin(cookieUser.userKey);
        const devDrives = await getAuthorizedWorldDrives(cookieUser.userKey, isAdmin);
        const drive = DOS.resolveDriveName(body.drive || '');
        if (!drive || !devDrives.includes(drive)) {
          return send(false, { error: 'DevTeam or Admin access required for this drive.' });
        }
        if (!deps.upstashAdmin) return send(false, { error: 'Upstash is not available.' });
        const sRes = await deps.upstashAdmin.saveGfx(drive);
        if (!sRes.ok) return send(false, { error: sRes.error });
        return send(true, { gfx: sRes.gfx, count: sRes.count, bytes: sRes.bytes });
      }

      case 'admin_overview': {
        const cookieUser = await deps.resolveAuthCookie(req, null);
        if (!cookieUser || cookieUser.banned) return send(false, { error: 'Login required.' });
        if (!(await isCpanelAdmin(cookieUser.userKey))) {
          return send(false, { error: 'Admin access required.' });
        }

        const now = Date.now();
        const players = [];
        deps.getPlayers().forEach((p, sess) => {
          if (!p) return;
          players.push({
            session:  sess.slice(0, 8),
            username: p.username || ('guest' + (p.pubId || '')),
            isGuest:  !p.userKey,
            drive:    p.drive || '-',
            map:      p.map || '-',
            z:        p.z != null ? p.z : '-',
            idleSec:  p.lastActive ? Math.floor((now - p.lastActive) / 1000) : 0
          });
        });

        const krystals = deps.krystals ? deps.krystals.getList() : [];
        const tosRes = await loadTosText();
        const drives = DOS.mounts().map(m => ({
          name: m.name,
          type: m.type,
          readOnly: !!m.readOnly,
          used: m.used,
          count: m.count
        }));

        return send(true, { players, krystals, tos: tosRes.tos, drives });
      }

      case 'admin_save_tos': {
        const cookieUser = await deps.resolveAuthCookie(req, null);
        if (!cookieUser || cookieUser.banned) return send(false, { error: 'Login required.' });
        if (!(await isCpanelAdmin(cookieUser.userKey))) {
          return send(false, { error: 'Admin access required.' });
        }

        const tosText = String(body.tos == null ? '' : body.tos).slice(0, 16000);
        let savedAnywhere = false;

        const qDrive = DOS.resolveDriveName('qandy');
        if (qDrive) {
          const qObj = DOS.getDrive(qDrive);
          if (qObj && !qObj.readOnly) {
            await deps.ensureDirPath(qDrive, 'a');
            const r = await DOS.fileSave(qDrive, '/', 'a/tos.txt', tosText, 'system', cookieUser.username);
            if (r.success) savedAnywhere = true;
          }
        }

        const fDrive = DOS.resolveDriveName('forums');
        if (fDrive) {
          const fObj = DOS.getDrive(fDrive);
          if (fObj && !fObj.readOnly) {
            await deps.ensureDirPath(fDrive, 'a');
            const r2 = await DOS.fileSave(fDrive, '/', 'a/tos.txt', tosText, 'system', cookieUser.username);
            if (r2.success) savedAnywhere = true;
          }
        }

        if (!savedAnywhere) return send(false, { error: 'No writable qandy:/ or forums:/ drive mounted.' });
        return send(true, { tos: tosText });
      }

      case 'admin_player_action': {
        const cookieUser = await deps.resolveAuthCookie(req, null);
        if (!cookieUser || cookieUser.banned) return send(false, { error: 'Login required.' });
        if (!(await isCpanelAdmin(cookieUser.userKey))) {
          return send(false, { error: 'Admin access required.' });
        }
        if (!deps.upstashAdmin) return send(false, { error: 'Player storage module unavailable.' });

        const drive = DOS.resolveDriveName(body.drive || '');
        const username = String(body.username || '').trim();
        const op = String(body.op || '').toLowerCase();
        if (!drive || !username) return send(false, { error: 'Drive and username are required.' });

        if (op === 'view') {
          const vRes = await deps.upstashAdmin.view(drive, username);
          if (!vRes.ok) return send(false, { error: vRes.error });
          const rec = Object.assign({}, vRes.record);
          delete rec.password;
          return send(true, { record: rec });
        }
        if (op === 'mute' || op === 'ban') {
          const sRes = await deps.upstashAdmin.setStatus(drive, username, op, body.duration || '');
          if (!sRes.ok) return send(false, { error: sRes.error });
          return send(true, sRes);
        }
        if (op === 'unmute') {
          const sRes = await deps.upstashAdmin.setStatus(drive, username, 'mute', '0');
          if (!sRes.ok) return send(false, { error: sRes.error });
          return send(true, sRes);
        }
        if (op === 'unban') {
          const sRes = await deps.upstashAdmin.setStatus(drive, username, 'ban', '0');
          if (!sRes.ok) return send(false, { error: sRes.error });
          return send(true, sRes);
        }
        if (op === 'del') {
          const dRes = await deps.upstashAdmin.del(drive, username);
          if (!dRes.ok) return send(false, { error: dRes.error });
          return send(true, dRes);
        }
        return send(false, { error: 'Unknown player action: ' + op });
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

        const authDrive = deps.getUserAuthDrive(null);
        if (!authDrive) {
          return send(false, { code: '14', error: AUTH_ERRORS['14'] });
        }

        const userKey = uName.toLowerCase();
        const authPath = deps.getUserAuthPath(userKey);

        if (useSaved) {
          if (!/^[A-Za-z0-9]{3,15}$/.test(uName) || typeof deps.resolveAuthVault !== 'function') {
            return send(false, { code: '09', error: 'Saved login unavailable. Enter your password.' });
          }
          const vault = await deps.resolveAuthVault(req, authDrive);
          const entry = (vault.accounts || []).find(a => a.userKey === userKey && a.saved);
          if (!entry) {
            return send(false, { code: '09', error: 'Saved password expired. Please enter your password.' });
          }
        } else {
          const credErr = deps.validateCredentials(uName, uPass);
          if (credErr) {
            return send(false, { code: credErr, error: AUTH_ERRORS[credErr] || ('Auth error ' + credErr) });
          }
        }

        const uLoad = await DOS.fileLoad(authDrive, '/', authPath, 'system');
        if (!uLoad.success) {
          const code = (uLoad.error && uLoad.error !== 'file not found') ? '14' : '09';
          return send(false, { code, error: AUTH_ERRORS[code] });
        }

        const authRec = deps.parsePlayerRecord(uLoad.content);
        if (!authRec) {
          return send(false, { code: '09', error: AUTH_ERRORS['09'] });
        }

        if (!useSaved && !deps.verifyPassword(uPass, String(authRec.password || '').trim())) {
          return send(false, { code: '09', error: AUTH_ERRORS['09'] });
        }

        const gSt = deps.parsePlayerStatus(authRec.status);
        if (gSt.expired) {
          authRec.status = 'player';
          await deps.saveUserAuthRecord(authDrive, userKey, authRec, false);
        } else if (gSt.type === 'ban') {
          if (typeof deps.forgetAuthAccount === 'function') {
            await deps.forgetAuthAccount(req, res, authDrive, userKey);
          }
          return send(false, { code: '22', error: AUTH_ERRORS['22'] });
        }

        const exactName = String(authRec.username || uName).trim();

        const issued = await deps.issueAuthCookie(req, res, authDrive, {
          username: exactName,
          userKey:  userKey,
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
        if (typeof deps.forgetAuthAccount !== 'function') {
          return send(false, { error: 'Account list management unavailable.' });
        }
        const fRes = await deps.forgetAuthAccount(req, res, null, targetUser);
        return send(true, {
          user: fRes.user || null,
          accounts: Array.isArray(fRes.accounts) ? fRes.accounts : []
        });
      }

      case 'register': {
        const uName  = String(body.username || '').trim();
        const uPass  = String(body.password || '');
        const uEmail = String(body.email || '').trim();

        const credErr = deps.validateCredentials(uName, uPass, uEmail);
        if (credErr) {
          return send(false, { code: credErr, error: AUTH_ERRORS[credErr] || ('Auth error ' + credErr) });
        }

        const authDrive = deps.getUserAuthDrive(null);
        if (!authDrive) {
          return send(false, { code: '14', error: AUTH_ERRORS['14'] });
        }

        const userKey  = uName.toLowerCase();
        const lockKey  = 'user:' + userKey;
        const authPath = deps.getUserAuthPath(userKey);

        deps.inFlightUsers.add(lockKey);
        try {
          const exAuth = await DOS.fileExists(authDrive, '/', authPath);
          if (!exAuth.success) {
            return send(false, { code: '14', error: AUTH_ERRORS['14'] });
          }
          if (exAuth.exists) {
            return send(false, { code: '10', error: AUTH_ERRORS['10'] });
          }

          const nowTs = DOS.timestamp();
          const createdAuth = await deps.saveUserAuthRecord(authDrive, userKey, {
            username: uName,
            password: deps.hashPassword(uPass),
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
                  userKey:   userKey,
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
            const cookieUser = await deps.resolveAuthCookie(req, null);
            if (cookieUser && !cookieUser.banned && cookieUser.userKey) {
              await deps.messages.emptyTrash(cookieUser.userKey);
            }
          } catch (e) {}
        }
        const accounts = await deps.revokeAuthCookie(req, res, null);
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
        return send(false, { error: 'Unknown AUTH/CPANEL action: ' + action });
    }
  } catch (err) {
    return send(false, { error: err && err.message ? err.message : String(err) });
  }
}

module.exports = {
  init,
  handleRequest
};
