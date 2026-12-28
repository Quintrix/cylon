//
// ──── Qandyland Server v2 ────────────────────────────────────────────────────
//

'use strict';

// Sysop Variables
var sysopOffline = true;            // only serves files to localHost
var sysopCardWidth = 160;           // "Front-and-back punch card" limit
var sysopGfx = 'cylon-desktop.gfx'; // default .gfx file

var IDLE_LOGOUT_MS = 120000; // 2 minutes without any ping removes disconnected player from /w/
var IDLE_AFK_MS    = 60000;  // 1 minute without a non-RF command logs player off

var ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS ||
    'https://cylon.onrender.com,https://qandy.onrender.com,http://localhost:8080,http://127.0.0.1:8080')
    .split(',')
    .map(function (s) { return s.trim(); })
    .filter(Boolean)
);

const UNIVAC   = require('./qandyland-univac.js');
const Krystals = require('./qandyland-krystals.js');
const DOS      = require('./qandyland-dos.js');
const Command  = require('./qandyland-command.js');
const Upstash  = require('./qandyland-upstash.js');
const Forums   = require('./qandyland-forums.js');
const CPanel   = require('./qandyland-cpanel.js');
const Messages = require('./qandyland-messages.js');

UNIVAC.inject({
  fileLoad:        DOS.fileLoad,
  fileSave:        DOS.fileSave,
  fileDelete:      DOS.fileDelete,
  fileList:        DOS.fileList,
  fileRename:      DOS.fileRename,
  getDirEntries:   DOS.getDirEntries,
  futureTimestamp: DOS.futureTimestamp
});

var http   = require('http');
var https  = require('https');
var path   = require('path');
var fs     = require('fs');
var crypto = require('crypto');

// .env loader (no npm package required)
(function loadDotEnv() {
  var envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  fs.readFileSync(envPath, 'utf8').split(/\r?\n/).forEach(function (line) {
    var m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || process.env[m[1]] !== undefined) return;
    process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  });
})();

// ── CLI Arguments & Configuration ─────────────────────────────────────────────

function parseCliArgs(argv) {
  var cfg = {
    port: process.env.PORT ? parseInt(process.env.PORT, 10) : 8080,
    serverId: process.env.SERVER_ID || null,
    cfgFile: process.env.QANDY_CFG || 'qandyland.cfg',
    mounts: []
  };
  for (var i = 0; i < argv.length; i++) {
    var a = argv[i];
    if ((a === '--port' || a === '-p') && argv[i + 1]) {
      cfg.port = parseInt(argv[++i], 10) || cfg.port;
    } else if ((a === '--id' || a === '--server-id') && argv[i + 1]) {
      cfg.serverId = argv[++i];
    } else if (a === '--cfg' && argv[i + 1]) {
      cfg.cfgFile = argv[++i];
    } else if ((a === '--mount' || a === '-m') && argv[i + 1]) {
      cfg.mounts.push(argv[++i]);
    }
  }
  if (!cfg.serverId) cfg.serverId = 'qandy-' + cfg.port;
  return cfg;
}

var CLI_CONFIG          = parseCliArgs(process.argv.slice(2));
var PORT                = CLI_CONFIG.port;
var SERVER_ID           = CLI_CONFIG.serverId;
var SESSION_COOKIE      = 'q';
var AUTH_TOKEN_TTL_SEC  = 30 * 24 * 60 * 60; // 30 days
var AUTH_TOKEN_TTL_MINS = 30 * 24 * 60;
var MAX_SAVED_ACCOUNTS  = 7;

