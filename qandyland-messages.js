'use strict';

//
// ──── Qandyland Private Messages ────────────────────────────────────────────
//
// Mailboxes live on:     messages:/p/messages/<user>/
// User profiles live on: qandy:/p/messages/<user>
//

const MESSAGES_DIR = 'p/messages';
const MAILBOX_LIMIT = 50;
const MSGS_PER_PG   = 50;
const VALID_FOLDERS = ['inbox', 'saved', 'sent', 'trash'];

let DOS                 = null;
let Forums              = null;
let getPlayerIndex      = () => new Map();
let getKickedMap        = () => new Map();
let parseStatusFn       = null;
let getUserAuthDrive    = null;
let loadUserAuthFn      = null;
let resolveAuthCookieFn = null;
let revokeAuthCookieFn  = null;

const userQueues = new Map();

function enqueueUser(userKey, fn) {
  const key = String(userKey || '__global__').toLowerCase();
  const prev = userQueues.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  userQueues.set(key, next);
  const cleanup = () => {
    if (userQueues.get(key) === next) userQueues.delete(key);
  };
  next.then(cleanup, cleanup);
  return next;
}

function enqueueUsers(keys, fn) {
  const unique = Array.from(new Set(keys.map(k => String(k || '').toLowerCase()).filter(Boolean))).sort();
  if (unique.length <= 1) return enqueueUser(unique[0] || '__global__', fn);
  return enqueueUser(unique[0], () => enqueueUser(unique[1], fn));
}

function getMessagesDrive() {
  return DOS ? DOS.resolveDriveName('messages') : null;
}

function getProfileDrive() {
  if (getUserAuthDrive) {
    const d = getUserAuthDrive('messages');
    if (d) return d;
  }
  const q = DOS ? DOS.resolveDriveName('qandy') : null;
  if (q) return q;
  return getMessagesDrive();
}

async function ensureDir(drive, dirPath) {
  if (!drive || !dirPath) return;
  const clean = String(dirPath).replace(/^\/+|\/+$/g, '');
  if (!clean) return;
  const parts = clean.split('/');
  let cur = '';
  for (let i = 0; i < parts.length; i++) {
    cur = cur ? (cur + '/' + parts[i]) : parts[i];
    if (!(await DOS.dirExists(drive, cur))) {
      const mk = await DOS.dirMake(drive, '/', cur, 'system');
      if (!mk.success && mk.error !== 'directory already exists') {
        throw new Error(mk.error || ('failed to create directory ' + cur));
      }
    }
  }
}

async function saveWithDirFallback(drive, relPath, content, owner) {
  const clean = String(relPath).replace(/^\/+/, '');
  const slash = clean.lastIndexOf('/');
  if (slash > 0) {
    await ensureDir(drive, clean.substring(0, slash));
  }
  return await DOS.fileSave(drive, '/', clean, content, 'system', owner || 'system');
}

async function saveMessageFile(relPath, content, owner) {
  const mDrive = getMessagesDrive();
  if (!mDrive) throw new Error('messages:/ drive is not mounted');
  const clean = String(relPath).replace(/^\/+/, '');
  const res = await saveWithDirFallback(mDrive, clean, content, owner);
  if (!res.success) throw new Error(res.error || 'Failed to save to messages:/');
  return true;
}

async function deleteMessageFile(relPath) {
  const mDrive = getMessagesDrive();
  if (!mDrive) return;
  const clean = String(relPath).replace(/^\/+/, '');
  await DOS.fileDelete(mDrive, '/', clean, 'system');
}

async function init(deps) {
  DOS                 = deps.dos;
  Forums              = deps.forums            || null;
  getPlayerIndex      = deps.getPlayers        || getPlayerIndex;
  getKickedMap        = deps.getKicked         || getKickedMap;
  parseStatusFn       = deps.parseStatus       || defaultParseStatus;
  getUserAuthDrive    = deps.getUserAuthDrive  || (() => DOS ? DOS.resolveDriveName('qandy') : null);
  loadUserAuthFn      = deps.loadUserAuth      || null;
  resolveAuthCookieFn = deps.resolveAuthCookie || null;
  revokeAuthCookieFn  = deps.revokeAuthCookie  || null;

  const mDrive = getMessagesDrive();
  if (!mDrive) return;

  const dObj = DOS.getDrive(mDrive);
  if (dObj && !dObj.readOnly) {
    const existing = await DOS.fileLoad(mDrive, '/', 'a/gfxWorld', 'system');
    if (!existing.success || String(existing.content || '').trim() !== 'false') {
      await saveWithDirFallback(mDrive, 'a/gfxWorld', 'false', 'system');
    }
  }
}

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

