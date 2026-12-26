'use strict';

//
// ──── UNIVAC – Qandyland Punch Card Processor ────────────────────────────────
//
// await UNIVAC(driveName, itemfile, objfile, sessionToken, options)
//
//   driveName – the drive the world lives on (e.g. 'capflag.gfx')
//   itemfile  – full canonical path to the player-item file being processed
//               e.g. 'w/F2/Sa25B1D3J0'
//               filename anatomy: [team][slot][z-padded-2][avatar-string]
//   objfile   – full canonical path to the static object file whose punch code
//               will be run against the item
//               e.g. 'w/F2/Yj44sa'
//               filename anatomy: [obj-id-2][z-padded-2][data-2]
//               file content: punch code string, e.g. 'WtA1' or '[log]'
//

// ── Dependency injection ──────────────────────────────────────────────────────

var _deps = null;

function inject(deps) {
  _deps = deps;
}

// ── Qandy Punch Code (QPC) Tag Validation & Loader ────────────────────────────

var VALID_QPC_TAG_RE = /^[a-z0-9]{3,}$/;

async function loadPunchCode(driveName, objfile) {
  var raw = '';
  if (objfile && objfile.substring(0, 4) === 'RAM:') {
    raw = objfile.substring(4);
  } else {
    var objLoad = await _deps.fileLoad(driveName, '/', objfile, 'UNIVAC');
    if (!objLoad.success || !objLoad.content) {
      return null;
    }
    raw = objLoad.content;
  }

  // Single-pass expansion of [tag] macros from /q/<tag>.
  // Tags must be >= 3 chars and contain only lowercase letters and numerals.
  var expanded = String(raw);
  for (var pass = 0; pass < 8; pass++) {
    var matches = [];
    expanded.replace(/\[([^\]]*)\]/g, function (fullMatch, tagName) {
      if (VALID_QPC_TAG_RE.test(tagName)) matches.push(tagName);
      return fullMatch;
    });
    if (matches.length === 0) break;

    var tagCache = Object.create(null);
    for (var mi = 0; mi < matches.length; mi++) {
      var tn = matches[mi];
      if (Object.prototype.hasOwnProperty.call(tagCache, tn)) continue;
      var tagLoad = await _deps.fileLoad(driveName, '/', 'q/' + tn, 'UNIVAC');
      tagCache[tn] = (tagLoad && tagLoad.success && tagLoad.content) ? tagLoad.content : '';
    }

    var changed = false;
    expanded = expanded.replace(/\[([^\]]*)\]/g, function (fullMatch, tagName) {
      if (!VALID_QPC_TAG_RE.test(tagName)) {
        return fullMatch;
      }
      var rep = tagCache[tagName] || '';
      if (rep) changed = true;
      return rep;
    });
    if (!changed) break;
  }

  // Strip whitespace and line markers so UNIVAC only sees packed 2-char opcodes
  return expanded
    .replace(/\\n|\\r/g, '')
    .replace(/\\\\/g, '\\')
    .replace(/\s+/g, '');
}

// ── Z-Coordinate Engine Encoders & Character Sets ─────────────────────────────

const QANDY_UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const QANDY_LOWER = "abcdefghijklmnopqrstuvwxyz";
const QANDY_SYM   = "0123456789_,-+=;'()[]@%{}^";
const QANDY_SYM_ESC = QANDY_SYM.replace(/[\\\]^-]/g, '\\$&');
const LOWER_AND_SYM = QANDY_LOWER + QANDY_SYM;

const ITEM_SUFFIXES  = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const ITEM_SUFFIX_RE = /^[A-Za-z0-9]$/;

const MATH_UPPER  = QANDY_UPPER;                 // All 26 rows (A-Z)
const MATH_RADIX  = 26 * 52;                     // 1352: Aa-Zz = 0..675, A0-Z^ = 676..1351

const REG_PREFIX       = '$';
const PLAYER_REG_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789'; // $a-$z, $0-$9 (saved in player file)
const UNIVAC_REG_CHARS = "_,-+=;'()[]@";                         // $_-$@ (saved in a/univacRegisters)
const MEMORY_REG_CHARS = '%{}^';                                 // $%, ${, $}, $^ (unsaved memory registers)
const MEMORY_REG_ESC   = MEMORY_REG_CHARS.replace(/[\\\]^-]/g, '\\$&');
const ALL_REG_CHARS    = PLAYER_REG_CHARS + UNIVAC_REG_CHARS + MEMORY_REG_CHARS;

const REG_VAL_RE_SRC   = '[0-9A-Za-z][A-Za-z' + QANDY_SYM_ESC + ']';

function isPlayerReg(key) {
  return typeof key === 'string' && key.length === 2 &&
    key.charAt(0) === REG_PREFIX && PLAYER_REG_CHARS.indexOf(key.charAt(1)) !== -1;
}

function isUnivacReg(key) {
  return typeof key === 'string' && key.length === 2 &&
    key.charAt(0) === REG_PREFIX && UNIVAC_REG_CHARS.indexOf(key.charAt(1)) !== -1;
}

function isMemoryReg(key) {
  return typeof key === 'string' && key.length === 2 &&
    key.charAt(0) === REG_PREFIX && MEMORY_REG_CHARS.indexOf(key.charAt(1)) !== -1;
}

function isAnyReg(key) {
  return typeof key === 'string' && key.length === 2 &&
    key.charAt(0) === REG_PREFIX && ALL_REG_CHARS.indexOf(key.charAt(1)) !== -1;
}

function encodeZ(z, base) {
  if (base === 52) {
    if (z < 0 || z >= 1352) return "Aa";
    if (z < 676) {
      return QANDY_UPPER[Math.floor(z / 26)] + QANDY_LOWER[z % 26];
    } else {
      var z2 = z - 676;
      return QANDY_UPPER[Math.floor(z2 / 26)] + QANDY_SYM[z2 % 26];
    }
  }
  return z.toString(base).toUpperCase().padStart(2, '0');
}

function decodeZ(zStr, base) {
  if (base === 52) {
    if (!zStr || zStr.length !== 2) return 0;
    var first = QANDY_UPPER.indexOf(zStr.charAt(0));
    if (first === -1) return 0;

    var secondLower = QANDY_LOWER.indexOf(zStr.charAt(1));
    if (secondLower !== -1) return (first * 26) + secondLower;

    var secondSym = QANDY_SYM.indexOf(zStr.charAt(1));
    if (secondSym !== -1) return 676 + (first * 26) + secondSym;

    return 0;
  }
  var val = parseInt(zStr, base);
  return isNaN(val) ? 0 : val;
}

function encodeMathValue(n) {
  var v = parseInt(n, 10);
  if (isNaN(v) || v <= 0) return '00';
  if (v >= MATH_RADIX - 1) v = MATH_RADIX - 1;
  if (v < 100) return String(v).padStart(2, '0');
  if (v < 676) {
    return MATH_UPPER.charAt(Math.floor(v / 26)) + QANDY_LOWER.charAt(v % 26);
  }
  var v2 = v - 676;
  return MATH_UPPER.charAt(Math.floor(v2 / 26)) + QANDY_SYM.charAt(v2 % 26);
}

function decodeMathValue(str) {
  if (!str || typeof str !== 'string' || str.length !== 2) return 0;
  var c0 = str.charAt(0);
  var c1 = str.charAt(1);
  if (c0 >= '0' && c0 <= '9') {
    return (c1 >= '0' && c1 <= '9') ? parseInt(str, 10) : 0;
  }
  if (c0 === REG_PREFIX) return 0;
  var first = MATH_UPPER.indexOf(c0);
  if (first === -1) return 0;
  var secondLower = QANDY_LOWER.indexOf(c1);
  if (secondLower !== -1) return (first * 26) + secondLower;
  var secondSym = QANDY_SYM.indexOf(c1);
  if (secondSym !== -1) return 676 + (first * 26) + secondSym;
  return 0;
}

function isMathToken(str) {
  if (!str || typeof str !== 'string' || str.length !== 2) return false;
  var c0 = str.charAt(0);
  var c1 = str.charAt(1);
  if (c0 >= '0' && c0 <= '9' && c1 >= '0' && c1 <= '9') return true;
  if (MATH_UPPER.indexOf(c0) === -1) return false;
  return QANDY_LOWER.indexOf(c1) !== -1 || QANDY_SYM.indexOf(c1) !== -1;
}

// ── Internal helpers ──────────────────────────────────────────────────────────