function parseCookies(req) {
  var out = Object.create(null);
  var header = req && req.headers && req.headers.cookie;
  if (!header || typeof header !== 'string') return out;
  var parts = header.split(';');
  for (var i = 0; i < parts.length; i++) {
    var idx = parts[i].indexOf('=');
    if (idx <= 0) continue;
    var k = parts[i].slice(0, idx).trim();
    var v = parts[i].slice(idx + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch (e) { out[k] = v; }
  }
  return out;
}

function isHttpsRequest(req) {
  if (!req) return false;
  if (req.socket && req.socket.encrypted) return true;
  var proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function setAuthCookieHeader(req, res, token, maxAgeSec) {
  if (!res || res.headersSent) return;
  var flags = [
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
  var seen = Object.create(null);
  var out = [];
  for (var i = 0; i < rawList.length; i++) {
    var entry = rawList[i];
    if (!entry || !entry.userKey || !entry.username) continue;
    var uk = String(entry.userKey).toLowerCase();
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
  return (accounts || []).map(function (a) {
    return { username: a.username, saved: !!a.saved };
  });
}

async function loadAuthVault(req, driveHint) {
  var cookies = parseCookies(req);
  var rawToken = cookies[SESSION_COOKIE];
  if (!rawToken || !/^[a-f0-9]{32,128}$/i.test(rawToken)) return null;

  var authDrive = getUserAuthDrive(driveHint);
  if (!authDrive) return null;

  var tokenHash = hashAuthToken(rawToken);
  var tPath = 't/' + tokenHash;
  var tLoad = await DOS.fileLoad(authDrive, '/', tPath, 'system');
  if (!tLoad.success || !tLoad.content) return null;

  var tRec = parsePlayerRecord(tLoad.content);
  if (!tRec || (tRec.expiresAt && Date.now() > tRec.expiresAt)) {
    await DOS.fileDelete(authDrive, '/', tPath, 'system');
    return null;
  }

  var accounts = normalizeVaultAccounts(tRec.accounts);
  // Migrate legacy single-user token files cleanly (only when accounts array is absent)
  if (!Array.isArray(tRec.accounts) && tRec.userKey) {
    accounts = [{
      username: String(tRec.username || tRec.userKey).trim(),
      userKey:  String(tRec.userKey).toLowerCase(),
      created:  String(tRec.created || ''),
      saved:    false
    }];
  }

  return {
    rawToken:  rawToken,
    tokenHash: tokenHash,
    authDrive: authDrive,
    tRec:      tRec,
    accounts:  accounts
  };
}

async function saveAuthVault(req, res, authDrive, rawToken, tRec, accounts) {
  var token = rawToken || crypto.randomBytes(32).toString('hex');
  var tokenHash = hashAuthToken(token);
  var expTs = 'X' + DOS.futureTimestamp(AUTH_TOKEN_TTL_MINS);
  var payload = JSON.stringify({
    username:  tRec.username || null,
    userKey:   tRec.userKey || null,
    created:   tRec.created || '',
    expiresAt: Date.now() + (AUTH_TOKEN_TTL_SEC * 1000),
    accounts:  normalizeVaultAccounts(accounts)
  });

  await ensureDirPath(authDrive, 't');
  var saveRes = await DOS.fileSave(authDrive, '/', 't/' + tokenHash, payload, 'system', 'system', expTs);
  if (!saveRes.success) return null;

  setAuthCookieHeader(req, res, token, AUTH_TOKEN_TTL_SEC);
  return token;
}

async function issueAuthCookie(req, res, authDrive, userRec, opts) {
  authDrive = authDrive || getUserAuthDrive(null);
  if (!authDrive || !userRec || !userRec.userKey) return null;
  opts = opts || {};

  var userKey = String(userRec.userKey).toLowerCase();
  var username = String(userRec.username || userKey).trim();
  var created = userRec.created || DOS.timestamp();

  var existing = await loadAuthVault(req, authDrive);
  var accounts = existing ? existing.accounts.slice() : [];
  var prevEntry = accounts.filter(function (a) { return a.userKey === userKey; })[0];
  var saveUser = (opts.saveUser !== undefined) ? !!opts.saveUser : true;
  var keepSaved = saveUser && ((opts.savePassword !== undefined)
    ? !!opts.savePassword
    : (prevEntry ? !!prevEntry.saved : false));

  accounts = accounts.filter(function (a) { return a.userKey !== userKey; });
  if (saveUser) {
    accounts.unshift({
      username: username,
      userKey:  userKey,
      created:  created,
      saved:    keepSaved
    });
    accounts = accounts.slice(0, MAX_SAVED_ACCOUNTS);
  }

  var savedToken = await saveAuthVault(
    req,
    res,
    authDrive,
    existing ? existing.rawToken : null,
    { username: username, userKey: userKey, created: created },
    accounts
  );
  return {
    token:    savedToken,
    accounts: publicAccountsList(accounts)
  };
}

async function resolveAuthVault(req, driveHint) {
  var vault = await loadAuthVault(req, driveHint);
  if (!vault) return { active: null, accounts: [] };

  var accounts = vault.accounts.slice();
  var active = null;

  if (vault.tRec.userKey) {
    var uLoad = await DOS.fileLoad(vault.authDrive, '/', getUserAuthPath(vault.tRec.userKey), 'system');
    if (uLoad.success && uLoad.content) {
      var authRec = parsePlayerRecord(uLoad.content);
      if (authRec) {
        var gSt = parsePlayerStatus(authRec.status);
        if (gSt.expired) {
          authRec.status = 'player';
          await saveUserAuthRecord(vault.authDrive, vault.tRec.userKey, authRec, false);
        }
        if (gSt.type === 'ban') {
          accounts = accounts.filter(function (a) { return a.userKey !== vault.tRec.userKey; });
          active = { banned: true, userKey: vault.tRec.userKey };
        } else {
          active = {
            tokenHash: vault.tokenHash,
            userKey:   vault.tRec.userKey,
            username:  String(authRec.username || vault.tRec.username || vault.tRec.userKey).trim(),
            created:   authRec.created || vault.tRec.created || '',
            status:    authRec.status || 'player',
            authRec:   authRec
          };
        }
      }
    }
  }

  return {
    rawToken:  vault.rawToken,
    tokenHash: vault.tokenHash,
    authDrive: vault.authDrive,
    active:    active,
    accounts:  accounts
  };
}

async function resolveAuthCookie(req, driveHint) {
  var v = await resolveAuthVault(req, driveHint);
  return v.active;
}

async function revokeAuthCookie(req, res, driveHint) {
  var vault = await loadAuthVault(req, driveHint);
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
  var targetKey = String(username || '').trim().toLowerCase();
  var vault = await loadAuthVault(req, driveHint);
  if (!vault || !targetKey) return { ok: true, user: null, accounts: [] };

  var nextAccounts = vault.accounts.filter(function (a) { return a.userKey !== targetKey; });
  var isCurrent = (vault.tRec.userKey === targetKey);
  var nextUserRec = isCurrent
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

var encodeZ = UNIVAC.encodeZ;
var decodeZ = UNIVAC.decodeZ;

var QANDY_SYM          = "0123456789_,-+=;'()[]@%{}^";
var QANDY_SYM_ESC      = QANDY_SYM.replace(/[\\\]^-]/g, '\\$&');
var VALID_DROP_ITEM_RE = new RegExp('^[A-P][a-z' + QANDY_SYM_ESC + ']$');
var VALID_ITEM_ID_RE   = new RegExp('^[A-Z][a-z' + QANDY_SYM_ESC + ']$');
var VALID_TILE_ID_RE   = new RegExp('^[A-Z][A-Za-z' + QANDY_SYM_ESC + ']$');
var VALID_SECTOR_ID_RE = new RegExp('^[A-Z][A-Za-z' + QANDY_SYM_ESC + ']$');
var VALID_OBJ_FILE_RE  = new RegExp('^[A-Z][A-Za-z' + QANDY_SYM_ESC + ']{5}$');
var VALID_EXITS_RE     = new RegExp('^[A-Za-z' + QANDY_SYM_ESC + ']+$');

var playerIndex = new Map();

var MAX_PLUGS_LEN         = 1024;
var REQ_WINDOW_MS         = 1000;
var MAX_REQS_PER_WINDOW   = 20;
var MAX_IP_REQS_PER_WIN   = 60;
var MIN_MOVE_CYCLE_MS     = 50;
var DEFAULT_MOVE_CYCLE_MS = 200;
var DEFAULT_TICK_RATE_MS  = 1000;

var sessionQueues = new Map();
var ipRateLimits  = new Map();

function enqueueSession(session, fn) {
  if (!session) return fn();
  var prev = sessionQueues.get(session) || Promise.resolve();
  var next = prev.then(fn, fn);
  sessionQueues.set(session, next);
  var clear = function () {
    if (sessionQueues.get(session) === next) {
      sessionQueues.delete(session);
    }
  };
  next.then(clear, clear);
  return next;
}

function checkIpRateLimit(ip, now) {
  var entry = ipRateLimits.get(ip);
  if (!entry || (now - entry.start) >= REQ_WINDOW_MS) {
    ipRateLimits.set(ip, { start: now, count: 1 });
    return true;
  }
  entry.count += 1;
  return entry.count <= MAX_IP_REQS_PER_WIN;
}

function checkSessionRateLimit(player, now) {
  if (!player) return true;
  if (!player.reqWindowStart || (now - player.reqWindowStart) >= REQ_WINDOW_MS) {
    player.reqWindowStart = now;
    player.reqCount = 1;
    return true;
  }
  player.reqCount = (player.reqCount || 0) + 1;
  return player.reqCount <= MAX_REQS_PER_WINDOW;
}

async function isPersistentLoginDrive(drive) {
  if (!drive) return false;
  var tickLoad = await DOS.fileLoad(drive, '/', 'a/gfxTickRate', 'system');
  if (!tickLoad.success || tickLoad.content == null) return true;
  var raw = String(tickLoad.content).trim().toLowerCase();
  if (!raw || raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return true;
  var ms = parseInt(raw, 10);
  return isNaN(ms) || ms <= 0;
}

async function getDriveTiming(drive) {
  var stepMs    = DEFAULT_MOVE_CYCLE_MS;
  var tickMs    = DEFAULT_TICK_RATE_MS;
  var idleOffMs = IDLE_AFK_MS;

  var cycLoad = await DOS.fileLoad(drive, '/', 'a/gfxCycle', 'system');
  if (cycLoad.success && cycLoad.content) {
    var sec = parseFloat(cycLoad.content.trim());
    if (!isNaN(sec) && sec > 0) {
      stepMs = Math.max(MIN_MOVE_CYCLE_MS, Math.floor(sec * 1000));
    }
  }

  var tickLoad = await DOS.fileLoad(drive, '/', 'a/gfxTickRate', 'system');
  if (tickLoad.success && tickLoad.content != null) {
    var tRaw = String(tickLoad.content).trim().toLowerCase();
    if (tRaw === '0' || tRaw === 'false' || tRaw === 'off' || tRaw === 'no') {
      tickMs = 0;
    } else {
      var ms = parseInt(tRaw, 10);
      if (!isNaN(ms) && ms >= 0) tickMs = ms;
    }
  }

  var idleLoad = await DOS.fileLoad(drive, '/', 'a/gfxIdleOff', 'system');
  if (idleLoad.success && idleLoad.content != null) {
    var iRaw = String(idleLoad.content).trim().toLowerCase();
    if (iRaw === '0' || iRaw === 'false' || iRaw === 'off' || iRaw === 'no') {
      idleOffMs = 0; // never expire
    } else {
      var iMs = parseInt(iRaw, 10);
      if (!isNaN(iMs) && iMs >= 0) idleOffMs = iMs;
    }
  } else if (tickMs === 0) {
    idleOffMs = 86400000; // default 24h for non-polling drives
  }

  var maxBurst = Math.max(2, Math.ceil((tickMs || DEFAULT_TICK_RATE_MS) / stepMs) + 2);
  return { stepMs: stepMs, tickMs: tickMs, idleOffMs: idleOffMs, maxBurst: maxBurst };
}

function initMoveBucket(player, now) {
  player.moveTokens     = 1;
  player.lastMoveRefill = now || Date.now();
}

function refillMoveTokens(player, timing, now) {
  if (typeof player.moveTokens !== 'number' || typeof player.lastMoveRefill !== 'number') {
    initMoveBucket(player, now);
    return;
  }
  var elapsed = Math.max(0, now - player.lastMoveRefill);
  if (elapsed > 0) {
    player.moveTokens = Math.min(
      timing.maxBurst,
      player.moveTokens + (elapsed / timing.stepMs)
    );
    player.lastMoveRefill = now;
  }
}

setInterval(function () {
  var now = Date.now();
  for (var entry of playerIndex.entries()) {
    var sess = entry[0];
    var p = entry[1];
    if (!p || !p.lastSeen) continue;
    if (p.tickMs === 0) {
      if (p.idleOffMs > 0 && (now - p.lastSeen > p.idleOffMs)) {
        playerIndex.delete(sess);
        removePlayerFromWorld(p, sess);
      }
    } else {
      if (now - p.lastSeen > IDLE_LOGOUT_MS) {
        playerIndex.delete(sess);
        removePlayerFromWorld(p, sess);
      }
    }
  }
  for (var kEntry of kickedSessions.entries()) {
    if (now - kEntry[1].at > 300000) {
      kickedSessions.delete(kEntry[0]);
    }
  }
}, 30000).unref();

// ── Request logging ───────────────────────────────────────────────────────────

function logRequest(req, method, drive, name, session, result) {
  var ts     = new Date().toISOString().slice(11, 19);
  var ip     = (req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || 'unknown')
    .replace('::ffff:', '').replace('::1', 'local').slice(0, 15);
  var action = (method  || '').slice(0, 8).padEnd(9);
  var drv    = (drive   || '-').slice(0, 8).padEnd(8);
  var file   = (name    || '-').slice(0, 12).padEnd(12);
  var sess   = (session || '').slice(0, 8).padEnd(8);
  var status = (result && result.success) ? 'SUCCESS' : 'FAILED';
  console.log('[' + ts + '] ' + ip.padEnd(15) + ' ' + action + ' ' + drv + ' ' + file + ' ' + sess + ' ' + status);
}

// ── Console display ───────────────────────────────────────────────────────────

var BOX_WIDTH = 62; // inner width between ║ characters

function _boxLine(text) {
  var s = (text == null ? '' : String(text));
  if (s.length > BOX_WIDTH) s = s.slice(0, BOX_WIDTH);
  return '║' + s + ' '.repeat(BOX_WIDTH - s.length) + '║';
}

function displayStartupBanner(publicIP, registryStatus, serverId) {
  var line = '═'.repeat(BOX_WIDTH);
  console.log('╔' + line + '╗');
  console.log(_boxLine('       QANDYLAND SERVER AND UNIVAC PUNCH CODE PROCESSOR '));
  console.log('╠' + line + '╣');

  console.log(_boxLine(''));

  var idStr   = 'Server ID: ' + (serverId || SERVER_ID).padEnd(20);
  var portStr = 'Port: ' + String(PORT).padEnd(10);
  var ipStr   = 'IP: ' + (publicIP || '(unknown)');
  console.log(_boxLine(' ' + idStr + ' ' + portStr + ' ' + ipStr));

  console.log(_boxLine(''));
  console.log(_boxLine(' Mounted Drives:'));

  var mountedRows = DOS.mounts();
  if (mountedRows.length === 0) {
    console.log(_boxLine('   (no drives mounted)'));
  } else {
    for (var i = 0; i < mountedRows.length; i++) {
      var r = mountedRows[i];
      var marker = r.current ? '*' : ' ';
      var mode = r.readOnly ? 'ro' : 'rw';
      var entry = ' ' + marker + ' ' + r.name.padEnd(15) + ' [' + r.type + '/' + mode + '] ' +
        '(' + r.count + ' files, ' + DOS.formatSize(r.used) + ')';
      console.log(_boxLine(entry));
    }
  }

  console.log(_boxLine(''));
  console.log(_boxLine(' Ready for connections...'));
  console.log('╚' + line + '╝');
  console.log('');
  console.log('[TIME    ] CLIENT          ACTION    DRIVE    FILE         SESSION  RESULT');
}

// ── HTTP Helpers & Static File Serving ────────────────────────────────────────

function getSession(req) {
  try {
    const reqUrl = new URL(req.url, `http://${req.headers.host}`);
    return reqUrl.searchParams.get('s') || req.headers['x-session-token'] || null;
  } catch (e) {
    return null;
  }
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    var chunks = [];
    var total  = 0;
    req.on('data', function (chunk) {
      total += chunk.length;
      if (total > DOS.MAX_FILE_BYTES + 4096) {
        req.destroy();
        return reject(new Error('Request too large'));
      }
      chunks.push(chunk);
    });
    req.on('end',   function () { resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', reject);
  });
}

function getIP(req) {
  var rawIp = req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || '127.0.0.1';
  var ip = rawIp.replace('::ffff:', '').replace('::1', '127.0.0.1').slice(0, 15);
  return ip;
}

var MIME = {
  '.html': 'text/html',
  '.htm':  'text/html',
  '.js':   'application/javascript',
  '.css':  'text/css',
  '.txt':  'text/plain',
  '.json': 'application/json',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.gif':  'image/gif',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon'
};

function serve404(res) {
  var errorPage = path.join(__dirname, '404.html');
  fs.stat(errorPage, function (err, stat) {
    if (!err && stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      fs.createReadStream(errorPage).pipe(res);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
    }
  });
}

function respondRetro(res, text, session) {
  if (session) res.setHeader('X-Session-Token', session);
  res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
  res.end(String(text));
}

// ── Line of Sight & Geometry Helpers ──────────────────────────────────────────

const Y_AXIS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const X_AXIS = "abcdefghijklmnopqrstuvwxyz0123456789";

function sectorToCoords(sector) {
  if (!sector || sector.length !== 2) return null;
  let y = Y_AXIS.indexOf(sector[0]);
  let x = X_AXIS.indexOf(sector[1]);
  if (y === -1 || x === -1) return null;
  return { x, y };
}

function coordsToSector(x, y) {
  if (y < 0 || y >= Y_AXIS.length || x < 0 || x >= X_AXIS.length) return null;
  return Y_AXIS[y] + X_AXIS[x];
}

function getSectorTerrain(drive, sector) {
  if (!drive || !drive.manifestMap) return 'A';
  let prefix = 'w/' + sector + '/Wl95';

  for (let key of drive.manifestMap.keys()) {
    if (key.startsWith(prefix) && key.length >= prefix.length + 1) {
      return key.charAt(prefix.length);
    }
  }
  return 'A';
}

function calculateLineOfSight(driveName, centerSector) {
  let drive = DOS.getDrive(driveName);
  let centerPos = sectorToCoords(centerSector);

  if (!centerPos) return [centerSector];

  let terrainChar = getSectorTerrain(drive, centerSector);
  let isElevated = (terrainChar === 'M' || terrainChar === 'S' || terrainChar === 'W');

  let visible = new Set();
  visible.add(centerSector);

  let offsets = [ [0, -1], [0, 1], [-1, 0], [1, 0] ];

  for (let off of offsets) {
    let tx = centerPos.x + off[0];
    let ty = centerPos.y + off[1];
    let targetSector = coordsToSector(tx, ty);

    if (!targetSector) continue;

    if (isElevated) {
      visible.add(targetSector);
    } else {
      let targetTerrain = getSectorTerrain(drive, targetSector);
      let isFlatland = 'ABCDEFGHIJK'.includes(targetTerrain);
      if (isFlatland) {
        visible.add(targetSector);
      }
    }
  }

  return Array.from(visible);
}

// ── Player Auth, JSON Snapshots & Idle Cleanup ────────────────────────────────

var DEFAULT_PLAYER_ITEM = 'Sa';
var DEFAULT_PLAYER_INV  = 'Za'.repeat(20);

var kickedSessions = new Map(); // session -> { msg, at }

function getRequestServerUrl() {
  if (process.env.SERVER_URL) return process.env.SERVER_URL.trim();
  return 'http://localhost:' + PORT + '/qandyland.js';
}

function findActiveSession(drive, userKey) {
  var key = String(userKey || '').toLowerCase();
  for (var entry of playerIndex.entries()) {
    var sess = entry[0];
    var p = entry[1];
    if (p && p.drive === drive && p.userKey === key) {
      return { session: sess, player: p };
    }
  }
  return null;
}

async function getDriveZBase(drive) {
  var gfxZBase = 10;
  var zBaseLoad = await DOS.fileLoad(drive, '/', 'a/gfxZBase', 'system');
  if (zBaseLoad.success && zBaseLoad.content) {
    var parsed = parseInt(zBaseLoad.content, 10);
    if (!isNaN(parsed) && ((parsed >= 2 && parsed <= 36) || parsed === 52)) gfxZBase = parsed;
  }
  return gfxZBase;
}

function hashPassword(password) {
  var salt = crypto.randomBytes(16).toString('hex');
  var hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return salt + ':' + hash;
}

function verifyPassword(password, stored) {
  if (!stored || stored.indexOf(':') === -1) return false;
  var parts = stored.split(':');
  var salt = parts[0];
  var expectedHex = parts[1];
  if (!salt || !expectedHex) return false;
  var actualBuf = crypto.scryptSync(String(password), salt, 32);
  var expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function validateCredentials(username, password, email) {
  if (!username || username.length < 3) return '04';
  if (username.length >= 16) return '05';
  if (!/^[A-Za-z0-9]+$/.test(username)) return '03';
  if (!/^[A-Z]/.test(username)) return '16';
  if (/^guest/i.test(username)) return '17';
  if (!password || password.length < 4) return '08';
  if (/[\r\n]/.test(password) || password.indexOf('--') !== -1) return '07';
  if (email && (email.length > 120 || /[\r\n]/.test(email) || email.indexOf('--') !== -1 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    return '07';
  }
  return null;
}

function formatTimestampFromMs(ms) {
  var d = new Date(ms);
  var pad = function (n) { return String(n).padStart(2, '0'); };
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
  var s = String(statusStr || 'player').trim();
  if (!s || s === 'player') {
    return { type: 'player', until: null, expired: false };
  }
  var parts = s.split(/\s+/);
  var kind = parts[0].toLowerCase();
  if (kind !== 'ban' && kind !== 'mute') {
    return { type: 'player', until: null, expired: false };
  }
  var until = parts[1] || null;
  if (until && /^\d{14}$/.test(until)) {
    if (DOS.timestamp() >= until) {
      return { type: 'player', until: null, expired: true };
    }
    return { type: kind, until: until, expired: false };
  }
  return { type: kind, until: null, expired: false };
}

function parseDurationToStatus(kind, rawDuration) {
  if (rawDuration === undefined || rawDuration === null || String(rawDuration).trim() === '') {
    return { ok: true, status: kind }; // permanent
  }
  var d = String(rawDuration).trim().toLowerCase();
  if (d === '0' || d === 'off' || d === 'none' || d === 'clear' || d === 'unban' || d === 'unmute') {
    return { ok: true, status: 'player' };
  }
  if (d === 'perm' || d === 'permanent' || d === 'forever') {
    return { ok: true, status: kind };
  }
  if (/^\d{14}$/.test(d)) {
    return { ok: true, status: kind + ' ' + d };
  }
  var m = /^(\d+)\s*(s|m|h|d|w)$/i.exec(d);
  if (!m) {
    return { ok: false, error: 'Invalid duration "' + rawDuration + '". Use e.g. 30m, 12h, 7d, 0/off, or omit for permanent.' };
  }
  var n = parseInt(m[1], 10);
  if (n <= 0) return { ok: true, status: 'player' };
  var mult = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 }[m[2].toLowerCase()];
  return { ok: true, status: kind + ' ' + formatTimestampFromMs(Date.now() + n * mult) };
}

function parsePlayerRecord(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    var obj = JSON.parse(raw);
    return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : null;
  } catch (e) {
    return null;
  }
}

function serializePlayerRecord(rec) {
  return JSON.stringify(rec, null, 2);
}

async function getSpawnDefaults(drive, gfxZBase) {
  var sector = 'Bc';
  var zStr = encodeZ(0, gfxZBase);
  var sLoad = await DOS.fileLoad(drive, '/', 'a/gfxSpawn', 'system');
  if (sLoad.success && sLoad.content && sLoad.content.trim().length === 2) {
    sector = sLoad.content.trim();
  }
  var zLoad = await DOS.fileLoad(drive, '/', 'a/gfxSpawnZ', 'system');
  if (zLoad.success && zLoad.content) {
    zStr = encodeZ(decodeZ(zLoad.content.trim(), gfxZBase), gfxZBase);
  }
  return { sector: sector, zStr: zStr };
}

// ── Account (/u/) & Queville Player (/q/) Path Helpers ────────────────────────

async function ensureDirPath(targetDrive, dirPath) {
  if (!targetDrive || !dirPath) return;
  var clean = String(dirPath).replace(/^\/+|\/+$/g, '');
  if (!clean) return;
  var parts = clean.split('/');
  var cur = '';
  for (var i = 0; i < parts.length; i++) {
    cur = cur ? (cur + '/' + parts[i]) : parts[i];
    if (!(await DOS.dirExists(targetDrive, cur))) {
      var mk = await DOS.dirMake(targetDrive, '/', cur, 'system');
      if (!mk.success && mk.error !== 'directory already exists') {
        throw new Error(mk.error || ('failed to create directory ' + cur));
      }
    }
  }
}

function getUserAuthPath(userKey) {
  return 'u/' + String(userKey).toLowerCase();
}

function extractAuthFields(rec, fallbackUsername) {
  rec = rec || {};
  return {
    username: String(rec.username || fallbackUsername || '').trim(),
    password: String(rec.password || ''),
    email:    String(rec.email || ''),
    status:   String(rec.status || 'player'),
    created:  String(rec.created || DOS.timestamp())
  };
}

function extractPlayerFields(rec, sp) {
  rec = rec || {};
  return {
    username:  rec.username || '',
    rank:      rec.rank || 'Qandy User',
    signature: rec.signature || '',
    created:   rec.created || DOS.timestamp(),
    item:      rec.item || DEFAULT_PLAYER_ITEM,
    avatar:    String(rec.avatar || '').split('-')[0],
    avatarBg:  rec.avatarBg || '',
    sector:    rec.sector || sp.sector,
    z:         rec.z || sp.zStr,
    status:    rec.status || 'player',
    lastLogin: rec.lastLogin || DOS.timestamp(),
    server:    rec.server || '',
    inventory: rec.inventory !== undefined ? rec.inventory : DEFAULT_PLAYER_INV
  };
}

function getUserAuthDrive(drive) {
  var qandyDrive = DOS.resolveDriveName('qandy');
  if (qandyDrive) {
    var qObj = DOS.getDrive(qandyDrive);
    if (qObj && !qObj.readOnly) return qandyDrive;
  }
  if (drive) {
    var dName = DOS.resolveDriveName(drive);
    var dObj = dName ? DOS.getDrive(dName) : null;
    if (dObj && !dObj.readOnly && dObj.type !== 'upstash') return dName;
  }
  var mounted = DOS.mounts();
  for (var i = 0; i < mounted.length; i++) {
    if (!mounted[i].readOnly && mounted[i].type !== 'upstash') return mounted[i].name;
  }
  return null;
}

async function saveUserSnapshot(player, session, overrides) {
  if (!player || !player.drive || !player.userKey) return false;

  var target = await getPlayerStorageTarget(player.drive);
  if (!target.ok) return false;

  var pPath = target.dir + '/' + player.userKey;
  var existingRes = await DOS.fileLoad(target.drive, '/', pPath, 'system');
  var existingRec = existingRes.success ? (parsePlayerRecord(existingRes.content) || {}) : {};

  var appCfg = await getDriveAppConfig(player.drive);
  var sp = { sector: '', zStr: '' };
  var pItem = existingRec.item || DEFAULT_PLAYER_ITEM;
  var pSector = existingRec.sector || '';
  var pZStr = existingRec.z || '';
  var invContent = existingRec.inventory !== undefined ? existingRec.inventory : '';

  if (appCfg.world) {
    var gfxZBase = await getDriveZBase(player.drive);
    sp = await getSpawnDefaults(player.drive, gfxZBase);
    pItem = (player.item && player.item.length >= 2)
      ? player.item.substring(0, 2)
      : (existingRec.item || DEFAULT_PLAYER_ITEM);
    pSector = player.map || existingRec.sector || sp.sector;
    pZStr = (player.z != null)
      ? encodeZ(parseInt(player.z, 10) || 0, gfxZBase)
      : (existingRec.z || sp.zStr);

    if (existingRec.inventory === undefined) invContent = DEFAULT_PLAYER_INV;
    if (player.fullPath) {
      var invLoad = await DOS.fileLoad(player.drive, '/', player.fullPath, session || 'system');
      if (invLoad.success && invLoad.content != null) {
        invContent = invLoad.content;
      }
    }
  }

  var baseAvatar = String(
    (player.avatar !== undefined && player.avatar !== '' ? player.avatar : existingRec.avatar) || ''
  ).split('-')[0];

  var merged = extractPlayerFields(Object.assign({}, existingRec, {
    username:  player.username || existingRec.username || player.userKey,
    created:   player.created || existingRec.created || DOS.timestamp(),
    item:      pItem,
    avatar:    baseAvatar,
    avatarBg:  player.avatarBg !== undefined ? player.avatarBg : (existingRec.avatarBg || ''),
    sector:    pSector,
    z:         pZStr,
    status:    player.status || existingRec.status || 'player',
    lastLogin: player.lastLogin || existingRec.lastLogin || DOS.timestamp(),
    server:    player.server !== undefined ? player.server : (existingRec.server || ''),
    inventory: invContent
  }, overrides || {}), sp);

  await ensureDirPath(target.drive, target.dir);
  var saveRes = await DOS.fileSave(target.drive, '/', pPath, serializePlayerRecord(merged), 'system', 'system');
  if (saveRes.success) {
    player.hasProfile = true;
    return true;
  }
  return false;
}

async function saveUserAuthRecord(authDrive, userKey, authRec, createOnly) {
  await ensureDirPath(authDrive, 'u');
  var payload = serializePlayerRecord(extractAuthFields(authRec, userKey));
  return await DOS.fileSave(
    authDrive, '/', getUserAuthPath(userKey), payload,
    'system', 'system', null,
    createOnly ? { createOnly: true } : undefined
  );
}

function getGfxGameName(drive, upstashNs) {
  var base = upstashNs || '';
  if (!base) {
    var dObj = DOS.getDrive(drive);
    var src = dObj && dObj.source ? String(dObj.source).split(/[?#]/)[0] : '';
    base = (src && !/^(ram|rom|upstash):/i.test(src))
      ? path.basename(src)
      : (dObj ? dObj.name : drive);
  }
  return String(base || drive || '')
    .trim()
    .replace(/\.(gfx|json)$/i, '')
    .replace(/^cylon-/i, '')
    .toLowerCase();
}

function parseBoolSetting(raw, defaultVal) {
  if (raw === null || raw === undefined) return defaultVal;
  var s = String(raw).trim().toLowerCase();
  if (!s) return defaultVal;
  if (s === 'true' || s === '1' || s === 'yes' || s === 'on') return true;
  if (s === 'false' || s === '0' || s === 'no' || s === 'off') return false;
  return defaultVal;
}

async function getDriveAppConfig(drive) {
  var cfg = {
    world: true,
    autoSaveMs: 0,
    profileInArchive: false,
    lazyProfile: false
  };
  var resolved = DOS.resolveDriveName(drive);
  if (!resolved) return cfg;

  var [wRes, aRes, pRes, lRes] = await Promise.all([
    DOS.fileLoad(resolved, '/', 'a/gfxWorld', 'system'),
    DOS.fileLoad(resolved, '/', 'a/gfxAutoSave', 'system'),
    DOS.fileLoad(resolved, '/', 'a/gfxProfileArchive', 'system'),
    DOS.fileLoad(resolved, '/', 'a/gfxLazyProfile', 'system')
  ]);

  if (wRes.success) {
    cfg.world = parseBoolSetting(wRes.content, true);
  } else if (
    !(await DOS.dirExists(resolved, 'w')) &&
    ((await DOS.dirExists(resolved, 'f/forums')) || (await DOS.dirExists(resolved, 'p/messages')))
  ) {
    cfg.world = false;
  }

  if (pRes.success) cfg.profileInArchive = parseBoolSetting(pRes.content, false);
  if (lRes.success) cfg.lazyProfile = parseBoolSetting(lRes.content, false);

  if (aRes.success && aRes.content != null) {
    var rawAuto = String(aRes.content).trim().toLowerCase();
    if (rawAuto === 'true' || rawAuto === 'yes' || rawAuto === 'on' || rawAuto === '1') {
      cfg.autoSaveMs = 2000;
    } else if (rawAuto === 'false' || rawAuto === 'no' || rawAuto === 'off' || rawAuto === '0' || rawAuto === '') {
      cfg.autoSaveMs = 0;
    } else {
      var parsedMs = parseInt(rawAuto, 10);
      if (!isNaN(parsedMs) && parsedMs > 0) {
        cfg.autoSaveMs = Math.max(250, parsedMs);
      }
    }
  }

  return cfg;
}

var autoSaveTimers   = new Map();
var autoSaveInFlight = new Map();
var autoSaveDirty    = new Set();

async function runAutoSaveGfx(driveName) {
  var resolved = DOS.resolveDriveName(driveName);
  if (!resolved) return { ok: false, error: 'Drive not mounted.' };

  if (autoSaveInFlight.has(resolved)) {
    autoSaveDirty.add(resolved);
    return await autoSaveInFlight.get(resolved);
  }

  autoSaveDirty.delete(resolved);
  var promise = (async function () {
    var res = { ok: true };
    try {
      res = await upstashAdmin.saveGfx(resolved);
      if (!res.ok) {
        console.warn('[Upstash AutoSave] ' + resolved + ':/ failed: ' + res.error);
      }
    } catch (e) {
      console.warn('[Upstash AutoSave] ' + resolved + ':/ error:', e.message);
      res = { ok: false, error: e.message };
    } finally {
      autoSaveInFlight.delete(resolved);
    }
    if (autoSaveDirty.has(resolved)) {
      return await runAutoSaveGfx(resolved);
    }
    return res;
  })();

  autoSaveInFlight.set(resolved, promise);
  return await promise;
}

function cancelAutoSaveGfx(driveName) {
  var resolved = DOS.resolveDriveName(driveName) || driveName;
  if (!resolved) return;
  if (autoSaveTimers.has(resolved)) {
    clearTimeout(autoSaveTimers.get(resolved));
    autoSaveTimers.delete(resolved);
  }
  autoSaveDirty.delete(resolved);
}

async function scheduleAutoSaveGfx(driveName, customDelayMs) {
  var resolved = DOS.resolveDriveName(driveName);
  if (!resolved) return;
  var appCfg = await getDriveAppConfig(resolved);
  var delayMs = (typeof customDelayMs === 'number') ? customDelayMs : appCfg.autoSaveMs;
  if (!(delayMs > 0)) return;
  if (!(await getUpstashGfxNamespace(resolved))) return;

  autoSaveDirty.add(resolved);
  if (autoSaveTimers.has(resolved)) {
    clearTimeout(autoSaveTimers.get(resolved));
  }
  var timer = setTimeout(function () {
    autoSaveTimers.delete(resolved);
    runAutoSaveGfx(resolved);
  }, delayMs);
  if (timer.unref) timer.unref();
  autoSaveTimers.set(resolved, timer);
}

async function flushAllAutoSaves() {
  var pendingDrives = new Set();
  autoSaveTimers.forEach(function (timer, dn) {
    clearTimeout(timer);
    pendingDrives.add(dn);
  });
  autoSaveTimers.clear();
  autoSaveDirty.forEach(function (dn) { pendingDrives.add(dn); });
  autoSaveInFlight.forEach(function (_p, dn) { pendingDrives.add(dn); });

  var tasks = [];
  pendingDrives.forEach(function (dn) {
    tasks.push(runAutoSaveGfx(dn));
  });
  await Promise.allSettled(tasks);
}

async function getPlayerStorageTarget(drive) {
  var upstashNs = await getUpstashGfxNamespace(drive);
  var gameName = getGfxGameName(drive, upstashNs);
  if (!gameName) {
    return { ok: false, error: 'Cannot determine game name for drive "' + drive + '".' };
  }

  var appCfg = await getDriveAppConfig(drive);
  var useQandy = upstashNs && !appCfg.profileInArchive;
  var targetDrive = useQandy
    ? DOS.resolveDriveName('qandy')
    : DOS.resolveDriveName(drive);

  var driveObj = targetDrive ? DOS.getDrive(targetDrive) : null;
  if (!driveObj) {
    return {
      ok: false,
      error: useQandy
        ? 'Player storage drive "qandy" is not mounted.'
        : 'Drive "' + drive + '" is not mounted.'
    };
  }
  if (driveObj.readOnly) {
    return { ok: false, error: 'Player storage drive "' + targetDrive + '" is read-only.' };
  }

  return { ok: true, drive: targetDrive, dir: 'p/' + gameName };
}

var inFlightUsers = new Set();

async function removePlayerFromWorld(player, session) {
  if (!player || !player.drive || player.drive === 'cpanel') return '';

  var appCfg = await getDriveAppConfig(player.drive);
  if (!appCfg.world) {
    if (!appCfg.lazyProfile && player.userKey && !player.skipSaveOnExit) {
      player.server = '';
      await saveUserSnapshot(player, session, { server: '' });
    }
    return '';
  }

  var omegaOutput = '';
  var fileExistsRes = player.fullPath
    ? await DOS.fileExists(player.drive, '/', player.fullPath)
    : { exists: false };

  var isLoggedIn = !!(
    player.fullPath &&
    (player.username || (player.item && !player.item.startsWith('Za'))) &&
    fileExistsRes.exists
  );

  if (isLoggedIn && typeof UNIVAC === 'function') {
    var runOmegaScript = async function (scriptPath) {
      if (!(await DOS.fileExists(player.drive, '/', scriptPath)).exists) return;
      var uResult = await UNIVAC(player.drive, player.fullPath, scriptPath, session || 'system', {
        playerStatus: player.userKey ? (player.status || 'player') : 'guest',
        suppressSectorHooks: true
      });
      if (uResult) {
        player.map      = uResult.sector;
        player.z        = uResult.z;
        player.avatar   = uResult.avatar;
        if (uResult.playerid) player.pubId = uResult.playerid;
        if (uResult.item) player.item = uResult.item + player.pubId;
        player.fullPath = uResult.fullPath;
        if (uResult.memRegs) player.memRegs = uResult.memRegs;
        if (uResult.output) omegaOutput += uResult.output;
      }
    };

    if (player.map) {
      await runOmegaScript('w/' + player.map + '/z');
    }
    await runOmegaScript('w/z');
  }

  if (player.userKey && !player.skipSaveOnExit && (!appCfg.lazyProfile || player.hasProfile)) {
    player.server = '';
    await saveUserSnapshot(player, session, { server: '' });
  }

  if (player.chatPath) {
    await DOS.fileDelete(player.drive, '/', player.chatPath, session || 'system');
    player.chatPath = null;
    player.chatLoc = null;
  }
  if (player.fullPath) {
    await DOS.fileDelete(player.drive, '/', player.fullPath, session || 'system');
  }
  if (player.pubId) {
    await DOS.fileDelete(player.drive, '/', 'p/' + player.pubId, session || 'system');
  }

  return omegaOutput;
}

function resolveRequestDrive(rawDrive) {
  if (!rawDrive) return null;
  var direct = DOS.resolveDriveName(rawDrive);
  if (direct) return direct;

  var clean = String(rawDrive).trim().replace(/:$/, '');
  var stripped = clean.replace(/\.(json|gfx)$/i, '');
  var noPrefix = stripped.replace(/^cylon-/i, '');
  if (noPrefix && DOS.getDrive(noPrefix)) return noPrefix;

  var mounted = DOS.mounts();
  var targetLower = clean.toLowerCase();
  var strippedLower = stripped.toLowerCase();
  for (var i = 0; i < mounted.length; i++) {
    var src = String(mounted[i].source || '').split(/[?#]/)[0];
    var base = path.basename(src).toLowerCase();
    if (base && (base === targetLower || base.replace(/\.(json|gfx)$/i, '') === strippedLower)) {
      return mounted[i].name;
    }
  }
  return null;
}

function sanitizeBroadcastMsg(raw) {
  return String(raw == null ? '' : raw)
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/--/g, '-')
    .replace(/\^S/g, '^s')
    .trim()
    .slice(0, sysopCardWidth || 160);
}

var chatFileSeq = 0;

function nextWorldChatFilename(prefix) {
  chatFileSeq = (chatFileSeq + 1) % 1296;
  return prefix + Date.now().toString(36).padStart(9, '0') + chatFileSeq.toString(36).padStart(2, '0');
}

async function postServerChatBubble(drive, msg, session, owner) {
  var clean = sanitizeBroadcastMsg(msg);
  if (!clean) return false;
  await ensureDirPath(drive, 'w');
  var expTs = 'X' + DOS.futureTimestamp(1);
  var fname = nextWorldChatFilename('Vs');
  var res = await DOS.fileSave(drive, '/', 'w/' + fname, 'S: ' + clean, session || 'system', owner || 'system', expTs);
  return !!res.success;
}

async function clearServerChatBubbles(drive, session) {
  var wList = await DOS.fileList(drive, 'w', 'Vs*', session || 'system');
  if (wList.success && wList.listing) {
    var files = wList.listing.trim().split(/\s+/);
    for (var i = 0; i < files.length; i++) {
      if (files[i] && files[i].indexOf('Vs') === 0) {
        await DOS.fileDelete(drive, '/', 'w/' + files[i], session || 'system');
      }
    }
  }
}


// ── World Random Drop Engine & Scheduler (a/gfxRandomDrop) ───────────────────

var MIN_RANDOM_DROP_MS         = 60000;        // 1 minute floor (matches drop TTL)
var MAX_RANDOM_DROP_MS         = 86400000;     // 24 hours ceiling
var DEFAULT_RANDOM_DROP_MIN_MS = 5 * 60000;    // 5 minutes
var DEFAULT_RANDOM_DROP_MAX_MS = 15 * 60000;   // 15 minutes
var IDLE_WORLD_RECHECK_MS      = 120000;       // 2 minutes when 0 players online

var randomDropStates = new Map(); // driveName -> { timer, nextAt, lastDropAt, lastResult, rateLabel }

function parseRandomDropLines(rawText) {
  var entries = [];
  var errors = [];
  var lines = String(rawText == null ? '' : rawText).split(/\r?\n/);

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line || line.startsWith('//') || line.startsWith(';') || line.startsWith('#')) continue;

    var m = line.match(/^(\S+)(?:\s+([\s\S]+))?$/);
    if (!m) continue;

    var item = m[1];
    if (!VALID_DROP_ITEM_RE.test(item)) {
      errors.push('Line ' + (i + 1) + ': invalid item ID "' + item + '" (expected A-P + valid 2nd char)');
      continue;
    }

    var msg = m[2] ? m[2].trim() : '';
    if (msg.length >= 2 &&
        ((msg[0] === '"' && msg[msg.length - 1] === '"') ||
         (msg[0] === "'" && msg[msg.length - 1] === "'"))) {
      msg = msg.slice(1, -1);
    }

    entries.push({
      item: item,
      message: msg ? sanitizeBroadcastMsg(msg) : ''
    });
  }
  return { entries: entries, errors: errors };
}

function parseRandomDropRate(rawRate) {
  var raw = String(rawRate == null ? '' : rawRate).trim();
  if (!raw) {
    return {
      ok: true,
      enabled: true,
      minMs: DEFAULT_RANDOM_DROP_MIN_MS,
      maxMs: DEFAULT_RANDOM_DROP_MAX_MS,
      label: '5m-15m'
    };
  }

  var lower = raw.toLowerCase();
  if (lower === 'off' || lower === 'false' || lower === '0' || lower === 'none' || lower === 'disabled') {
    return { ok: true, enabled: false, minMs: 0, maxMs: 0, label: 'off' };
  }

  function parseSingle(tok) {
    var m = /^(\d+(?:\.\d+)?)\s*(s|m|h)?$/i.exec(String(tok || '').trim());
    if (!m) return null;
    var n = parseFloat(m[1]);
    if (!(n > 0)) return null;
    var unit = (m[2] || 'm').toLowerCase();
    var mult = unit === 's' ? 1000 : (unit === 'h' ? 3600000 : 60000);
    return Math.max(MIN_RANDOM_DROP_MS, Math.min(MAX_RANDOM_DROP_MS, Math.round(n * mult)));
  }

  var parts = raw.split(/\s*-\s*/);
  if (parts.length > 2) {
    return { ok: false, error: 'Invalid rate "' + raw + '". Use e.g. 5m-15m, 10m, 300s, or off.' };
  }

  var minMs = parseSingle(parts[0]);
  var maxMs = parts.length === 2 ? parseSingle(parts[1]) : minMs;
  if (minMs === null || maxMs === null) {
    return { ok: false, error: 'Invalid rate "' + raw + '". Use e.g. 5m-15m, 10m, 300s, or off.' };
  }
  if (maxMs < minMs) {
    var tmp = minMs; minMs = maxMs; maxMs = tmp;
  }

  return { ok: true, enabled: true, minMs: minMs, maxMs: maxMs, label: raw };
}

function countActivePlayersOnDrive(drive) {
  var count = 0;
  playerIndex.forEach(function (p) {
    if (p && p.drive === drive && p.item && !p.item.startsWith('Za')) {
      count++;
    }
  });
  return count;
}

async function executeWorldDrop(drive, dropItem, rawDropMsg, session, owner) {
  drive = DOS.resolveDriveName(drive) || drive;
  var driveObj = DOS.getDrive(drive);
  if (!driveObj) return { ok: false, error: 'Drive "' + drive + '" is not mounted.' };
  if (driveObj.readOnly) return { ok: false, error: 'Drive ' + drive + ':/ is read-only.' };

  if (!VALID_DROP_ITEM_RE.test(dropItem)) {
    return { ok: false, error: 'Invalid droppable item ID "' + dropItem + '" (expected A-P + valid 2nd char).' };
  }

  var rawMsg = rawDropMsg ? String(rawDropMsg).trim() : '';
  if (rawMsg.length >= 2 &&
      ((rawMsg[0] === '"' && rawMsg[rawMsg.length - 1] === '"') ||
       (rawMsg[0] === "'" && rawMsg[rawMsg.length - 1] === "'"))) {
    rawMsg = rawMsg.slice(1, -1);
  }
  var cleanDropMsg = rawMsg ? sanitizeBroadcastMsg(rawMsg) : '';

  if (!(await DOS.dirExists(drive, 'w'))) {
    return { ok: false, error: 'World directory w/ does not exist.' };
  }

  var gfxZBase = await getDriveZBase(drive);
  var gridWide = 8;
  var gridTall = 12;
  var gwRes = await DOS.fileLoad(drive, '/', 'a/gfxGridWide', 'system');
  if (!gwRes.success) gwRes = await DOS.fileLoad(drive, '/', 'a/mapx', 'system');
  if (gwRes.success && gwRes.content) {
    var gw = parseInt(gwRes.content.trim(), 10);
    if (!isNaN(gw) && gw > 0) gridWide = gw;
  }
  var gtRes = await DOS.fileLoad(drive, '/', 'a/gfxGridTall', 'system');
  if (!gtRes.success) gtRes = await DOS.fileLoad(drive, '/', 'a/mapy', 'system');
  if (gtRes.success && gtRes.content) {
    var gt = parseInt(gtRes.content.trim(), 10);
    if (!isNaN(gt) && gt > 0) gridTall = gt;
  }
  var maxTiles = gridWide * gridTall;

  var boundLoad = await DOS.fileLoad(drive, '/', 'a/gfxLowerBound', 'system');
  var boundStr = (boundLoad.success && boundLoad.content) ? boundLoad.content.trim() : '';
  var hasBound = /^[A-Z][a-z]$/.test(boundStr);
  var maxBoundY = hasBound ? boundStr.charCodeAt(0) : 90;
  var maxBoundX = hasBound ? boundStr.charCodeAt(1) : 122;

  var wDir = await DOS.getDirEntries(drive, 'w', { includeSizes: false });
  var eligibleSectors = [];

  for (var si = 0; si < wDir.subdirs.length; si++) {
    var sec = wDir.subdirs[si];
    if (!/^[A-Z][a-z]$/.test(sec)) continue;
    if (sec.charCodeAt(0) > maxBoundY || sec.charCodeAt(1) > maxBoundX) continue;

    var secMap = await DOS.fileLoad(drive, '/', 'w/' + sec + '/m', 'system');
    if (!secMap.success || !secMap.content) continue;
    var tilesStr = String(secMap.content).replace(/\s+/g, '');

    var secEntries = await DOS.getDirEntries(drive, 'w/' + sec, { includeSizes: false });
    var blockedZs = new Set();
    var occupiedSlots = new Set();

    for (var fi = 0; fi < secEntries.files.length; fi++) {
      var fBase = DOS.rawBaseName(secEntries.files[fi].name);
      if (!fBase) continue;
      occupiedSlots.add(fBase);
      var lead = fBase.charAt(0);
      if (fBase.length === 6 && lead !== 'W' && lead !== 'X') {
        blockedZs.add(decodeZ(fBase.substring(2, 4), gfxZBase));
      }
    }

    var validZs = [];
    for (var z = 0; z < maxTiles; z++) {
      var x = z % gridWide;
      var y = Math.floor(z / gridWide);
      if (x === 0 || x === gridWide - 1 || y === 0 || y === gridTall - 1) continue;
      if (blockedZs.has(z)) continue;

      var tileCode = tilesStr.substring(z * 2, z * 2 + 2);
      if (!tileCode || tileCode.length < 2) continue;
      var t0 = tileCode.charAt(0);
      if ((t0 >= 'A' && t0 <= 'K') || t0 === 'M' || (t0 >= 'R' && t0 <= 'T')) {
        validZs.push(z);
      }
    }

    if (validZs.length > 0) {
      eligibleSectors.push({ sector: sec, validZs: validZs, occupiedSlots: occupiedSlots });
    }
  }

  if (eligibleSectors.length === 0) {
    return { ok: false, error: 'No eligible ground sectors (Aa-Zz) with open walkable tiles found.' };
  }

  var onlineCount = countActivePlayersOnDrive(drive);
  var S = eligibleSectors.length;
  var P = Math.max(1, onlineCount);
  var minCoverage = Math.max(1, Math.ceil(S * 0.25));
  var dropCount = Math.min(S * 2, Math.max(minCoverage, P * 2));

  var pool = eligibleSectors.slice();
  for (var i = pool.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }

  var SUFFIXES = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  var expTs = 'X' + DOS.futureTimestamp(1);
  var droppedCount = 0;
  var touchedSectors = new Set();
  var sess = session || 'system';
  var own  = owner || 'system';

  for (var d = 0; d < dropCount; d++) {
    var secObj = (d < pool.length)
      ? pool[d]
      : eligibleSectors[Math.floor(Math.random() * eligibleSectors.length)];

    var chosenZ = secObj.validZs[Math.floor(Math.random() * secObj.validZs.length)];
    var chosenZStr = encodeZ(chosenZ, gfxZBase);
    var baseName = dropItem + chosenZStr;
    var finalName = null;

    if (!secObj.occupiedSlots.has(baseName)) {
      finalName = baseName;
    } else {
      for (var si2 = 0; si2 < SUFFIXES.length; si2++) {
        var cand = baseName + SUFFIXES.charAt(si2);
        if (!secObj.occupiedSlots.has(cand)) {
          finalName = cand;
          break;
        }
      }
    }
    if (!finalName) continue;

    var saveRes = await DOS.fileSave(drive, '/', 'w/' + secObj.sector + '/' + finalName, '', sess, own, expTs);
    if (saveRes.success) {
      secObj.occupiedSlots.add(finalName);
      touchedSectors.add(secObj.sector);
      droppedCount++;
    }
  }

  if (droppedCount === 0) {
    return { ok: false, error: 'Failed to place any random drops.' };
  }

   var st = randomDropStates.get(drive);
   if (st) {
     st.lastDropAt = Date.now();
     st.lastResult = 'Dropped ' + droppedCount + 'x ' + dropItem + ' across ' + touchedSectors.size + ' sector(s)';
   }

  if (cleanDropMsg) {
    await ensureDirPath(drive, 'a');
    await DOS.fileSave(drive, '/', 'a/gfxServerMsg', cleanDropMsg, sess, own, expTs);
    await postServerChatBubble(drive, cleanDropMsg, sess, own);
  }

  return {
    ok: true,
    item: dropItem,
    count: droppedCount,
    sectors: touchedSectors.size,
    message: cleanDropMsg,
    onlineCount: onlineCount
  };
}

function getRandomDropStatus(driveName) {
  var resolved = DOS.resolveDriveName(driveName);
  var st = resolved ? randomDropStates.get(resolved) : null;
  if (!st) {
    return { active: false, nextAt: null, lastDropAt: null, lastResult: '', rateLabel: '5m-15m', entryCount: 0 };
  }
  return {
    active:     !!st.timer,
    nextAt:     st.nextAt || null,
    lastDropAt: st.lastDropAt || null,
    lastResult: st.lastResult || '',
    rateLabel:  st.rateLabel || '5m-15m',
    entryCount: st.entryCount || 0
  };
}

async function rescheduleRandomDrop(driveName, opts) {
  opts = opts || {};
  var resolved = DOS.resolveDriveName(driveName);
  if (!resolved) return;

  var st = randomDropStates.get(resolved) || {
    timer: null, nextAt: null, lastDropAt: null, lastResult: '', rateLabel: '5m-15m', entryCount: 0, gen: 0
  };
  var gen = (st.gen || 0) + 1;
  st.gen = gen;

  if (st.timer) {
    clearTimeout(st.timer);
    st.timer = null;
  }
  st.nextAt = null;
  randomDropStates.set(resolved, st);

  var driveObj = DOS.getDrive(resolved);
  if (!driveObj || driveObj.readOnly || driveObj.type === 'upstash') return;

  var appCfg = await getDriveAppConfig(resolved);
  if (!appCfg.world || !(await DOS.dirExists(resolved, 'w'))) return;

  var dropLoad = await DOS.fileLoad(resolved, '/', 'a/gfxRandomDrop', 'system');
  var parsed = parseRandomDropLines(dropLoad.success ? dropLoad.content : '');
  st.entryCount = parsed.entries.length;

  var rateLoad = await DOS.fileLoad(resolved, '/', 'a/gfxRandomDropRate', 'system');
  var rate = parseRandomDropRate(rateLoad.success ? rateLoad.content : '');
  st.rateLabel = rate.ok ? rate.label : 'invalid';

  if (!rate.ok || !rate.enabled || parsed.entries.length === 0) {
    return;
  }

  var delayMs = rate.minMs + Math.floor(Math.random() * (rate.maxMs - rate.minMs + 1));
  if (opts.idleRetry) {
    delayMs = Math.min(delayMs, IDLE_WORLD_RECHECK_MS);
  }

  if (st.gen !== gen) return;

  st.nextAt = Date.now() + delayMs;
  st.timer = setTimeout(async function () {
    st.timer = null;
    st.nextAt = null;
    var idleRetry = false;
    try {
      var curDrop = await DOS.fileLoad(resolved, '/', 'a/gfxRandomDrop', 'system');
      var curParsed = parseRandomDropLines(curDrop.success ? curDrop.content : '');
      var curRateLoad = await DOS.fileLoad(resolved, '/', 'a/gfxRandomDropRate', 'system');
      var curRate = parseRandomDropRate(curRateLoad.success ? curRateLoad.content : '');

      if (curRate.ok && curRate.enabled && curParsed.entries.length > 0) {
        if (countActivePlayersOnDrive(resolved) > 0) {
          var pick = curParsed.entries[Math.floor(Math.random() * curParsed.entries.length)];
          var dRes = await executeWorldDrop(resolved, pick.item, pick.message, 'system', 'system');
          st.lastDropAt = Date.now();
          st.lastResult = dRes.ok
            ? ('Dropped ' + dRes.count + 'x ' + dRes.item + ' across ' + dRes.sectors + ' sector(s)')
            : ('Error: ' + dRes.error);
        } else {
          idleRetry = true;
        }
      }
    } catch (e) {
      st.lastResult = 'Error: ' + (e && e.message ? e.message : String(e));
    }
    await rescheduleRandomDrop(resolved, { idleRetry: idleRetry });
  }, delayMs);

  if (st.timer.unref) st.timer.unref();
}

async function initRandomDropSchedulers() {
  var mounted = DOS.mounts();
  for (var i = 0; i < mounted.length; i++) {
    await rescheduleRandomDrop(mounted[i].name);
  }
}

function stopAllRandomDropSchedulers() {
  randomDropStates.forEach(function (st) {
    if (st.timer) {
      clearTimeout(st.timer);
      st.timer = null;
    }
    st.nextAt = null;
  });
}

// ── Plugboard Command Processor ───────────────────────────────────────────────

async function plugboard(req, stacker, plugs, drive, session) {

  drive = resolveRequestDrive(drive) || drive;
  if (!drive || !DOS.getDrive(drive)) {
    console.warn('plugboard: drive "' + drive + '" is not mounted');
    return respondRetro(stacker, 'S^LE14^S', null);
  }

  if (session && kickedSessions.has(session)) {
    var kickedMsg = kickedSessions.get(session).msg;
    kickedSessions.delete(session);
    return respondRetro(stacker, kickedMsg, null);
  }

  var skipPostTick = false;

  let gfxZBase = 10;
  let zBaseLoad = await DOS.fileLoad(drive, '/', 'a/gfxZBase', session);
  if (zBaseLoad.success && zBaseLoad.content) {
    let parsedBase = parseInt(zBaseLoad.content, 10);
    if (!isNaN(parsedBase) && ((parsedBase >= 2 && parsedBase <= 36) || parsedBase === 52)) gfxZBase = parsedBase;
  }

  let output = "";

  function getPlayerStatus(p) {
    if (!p || !p.userKey) return 'guest';
    return p.status || 'player';
  }

  async function runtape(code) {
    if (!code) return;
    if (Buffer.byteLength(String(code), 'utf8') > UNIVAC.MAX_PUNCH_BYTES) {
      console.error('UNIVAC: RAM punch code exceeds ' + UNIVAC.MAX_PUNCH_BYTES + ' bytes');
      return;
    }
    if (code) {
      let uResult = await UNIVAC(drive, player.fullPath, "RAM:" + code, session, {
        noScroll: !!(player && player.fillTileCode),
        playerStatus: getPlayerStatus(player)
      });
      if (uResult) {
        player.map      = uResult.sector;
        player.z        = uResult.z;
        player.avatar   = uResult.avatar;
        if (uResult.playerid) player.pubId = uResult.playerid;
        if (uResult.item) player.item = uResult.item + player.pubId;
        player.fullPath = uResult.fullPath;
        if (uResult.memRegs) player.memRegs = uResult.memRegs;
        output += uResult.output;
      }
    }
  }

  async function runfile(filepath, extraOpts) {
    if (typeof UNIVAC === 'function') {
      let uResult = await UNIVAC(drive, player.fullPath, filepath, session, Object.assign({
        playerStatus: getPlayerStatus(player)
      }, extraOpts || {}));
      if (uResult) {
        player.map      = uResult.sector;
        player.z        = uResult.z;
        player.avatar   = uResult.avatar;
        if (uResult.playerid) player.pubId = uResult.playerid;
        if (uResult.item) player.item = uResult.item + player.pubId;
        player.fullPath = uResult.fullPath;
        if (uResult.memRegs) player.memRegs = uResult.memRegs;
        output += uResult.output;
      }
    }
  }

  var isIdlePoll = (plugs === 'RF');
  var player = session ? playerIndex.get(session) : null;

  var nowMs = Date.now();
  var moveTiming = await getDriveTiming(drive);
  if (player) {
    player.tickMs    = moveTiming.tickMs;
    player.idleOffMs = moveTiming.idleOffMs;
    refillMoveTokens(player, moveTiming, nowMs);
  }

  if (
    player &&
    isIdlePoll &&
    (player.username || (player.item && !player.item.startsWith('Za'))) &&
    player.lastActive &&
    moveTiming.idleOffMs > 0 &&
    (nowMs - player.lastActive >= moveTiming.idleOffMs)
  ) {
    playerIndex.delete(session);
    var afkOmegaOut = await removePlayerFromWorld(player, session);
    return respondRetro(stacker, (afkOmegaOut || '') + 'S^LO--LE24^S', null);
  }

  if (!player) {
    player = {
      drive: drive,
      fullPath: null,
      map: "A1",
      z: 0,
      item: "",
      avatar: "",
      pubId: ""
    };
  } else {
    if (!player.map) player.map = "A1";
    if (player.z == null) player.z = 0;
    if (!player.item) player.item = "";
    if (!player.avatar) player.avatar = "";
    if (player.avatar.indexOf('-') !== -1) {
      let cleanAvatar = player.avatar.replace(/\-../g, '');
      await runtape("Wa" + cleanAvatar + "--");
    }
  }

  var avatarBeforeTape = player.avatar;

  var appCfg = await getDriveAppConfig(drive);
  let tape = "";
  if (appCfg.world) {
    if ((await DOS.fileExists(drive, '/', 'w/b')).exists) await runfile('w/b');
    if (
      player.fullPath &&
      player.item &&
      !player.item.startsWith('Za') &&
      player.map &&
      (await DOS.fileExists(drive, '/', 'w/' + player.map + '/b')).exists
    ) {
      await runfile('w/' + player.map + '/b');
    }
  }

  var refresh = true;

  async function loginWorldPlayer(exactName, authRec, authDrive, target) {
    let userKey   = exactName.toLowerCase();
    let pSavePath = target.dir + '/' + userKey;
    let serverUrl = getRequestServerUrl();

    // Global account ban check (/u/ status)
    let globalStInfo = parsePlayerStatus(authRec.status);
    if (globalStInfo.expired) {
      authRec.status = 'player';
      await saveUserAuthRecord(authDrive, userKey, authRec, false);
    } else if (globalStInfo.type === 'ban') {
      return { ok: false, output: "S^LE22^S" };
    }

    let gfxZBase = await getDriveZBase(drive);
    let sp = appCfg.world ? await getSpawnDefaults(drive, gfxZBase) : { sector: '', zStr: '' };
    let pLoad = await DOS.fileLoad(target.drive, '/', pSavePath, 'system');
    if (!pLoad.success && pLoad.error && pLoad.error !== 'file not found') {
      return { ok: false, output: "S^LE14^S" };
    }

    let pRec = pLoad.success ? parsePlayerRecord(pLoad.content) : null;
    let playerNeedsSave = false;
    if (!pRec && !appCfg.lazyProfile) {
      pRec = extractPlayerFields(null, sp);
      playerNeedsSave = true;
    }

    if (pRec) {
      let gameStInfo = parsePlayerStatus(pRec.status);
      if (gameStInfo.expired) {
        pRec.status = 'player';
        playerNeedsSave = true;
      } else if (gameStInfo.type === 'ban') {
        return { ok: false, output: "S^LE22^S" };
      }

      if (appCfg.world && pRec.server && pRec.server !== serverUrl) {
        if (playerNeedsSave) {
          await ensureDirPath(target.drive, target.dir);
          await DOS.fileSave(target.drive, '/', pSavePath, serializePlayerRecord(pRec), 'system', 'system');
        }
        return { ok: false, output: "S^LE23^S" };
      }
    }

    let alreadyActive = false;
    for (let [otherSess, otherP] of playerIndex.entries()) {
      if (otherSess !== session && otherP.drive === drive && otherP.userKey === userKey) {
        if (Date.now() - (otherP.lastSeen || 0) < 10000) {
          alreadyActive = true;
          break;
        } else {
          playerIndex.delete(otherSess);
          await removePlayerFromWorld(otherP, otherSess);
        }
      }
    }
    if (alreadyActive) {
      return { ok: false, output: "S^LE20^S" };
    }

    if (player.fullPath || player.pubId) {
      await removePlayerFromWorld(player, session);
      player.fullPath = null;
      player.userKey  = null;
      player.username = null;
    }

    let nowTs = DOS.timestamp();
    player.hasProfile = !!pRec;

    if (appCfg.world) {
      let pId      = (pRec && pRec.item) || DEFAULT_PLAYER_ITEM;
      let pSector  = (pRec && pRec.sector) || sp.sector;
      let pZStr    = (pRec && pRec.z) || sp.zStr;
      let pAvatar  = (pRec && pRec.avatar) || '';
      let pContent = (pRec && pRec.inventory !== undefined) ? pRec.inventory : DEFAULT_PLAYER_INV;
      let newPubId = await UNIVAC.tickOdometer(drive);

      let restoredPath = 'w/' + pSector + '/' + pId + pZStr + newPubId + pAvatar;
      await DOS.fileSave(drive, '/', restoredPath, pContent, session, session);
      await DOS.fileSave(drive, '/', 'p/' + newPubId, pSector + pZStr + pAvatar, session, session);

      player.fullPath   = restoredPath;
      player.map        = pSector;
      player.z          = decodeZ(pZStr, gfxZBase);
      player.item       = pId + newPubId;
      player.avatar     = pAvatar;
      player.pubId      = newPubId;
      player.username   = exactName;
      player.userKey    = userKey;
      player.status     = (pRec && pRec.status) || 'player';
      player.created    = authRec.created || nowTs;
      player.lastLogin  = nowTs;
      player.server     = serverUrl;
      player.lastSeen   = Date.now();
      player.lastActive = player.lastSeen;

      initMoveBucket(player, player.lastSeen);
      if ((await DOS.fileExists(drive, '/', 'w/a')).exists) {
        await runfile('w/a', { suppressSectorHooks: true });
      }
      if (player.map && (await DOS.fileExists(drive, '/', 'w/' + player.map + '/a')).exists) {
        await runfile('w/' + player.map + '/a');
      }

      if (!appCfg.lazyProfile || pRec) {
        await saveUserSnapshot(player, session, {
          status:    player.status,
          lastLogin: player.lastLogin,
          server:    serverUrl
        });
      }

      let resOut = "S^LI" + exactName + "--^S";
      await runtape("Wi");
      return { ok: true, output: resOut };
    } else {
      let chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      let newPubId = player.pubId || '';
      if (!newPubId) {
        for (let i = 0; i < 4; i++) newPubId += chars.charAt(Math.floor(Math.random() * chars.length));
      }

      player.fullPath   = null;
      player.map        = '';
      player.z          = 0;
      player.item       = 'Sa' + newPubId;
      player.avatar     = (pRec && pRec.avatar) || '';
      player.pubId      = newPubId;
      player.username   = exactName;
      player.userKey    = userKey;
      player.status     = (pRec && pRec.status) || 'player';
      player.created    = authRec.created || nowTs;
      player.lastLogin  = (pRec && pRec.lastLogin) || nowTs;
      player.server     = '';
      player.lastSeen   = Date.now();
      player.lastActive = player.lastSeen;

      playerIndex.set(session, player);

      if (!appCfg.lazyProfile) {
        await saveUserSnapshot(player, session, {
          status:    player.status,
          lastLogin: nowTs,
          server:    serverUrl
        });
      } else if (playerNeedsSave && pRec) {
        await saveUserSnapshot(player, session, { status: player.status });
      }

      refresh = false;
      skipPostTick = true;
      await Forums.onPlayerLogin(player);
      return { ok: true, output: "S^LI" + exactName + "--^S" };
    }
  }

  let column = 0;

  while (column < plugs.length) {

    let code = plugs.slice(column, column + 2);
    column += 2;

    switch (code) {
      case 'Wb':
      case 'WG':
      case 'WT': {
        if (tape) { await runtape(tape); tape = ""; }
        let endChat = plugs.indexOf('--', column);
        let chatRaw = endChat !== -1 ? plugs.slice(column, endChat) : plugs.slice(column);
        column = endChat !== -1 ? endChat + 2 : plugs.length;

        if (!player.item || player.item === "" || player.item.startsWith('Za') || !player.pubId) break;

        if (player.userKey) {
          let muteCheck = parsePlayerStatus(player.status);
          if (muteCheck.expired) {
            player.status = 'player';
            await saveUserSnapshot(player, session, { status: 'player' });
          } else if (muteCheck.type === 'mute') {
            let untilText = muteCheck.until ? (' until ' + formatTsReadable(muteCheck.until)) : ' permanently';
            output += 'S^WhYou are muted' + untilText + '.--^S';
            break;
          }
        }

        let cleanText = String(chatRaw || '')
          .replace(/[\x00-\x1f\x7f]/g, ' ')
          .replace(/~/g, '-')
          .replace(/--/g, '-')
          .replace(/\^S/g, '^s')
          .trim()
          .slice(0, 80);

        let senderLabel = player.username || ('guest' + player.pubId);
        let bExp = 'X' + DOS.futureTimestamp(1);

        if (code === 'Wb') {
          if (player.chatPath) {
            await DOS.fileDelete(drive, '/', player.chatPath, session);
            player.chatPath = null;
            player.chatLoc = null;
          }
          if (cleanText) {
            await ensureDirPath(drive, 'w/' + player.map);
            let bZStr = encodeZ(parseInt(player.z, 10) || 0, gfxZBase);
            let bLoc  = player.map + bZStr;
            let bPath = 'w/' + player.map + '/Wb' + bZStr + player.pubId;
            let line  = senderLabel + ': ' + cleanText;
            let sv = await DOS.fileSave(drive, '/', bPath, line, session, session, bExp);
            if (sv.success) {
              player.chatPath = bPath;
              player.chatLoc  = bLoc;
            }
          }
        } else if (code === 'WG') {
          if (cleanText) {
            await ensureDirPath(drive, 'w');
            let gPath = 'w/' + nextWorldChatFilename('Wg');
            let line  = senderLabel + ' (global): ' + cleanText;
            await DOS.fileSave(drive, '/', gPath, line, session, session, bExp);
          }
        } else if (code === 'WT') {
          if (cleanText) {
            let myTeam = player.item.substring(0, 2);
            await ensureDirPath(drive, 'w');
            let tPath = 'w/' + nextWorldChatFilename('Wt' + myTeam);
            let line  = senderLabel + ' (team): ' + cleanText;
            await DOS.fileSave(drive, '/', tPath, line, session, session, bExp);
          }
        }
        break;
      }

      case 'Wu': {
        if (!player.item || player.item === "" || player.item.startsWith('Za')) { column += 2; break; }
        let useItem = plugs.slice(column, column + 2); column += 2;
        tape += code + useItem;
        break;
      }

      case 'Wn':
      case 'Ws':
      case 'We':
      case 'Ww':
        if (!player.item || player.item === "" || player.item.startsWith('Za')) { break; }
        if (typeof player.moveTokens !== 'number' || player.moveTokens < 1) { break; }
        player.moveTokens -= 1;
        tape += code;
        break;

      case 'Wd':
        if (!player.item || player.item === "" || player.item.startsWith('Za')) { break; }
        let item = plugs.slice(column, column + 2); column += 2;
        tape += code + item;
        break;

      case 'OD': {
        if (tape) { await runtape(tape); tape = ""; }
        let objfile = null;
        let objdata = 'Za';
        let objid = plugs.slice(column, column + 2);
        let objz  = plugs.slice(column + 2, column + 4);
        column += 4;

        if (!player.item || player.item.startsWith('Za')) {
          if (objid.charAt(0) === 'S') {
            player.z = decodeZ(objz, gfxZBase);
          }
        }

        let pZStr = encodeZ(player.z, gfxZBase);
        let odSearchPattern = 'w/' + player.map + '/' + objid + pZStr + '??';
        let odFilesResponse = await DOS.fileSearch(drive, odSearchPattern);

        if (odFilesResponse.success && odFilesResponse.results.length > 0) {
          for (let i = 0; i < odFilesResponse.results.length; i++) {
            let entryName = odFilesResponse.results[i].name;
            let matchedBase = entryName.substring(entryName.lastIndexOf('/') + 1);
            if (entryName === 'w/' + player.map + '/' + matchedBase &&
                matchedBase.length === 6 &&
                matchedBase.startsWith(objid + pZStr)) {
              objfile = entryName;
              objdata = matchedBase.substring(4, 6);
              break;
            }
          }
        }

        if (objfile != null && typeof UNIVAC === 'function') {
          let uResult = await UNIVAC(drive, player.fullPath, objfile, session, {
            playerStatus: getPlayerStatus(player),
            opt: objdata
          });
          if (uResult) {
            player.map      = uResult.sector;
            player.z        = uResult.z;
            player.avatar   = uResult.avatar;
            if (uResult.playerid) player.pubId = uResult.playerid;
            if (uResult.item) player.item = uResult.item + player.pubId;
            player.fullPath = uResult.fullPath;
            if (uResult.memRegs) player.memRegs = uResult.memRegs;
            output += uResult.output;
          }
        }
        break;
      }

      case 'WH': {
        if (tape) { await runtape(tape); tape = ""; }
        let online = [];
        for (let entry of playerIndex.values()) {
          if (!entry || entry.drive !== drive) continue;
          if (!entry.username || !entry.item || entry.item.startsWith('Za')) continue;
          let cleanName = String(entry.username)
            .replace(/[\x00-\x1f\x7f~|]/g, '')
            .replace(/--/g, '-')
            .trim();
          if (!cleanName) continue;
          let cleanPub = String(entry.pubId || '')
            .replace(/[^A-Za-z0-9]/g, '')
            .slice(0, 4);
          online.push({
            name: cleanName,
            pubId: cleanPub,
            isGuest: !entry.userKey
          });
        }
        online.sort(function (a, b) {
          if (a.isGuest !== b.isGuest) return a.isGuest ? 1 : -1;
          return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
        });
        let encoded = online.map(function (p) {
          return p.pubId ? (p.name + '|' + p.pubId) : p.name;
        }).join('~');
        output += 'S^WH' + encoded + '--^S';
        if (!session) {
          refresh = false;
          skipPostTick = true;
        }
        break;
      }

      case 'OC': {
        if (tape) { await runtape(tape); tape = ""; }
        let objfile = null;
        let objid  = plugs.slice(column, column + 2);
        let objz   = plugs.slice(column + 2, column + 4);
        let objopt = plugs.slice(column + 4, column + 6);
        column += 6;

        if (!player.item || player.item.startsWith('Za')) {
          if (objid.charAt(0) === 'S') {
            player.z = decodeZ(objz, gfxZBase);
          }
        }

        let pZStr = encodeZ(player.z, gfxZBase);
        let ocSearchPattern = 'w/' + player.map + '/' + objid + pZStr + '??';
        let ocFilesResponse = await DOS.fileSearch(drive, ocSearchPattern);

        if (ocFilesResponse.success && ocFilesResponse.results.length > 0) {
          for (let i = 0; i < ocFilesResponse.results.length; i++) {
            let entryName = ocFilesResponse.results[i].name;
            let matchedBase = entryName.substring(entryName.lastIndexOf('/') + 1);
            if (entryName === 'w/' + player.map + '/' + matchedBase &&
                matchedBase.length === 6 &&
                matchedBase.startsWith(objid + pZStr)) {
              objfile = entryName;
              break;
            }
          }
        }

        if (objfile != null && typeof UNIVAC === 'function') {
          let uResult = await UNIVAC(drive, player.fullPath, objfile, session, {
            playerStatus: getPlayerStatus(player),
            opt: objopt
          });
          if (uResult) {
            player.map      = uResult.sector;
            player.z        = uResult.z;
            player.avatar   = uResult.avatar;
            if (uResult.playerid) player.pubId = uResult.playerid;
            if (uResult.item) player.item = uResult.item + player.pubId;
            player.fullPath = uResult.fullPath;
            if (uResult.memRegs) player.memRegs = uResult.memRegs;
            output += uResult.output;
          }
        }
        break;
      }

      case 'ID': {
        if (tape) { await runtape(tape); tape = ""; }
        let itemId = plugs.slice(column, column + 2);
        let itemZ  = plugs.slice(column + 2, column + 4);
        column += 4;

        let searchPrefix = 'w/' + player.map + '/' + itemId;
        let filesResponse = await DOS.fileSearch(drive, searchPrefix + '*');

        if (filesResponse.success && filesResponse.results.length > 0) {
          let matchedPath = null;
          let matchedBase = null;

          for (let i = 0; i < filesResponse.results.length; i++) {
            let entryName = filesResponse.results[i].name;
            let base = entryName.split('/').pop();
            if (entryName !== 'w/' + player.map + '/' + base) continue;
            if (base.substring(0, 2) !== itemId || base.substring(2, 4) !== itemZ) continue;
            if (itemId >= 'Sa' && itemId < 'Ua') {
              if (base.length < 8) continue;
            } else {
              if (base.length !== 4 && !(base.length === 5 && /^[A-Za-z0-9]$/.test(base.charAt(4)))) continue;
            }

            let candidateFullId = base.length >= 8 ? (itemId + base.substring(4, 8)) : itemId;
            if (!matchedPath) {
              matchedPath = entryName;
              matchedBase = base;
            }
            if (candidateFullId === player.item) {
              matchedPath = entryName;
              matchedBase = base;
              break;
            }
          }

          if (matchedPath) {
            let matchedPubId = matchedBase.length >= 8 ? matchedBase.substring(4, 8) : "";
            let matchedFullId = matchedPubId ? itemId + matchedPubId : itemId;

            if (itemId === 'Zj') {
              if (typeof UNIVAC === 'function') {
                let uResult = await UNIVAC(drive, player.fullPath, 'w/f', session, {
                  playerStatus: getPlayerStatus(player)
                });

                if (uResult) {
                  player.map      = uResult.sector;
                  player.z        = uResult.z;
                  player.avatar   = uResult.avatar;
                  if (uResult.playerid) player.pubId = uResult.playerid;
                  if (uResult.item) player.item = uResult.item + player.pubId;
                  player.fullPath = uResult.fullPath;
                  if (uResult.memRegs) player.memRegs = uResult.memRegs;
                  output += uResult.output;
                }
              }
              break;
            }

            if (matchedFullId === player.item) {
              let invLoad = await DOS.fileLoad(drive, '/', player.fullPath, session);
              let inventoryData = (invLoad.success && invLoad.content) ? invLoad.content : '';
              output += "S^Wi" + inventoryData + "--^S";
              break;
            }

            if (itemId >= 'Aa' && itemId < 'Qa') { tape += 'XnWd' + itemId; }
          }
        }
        break;
      }

      case 'Xt': {
        if (tape) { await runtape(tape); tape = ""; }
        let playerid = plugs.slice(column, column + 4);
        column = column + 4;
        if (!player.item || player.item.startsWith('Za')) { break; }
        await runtape('Xt' + playerid);
        break;
      }

      case 'Wl': {
        if (tape) { await runtape(tape); tape = ""; }
        refresh = false;

        let myTeam = player.item ? player.item.substring(0, 2) : 'Za';
        let tsStr = "";

        if (myTeam >= 'Sa' && myTeam <= 'Sd') {
          let tsLoad = await DOS.fileLoad(drive, '/', 'w/' + myTeam, session);
          tsStr = (tsLoad.success && tsLoad.content) ? tsLoad.content : "";
        }

        let activeSectors = {};

        let pListRes = await DOS.fileList(drive, 'p/', null, session);
        if (pListRes && pListRes.success && pListRes.listing) {
          let pFiles = pListRes.listing.trim().split(/\s+/);
          for (let i = 0; i < pFiles.length; i++) {
            if (!pFiles[i]) continue;
            let pLoad = await DOS.fileLoad(drive, '/', 'p/' + pFiles[i], session);
            if (pLoad.success && pLoad.content && pLoad.content.length >= 2) {
              let sec = pLoad.content.substring(0, 2);
              activeSectors[sec] = true;
            }
          }
        }

        let myVisibleSectors = calculateLineOfSight(drive, player.map);
        for (let i = 0; i < myVisibleSectors.length; i++) {
          activeSectors[myVisibleSectors[i]] = true;
        }

        let pCSVArr = [];
        let currentlyVisibleSectorsArr = [];

        for (let sec in activeSectors) {
          let secListRes = await DOS.fileList(drive, 'w/' + sec, null, session);
          if (secListRes && secListRes.success && secListRes.listing) {
            let wFiles = secListRes.listing.trim().split(/\s+/);
            let secPlayers = [];
            let teammateInSector = false;
            let isDirectLoS = myVisibleSectors.includes(sec);

            for (let j = 0; j < wFiles.length; j++) {
              let fname = wFiles[j];
              if (fname && fname.length >= 8) {
                let fid = fname.substring(0, 2);
                if (fid >= 'Sa' && fid < 'Ua') {
                  let fz = fname.substring(2, 4);
                  let uid = fname.substring(4, 8);
                  secPlayers.push(fid + sec + fz + uid);
                  if (fid === myTeam) {
                    teammateInSector = true;
                  }
                }
              }
            }

            if (teammateInSector || isDirectLoS) {
              currentlyVisibleSectorsArr.push(sec);
              if (tsStr.indexOf(sec) < 0) { tsStr += sec; }
              if (secPlayers.length > 0) {
                pCSVArr = pCSVArr.concat(secPlayers);
              }
            }
          }
        }

        if (myTeam >= 'Sa' && myTeam <= 'Ua') {
          await DOS.fileSave(drive, '/', 'w/' + myTeam, tsStr, session, 'system');
        }

        let pCSV = pCSVArr.join('~');
        let visibleSectorsStr = currentlyVisibleSectorsArr.join('');
        let zStr = encodeZ(player.z, gfxZBase);

        output += "Wl" + player.map + zStr + pCSV + "|" + visibleSectorsStr + "|" + tsStr;
        break;
      }

      case 'ST':
        skipPostTick = true;
        if (tape) { await runtape(tape); tape = ""; }
        if (session && playerIndex.has(session)) {
          output = "ST" + session;
          refresh = false;
        } else {
          let chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
          let pubId = '';
          for (let i = 0; i < 4; i++) pubId += chars.charAt(Math.floor(Math.random() * chars.length));

          let secret = Math.random().toString(36).substring(2, 10);
          session = secret;

          player = {
            drive:          drive,
            fullPath:       null,
            map:            "A1",
            item:           "",
            z:              0,
            avatar:         "",
            pubId:          pubId,
            tickMs:         moveTiming.tickMs,
            idleOffMs:      moveTiming.idleOffMs,
            lastSeen:       Date.now(),
            lastActive:     Date.now(),
            moveTokens:     1,
            lastMoveRefill: Date.now()
          };
          if (appCfg.world) {
            playerIndex.set(session, player);
            if (await DOS.dirExists(drive, 'w')) {
              await runtape("XaZa");
            }
            if (!player.item) player.item = 'Za' + (player.pubId || '');
          } else {
            player.item = 'Za' + (player.pubId || '');
            playerIndex.set(session, player);
          }

          player.persistentLogin = await isPersistentLoginDrive(drive);

          output = "ST" + session;
          refresh = false;
        }
        column = plugs.length;
        break;

      case 'WA': {
        if (tape) { await runtape(tape); tape = ""; }
        let vaAvatar = "";
        let vaTermIdx = plugs.indexOf('--', column);
        if (vaTermIdx !== -1) {
          vaAvatar = plugs.slice(column, vaTermIdx);
          column = vaTermIdx + 2;
        } else {
          vaAvatar = plugs.slice(column);
          column = plugs.length;
        }

        if (!player.item || player.item === "") break;
        if (!/^[ABEF][a-z][CDGH][a-z]$/.test(vaAvatar)) break;
        if (vaAvatar !== player.avatar) {
          await runtape("Wa" + vaAvatar + "--");
          if (player.userKey) await saveUserSnapshot(player, session);
        }
        break;
      }

      case 'LG': {
        if (tape) { await runtape(tape); tape = ""; }
        if (player.userKey) {
          output += "S^LE21^S";
          refresh = false; skipPostTick = true;
          column = plugs.length;
          break;
        }
        var guestName = 'guest' + (player.pubId || '0000');
        player.username   = guestName;
        player.userKey    = null;
        player.lastSeen   = Date.now();
        player.lastActive = player.lastSeen;
        delete player.lastLmsg;
        delete player.lastChatSig;
        initMoveBucket(player, player.lastSeen);

        if (appCfg.world) {
          if (!player.item || player.item.startsWith('Za')) {
            await runtape("Xa" + DEFAULT_PLAYER_ITEM + DEFAULT_PLAYER_INV + "--");
          }
          if ((await DOS.fileExists(drive, '/', 'w/a')).exists) {
            await runfile('w/a', { suppressSectorHooks: true });
          }
          if (player.map && (await DOS.fileExists(drive, '/', 'w/' + player.map + '/a')).exists) {
            await runfile('w/' + player.map + '/a');
          }
          output += "S^LG" + guestName + "--^S";
          await runtape("Wi");
        } else {
          player.item = 'Sa' + (player.pubId || '0000');
          playerIndex.set(session, player);
          output += "S^LG" + guestName + "--^S";
          refresh = false;
          skipPostTick = true;
        }
        break;
      }

      case 'LK': {
        if (tape) { await runtape(tape); tape = ""; }
        let cookieUser = await resolveAuthCookie(req, drive);
        if (!cookieUser) {
          output += "S^LE09^S";
          refresh = false; skipPostTick = true;
          column = plugs.length;
          break;
        }
        if (cookieUser.banned) {
          await revokeAuthCookie(req, stacker, drive);
          output += "S^LE22^S";
          refresh = false; skipPostTick = true;
          column = plugs.length;
          break;
        }
        let authDrive = await getUserAuthDrive(drive);
        let target    = await getPlayerStorageTarget(drive);
        if (!authDrive || !target.ok) {
          output += "S^LE14^S";
          refresh = false; skipPostTick = true;
          column = plugs.length;
          break;
        }
        let lockKey = 'user:' + cookieUser.userKey;
        inFlightUsers.add(lockKey);
        try {
          let resLogin = await loginWorldPlayer(cookieUser.username, cookieUser.authRec, authDrive, target);
          output += resLogin.output;
          if (!resLogin.ok) {
            refresh = false; skipPostTick = true;
            column = plugs.length;
          }
        } finally {
          inFlightUsers.delete(lockKey);
        }
        break;
      }

      case 'LI': {
        if (tape) { await runtape(tape); tape = ""; }
        let endUser = plugs.indexOf('--', column);
        let uName = endUser !== -1 ? plugs.slice(column, endUser) : '';
        column = endUser !== -1 ? endUser + 2 : plugs.length;
        let endPass = plugs.indexOf('--', column);
        let uPass = endPass !== -1 ? plugs.slice(column, endPass) : '';
        column = endPass !== -1 ? endPass + 2 : plugs.length;

        let err = validateCredentials(uName, uPass);
        if (err) {
          output += "S^LE" + err + "^S";
          refresh = false; skipPostTick = true;
          column = plugs.length;
          break;
        }

        let authDrive = await getUserAuthDrive(drive);
        let target    = await getPlayerStorageTarget(drive);
        if (!authDrive || !target.ok) {
          output += "S^LE14^S";
          refresh = false; skipPostTick = true;
          column = plugs.length;
          break;
        }

        let userKey  = uName.toLowerCase();
        let lockKey  = 'user:' + userKey;
        let authPath = getUserAuthPath(userKey);

        inFlightUsers.add(lockKey);
        try {
          let uLoad = await DOS.fileLoad(authDrive, '/', authPath, 'system');
          if (!uLoad.success) {
            output += (uLoad.error && uLoad.error !== 'file not found') ? "S^LE14^S" : "S^LE09^S";
            refresh = false; skipPostTick = true;
            column = plugs.length;
            break;
          }

          let authRec = parsePlayerRecord(uLoad.content);
          if (!authRec || !verifyPassword(uPass, String(authRec.password || '').trim())) {
            output += "S^LE09^S";
            refresh = false; skipPostTick = true;
            column = plugs.length;
            break;
          }

          let exactName = String(authRec.username || uName).trim();
          let resLogin = await loginWorldPlayer(exactName, authRec, authDrive, target);
          output += resLogin.output;
          if (!resLogin.ok) {
            refresh = false; skipPostTick = true;
            column = plugs.length;
          } else {
            let existingCookie = await resolveAuthCookie(req, drive);
            if (!existingCookie || existingCookie.userKey !== userKey) {
              await issueAuthCookie(req, stacker, authDrive, {
                username: exactName,
                userKey:  userKey,
                created:  authRec.created || DOS.timestamp()
              });
            }
          }
        } finally {
          inFlightUsers.delete(lockKey);
        }
        break;
      }

      case 'LC': {
        if (tape) { await runtape(tape); tape = ""; }
        let endUser = plugs.indexOf('--', column);
        let uName = endUser !== -1 ? plugs.slice(column, endUser) : '';
        column = endUser !== -1 ? endUser + 2 : plugs.length;
        let endPass = plugs.indexOf('--', column);
        let uPass = endPass !== -1 ? plugs.slice(column, endPass) : '';
        column = endPass !== -1 ? endPass + 2 : plugs.length;

        // Optional 3rd field: email--
        let uEmail = '';
        if (column < plugs.length) {
          let endEmail = plugs.indexOf('--', column);
          if (endEmail !== -1) {
            uEmail = plugs.slice(column, endEmail).trim();
            column = endEmail + 2;
          }
        }

        if (player.userKey) {
          output += "S^LE21^S";
          refresh = false; skipPostTick = true;
          column = plugs.length;
          break;
        }

        let err = validateCredentials(uName, uPass, uEmail);
        if (err) {
          output += "S^LE" + err + "^S";
          refresh = false; skipPostTick = true;
          column = plugs.length;
          break;
        }

        let authDrive = await getUserAuthDrive(drive);
        let target    = await getPlayerStorageTarget(drive);
        if (!authDrive || !target.ok) {
          output += "S^LE14^S";
          refresh = false; skipPostTick = true;
          column = plugs.length;
          break;
        }

        let userKey  = uName.toLowerCase();
        let lockKey  = 'user:' + userKey;
        let authPath = getUserAuthPath(userKey);

        inFlightUsers.add(lockKey);
        try {
          let exAuth = await DOS.fileExists(authDrive, '/', authPath);
          if (!exAuth.success) {
            output += "S^LE14^S";
            refresh = false; skipPostTick = true;
            column = plugs.length;
            break;
          }
          if (exAuth.exists) {
            output += "S^LE10^S";
            refresh = false; skipPostTick = true;
            column = plugs.length;
            break;
          }

          let nowTs = DOS.timestamp();
          let createdAuth = await saveUserAuthRecord(authDrive, userKey, {
            username: uName,
            password: hashPassword(uPass),
            email:    uEmail,
            status:   'player',
            created:  nowTs
          }, true);

          if (!createdAuth.success) {
            output += "S^LE" + (createdAuth.exists ? "10" : "14") + "^S";
            refresh = false; skipPostTick = true;
            column = plugs.length;
            break;
          }

          // If guest had collected items/avatar before registering, carry them into gfxPlayerFile
          if (appCfg.world && !appCfg.lazyProfile && player.item && !player.item.startsWith('Za')) {
            player.username  = uName;
            player.userKey   = userKey;
            player.status    = 'player';
            player.lastLogin = nowTs;
            player.server    = '';
            await saveUserSnapshot(player, session, { server: '' });
          }

          if (session) playerIndex.delete(session);
          player.userKey = null; // avoid double-save on guest cleanup
          await removePlayerFromWorld(player, session);
          session = null;
          output += "S^LC" + uName + "--LO--^S";
          refresh = false; skipPostTick = true;
          column = plugs.length;
          break;
        } finally {
          inFlightUsers.delete(lockKey);
        }
      }

      case 'LO': {
        if (tape) { await runtape(tape); tape = ""; }
        if (session) playerIndex.delete(session);
        var loOmegaOut = await removePlayerFromWorld(player, session);
        if (loOmegaOut) output += loOmegaOut;
        session = null;
        output += "S^LO--^S";
        refresh = false; skipPostTick = true;
        column = plugs.length;
        break;
      }

      case 'OO':
        refresh = false;
        column = plugs.length;
        break;
    }
  }

  if (tape) { await runtape(tape); tape = ""; }

  var baseBefore = String(avatarBeforeTape || '').split('-')[0];
  var baseAfter  = String(player.avatar || '').split('-')[0];
  if (!skipPostTick && session && player.userKey && baseAfter !== baseBefore) {
    await saveUserSnapshot(player, session);
  }

  if (!skipPostTick && session) {
    if (appCfg.world) {
      if (player.item && player.item.length >= 2) {
        var team = player.item.substring(0, 2);
        if (team >= 'Sa' && team <= 'Sd') {
          let tsLoad = await DOS.fileLoad(drive, '/', 'w/' + team, session);
          let tsStr = (tsLoad.success && tsLoad.content) ? tsLoad.content : "";
          if (tsStr.indexOf(player.map) < 0) {
            tsStr = tsStr + player.map;
            await DOS.fileSave(drive, '/', 'w/' + team, tsStr, session, 'system');
          }
        }
      }

      if (player.pubId && player.map) {
        let tagPath = 'w/' + player.map + '/Xt' + player.pubId;
        let tagRes = await DOS.fileLoad(drive, '/', tagPath, session);
        if (tagRes.success && tagRes.content) {
          let attackVal = tagRes.content.substring(4, 6);
          await DOS.fileDelete(drive, '/', tagPath, session);
          if ((await DOS.fileExists(drive, '/', 'w/t')).exists) {
            await runfile('w/t', { opt: attackVal });
          }
        }
      }

      if (
        player.fullPath &&
        player.item &&
        !player.item.startsWith('Za') &&
        player.map &&
        (await DOS.fileExists(drive, '/', 'w/' + player.map + '/c')).exists
      ) {
        await runfile('w/' + player.map + '/c');
      }
      if ((await DOS.fileExists(drive, '/', 'w/c')).exists) await runfile('w/c');

      let curZStr = encodeZ(parseInt(player.z, 10) || 0, gfxZBase);
      if (player.chatPath && player.chatLoc !== (player.map + curZStr)) {
        await DOS.fileDelete(drive, '/', player.chatPath, session);
        player.chatPath = null;
        player.chatLoc  = null;
      }
    }

    var now = Date.now();
    player.lastSeen = now;
    if (!isIdlePoll || !player.lastActive) {
      player.lastActive = now;
    }
    playerIndex.set(session, player);
  }

  if (!appCfg.world) refresh = false;

  if (refresh) {
    let items = [];
    let chatMessages = [];
    let chatSigParts = [];

    let secDirEntries = await DOS.getDirEntries(drive, 'w/' + player.map, { includeSizes: false });
    if (secDirEntries && Array.isArray(secDirEntries.files)) {
      for (let fi = 0; fi < secDirEntries.files.length; fi++) {
        let fEntry = secDirEntries.files[fi];
        let fname = DOS.rawBaseName(fEntry.name);
        if (!fname || fname.length <= 1) continue;

        if (fname.indexOf('Wb') === 0 && fname.length >= 8) {
          let bZStr = fname.substring(2, 4);
          let bPub  = fname.substring(4, 8);
          let bZ    = decodeZ(bZStr, gfxZBase);

          if (bPub === player.pubId && bZ !== (parseInt(player.z, 10) || 0)) {
            await DOS.fileDelete(drive, '/', 'w/' + player.map + '/' + fname, session);
            continue;
          }

          let bLoad = await DOS.fileLoad(drive, '/', 'w/' + player.map + '/' + fname, session);
          if (bLoad.success && bLoad.content) {
            let safeMsg = String(bLoad.content).replace(/[\r\n~]/g, ' ').trim();
            if (safeMsg) {
              let msgId = fname + '@' + (fEntry.timestamp || '') + '|' + safeMsg;
              chatMessages.push({
                id: msgId,
                scope: 'sector',
                z: bZ,
                pubId: bPub,
                text: safeMsg
              });
              chatSigParts.push(msgId);
            }
          }
          continue;
        }

        items.push(fname);
      }
    }

    let myTeam = (player.item && player.item.length >= 2) ? player.item.substring(0, 2) : 'Za';
    let wDirEntries = await DOS.getDirEntries(drive, 'w', { includeSizes: false });
    if (wDirEntries && Array.isArray(wDirEntries.files)) {
      let worldChatFiles = [];
      for (let wi = 0; wi < wDirEntries.files.length; wi++) {
        let wf = DOS.rawBaseName(wDirEntries.files[wi].name);
        if (!wf) continue;
        if (wf.indexOf('Wg') === 0 || wf.indexOf('Ws') === 0 || (myTeam !== 'Za' && wf.indexOf('Wt' + myTeam) === 0)) {
          worldChatFiles.push(wf);
        }
      }
      worldChatFiles.sort();

      for (let wci = 0; wci < worldChatFiles.length; wci++) {
        let wf = worldChatFiles[wci];
        let wLoad = await DOS.fileLoad(drive, '/', 'w/' + wf, session);
        if (!wLoad.success || !wLoad.content) continue;
        let safeMsg = String(wLoad.content).replace(/[\r\n~]/g, ' ').trim();
        if (!safeMsg) continue;

        let scope = wf.indexOf('Ws') === 0 ? 'server' : (wf.indexOf('Wt') === 0 ? 'team' : 'global');
        chatMessages.push({
          id: wf,
          scope: scope,
          z: -1,
          pubId: '',
          text: safeMsg
        });
        chatSigParts.push(wf + '|' + safeMsg);
      }
    }

    let chatSig = chatSigParts.join('~');
    if (player.lastChatSig !== chatSig) {
      player.lastChatSig = chatSig;
      let safeJson = JSON.stringify(chatMessages)
        .replace(/--/g, '\\u002d\\u002d')
        .replace(/\^S/g, '\\u005eS');
      output += 'S^WC' + safeJson + '--^S';
    }

    let lmsgLoad = await DOS.fileLoad(drive, '/', 'a/gfxLoginMsg', 'system');
    let currentLmsg = (lmsgLoad.success && lmsgLoad.content)
      ? sanitizeBroadcastMsg(lmsgLoad.content)
      : '';
    if (player.lastLmsg !== currentLmsg) {
      player.lastLmsg = currentLmsg;
      output += 'S^LM' + currentLmsg + '--^S';
    }

    let numericZ = parseInt(player.z, 10) || 0;
    let z = numericZ < 0 ? encodeZ(0, gfxZBase) : encodeZ(numericZ, gfxZBase);

    let pItemId = player.item ? player.item.substring(0, 2) : "Za";
    let pPubId = player.pubId ? player.pubId : "0000";
    if (pPubId.length < 4) pPubId = pPubId.padEnd(4, '0');

    output = "PI" + pItemId + z + pPubId + output;
    output += "RF" + player.map + z + items.join('~');
  }
  return respondRetro(stacker, output, session);
}

async function isDevTeamMember(driveName, userKey) {
  if (!driveName || !userKey || !(await DOS.dirExists(driveName, 'a'))) return false;
  var devLoad = await DOS.fileLoad(driveName, '/', 'a/playerDevTeam', 'system');
  if (!devLoad.success || !devLoad.content) return false;
  var members = devLoad.content
    .split(/\r?\n/)
    .map(function (s) { return s.trim().toLowerCase(); })
    .filter(Boolean);
  return members.indexOf(String(userKey).toLowerCase()) !== -1;
}

// ── DevTeam Remote GFX Map Editor (Independent of Plugboard) ──────────────────

async function handleGfxDevCommand(req, res, rawCmd, drive, session) {
  var player = session ? playerIndex.get(session) : null;

  function sendDev(ok, output, extra) {
    logRequest(req, 'GFX', drive, (player && player.username) || '-', session, { success: ok });
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(Object.assign({ ok: !!ok, output: String(output == null ? '' : output) }, extra || {})));
  }

  if (!player) {
    return sendDev(false, 'Error: [.4]Not connected/logged in to server.[.]');
  }

  drive = DOS.resolveDriveName(player.drive || drive) || drive;
  var driveObj = DOS.getDrive(drive);
  if (!driveObj) {
    return sendDev(false, 'Error: [.4]Drive "' + drive + '" is not mounted.[.]');
  }

  // Parse command before authorization
  var trimmed = String(rawCmd || '').trim();
  if (!trimmed) return sendDev(false, 'Error: [.4]Empty GFX command.[.]');

  var spIdx  = trimmed.search(/\s/);
  var sub    = (spIdx === -1 ? trimmed : trimmed.substring(0, spIdx)).toLowerCase();
  var argStr = spIdx === -1 ? '' : trimmed.substring(spIdx + 1).trim();
  var args   = argStr ? argStr.split(/\s+/) : [];

  if (sub === 'reset') {
    // Any active player (registered or guest) may reset to spawn, but not unauthenticated Za sessions
    if (!player.item || player.item.startsWith('Za')) {
      return sendDev(false, 'Error: [.4]Login first before resetting.[.]');
    }
    if (driveObj.readOnly) {
      return sendDev(false, 'Error: [.4]Drive ' + drive + ':/ is read-only (ROM mode).[.]');
    }
  } else {
    // 1. Must be logged in with a real account (not guest, not Za)
    if (!player.userKey) {
      return sendDev(false, 'Error: [.4]DevTeam editing requires a logged-in account.[.]');
    }

    var isCodeRead = false;
    if (sub === 'code' || sub === 'file') {
      var preCodeMatch = argStr.match(/^(\S+)(?:\s+([\s\S]+))?$/);
      if (preCodeMatch && preCodeMatch[2] === undefined) {
        isCodeRead = true;
      }
    } else if (sub === 'qlist') {
      isCodeRead = true;
    }

    // 2. Sysop authorization check for writes and all other dev commands
    if (!isCodeRead) {
      if (driveObj.readOnly) {
        return sendDev(false, 'Error: [.4]Drive ' + drive + ':/ is read-only (ROM mode).[.]');
      }

      if (!(await isDevTeamMember(drive, player.userKey))) {
        return sendDev(false, 'Error: [.4]DevTeam Access Needed to Save Files[.]', {
          reason: 'devteam_required'
        });
      }
    }
  }

  player.lastSeen   = Date.now();
  player.lastActive = player.lastSeen;

  // 3. Read drive geometry / Z-base config
  var gfxZBase = 10;
  var zBaseRes = await DOS.fileLoad(drive, '/', 'a/gfxZBase', 'system');
  if (zBaseRes.success && zBaseRes.content) {
    var parsedB = parseInt(zBaseRes.content.trim(), 10);
    if (!isNaN(parsedB) && ((parsedB >= 2 && parsedB <= 36) || parsedB === 52)) gfxZBase = parsedB;
  }

  var gridWide = 8;
  var gridTall = 12;
  var gwRes = await DOS.fileLoad(drive, '/', 'a/gfxGridWide', 'system');
  if (!gwRes.success) gwRes = await DOS.fileLoad(drive, '/', 'a/mapx', 'system');
  if (gwRes.success && gwRes.content) {
    var gw = parseInt(gwRes.content.trim(), 10);
    if (!isNaN(gw) && gw > 0) gridWide = gw;
  }
  var gtRes = await DOS.fileLoad(drive, '/', 'a/gfxGridTall', 'system');
  if (!gtRes.success) gtRes = await DOS.fileLoad(drive, '/', 'a/mapy', 'system');
  if (gtRes.success && gtRes.content) {
    var gt = parseInt(gtRes.content.trim(), 10);
    if (!isNaN(gt) && gt > 0) gridTall = gt;
  }

  var sector   = player.map || 'Bc';
  var maxTiles = gridWide * gridTall;
  var curZ     = parseInt(player.z, 10) || 0;
  if (curZ < 0) curZ = 0;
  if (curZ >= maxTiles) curZ = maxTiles - 1;
  var zStr = encodeZ(curZ, gfxZBase);

  function isValidSectorId(sec) {
    return VALID_SECTOR_ID_RE.test(sec);
  }

  switch (sub) {
    case 'upstash': {
      if (!upstashAdmin.isConfigured()) {
        return sendDev(false, 'Error: [.4]Upstash is not configured on this server.[.]');
      }

      var uFlags = {};
      var uArgs = [];
      for (var ui = 0; ui < args.length; ui++) {
        var ut = args[ui];
        if (ut === '-y' || ut === '--yes' || ut === '-f' || ut === '--force') {
          uFlags.yes = true;
        } else {
          uArgs.push(ut);
        }
      }

      var uAction = (uArgs[0] || '').toLowerCase();
      if (!uAction) {
        return sendDev(false, 'Usage: gfx upstash <save|load|list> [drive]');
      }

      if (uAction === 'list') {
        var lRes = await upstashAdmin.listGfx();
        if (!lRes.ok) return sendDev(false, 'Error: [.4]' + lRes.error + '[.]');
        var listNames = lRes.names;
        if (uArgs[1]) {
          var filterTerm = uArgs[1].replace(/:$/, '').toLowerCase();
          listNames = listNames.filter(function (n) {
            return n.toLowerCase().indexOf(filterTerm) !== -1;
          });
        }
        if (!listNames.length) {
          return sendDev(true, uArgs[1]
            ? ('(no .gfx files matching "' + uArgs[1] + '" on Upstash)')
            : '(no .gfx files saved on Upstash)', { names: [] });
        }
        return sendDev(true, 'Upstash .gfx files (' + listNames.length + '):\n  ' + listNames.join('\n  '), {
          names: listNames
        });
      }

      var targetArg = uArgs[1] ? uArgs[1].replace(/:$/, '') : drive;

      if (uAction === 'save') {
        var resolvedSave = DOS.resolveDriveName(targetArg);
        if (!resolvedSave) return sendDev(false, 'Error: [.4]Drive "' + targetArg + '" is not mounted.[.]');
        if (resolvedSave !== drive && !(await isDevTeamMember(resolvedSave, player.userKey))) {
          return sendDev(false, 'Error: [.4]DevTeam Access Needed on ' + resolvedSave + ':/[.]', { reason: 'devteam_required' });
        }
        var sRes = await upstashAdmin.saveGfx(resolvedSave);
        if (!sRes.ok) return sendDev(false, 'Error: [.4]' + sRes.error + '[.]');
        return sendDev(
          true,
          'Saved ' + sRes.drive + ':/ to Upstash (' + sRes.gfx + ', ' + sRes.count + ' entries, ' + DOS.formatSize(sRes.bytes) + ').',
          { drive: sRes.drive, gfx: sRes.gfx, count: sRes.count, bytes: sRes.bytes }
        );
      }

      if (uAction === 'load') {
        var resolvedLoad = DOS.resolveDriveName(targetArg);
        if (!resolvedLoad) return sendDev(false, 'Error: [.4]Drive "' + targetArg + '" is not mounted.[.]');
        if (resolvedLoad !== drive && !(await isDevTeamMember(resolvedLoad, player.userKey))) {
          return sendDev(false, 'Error: [.4]DevTeam Access Needed on ' + resolvedLoad + ':/[.]', { reason: 'devteam_required' });
        }
        if (!uFlags.yes) {
          return sendDev(
            true,
            'This will overwrite ' + resolvedLoad + ':/ in server RAM from Upstash (preserving online players).\nRe-run to confirm: gfx upstash load ' + resolvedLoad + ' -y',
            { needsConfirm: true }
          );
        }
        var ldRes = await upstashAdmin.loadGfx(resolvedLoad);
        if (!ldRes.ok) return sendDev(false, 'Error: [.4]' + ldRes.error + '[.]');
        return sendDev(true, 'Loaded ' + ldRes.gfx + ' from Upstash into ' + ldRes.drive + ':/', {
          drive: ldRes.drive, gfx: ldRes.gfx
        });
      }

      return sendDev(false, 'Usage: gfx upstash <save|load|list> [drive]');
    }

    case 'fill': {
      var fillArg = args[0] ? String(args[0]).trim() : '';
      if (!fillArg || fillArg.toLowerCase() === 'off' || fillArg.toLowerCase() === 'none') {
        player.fillTileCode = null;
        return sendDev(true, '[.2]GFX Fill Mode DISABLED.[.]', { fill: null });
      }
      var fillCode = fillArg.substring(0, 2);
      if (!VALID_TILE_ID_RE.test(fillCode)) {
        return sendDev(false, 'Error: [.4]Invalid tile code "' + fillCode + '".[.]');
      }
      player.fillTileCode = fillCode;
      return sendDev(true, '[.4]GFX Fill Mode ENGAGED: brush set to [' + fillCode + '][.]', { fill: fillCode });
    }

    case 'tile': {
      if (!(await DOS.dirExists(drive, 'w/' + sector))) {
        return sendDev(false, 'Error: [.4]Sector "' + sector + '" does not exist.[.]');
      }

      var mPath = 'w/' + sector + '/m';
      var mLoad = await DOS.fileLoad(drive, '/', mPath, 'system');
      var mContent = (mLoad.success && mLoad.content) ? mLoad.content.replace(/\s+/g, '') : '';

      // Read-only inspect: gfx tile
      if (!args[0]) {
        var curTile = mContent.substring(curZ * 2, curZ * 2 + 2) || 'Za';
        return sendDev(true, 'Tile at ' + sector + ' Z:' + curZ + ' (' + zStr + ') = [' + curTile + ']', {
          sector: sector, z: curZ, zStr: zStr, tile: curTile
        });
      }

      var tileCode = args[0].substring(0, 2);
      if (!VALID_TILE_ID_RE.test(tileCode)) {
        return sendDev(false, 'Error: [.4]Invalid tile code "' + tileCode + '".[.]');
      }

      var targetZ = curZ;
      var targetZStr = zStr;
      if (args[1] !== undefined) {
        targetZ = /^\d+$/.test(args[1]) ? parseInt(args[1], 10) : decodeZ(args[1], gfxZBase);
        if (isNaN(targetZ) || targetZ < 0 || targetZ >= maxTiles) {
          return sendDev(false, 'Error: [.4]Z out of bounds (0..' + (maxTiles - 1) + ').[.]');
        }
        targetZStr = encodeZ(targetZ, gfxZBase);
      }

      var charIdx = targetZ * 2;
      var expectedLen = Math.max(maxTiles * 2, charIdx + 2);
      if (mContent.length < expectedLen) {
        mContent += 'Za'.repeat(Math.ceil((expectedLen - mContent.length) / 2));
      }
      mContent = mContent.substring(0, charIdx) + tileCode + mContent.substring(charIdx + 2);

      var mSave = await DOS.fileSave(drive, '/', mPath, mContent, session, player.username);
      if (!mSave.success) return sendDev(false, 'Error: [.4]' + mSave.error + '[.]');

      // Broadcast live tile update via expiring Xz marker so all clients sync their DOM + local RAM
      var xzPrefix = 'w/' + sector + '/';
      var xzMatches = await DOS.fileSearch(drive, xzPrefix + 'Xz' + targetZStr + '??');
      if (xzMatches.success && xzMatches.results.length) {
        for (var xi = 0; xi < xzMatches.results.length; xi++) {
          var xFull = xzMatches.results[xi].name;
          if (xFull.indexOf(xzPrefix) === 0 && xFull.length === xzPrefix.length + 6) {
            await DOS.fileDelete(drive, '/', xFull, session);
          }
        }
      }
      await DOS.fileSave(drive, '/', xzPrefix + 'Xz' + targetZStr + tileCode, '', session, player.username, 'X' + DOS.futureTimestamp(1));

      return sendDev(true, 'Tile ' + sector + ' Z:' + targetZ + ' (' + targetZStr + ') set to [' + tileCode + ']', {
        sector: sector, z: targetZ, zStr: targetZStr, tile: tileCode
      });
    }

    case 'obj': {
      if (!(await DOS.dirExists(drive, 'w/' + sector))) {
        return sendDev(false, 'Error: [.4]Sector "' + sector + '" does not exist.[.]');
      }

      var objId = args[0] || '';
      var objData = args[1] || '';
      if (objId.length > 2 && !objData) {
        objData = objId.substring(2);
        objId = objId.substring(0, 2);
      } else if (!objData) {
        objData = 'Za';
      }

      if (!objId || args.length > 2 || objData.length > 2) {
        return sendDev(false, 'Usage: gfx obj <2-char id> [2-char data]');
      }

      objData = objData.padEnd(2, 'a');

      if (!VALID_ITEM_ID_RE.test(objId)) {
        return sendDev(false, 'Error: [.4]Invalid object ID "' + objId + '".[.]');
      }

      var objFilename = objId + zStr + objData;
      if (!VALID_OBJ_FILE_RE.test(objFilename)) {
        return sendDev(false, 'Error: [.4]Invalid object data "' + objData + '".[.]');
      }

      // Replace any existing 6-char static object with the same id+zStr prefix
      // (matching cylon-gfx.js mapObjs replacement) while preserving its punch code.
      var objPrefix = 'w/' + sector + '/';
      var existingContent = '';
      var existingMatches = await DOS.fileSearch(drive, objPrefix + objId + zStr + '??');
      if (existingMatches.success && existingMatches.results.length) {
        for (var oi = 0; oi < existingMatches.results.length; oi++) {
          var oFull = existingMatches.results[oi].name;
          var oBase = oFull.substring(objPrefix.length);
          if (oFull.indexOf(objPrefix) === 0 && oBase.length === 6 && oBase.substring(0, 4) === (objId + zStr)) {
            if (!existingContent) {
              var prevLoad = await DOS.fileLoad(drive, '/', oFull, session);
              if (prevLoad.success && typeof prevLoad.content === 'string') {
                existingContent = prevLoad.content;
              }
            }
            if (oBase !== objFilename) {
              await DOS.fileDelete(drive, '/', oFull, session);
            }
          }
        }
      }

      var saveObj = await DOS.fileSave(drive, '/', objPrefix + objFilename, existingContent, session, player.username);
      if (!saveObj.success) return sendDev(false, 'Error: [.4]' + saveObj.error + '[.]');

      return sendDev(true, 'Saved object ' + sector + '/' + objFilename, {
        sector: sector, z: curZ, zStr: zStr, filename: objFilename
      });
    }

    case 'item': {
      if (!(await DOS.dirExists(drive, 'w/' + sector))) {
        return sendDev(false, 'Error: [.4]Sector "' + sector + '" does not exist.[.]');
      }
      var itemId = args[0] || '';

      if (!VALID_ITEM_ID_RE.test(itemId)) {
        return sendDev(false, 'Error: [.4]Invalid item ID "' + itemId + '".[.]');
      }

      var itemFilename = itemId + zStr;
      var saveItem = await DOS.fileSave(drive, '/', 'w/' + sector + '/' + itemFilename, '', session, player.username);
      if (!saveItem.success) return sendDev(false, 'Error: [.4]' + saveItem.error + '[.]');

      return sendDev(true, 'Saved item ' + sector + '/' + itemFilename, {
        sector: sector, z: curZ, zStr: zStr, filename: itemFilename
      });
    }

    case 'reset': {
      var sp = await getSpawnDefaults(drive, gfxZBase);
      var targetSec = sp.sector;
      if (!isValidSectorId(targetSec) || !(await DOS.dirExists(drive, 'w/' + targetSec))) {
        return sendDev(false, 'Error: [.4]Spawn sector "' + targetSec + '" does not exist.[.]');
      }

      var targetZ = decodeZ(sp.zStr, gfxZBase);
      if (isNaN(targetZ) || targetZ < 0 || targetZ >= maxTiles) targetZ = 0;
      var targetZStr = encodeZ(targetZ, gfxZBase);

      var oldSec = player.map;
      var sectorChanged = !!(oldSec && oldSec !== targetSec);
      var isLoggedInPlayer = !!(player.fullPath && player.item && !player.item.startsWith('Za') && typeof UNIVAC === 'function');
      var hookOutput = '';
      var pStatus = player.userKey ? (player.status || 'player') : 'guest';

      if (sectorChanged && isLoggedInPlayer && (await DOS.fileExists(drive, '/', 'w/' + oldSec + '/z')).exists) {
        var zRes = await UNIVAC(drive, player.fullPath, 'w/' + oldSec + '/z', session, {
          playerStatus: pStatus,
          suppressSectorHooks: true
        });
        if (zRes) {
          player.map      = zRes.sector;
          player.z        = zRes.z;
          player.avatar   = zRes.avatar;
          if (zRes.playerid) player.pubId = zRes.playerid;
          if (zRes.item) player.item = zRes.item + player.pubId;
          player.fullPath = zRes.fullPath;
          if (zRes.output) hookOutput += zRes.output;
        }
      }

      var pubId = player.pubId || (await UNIVAC.tickOdometer(drive));
      player.pubId = pubId;

      var pId = (player.item && player.item.length >= 2 && !player.item.startsWith('Za'))
        ? player.item.substring(0, 2)
        : DEFAULT_PLAYER_ITEM;
      var newPath = 'w/' + targetSec + '/' + pId + targetZStr + pubId;

      var invLoad = player.fullPath ? (await DOS.fileLoad(drive, '/', player.fullPath, session)) : { success: false };
      var invContent = (invLoad.success && typeof invLoad.content === 'string') ? invLoad.content : DEFAULT_PLAYER_INV;

      var pSave = await DOS.fileSave(drive, '/', newPath, invContent, session, session);
      if (!pSave.success) return sendDev(false, 'Error: [.4]' + pSave.error + '[.]');

      if (player.fullPath && player.fullPath !== newPath) {
        await DOS.fileDelete(drive, '/', player.fullPath, session);
      }
      if (player.chatPath) {
        await DOS.fileDelete(drive, '/', player.chatPath, session);
        player.chatPath = null;
        player.chatLoc = null;
      }

      player.fillTileCode = null;
      player.avatar = '';
      player.item = pId + pubId;
      player.fullPath = newPath;
      player.map = targetSec;
      player.z = targetZ;
      await DOS.fileSave(drive, '/', 'p/' + pubId, targetSec + targetZStr, session, session);

      if (sectorChanged && isLoggedInPlayer && (await DOS.fileExists(drive, '/', 'w/' + targetSec + '/a')).exists) {
        var aRes = await UNIVAC(drive, player.fullPath, 'w/' + targetSec + '/a', session, {
          playerStatus: pStatus
        });
        if (aRes) {
          player.map      = aRes.sector;
          player.z        = aRes.z;
          player.avatar   = aRes.avatar;
          if (aRes.playerid) player.pubId = aRes.playerid;
          if (aRes.item) player.item = aRes.item + player.pubId;
          player.fullPath = aRes.fullPath;
          if (aRes.output) hookOutput += aRes.output;
        }
      }

      var resetAppCfg = await getDriveAppConfig(drive);
      if (player.userKey && (!resetAppCfg.lazyProfile || player.hasProfile)) {
        await saveUserSnapshot(player, session);
      }

      var finalZ = parseInt(player.z, 10) || 0;
      var finalZStr = encodeZ(finalZ, gfxZBase);

      return sendDev(true, 'Reset to spawn ' + player.map + ' (Z:' + finalZ + '). Select a new avatar.', Object.assign({
        sector: player.map, z: finalZ, zStr: finalZStr, avatar: ''
      }, hookOutput ? { plugs: hookOutput } : {}));
    }

    case 'lmsg':
    case 'smsg': {
      var isServerMsg = (sub === 'smsg');
      var msgPath = isServerMsg ? 'a/gfxServerMsg' : 'a/gfxLoginMsg';
      var labelName = isServerMsg ? 'Server message' : 'Login message';

      if (!argStr) {
        var curLoad = await DOS.fileLoad(drive, '/', msgPath, 'system');
        var curMsg = (curLoad.success && curLoad.content) ? sanitizeBroadcastMsg(curLoad.content) : '';
        return sendDev(true, labelName + ': ' + (curMsg || '(none)'));
      }

      var rawMsg = argStr.trim();
      var isClear = (rawMsg === '""' || rawMsg === "''" || rawMsg.toLowerCase() === 'null');
      if (!isClear && rawMsg.length >= 2 &&
          ((rawMsg[0] === '"' && rawMsg[rawMsg.length - 1] === '"') ||
           (rawMsg[0] === "'" && rawMsg[rawMsg.length - 1] === "'"))) {
        rawMsg = rawMsg.slice(1, -1);
      }

      var cleanMsg = isClear ? '' : sanitizeBroadcastMsg(rawMsg);

      if (!cleanMsg) {
        await DOS.fileDelete(drive, '/', msgPath, session);
        return sendDev(true, labelName + ' cleared.');
      }

      await ensureDirPath(drive, 'a');
      var msgTs = isServerMsg ? ('X' + DOS.futureTimestamp(1)) : null;
      var msgSave = await DOS.fileSave(drive, '/', msgPath, cleanMsg, session, player.username, msgTs);
      if (!msgSave.success) {
        return sendDev(false, 'Error: [.4]' + msgSave.error + '[.]');
      }

      return sendDev(
        true,
        labelName + ' set' + (isServerMsg ? ' (1 minute): ' : ': ') + cleanMsg
      );
    }

    case 'drop': {
      var dropMatch = argStr.match(/^(\S+)(?:\s+([\s\S]+))?$/);
      if (!dropMatch) {
        return sendDev(false, 'Usage: gfx drop <2-char item> [server message]');
      }

      var dropRes = await executeWorldDrop(drive, dropMatch[1], dropMatch[2] || '', session, player.username);
      if (!dropRes.ok) {
        return sendDev(false, 'Error: [.4]' + dropRes.error + '[.]');
      }

      return sendDev(
        true,
        'Dropped ' + dropRes.count + 'x ' + dropRes.item + ' across ' + dropRes.sectors + ' sector(s) (1 minute).' +
          (dropRes.message ? (' Server message: ' + dropRes.message) : ' (silent drop)'),
        { item: dropRes.item, count: dropRes.count, sectors: dropRes.sectors }
      );
    }

    case 'save': {
      var saveSector = args[0] || sector;
      if (!isValidSectorId(saveSector) || !(await DOS.dirExists(drive, 'w/' + saveSector))) {
        return sendDev(false, 'Error: [.4]Sector "' + saveSector + '" does not exist.[.]');
      }

      var dirRes = await DOS.getDirEntries(drive, 'w/' + saveSector);
      var sectorFiles = {};
      var fileCount = 0;

      for (var si = 0; si < dirRes.files.length; si++) {
        var fEntry = dirRes.files[si];
        var fname = DOS.rawBaseName(fEntry.name);
        if (!fname || fname === DOS.MANIFEST_KEY || fname.charAt(0) === '_') continue;
        // Skip temporary/expiring items (e.g. dropped items) and active players
        if (fEntry.timestamp && fEntry.timestamp.charAt(0) === 'X') continue;
        if (fname.length >= 8) continue;
        // Skip runtime UNIVAC markers (Wx, Wy, Xz, Xt, Wb, etc.)
        if ((fname.length === 4 || fname.length === 6) && (fname.charAt(0) === 'W' || fname.charAt(0) === 'X')) continue;

        var fLoaded = await DOS.fileLoad(drive, '/', fEntry.name, 'system');
        if (fLoaded.success) {
          sectorFiles[fname] = fLoaded.content == null ? '' : String(fLoaded.content);
          fileCount++;
        }
      }

      return sendDev(true, '', {
        sector: saveSector,
        count: fileCount,
        files: sectorFiles
      });
    }

    case 'del':
    case 'rm': {
      var delId = args[0] || '';

      if (!VALID_ITEM_ID_RE.test(delId)) {
        return sendDev(false, 'Usage: gfx del <2-char id> (deletes static item/object at cursor)');
      }

      var prefixPath = 'w/' + sector + '/';
      var matches = await DOS.fileSearch(drive, prefixPath + delId + zStr + '*');
      var deleted = [];
      if (matches.success && matches.results.length) {
        for (var i = 0; i < matches.results.length; i++) {
          var full = matches.results[i].name;
          if (full.indexOf(prefixPath) !== 0) continue;
          var base = full.substring(prefixPath.length);
          // Only delete 4-char items or 6-char static objects at this exact Z
          if ((base.length === 4 || base.length === 5 || base.length === 6) && base.substring(0, 4) === (delId + zStr)) {
            if ((await DOS.fileDelete(drive, '/', full, session)).success) {
              deleted.push(base);
            }
          }
        }
      }

      if (!deleted.length) {
        return sendDev(false, 'Error: [.4]No matching static object/item "' + delId + zStr + '" at Z:' + curZ + '.[.]');
      }
      return sendDev(true, 'Deleted ' + sector + '/' + deleted.join(', '), {
        sector: sector, z: curZ, deleted: deleted
      });
    }

    case 'code': {
      var codeMatch = argStr.match(/^(\S+)(?:\s+([\s\S]+))?$/);

      if (!codeMatch) {
        return sendDev(false, 'Usage: gfx code <2-char id | sector/filename> [punchcode|null]');
      }

      var targetSpec = codeMatch[1];
      var newCode = codeMatch[2];
      var targetFile = null;
      var targetSector = sector;
      var targetFilename = null;

      if (targetSpec.indexOf('/') !== -1) {
        var slashParts = targetSpec.split('/');
        if (
          slashParts.length !== 2 ||
          !isValidSectorId(slashParts[0]) ||
          !VALID_OBJ_FILE_RE.test(slashParts[1])
        ) {
          return sendDev(false, 'Usage: gfx code <2-char id | sector/filename> [punchcode|null]');
        }
        targetSector = slashParts[0];
        targetFilename = slashParts[1];
        var candidatePath = 'w/' + targetSector + '/' + targetFilename;
        if ((await DOS.fileExists(drive, '/', candidatePath)).exists) {
          targetFile = candidatePath;
        }
      } else {
        if (!VALID_ITEM_ID_RE.test(targetSpec)) {
          return sendDev(false, 'Usage: gfx code <2-char id> [punchcode|null]');
        }
        var cId = targetSpec;
        var cPrefix = 'w/' + sector + '/';
        var cMatches = await DOS.fileSearch(drive, cPrefix + cId + zStr + '??');

        if (cMatches.success && cMatches.results.length) {
          for (var ci = 0; ci < cMatches.results.length; ci++) {
            var cFull = cMatches.results[ci].name;
            var cBase = cFull.substring(cPrefix.length);
            if (cFull.indexOf(cPrefix) === 0 && cBase.length === 6 && cBase.substring(0, 4) === (cId + zStr)) {
              targetFile = cFull;
              targetFilename = cBase;
              break;
            }
          }
        }
      }

      if (!targetFile) {
        return sendDev(false, 'Error: [.4]No 6-char object "' + targetSpec + '" found.[.]');
      }

      if (newCode === undefined) {
        var cLoad = await DOS.fileLoad(drive, '/', targetFile, session);
        var loadedCode = (cLoad.success && cLoad.content != null) ? String(cLoad.content) : '';
        return sendDev(true, targetFile + ' = ' + loadedCode, {
          sector: targetSector,
          filename: targetFilename,
          code: loadedCode
        });
      }

      if (newCode === 'null') {
        newCode = '';
      }

      var cSave = await DOS.fileSave(drive, '/', targetFile, newCode, session, player.username);
      if (!cSave.success) return sendDev(false, 'Error: [.4]' + cSave.error + '[.]');
      return sendDev(true, 'Updated punch code for ' + targetFile, {
        sector: targetSector,
        filename: targetFilename,
        code: newCode
      });
    }

    case 'qlist': {
      var qTags = {};
      if (await DOS.dirExists(drive, 'q')) {
        var qListRes = await DOS.fileList(drive, 'q/', null, session);
        if (qListRes.success && qListRes.listing) {
          var qNames = qListRes.listing.trim().split(/\s+/);
          for (var qi = 0; qi < qNames.length; qi++) {
            var qName = qNames[qi];
            if (!/^[a-z0-9]{3,}$/.test(qName)) continue;
            var qLoad = await DOS.fileLoad(drive, '/', 'q/' + qName, session);
            if (qLoad.success) {
              qTags[qName] = qLoad.content == null ? '' : String(qLoad.content);
            }
          }
        }
      }
      return sendDev(true, 'Loaded ' + Object.keys(qTags).length + ' QPC tag(s).', {
        tags: qTags
      });
    }

    case 'file': {
      var fileMatch = argStr.match(/^(\S+)(?:\s+([\s\S]+))?$/);
      if (!fileMatch) {
        return sendDev(false, 'Usage: gfx file <w/...|q/...> [content|null]');
      }

      var rawSpec = String(fileMatch[1] || '').replace(/^\/+/, '');
      var newContent = fileMatch[2];

      if (!rawSpec || rawSpec.indexOf('..') !== -1 || rawSpec.indexOf('\\') !== -1 || rawSpec.indexOf(':') !== -1) {
        return sendDev(false, 'Error: [.4]Invalid file path "' + rawSpec + '".[.]');
      }

      var fParts = rawSpec.split('/');
      var parsedPath = null;

      if (fParts.length === 2 && fParts[0] === 'q' && /^[a-z0-9]{3,}$/.test(fParts[1])) {
        parsedPath = { kind: 'q', path: 'q/' + fParts[1], tag: fParts[1] };
      } else if (fParts.length === 2 && fParts[0] === 'w' && /^[abcfzt]$/.test(fParts[1])) {
        parsedPath = { kind: 'world-hook', path: 'w/' + fParts[1] };
      } else if (fParts.length === 3 && fParts[0] === 'w' && VALID_SECTOR_ID_RE.test(fParts[1])) {
        var fn = fParts[2];
        if (/^[abczem]$/.test(fn)) {
          parsedPath = { kind: 'sector-file', sector: fParts[1], filename: fn, path: 'w/' + fParts[1] + '/' + fn };
        } else if (VALID_OBJ_FILE_RE.test(fn) && !/^[WX]/.test(fn)) {
          parsedPath = { kind: 'sector-obj', sector: fParts[1], filename: fn, path: 'w/' + fParts[1] + '/' + fn };
        }
      }

      if (!parsedPath) {
        return sendDev(false, 'Error: [.4]Path "' + rawSpec + '" is not an editable world or QPC file.[.]');
      }

      // Read
      if (newContent === undefined) {
        if (!(await DOS.fileExists(drive, '/', parsedPath.path)).exists) {
          return sendDev(false, 'Error: [.4]File "' + parsedPath.path + '" not found on server.[.]', { notFound: true });
        }
        var rfLoad = await DOS.fileLoad(drive, '/', parsedPath.path, session);
        var rfCode = (rfLoad.success && rfLoad.content != null) ? String(rfLoad.content) : '';
        return sendDev(true, parsedPath.path + ' = ' + rfCode, {
          path: parsedPath.path,
          code: rfCode
        });
      }

      // Write
      if (parsedPath.kind === 'q') {
        if (!(await DOS.dirExists(drive, 'q'))) {
          var mkQ = await DOS.dirMake(drive, '/', 'q', session);
          if (!mkQ.success) return sendDev(false, 'Error: [.4]' + mkQ.error + '[.]');
        }
      } else if (parsedPath.kind === 'sector-file' || parsedPath.kind === 'sector-obj') {
        if (!(await DOS.dirExists(drive, 'w/' + parsedPath.sector))) {
          return sendDev(false, 'Error: [.4]Sector "' + parsedPath.sector + '" does not exist.[.]');
        }
      }

      if (newContent === 'null') {
        newContent = '';
      }

      var wfSave = await DOS.fileSave(drive, '/', parsedPath.path, newContent, session, player.username);
      if (!wfSave.success) return sendDev(false, 'Error: [.4]' + wfSave.error + '[.]');

      return sendDev(true, 'Saved ' + parsedPath.path + ' to server RAM drive.', {
        path: parsedPath.path,
        code: newContent
      });
    }

    case 'exits': {
      if (!(await DOS.dirExists(drive, 'w/' + sector))) {
        return sendDev(false, 'Error: [.4]Sector "' + sector + '" does not exist.[.]');
      }
      var ePath = 'w/' + sector + '/e';
      if (!args[0]) {
        var eLoad = await DOS.fileLoad(drive, '/', ePath, 'system');
        return sendDev(true, 'Exits for ' + sector + ': ' + ((eLoad.success && eLoad.content) ? eLoad.content : '(none)'));
      }
      var newExits = (args[0].toLowerCase() === 'none' || args[0] === '-') ? '' : args[0];
      if (newExits && (newExits.length % 2 !== 0 || !VALID_EXITS_RE.test(newExits))) {
        return sendDev(false, 'Error: [.4]Exits must be concatenated 2-char sector IDs (or "none").[.]');
      }
      var eSave = await DOS.fileSave(drive, '/', ePath, newExits, session, player.username);
      if (!eSave.success) return sendDev(false, 'Error: [.4]' + eSave.error + '[.]');
      return sendDev(true, 'Exits for ' + sector + ' set to: ' + (newExits || '(none)'), {
        sector: sector, exits: newExits
      });
    }

    case 'sector': {
      var newSec = args[0] || '';
      if (!isValidSectorId(newSec)) {
        return sendDev(false, 'Error: [.4]Invalid sector ID "' + newSec + '".[.]');
      }
      if (await DOS.dirExists(drive, 'w/' + newSec)) {
        return sendDev(false, 'Error: [.4]Sector "' + newSec + '" already exists.[.]');
      }
      if (!(await DOS.dirExists(drive, 'w'))) {
        await DOS.dirMake(drive, '/', 'w', session);
      }
      var mkSec = await DOS.dirMake(drive, '/', 'w/' + newSec, session);
      if (!mkSec.success) return sendDev(false, 'Error: [.4]' + mkSec.error + '[.]');
      var blankTiles = 'Za'.repeat(maxTiles);
      await DOS.fileSave(drive, '/', 'w/' + newSec + '/m', blankTiles, session, player.username);
      await DOS.fileSave(drive, '/', 'w/' + newSec + '/e', '', session, player.username);
      return sendDev(true, 'Created sector ' + newSec + ' (' + gridWide + 'x' + gridTall + ').', {
        sector: newSec, tiles: blankTiles, exits: ''
      });
    }

    case 'tele': {
      var targetSec = args[0] || '';
      if (!isValidSectorId(targetSec) || !(await DOS.dirExists(drive, 'w/' + targetSec))) {
        return sendDev(false, 'Error: [.4]Sector "' + targetSec + '" does not exist.[.]');
      }

      var targetZ = curZ;
      if (args[1]) {
        targetZ = /^\d+$/.test(args[1]) ? parseInt(args[1], 10) : decodeZ(args[1], gfxZBase);
        if (isNaN(targetZ) || targetZ < 0 || targetZ >= maxTiles) {
          return sendDev(false, 'Error: [.4]Z out of bounds (0..' + (maxTiles - 1) + ').[.]');
        }
      }

      var oldSec = player.map;
      var sectorChanged = !!(oldSec && oldSec !== targetSec);
      var isLoggedInPlayer = !!(player.fullPath && player.item && !player.item.startsWith('Za') && typeof UNIVAC === 'function');
      var hookOutput = '';

      if (sectorChanged && isLoggedInPlayer && (await DOS.fileExists(drive, '/', 'w/' + oldSec + '/z')).exists) {
        var zRes = await UNIVAC(drive, player.fullPath, 'w/' + oldSec + '/z', session, {
          playerStatus: player.status || 'player',
          suppressSectorHooks: true
        });
        if (zRes) {
          player.map      = zRes.sector;
          player.z        = zRes.z;
          player.avatar   = zRes.avatar;
          if (zRes.playerid) player.pubId = zRes.playerid;
          if (zRes.item) player.item = zRes.item + player.pubId;
          player.fullPath = zRes.fullPath;
          if (zRes.output) hookOutput += zRes.output;
        }
      }

      var targetZStr = encodeZ(targetZ, gfxZBase);
      var pId = (player.item && player.item.length >= 2) ? player.item.substring(0, 2) : DEFAULT_PLAYER_ITEM;
      var newPath = 'w/' + targetSec + '/' + pId + targetZStr + player.pubId + (player.avatar || '');

      var invLoad = player.fullPath ? (await DOS.fileLoad(drive, '/', player.fullPath, session)) : { success: false };
      var invContent = (invLoad.success && typeof invLoad.content === 'string') ? invLoad.content : DEFAULT_PLAYER_INV;

      var pSave = await DOS.fileSave(drive, '/', newPath, invContent, session, session);
      if (!pSave.success) return sendDev(false, 'Error: [.4]' + pSave.error + '[.]');

      if (player.fullPath && player.fullPath !== newPath) {
        await DOS.fileDelete(drive, '/', player.fullPath, session);
      }
      if (player.chatPath) {
        await DOS.fileDelete(drive, '/', player.chatPath, session);
        player.chatPath = null;
        player.chatLoc = null;
      }

      await DOS.fileSave(drive, '/', 'p/' + player.pubId, targetSec + targetZStr + (player.avatar || ''), session, session);
      player.fullPath = newPath;
      player.map = targetSec;
      player.z = targetZ;

      if (sectorChanged && isLoggedInPlayer && (await DOS.fileExists(drive, '/', 'w/' + targetSec + '/a')).exists) {
        var aRes = await UNIVAC(drive, player.fullPath, 'w/' + targetSec + '/a', session, {
          playerStatus: player.status || 'player'
        });
        if (aRes) {
          player.map      = aRes.sector;
          player.z        = aRes.z;
          player.avatar   = aRes.avatar;
          if (aRes.playerid) player.pubId = aRes.playerid;
          if (aRes.item) player.item = aRes.item + player.pubId;
          player.fullPath = aRes.fullPath;
          if (aRes.output) hookOutput += aRes.output;
        }
      }

      var finalZ = parseInt(player.z, 10) || 0;
      var finalZStr = encodeZ(finalZ, gfxZBase);

      return sendDev(true, 'Teleported to sector ' + player.map + ' (Z:' + finalZ + ')', Object.assign({
        sector: player.map, z: finalZ, zStr: finalZStr
      }, hookOutput ? { plugs: hookOutput } : {}));
    }

    case 'id':
    case 'mod': {
      var modMatch = argStr.match(/^(\S+)(?:\s+([\s\S]+))?$/);
      if (!modMatch || !/^[A-Z][a-z0-9]$/.test(modMatch[1])) {
        return sendDev(false, 'Usage: gfx mod <2-char ItemID> [description]');
      }
      var modId = modMatch[1];
      var modPath = 'a/gfxItemID';
      var mods = {};
      var modLoad = await DOS.fileLoad(drive, '/', modPath, 'system');
      if (modLoad.success && modLoad.content && modLoad.content.trim()) {
        try {
          var parsedMods = JSON.parse(modLoad.content);
          if (parsedMods && typeof parsedMods === 'object' && !Array.isArray(parsedMods)) mods = parsedMods;
        } catch (e) { mods = {}; }
      }

      if (modMatch[2] === undefined) {
        var curDesc = mods[modId];
        return sendDev(true, modId + (curDesc ? ' mod = ' + curDesc : ' (no server mod set)'));
      }

      var desc = modMatch[2].trim();
      if (desc.length >= 2 && ((desc[0] === '"' && desc[desc.length - 1] === '"') || (desc[0] === "'" && desc[desc.length - 1] === "'"))) {
        desc = desc.slice(1, -1).trim();
      }
      if (/[\x00-\x1F\x7F]/.test(desc) || desc.length > 64) {
        return sendDev(false, 'Error: [.4]Invalid description (max 64 printable characters).[.]');
      }

      if (desc === '') {
        delete mods[modId];
      } else {
        mods[modId] = desc;
      }

      if (Object.keys(mods).length === 0) {
        await DOS.fileDelete(drive, '/', modPath, session);
      } else {
        var modSave = await DOS.fileSave(drive, '/', modPath, JSON.stringify(mods), session, player.username);
        if (!modSave.success) return sendDev(false, 'Error: [.4]' + modSave.error + '[.]');
      }

      return sendDev(true, modId + (desc === '' ? ' mod cleared.' : ' mod = ' + desc));
    }

    case 'export': {
      var cleanExp = await buildCleanGfxArchive(drive);
      if (!cleanExp.ok) {
        return sendDev(false, 'Error: [.4]' + cleanExp.error + '[.]');
      }
      return sendDev(true, 'Exported ' + cleanExp.count + ' entries from ' + cleanExp.drive + ':/', {
        drive: cleanExp.drive,
        count: cleanExp.count,
        archive: cleanExp.json
      });
    }

    default:
      return sendDev(false, 'Error: [.4]Unknown remote GFX command "' + sub + '".[.]');
  }
}

// ── UPSTASH server ───────────────────────────────────────────────────────────────

var UPSTASH_URL   = process.env.UPSTASH_REDIS_REST_URL || '';
var UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || '';

var publishedGfxSnapshots = new Map();

async function getUpstashGfxNamespace(drive) {
  var driveObj = DOS.getDrive(drive);
  if (!driveObj || driveObj.readOnly) return null;

  var cfg = await DOS.fileLoad(drive, '/', 'a/gfxUpstash', 'system');
  if (!cfg.success || !cfg.content) return null;

  var val = cfg.content.trim();
  if (!val || val === 'false' || val === '0' || val === 'off') return null;

  if (/\.gfx$/i.test(val)) return val;

  var src = (driveObj.source || driveObj.name || drive).split(/[?#]/)[0];
  var base = path.basename(src);
  if (/\.json$/i.test(base)) return base.replace(/\.json$/i, '.gfx');
  if (/\.gfx$/i.test(base))  return base;
  return driveObj.name + '.gfx';
}

function isLivePlayerWorldFile(entryName) {
  var m = /^w\/[^/]+\/([A-Za-z0-9]{2})/.exec(String(entryName || ''));
  if (!m) return false;
  var base = path.posix.basename(entryName);
  if (base.length < 8) return false;
  var id = m[1];
  return (id >= 'Sa' && id < 'Ua') || id === 'Za';
}

function isRuntimeWorldEntry(entryName, ts, options) {
  var n = String(entryName || '');
  if (ts && String(ts).charAt(0) === 'X') return true;
  if (n.indexOf('b/') === 0 || n.indexOf('u/') === 0) return true;
  if (n === 'p' || n.indexOf('p/') === 0) {
    if (options && options.preserveProfileDir) {
      var dirNoSlash = options.preserveProfileDir.replace(/\/+$/, '');
      if (n === 'p' || n === dirNoSlash || n.indexOf(dirNoSlash + '/') === 0) {
        return false;
      }
    }
    return true;
  }
  if (isLivePlayerWorldFile(n)) return true;

  if (/^w\/(S[a-d]|W[bgst].*)$/.test(n)) return true;

  var mSec = /^w\/[^/]+\/([^/]+)$/.exec(n);
  if (mSec) {
    var base = mSec[1];
    if (base.indexOf('Wb') === 0 || ((base.length === 4 || base.length === 6) && (base.charAt(0) === 'W' || base.charAt(0) === 'X'))) {
      return true;
    }
  }

  if (/^w\/S[a-d]$/.test(n)) return true;
  return false;
}

async function buildCleanGfxArchive(driveName) {
  var resolved = DOS.resolveDriveName(driveName);
  if (!resolved) return { ok: false, error: 'Drive "' + driveName + '" is not mounted.' };

  var exp = await DOS.exportDrive(resolved);
  if (!exp.success) return { ok: false, error: exp.error };

  var archive;
  try {
    archive = JSON.parse(exp.json);
  } catch (e) {
    return { ok: false, error: 'Failed to parse exported drive JSON.' };
  }

  var appCfg = await getDriveAppConfig(resolved);
  var upstashNs = await getUpstashGfxNamespace(resolved);
  var preserveProfileDir = null;
  if (appCfg.profileInArchive) {
    var gameName = getGfxGameName(resolved, upstashNs);
    if (gameName) preserveProfileDir = 'p/' + gameName + '/';
  }

  archive.entries = (archive.entries || []).filter(function (e) {
    return !isRuntimeWorldEntry(e.name, e.timestamp, { preserveProfileDir: preserveProfileDir });
  });

  return {
    ok: true,
    drive: resolved,
    count: archive.entries.length,
    json: JSON.stringify(archive, null, 2)
  };
}

async function loadGfxArchiveIntoRam(driveName, rawText, options) {
  options = options || {};
  var resolved = DOS.resolveDriveName(driveName);
  if (!resolved) return { ok: false, error: 'Drive "' + driveName + '" is not mounted.' };

  var preserved = [];
  if (options.preservePlayers) {
    for (var entry of playerIndex.values()) {
      if (!entry || entry.drive !== resolved) continue;
      if (entry.fullPath) {
        var f = await DOS.fileLoad(resolved, '/', entry.fullPath, 'system');
        if (f.success) preserved.push({ path: entry.fullPath, content: f.content });
      }
      if (entry.pubId) {
        var p = await DOS.fileLoad(resolved, '/', 'p/' + entry.pubId, 'system');
        if (p.success) preserved.push({ path: 'p/' + entry.pubId, content: p.content });
      }
      if (entry.chatPath) {
        var b = await DOS.fileLoad(resolved, '/', entry.chatPath, 'system');
        if (b.success) preserved.push({ path: entry.chatPath, content: b.content, ts: 'X' + DOS.futureTimestamp(1) });
      }
    }
  }

  var impRes = await DOS.importDriveData(resolved, rawText, 'system', { mode: 'replace' });
  if (!impRes.success) return { ok: false, error: impRes.error };

  for (var i = 0; i < preserved.length; i++) {
    var item = preserved[i];
    await DOS.fileSave(resolved, '/', item.path, item.content, 'system', 'system', item.ts);
  }

  var gfxNs = await getUpstashGfxNamespace(resolved);
  var dObj = DOS.getDrive(resolved);
  var srcBase = dObj && dObj.source ? path.basename(String(dObj.source).split(/[?#]/)[0]) : '';
  publishedGfxSnapshots.set(resolved, {
    gfx: gfxNs || srcBase || (resolved + '.gfx'),
    sourceBase: srcBase,
    json: rawText
  });

  return { ok: true, result: impRes.result, preservedCount: preserved.length };
}

function findPublishedSnapshotForRequest(reqBase) {
  var target = String(reqBase || '').toLowerCase();
  if (!target) return null;
  for (var snap of publishedGfxSnapshots.values()) {
    if ((snap.gfx && snap.gfx.toLowerCase() === target) ||
        (snap.sourceBase && snap.sourceBase.toLowerCase() === target)) {
      return snap.json;
    }
  }
  return null;
}

async function initUpstashGfxDrives() {
  var qandyDrive = DOS.resolveDriveName('qandy');
  var mounted = DOS.mounts();
  for (var i = 0; i < mounted.length; i++) {
    var m = mounted[i];
    var driveName = m.name;
    var driveObj = DOS.getDrive(driveName);
    if (!driveObj) continue;

    var srcClean = String(m.source || '').split(/[?#]/)[0];
    var srcBase = path.basename(srcClean);
    var isGfxDrive = /\.gfx$/i.test(srcBase) || (await DOS.dirExists(driveName, 'w'));
    if (!isGfxDrive) continue;

    var initialJson = null;
    if (srcBase && !/^https?:\/\//i.test(srcClean) && srcClean.indexOf(':') === -1) {
      var diskPath = path.resolve(process.cwd(), srcClean);
      if (fs.existsSync(diskPath)) {
        try { initialJson = fs.readFileSync(diskPath, 'utf8'); } catch (e) {}
      }
    }
    if (!initialJson) {
      var built = await buildCleanGfxArchive(driveName);
      if (built.ok) initialJson = built.json;
    }

    var gfxNs = await getUpstashGfxNamespace(driveName);
    if (!gfxNs) continue;

    if (initialJson) {
      publishedGfxSnapshots.set(driveName, {
        gfx: gfxNs || srcBase || (driveName + '.gfx'),
        sourceBase: srcBase,
        json: initialJson
      });
    }

    if (!gfxNs) continue;

    if (!qandyDrive) {
      throw new Error('Drive "' + driveName + '" has a/gfxUpstash enabled, but qandy:/ is not mounted.');
    }

    var res = await DOS.fileLoad(qandyDrive, '/', 'g/' + gfxNs, 'system');
    if (res.success && typeof res.content === 'string' && res.content.trim().charAt(0) === '{') {
      var loadRes = await loadGfxArchiveIntoRam(driveName, res.content, { preservePlayers: true });
      if (loadRes.ok) {
        console.log('  Loaded ' + driveName + ':/ from ' + qandyDrive + ':/g/' + gfxNs);
      } else {
        throw new Error(qandyDrive + ':/g/' + gfxNs + ' invalid: ' + loadRes.error);
      }
    } else if (!res.success && res.error !== 'file not found') {
      throw new Error('Could not load ' + qandyDrive + ':/g/' + gfxNs + ': ' + res.error);
    } else {
      console.log('  ' + qandyDrive + ':/g/' + gfxNs + ' not found; using local ' + (srcBase || driveName) + '.');
    }
  }
}

async function flushAllPlayersToUpstash() {
  var tasks = [];
  for (var entry of Array.from(playerIndex.entries())) {
    var sess = entry[0];
    var p = entry[1];
    playerIndex.delete(sess);
    if (p) {
      tasks.push(removePlayerFromWorld(p, sess));
    }
  }
  await Promise.allSettled(tasks);
  await flushAllAutoSaves();
}

var upstashAdmin = {
  isConfigured: function () {
    return !!DOS.resolveDriveName('qandy') || !!(UPSTASH_URL && UPSTASH_TOKEN);
  },

  getNamespace: async function (drive) {
    return await getUpstashGfxNamespace(drive);
  },

  list: async function (drive, pattern) {
    var gfx = await getUpstashGfxNamespace(drive);
    if (!gfx) return { ok: false, error: 'Upstash is not enabled on ' + drive + ':/' };

    var target = await getPlayerStorageTarget(drive);
    if (!target.ok) return { ok: false, error: target.error };

    var res = await DOS.fileList(target.drive, target.dir, pattern || '*', 'system');
    if (!res.success) {
      if (res.error === 'directory not found') return { ok: true, gfx: gfx, names: [] };
      return { ok: false, error: res.error };
    }
    var names = res.listing ? res.listing.trim().split(/\s+/).filter(Boolean).sort() : [];
    return { ok: true, gfx: gfx, names: names };
  },

  view: async function (drive, username) {
    var gfx = await getUpstashGfxNamespace(drive);
    if (!gfx) return { ok: false, error: 'Upstash is not enabled on ' + drive + ':/' };

    var authDrive = await getUserAuthDrive(drive);
    if (!authDrive) return { ok: false, error: 'qandy:/ drive is not mounted.' };

    var target = await getPlayerStorageTarget(drive);
    if (!target.ok) return { ok: false, error: target.error };

    var userKey = String(username || '').trim().toLowerCase();
    var pPath = target.dir + '/' + userKey;

    var uRes = await DOS.fileLoad(authDrive, '/', getUserAuthPath(userKey), 'system');
    var qRes = await DOS.fileLoad(target.drive, '/', pPath, 'system');

    if (!uRes.success && !qRes.success) {
      return { ok: false, error: 'Player "' + username + '" not found.' };
    }

    var uRec = uRes.success ? (parsePlayerRecord(uRes.content) || {}) : {};
    var qRec = qRes.success ? (parsePlayerRecord(qRes.content) || {}) : {};
    var merged = Object.assign({}, uRec, qRec, {
      username:     uRec.username || qRec.username || userKey,
      globalStatus: uRec.status || 'player',
      gameStatus:   qRec.status || 'player',
      status:       qRec.status || uRec.status || 'player',
      email:        uRec.email || ''
    });
    return { ok: true, gfx: gfx, record: merged, statusInfo: parsePlayerStatus(merged.status) };
  },

  setStatus: async function (drive, username, kind, durationArg) {
    var gfx = await getUpstashGfxNamespace(drive);
    if (!gfx) return { ok: false, error: 'Upstash is not enabled on ' + drive + ':/' };

    var parsedDur = parseDurationToStatus(kind, durationArg);
    if (!parsedDur.ok) return { ok: false, error: parsedDur.error };

    var userKey = String(username || '').trim().toLowerCase();
    var newStatus = parsedDur.status;

    if (kind === 'ban') {
      var authDrive = await getUserAuthDrive(drive);
      if (!authDrive) return { ok: false, error: 'qandy:/ drive is not mounted.' };

      var authPath = getUserAuthPath(userKey);
      var uRes = await DOS.fileLoad(authDrive, '/', authPath, 'system');
      if (!uRes.success || !uRes.content) return { ok: false, error: 'User "' + username + '" not found in /u/.' };
      var uRec = parsePlayerRecord(uRes.content);
      if (!uRec) return { ok: false, error: 'Corrupt user record.' };

      uRec.status = newStatus;
      var uSave = await saveUserAuthRecord(authDrive, userKey, uRec, false);
      if (!uSave.success) return { ok: false, error: uSave.error };

      var active = findActiveSession(drive, userKey);
      if (active && newStatus !== 'player') {
        playerIndex.delete(active.session);
        kickedSessions.set(active.session, { msg: 'S^LO--LE22^S', at: Date.now() });
        await removePlayerFromWorld(active.player, active.session);
      }
      return { ok: true, username: uRec.username || userKey, status: newStatus, kicked: !!(active && newStatus !== 'player') };
    }

    var target = await getPlayerStorageTarget(drive);
    if (!target.ok) return { ok: false, error: target.error };

    var pPath = target.dir + '/' + userKey;
    var qRes = await DOS.fileLoad(target.drive, '/', pPath, 'system');
    if (!qRes.success || !qRes.content) return { ok: false, error: 'Player "' + username + '" not found in ' + target.drive + ':/' + target.dir };
    var qRec = parsePlayerRecord(qRes.content);
    if (!qRec) return { ok: false, error: 'Corrupt player record.' };

    var activePlayer = findActiveSession(drive, userKey);
    if (activePlayer) {
      activePlayer.player.status = newStatus;
      if (newStatus !== 'player' && activePlayer.player.chatPath) {
        await DOS.fileDelete(drive, '/', activePlayer.player.chatPath, activePlayer.session);
        activePlayer.player.chatPath = null;
        activePlayer.player.chatLoc = null;
      }
      await saveUserSnapshot(activePlayer.player, activePlayer.session, { status: newStatus });
      return { ok: true, username: qRec.username || userKey, status: newStatus, kicked: false };
    }

    qRec.status = newStatus;
    var qSave = await DOS.fileSave(target.drive, '/', pPath, serializePlayerRecord(qRec), 'system', 'system');
    if (!qSave.success) return { ok: false, error: qSave.error };
    return { ok: true, username: qRec.username || userKey, status: newStatus, kicked: false };
  },

  del: async function (drive, username) {
    var gfx = await getUpstashGfxNamespace(drive);
    if (!gfx) return { ok: false, error: 'Upstash is not enabled on ' + drive + ':/' };

    var target = await getPlayerStorageTarget(drive);
    if (!target.ok) return { ok: false, error: target.error };

    var userKey = String(username || '').trim().toLowerCase();
    var pPath = target.dir + '/' + userKey;

    var active = findActiveSession(drive, userKey);
    if (active) {
      active.player.skipSaveOnExit = true;
      playerIndex.delete(active.session);
      kickedSessions.set(active.session, { msg: 'S^LO--^S', at: Date.now() });
      await removePlayerFromWorld(active.player, active.session);
    }

    var delRes = await DOS.fileDelete(target.drive, '/', pPath, 'system');
    if (!delRes.success) return { ok: false, error: 'Player "' + username + '" not found in ' + target.drive + ':/' + pPath };
    return { ok: true, username: userKey, kicked: !!active };
  },

  listGfx: async function () {
    var qandyDrive = DOS.resolveDriveName('qandy');
    if (!qandyDrive) return { ok: false, error: 'qandy:/ drive is not mounted.' };
    var res = await DOS.fileList(qandyDrive, 'g', '*', 'system');
    if (!res.success) {
      if (res.error === 'directory not found') return { ok: true, names: [] };
      return { ok: false, error: res.error };
    }
    var names = res.listing ? res.listing.trim().split(/\s+/).filter(Boolean).sort() : [];
    return { ok: true, names: names };
  },

  saveGfx: async function (drive) {
    var resolved = DOS.resolveDriveName(drive);
    if (!resolved) return { ok: false, error: 'Drive "' + drive + '" is not mounted.' };

    var driveObj = DOS.getDrive(resolved);
    if (driveObj && driveObj.readOnly) {
      return { ok: false, error: 'Drive ' + resolved + ':/ is read-only (ROM mode).' };
    }

    var gfx = await getUpstashGfxNamespace(resolved);
    if (!gfx) {
      return { ok: false, error: 'Upstash is not enabled on ' + resolved + ':/ (missing or disabled a/gfxUpstash).' };
    }

    var qandyDrive = DOS.resolveDriveName('qandy');
    if (!qandyDrive) return { ok: false, error: 'qandy:/ drive is not mounted.' };

    var built = await buildCleanGfxArchive(resolved);
    if (!built.ok) return { ok: false, error: built.error };

    await ensureDirPath(qandyDrive, 'g');
    var saveRes = await DOS.fileSave(qandyDrive, '/', 'g/' + gfx, built.json, 'system', 'system');
    if (!saveRes.success) return { ok: false, error: saveRes.error };

    publishedGfxSnapshots.set(resolved, {
      gfx: gfx,
      sourceBase: path.basename((driveObj.source || '').split(/[?#]/)[0]),
      json: built.json
    });

    return {
      ok: true,
      drive: resolved,
      gfx: gfx,
      count: built.count,
      bytes: DOS.utf8len(built.json)
    };
  },

  loadGfx: async function (drive) {
    var resolved = DOS.resolveDriveName(drive);
    if (!resolved) return { ok: false, error: 'Drive "' + drive + '" is not mounted.' };

    var driveObj = DOS.getDrive(resolved);
    if (driveObj && driveObj.readOnly) {
      return { ok: false, error: 'Drive ' + resolved + ':/ is read-only (ROM mode).' };
    }

    var gfx = await getUpstashGfxNamespace(resolved);
    if (!gfx) {
      return { ok: false, error: 'Upstash is not enabled on ' + resolved + ':/ (missing or disabled a/gfxUpstash).' };
    }

    var qandyDrive = DOS.resolveDriveName('qandy');
    if (!qandyDrive) return { ok: false, error: 'qandy:/ drive is not mounted.' };

    var res = await DOS.fileLoad(qandyDrive, '/', 'g/' + gfx, 'system');
    if (!res.success || !res.content) {
      return { ok: false, error: 'Archive "' + gfx + '" not found in ' + qandyDrive + ':/g/.' };
    }

    var loadRes = await loadGfxArchiveIntoRam(resolved, res.content, { preservePlayers: true });
    if (!loadRes.ok) return { ok: false, error: loadRes.error };

    await rescheduleRandomDrop(resolved);

    return {
      ok: true,
      drive: resolved,
      gfx: gfx,
      result: loadRes.result,
      preservedCount: loadRes.preservedCount
    };
  },

  delGfx: async function (target) {
    var qandyDrive = DOS.resolveDriveName('qandy');
    if (!qandyDrive) return { ok: false, error: 'qandy:/ drive is not mounted.' };

    var raw = String(target || '').trim().replace(/:$/, '');
    if (!raw) return { ok: false, error: 'Drive or .gfx filename required.' };

    var candidates = [];
    var resolved = DOS.resolveDriveName(raw);
    if (resolved) {
      var ns = await getUpstashGfxNamespace(resolved);
      if (ns) candidates.push(ns);
      var dObj = DOS.getDrive(resolved);
      if (dObj && dObj.source) {
        var sb = path.basename(String(dObj.source).split(/[?#]/)[0]);
        if (/\.gfx$/i.test(sb) && candidates.indexOf(sb) === -1) candidates.push(sb);
      }
    }

    if (candidates.indexOf(raw) === -1) candidates.push(raw);
    if (!/\.gfx$/i.test(raw)) {
      if (candidates.indexOf(raw + '.gfx') === -1) candidates.push(raw + '.gfx');
      if (candidates.indexOf('cylon-' + raw + '.gfx') === -1) candidates.push('cylon-' + raw + '.gfx');
    }

    for (var i = 0; i < candidates.length; i++) {
      var gfxName = candidates[i];
      var delRes = await DOS.fileDelete(qandyDrive, '/', 'g/' + gfxName, 'system');
      if (delRes.success) return { ok: true, gfx: gfxName };
    }

    return { ok: false, error: 'Archive "' + raw + '" not found in ' + qandyDrive + ':/g/.' };
  }
};

// ── HTTP server ───────────────────────────────────────────────────────────────

var server = http.createServer(function (req, res) {

  var origin = req.headers.origin;
  var originAllowed = !origin || ALLOWED_ORIGINS.has(origin);

  if (origin && originAllowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Session-Token');
  }

  var PUBLIC_GFX_ALLOWLIST = new Set(
    (process.env.PUBLIC_GFX_ALLOWLIST ||
      'cylon-desktop.gfx,cylon-desktop-pc.gfx,cylon-desktop-tv.gfx,cylon-files.gfx,cylon-capflag.gfx,cylon-qandy.gfx,cylon-queville.gfx,cylon-forums.gfx')
      .split(',')
      .map(function (s) { return s.trim().toLowerCase(); })
      .filter(Boolean)
  );

  if (req.method === 'OPTIONS') {
    res.writeHead(originAllowed ? 204 : 403);
    return res.end();
  }

  var reqUrl;
  try {
    reqUrl = new URL(req.url, 'http://localhost');
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('Bad Request');
  }
  var reqPathname = reqUrl.pathname;

  if ((reqPathname === '/qandyland.js') && req.method === 'POST') {
    if (origin && !originAllowed) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      return res.end('Forbidden Origin');
    }

    readBody(req).then(async function (bodyText) {
      var command, drive, session;

      if (req.headers['content-type'] === 'application/x-www-form-urlencoded') {
        var params = new URLSearchParams(bodyText);
        command = params.get('c');
        drive   = params.get('d');
        session = params.get('s');
      } else {
        command = bodyText;
        drive   = reqUrl.searchParams.get('d');
        session = getSession(req);
      }

      // need to audit this logic, if upstash.com is down it should be an error?
      if (command === 'SYS:DRIVES') {
        var mountedList = DOS.mounts();
        var driveNames = [];
        for (var di = 0; di < mountedList.length; di++) {
          var m = mountedList[di];
          var dCfg = await getDriveAppConfig(m.name);
          if (!dCfg.world) continue;
          if ((m.source && /\.gfx$/i.test(m.source)) || (await DOS.dirExists(m.name, 'w'))) {
            driveNames.push(m.name);
          }
        }
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        return res.end(driveNames.join(','));
      }

      if (command === 'SYS:INFO') {
        var info = {
          serverId: SERVER_ID,
          port: PORT,
          players: playerIndex.size,
          drives: DOS.mounts().map(function (m) {
            return {
              name: m.name,
              type: m.type,
              source: m.source,
              readOnly: m.readOnly,
              used: m.used,
              quota: m.quota
            };
          })
        };
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(info));
      }

      if (command === 'SYS:KRYSTALS_LIST') {
        var list = Krystals.getList();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(list));
      }

      if (session && playerIndex.has(session)) {
        var cachedProfile = playerIndex.get(session);
        if (cachedProfile && cachedProfile.drive && cachedProfile.drive !== 'cpanel') {
          drive = cachedProfile.drive;
        }
      }

      if (drive) {
        drive = DOS.resolveDriveName(drive) || drive;
      }

      var now = Date.now();
      if (!checkIpRateLimit(getIP(req), now)) {
        res.writeHead(429, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        return res.end('Too Many Requests');
      }

      var isForumReq = (typeof command === 'string' && command.indexOf('FORUM:') === 0);

      if (isForumReq) {
        return await enqueueSession(session, function () {
          return Forums.handleRequest(req, res, command.slice(6), session);
        });
      }

      var isMsgReq = (typeof command === 'string' && command.indexOf('MSG:') === 0);

      if (isMsgReq) {
        return await enqueueSession(session, function () {
          return Messages.handleRequest(req, res, command.slice(4), session);
        });
      }

      var isAuthReq = (typeof command === 'string' &&
        (command.indexOf('AUTH:') === 0 || command.indexOf('CPANEL:') === 0));

      if (isAuthReq) {
        var authPayload = command.indexOf('AUTH:') === 0 ? command.slice(5) : command.slice(7);
        return await enqueueSession(session, function () {
          return CPanel.handleRequest(req, res, authPayload, session);
        });
      }

      var isGfxDev = (typeof command === 'string' && command.indexOf('GFX:') === 0);

      if (!isGfxDev && (typeof command !== 'string' || command.length > MAX_PLUGS_LEN)) {
        res.writeHead(413, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        return res.end('Command Too Large');
      }

      var existingPlayer = session ? playerIndex.get(session) : null;
      if (existingPlayer && !checkSessionRateLimit(existingPlayer, now)) {
        res.writeHead(429, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        return res.end('Too Many Requests');
      }

      if (isGfxDev) {
        return await enqueueSession(session, function () {
          return handleGfxDevCommand(req, res, command.slice(4), drive, session);
        });
      }

      await enqueueSession(session, function () {
        return plugboard(req, res, command, drive, session);
      });

    }).catch(err => {
      console.error("HTTP 500 ERROR:", err.stack || err);
      res.writeHead(500);
      res.end("Server Error");
    });
    return;
  }

  var decodedPath;
  try {
    decodedPath = decodeURIComponent(reqUrl.pathname);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('Bad Request');
  }

  if (decodedPath.indexOf('\0') !== -1) return serve404(res);

  var pathname = path.posix.normalize(decodedPath);
  if (pathname === '/') pathname = '/index.htm';

  // Serve published .gfx snapshots only for explicitly allowlisted public .gfx files
  if (/^\/[^/]+\.gfx$/i.test(pathname) && (req.method === 'GET' || req.method === 'HEAD')) {
    var reqBase = path.posix.basename(pathname);
    if (!PUBLIC_GFX_ALLOWLIST.has(reqBase.toLowerCase())) {
      return serve404(res);
    }
    var publishedJson = findPublishedSnapshotForRequest(reqBase);
    if (publishedJson !== null) {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      return res.end(req.method === 'HEAD' ? '' : publishedJson);
    }
  }

  var realBase = fs.realpathSync(__dirname);
  var filePath = path.join(realBase, pathname);

  try {
    var resolvedPath = fs.realpathSync(filePath);

    // Prevent prefix bypass (e.g. /app vs /app-secret)
    if (resolvedPath !== realBase && !resolvedPath.startsWith(realBase + path.sep)) {
      return serve404(res);
    }

    var relPath = path.relative(realBase, resolvedPath);
    var segments = relPath.split(path.sep);

    // 1. Block any hidden file or directory segment starting with '.' (.env, .git, etc.)
    // 2. Block .sys! files and node_modules
    var hasBlockedSegment = segments.some(function (seg) {
      return seg.startsWith('.') || seg === 'node_modules' || seg.includes('.sys!');
    });
    if (hasBlockedSegment) return serve404(res);

    // 3. Block server-side code, config, and package manifests
    var top = segments[0].toLowerCase();
    var base = path.basename(resolvedPath).toLowerCase();
    if (
      top === 'qandyland.cfg' ||
      base === 'package.json' ||
      base === 'package-lock.json' ||
      /^qandyland.*\.js$/i.test(base) ||
      (path.extname(base).toLowerCase() === '.gfx' && !PUBLIC_GFX_ALLOWLIST.has(base))
    ) {
      return serve404(res);
    }

    var ext = path.extname(resolvedPath).toLowerCase();
    var headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff'
    };

    if (ext === '.htm' || ext === '.html') {
      // Prevent external sites from framing cylon.htm / app pages.
      // (Use 'self' instead of 'none' if you ever load local .htm files inside popWeb's <iframe src="...">)
      headers['X-Frame-Options'] = 'DENY';
      headers['Content-Security-Policy'] = "frame-ancestors 'none'";
    }

    fs.stat(resolvedPath, function (err, stat) {
      if (err || !stat.isFile()) return serve404(res);
      res.writeHead(200, headers);
      fs.createReadStream(resolvedPath).pipe(res);
    });
  } catch (e) {
    serve404(res);
  }
});

// ── Server initialization ─────────────────────────────────────────────────────

var commandExecutor = Command.createExecutor({
  dos: DOS,
  krystals: Krystals,
  upstash: upstashAdmin,
  getPlayers: function () { return playerIndex; },
  shutdown: async function () {
    stopAllRandomDropSchedulers();
    setTimeout(function () {
      process.stdout.write('Forcing shutdown...\n');
      process.exit(0);
    }, 5000).unref();

    try {
      await flushAllPlayersToUpstash();
    } catch (e) {
      console.warn('[Upstash] Shutdown flush failed:', e.message);
    }

    server.close(function () {
      process.stdout.write('All connections closed. HTTP server stopped.\n\n');
      process.exit(0);
    });
  }
});

async function _proceedWithStartup() {
  var cfgPath = path.resolve(process.cwd(), CLI_CONFIG.cfgFile);
  var usedConfig = false;

  // 1. Run qandyland.cfg (mirrors cylon.cfg autoexec) if present
  if (fs.existsSync(cfgPath)) {
    usedConfig = true;
    console.log('Executing boot config: ' + CLI_CONFIG.cfgFile);
    var cfgLines = fs.readFileSync(cfgPath, 'utf8').split(/\r?\n/);
    for (var ci = 0; ci < cfgLines.length; ci++) {
      var line = cfgLines[ci].trim();
      if (!line || line.startsWith('//') || line.startsWith(';') || line.startsWith('#')) continue;
      var res = await commandExecutor(line);
      if (res && res.output) console.log('  ' + res.output);
    }
  }

  // 2. Apply any CLI --mount <source>[:name][:type] flags
  if (CLI_CONFIG.mounts.length > 0) {
    usedConfig = true;
    for (var mi = 0; mi < CLI_CONFIG.mounts.length; mi++) {
      var parts = CLI_CONFIG.mounts[mi].split(':');
      // Handle URLs like https://host/world.json:world:rom
      var src = parts[0];
      var restParts = parts.slice(1);
      if (/^https?$/i.test(src) && restParts.length > 0) {
        src = src + ':' + restParts.shift();
      }
      var mName = restParts[0] || null;
      var mType = restParts[1] || 'ram';
      try {
        var mounted = await DOS.mount(src, mName, { type: mType });
        console.log('  Mounted ' + mounted + ':/ (' + mType + ') from ' + src);
      } catch (e) {
        console.error('  Failed to mount ' + src + ': ' + e.message);
      }
    }
  }
}

(async function _initializeServer() {
  await _proceedWithStartup();
  await initUpstashGfxDrives();
  await initRandomDropSchedulers();
  await Forums.init({
    dos: DOS,
    getPlayers: () => playerIndex,
    getKicked: () => kickedSessions,
    removeFromWorld: removePlayerFromWorld,
    parseStatus: parsePlayerStatus,
    parseDuration: parseDurationToStatus,
    getUserAuthDrive: typeof getUserAuthDrive === 'function' ? getUserAuthDrive : (() => DOS.resolveDriveName('qandy')),
    resolveAuthCookie: resolveAuthCookie,
    revokeAuthCookie:  revokeAuthCookie
  });

  await Messages.init({
    dos:               DOS,
    forums:            Forums,
    getPlayers:        function () { return playerIndex; },
    getKicked:         function () { return kickedSessions; },
    removeFromWorld:   removePlayerFromWorld,
    parseStatus:       parsePlayerStatus,
    getUserAuthDrive:  typeof getUserAuthDrive === 'function' ? getUserAuthDrive : function () { return DOS.resolveDriveName('qandy'); },
    resolveAuthCookie: resolveAuthCookie,
    revokeAuthCookie:  revokeAuthCookie
  });

  CPanel.init({
    dos: DOS,
    forums: Forums,
    krystals: Krystals,
    upstashAdmin: upstashAdmin,
    isDevTeamMember: isDevTeamMember,
    executeWorldDrop: executeWorldDrop,
    postServerChatBubble: postServerChatBubble,
    clearServerChatBubbles: clearServerChatBubbles,
    getRandomDropStatus: getRandomDropStatus,
    rescheduleRandomDrop: rescheduleRandomDrop,
    parseRandomDropLines: parseRandomDropLines,
    parseRandomDropRate: parseRandomDropRate,
    validDropItemRe: VALID_DROP_ITEM_RE,
    validSectorIdRe: VALID_SECTOR_ID_RE,
    sanitizeBroadcastMsg: sanitizeBroadcastMsg,
    ensureDirPath: ensureDirPath,
    getDriveZBase: getDriveZBase,
    encodeZ: encodeZ,
    decodeZ: decodeZ,
    serverId: SERVER_ID,
    port: PORT,
    getPlayers: function () { return playerIndex; },
    getKicked: function () { return kickedSessions; },
    removeFromWorld: removePlayerFromWorld,
    getUserAuthDrive: getUserAuthDrive,
    getUserAuthPath: getUserAuthPath,
    validateCredentials: validateCredentials,
    hashPassword: hashPassword,
    verifyPassword: verifyPassword,
    parsePlayerRecord: parsePlayerRecord,
    serializePlayerRecord: serializePlayerRecord,
    saveUserAuthRecord: saveUserAuthRecord,
    parsePlayerStatus: parsePlayerStatus,
    inFlightUsers: inFlightUsers,
    getDriveAppConfig: getDriveAppConfig,
    saveUserSnapshot: saveUserSnapshot,
    issueAuthCookie:   issueAuthCookie,
    resolveAuthCookie: resolveAuthCookie,
    revokeAuthCookie:  revokeAuthCookie,
    resolveAuthVault:   resolveAuthVault,
    forgetAuthAccount:  forgetAuthAccount,
    publicAccountsList: publicAccountsList
});

  server.listen(PORT, '0.0.0.0', function () {
    Krystals.init(server);

    var publicIP = '127.0.0.1';
    displayStartupBanner(publicIP, null, SERVER_ID);

    Command.init({
      dos: DOS,
      execute: commandExecutor
    });
  });
})();

async function shutdownWithFlush() {
  stopAllRandomDropSchedulers();
  try {
    await flushAllPlayersToUpstash();
  } finally {
    process.exit(0);
  }
}

process.on('SIGINT', shutdownWithFlush);
process.on('SIGTERM', shutdownWithFlush);

process.on('uncaughtException', function (err) {
  console.error("UNCAUGHT EXCEPTION:", err.stack || err);
});

process.on('unhandledRejection', function (reason, p) {
  console.error("UNHANDLED PROMISE REJECTION:", reason.stack || reason);
});