function isStaffRank(rank) {
  return rank === 'Moderator' || rank === 'DevTeam' || rank === 'Admin';
}

function cleanSingleLine(str, maxLen) {
  return String(str == null ? '' : str)
    .replace(/[\r\n\x00-\x1f\x7f]/g, ' ')
    .trim()
    .slice(0, maxLen || 60);
}

function cleanBodyText(str, maxLen) {
  return String(str == null ? '' : str)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .trim()
    .slice(0, maxLen || 8000);
}

function normalizeFolder(f) {
  const lower = String(f || 'inbox').trim().toLowerCase();
  return VALID_FOLDERS.includes(lower) ? lower : 'inbox';
}

function folderSubpath(userKey, folder) {
  const base = `${MESSAGES_DIR}/${userKey}`;
  if (folder === 'saved') return `${base}/Saved`;
  if (folder === 'sent')  return `${base}/Sent`;
  if (folder === 'trash') return `${base}/Trash`;
  return base;
}

function msgFilePath(userKey, folder, num) {
  return `${folderSubpath(userKey, folder)}/msg-${num}.txt`;
}

function redFilePath(userKey, num) {
  return `${MESSAGES_DIR}/${userKey}/msg-${num}.red`;
}

function profileFilePath(userKey) {
  return `${MESSAGES_DIR}/${userKey}`;
}

async function loadUserLib(userKey) {
  const pDrive = getProfileDrive();
  const mDrive = getMessagesDrive();
  const def = { username: userKey, unread: 0, total: 0, nextmsg: 2, whoCan: 'anyone' };

  let raw = null;
  if (pDrive) {
    const res = await DOS.fileLoad(pDrive, '/', profileFilePath(userKey), 'system');
    if (res.success && res.content) raw = res.content;
  }
  // Fallback for legacy .lib files in messages:/p/messages/<user>.lib
  if (!raw && mDrive) {
    const leg = await DOS.fileLoad(mDrive, '/', `${MESSAGES_DIR}/${userKey}.lib`, 'system');
    if (leg.success && leg.content) raw = leg.content;
  }
  if (!raw) return def;

  try {
    const parsed = JSON.parse(raw);
    return {
      username: parsed.username || userKey,
      unread:   parseInt(parsed.unread, 10) || 0,
      total:    parseInt(parsed.total, 10) || 0,
      nextmsg:  Math.max(2, parseInt(parsed.nextmsg, 10) || 2),
      whoCan:   parsed.whoCan === 'nobody' ? 'nobody' : 'anyone'
    };
  } catch (e) {
    return def;
  }
}

async function listFolderNums(userKey, folder) {
  const mDrive = getMessagesDrive();
  const dir = folderSubpath(userKey, folder);
  if (!mDrive || !(await DOS.dirExists(mDrive, dir))) {
    return { txtNums: [], redSet: new Set(), maxNum: 1 };
  }
  const entries = await DOS.getDirEntries(mDrive, dir, { includeSizes: false });
  const txtNums = [];
  const redSet = new Set();
  let maxNum = 1;

  for (const f of entries.files || []) {
    const base = DOS.rawBaseName(f.name);
    const mTxt = /^msg-(\d+)\.txt$/.exec(base);
    if (mTxt) {
      const n = parseInt(mTxt[1], 10);
      txtNums.push(n);
      if (n > maxNum) maxNum = n;
      continue;
    }
    if (folder === 'inbox') {
      const mRed = /^msg-(\d+)\.red$/.exec(base);
      if (mRed) {
        const n = parseInt(mRed[1], 10);
        redSet.add(n);
        if (n > maxNum) maxNum = n;
      }
    }
  }
  return { txtNums, redSet, maxNum };
}

