'use strict';

//
// ──── Qandyland Upstash – Virtual Drive Driver ──────────────────────────────
//
// Exposes an Upstash Redis REST database as a mountable Qandy DOS drive:
//   mount qandy upstash
//   mount queville upstash
//   mount forums upstash -r
//
// Key Mapping:
//   Root-level files:  <drive>::_root:<file>         (e.g. myworld::_root:cylon.cfg)
//   Directory files:   <drive>:<topdir>:<rest>       (e.g. qandy:u:alice,
//                                                          myworld:cylon-theme:dark/a.css)
//   Directory markers: <drive>:_dir:<dir-path>       (e.g. myworld:_dir:cylon-theme/dark)
//

var http  = require('http');
var https = require('https');

var MAX_FILE_BYTES   = 4 * 1024 * 1024;
var ARCHIVE_FORMAT   = 'qandy-ramdrive';
var ARCHIVE_VERSION  = 2;

// ── Credentials & REST Transport ──────────────────────────────────────────────

function getCredentials() {
  return {
    url:   (process.env.UPSTASH_REDIS_REST_URL || '').trim(),
    token: (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim()
  };
}

function isConfigured() {
  var creds = getCredentials();
  return !!(creds.url && creds.token);
}

function cmd(args) {
  var creds = getCredentials();
  if (!creds.url || !creds.token) {
    return Promise.resolve({ ok: false, error: 'Upstash not configured' });
  }

  return new Promise(function (resolve) {
    var parsed;
    try {
      parsed = new URL(creds.url);
    } catch (e) {
      return resolve({ ok: false, error: 'Invalid UPSTASH_REDIS_REST_URL' });
    }

    var body = JSON.stringify(args);
    var transport = parsed.protocol === 'http:' ? http : https;
    var settled = false;
    function done(val) {
      if (!settled) { settled = true; resolve(val); }
    }

    var req = transport.request({
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'http:' ? 80 : 443),
      path: parsed.pathname + parsed.search,
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + creds.token,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body, 'utf8')
      }
    }, function (res) {
      var chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          console.warn('[Upstash] HTTP ' + res.statusCode);
          return done({ ok: false, error: 'HTTP ' + res.statusCode });
        }
        try {
          var data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (data && data.error) {
            console.warn('[Upstash] Error:', data.error);
            return done({ ok: false, error: data.error });
          }
          return done({ ok: true, result: data ? data.result : null });
        } catch (err) {
          console.warn('[Upstash] Invalid JSON:', err.message);
          return done({ ok: false, error: err.message });
        }
      });
    });

    req.setTimeout(15000, function () {
      req.destroy(new Error('Request timed out'));
    });

    req.on('error', function (err) {
      console.warn('[Upstash] Request failed:', err.message);
      done({ ok: false, error: err.message });
    });

    req.write(body);
    req.end();
  });
}

function escapeRedisGlob(str) {
  return String(str == null ? '' : str).replace(/[\\*?\[\]]/g, '\\$&');
}

async function scanKeys(pattern, limitCount) {
  var cursor = '0';
  var seen = Object.create(null);
  var keys = [];
  var countArg = limitCount || 200;

  do {
    var res = await cmd(['SCAN', cursor, 'MATCH', pattern, 'COUNT', countArg]);
    if (!res.ok) return { ok: false, error: res.error || 'Upstash SCAN failed', keys: [] };
    if (!Array.isArray(res.result) || res.result.length < 2) break;
    cursor = String(res.result[0]);
    var batch = Array.isArray(res.result[1]) ? res.result[1] : [];
    for (var i = 0; i < batch.length; i++) {
      var k = String(batch[i]);
      if (!seen[k]) {
        seen[k] = true;
        keys.push(k);
      }
    }
  } while (cursor !== '0');

  keys.sort();
  return { ok: true, keys: keys };
}

async function scanHasMatch(pattern) {
  var cursor = '0';
  do {
    var res = await cmd(['SCAN', cursor, 'MATCH', pattern, 'COUNT', 100]);
    if (!res.ok) return false;
    if (!Array.isArray(res.result) || res.result.length < 2) break;
    cursor = String(res.result[0]);
    var batch = Array.isArray(res.result[1]) ? res.result[1] : [];
    if (batch.length > 0) return true;
  } while (cursor !== '0');
  return false;
}