async function isPersistentLoginDrive(drive) {
  if (!drive) return false;
  var tickLoad = await DOS.fileLoad(drive, '/', 'a/gfxTickRate', 'system');
  if (!tickLoad.success || tickLoad.content == null) return true; // missing
  var raw = String(tickLoad.content).trim().toLowerCase();
  if (!raw || raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return true;
  var ms = parseInt(raw, 10);
  return isNaN(ms) || ms <= 0;
}

function _parseItemPath(itemfile, zBase) {
  if (!itemfile) return null;

  var p = itemfile.replace(/^\//, '');
  var parts = p.split('/');
  if (parts.length < 3 || parts[0] !== 'w') return null;

  var sector   = parts[1];
  var filename = parts[2];

  if (filename.length < 4) return null;

  var base = zBase || 10;

  var id   = filename.substring(0, 2);
  var zRaw = filename.substring(2, 4);

  if (base === 52) {
    if (encodeZ(decodeZ(zRaw, 52), 52) !== zRaw) return null;
  } else if (isNaN(parseInt(zRaw, base))) {
    return null;
  }

  var z    = decodeZ(zRaw, base);
  var zStr = encodeZ(z, base);

  var playerid = '';
  var avatar = '';

  if (id >= 'Sa' && id < 'Ua' && filename.length >= 8) {
    playerid = filename.substring(4, 8);
    avatar = filename.substring(8);
  } else {
    avatar = filename.length > 4 ? filename.substring(4) : '';
  }

  return { sector: sector, filename: filename, id: id, z: z, zStr: zStr, playerid: playerid, avatar: avatar };
}

function _parseObjPath(objfile, zBase) {
  if (!objfile || objfile.substring(0, 4) === 'RAM:') return null;
  var p = objfile.replace(/^\//, '');
  var parts = p.split('/');
  if (parts.length < 3 || parts[0] !== 'w') return null;
  var filename = parts[2];
  if (filename.length < 4) return null;
  return {
    sector: parts[1],
    id: filename.substring(0, 2),
    zStr: filename.substring(2, 4),
    data: filename.length >= 6 ? filename.substring(4, 6) : 'Za'
  };
}

async function _isValidExit(driveName, currentSector, targetSector) {
  var eLoad = await _deps.fileLoad(driveName, '/', 'w/' + currentSector + '/e', 'UNIVAC');
  if (!eLoad.success) return true;
  if (!eLoad.content) return false;
  var exits = String(eLoad.content).replace(/\s+/g, '');
  if (!exits) return false;
  for (var i = 0; i + 2 <= exits.length; i += 2) {
    if (exits.substring(i, i + 2) === targetSector) return true;
  }
  return false;
}

function _cityCharFromWorld(worldChar) {
  var idx = LOWER_AND_SYM.indexOf(worldChar);
  if (idx < 0 || idx > 25) return null;
  return LOWER_AND_SYM.charAt(idx + 26);
}

function _worldCharFromCity(cityChar) {
  var idx = LOWER_AND_SYM.indexOf(cityChar);
  if (idx < 26) return null;
  return LOWER_AND_SYM.charAt(idx - 26);
}

function _isCitySector(sector) {
  if (!sector || sector.length < 2) return false;
  return LOWER_AND_SYM.indexOf(sector.charAt(1)) >= 26;
}

async function _updatePFile(driveName, id, newSector, zStr, avatar) {
  await _deps.fileSave(driveName, '/', 'p/' + id, newSector + zStr + avatar, 'UNIVAC', 'UNIVAC');
}

function _canWalkTerrain(tileCode, inv) {
  if (!tileCode || tileCode.length < 2) return false;
  var t = tileCode.charAt(0);

  if (t >= 'A' && t <= 'K') return true;

  var has = function (item) { return inv.indexOf(item) !== -1; };
  var master = has('Aa');

  switch (t) {
    case 'M': return master || has('Ae');
    case 'R': return master || has('Ab');
    case 'S': return master || has('Ad') || has('Ae');
    case 'T': return master || has('Ac');
    default:  return false;
  }
}

function _getMoveCost(w5Value, tileCode) {
  if (!tileCode || tileCode.length < 2) return 1;
  var t = tileCode.charAt(0);

  var tier = 0;
  if (t === 'R' || t === 'T') tier = 1;
  if (t === 'S' || t === 'M') tier = 2;

  switch (w5Value) {
    case 'Ab':
      return (tier === 0) ? 0 : 1;
    case 'Ac':
      return (tier >= 1) ? 2 : 1;
    case 'Ad':
    case 'Ae':
      if (tier >= 2) return 3;
      if (tier === 1) return 2;
      return 1;
    case 'Aa':
      return 1;
    default:
      return 1;
  }
}

// ── UNIVAC ────────────────────────────────────────────────────────────────────
async function UNIVAC(driveName, itemfile, objfile, sessionToken, options) {
  sessionToken = sessionToken || 'UNIVAC';

  if (!_deps) {
    console.error('UNIVAC: dependencies not injected – call UNIVAC.inject(deps) at startup');
    return;
  }

  var zBase = 10;
  var baseLoad = await _deps.fileLoad(driveName, '/', 'a/gfxZBase', 'UNIVAC');
  if (baseLoad.success && baseLoad.content) {
    var b = parseInt(baseLoad.content, 10);
    if (!isNaN(b) && ((b >= 2 && b <= 36) || b === 52)) zBase = b;
  }

  var driveReg = await getDriveRegisters(driveName);
  var register = Object.create(driveReg);
  var univacRegDirty = false;

  if (options && options.memRegs && typeof options.memRegs === 'object') {
    for (var mk in options.memRegs) {
      if (Object.prototype.hasOwnProperty.call(options.memRegs, mk) && isMemoryReg(mk) && mk !== '$^') {
        var mv = options.memRegs[mk];
        if (typeof mv === 'string' && mv.length === 2) {
          register[mk] = mv;
        }
      }
    }
  }

  function setReg(key, val) {
    if (!isAnyReg(key)) return;
    if (isUnivacReg(key)) {
      driveReg[key] = val;
      univacRegDirty = true;
    } else {
      // Player registers ($a-$z, $0-$9) and unsaved memory registers ($%, ${, $}, $^)
      register[key] = val;
    }
  }

  // ── 1. Parse the item file path ───────────────────────────────────────────
  var parsedItem = null;
  var content = '';
  var oldPath = itemfile || null;

  if (itemfile) {
    parsedItem = _parseItemPath(itemfile, zBase);
    var itemLoad = await _deps.fileLoad(driveName, '/', itemfile, 'UNIVAC');
    if (!itemLoad.success) {
      console.error('UNIVAC: cannot load item file: ' + itemfile);
      return;
    }
    content = itemLoad.content;
  }

  var _userRegMatches = content.match(new RegExp('\\$[a-z0-9]' + REG_VAL_RE_SRC, 'g')) || [];
  _userRegMatches.forEach(function (m) {
    register[m.substring(0, 2)] = m.substring(2, 4);
  });

  // $^ is the unsaved accumulator / opt parameter (replaces legacy W@)
  register['$^'] = (options && options.opt != null && String(options.opt).length >= 2)
    ? String(options.opt).substring(0, 2)
    : '00';

  var state = {
    id       : parsedItem ? parsedItem.id       : 'Za',
    sector   : parsedItem ? parsedItem.sector   : 'A1',
    z        : parsedItem ? parsedItem.z        : 0,
    zStr     : parsedItem ? parsedItem.zStr     : encodeZ(0, zBase),
    avatar   : parsedItem ? parsedItem.avatar   : '',
    playerid : parsedItem ? parsedItem.playerid : '',
    content  : content || ''
  };

  var originalId       = state.id;
  var originalPlayerId = state.playerid;

  var playerStatus = (options && options.playerStatus)
    ? String(options.playerStatus).toLowerCase()
    : 'player';

  // ── 2. Load the object's punch code (resolving /q/[tag] & whitespace) ─────
  var tape = await loadPunchCode(driveName, objfile);
  if (tape === null) {
    console.error('UNIVAC: cannot load object file: ' + driveName + objfile);
    return;
  }
  if (!tape) return;

  var output = "";

  // ── Helpers ───────────────────────────────────────────────────────────────

  async function getGridDimensions() {
    var cols = 8;
    var rows = 12;

    var aWideLoad = await _deps.fileLoad(driveName, '/', 'a/gfxGridWide', 'UNIVAC');
    if (!aWideLoad.success) aWideLoad = await _deps.fileLoad(driveName, '/', 'a/mapx', 'UNIVAC');
    if (aWideLoad.success && aWideLoad.content) {
      cols = parseInt(aWideLoad.content, 10) || cols;
    }

    var aTallLoad = await _deps.fileLoad(driveName, '/', 'a/gfxGridTall', 'UNIVAC');
    if (!aTallLoad.success) aTallLoad = await _deps.fileLoad(driveName, '/', 'a/mapy', 'UNIVAC');
    if (aTallLoad.success && aTallLoad.content) {
      rows = parseInt(aTallLoad.content, 10) || rows;
    }

    return { cols: cols, rows: rows, maxTiles: cols * rows };
  }

  function parseValidZ(str, maxTiles) {
    if (!str || str.length !== 2) return null;
    if (zBase === 52) {
      var z52 = decodeZ(str, 52);
      if (encodeZ(z52, 52) !== str) return null;
      if (z52 < 0 || z52 >= maxTiles) return null;
      return { z: z52, zStr: str };
    }
    var digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'.slice(0, zBase);
    var upper = str.toUpperCase();
    if (digits.indexOf(upper.charAt(0)) === -1 || digits.indexOf(upper.charAt(1)) === -1) {
      return null;
    }
    var zNum = parseInt(upper, zBase);
    if (isNaN(zNum) || zNum < 0 || zNum >= maxTiles) return null;
    return { z: zNum, zStr: encodeZ(zNum, zBase) };
  }

  function resolveParam(token) {
    if (!token || token.length !== 2) return '';
    if (isAnyReg(token)) {
      return register[token] || '';
    }
    return token;
  }

  async function findItemZ(sectorCode, token, maxTiles) {
    if (!token || token.length !== 2) return null;
    if (typeof _deps.fileList === 'function') {
      var listRes = await _deps.fileList(driveName, 'w/' + sectorCode, null, 'UNIVAC');
      if (listRes && listRes.success && listRes.listing) {
        var files = listRes.listing.trim().split(/\s+/);
        for (var i = 0; i < files.length; i++) {
          var fname = files[i];
          if (fname.length < 4) continue;
          if (fname.substring(0, 2) !== token) continue;
          var valid = parseValidZ(fname.substring(2, 4), maxTiles);
          if (valid) return valid;
        }
      }
    }
    return null;
  }

  var CITY_EXIT_DATA_RE = new RegExp('^[0-9A-Za-z' + QANDY_SYM_ESC + ']{2}$');

  async function findCityExitZ(sectorCode) {
    if (typeof _deps.fileList === 'function') {
      var listRes = await _deps.fileList(driveName, 'w/' + sectorCode, null, 'UNIVAC');
      if (listRes && listRes.success && listRes.listing) {
        var files = listRes.listing.trim().split(/\s+/);
        for (var i = 0; i < files.length; i++) {
          var fname = files[i];
          if (fname.length !== 6) continue;

          // Ignore runtime markers (Wx, Wy, Xz, Xt, Wb, etc.)
          var prefix = fname.charAt(0);
          if (prefix === 'W' || prefix === 'X') continue;

          var data = fname.substring(4, 6);
          if (data !== 'Za' && CITY_EXIT_DATA_RE.test(data)) {
            return data;
          }
        }
      }
    }
    return null;
  }

  function resolveRawToken(token) {
    if (!token || token.length !== 2) return '';
    if (token.charAt(0) === REG_PREFIX) {
      return isAnyReg(token) ? (register[token] || '00') : '';
    }
    return token;
  }

  function resolveToValue(str) {
    if (!str) return 0;
    if (isMathToken(str)) {
      return decodeMathValue(str);
    }
    return (str.charCodeAt(0) * 100) + str.charCodeAt(1);
  }

  function getRegValue(valStr) {
    var raw = resolveRawToken(valStr);
    return resolveToValue(raw);
  }

  function getPushReg(regKey) {
    if (!isAnyReg(regKey)) return null;
    var ch = regKey.charAt(1);
    // Stop push at end of player regs ($9), end of saved global regs ($@),
    // and keep $% / $} / $^ isolated from overflowing into each other or $^ accumulator
    if (ch === '9' || ch === '@' || ch === '%' || ch === '}' || ch === '^') return null;
    var idx = ALL_REG_CHARS.indexOf(ch);
    if (idx === -1 || idx + 1 >= ALL_REG_CHARS.length) return null;
    return REG_PREFIX + ALL_REG_CHARS.charAt(idx + 1);
  }

  function getSingleMathVal(token) {
    if (!token || token.length !== 2) return 0;
    if (token.charAt(0) === REG_PREFIX) {
      return isAnyReg(token) ? decodeMathValue(register[token] || '00') : 0;
    }
    return decodeMathValue(token);
  }

  function getBigMathVal(token) {
    if (!token || token.length !== 2) return 0;
    if (token.charAt(0) === REG_PREFIX) {
      if (!isAnyReg(token)) return 0;
      var low = decodeMathValue(register[token] || '00');
      var pushReg = getPushReg(token);
      var high = pushReg ? decodeMathValue(register[pushReg] || '00') : 0;
      return low + (high * MATH_RADIX);
    }
    return decodeMathValue(token);
  }

  function resolveZToken(token) {
    var str = (token.charAt(0) === REG_PREFIX) ? (register[token] || "00") : token;
    return decodeZ(str, zBase);
  }

  var _mapCache = {};
  async function getTileAt(sec, zIdx) {
    if (zIdx < 0) return 'Ga';
    if (!_mapCache[sec]) {
      var mLoad = await _deps.fileLoad(driveName, '/', 'w/' + sec + '/m', 'UNIVAC');
      _mapCache[sec] = (mLoad.success && mLoad.content) ? mLoad.content : null;
    }
    var data = _mapCache[sec];
    if (!data) return 'Ga';
    var charIdx = zIdx * 2;
    if (charIdx + 2 > data.length) return 'Ga';
    return data.substring(charIdx, charIdx + 2);
  }

  function _hasInventoryItem(invContent, target) {
    if (!invContent || !target || target.length !== 2 || target.charAt(0) === REG_PREFIX) return false;
    var i = 0;
    while (i < invContent.length) {
      if (invContent.charAt(i) === REG_PREFIX && i + 4 <= invContent.length) {
        i += 4;
        continue;
      }
      if (i + 2 <= invContent.length) {
        if (invContent.slice(i, i + 2) === target) return true;
        i += 2;
      } else {
        break;
      }
    }
    return false;
  }

  function _replaceInventoryItem(invContent, target, replacement) {
    if (!invContent || !target || !replacement) return invContent;
    if (target.length !== 2 || replacement.length !== 2) return invContent;
    if (target.charAt(0) === REG_PREFIX || replacement.charAt(0) === REG_PREFIX) return invContent;
    var i = 0;
    while (i < invContent.length) {
      if (invContent.charAt(i) === REG_PREFIX && i + 4 <= invContent.length) {
        i += 4;
        continue;
      }
      if (i + 2 <= invContent.length) {
        if (invContent.slice(i, i + 2) === target) {
          return invContent.slice(0, i) + replacement + invContent.slice(i + 2);
        }
        i += 2;
      } else {
        break;
      }
    }
    return invContent;
  }

  async function _getGroundItemsAt(sector, itemId, zStr) {
    var prefix = itemId + zStr;
    var items = [];
    var seen = Object.create(null);

    if (typeof _deps.getDirEntries === 'function') {
      var dirRes = await _deps.getDirEntries(driveName, 'w/' + sector);
      if (dirRes && Array.isArray(dirRes.files)) {
        for (var i = 0; i < dirRes.files.length; i++) {
          var fEntry = dirRes.files[i];
          if (!fEntry || !fEntry.name) continue;
          var base = fEntry.name.substring(fEntry.name.lastIndexOf('/') + 1);
          if (base.substring(0, 4) !== prefix) continue;
          if (base.length !== 4 && !(base.length === 5 && ITEM_SUFFIX_RE.test(base.charAt(4)))) continue;
          seen[base] = true;
          items.push({
            base: base,
            fullPath: 'w/' + sector + '/' + base,
            timestamp: fEntry.timestamp || ''
          });
        }
      }
      return { items: items, seen: seen };
    }

    if (typeof _deps.fileList === 'function') {
      var listRes = await _deps.fileList(driveName, 'w/' + sector, null, sessionToken);
      if (listRes && listRes.success && listRes.listing) {
        var files = listRes.listing.trim().split(/\s+/);
        for (var j = 0; j < files.length; j++) {
          var fname = files[j];
          if (fname.substring(0, 4) !== prefix) continue;
          if (fname.length !== 4 && !(fname.length === 5 && ITEM_SUFFIX_RE.test(fname.charAt(4)))) continue;
          seen[fname] = true;
          items.push({
            base: fname,
            fullPath: 'w/' + sector + '/' + fname,
            timestamp: ''
          });
        }
      }
    }
    return { items: items, seen: seen };
  }

  function _pickOldestGroundItem(items) {
    if (!items || !items.length) return null;
    var expiring = items.filter(function (it) {
      return it.timestamp && it.timestamp.charAt(0) === 'X';
    });
    var pool = expiring.length > 0 ? expiring : items;
    var best = pool[0];
    var bestKey = String(best.timestamp || '').replace(/^X/, '');
    for (var i = 1; i < pool.length; i++) {
      var k = String(pool[i].timestamp || '').replace(/^X/, '');
      if (!bestKey || (k && k < bestKey)) {
        best = pool[i];
        bestKey = k;
      }
    }
    return best;
  }

  async function _findNextDropSlot(sector, itemId, zStr) {
    var found = await _getGroundItemsAt(sector, itemId, zStr);
    var base4 = itemId + zStr;
    if (!found.seen[base4]) {
      return { path: 'w/' + sector + '/' + base4, evictPath: null };
    }
    for (var i = 0; i < ITEM_SUFFIXES.length; i++) {
      var cand = base4 + ITEM_SUFFIXES.charAt(i);
      if (!found.seen[cand]) {
        return { path: 'w/' + sector + '/' + cand, evictPath: null };
      }
    }
    var oldest = _pickOldestGroundItem(found.items);
    return {
      path: oldest ? oldest.fullPath : ('w/' + sector + '/' + base4),
      evictPath: oldest ? oldest.fullPath : null
    };
  }

  // ── Sector scroll-on (a) / scroll-off (z) hooks ───────────────────────────

  var suppressSectorHooks = !!(options && options.suppressSectorHooks);
  var transitionDepth = 0;
  var MAX_TRANSITION_DEPTH = 8;
  var inScrollOffHook = false;

  function canRunSectorHooks() {
    return !suppressSectorHooks && !inScrollOffHook && !!state.playerid && state.id !== 'Za';
  }

  async function runSectorHook(sec, scriptName) {
    if (!sec) return;
    var hookPath = 'w/' + sec + '/' + scriptName;
    var hookTape = await loadPunchCode(driveName, hookPath);
    if (!hookTape) return;
    await runTape(hookTape, hookPath);
  }

  async function runScrollOff(oldSec) {
    if (!canRunSectorHooks() || transitionDepth >= MAX_TRANSITION_DEPTH) return;
    inScrollOffHook = true;
    try {
      await runSectorHook(oldSec, 'z');
    } finally {
      inScrollOffHook = false;
    }
  }

  async function runScrollOn(newSec) {
    if (!canRunSectorHooks() || transitionDepth >= MAX_TRANSITION_DEPTH) return;
    transitionDepth++;
    try {
      await runSectorHook(newSec, 'a');
    } finally {
      transitionDepth--;
    }
  }

  // ── 3. Process punch code ─────────────────────────────────────────────────

  var WA_RE = new RegExp('^[ABEF][a-z][CDGH][a-z]([LMN][a-z' + QANDY_SYM_ESC + '])*$');
  var WU_RE = new RegExp('^[LMN][a-z' + QANDY_SYM_ESC + ']$');
  var XA_REG_RE = new RegExp('(\\$[0-9a-z])(' + REG_VAL_RE_SRC + ')?', 'g');

  async function runTape(activeTape, activeObjFile) {
    var column = 0;
    var switchopen = false;
    var ifnot = false;
    var linkOpt = null;

    while (column < activeTape.length) {
      var word = activeTape.slice(column, column + 2);
      column += 2;

      switch (word) {
        case 'Xn':
          ifnot = true;
          break;

        case 'Xc':
          ifnot = false;
          switchopen = false;
          break;

        case 'Xa': {
          var newId = activeTape.slice(column, column + 2); column += 2;
          var inventoryString = "";
          var endCol = activeTape.indexOf('--', column);
          if (endCol !== -1) {
            inventoryString = activeTape.slice(column, endCol);
            column = endCol + 2;
          } else {
            inventoryString = activeTape.slice(column);
            column = activeTape.length;
          }

          if (!switchopen) {
            var appliedXa = false;
            if (!state.playerid) {
              state.id = newId;
              await loadconfig(driveName);
              state.playerid = await tickOdometer(driveName);

              var spawnSecLoad = await _deps.fileLoad(driveName, '/', 'a/gfxSpawn', 'UNIVAC');
              if (spawnSecLoad.success && spawnSecLoad.content && spawnSecLoad.content.trim().length === 2) {
                state.sector = spawnSecLoad.content.trim();
              } else {
                state.sector = register['Aa'];
              }

              var spawnZLoad = await _deps.fileLoad(driveName, '/', 'a/gfxSpawnZ', 'UNIVAC');
              if (spawnZLoad.success && spawnZLoad.content) {
                state.z = decodeZ(spawnZLoad.content.trim(), zBase);
                state.zStr = encodeZ(state.z, zBase);
              } else {
                state.z = decodeZ(0, zBase);
                state.zStr = encodeZ(state.z, zBase);
              }

              state.avatar = '';
              state.content = inventoryString;
              appliedXa = true;
            } else if (state.id === 'Za') {
              state.id = newId;
              state.avatar = '';
              state.content = inventoryString;
              output += "S^Wa--^S";
              appliedXa = true;
            }

            if (appliedXa) {
              state.content = state.content.replace(XA_REG_RE, function (match, rk, val) {
                if (val) {
                  register[rk] = val;
                  return match;
                } else {
                  register[rk] = '01';
                  return rk + '01';
                }
              });
            }
          }
          break;
        }

        case 'Xp': {
          var pToken = activeTape.slice(column, column + 2); column += 2;
          if (!switchopen && pToken.length === 2) {
            if (!ifnot) {
              if (isAnyReg(pToken)) {
                var curHead = (state.avatar && state.avatar.length >= 2)
                  ? state.avatar.slice(0, 2)
                  : '00';
                setReg(pToken, curHead);
              }
            } else {
              var bodyCode = (pToken.charAt(0) === REG_PREFIX) ? (register[pToken] || 'Za') : pToken;
              if (linkOpt !== null) {
                var objMeta = _parseObjPath(activeObjFile, zBase);
                var targetId = objMeta ? objMeta.id : state.id;
                var targetZ  = objMeta ? objMeta.zStr : state.zStr;
                output += "S^XnXp" + targetId + targetZ + linkOpt + bodyCode + "^S";
                linkOpt = null;
              } else {
                output += "S^Xp" + bodyCode + "^S";
              }
            }
          }
          ifnot = false;
          break;
        }

        case 'Wa': {
          var avatarStr = "";
          var endCol = activeTape.indexOf('--', column);
          if (endCol !== -1) {
            avatarStr = activeTape.slice(column, endCol);
            column = endCol + 2;
          } else {
            avatarStr = activeTape.slice(column, column + 2);
            column += 2;
          }

          if (!switchopen && state.playerid) {
            var resolvedAvatar = '';
            var usedReg = false;
            for (var ai = 0; ai + 2 <= avatarStr.length; ai += 2) {
              var partTok = avatarStr.slice(ai, ai + 2);
              if (partTok.charAt(0) === REG_PREFIX) {
                usedReg = true;
                resolvedAvatar += (register[partTok] || '');
              } else {
                resolvedAvatar += partTok;
              }
            }
            if (usedReg && resolvedAvatar.length >= 4) {
              var ah0 = resolvedAvatar.charAt(0);
              var ab0 = resolvedAvatar.charAt(2);
              var headWest = (ah0 === 'A' || ah0 === 'E');
              if (headWest && (ab0 === 'D' || ab0 === 'H')) {
                resolvedAvatar = resolvedAvatar.slice(0, 2) + String.fromCharCode(ab0.charCodeAt(0) - 1) + resolvedAvatar.slice(3);
              } else if (!headWest && (ab0 === 'C' || ab0 === 'G')) {
                resolvedAvatar = resolvedAvatar.slice(0, 2) + String.fromCharCode(ab0.charCodeAt(0) + 1) + resolvedAvatar.slice(3);
              }
            }
            if (WA_RE.test(resolvedAvatar)) {
              state.avatar = resolvedAvatar;
            }
          }
          break;
        }

        case 'Wu': {
          var noun = resolveParam(activeTape.slice(column, column + 2)); column += 2;
          if (!switchopen && state.playerid && WU_RE.test(noun)) {
            if (_hasInventoryItem(state.content, noun)) {
              var curAvatar = state.avatar || '';
              var dashIdx = curAvatar.indexOf('-');
              var baseAvatar = dashIdx === -1 ? curAvatar : curAvatar.slice(0, dashIdx);
              var suffix = dashIdx === -1 ? '' : curAvatar.slice(dashIdx);
              var headBody = baseAvatar.slice(0, 4);
              var wornStr = baseAvatar.slice(4);
              var parts = [];
              for (var wi = 0; wi + 1 < wornStr.length; wi += 2) {
                parts.push(wornStr.slice(wi, wi + 2));
              }

              var c0 = noun.charAt(0);
              if (parts.indexOf(noun) !== -1) {
                parts = parts.filter(function (p) { return p !== noun; });
              } else {
                var sameSlot = (c0 === 'L' || c0 === 'M')
                  ? function (p) { var ch = p.charAt(0); return ch === 'L' || ch === 'M'; }
                  : function (p) { return p.charAt(0) === c0; };
                parts = parts.filter(function (p) { return !sameSlot(p); });
                parts.push(noun);
              }

              state.avatar = headBody + parts.join('') + suffix;
            }
          }
          break;
        }

        case 'Xi': {
          var noun = resolveParam(activeTape.slice(column, column + 2)); column += 2;
          var ifinv = !_hasInventoryItem(state.content, noun);
          if (ifnot) ifinv = !ifinv;
          if (ifinv) { switchopen = true; }
          ifnot = false;
          break;
        }

        case 'Xj': {
          var noun = resolveParam(activeTape.slice(column, column + 2)); column += 2;
          var notWorn = !noun || noun.length !== 2 || (state.avatar || '').indexOf(noun) === -1;
          if (ifnot) notWorn = !notWorn;
          if (notWorn) { switchopen = true; }
          ifnot = false;
          break;
        }

        case 'Xg': {
          var isGuest = (playerStatus === 'guest');
          if (ifnot) isGuest = !isGuest;
          if (!isGuest) { switchopen = true; }
          ifnot = false;
          break;
        }

        case 'Wg': {
          if (!switchopen) {
            output += "S^Wg^S";
          }
          ifnot = false;
          break;
        }

        case 'Wq': {
          if (!switchopen) {
            output += "S^Wq^S";
          }
          ifnot = false;
          break;
        }

        case 'Xs': {
          var regKey = activeTape.slice(column, column + 2); column += 2;
          var val = activeTape.slice(column, column + 2); column += 2;
          if (!switchopen && isAnyReg(regKey)) {
            setReg(regKey, (val.charAt(0) === REG_PREFIX) ? (register[val] || "00") : val);
          }
          break;
        }

        case 'Xd': {
          var value1 = activeTape.slice(column, column + 2); column += 2;
          var target = value1;
          var value2 = activeTape.slice(column, column + 2); column += 2;

          if (!switchopen && isAnyReg(target)) {
            var v1 = getSingleMathVal(value1);
            var v2 = getSingleMathVal(value2);
            var min = Math.min(v1, v2);
            var max = Math.max(v1, v2);
            var roll = Math.floor(Math.random() * (max - min + 1)) + min;
            setReg(target, encodeMathValue(roll));
          }
          break;
        }

        case 'Xm': {
          var value1 = activeTape.slice(column, column + 2); column += 2;
          var target = value1;
          var value2 = activeTape.slice(column, column + 2); column += 2;

          if (!switchopen && isAnyReg(target)) {
            var v1 = getSingleMathVal(value1);
            var v2 = getSingleMathVal(value2);
            var result = ifnot ? (v1 - v2) : (v1 + v2);
            setReg(target, encodeMathValue(result));
          }
          ifnot = false;
          break;
        }

        case 'Xl': {
          var value1 = activeTape.slice(column, column + 2); column += 2;
          var value2 = activeTape.slice(column, column + 2); column += 2;
          var v1 = getRegValue(value1);
          var v2 = getRegValue(value2);

          var result = ifnot ? (v1 > v2) : (v1 < v2);
          if (!result) { switchopen = true; }
          ifnot = false;
          break;
        }

        case 'Xe': {
          var value1 = activeTape.slice(column, column + 2); column += 2;
          var value2 = activeTape.slice(column, column + 2); column += 2;
          var raw1 = resolveRawToken(value1);
          var raw2 = resolveRawToken(value2);
          var result = (isMathToken(raw1) && isMathToken(raw2))
            ? (decodeMathValue(raw1) === decodeMathValue(raw2))
            : (raw1 === raw2);
          if (ifnot) result = !result;
          if (!result) { switchopen = true; }
          ifnot = false;
          break;
        }

        case 'Xb': {
          var target  = activeTape.slice(column, column + 2); column += 2;
          var operand = activeTape.slice(column, column + 2); column += 2;

          if (!switchopen && isAnyReg(target)) {
            var delta   = getSingleMathVal(operand);
            var low     = decodeMathValue(register[target] || '00');
            var pushReg = getPushReg(target);

            if (!pushReg) {
              var singleTotal = ifnot ? (low - delta) : (low + delta);
              if (singleTotal < 0) singleTotal = 0;
              if (singleTotal >= MATH_RADIX) singleTotal = MATH_RADIX - 1;
              setReg(target, encodeMathValue(singleTotal));
            } else {
              var high      = decodeMathValue(register[pushReg] || '00');
              var maxPair   = (MATH_RADIX * MATH_RADIX) - 1;
              var pairTotal = (low + (high * MATH_RADIX)) + (ifnot ? -delta : delta);
              if (pairTotal < 0) pairTotal = 0;
              if (pairTotal > maxPair) pairTotal = maxPair;
              setReg(target, encodeMathValue(pairTotal % MATH_RADIX));
              setReg(pushReg, encodeMathValue(Math.floor(pairTotal / MATH_RADIX)));
            }
          }
          ifnot = false;
          break;
        }

        case 'Xf': {
          var op1 = activeTape.slice(column, column + 2); column += 2;
          var op2 = activeTape.slice(column, column + 2); column += 2;
          var v1 = getBigMathVal(op1);
          var v2 = getBigMathVal(op2);
          var result = (v1 === v2);
          if (ifnot) result = !result;
          if (!result) { switchopen = true; }
          ifnot = false;
          break;
        }

        case 'Xk': {
          var op1 = activeTape.slice(column, column + 2); column += 2;
          var op2 = activeTape.slice(column, column + 2); column += 2;
          var v1 = getBigMathVal(op1);
          var v2 = getBigMathVal(op2);
          var result = ifnot ? (v1 > v2) : (v1 < v2);
          if (!result) { switchopen = true; }
          ifnot = false;
          break;
        }

        case 'Xh': {
          var xhOpt = activeTape.slice(column, column + 2); column += 2;
          if (!switchopen) {
            linkOpt = (xhOpt.charAt(0) === REG_PREFIX) ? (register[xhOpt] || '00') : xhOpt;
          }
          break;
        }

        case 'Wh': {
          var textStr = "";
          var endCol = activeTape.indexOf('--', column);
          if (endCol !== -1) {
            textStr = activeTape.slice(column, endCol);
            column = endCol + 2;
          } else {
            textStr = activeTape.slice(column);
            column = activeTape.length;
          }

          if (!switchopen && (endCol !== -1 || textStr)) {
            if (linkOpt !== null) {
              var objMeta = _parseObjPath(activeObjFile, zBase);
              var targetId = objMeta ? objMeta.id : state.id;
              var targetZ  = objMeta ? objMeta.zStr : state.zStr;
              output += "S^Xh" + targetId + targetZ + linkOpt + textStr + "--^S";
              linkOpt = null;
            } else {
              output += "S^Wh" + textStr + "--^S";
            }
          }
          ifnot = false;
          break;
        }

        case 'Wo': {
          var noun = activeTape.slice(column, column + 2);
          column += 2;

          if (!switchopen && noun.length === 2) {
            var itemCode = (noun.charAt(0) === REG_PREFIX) ? (register[noun] || 'Za') : noun;
            var notPrefix = ifnot ? 'Xn' : '';

            if (linkOpt !== null) {
              var objMeta = _parseObjPath(activeObjFile, zBase);
              var targetId = objMeta ? objMeta.id : state.id;
              var targetZ  = objMeta ? objMeta.zStr : state.zStr;
              output += "S^" + notPrefix + "Xo" + targetId + targetZ + linkOpt + itemCode + "^S";
              linkOpt = null;
            } else {
              output += "S^" + notPrefix + "Wo" + itemCode + "^S";
            }
          }
          ifnot = false;
          break;
        }

        case 'Wk': {
          var token = activeTape.slice(column, column + 2);
          column += 2;

          if (!switchopen && token.length === 2) {
            var numVal = ifnot ? getBigMathVal(token) : getSingleMathVal(token);
            var numStr = String(numVal);

            if (linkOpt !== null) {
              var objMeta = _parseObjPath(activeObjFile, zBase);
              var targetId = objMeta ? objMeta.id : state.id;
              var targetZ  = objMeta ? objMeta.zStr : state.zStr;
              output += "S^Xh" + targetId + targetZ + linkOpt + numStr + "--^S";
              linkOpt = null;
            } else {
              output += "S^Wk" + numStr + "--^S";
            }
          }
          ifnot = false;
          break;
        }

        case 'Wi': {
          if (!switchopen) {
            var cleanInv = state.content.replace(/\s+/g, '');
            output += "S^Wi" + cleanInv + "--^S";
          }
          break;
        }

        case 'Wp': {
          var noun = activeTape.slice(column, column + 2); column += 2;
          if (!switchopen) {
            if (noun.charAt(0) === REG_PREFIX) {
              state.avatar += '-' + (register[noun] || 'Za');
            } else {
              state.avatar += '-' + noun;
            }
          }
          break;
        }

        case 'Xr': {
          var noun1 = resolveParam(activeTape.slice(column, column + 2)); column += 2;
          var noun2 = resolveParam(activeTape.slice(column, column + 2)); column += 2;
          if (!switchopen && noun1.length === 2 && noun2.length === 2 &&
              noun1.charAt(0) !== REG_PREFIX && noun2.charAt(0) !== REG_PREFIX) {
            state.content = _replaceInventoryItem(state.content, noun1, noun2);
          }
          break;
        }

        case 'Wm': {
          var noun = resolveParam(activeTape.slice(column, column + 2)); column += 2;

          if (!switchopen && noun.length === 2 && noun.charAt(0) !== REG_PREFIX) {
            var resolvedZ = state.zStr;

            if (ifnot) {
              var foundVm = await _getGroundItemsAt(state.sector, noun, resolvedZ);
              var targetVm = _pickOldestGroundItem(foundVm.items);
              if (targetVm) {
                await _deps.fileDelete(driveName, '/', targetVm.fullPath, sessionToken);
              }
            } else {
              var slotVm = await _findNextDropSlot(state.sector, noun, resolvedZ);
              if (slotVm.evictPath) {
                await _deps.fileDelete(driveName, '/', slotVm.evictPath, sessionToken);
              }
              let ts = 'X' + _deps.futureTimestamp(1);
              await _deps.fileSave(driveName, '/', slotVm.path, '', sessionToken, sessionToken, ts);
            }
          }
          ifnot = false;
          break;
        }

        case 'Wr': {
          var noun = resolveParam(activeTape.slice(column, column + 2)); column += 2;
          if (!switchopen && noun.length === 2 && noun.charAt(0) !== REG_PREFIX) {
            output += "S^Wr" + noun + state.zStr + "^S";
          }
          break;
        }

        case 'Wd': {
          var noun = resolveParam(activeTape.slice(column, column + 2)); column += 2;
          if (!switchopen && noun.length === 2 && noun.charAt(0) !== REG_PREFIX) {
            if (ifnot) {
              if (_hasInventoryItem(state.content, 'Za')) {
                var foundVd = await _getGroundItemsAt(state.sector, noun, state.zStr);
                var targetVd = _pickOldestGroundItem(foundVd.items);
                if (targetVd) {
                  var checkLoad = await _deps.fileLoad(driveName, '/', targetVd.fullPath, sessionToken);
                  if (checkLoad.success) {
                    state.content = _replaceInventoryItem(state.content, 'Za', noun);
                    await _deps.fileDelete(driveName, '/', targetVd.fullPath, sessionToken);
                  }
                }
              }
            } else {
              if (_hasInventoryItem(state.content, noun)) {
                state.content = _replaceInventoryItem(state.content, noun, 'Za');
                if (state.avatar.indexOf(noun) > -1 && !_hasInventoryItem(state.content, noun)) {
                  state.avatar = state.avatar.replace(noun, '');
                }
                var slotVd = await _findNextDropSlot(state.sector, noun, state.zStr);
                if (slotVd.evictPath) {
                  await _deps.fileDelete(driveName, '/', slotVd.evictPath, sessionToken);
                }
                let ts = 'X' + _deps.futureTimestamp(1);
                await _deps.fileSave(driveName, '/', slotVd.path, '', sessionToken, sessionToken, ts);
              }
            }
            output += "S^Wi" + state.content.replace(/\s+/g, '') + "--^S";
          }
          ifnot = false;
          break;
        }

        case 'Wn':
        case 'Ws':
        case 'We':
        case 'Ww': {
          if (!switchopen) {
            var GFX_COLS = 8;
            var GFX_ROWS = 12;

            var aWideLoad = await _deps.fileLoad(driveName, '/', 'a/gfxGridWide', 'UNIVAC');
            if (!aWideLoad.success) aWideLoad = await _deps.fileLoad(driveName, '/', 'a/mapx', 'UNIVAC');
            if (aWideLoad.success && aWideLoad.content) {
              GFX_COLS = parseInt(aWideLoad.content, 10) || GFX_COLS;
            }

            var aTallLoad = await _deps.fileLoad(driveName, '/', 'a/gfxGridTall', 'UNIVAC');
            if (!aTallLoad.success) aTallLoad = await _deps.fileLoad(driveName, '/', 'a/mapy', 'UNIVAC');
            if (aTallLoad.success && aTallLoad.content) {
              GFX_ROWS = parseInt(aTallLoad.content, 10) || GFX_ROWS;
            }

            var airLock = true;
            var aAirLockLoad = await _deps.fileLoad(driveName, '/', 'a/gfxAirLock', 'UNIVAC');
            if (aAirLockLoad.success && aAirLockLoad.content) {
              airLock = (aAirLockLoad.content.trim().toLowerCase() === 'true');
            }

            var roundWorld = true;
            var aRoundLoad = await _deps.fileLoad(driveName, '/', 'a/gfxRoundWorld', 'UNIVAC');
            if (aRoundLoad.success && aRoundLoad.content) {
              roundWorld = (aRoundLoad.content.trim().toLowerCase() === 'true');
            }

            var maxMapBounds = 'Hh'; // default from 1984 qandy
            var aBoundLoad = await _deps.fileLoad(driveName, '/', 'a/gfxLowerBound', 'UNIVAC');
            if (aBoundLoad.success && aBoundLoad.content && aBoundLoad.content.trim().length === 2) {
              maxMapBounds = aBoundLoad.content.trim();
            }

            var currentZ   = state.z;
            var currentMap = state.sector;

            var col = currentZ % GFX_COLS;
            var row = Math.floor(currentZ / GFX_COLS);

            var tempZ       = currentZ;
            var targetMap   = currentMap;
            var isEdge      = false;
            var dirChar     = '';
            var moveBlocked = false;
            var noScroll = !!(options && options.noScroll);

            if (airLock) {
              if (word === 'Wn') {
                dirChar = 'N';
                if (row === 0) moveBlocked = true;
                else {
                  tempZ = currentZ - GFX_COLS;
                  if (!noScroll && Math.floor(tempZ / GFX_COLS) === 0) isEdge = true;
                }
              } else if (word === 'Ws') {
                dirChar = 'S';
                if (row === GFX_ROWS - 1) moveBlocked = true;
                else {
                  tempZ = currentZ + GFX_COLS;
                  if (!noScroll && Math.floor(tempZ / GFX_COLS) === GFX_ROWS - 1) isEdge = true;
                }
              } else if (word === 'We') {
                dirChar = 'E';
                if (col === GFX_COLS - 1) moveBlocked = true;
                else {
                  tempZ = currentZ + 1;
                  if (!noScroll && tempZ % GFX_COLS === GFX_COLS - 1) isEdge = true;
                }
              } else if (word === 'Ww') {
                dirChar = 'W';
                if (col === 0) moveBlocked = true;
                else {
                  tempZ = currentZ - 1;
                  if (!noScroll && tempZ % GFX_COLS === 0) isEdge = true;
                }
              }
            } else {
              if (word === 'Wn') {
                dirChar = 'N';
                if (row === 0) { if (noScroll) moveBlocked = true; else isEdge = true; }
                else tempZ = currentZ - GFX_COLS;
              } else if (word === 'Ws') {
                dirChar = 'S';
                if (row === GFX_ROWS - 1) { if (noScroll) moveBlocked = true; else isEdge = true; }
                else tempZ = currentZ + GFX_COLS;
              } else if (word === 'We') {
                dirChar = 'E';
                if (col === GFX_COLS - 1) { if (noScroll) moveBlocked = true; else isEdge = true; }
                else tempZ = currentZ + 1;
              } else if (word === 'Ww') {
                dirChar = 'W';
                if (col === 0) { if (noScroll) moveBlocked = true; else isEdge = true; }
                else tempZ = currentZ - 1;
              }
            }

            var moveModeLoad = await _deps.fileLoad(driveName, '/', 'a/univacBootsOn', 'UNIVAC');
            var moveMode = (moveModeLoad.success && moveModeLoad.content) ? moveModeLoad.content.trim() : '';
            var terrainActive = (moveMode.length === 2 && moveMode !== '00');

            var movePoolLoad = await _deps.fileLoad(driveName, '/', 'a/univacMoves', 'UNIVAC');
            var poolReg = (movePoolLoad.success && movePoolLoad.content) ? movePoolLoad.content.trim() : '';
            var poolActive = isPlayerReg(poolReg); // $0-$9 or $a-$z

            var localTile = 'Ga';
            if (isEdge) {
              localTile = await getTileAt(currentMap, currentZ);
            } else if (!moveBlocked) {
              localTile = await getTileAt(currentMap, tempZ);
            }

            if (terrainActive && !moveBlocked) {
              if (!_canWalkTerrain(localTile, state.content)) {
                column = activeTape.length;
                break;
              }
            }

            if (moveBlocked) {
              column = activeTape.length;
              break;
            }

            if (poolActive) {
              var currentPoints = parseInt(register[poolReg] || '00', 10);
              if (isNaN(currentPoints)) currentPoints = 0;

              var moveCost = _getMoveCost(moveMode, localTile);

              if (currentPoints < moveCost) {
                column = activeTape.length;
                break;
              }

              currentPoints -= moveCost;
              if (currentPoints < 0) currentPoints = 0;
              register[poolReg] = currentPoints.toString().padStart(2, '0');
            }

            var targetZ = tempZ;

            if (isEdge) {
              var nextSector = null;
              var cityWorldChar = _isCitySector(currentMap) ? _worldCharFromCity(currentMap.charAt(1)) : null;

              if (cityWorldChar !== null) {
                nextSector = currentMap.charAt(0) + cityWorldChar;
              } else {
                nextSector = calculateTargetSector(currentMap, dirChar, maxMapBounds, roundWorld);
              }

              if (nextSector && (cityWorldChar !== null || (await _isValidExit(driveName, currentMap, nextSector)))) {
                targetMap = nextSector;

                if (cityWorldChar !== null) {
                  var exitZ = await findCityExitZ(nextSector);
                  if (exitZ !== null) {
                    targetZ = decodeZ(exitZ, zBase);
                  } else {
                    targetZ = currentZ;
                  }
                } else if (airLock) {
                  if (word === 'Wn') targetZ = tempZ + ((GFX_ROWS - 1) * GFX_COLS);
                  if (word === 'Ws') targetZ = tempZ - ((GFX_ROWS - 1) * GFX_COLS);
                  if (word === 'We') targetZ = tempZ - (GFX_COLS - 1);
                  if (word === 'Ww') targetZ = tempZ + (GFX_COLS - 1);
                } else {
                  if (word === 'Wn') targetZ = ((GFX_ROWS - 1) * GFX_COLS) + col;
                  if (word === 'Ws') targetZ = col;
                  if (word === 'We') targetZ = (row * GFX_COLS);
                  if (word === 'Ww') targetZ = (row * GFX_COLS) + (GFX_COLS - 1);
                }
              } else if (!airLock) {
                column = activeTape.length;
                break;
              }
            }

            var sectorChanged = (targetMap !== currentMap);
            if (sectorChanged) {
              await runScrollOff(currentMap);
            }

            var newAvatar = state.avatar;
            if (word === 'We' || word === 'Ww') {
              if (_deps && typeof _deps.flipAvatarDirection === 'function') {
                newAvatar = _deps.flipAvatarDirection(newAvatar, word);
              } else if (typeof flipAvatarDirection === 'function') {
                newAvatar = flipAvatarDirection(newAvatar, word);
              }
            }

            state.sector = targetMap;
            state.z      = targetZ;
            state.zStr   = encodeZ(targetZ, zBase);
            state.avatar = newAvatar;

            if (sectorChanged) {
              await runScrollOn(targetMap);
            }
          }
          break;
        }

        case 'Wt': {
          var secToken  = activeTape.slice(column, column + 2); column += 2;
          var itemToken = activeTape.slice(column, column + 2); column += 2;

          if (!switchopen) {
            var targetSector = resolveParam(secToken);
            var targetItem   = resolveParam(itemToken);
            if (!targetSector || targetSector.length !== 2) {
              ifnot = false;
              break;
            }
            if (!ifnot && !(await _isValidExit(driveName, state.sector, targetSector))) {
              ifnot = false;
              break;
            }

            var bounds     = await getGridDimensions();
            var foundZInfo = await findItemZ(targetSector, targetItem, bounds.maxTiles);
            var targetZStr = foundZInfo ? foundZInfo.zStr : state.zStr;
            var targetZ    = foundZInfo ? foundZInfo.z    : state.z;

            var oldSector = state.sector;
            var sectorChanged = (targetSector !== oldSector);
            if (sectorChanged) {
              await runScrollOff(oldSector);
            }

            state.sector = targetSector;
            state.zStr   = targetZStr;
            state.z      = targetZ;

            if (sectorChanged) {
              await runScrollOn(targetSector);
            }
          }
          ifnot = false;
          break;
        }

        case 'Wv': {
          var secToken = activeTape.slice(column, column + 2); column += 2;
          var zToken   = activeTape.slice(column, column + 2); column += 2;

          if (!switchopen) {
            var targetSector = resolveParam(secToken);
            var resolvedZTok = resolveParam(zToken);
            if (!targetSector || targetSector.length !== 2) {
              ifnot = false;
              break;
            }
            if (!ifnot && !(await _isValidExit(driveName, state.sector, targetSector))) {
              ifnot = false;
              break;
            }

            var bounds     = await getGridDimensions();
            var validZInfo = parseValidZ(resolvedZTok, bounds.maxTiles);
            var targetZStr = validZInfo ? validZInfo.zStr : state.zStr;
            var targetZ    = validZInfo ? validZInfo.z    : state.z;

            var oldSector = state.sector;
            var sectorChanged = (targetSector !== oldSector);
            if (sectorChanged) {
              await runScrollOff(oldSector);
            }

            state.sector = targetSector;
            state.zStr   = targetZStr;
            state.z      = targetZ;

            if (sectorChanged) {
              await runScrollOn(targetSector);
            }
          }
          ifnot = false;
          break;
        }

        case 'Wc': {
          if (!switchopen) {
            if (!ifnot) {
              var cityChar = _cityCharFromWorld(state.sector.charAt(1));
              if (cityChar !== null) {
                var oldSector = state.sector;
                var targetSector = state.sector.charAt(0) + cityChar;
                var targetZStr = state.zStr;

                var exitZ = await findCityExitZ(targetSector);
                if (exitZ !== null) {
                  targetZStr = (zBase === 52) ? exitZ : exitZ.toUpperCase();
                }

                var sectorChanged = (targetSector !== oldSector);
                if (sectorChanged) await runScrollOff(oldSector);

                state.sector = targetSector;
                state.zStr   = targetZStr;
                state.z      = decodeZ(targetZStr, zBase);

                if (sectorChanged) await runScrollOn(targetSector);
              }
            } else {
              var worldChar = _worldCharFromCity(state.sector.charAt(1));
              if (worldChar !== null) {
                var oldSector = state.sector;
                var targetSector = state.sector.charAt(0) + worldChar;
                var targetZStr = state.zStr;
                var exitZ = await findCityExitZ(targetSector);
                if (exitZ !== null) {
                  targetZStr = (zBase === 52) ? exitZ : exitZ.toUpperCase();
                }

                var sectorChanged = (targetSector !== oldSector);
                if (sectorChanged) await runScrollOff(oldSector);

                state.sector = targetSector;
                state.zStr   = targetZStr;
                state.z      = decodeZ(targetZStr, zBase);

                if (sectorChanged) await runScrollOn(targetSector);
              }
            }
            ifnot = false;
          } else {
            if (ifnot) ifnot = false;
          }
          break;
        }

        case 'Wl': {
          if (!switchopen) {
            var activeSectors = {};

            var pListRes = await _deps.fileList(driveName, 'p/', null, sessionToken);
            if (pListRes && pListRes.success && pListRes.listing) {
              var pFiles = pListRes.listing.trim().split(/\s+/);
              for (var i = 0; i < pFiles.length; i++) {
                if (!pFiles[i]) continue;
                var pLoad = await _deps.fileLoad(driveName, '/', 'p/' + pFiles[i], 'UNIVAC');
                if (pLoad.success && pLoad.content && pLoad.content.length >= 2) {
                  var sec = pLoad.content.substring(0, 2);
                  activeSectors[sec] = true;
                }
              }
            }

            activeSectors[state.sector] = true;

            var pCSVArr = [];
            var knownSectorsArr = [];
            var myTeam = state.id;

            for (var sec in activeSectors) {
              var secListRes = await _deps.fileList(driveName, 'w/' + sec, null, sessionToken);
              if (secListRes && secListRes.success && secListRes.listing) {
                var wFiles = secListRes.listing.trim().split(/\s+/);
                var secPlayers = [];
                var teammateInSector = false;

                for (var j = 0; j < wFiles.length; j++) {
                  var fname = wFiles[j];
                  if (fname && fname.length >= 8) {
                    var fid = fname.substring(0, 2);
                    if (fid >= 'Sa' && fid < 'Ua') {
                      var fz = fname.substring(2, 4);
                      secPlayers.push(fid + sec + fz);
                      if (fid === myTeam) {
                        teammateInSector = true;
                      }
                    }
                  }
                }

                if (teammateInSector) {
                  knownSectorsArr.push(sec);
                  pCSVArr = pCSVArr.concat(secPlayers);
                }
              }
            }

            var pCSV = pCSVArr.join('~');
            var knownSectorsStr = knownSectorsArr.join('');
            output += "Wl" + state.sector + state.zStr + pCSV + "|" + knownSectorsStr;
          }
          break;
        }

        case 'Xt': {
          var targetId = activeTape.slice(column, column + 4);
          column += 4;

          if (!switchopen && !ifnot) {
            var atkLoad = await _deps.fileLoad(driveName, '/', 'a/univacTag', 'UNIVAC');
            var atkSpec = (atkLoad.success && atkLoad.content) ? atkLoad.content.trim() : '';
            if (atkSpec.length === 2 && atkSpec !== '00') {
              var attackVal = encodeMathValue(getSingleMathVal(atkSpec));
              var myTeamId = state.id;

              var listRes = typeof _deps.fileList === 'function'
                ? await _deps.fileList(driveName, 'w/' + state.sector, null, sessionToken)
                : { success: false, listing: '' };
              if (listRes.success && listRes.listing) {
                var files = listRes.listing.trim().split(/\s+/);
                var targetTeamId = null;

                for (var i = 0; i < files.length; i++) {
                  var fname = files[i];
                  if (fname.length >= 8 && fname.substring(4, 8) === targetId) {
                    targetTeamId = fname.substring(0, 2);
                    break;
                  }
                }

                if (targetTeamId && targetTeamId !== myTeamId) {
                  var tagPath = 'w/' + state.sector + '/Xt' + targetId;
                  var tagContent = state.playerid + attackVal;
                  var tsTag = _deps.futureTimestamp(1);
                  await _deps.fileSave(driveName, '/', tagPath, tagContent, sessionToken, sessionToken, 'X' + tsTag);
                }
              }
            }
          }
          ifnot = false;
          break;
        }

        case 'Xz': {
          var secToken = activeTape.slice(column, column + 2); column += 2;
          var zToken   = activeTape.slice(column, column + 2); column += 2;
          var tileCode = activeTape.slice(column, column + 2); column += 2;

          if (!switchopen) {
            var targetSector = (secToken.charAt(0) === REG_PREFIX) ? (register[secToken] || secToken) : secToken;
            var targetZ = resolveZToken(zToken);
            if (isNaN(targetZ)) targetZ = 0;
            var targetZStr = encodeZ(targetZ, zBase);

            var listRes = typeof _deps.fileList === 'function'
              ? await _deps.fileList(driveName, 'w/' + targetSector, null, sessionToken)
              : { success: false, listing: '' };
            var files = (listRes.success && listRes.listing) ? listRes.listing.trim().split(/\s+/) : [];
            var markerToDelete = null;

            for (var i = 0; i < files.length; i++) {
              if (files[i].length === 6 && files[i].substring(0, 2) === 'Xz' && files[i].substring(2, 4) === targetZStr) {
                markerToDelete = files[i];
                break;
              }
            }

            if (markerToDelete) {
              await _deps.fileDelete(driveName, '/', 'w/' + targetSector + '/' + markerToDelete, sessionToken);
            }

            var markerFile = 'Xz' + targetZStr + tileCode;
            var tsMarker = _deps.futureTimestamp(1);
            await _deps.fileSave(driveName, '/', 'w/' + targetSector + '/' + markerFile, '', sessionToken, sessionToken, tsMarker);

            var mPath = 'w/' + targetSector + '/m';
            var mLoad = await _deps.fileLoad(driveName, '/', mPath, 'UNIVAC');
            var mContent = (mLoad.success && mLoad.content) ? mLoad.content : '';

            var charIdx = targetZ * 2;
            while (mContent.length < charIdx + 2) {
              mContent += 'Ga';
            }

            mContent = mContent.substring(0, charIdx) + tileCode + mContent.substring(charIdx + 2);
            await _deps.fileSave(driveName, '/', mPath, mContent, sessionToken, sessionToken);
            _mapCache[targetSector] = mContent;
          }
          break;
        }

        case 'Wx': {
          var token = activeTape.slice(column, column + 2); column += 2;

          if (!switchopen) {
            if (ifnot) {
              if (isAnyReg(token)) {
                if (activeObjFile && activeObjFile.substring(0, 4) !== "RAM:") {
                  var oParts = activeObjFile.replace(/^\//, '').split('/');
                  if (oParts.length >= 3 && oParts[0] === 'w' && oParts[2].length >= 6) {
                    var oId = oParts[2].substring(0, 2);
                    setReg(token, oId);
                  }
                }
              }
            } else {
              if (activeObjFile && activeObjFile.substring(0, 4) !== "RAM:") {
                var oParts = activeObjFile.replace(/^\//, '').split('/');
                if (oParts.length >= 3 && oParts[0] === 'w') {
                  var oSector = oParts[1];
                  var oFilename = oParts[2];

                  if (oFilename.length >= 6) {
                    var oId = oFilename.substring(0, 2);
                    var oZ = oFilename.substring(2, 4);
                    var oData = oFilename.substring(4);

                    var newId = (token.charAt(0) === REG_PREFIX) ? (register[token] || token) : token;

                    if (oId !== newId) {
                      var newFilename = newId + oZ + oData;
                      var newObjFile = 'w/' + oSector + '/' + newFilename;

                      var listRes = typeof _deps.fileList === 'function'
                        ? await _deps.fileList(driveName, 'w/' + oSector, null, sessionToken)
                        : { success: false, listing: '' };
                      var files = (listRes.success && listRes.listing) ? listRes.listing.split(' ') : [];
                      var originalId = oId;
                      var markerToDelete = null;

                      for (var i = 0; i < files.length; i++) {
                        if (files[i].length === 6 && files[i].substring(0, 2) === 'Wx' && files[i].substring(4, 6) === oId) {
                          originalId = files[i].substring(2, 4);
                          markerToDelete = files[i];
                          break;
                        }
                      }

                      if (markerToDelete) {
                        await _deps.fileDelete(driveName, '/', 'w/' + oSector + '/' + markerToDelete, sessionToken);
                      }
                      if (originalId !== newId) {
                        var markerFile = 'Wx' + originalId + newId;
                        var tsMarker = _deps.futureTimestamp(1);
                        await _deps.fileSave(driveName, '/', 'w/' + oSector + '/' + markerFile, '', sessionToken, sessionToken, tsMarker);
                      }

                      if (typeof _deps.fileRename === 'function') {
                        await _deps.fileRename(driveName, '/', activeObjFile, newObjFile, sessionToken);
                      } else {
                        await _deps.fileDelete(driveName, '/', activeObjFile, sessionToken);
                        var tsObj = _deps.futureTimestamp(1);
                        await _deps.fileSave(driveName, '/', newObjFile, activeTape, sessionToken, sessionToken, tsObj);
                      }
                      activeObjFile = newObjFile;
                    }
                  }
                }
              }
            }
          }

          ifnot = false;
          break;
        }

        case 'Wy': {
          var token = activeTape.slice(column, column + 2); column += 2;

          if (!switchopen) {
            if (ifnot) {
              if (isAnyReg(token)) {
                if (activeObjFile && activeObjFile.substring(0, 4) !== "RAM:") {
                  var oParts = activeObjFile.replace(/^\//, '').split('/');
                  if (oParts.length >= 3 && oParts[0] === 'w' && oParts[2].length >= 6) {
                    var oZ = oParts[2].substring(2, 4);
                    setReg(token, oZ);
                  }
                }
              }
            } else {
              if (activeObjFile && activeObjFile.substring(0, 4) !== "RAM:") {
                var oParts = activeObjFile.replace(/^\//, '').split('/');
                if (oParts.length >= 3 && oParts[0] === 'w') {
                  var oSector = oParts[1];
                  var oFilename = oParts[2];

                  if (oFilename.length >= 6) {
                    var oId = oFilename.substring(0, 2);
                    var oZ = oFilename.substring(2, 4);
                    var oData = oFilename.substring(4);

                    var targetZ = resolveZToken(token);
                    if (isNaN(targetZ)) targetZ = 0;
                    var targetZStr = encodeZ(targetZ, zBase);

                    if (oZ !== targetZStr) {
                      var newFilename = oId + targetZStr + oData;
                      var newObjFile = 'w/' + oSector + '/' + newFilename;

                      var listRes = typeof _deps.fileList === 'function'
                        ? await _deps.fileList(driveName, 'w/' + oSector, null, sessionToken)
                        : { success: false, listing: '' };
                      var files = (listRes.success && listRes.listing) ? listRes.listing.split(' ') : [];
                      var originalId = oId;
                      var markerToDelete = null;

                      for (var i = 0; i < files.length; i++) {
                        if (files[i].length === 6 && files[i].substring(0, 2) === 'Wx' && files[i].substring(4, 6) === oId) {
                          originalId = files[i].substring(2, 4);
                          break;
                        }
                      }

                      for (var i = 0; i < files.length; i++) {
                        if (files[i].length === 6 && files[i].substring(0, 2) === 'Wy' && files[i].substring(2, 4) === originalId) {
                          markerToDelete = files[i];
                          break;
                        }
                      }

                      if (markerToDelete) {
                        await _deps.fileDelete(driveName, '/', 'w/' + oSector + '/' + markerToDelete, sessionToken);
                      }

                      var markerFile = 'Wy' + originalId + targetZStr;
                      var tsMarker = _deps.futureTimestamp(1);
                      await _deps.fileSave(driveName, '/', 'w/' + oSector + '/' + markerFile, '', sessionToken, sessionToken, tsMarker);

                      if (typeof _deps.fileRename === 'function') {
                        await _deps.fileRename(driveName, '/', activeObjFile, newObjFile, sessionToken);
                      } else {
                        await _deps.fileDelete(driveName, '/', activeObjFile, sessionToken);
                        var tsObj = 'X' + _deps.futureTimestamp(1);
                        await _deps.fileSave(driveName, '/', newObjFile, activeTape, sessionToken, sessionToken, tsObj);
                      }
                      activeObjFile = newObjFile;
                    }
                  }
                }
              }
            }
          }

          ifnot = false;
          break;
        }

        case 'Wz': {
          var zToken = activeTape.slice(column, column + 2); column += 2;
          if (!switchopen) {
            if (ifnot) {
              if (isAnyReg(zToken)) {
                setReg(zToken, state.zStr);
              }
            } else {
              var targetZ = resolveZToken(zToken);
              if (isNaN(targetZ)) targetZ = 0;
              state.z = targetZ;
              state.zStr = encodeZ(targetZ, zBase);
            }
          }
          ifnot = false;
          break;
        }

        case 'Xx': {
          if (!switchopen) {
            column = activeTape.length;
            switchopen = false;
            ifnot = false;
            break;
          }
          switchopen = false;
          ifnot = false;
          break;
        }

        case 'S^': {
          var endCol = activeTape.indexOf('^S', column);
          var plugContent = "";

          if (endCol !== -1) {
            plugContent = activeTape.slice(column, endCol);
            column = endCol + 2;
          } else {
            plugContent = activeTape.slice(column);
            column = activeTape.length;
          }

          if (!switchopen) {
            output += 'S^' + plugContent + '^S';
          }
          break;
        }

        default: {
          break;
        }
      }
    }
  }

  await runTape(tape, objfile);

  // ── 4. Save and Cleanup ───────────────────────────────────────────────────

  // Strip any unsaved memory registers ($%, ${, $}, $^) from player file content
  state.content = state.content.replace(
    new RegExp('\\$[' + MEMORY_REG_ESC + ']' + REG_VAL_RE_SRC, 'g'),
    ''
  );
  for (var _rk in register) {
    if (!Object.prototype.hasOwnProperty.call(register, _rk) || !isPlayerReg(_rk)) continue;
    var _rv = register[_rk];
    var _re = new RegExp('\\' + _rk + REG_VAL_RE_SRC);
    if (!_rv || _rv === '00') {
      state.content = state.content.replace(_re, '');
    } else if (_re.test(state.content)) {
      state.content = state.content.replace(_re, function () { return _rk + _rv; });
    } else {
      state.content += _rk + _rv;
    }
  }

  if (univacRegDirty) {
    await saveconfig(driveName);
  }

  var newPath = 'w/' + state.sector + '/' + state.id + state.zStr + state.playerid + state.avatar;
  var saveRes = await _deps.fileSave(driveName, '/', newPath, state.content, sessionToken, sessionToken);

  if (!saveRes.success) {
    console.error('UNIVAC: Failed to save to path ' + newPath + ': ' + saveRes.error);
    return;
  }

  var pName = state.playerid ? state.playerid : state.id;

  if (oldPath && oldPath !== newPath) {
    await _deps.fileDelete(driveName, '/', oldPath, sessionToken);

    if (!originalPlayerId && state.playerid) {
      await _deps.fileDelete(driveName, '/', 'p/' + originalId, sessionToken);
    }

    await _deps.fileSave(driveName, '/', 'p/' + pName, state.sector + state.zStr + state.avatar, sessionToken, sessionToken);
  } else if (!oldPath && pName) {
    await _deps.fileSave(driveName, '/', 'p/' + pName, state.sector + state.zStr + state.avatar, sessionToken, sessionToken);
  }

  return {
    sector:   state.sector,
    id:       state.id,
    z:        state.z,
    avatar:   state.avatar,
    playerid: state.playerid,
    fullPath: newPath,
    item:     state.id,
    output:   output
  };
}

var _registerLoads = Object.create(null);

async function getDriveRegisters(driveName) {
  var _global = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this);
  if (!_global.registers) _global.registers = {};

  if (!_global.registers[driveName]) {
    if (!_registerLoads[driveName]) {
      _registerLoads[driveName] = loadconfig(driveName).finally(function () {
        delete _registerLoads[driveName];
      });
    }
    await _registerLoads[driveName];
  }
  return _global.registers[driveName];
}

async function saveconfig(drive) {
  var _global = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this);
  if (!_global.registers) _global.registers = {};
  if (!_global.registers[drive]) _global.registers[drive] = {};
  const reg = _global.registers[drive];

  let newconfig = "";
  for (let i = 0; i < UNIVAC_REG_CHARS.length; i++) {
    const key = REG_PREFIX + UNIVAC_REG_CHARS.charAt(i);
    if (reg[key] && reg[key] !== '00') {
      newconfig += key + reg[key];
    }
  }
  await _deps.fileSave(drive, '/', 'a/univacRegisters', newconfig, 'UNIVAC', 'UNIVAC');
}

async function loadconfig(drive) {
  var _global = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this);
  if (!_global.registers) _global.registers = {};
  if (!_global.registers[drive]) _global.registers[drive] = {};
  const reg = _global.registers[drive];

  const configfile = await _deps.fileLoad(drive, '/', 'a/univacRegisters', 'UNIVAC');
  if (!configfile || !configfile.success || typeof configfile.content !== 'string') return;

  for (let i = 0; i < UNIVAC_REG_CHARS.length; i++) {
    delete reg[REG_PREFIX + UNIVAC_REG_CHARS.charAt(i)];
  }

  let config = configfile.content.trim();
  for (let column = 0; column + 4 <= config.length; column += 4) {
    const code = config.substring(column, column + 2);
    const value = config.substring(column + 2, column + 4);
    if (isUnivacReg(code)) {
      reg[code] = value;
    }
  }
}

function _incrementTwoCharCode(code) {
  const U = QANDY_UPPER;
  const L = LOWER_AND_SYM;
  if (!code || code.length !== 2 || code === 'Zz') return 'Aa';

  const first  = U.indexOf(code[0]);
  const second = L.indexOf(code[1]);
  if (first === -1 || second === -1) return 'Aa';

  if (second < L.length - 1) return code[0] + L[second + 1];
  if (first < U.length - 1)  return U[first + 1] + L[0];
  return 'Aa';
}

async function tickOdometer(driveName) {
  var odoLoad = await _deps.fileLoad(driveName, '/', 'a/gfxOdometer', 'UNIVAC');
  var raw = (odoLoad && odoLoad.success && odoLoad.content) ? odoLoad.content.trim() : 'AaAa';
  if (raw.length < 4) raw = 'AaAa';

  var high = raw.substring(0, 2);
  var low  = raw.substring(2, 4);
  if (!/^[A-Z].$/.test(high) || !/^[A-Z].$/.test(low)) {
    high = 'Aa';
    low  = 'Aa';
  }

  var attempts = 0;
  var maxAttempts = 676 * 676;
  while ((await _deps.fileLoad(driveName, '/', 'p/' + high + low, 'UNIVAC')).success && attempts < maxAttempts) {
    if (low === 'Zz') {
      low = 'Aa';
      high = _incrementTwoCharCode(high);
    } else {
      low = _incrementTwoCharCode(low);
    }
    attempts++;
  }

  var assignedId = high + low;

  // Store the NEXT player ID to assign in a/gfxOdometer
  var nextLow = low;
  var nextHigh = high;
  if (nextLow === 'Zz') {
    nextLow = 'Aa';
    nextHigh = _incrementTwoCharCode(nextHigh);
  } else {
    nextLow = _incrementTwoCharCode(nextLow);
  }
  await _deps.fileSave(driveName, '/', 'a/gfxOdometer', nextHigh + nextLow, 'UNIVAC', 'UNIVAC');

  return assignedId;
}

function registeradd(regObj, reg) {
  const val = regObj[reg];

  if (/^\d{2}$/.test(val)) {
    const n = parseInt(val, 10);
    if (n < 99) regObj[reg] = String(n + 1).padStart(2, '0');
    return;
  }

  const UPPER = QANDY_UPPER;
  const LOWER = LOWER_AND_SYM;

  const first = UPPER.indexOf(val[0]);
  const second = LOWER.indexOf(val[1]);

  if (second < LOWER.length - 1) {
    regObj[reg] = val[0] + LOWER[second + 1];
  } else if (first < UPPER.length - 1) {
    regObj[reg] = UPPER[first + 1] + LOWER[0];
  } else {
    regObj[reg] = 'Aa';
  }
}

function registersub(regObj, reg) {
  const val = regObj[reg];

  if (/^\d{2}$/.test(val)) {
    const n = parseInt(val, 10);
    if (n > 0) regObj[reg] = String(n - 1).padStart(2, '0');
    return;
  }

  const UPPER = QANDY_UPPER;
  const LOWER = LOWER_AND_SYM;

  const first = UPPER.indexOf(val[0]);
  const second = LOWER.indexOf(val[1]);

  if (second > 0) {
    regObj[reg] = val[0] + LOWER[second - 1];
  } else if (first > 0) {
    regObj[reg] = UPPER[first - 1] + LOWER[LOWER.length - 1];
  } else {
    regObj[reg] = 'Z9';
  }
}

function calculateTargetSector(currentSector, dirChar, maxMapBounds, roundWorld) {
  if (!currentSector || currentSector.length < 2) return null;

  if (!maxMapBounds || maxMapBounds.length !== 2) {
    maxMapBounds = 'Hh';
  }
  if (roundWorld === undefined) roundWorld = true;

  let minY = 65;
  let minX = 97;

  let maxY = maxMapBounds.charCodeAt(0);
  let maxX = maxMapBounds.charCodeAt(1);

  let yCode = currentSector.charCodeAt(0);
  let xCode = currentSector.charCodeAt(1);

  if (dirChar === 'N') yCode -= 1;
  else if (dirChar === 'S') yCode += 1;
  else if (dirChar === 'E') xCode += 1;
  else if (dirChar === 'W') xCode -= 1;

  let wrapped = false;
  if (xCode < minX) { xCode = maxX; wrapped = true; }
  else if (xCode > maxX) { xCode = minX; wrapped = true; }

  if (yCode < minY) { yCode = maxY; wrapped = true; }
  else if (yCode > maxY) { yCode = minY; wrapped = true; }

  if (wrapped && !roundWorld) return null;

  return String.fromCharCode(yCode) + String.fromCharCode(xCode);
}

function flipAvatarDirection(avatarStr, cmd) {
  if (!avatarStr || (cmd !== 'We' && cmd !== 'Ww')) return avatarStr;

  var headBody = avatarStr.slice(0, 4);
  var rest = avatarStr.slice(4);

  if (cmd === 'We') {
    headBody = headBody.replace(/[ACEG]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) + 1);
    });
  } else {
    headBody = headBody.replace(/[BDFH]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 1);
    });
  }
  return headBody + rest;
}

// ── Exports ───────────────────────────────────────────────────────────────────

UNIVAC.inject        = inject;
UNIVAC.loadPunchCode = loadPunchCode;
UNIVAC.encodeZ       = encodeZ;
UNIVAC.decodeZ       = decodeZ;
UNIVAC.tickOdometer  = tickOdometer;
UNIVAC.QANDY_SYM     = QANDY_SYM;

if (typeof window !== 'undefined') { window.UNIVAC = UNIVAC; }
if (typeof globalThis !== 'undefined') { globalThis.UNIVAC = UNIVAC; }

if (typeof module !== 'undefined' && module.exports) { module.exports = UNIVAC; }