async function scanMailbox(userKey) {
  const [inboxData, savedData, sentData, trashData, lib] = await Promise.all([
    listFolderNums(userKey, 'inbox'),
    listFolderNums(userKey, 'saved'),
    listFolderNums(userKey, 'sent'),
    listFolderNums(userKey, 'trash'),
    loadUserLib(userKey)
  ]);

  const redSet = inboxData.redSet;
  const maxNum = Math.max(
    1,
    inboxData.maxNum,
    savedData.maxNum,
    sentData.maxNum,
    trashData.maxNum,
    (lib.nextmsg || 2) - 1
  );

  const counts = {
    inbox: inboxData.txtNums.length,
    saved: savedData.txtNums.length,
    sent:  sentData.txtNums.length,
    trash: trashData.txtNums.length
  };
  const total = counts.inbox + counts.saved + counts.sent + counts.trash;

  let unread = 0;
  for (const n of inboxData.txtNums) {
    if (!redSet.has(n)) unread++;
  }
  for (const n of savedData.txtNums) {
    if (!redSet.has(n)) unread++;
  }

  return {
    folders: {
      inbox: inboxData.txtNums,
      saved: savedData.txtNums,
      sent:  sentData.txtNums,
      trash: trashData.txtNums
    },
    redSet,
    counts,
    total,
    unread,
    nextmsg:  maxNum + 1,
    whoCan:   lib.whoCan,
    username: lib.username || userKey
  };
}

async function rebuildAndSaveLib(userKey, overrides) {
  const scan = await scanMailbox(userKey);
  const lib = {
    username: (overrides && overrides.username) ? overrides.username : scan.username,
    unread:   scan.unread,
    total:    scan.total,
    nextmsg:  (overrides && overrides.nextmsg) ? Math.max(scan.nextmsg, overrides.nextmsg) : scan.nextmsg,
    whoCan:   (overrides && overrides.whoCan) ? overrides.whoCan : scan.whoCan
  };
  const pDrive = getProfileDrive();
  if (!pDrive) throw new Error('qandy:/ drive is not mounted');
  const res = await saveWithDirFallback(pDrive, profileFilePath(userKey), JSON.stringify(lib, null, 2), userKey);
  if (!res.success) throw new Error(res.error || 'Failed to save message profile');
  return { scan, lib };
}

async function parseMessageFile(userKey, folder, num) {
  const mDrive = getMessagesDrive();
  const res = await DOS.fileLoad(mDrive, '/', msgFilePath(userKey, folder, num), 'system');
  if (!res.success) return null;
  const lines = String(res.content || '').split(/\r?\n/);
  return {
    num,
    folder,
    title: lines[0] || '(no subject)',
    peer:  lines[1] || 'Unknown',
    date:  lines[2] || '',
    body:  lines.slice(3).join('\n')
  };
}

async function resolveViewer(req, session) {
  const cookieUser = resolveAuthCookieFn ? await resolveAuthCookieFn(req, 'messages') : null;
  const players = getPlayerIndex();

  if (cookieUser && cookieUser.banned) {
    if (session) players.delete(session);
    if (revokeAuthCookieFn) await revokeAuthCookieFn(req, null, 'messages');
    return { banned: true, kicked: true };
  }

  if (!cookieUser) return null;

  let rank = 'Qandy User';
  let status = cookieUser.status || 'player';
  let avatar = '';
  let avatarBg = '';

  if (Forums && typeof Forums.loadProfile === 'function') {
    const prof = await Forums.loadProfile(cookieUser.userKey);
    if (prof) {
      rank = prof.rank || 'Qandy User';
      status = prof.status || status;
      avatar = prof.avatar || '';
      avatarBg = prof.avatarBg || '';
    }
  }

  const stInfo = parseStatusFn(status);
  if (stInfo.type === 'ban') {
    if (session) players.delete(session);
    getKickedMap().set(session || '', { msg: 'S^LO--LE22^S', at: Date.now() });
    return { banned: true, kicked: true };
  }

  return {
    userKey:  cookieUser.userKey,
    username: cookieUser.username,
    rank,
    isStaff:  isStaffRank(rank),
    muted:    stInfo.type === 'mute',
    avatar,
    avatarBg
  };
}