async function mgetValues(keys) {
  var out = new Array(keys.length);
  for (var i = 0; i < keys.length; i += 100) {
    var slice = keys.slice(i, i + 100);
    var res = await cmd(['MGET'].concat(slice));
    if (!res.ok) return { ok: false, error: res.error || 'Upstash MGET failed', values: [] };
    var vals = Array.isArray(res.result) ? res.result : [];
    for (var j = 0; j < slice.length; j++) {
      out[i + j] = vals[j] == null ? null : String(vals[j]);
    }
  }
  return { ok: true, values: out };
}

// ── Key Mapping ───────────────────────────────────────────────────────────────

function getNamespace(drive) {
  return (drive && drive.upstashNamespace) ? drive.upstashNamespace : drive.name;
}

function parseGatedPath(canonicalPath) {
  var clean = String(canonicalPath == null ? '' : canonicalPath)
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');

  if (!clean) return { empty: true, clean: '', gate: '', rest: '' };

  var parts = clean.split('/');
  var gate = parts[0];
  var rest = parts.slice(1).join('/');

  if (rest && (gate === '_dir' || gate.indexOf(':') !== -1)) {
    return {
      error: 'reserved top-level directory "' + gate + '" on upstash drives'
    };
  }

  return {
    empty: false,
    clean: clean,
    gate:  gate,
    rest:  rest
  };
}

function toFileKey(namespace, canonicalPath) {
  var parsed = parseGatedPath(canonicalPath);
  if (parsed.error) return { error: parsed.error };
  if (parsed.empty) {
    return { error: 'invalid filename' };
  }
  if (!parsed.rest) {
    return {
      key:   namespace + '::_root:' + parsed.gate,
      clean: parsed.clean,
      gate:  parsed.gate,
      rest:  ''
    };
  }
  return {
    key:   namespace + ':' + parsed.gate + ':' + parsed.rest,
    clean: parsed.clean,
    gate:  parsed.gate,
    rest:  parsed.rest
  };
}

function toDirMarkerKey(namespace, canonicalDir) {
  var parsed = parseGatedPath(canonicalDir);
  if (parsed.error) return { error: parsed.error };
  if (parsed.empty) return { error: 'root directory has no marker' };
  if (parsed.gate === '_dir' || parsed.gate.indexOf(':') !== -1) {
    return { error: 'reserved top-level directory "' + parsed.gate + '" on upstash drives' };
  }
  return {
    key:   namespace + ':_dir:' + parsed.clean,
    clean: parsed.clean,
    gate:  parsed.gate,
    rest:  parsed.rest
  };
}

function keyToCanonicalPath(namespace, redisKey) {
  var prefix = namespace + ':';
  if (redisKey.indexOf(prefix) !== 0) return null;
  var tail = redisKey.substring(prefix.length);
  if (tail.indexOf(':_root:') === 0) {
    var rootName = tail.substring(7);
    return rootName || null;
  }
  if (tail.indexOf('_dir:') === 0) return null;
  var colon = tail.indexOf(':');
  if (colon <= 0) return null;
  var gate = tail.substring(0, colon);
  var rest = tail.substring(colon + 1);
  if (!rest) return null;
  return gate + '/' + rest;
}