async function lookupRecipient(rawName) {
  const clean = String(rawName || '').trim();
  if (!/^[A-Za-z0-9]{3,15}$/.test(clean) || /^guest/i.test(clean)) return null;
  const key = clean.toLowerCase();

  const authDrive = getUserAuthDrive ? getUserAuthDrive('messages') : DOS.resolveDriveName('qandy');
  if (!authDrive) return null;

  let rec = null;
  if (loadUserAuthFn) {
    const uLoad = await loadUserAuthFn(authDrive, key);
    if (uLoad.success) rec = uLoad.record;
  } else {
    const uRes = await DOS.fileLoad(authDrive, '/', 'u/user-' + key, 'system');
    if (uRes.success && uRes.content) {
      try { rec = JSON.parse(uRes.content); } catch (e) {}
    }
  }
  if (!rec) return null;
  const st = parseStatusFn(rec.status);
  if (st.type === 'ban') return { banned: true, userKey: key, username: rec.username || clean };
  return { banned: false, userKey: key, username: rec.username || clean };
}

async function emptyTrash(userKey) {
  const key = String(userKey || '').trim().toLowerCase();
  if (!key || !getMessagesDrive()) return { deleted: 0 };

  return await enqueueUser(key, async () => {
    const trashData = await listFolderNums(key, 'trash');
    if (trashData.txtNums.length === 0) return { deleted: 0 };

    let deleted = 0;
    for (const num of trashData.txtNums) {
      await deleteMessageFile(msgFilePath(key, 'trash', num));
      await deleteMessageFile(redFilePath(key, num));
      deleted++;
    }
    await rebuildAndSaveLib(key);
    return { deleted };
  });
}