function parseExpirationSeconds(customTs) {
  if (!customTs || typeof customTs !== 'string' || customTs.charAt(0) !== 'X') return null;
  var m = /^X(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(customTs);
  if (!m) return null;
  var expMs = new Date(
    Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    Number(m[4]), Number(m[5]), Number(m[6])
  ).getTime();
  return Math.max(1, Math.ceil((expMs - Date.now()) / 1000));
}

// ── Virtual Drive Operations ──────────────────────────────────────────────────

async function fileSave(drive, cwd, name, content, session, owner, customTs, dos, options) {
  if (drive.readOnly) return { success: false, error: 'drive is read-only: ' + drive.name };
  options = options || {};

  var fname = dos.normName(name);
  if (!fname) return { success: false, error: 'invalid filename' };
  var fv = dos.validateName(dos.baseName(fname));
  if (!fv.ok) return { success: false, error: fv.reason };

  var canonical = dos.resolveName(cwd, fname);
  if (!canonical) return { success: false, error: 'invalid filename' };
  var mapped = toFileKey(getNamespace(drive), canonical);
  if (mapped.error) return { success: false, error: mapped.error };

  if (dos.isWriteProtected(canonical)) {
    var ex = await cmd(['EXISTS', mapped.key]);
    if (!ex.ok) return { success: false, error: ex.error };
    if (ex.result === 1) return { success: false, error: 'file is write-protected' };
  }

  var str = String(content == null ? '' : content);
  if (dos.utf8len(str) > MAX_FILE_BYTES) {
    return { success: false, error: 'file too large (max ' + dos.formatBytes(MAX_FILE_BYTES) + ')' };
  }

  var ttlSec = parseExpirationSeconds(customTs);
  var args = ttlSec ? ['SET', mapped.key, str, 'EX', ttlSec] : ['SET', mapped.key, str];
  if (options.createOnly) args.push('NX');

  var res = await cmd(args);
  if (!res.ok) return { success: false, error: res.error };
  if (options.createOnly && res.result === null) {
    return { success: false, exists: true, error: 'file already exists' };
  }

  return { success: true, result: true };
}

async function fileLoad(drive, cwd, name, session, dos) {
  var fname = dos.normName(name);
  if (!fname) return { success: false, error: 'invalid filename' };

  var canonical = dos.resolveName(cwd, fname);
  if (!canonical) return { success: false, error: 'invalid filename' };
  var mapped = toFileKey(getNamespace(drive), canonical);
  if (mapped.error) return { success: false, error: mapped.error };

  var res = await cmd(['GET', mapped.key]);
  if (!res.ok) return { success: false, error: res.error };
  if (res.result === null || res.result === undefined) {
    return { success: false, error: 'file not found' };
  }
  return { success: true, content: String(res.result) };
}

async function fileDelete(drive, cwd, name, session, dos) {
  if (drive.readOnly) return { success: false, error: 'drive is read-only: ' + drive.name };

  var fname = dos.normName(name);
  if (!fname) return { success: false, error: 'invalid filename' };

  var canonical = dos.resolveName(cwd, fname);
  if (!canonical) return { success: false, error: 'invalid filename' };
  if (dos.isWriteProtected(canonical)) return { success: false, error: 'file is write-protected' };

  var mapped = toFileKey(getNamespace(drive), canonical);
  if (mapped.error) return { success: false, error: mapped.error };

  var res = await cmd(['DEL', mapped.key]);
  if (!res.ok) return { success: false, error: res.error };
  if (!res.result) return { success: false, error: 'file not found' };

  return { success: true, result: 'deleted' };
}

async function fileExists(drive, cwd, name, dos) {
  var fname = dos.normName(name);
  if (!fname) return { success: true, exists: false };

  var canonical = dos.resolveName(cwd, fname);
  var mapped = toFileKey(getNamespace(drive), canonical);
  if (mapped.error) return { success: true, exists: false, path: canonical };

  var res = await cmd(['EXISTS', mapped.key]);
  if (!res.ok) return { success: false, exists: false, error: res.error, path: canonical };
  return { success: true, exists: res.result === 1, path: canonical };
}

async function dirExists(drive, dirPath) {
  var ns = getNamespace(drive);
  var parsed = parseGatedPath(dirPath);
  if (parsed.error) return false;
  if (parsed.empty) return true;
  if (parsed.gate === '_dir' || parsed.gate.indexOf(':') !== -1) return false;

  var markerKey = ns + ':_dir:' + parsed.clean;
  var ex = await cmd(['EXISTS', markerKey]);
  if (ex.ok && ex.result === 1) return true;

  var filePattern = parsed.rest
    ? (escapeRedisGlob(ns + ':' + parsed.gate + ':' + parsed.rest) + '/*')
    : (escapeRedisGlob(ns + ':' + parsed.gate) + ':*');

  return await scanHasMatch(filePattern);
}

async function dirMake(drive, cwd, name, session, dos) {
  if (drive.readOnly) return { success: false, error: 'drive is read-only: ' + drive.name };

  var dirName = dos.normName(name);
  if (!dirName) return { success: false, error: 'invalid directory name' };
  var fv = dos.validateName(dos.baseName(dirName));
  if (!fv.ok) return { success: false, error: fv.reason };

  var ns = getNamespace(drive);
  var canonical = dos.resolveName(cwd, dirName).replace(/\/+$/, '');
  var marker = toDirMarkerKey(ns, canonical);
  if (marker.error) return { success: false, error: marker.error };

  if (await dirExists(drive, canonical)) {
    return { success: false, error: 'directory already exists' };
  }

  var fCheck = await fileExists(drive, '/', canonical, dos);
  if (fCheck.exists) return { success: false, error: 'directory already exists' };

  if (marker.rest) {
    var slashIdx = canonical.lastIndexOf('/');
    var parent = canonical.substring(0, slashIdx);
    if (!(await dirExists(drive, parent))) {
      return { success: false, error: 'parent directory not found' };
    }
  }

  var res = await cmd(['SET', marker.key, dos.timestamp()]);
  if (!res.ok) return { success: false, error: res.error };
  return { success: true, result: 'done' };
}

async function dirChange(drive, cwd, name, session, dos) {
  var dirName = dos.normName(name);

  if (!dirName || dirName === '/') {
    return { success: true, cwd: '/', result: drive.name + ':/' };
  }

  if (dirName === '..') {
    var parts = (cwd || '/').replace(/^\//, '').replace(/\/$/, '').split('/');
    parts.pop();
    var upCwd = '/' + parts.join('/');
    if (upCwd !== '/') upCwd += '/';
    return { success: true, cwd: upCwd, result: drive.name + ':' + upCwd };
  }

  var canonical = dos.resolveName(cwd, dirName).replace(/\/+$/, '');
  if (!canonical) {
    return { success: true, cwd: '/', result: drive.name + ':/' };
  }

  if (!(await dirExists(drive, canonical))) {
    return { success: false, error: 'directory not found' };
  }

  var newCwdPath = '/' + canonical + '/';
  return { success: true, cwd: newCwdPath, result: drive.name + ':' + newCwdPath };
}

async function dirRemove(drive, cwd, name, session, dos) {
  if (drive.readOnly) return { success: false, error: 'drive is read-only: ' + drive.name };

  var dirName = dos.normName(name);
  if (!dirName) return { success: false, error: 'invalid directory name' };

  var ns = getNamespace(drive);
  var canonical = dos.resolveName(cwd, dirName).replace(/\/+$/, '');
  if (!canonical) return { success: false, error: 'cannot remove root directory' };

  if (!(await dirExists(drive, canonical))) {
    return { success: false, error: 'directory not found' };
  }

  var parsed = parseGatedPath(canonical);
  var filePattern = parsed.rest
    ? (escapeRedisGlob(ns + ':' + parsed.gate + ':' + parsed.rest) + '/*')
    : (escapeRedisGlob(ns + ':' + parsed.gate) + ':*');
  if (await scanHasMatch(filePattern)) {
    return { success: false, error: 'directory not empty' };
  }

  if (await scanHasMatch(escapeRedisGlob(ns + ':_dir:' + canonical) + '/*')) {
    return { success: false, error: 'directory not empty' };
  }

  await cmd(['DEL', ns + ':_dir:' + canonical]);
  return { success: true, result: 'done' };
}

async function getDirEntries(drive, dirPath, dos, opts) {
  opts = opts || {};
  var includeSizes = opts.includeSizes !== false;
  var ns = getNamespace(drive);
  var cleanDir = String(dirPath == null ? '' : dirPath).replace(/^\/+|\/+$/g, '');

  var subdirSet = Object.create(null);
  var filePaths = [];
  var fileKeys = [];

  if (!cleanDir) {
    var allScan = await scanKeys(escapeRedisGlob(ns) + ':*');
    if (!allScan.ok) throw new Error(allScan.error);

    for (var i = 0; i < allScan.keys.length; i++) {
      var k = allScan.keys[i];
      var tail = k.substring(ns.length + 1);
      if (tail.indexOf(':_root:') === 0) {
        var rootName = tail.substring(7);
        if (rootName) {
          fileKeys.push(k);
          filePaths.push(rootName);
        }
      } else if (tail.indexOf('_dir:') === 0) {
        var dName = tail.substring(5).split('/')[0];
        if (dName) subdirSet[dName] = true;
      } else {
        var colon = tail.indexOf(':');
        if (colon > 0) {
          var topDir = tail.substring(0, colon);
          if (topDir && topDir !== '_dir') subdirSet[topDir] = true;
        }
      }
    }

    var rootSizes = null;
    if (includeSizes && fileKeys.length > 0) {
      var rootMget = await mgetValues(fileKeys);
      if (rootMget.ok) rootSizes = rootMget.values;
    }

    var rootFiles = filePaths.map(function (fp, idx) {
      var sz = (rootSizes && rootSizes[idx] != null) ? dos.utf8len(rootSizes[idx]) : 0;
      return {
        name: fp,
        size: sz,
        timestamp: '',
        owner: 'upstash',
        session: 'upstash'
      };
    });
    rootFiles.sort(function (a, b) { return a.name.localeCompare(b.name); });

    return {
      subdirs: Object.keys(subdirSet).sort(),
      files: rootFiles
    };
  }

  var parsed = parseGatedPath(cleanDir);
  if (parsed.error) throw new Error(parsed.error);

  var fCheck = await fileExists(drive, '/', cleanDir, dos);
  if (fCheck.exists) throw new Error('not a directory: ' + cleanDir);

  if (parsed.gate === '_dir' || parsed.gate.indexOf(':') !== -1) {
    throw new Error('directory not found: ' + cleanDir);
  }

  var markerPattern = escapeRedisGlob(ns + ':_dir:' + cleanDir) + '/*';
  var filePrefix = ns + ':' + parsed.gate + ':' + (parsed.rest ? (parsed.rest + '/') : '');
  var filePattern = escapeRedisGlob(filePrefix) + '*';

  var [mScan, fScan] = await Promise.all([
    scanKeys(markerPattern),
    scanKeys(filePattern)
  ]);

  if (!mScan.ok) throw new Error(mScan.error);
  if (!fScan.ok) throw new Error(fScan.error);

  var dirMarkerPrefix = ns + ':_dir:' + cleanDir + '/';
  for (var mi = 0; mi < mScan.keys.length; mi++) {
    var mRel = mScan.keys[mi].substring(dirMarkerPrefix.length);
    var firstSeg = mRel.split('/')[0];
    if (firstSeg) subdirSet[firstSeg] = true;
  }

  for (var fi = 0; fi < fScan.keys.length; fi++) {
    var fKey = fScan.keys[fi];
    var fRel = fKey.substring(filePrefix.length);
    if (!fRel) continue;
    var slash = fRel.indexOf('/');
    if (slash >= 0) {
      var subSeg = fRel.substring(0, slash);
      if (subSeg) subdirSet[subSeg] = true;
    } else {
      fileKeys.push(fKey);
      filePaths.push(cleanDir + '/' + fRel);
    }
  }

  var subdirs = Object.keys(subdirSet).sort();

  if (subdirs.length === 0 && filePaths.length === 0) {
    if (!(await dirExists(drive, cleanDir))) {
      throw new Error('directory not found: ' + cleanDir);
    }
  }

  var sizes = null;
  if (includeSizes && fileKeys.length > 0) {
    var mget = await mgetValues(fileKeys);
    if (mget.ok) sizes = mget.values;
  }

  var files = filePaths.map(function (fp, idx) {
    var sz = (sizes && sizes[idx] != null) ? dos.utf8len(sizes[idx]) : 0;
    return {
      name: fp,
      size: sz,
      timestamp: '',
      owner: 'upstash',
      session: 'upstash'
    };
  });

  files.sort(function (a, b) { return a.name.localeCompare(b.name); });
  return { subdirs: subdirs, files: files };
}

async function fileList(drive, cwd, pattern, session, dos) {
  var dir = (cwd || '/').replace(/^\//, '').replace(/\/$/, '');
  try {
    var entries = await getDirEntries(drive, dir, dos, { includeSizes: false });
    var names = [];
    for (var i = 0; i < entries.files.length; i++) {
      var nb = dos.baseName(entries.files[i].name);
      if (pattern && !dos.matchPattern(nb, pattern)) continue;
      names.push(nb);
    }
    return { success: true, listing: names.join(' ') };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function fileSearch(drive, pattern, dos) {
  var ns = getNamespace(drive);
  var scan = await scanKeys(escapeRedisGlob(ns) + ':*');
  if (!scan.ok) return { success: false, error: scan.error, results: [] };

  var matchedKeys = [];
  var matchedPaths = [];

  for (var i = 0; i < scan.keys.length; i++) {
    var p = keyToCanonicalPath(ns, scan.keys[i]);
    if (!p) continue;
    var base = dos.baseName(p);
    if (dos.matchPattern(base, pattern) || dos.matchPattern(p, pattern)) {
      matchedKeys.push(scan.keys[i]);
      matchedPaths.push(p);
    }
  }

  var sizes = null;
  if (matchedKeys.length > 0 && matchedKeys.length <= 200) {
    var mget = await mgetValues(matchedKeys);
    if (mget.ok) sizes = mget.values;
  }

  var results = matchedPaths.map(function (p, idx) {
    return {
      name: p,
      size: (sizes && sizes[idx] != null) ? dos.utf8len(sizes[idx]) : 0,
      timestamp: ''
    };
  });

  return { success: true, results: results };
}

async function fileRename(drive, cwd, name, dest, session, dos) {
  if (drive.readOnly) return { success: false, error: 'drive is read-only: ' + drive.name };

  var ns = getNamespace(drive);
  var srcCanonical  = dos.resolveName(cwd, dos.normName(name)).replace(/\/+$/, '');
  var destCanonical = dos.resolveName(cwd, dos.normName(dest)).replace(/\/+$/, '');

  if (!srcCanonical || !destCanonical) return { success: false, error: 'invalid path' };
  var dv = dos.validateName(dos.baseName(destCanonical));
  if (!dv.ok) return { success: false, error: 'invalid destination: ' + dv.reason };

  var destParsed = parseGatedPath(destCanonical);
  if (destParsed.error) return { success: false, error: destParsed.error };

  var destSlash = destCanonical.lastIndexOf('/');
  if (destSlash > 0) {
    var destParent = destCanonical.substring(0, destSlash);
    if (!(await dirExists(drive, destParent))) {
      return { success: false, error: 'parent directory not found' };
    }
  }

  var srcIsFile = (await fileExists(drive, '/', srcCanonical, dos)).exists;
  var srcIsDir  = !srcIsFile && (await dirExists(drive, srcCanonical));

  if (srcIsDir) {
    if (destCanonical === srcCanonical || destCanonical.indexOf(srcCanonical + '/') === 0) {
      return { success: false, error: 'cannot move a directory into itself' };
    }
    if ((await dirExists(drive, destCanonical)) || (await fileExists(drive, '/', destCanonical, dos)).exists) {
      return { success: false, error: 'destination already exists' };
    }

    var destMarker = toDirMarkerKey(ns, destCanonical);
    if (destMarker.error) return { success: false, error: destMarker.error };

    var srcParsed = parseGatedPath(srcCanonical);
    var prefixDir = escapeRedisGlob(ns + ':_dir:' + srcCanonical);
    var prefixFiles = srcParsed.rest
      ? (escapeRedisGlob(ns + ':' + srcParsed.gate + ':' + srcParsed.rest) + '/*')
      : (escapeRedisGlob(ns + ':' + srcParsed.gate) + ':*');

    var [dScan, fScan] = await Promise.all([
      scanKeys(prefixDir + '*'),
      scanKeys(prefixFiles)
    ]);
    if (!dScan.ok) return { success: false, error: dScan.error };
    if (!fScan.ok) return { success: false, error: fScan.error };

    var filePairs = [];
    for (var fi = 0; fi < fScan.keys.length; fi++) {
      var oldPath = keyToCanonicalPath(ns, fScan.keys[fi]);
      if (!oldPath) continue;
      if (oldPath !== srcCanonical && oldPath.indexOf(srcCanonical + '/') !== 0) continue;
      if (dos.isWriteProtected(oldPath)) {
        return { success: false, error: 'file is write-protected: ' + oldPath };
      }
      var newPath = destCanonical + oldPath.substring(srcCanonical.length);
      var newMapped = toFileKey(ns, newPath);
      if (newMapped.error) return { success: false, error: newMapped.error };
      filePairs.push({ oldKey: fScan.keys[fi], newKey: newMapped.key });
    }

    for (var pi = 0; pi < filePairs.length; pi++) {
      var rn = await cmd(['RENAME', filePairs[pi].oldKey, filePairs[pi].newKey]);
      if (!rn.ok) return { success: false, error: rn.error };
    }

    for (var di = 0; di < dScan.keys.length; di++) {
      var oldDir = dScan.keys[di].substring((ns + ':_dir:').length);
      if (oldDir !== srcCanonical && oldDir.indexOf(srcCanonical + '/') !== 0) continue;
      var newDir = destCanonical + oldDir.substring(srcCanonical.length);
      await cmd(['RENAME', dScan.keys[di], ns + ':_dir:' + newDir]);
    }

    await cmd(['SET', destMarker.key, dos.timestamp()]);

    var curCwd = dos.getDriveCwd(drive.name).replace(/^\/+|\/+$/g, '');
    if (curCwd === srcCanonical || curCwd.indexOf(srcCanonical + '/') === 0) {
      dos.setDriveCwd(drive.name, '/' + destCanonical + curCwd.substring(srcCanonical.length) + '/');
    }
    return { success: true, result: 'renamed' };
  }

  if (!srcIsFile) return { success: false, error: 'file not found' };
  if (dos.isWriteProtected(srcCanonical)) return { success: false, error: 'file is write-protected' };

  var srcMapped = toFileKey(ns, srcCanonical);
  if (srcMapped.error) return { success: false, error: srcMapped.error };
  var dstMapped = toFileKey(ns, destCanonical);
  if (dstMapped.error) return { success: false, error: dstMapped.error };

  if ((await fileExists(drive, '/', destCanonical, dos)).exists || (await dirExists(drive, destCanonical))) {
    return { success: false, error: 'destination already exists' };
  }

  var renRes = await cmd(['RENAME', srcMapped.key, dstMapped.key]);
  if (!renRes.ok) return { success: false, error: renRes.error };
  return { success: true, result: 'renamed' };
}

async function dirList(drive, cwd, pattern, switches, session, dos) {
  var showHidden = (switches || '').indexOf('a') >= 0;
  var dir = (cwd || '/').replace(/^\//, '').replace(/\/$/, '');
  var entries;
  try {
    entries = await getDirEntries(drive, dir, dos, { includeSizes: true });
  } catch (err) {
    return { success: false, error: err.message };
  }

  var lines = [];
  lines.push('Directory of ' + drive.name + ':' + (cwd || '/') + '\n\n');

  for (var i = 0; i < entries.subdirs.length; i++) {
    var d = entries.subdirs[i];
    if (!showHidden && dos.isHidden(d)) continue;
    if (pattern && !dos.matchPattern(d, pattern)) continue;
    lines.push('  <DIR>  ' + d + '\n');
  }

  var shownFiles = 0;
  for (var j = 0; j < entries.files.length; j++) {
    var e = entries.files[j];
    if (!showHidden && dos.isHidden(e.name)) continue;
    var nb = dos.baseName(e.name);
    if (pattern && !dos.matchPattern(nb, pattern)) continue;
    shownFiles++;
    lines.push('  ' + (e.timestamp || '').padEnd(14) + '  ' + String(e.size).padStart(8) + '  ' + e.name + '\n');
  }

  lines.push('\n' + shownFiles + ' file(s)\n');
  return { success: true, listing: lines.join('') };
}

async function formatDrive(drive) {
  if (drive.readOnly) throw new Error('drive is read-only: ' + drive.name);
  var ns = getNamespace(drive);
  var scan = await scanKeys(escapeRedisGlob(ns) + ':*');
  if (!scan.ok) throw new Error(scan.error);

  var erased = 0;
  for (var i = 0; i < scan.keys.length; i += 100) {
    var chunk = scan.keys.slice(i, i + 100);
    var res = await cmd(['DEL'].concat(chunk));
    if (!res.ok) throw new Error(res.error);
    erased += Number(res.result) || 0;
  }
  return { name: drive.name, erased: erased };
}

async function exportDrive(drive, dos) {
  var ns = getNamespace(drive);
  var scan = await scanKeys(escapeRedisGlob(ns) + ':*');
  if (!scan.ok) return { success: false, error: scan.error };

  var entries = [];
  var fileKeys = [];
  var fileMeta = [];

  for (var i = 0; i < scan.keys.length; i++) {
    var k = scan.keys[i];
    if (k.indexOf(ns + ':_dir:') === 0) {
      var dName = k.substring((ns + ':_dir:').length);
      if (dName) {
        entries.push({
          name: dName,
          type: 'directory',
          content: '',
          size: 0,
          timestamp: dos.timestamp(),
          owner: 'upstash',
          session: 'upstash',
          readOnly: false
        });
      }
      continue;
    }

    var fPath = keyToCanonicalPath(ns, k);
    if (!fPath) continue;
    fileKeys.push(k);
    fileMeta.push(fPath);
  }

  if (fileKeys.length > 0) {
    var mget = await mgetValues(fileKeys);
    if (!mget.ok) return { success: false, error: mget.error };

    for (var j = 0; j < fileMeta.length; j++) {
      var content = mget.values[j] == null ? '' : String(mget.values[j]);
      entries.push({
        name: fileMeta[j],
        type: 'file',
        content: content,
        size: dos.utf8len(content),
        timestamp: dos.timestamp(),
        owner: 'upstash',
        session: 'upstash',
        readOnly: fileMeta[j].endsWith('!')
      });
    }
  }

  entries.sort(function (a, b) { return a.name < b.name ? -1 : 1; });

  var archive = {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    drive: drive.name,
    created: new Date().toISOString(),
    entries: entries
  };

  return { success: true, json: JSON.stringify(archive, null, 2) };
}

async function importDriveData(drive, dirs, files, session, replace, dos) {
  if (drive.readOnly) return { success: false, error: 'drive is read-only: ' + drive.name };

  if (replace) {
    await formatDrive(drive);
  }

  var importedCount = 0;
  var errors = 0;

  for (var di = 0; di < dirs.length; di++) {
    var dRes = await dirMake(drive, '/', dirs[di], session || 'console', dos);
    if (!dRes.success && dRes.error !== 'directory already exists') {
      console.warn('  Import warning for <' + dirs[di] + '>: ' + dRes.error);
      errors++;
    } else {
      importedCount++;
    }
  }

  for (var fi = 0; fi < files.length; fi++) {
    var f = files[fi];
    var fRes = await fileSave(drive, '/', f.name, f.content, f.session, f.owner, f.timestamp, dos);
    if (!fRes.success) {
      console.warn('  Import warning for ' + f.name + ': ' + fRes.error);
      errors++;
    } else {
      importedCount++;
    }
  }

  return {
    success: true,
    result: 'Imported ' + importedCount + ' items into ' + drive.name +
      ' (' + (replace ? 'replace' : 'merge') + (errors ? ', ' + errors + ' skipped' : '') + ')'
  };
}

async function getDebugInfo(drive, dos) {
  var ns = getNamespace(drive);
  var scan = await scanKeys(escapeRedisGlob(ns) + ':*');
  if (!scan.ok) throw new Error(scan.error);

  var dirTokens = [];
  var fileKeys = [];
  var filePaths = [];

  for (var i = 0; i < scan.keys.length; i++) {
    var k = scan.keys[i];
    if (k.indexOf(ns + ':_dir:') === 0) {
      dirTokens.push({ key: '<' + k.substring((ns + ':_dir:').length) + '>', val: '' });
      continue;
    }
    var p = keyToCanonicalPath(ns, k);
    if (p) {
      fileKeys.push(k);
      filePaths.push(p);
    }
  }

  var fileEntries = [];
  var totalSize = 0;
  if (fileKeys.length > 0) {
    var mget = await mgetValues(fileKeys);
    var vals = mget.ok ? mget.values : [];
    for (var j = 0; j < filePaths.length; j++) {
      var v = vals[j] == null ? '' : String(vals[j]);
      totalSize += dos.utf8len(v);
      fileEntries.push({ key: filePaths[j], val: v });
    }
  }

  return {
    driveName: drive.name,
    type: 'upstash',
    source: drive.source || ('upstash:' + ns),
    readOnly: !!drive.readOnly,
    owner: drive.owner || 'system',
    created: drive.created || 'unknown',
    stats: { fileCount: fileEntries.length, totalSize: totalSize },
    storageSize: scan.keys.length,
    dirTokens: dirTokens,
    fileEntries: fileEntries,
    manifestEntries: []
  };
}

module.exports = {
  isConfigured: isConfigured,
  cmd: cmd,
  scanKeys: scanKeys,
  mgetValues: mgetValues,
  getNamespace: getNamespace,
  parseGatedPath: parseGatedPath,
  toFileKey: toFileKey,
  fileSave: fileSave,
  fileLoad: fileLoad,
  fileDelete: fileDelete,
  fileExists: fileExists,
  fileRename: fileRename,
  fileList: fileList,
  fileSearch: fileSearch,
  dirExists: dirExists,
  dirMake: dirMake,
  dirChange: dirChange,
  dirRemove: dirRemove,
  dirList: dirList,
  getDirEntries: getDirEntries,
  formatDrive: formatDrive,
  exportDrive: exportDrive,
  importDriveData: importDriveData,
  getDebugInfo: getDebugInfo
};