async function handleRequest(req, res, rawPayload, session) {
  function send(ok, data) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(Object.assign({ ok: !!ok }, data || {})));
  }

  if (!getMessagesDrive()) {
    return send(false, { error: 'Messages drive (messages:/) is not mounted.' });
  }

  let body;
  try {
    body = JSON.parse(rawPayload);
  } catch (e) {
    return send(false, { error: 'Invalid MSG request payload.' });
  }

  const action = String(body.action || '').toLowerCase();
  const viewer = await resolveViewer(req, session);
  if (viewer && viewer.kicked) {
    return send(false, { error: 'Your account is banned.', kicked: true });
  }

  try {
    if (action === 'summary') {
      if (!viewer) {
        return send(true, { loggedIn: false, unread: 0, total: 0, limit: MAILBOX_LIMIT });
      }
      const lib = await loadUserLib(viewer.userKey);
      return send(true, {
        loggedIn: true,
        username: viewer.username,
        unread:   lib.unread,
        total:    lib.total,
        limit:    MAILBOX_LIMIT
      });
    }

    if (!viewer) {
      return send(false, { error: 'Please log in to use Private Messages.', loggedOut: true });
    }

    switch (action) {
      case 'init':
      case 'folder': {
        const folder = normalizeFolder(body.folder);
        const page = Math.max(1, parseInt(body.page, 10) || 1);

        return await enqueueUser(viewer.userKey, async () => {
          const scan = await scanMailbox(viewer.userKey);
          const nums = scan.folders[folder] || [];

          const loaded = [];
          for (const num of nums) {
            const parsed = await parseMessageFile(viewer.userKey, folder, num);
            if (!parsed) continue;
            loaded.push({
              num:    parsed.num,
              folder,
              title:  parsed.title,
              peer:   parsed.peer,
              date:   parsed.date,
              unread: (folder === 'sent') ? false : !scan.redSet.has(parsed.num)
            });
          }

          loaded.sort((a, b) => {
            if (a.date !== b.date) return b.date.localeCompare(a.date);
            return b.num - a.num;
          });

          const totalInFolder = loaded.length;
          const totalPages = Math.max(1, Math.ceil(totalInFolder / MSGS_PER_PG));
          const curPage = Math.min(page, totalPages);
          const start = (curPage - 1) * MSGS_PER_PG;

          return send(true, {
            user: {
              username: viewer.username,
              rank:     viewer.rank,
              isStaff:  viewer.isStaff,
              muted:    viewer.muted,
              avatar:   viewer.avatar,
              avatarBg: viewer.avatarBg
            },
            folder,
            page: curPage,
            totalPages,
            counts:  scan.counts,
            unread:  scan.unread,
            total:   scan.total,
            limit:   MAILBOX_LIMIT,
            whoCan:  scan.whoCan,
            messages: loaded.slice(start, start + MSGS_PER_PG)
          });
        });
      }

      case 'read': {
        const num = parseInt(body.num, 10);
        let folder = normalizeFolder(body.folder);
        if (isNaN(num) || num < 1) return send(false, { error: 'Invalid message ID.' });

        return await enqueueUser(viewer.userKey, async () => {
          let msg = await parseMessageFile(viewer.userKey, folder, num);
          if (!msg) {
            for (const f of VALID_FOLDERS) {
              msg = await parseMessageFile(viewer.userKey, f, num);
              if (msg) { folder = f; break; }
            }
          }
          if (!msg) return send(false, { error: 'Message not found.' });

          const redPath = redFilePath(viewer.userKey, num);
          if (!(await DOS.fileExists(getMessagesDrive(), '/', redPath)).exists) {
            const epoch = Math.floor(Date.now() / 1000) + '\n';
            await saveMessageFile(redPath, epoch, viewer.userKey);
          }

          const { scan } = await rebuildAndSaveLib(viewer.userKey, { username: viewer.username });

          return send(true, {
            message: Object.assign({}, msg, { unread: false }),
            counts:  scan.counts,
            unread:  scan.unread,
            total:   scan.total,
            limit:   MAILBOX_LIMIT
          });
        });
      }

      case 'send': {
        if (viewer.muted) {
          return send(false, { error: 'You are muted and cannot send messages.' });
        }

        const toRaw = String(body.to || '').trim();
        const title = cleanSingleLine(body.title, 60);
        const text  = cleanBodyText(body.body, 8000);
        if (!toRaw) return send(false, { error: 'Please enter a recipient username.' });
        if (!title) return send(false, { error: 'Please enter a subject.' });
        if (!text)  return send(false, { error: 'Please enter a message.' });

        const recipient = await lookupRecipient(toRaw);
        if (!recipient) {
          return send(false, { error: 'Recipient "' + toRaw + '" was not found.' });
        }
        if (recipient.banned) {
          return send(false, { error: 'Recipient account is banned.' });
        }

        return await enqueueUsers([viewer.userKey, recipient.userKey], async () => {
          const recipScan = await scanMailbox(recipient.userKey);
          const isSelf = (recipient.userKey === viewer.userKey);

          if (!viewer.isStaff) {
            if (recipScan.whoCan === 'nobody' && !isSelf) {
              return send(false, { error: recipient.username + ' is not accepting private messages.' });
            }
            if (recipScan.total >= MAILBOX_LIMIT) {
              return send(false, { error: recipient.username + '\'s mailbox is full (' + MAILBOX_LIMIT + '/' + MAILBOX_LIMIT + ').' });
            }
          }

          const senderScan = isSelf ? recipScan : await scanMailbox(viewer.userKey);
          const senderNeeded = isSelf ? 2 : 1;
          if (!viewer.isStaff && (senderScan.total + senderNeeded > MAILBOX_LIMIT)) {
            return send(false, { error: 'Your mailbox is full (' + senderScan.total + '/' + MAILBOX_LIMIT + '). Delete messages or Empty Trash before sending.' });
          }

          const ts = DOS.timestamp();

          // 1. Deliver to recipient InBox
          const recipNum = recipScan.nextmsg;
          const recipContent = `${title}\n${viewer.username}\n${ts}\n${text}`;
          await saveMessageFile(msgFilePath(recipient.userKey, 'inbox', recipNum), recipContent, viewer.userKey);
          await rebuildAndSaveLib(recipient.userKey, { username: recipient.username, nextmsg: recipNum + 1 });

          // 2. Save sender Sent copy + mark read immediately
          const senderNum = isSelf ? (recipNum + 1) : senderScan.nextmsg;
          const sentContent = `${title}\n${recipient.username}\n${ts}\n${text}`;
          await saveMessageFile(msgFilePath(viewer.userKey, 'sent', senderNum), sentContent, viewer.userKey);
          await saveMessageFile(redFilePath(viewer.userKey, senderNum), Math.floor(Date.now() / 1000) + '\n', viewer.userKey);
          const { scan: finalSenderScan } = await rebuildAndSaveLib(viewer.userKey, { username: viewer.username, nextmsg: senderNum + 1 });

          return send(true, {
            sentNum: senderNum,
            to:      recipient.username,
            counts:  finalSenderScan.counts,
            unread:  finalSenderScan.unread,
            total:   finalSenderScan.total,
            limit:   MAILBOX_LIMIT
          });
        });
      }

      case 'move': {
        const num = parseInt(body.num, 10);
        const from = normalizeFolder(body.from);
        const to   = normalizeFolder(body.to);
        if (isNaN(num) || num < 1) return send(false, { error: 'Invalid message ID.' });
        if (from === 'sent' || to === 'sent') {
          return send(false, { error: 'Sent messages cannot be moved between folders.' });
        }
        if (from === to) return send(true, {});

        return await enqueueUser(viewer.userKey, async () => {
          const mDrive = getMessagesDrive();
          const srcPath = msgFilePath(viewer.userKey, from, num);
          const loaded = await DOS.fileLoad(mDrive, '/', srcPath, 'system');
          if (!loaded.success) return send(false, { error: 'Message not found in ' + from + '.' });

          await saveMessageFile(msgFilePath(viewer.userKey, to, num), loaded.content, viewer.userKey);
          await deleteMessageFile(srcPath);

          const { scan } = await rebuildAndSaveLib(viewer.userKey, { username: viewer.username });
          return send(true, {
            counts: scan.counts,
            unread: scan.unread,
            total:  scan.total,
            limit:  MAILBOX_LIMIT
          });
        });
      }

      case 'delete': {
        const num = parseInt(body.num, 10);
        const folder = normalizeFolder(body.folder);
        if (isNaN(num) || num < 1) return send(false, { error: 'Invalid message ID.' });

        return await enqueueUser(viewer.userKey, async () => {
          const mDrive = getMessagesDrive();
          const srcPath = msgFilePath(viewer.userKey, folder, num);
          const loaded = await DOS.fileLoad(mDrive, '/', srcPath, 'system');
          if (!loaded.success) return send(false, { error: 'Message not found.' });

          if (folder === 'inbox' || folder === 'saved') {
            await saveMessageFile(msgFilePath(viewer.userKey, 'trash', num), loaded.content, viewer.userKey);
            await deleteMessageFile(srcPath);
          } else {
            await deleteMessageFile(srcPath);
            await deleteMessageFile(redFilePath(viewer.userKey, num));
          }

          const { scan } = await rebuildAndSaveLib(viewer.userKey, { username: viewer.username });
          return send(true, {
            permanent: (folder === 'sent' || folder === 'trash'),
            counts:    scan.counts,
            unread:    scan.unread,
            total:     scan.total,
            limit:     MAILBOX_LIMIT
          });
        });
      }

      case 'emptytrash': {
        const resTrash = await emptyTrash(viewer.userKey);
        const scan = await scanMailbox(viewer.userKey);
        return send(true, {
          deleted: resTrash.deleted,
          counts:  scan.counts,
          unread:  scan.unread,
          total:   scan.total,
          limit:   MAILBOX_LIMIT
        });
      }

      case 'whocan': {
        const whoCan = (String(body.whoCan || '').toLowerCase() === 'nobody') ? 'nobody' : 'anyone';
        return await enqueueUser(viewer.userKey, async () => {
          const { lib } = await rebuildAndSaveLib(viewer.userKey, { username: viewer.username, whoCan });
          return send(true, { whoCan: lib.whoCan });
        });
      }

      default:
        return send(false, { error: 'Unknown MSG action: ' + action });
    }
  } catch (err) {
    return send(false, { error: err && err.message ? err.message : String(err) });
  }
}

module.exports = {
  init,
  handleRequest,
  emptyTrash
};
