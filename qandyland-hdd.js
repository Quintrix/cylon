'use strict';

//
// ──── Qandyland HDD – Virtual Drive Driver ──────────────────────────────────
//
// Stores directory & file metadata in <QANDY_HDD_DIR>/<name>.json while
// reading/writing individual UTF-8 text files and directories on disk under
// <QANDY_HDD_DIR>/<dataDir>/ using lowercase `hdd-` prefixed OS names.
//
// Case-preserving & case-collision safe:
//   - <drive>.json preserves exact case for directory listings & lookups.
//   - Saving/creating a path that differs only by case from an existing
//     entry fails with "file exists".
//

var fs   = require('fs');
var path = require('path');
var os   = require('os');

var ARCHIVE_FORMAT  = 'qandy-ramdrive';
var ARCHIVE_VERSION = 2;
var MAX_HDD_QUOTA   = 256 * 1024 * 1024; // 256 MB default ceiling

var writeQueues  = new Map(); // driveName -> Promise chain
var flushTimers  = new Map(); // driveName -> Timeout
var dirtyDrives  = new Set(); // driveName set awaiting .json flush

// ── Environment & Path Helpers ────────────────────────────────────────────────

function getHddBaseDir() {
  var raw = (process.env.QANDY_HDD_DIR || '').trim();
  if (!raw) {
    raw = path.join(process.cwd(), 'qandydrives');
  } else if (raw === '~') {
    raw = os.homedir();
  } else if (raw.indexOf('~/') === 0 || raw.indexOf('~\\') === 0) {
    raw = path.join(os.homedir(), raw.slice(2));
  }
  return path.resolve(raw);
}

function ensureBaseDir() {
  var dir = getHddBaseDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function normalizePartitionSlug(rawName, dos) {
  var clean = String(rawName == null ? '' : rawName).trim().replace(/:$/, '').replace(/\.json$/i, '');
  if (!clean || !dos.DRIVE_RE.test(clean) || dos.RESERVED_NAMES.indexOf(clean.toLowerCase()) >= 0) {
    return null;
  }
  return clean;
}

function resolvePartitionPaths(rawName, dos) {
  var slug = normalizePartitionSlug(rawName, dos);
  if (!slug) return null;
  var baseDir = getHddBaseDir();
  var jsonFile = path.join(baseDir, slug + '.json');
  var dataDir  = path.join(baseDir, slug);
  // Extra path traversal guard
  if (path.dirname(jsonFile) !== baseDir || path.dirname(dataDir) !== baseDir) return null;
  return {
    slug:     slug,
    baseDir:  baseDir,
    jsonFile: jsonFile,
    dataDir:  dataDir
  };
}

function resolveDataDirFromHeader(baseDir, header, slug) {
  var rel = (header && header.dataDir) ? String(header.dataDir).trim() : slug;
  var resolved = path.resolve(baseDir, rel);
  if (resolved !== baseDir && !resolved.startsWith(baseDir + path.sep)) {
    throw new Error('invalid hdd dataDir in ' + slug + '.json');
  }
  return resolved;
}

// Convert a single Cylon path segment -> Windows/POSIX-safe lowercase `hdd-<seg>`
function toOsSegment(seg) {
  var lower = String(seg).toLowerCase();
  // Escape '%' first, then ':', and trailing '.' or ' ' (Windows strips trailing dots/spaces)
  var safe = lower.replace(/%/g, '%25').replace(/:/g, '%3a');
  if (safe.length > 0) {
    var last = safe.charAt(safe.length - 1);
    if (last === '.' || last === ' ') {
      safe = safe.slice(0, -1) + (last === '.' ? '%2e' : '%20');
    }
  }
  return 'hdd-' + safe;
}

function canonicalToDiskPath(drive, canonical) {
  var clean = String(canonical == null ? '' : canonical).replace(/^\/+|\/+$/g, '');
  if (!clean) return drive.hddDataDir;
  var segs = clean.split('/').map(toOsSegment);
  var full = path.join.apply(path, [drive.hddDataDir].concat(segs));
  if (full !== drive.hddDataDir && !full.startsWith(drive.hddDataDir + path.sep)) {
    throw new Error('invalid hdd path');
  }
  return full;
}

// ── Serialized Write Queue & Atomic .json Manifest Persistence ────────────────

function enqueueDriveOp(driveName, fn) {
  var prev = writeQueues.get(driveName) || Promise.resolve();
  var next = prev.then(fn, fn);
  writeQueues.set(driveName, next);
  var cleanup = function () {
    if (writeQueues.get(driveName) === next) {
      writeQueues.delete(driveName);
    }
  };
  next.then(cleanup, cleanup);
  return next;
}

function buildManifestPayload(drive) {
  var entries = [];
  drive.manifestMap.forEach(function (e, key) {
    if (key === drive.manifestKey) return;
    var isDir = key.charAt(0) === '<';
    var pathName = isDir ? key.substring(1, key.length - 1) : key;
    entries.push({
      name:      pathName,
      type:      isDir ? 'directory' : 'file',
      size:      isDir ? 0 : (e.size || 0),
      timestamp: e.timestamp || '',
      owner:     e.owner || 'console',
      session:   e.session || 'console',
      readOnly:  !isDir && pathName.endsWith('!')
    });
  });

  entries.sort(function (a, b) { return a.name < b.name ? -1 : 1; });

  return JSON.stringify({
    format:  ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    type:    'hdd',
    drive:   drive.hddSlug || drive.name,
    dataDir: drive.hddDataDirName || (drive.hddSlug || drive.name),
    quota:   drive.quota,
    created: drive.createdIso || new Date().toISOString(),
    entries: entries
  }, null, 2);
}

async function writeJsonAtomic(filePath, jsonText) {
  var tmpPath = filePath + '.tmp.' + process.pid + '.' + Date.now();
  await fs.promises.writeFile(tmpPath, jsonText, 'utf8');
  await fs.promises.rename(tmpPath, filePath);
}

function writeJsonAtomicSync(filePath, jsonText) {
  var tmpPath = filePath + '.tmp.' + process.pid + '.' + Date.now();
  fs.writeFileSync(tmpPath, jsonText, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function scheduleManifestFlush(drive) {
  if (!drive || !drive.hddFile || drive.readOnly) return;
  dirtyDrives.add(drive.name);
  if (flushTimers.has(drive.name)) {
    clearTimeout(flushTimers.get(drive.name));
  }
  var timer = setTimeout(function () {
    flushTimers.delete(drive.name);
    flushDrive(drive);
  }, 100);
  if (timer.unref) timer.unref();
  flushTimers.set(drive.name, timer);
}

async function flushDrive(drive) {
  if (!drive || !drive.hddFile) return;
  if (flushTimers.has(drive.name)) {
    clearTimeout(flushTimers.get(drive.name));
    flushTimers.delete(drive.name);
  }
  if (!dirtyDrives.has(drive.name)) return;
  dirtyDrives.delete(drive.name);

  await enqueueDriveOp(drive.name, async function () {
    var json = buildManifestPayload(drive);
    await writeJsonAtomic(drive.hddFile, json);
  });
}

function flushDriveSync(drive) {
  if (!drive || !drive.hddFile) return;
  if (flushTimers.has(drive.name)) {
    clearTimeout(flushTimers.get(drive.name));
    flushTimers.delete(drive.name);
  }
  if (!dirtyDrives.has(drive.name)) return;
  dirtyDrives.delete(drive.name);
  writeJsonAtomicSync(drive.hddFile, buildManifestPayload(drive));
}

async function flushAll(drivesMap) {
  var tasks = [];
  Object.keys(drivesMap || {}).forEach(function (dn) {
    var d = drivesMap[dn];
    if (d && d.type === 'hdd') {
      tasks.push(flushDrive(d));
    }
  });
  await Promise.allSettled(tasks);
}

// ── Index Helpers & Expiration ────────────────────────────────────────────────

function _expireEntry(drive, canonical, existing, dos) {
  if (!drive || !existing) return;
  drive.manifestMap.delete(canonical);
  if (drive.lowerMap) drive.lowerMap.delete(canonical.toLowerCase());
  if (canonical.charAt(0) !== '<') {
    drive.fileCount = Math.max(0, drive.fileCount - 1);
    drive.totalSize = Math.max(0, drive.totalSize - (existing.size || 0));
    try {
      var diskPath = canonicalToDiskPath(drive, canonical);
      if (fs.existsSync(diskPath)) fs.unlinkSync(diskPath);
    } catch (e) {}
  }
  scheduleManifestFlush(drive);
}

function sweepExpired(drive, dos) {
  if (!drive || drive.type !== 'hdd' || !drive.manifestMap) return;
  var now = dos.timestamp();
  var expired = [];
  drive.manifestMap.forEach(function (e, key) {
    if (dos.isExpiredTimestamp(e.timestamp, now)) {
      expired.push({ key: key, entry: e });
    }
  });
  for (var i = 0; i < expired.length; i++) {
    _expireEntry(drive, expired[i].key, expired[i].entry, dos);
  }
}

function readHeaderFile(jsonFile) {
  var raw = fs.readFileSync(jsonFile, 'utf8');
  var obj = JSON.parse(raw);
  if (!obj || typeof obj !== 'object' || obj.type !== 'hdd') {
    throw new Error('not an hdd partition file (create one with "fdisk -n")');
  }
  if (obj.format && obj.format !== ARCHIVE_FORMAT) {
    throw new Error('unsupported archive format: ' + obj.format);
  }
  return obj;
}

// ── Mount Initialization ──────────────────────────────────────────────────────

function loadHddPartitionForMount(sourceSpec, driveName, options, dos, activeDrives) {
  var paths = resolvePartitionPaths(sourceSpec, dos);
  if (!paths) {
    throw new Error('invalid hdd partition name: ' + sourceSpec);
  }
  if (!fs.existsSync(paths.jsonFile)) {
    throw new Error('hdd partition "' + paths.slug + '" not found in ' + paths.baseDir + ' (run "fdisk -n ' + paths.slug + '" first)');
  }

  // Prevent mounting the same .json file twice simultaneously
  var existingNames = Object.keys(activeDrives || {});
  for (var i = 0; i < existingNames.length; i++) {
    var d = activeDrives[existingNames[i]];
    if (d && d.type === 'hdd' && d.hddFile === paths.jsonFile) {
      throw new Error('hdd partition "' + paths.slug + '" is already mounted as ' + d.name + ':/');
    }
  }

  var header = readHeaderFile(paths.jsonFile);
  var dataDir = resolveDataDirFromHeader(paths.baseDir, header, paths.slug);
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  var quota = options.quota || header.quota || dos.DEFAULT_QUOTA;
  var manifestMap = new Map();
  var lowerMap = new Map();
  var storage = new Map(); // holds '<dirPath>' tokens for directory existence checks
  var fileCount = 0;
  var totalSize = 0;
  var now = dos.timestamp();
  var pruned = false;

  var rawEntries = Array.isArray(header.entries) ? header.entries : [];
  for (var ei = 0; ei < rawEntries.length; ei++) {
    var e = rawEntries[ei];
    if (!e || !e.name) continue;
    var clean = String(e.name).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!clean) continue;

    var isDir = (e.type === 'directory') || clean.charAt(0) === '<';
    clean = clean.replace(/^<|>$/g, '');
    if (!clean) continue;

    if (!isDir && dos.isExpiredTimestamp(e.timestamp, now)) {
      pruned = true;
      continue;
    }

    var lowKey = clean.toLowerCase();
    if (lowerMap.has(lowKey)) {
      pruned = true;
      continue;
    }

    if (isDir) {
      var token = '<' + clean + '>';
      storage.set(token, '');
      manifestMap.set(token, {
        name:      token,
        size:      0,
        timestamp: e.timestamp || now,
        owner:     e.owner || '',
        session:   e.session || ''
      });
      lowerMap.set(lowKey, { name: clean, isDir: true });
    } else {
      var sz = Number(e.size) || 0;
      manifestMap.set(clean, {
        name:      clean,
        size:      sz,
        timestamp: e.timestamp || now,
        owner:     e.owner || 'console',
        session:   e.session || 'console'
      });
      lowerMap.set(lowKey, { name: clean, isDir: false });
      fileCount++;
      totalSize += sz;
    }
  }

  return {
    hddSlug:        paths.slug,
    hddFile:        paths.jsonFile,
    hddDataDir:     dataDir,
    hddDataDirName: path.basename(dataDir),
    quota:          quota,
    createdIso:     header.created || new Date().toISOString(),
    storage:        storage,
    manifestMap:    manifestMap,
    lowerMap:       lowerMap,
    fileCount:      fileCount,
    totalSize:      totalSize,
    needsFlush:     pruned
  };
}

// ── fdisk Partition Manager ───────────────────────────────────────────────────

function fdiskList(dos, activeDrives) {
  var baseDir = ensureBaseDir();
  var files = fs.readdirSync(baseDir).filter(function (f) { return /\.json$/i.test(f); }).sort();
  var rows = [];

  for (var i = 0; i < files.length; i++) {
    var full = path.join(baseDir, files[i]);
    var st;
    try {
      st = fs.statSync(full);
      if (!st.isFile()) continue;
      var header = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (!header || header.type !== 'hdd') continue;

      var entries = Array.isArray(header.entries) ? header.entries : [];
      var fileCount = 0;
      var usedBytes = 0;
      for (var ei = 0; ei < entries.length; ei++) {
        if (entries[ei] && entries[ei].type !== 'directory' && String(entries[ei].name || '').charAt(0) !== '<') {
          fileCount++;
          usedBytes += Number(entries[ei].size) || 0;
        }
      }

      var mountedAs = '(unmounted)';
      Object.keys(activeDrives || {}).forEach(function (dn) {
        var d = activeDrives[dn];
        if (d && d.type === 'hdd' && d.hddFile === full) {
          mountedAs = d.name + ':/' + (d.readOnly ? ' [ro]' : '');
          fileCount = d.fileCount;
          usedBytes = d.totalSize;
        }
      });

      rows.push({
        file:      files[i],
        slug:      files[i].replace(/\.json$/i, ''),
        quota:     Number(header.quota) || dos.DEFAULT_QUOTA,
        used:      usedBytes,
        files:     fileCount,
        mountedAs: mountedAs,
        path:      full
      });
    } catch (e) {}
  }

  return { baseDir: baseDir, partitions: rows };
}

function fdiskNew(nameArg, sizeArg, dos) {
  var paths = resolvePartitionPaths(nameArg, dos);
  if (!paths) {
    throw new Error('invalid partition name: ' + nameArg);
  }
  ensureBaseDir();

  if (fs.existsSync(paths.jsonFile)) {
    throw new Error('partition already exists: ' + paths.slug + '.json');
  }
  if (fs.existsSync(paths.dataDir)) {
    throw new Error('partition data directory already exists: ' + paths.dataDir);
  }

  var quota = sizeArg ? dos.parseSize(sizeArg) : dos.DEFAULT_QUOTA;
  if (quota > MAX_HDD_QUOTA) {
    throw new Error('hdd partition too large (maximum ' + dos.formatSize(MAX_HDD_QUOTA) + ')');
  }

  fs.mkdirSync(paths.dataDir, { recursive: true });
  var header = {
    format:  ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    type:    'hdd',
    drive:   paths.slug,
    dataDir: paths.slug,
    quota:   quota,
    created: new Date().toISOString(),
    entries: []
  };
  writeJsonAtomicSync(paths.jsonFile, JSON.stringify(header, null, 2));

  return {
    slug:     paths.slug,
    jsonFile: paths.jsonFile,
    dataDir:  paths.dataDir,
    quota:    quota
  };
}

function fdiskDelete(nameArg, dos, activeDrives, confirmed) {
  var paths = resolvePartitionPaths(nameArg, dos);
  if (!paths) {
    throw new Error('invalid partition name: ' + nameArg);
  }
  if (!fs.existsSync(paths.jsonFile)) {
    throw new Error('partition not found: ' + paths.slug + '.json');
  }

  var header = readHeaderFile(paths.jsonFile);
  var dataDir = resolveDataDirFromHeader(paths.baseDir, header, paths.slug);

  var mountedDrive = null;
  Object.keys(activeDrives || {}).forEach(function (dn) {
    var d = activeDrives[dn];
    if (d && d.type === 'hdd' && d.hddFile === paths.jsonFile) {
      mountedDrive = d.name;
    }
  });
  if (mountedDrive) {
    throw new Error('partition is currently mounted as ' + mountedDrive + ':/ (unmount it first)');
  }

  if (!confirmed) {
    return {
      needsConfirm: true,
      slug: paths.slug,
      jsonFile: paths.jsonFile,
      dataDir: dataDir
    };
  }

  fs.unlinkSync(paths.jsonFile);
  if (fs.existsSync(dataDir)) {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  return {
    needsConfirm: false,
    slug: paths.slug,
    jsonFile: paths.jsonFile,
    dataDir: dataDir
  };
}

async function fdiskResize(nameArg, sizeArg, dos, activeDrives) {
  var paths = resolvePartitionPaths(nameArg, dos);
  if (!paths) {
    throw new Error('invalid partition name: ' + nameArg);
  }
  if (!sizeArg) {
    throw new Error('size required (e.g. 64M, 512K)');
  }
  if (!fs.existsSync(paths.jsonFile)) {
    throw new Error('partition not found: ' + paths.slug + '.json');
  }

  var newQuota = dos.parseSize(sizeArg);
  if (newQuota > MAX_HDD_QUOTA) {
    throw new Error('hdd partition too large (maximum ' + dos.formatSize(MAX_HDD_QUOTA) + ')');
  }

  var mountedDriveObj = null;
  Object.keys(activeDrives || {}).forEach(function (dn) {
    var d = activeDrives[dn];
    if (d && d.type === 'hdd' && d.hddFile === paths.jsonFile) {
      mountedDriveObj = d;
    }
  });

  if (mountedDriveObj) {
    if (mountedDriveObj.readOnly) {
      throw new Error('cannot resize while mounted read-only as ' + mountedDriveObj.name + ':/');
    }
    if (newQuota < mountedDriveObj.totalSize) {
      throw new Error('cannot shrink below current used size (' + dos.formatSize(mountedDriveObj.totalSize) + ')');
    }
    mountedDriveObj.quota = newQuota;
    dirtyDrives.add(mountedDriveObj.name);
    await flushDrive(mountedDriveObj);
    return { slug: paths.slug, quota: newQuota, mountedAs: mountedDriveObj.name };
  }

  var header = readHeaderFile(paths.jsonFile);
  var usedBytes = 0;
  var entries = Array.isArray(header.entries) ? header.entries : [];
  for (var i = 0; i < entries.length; i++) {
    if (entries[i] && entries[i].type !== 'directory' && String(entries[i].name || '').charAt(0) !== '<') {
      usedBytes += Number(entries[i].size) || 0;
    }
  }
  if (newQuota < usedBytes) {
    throw new Error('cannot shrink below current used size (' + dos.formatSize(usedBytes) + ')');
  }
  header.quota = newQuota;
  await writeJsonAtomic(paths.jsonFile, JSON.stringify(header, null, 2));
  return { slug: paths.slug, quota: newQuota, mountedAs: null };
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

  var existing = drive.manifestMap.get(canonical);
  if (existing && dos.isExpiredTimestamp(existing.timestamp)) {
    _expireEntry(drive, canonical, existing, dos);
    existing = null;
  }

  // Case-insensitive collision guard against files & directories of different case
  var lowKey = canonical.toLowerCase();
  var lowEntry = drive.lowerMap.get(lowKey);
  if (lowEntry) {
    if (lowEntry.isDir) {
      return { success: false, exists: true, error: 'file exists' };
    }
    if (lowEntry.name !== canonical) {
      return { success: false, exists: true, error: 'file exists' };
    }
  }

  if (options.createOnly && existing) {
    return { success: false, exists: true, error: 'file already exists' };
  }
  if (existing && dos.isWriteProtected(existing.name)) {
    return { success: false, error: 'file is write-protected' };
  }

  // Check parent directory exists if nested
  var slash = canonical.lastIndexOf('/');
  if (slash > 0) {
    var parentDir = canonical.substring(0, slash);
    if (!drive.storage.has('<' + parentDir + '>')) {
      return { success: false, error: 'parent directory not found' };
    }
  }

  var str  = String(content == null ? '' : content);
  var size = dos.utf8len(str);
  if (size > dos.MAX_FILE_BYTES) {
    return { success: false, error: 'file too large (max ' + dos.formatBytes(dos.MAX_FILE_BYTES) + ')' };
  }
  if (!existing && drive.fileCount >= dos.MAX_DRIVE_FILES) {
    return { success: false, error: 'drive full' };
  }

  var oldSize = existing ? existing.size : 0;
  var limit = drive.quota || dos.DEFAULT_QUOTA;
  if (drive.totalSize - oldSize + size > limit) {
    return { success: false, error: 'drive full: ' + dos.formatSize(limit) + ' limit exceeded' };
  }

  var ts = customTs || dos.timestamp();
  var entryObj = {
    name:      canonical,
    size:      size,
    timestamp: ts,
    owner:     owner || session || 'console',
    session:   session || 'console'
  };

  // Reserve synchronously in memory BEFORE awaiting disk I/O (keeps createOnly atomic)
  drive.manifestMap.set(canonical, entryObj);
  drive.lowerMap.set(lowKey, { name: canonical, isDir: false });
  if (!existing) drive.fileCount++;
  drive.totalSize += (size - oldSize);

  var diskPath = canonicalToDiskPath(drive, canonical);
  try {
    await enqueueDriveOp(drive.name, async function () {
      var parentDisk = path.dirname(diskPath);
      if (!fs.existsSync(parentDisk)) {
        await fs.promises.mkdir(parentDisk, { recursive: true });
      }
      await fs.promises.writeFile(diskPath, str, 'utf8');
    });
  } catch (err) {
    // Roll back reservation on disk error
    if (existing) {
      drive.manifestMap.set(canonical, existing);
      drive.totalSize -= (size - oldSize);
    } else {
      drive.manifestMap.delete(canonical);
      drive.lowerMap.delete(lowKey);
      drive.fileCount = Math.max(0, drive.fileCount - 1);
      drive.totalSize = Math.max(0, drive.totalSize - size);
    }
    return { success: false, error: err.message };
  }

  scheduleManifestFlush(drive);
  return { success: true, result: true };
}

async function fileLoad(drive, cwd, name, session, dos) {
  var fname = dos.normName(name);
  if (!fname) return { success: false, error: 'invalid filename' };
  var canonical = dos.resolveName(cwd, fname);
  if (!canonical) return { success: false, error: 'invalid filename' };

  var existing = drive.manifestMap.get(canonical);
  if (!existing) return { success: false, error: 'file not found' };

  if (dos.isExpiredTimestamp(existing.timestamp)) {
    _expireEntry(drive, canonical, existing, dos);
    return { success: false, error: 'file not found' };
  }

  var diskPath = canonicalToDiskPath(drive, canonical);
  try {
    var content = await fs.promises.readFile(diskPath, 'utf8');
    return { success: true, content: content };
  } catch (err) {
    return { success: false, error: 'file not found' };
  }
}

async function fileDelete(drive, cwd, name, session, dos) {
  if (drive.readOnly) return { success: false, error: 'drive is read-only: ' + drive.name };

  var fname = dos.normName(name);
  if (!fname) return { success: false, error: 'invalid filename' };
  var canonical = dos.resolveName(cwd, fname);
  if (!canonical) return { success: false, error: 'invalid filename' };

  var existing = drive.manifestMap.get(canonical);
  if (!existing) return { success: false, error: 'file not found' };
  if (dos.isWriteProtected(existing.name)) return { success: false, error: 'file is write-protected' };

  drive.manifestMap.delete(canonical);
  drive.lowerMap.delete(canonical.toLowerCase());
  drive.fileCount = Math.max(0, drive.fileCount - 1);
  drive.totalSize = Math.max(0, drive.totalSize - (existing.size || 0));

  var diskPath = canonicalToDiskPath(drive, canonical);
  await enqueueDriveOp(drive.name, async function () {
    try {
      await fs.promises.unlink(diskPath);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  });

  scheduleManifestFlush(drive);
  return { success: true, result: 'deleted' };
}

async function fileExists(drive, cwd, name, dos) {
  var fname = dos.normName(name);
  if (!fname) return { success: true, exists: false };
  var canonical = dos.resolveName(cwd, fname);
  if (!canonical) return { success: false, error: 'invalid filename' };

  var existing = drive.manifestMap.get(canonical);
  if (!existing) return { success: true, exists: false, path: canonical };

  if (dos.isExpiredTimestamp(existing.timestamp)) {
    _expireEntry(drive, canonical, existing, dos);
    return { success: true, exists: false, path: canonical };
  }
  return { success: true, exists: true, path: canonical };
}

async function fileSearch(drive, pattern, dos) {
  var results = [];
  var now = dos.timestamp();
  var expired = [];

  drive.manifestMap.forEach(function (e) {
    if (e.name.charAt(0) === '<') return;
    if (dos.isExpiredTimestamp(e.timestamp, now)) {
      expired.push(e);
      return;
    }
    var base = dos.baseName(e.name);
    if (dos.matchPattern(base, pattern) || dos.matchPattern(e.name, pattern)) {
      results.push({ name: e.name, size: e.size, timestamp: e.timestamp });
    }
  });

  for (var i = 0; i < expired.length; i++) {
    _expireEntry(drive, expired[i].name, expired[i], dos);
  }
  return { success: true, results: results };
}

async function fileList(drive, cwd, pattern, session, dos) {
  var dir = (cwd || '/').replace(/^\//, '').replace(/\/$/, '');
  var names = [];
  var now = dos.timestamp();
  var expired = [];

  drive.manifestMap.forEach(function (e) {
    if (!e || !e.name || e.name.charAt(0) === '<') return;
    var slash = e.name.lastIndexOf('/');
    var fileDir = slash >= 0 ? e.name.substring(0, slash) : '';
    if (fileDir !== dir) return;

    if (dos.isExpiredTimestamp(e.timestamp, now)) {
      expired.push(e);
      return;
    }

    var nb = dos.baseName(e.name);
    if (pattern && !dos.matchPattern(nb, pattern)) return;
    names.push(nb);
  });

  for (var i = 0; i < expired.length; i++) {
    _expireEntry(drive, expired[i].name, expired[i], dos);
  }
  return { success: true, listing: names.join(' ') };
}

async function dirExists(drive, dirPath) {
  if (!dirPath) return true;
  var clean = String(dirPath).replace(/^\/+|\/+$/g, '');
  if (!clean) return true;
  return drive.storage.has('<' + clean + '>');
}

async function dirMake(drive, cwd, name, session, dos) {
  if (drive.readOnly) return { success: false, error: 'drive is read-only: ' + drive.name };

  var dirName = dos.normName(name);
  if (!dirName) return { success: false, error: 'invalid directory name' };
  var fv = dos.validateName(dos.baseName(dirName));
  if (!fv.ok) return { success: false, error: fv.reason };

  var canonical = dos.resolveName(cwd, dirName).replace(/\/+$/, '');
  if (!canonical) return { success: false, error: 'invalid directory name' };
  var dirToken = '<' + canonical + '>';

  if (drive.storage.has(dirToken) || drive.manifestMap.has(canonical)) {
    return { success: false, error: 'directory already exists' };
  }
  var lowEntry = drive.lowerMap.get(canonical.toLowerCase());
  if (lowEntry) {
    return { success: false, error: lowEntry.isDir ? 'directory already exists' : 'file exists' };
  }

  var slashIdx = canonical.lastIndexOf('/');
  if (slashIdx > 0) {
    var parent = canonical.substring(0, slashIdx);
    if (!drive.storage.has('<' + parent + '>')) {
      return { success: false, error: 'parent directory not found' };
    }
  }

  var ts = dos.timestamp();
  drive.storage.set(dirToken, '');
  drive.manifestMap.set(dirToken, {
    name:      dirToken,
    size:      0,
    timestamp: ts,
    owner:     '',
    session:   session || ''
  });
  drive.lowerMap.set(canonical.toLowerCase(), { name: canonical, isDir: true });

  var diskDir = canonicalToDiskPath(drive, canonical);
  await enqueueDriveOp(drive.name, async function () {
    await fs.promises.mkdir(diskDir, { recursive: true });
  });

  scheduleManifestFlush(drive);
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
  if (!drive.storage.has('<' + canonical + '>')) {
    return { success: false, error: 'directory not found' };
  }

  var newCwdPath = '/' + canonical + '/';
  return { success: true, cwd: newCwdPath, result: drive.name + ':' + newCwdPath };
}

async function dirRemove(drive, cwd, name, session, dos) {
  if (drive.readOnly) return { success: false, error: 'drive is read-only: ' + drive.name };

  var dirName = dos.normName(name);
  if (!dirName) return { success: false, error: 'invalid directory name' };

  var canonical = dos.resolveName(cwd, dirName).replace(/\/+$/, '');
  if (!canonical) return { success: false, error: 'cannot remove root directory' };

  var dirToken = '<' + canonical + '>';
  if (!drive.storage.has(dirToken)) {
    return { success: false, error: 'directory not found' };
  }

  var prefix = canonical + '/';
  var notEmpty = false;
  drive.manifestMap.forEach(function (e, k) {
    if (notEmpty || k === dirToken) return;
    if (k.charAt(0) === '<') {
      var inner = k.substring(1, k.length - 1);
      if (inner.indexOf(prefix) === 0) notEmpty = true;
    } else if (k.indexOf(prefix) === 0) {
      notEmpty = true;
    }
  });
  if (notEmpty) return { success: false, error: 'directory not empty' };

  drive.storage.delete(dirToken);
  drive.manifestMap.delete(dirToken);
  drive.lowerMap.delete(canonical.toLowerCase());

  var diskDir = canonicalToDiskPath(drive, canonical);
  await enqueueDriveOp(drive.name, async function () {
    try {
      await fs.promises.rm(diskDir, { recursive: true, force: true });
    } catch (e) {}
  });

  scheduleManifestFlush(drive);
  return { success: true, result: 'done' };
}

async function dirList(drive, cwd, pattern, switches, session, dos) {
  var showHidden = (switches || '').indexOf('a') >= 0;
  var dir = (cwd || '/').replace(/^\//, '').replace(/\/$/, '');
  var lines = [];
  var now = dos.timestamp();
  var expired = [];

  lines.push('Directory of ' + drive.name + ':' + (cwd || '/') + '\n\n');

  var dirPrefix = dir ? (dir + '/') : '';
  drive.storage.forEach(function (val, k) {
    if (k.charAt(0) !== '<') return;
    var inner = k.substring(1, k.length - 1);
    if (inner.indexOf(dirPrefix) !== 0) return;
    var rel = inner.substring(dirPrefix.length);
    if (!rel || rel.indexOf('/') >= 0) return;
    if (!showHidden && dos.isHidden(rel)) return;
    if (pattern && !dos.matchPattern(rel, pattern)) return;
    lines.push('  <DIR>  ' + rel + '\n');
  });

  var entries = [];
  drive.manifestMap.forEach(function (e) {
    if (!e || !e.name || e.name.charAt(0) === '<') return;
    if (dos.isExpiredTimestamp(e.timestamp, now)) {
      expired.push(e);
      return;
    }
    if (!showHidden && dos.isHidden(e.name)) return;
    var slash = e.name.lastIndexOf('/');
    var fileDir = slash >= 0 ? e.name.substring(0, slash) : '';
    if (fileDir === dir) entries.push(e);
  });

  for (var i = 0; i < expired.length; i++) {
    _expireEntry(drive, expired[i].name, expired[i], dos);
  }

  for (var j = 0; j < entries.length; j++) {
    var e = entries[j];
    var nb = dos.baseName(e.name);
    if (pattern && !dos.matchPattern(nb, pattern)) continue;
    lines.push('  ' + (e.timestamp || '') + '  ' + String(e.size).padStart(8) + '  ' + e.name + '\n');
  }

  lines.push('\n' + entries.length + ' file(s)\n');
  return { success: true, listing: lines.join('') };
}

async function getDirEntries(drive, dirPath, dos) {
  var cleanDir = String(dirPath == null ? '' : dirPath).replace(/^\/+|\/+$/g, '');
  if (cleanDir) {
    if (drive.manifestMap.has(cleanDir) && !drive.storage.has('<' + cleanDir + '>')) {
      throw new Error('not a directory: ' + cleanDir);
    }
    if (!drive.storage.has('<' + cleanDir + '>')) {
      throw new Error('directory not found: ' + cleanDir);
    }
  }

  var now = dos.timestamp();
  var expired = [];
  var subdirs = [];
  var files = [];
  var dirPrefix = cleanDir ? (cleanDir + '/') : '';

  drive.storage.forEach(function (val, k) {
    if (k.charAt(0) !== '<') return;
    var inner = k.substring(1, k.length - 1);
    if (inner.indexOf(dirPrefix) !== 0) return;
    var rel = inner.substring(dirPrefix.length);
    if (!rel || rel.indexOf('/') >= 0) return;
    subdirs.push(rel);
  });

  drive.manifestMap.forEach(function (e) {
    if (!e || !e.name || e.name.charAt(0) === '<') return;
    var slash = e.name.lastIndexOf('/');
    var fileDir = slash >= 0 ? e.name.substring(0, slash) : '';
    if (fileDir !== cleanDir) return;
    if (dos.isExpiredTimestamp(e.timestamp, now)) {
      expired.push(e);
      return;
    }
    files.push(e);
  });

  for (var i = 0; i < expired.length; i++) {
    _expireEntry(drive, expired[i].name, expired[i], dos);
  }

  subdirs.sort();
  files.sort(function (a, b) { return a.name.localeCompare(b.name); });
  return { subdirs: subdirs, files: files };
}

async function fileRename(drive, cwd, name, dest, session, dos) {
  if (drive.readOnly) return { success: false, error: 'drive is read-only: ' + drive.name };

  var srcCanonical  = dos.resolveName(cwd, dos.normName(name)).replace(/\/+$/, '');
  var destCanonical = dos.resolveName(cwd, dos.normName(dest)).replace(/\/+$/, '');

  if (!srcCanonical || !destCanonical) return { success: false, error: 'invalid path' };
  var dv = dos.validateName(dos.baseName(destCanonical));
  if (!dv.ok) return { success: false, error: 'invalid destination: ' + dv.reason };

  var destSlash = destCanonical.lastIndexOf('/');
  if (destSlash > 0) {
    var destParent = destCanonical.substring(0, destSlash);
    if (!drive.storage.has('<' + destParent + '>')) {
      return { success: false, error: 'parent directory not found' };
    }
  }

  var srcDirToken = '<' + srcCanonical + '>';

  // Case A: Directory rename
  if (drive.storage.has(srcDirToken)) {
    if (destCanonical === srcCanonical || destCanonical.indexOf(srcCanonical + '/') === 0) {
      return { success: false, error: 'cannot move a directory into itself' };
    }
    if (drive.storage.has('<' + destCanonical + '>') || drive.manifestMap.has(destCanonical)) {
      return { success: false, error: 'destination already exists' };
    }
    var lowDest = drive.lowerMap.get(destCanonical.toLowerCase());
    if (lowDest && lowDest.name !== srcCanonical) {
      return { success: false, error: 'destination already exists' };
    }

    var prefix = srcCanonical + '/';
    var dirMoves = [{ oldKey: srcDirToken, newKey: '<' + destCanonical + '>', oldPath: srcCanonical, newPath: destCanonical }];
    var fileMoves = [];

    drive.storage.forEach(function (val, k) {
      if (k.charAt(0) !== '<') return;
      var inner = k.substring(1, k.length - 1);
      if (inner.indexOf(prefix) === 0) {
        var newInner = destCanonical + inner.substring(srcCanonical.length);
        dirMoves.push({
          oldKey: k,
          newKey: '<' + newInner + '>',
          oldPath: inner,
          newPath: newInner
        });
      }
    });

    drive.manifestMap.forEach(function (e) {
      if (!e || !e.name || e.name.charAt(0) === '<') return;
      if (e.name.indexOf(prefix) === 0) {
        if (dos.isWriteProtected(e.name)) throw new Error('file is write-protected: ' + e.name);
        fileMoves.push({
          entry:  e,
          oldKey: e.name,
          newKey: destCanonical + e.name.substring(srcCanonical.length)
        });
      }
    });

    var oldDiskDir = canonicalToDiskPath(drive, srcCanonical);
    var newDiskDir = canonicalToDiskPath(drive, destCanonical);
    await enqueueDriveOp(drive.name, async function () {
      if (oldDiskDir !== newDiskDir && fs.existsSync(oldDiskDir)) {
        var parentNew = path.dirname(newDiskDir);
        if (!fs.existsSync(parentNew)) await fs.promises.mkdir(parentNew, { recursive: true });
        await fs.promises.rename(oldDiskDir, newDiskDir);
      }
    });

    for (var i = 0; i < dirMoves.length; i++) {
      var dm = dirMoves[i];
      var dEntry = drive.manifestMap.get(dm.oldKey);
      drive.storage.delete(dm.oldKey);
      drive.storage.set(dm.newKey, '');
      drive.manifestMap.delete(dm.oldKey);
      drive.lowerMap.delete(dm.oldPath.toLowerCase());
      drive.manifestMap.set(dm.newKey, {
        name:      dm.newKey,
        size:      0,
        timestamp: dm.oldKey === srcDirToken ? dos.timestamp() : (dEntry ? dEntry.timestamp : dos.timestamp()),
        owner:     (dEntry && dEntry.owner) || '',
        session:   (dEntry && dEntry.session) || session || ''
      });
      drive.lowerMap.set(dm.newPath.toLowerCase(), { name: dm.newPath, isDir: true });
    }

    for (var j = 0; j < fileMoves.length; j++) {
      var fm = fileMoves[j];
      drive.manifestMap.delete(fm.oldKey);
      drive.lowerMap.delete(fm.oldKey.toLowerCase());
      drive.manifestMap.set(fm.newKey, Object.assign({}, fm.entry, { name: fm.newKey }));
      drive.lowerMap.set(fm.newKey.toLowerCase(), { name: fm.newKey, isDir: false });
    }

    var curCwd = dos.getDriveCwd(drive.name).replace(/^\/+|\/+$/g, '');
    if (curCwd === srcCanonical || curCwd.indexOf(prefix) === 0) {
      dos.setDriveCwd(drive.name, '/' + destCanonical + curCwd.substring(srcCanonical.length) + '/');
    }

    scheduleManifestFlush(drive);
    return { success: true, result: 'renamed' };
  }

  // Case B: Single file rename
  var fv = dos.validateName(dos.baseName(srcCanonical));
  if (!fv.ok) return { success: false, error: fv.reason };

  var existing = drive.manifestMap.get(srcCanonical);
  if (!existing) return { success: false, error: 'file not found' };
  if (dos.isWriteProtected(existing.name)) return { success: false, error: 'file is write-protected' };

  var destConflict = drive.manifestMap.get(destCanonical) || drive.storage.has('<' + destCanonical + '>');
  var lowDestFile = drive.lowerMap.get(destCanonical.toLowerCase());
  if (destConflict || (lowDestFile && lowDestFile.name !== srcCanonical)) {
    return { success: false, error: 'destination already exists' };
  }

  var oldDiskFile = canonicalToDiskPath(drive, srcCanonical);
  var newDiskFile = canonicalToDiskPath(drive, destCanonical);
  await enqueueDriveOp(drive.name, async function () {
    if (oldDiskFile !== newDiskFile) {
      var parentDisk = path.dirname(newDiskFile);
      if (!fs.existsSync(parentDisk)) await fs.promises.mkdir(parentDisk, { recursive: true });
      await fs.promises.rename(oldDiskFile, newDiskFile);
    }
  });

  drive.manifestMap.delete(srcCanonical);
  drive.lowerMap.delete(srcCanonical.toLowerCase());
  drive.manifestMap.set(destCanonical, {
    name:      destCanonical,
    size:      existing.size,
    timestamp: dos.timestamp(),
    owner:     existing.owner || session,
    session:   existing.session || session
  });
  drive.lowerMap.set(destCanonical.toLowerCase(), { name: destCanonical, isDir: false });

  scheduleManifestFlush(drive);
  return { success: true, result: 'renamed' };
}

async function formatDrive(drive, dos) {
  if (drive.readOnly) throw new Error('drive is read-only: ' + drive.name);
  var erased = drive.manifestMap.size;

  await enqueueDriveOp(drive.name, async function () {
    if (fs.existsSync(drive.hddDataDir)) {
      await fs.promises.rm(drive.hddDataDir, { recursive: true, force: true });
    }
    await fs.promises.mkdir(drive.hddDataDir, { recursive: true });
  });

  drive.storage.clear();
  drive.manifestMap.clear();
  drive.lowerMap.clear();
  drive.fileCount = 0;
  drive.totalSize = 0;
  dos.setDriveCwd(drive.name, '/');

  dirtyDrives.add(drive.name);
  await flushDrive(drive);
  return { name: drive.name, erased: erased };
}

async function exportDrive(drive, dos) {
  sweepExpired(drive, dos);
  var entries = [];
  var fileListArr = [];

  drive.manifestMap.forEach(function (e, key) {
    if (key.charAt(0) === '<') {
      var dName = key.substring(1, key.length - 1);
      entries.push({
        name:      dName,
        type:      'directory',
        content:   '',
        size:      0,
        timestamp: e.timestamp,
        owner:     e.owner || '',
        session:   e.session || '',
        readOnly:  false
      });
    } else {
      fileListArr.push(e);
    }
  });

  for (var i = 0; i < fileListArr.length; i++) {
    var fe = fileListArr[i];
    var content = '';
    try {
      content = await fs.promises.readFile(canonicalToDiskPath(drive, fe.name), 'utf8');
    } catch (e) {}
    entries.push({
      name:      fe.name,
      type:      'file',
      content:   content,
      size:      fe.size,
      timestamp: fe.timestamp,
      owner:     fe.owner,
      session:   fe.session,
      readOnly:  fe.name.endsWith('!')
    });
  }

  entries.sort(function (a, b) { return a.name < b.name ? -1 : 1; });

  return {
    success: true,
    json: JSON.stringify({
      format:  ARCHIVE_FORMAT,
      version: ARCHIVE_VERSION,
      type:    'hdd',
      drive:   drive.name,
      quota:   drive.quota,
      created: new Date().toISOString(),
      entries: entries
    }, null, 2)
  };
}

async function importDriveData(drive, dirs, files, session, replace, dos) {
  if (drive.readOnly) return { success: false, error: 'drive is read-only: ' + drive.name };

  if (replace) {
    await formatDrive(drive, dos);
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

  await flushDrive(drive);
  return {
    success: true,
    result: 'Imported ' + importedCount + ' items into ' + drive.name +
      ' (' + (replace ? 'replace' : 'merge') + (errors ? ', ' + errors + ' skipped' : '') + ')'
  };
}

async function getDebugInfo(drive, dos) {
  sweepExpired(drive, dos);
  var dirTokens = [];
  var fileEntries = [];
  var entriesArr = [];

  drive.manifestMap.forEach(function (e, key) {
    entriesArr.push(e);
    if (key.charAt(0) === '<') {
      dirTokens.push({ key: key, val: '' });
    }
  });

  for (var i = 0; i < entriesArr.length; i++) {
    var e = entriesArr[i];
    if (e.name.charAt(0) === '<') continue;
    var val = '';
    try {
      val = await fs.promises.readFile(canonicalToDiskPath(drive, e.name), 'utf8');
    } catch (err) {}
    fileEntries.push({ key: e.name, val: val });
  }

  return {
    driveName:       drive.name,
    type:            'hdd',
    source:          drive.source,
    readOnly:        !!drive.readOnly,
    owner:           drive.owner || 'system',
    created:         drive.created || 'unknown',
    stats:           { fileCount: drive.fileCount, totalSize: drive.totalSize },
    storageSize:     drive.manifestMap.size,
    dirTokens:       dirTokens,
    fileEntries:     fileEntries,
    manifestEntries: entriesArr
  };
}

module.exports = {
  getHddBaseDir:           getHddBaseDir,
  loadHddPartitionForMount: loadHddPartitionForMount,
  fdiskList:               fdiskList,
  fdiskNew:                fdiskNew,
  fdiskDelete:             fdiskDelete,
  fdiskResize:             fdiskResize,
  flushDrive:              flushDrive,
  flushDriveSync:          flushDriveSync,
  flushAll:                flushAll,
  sweepExpired:            sweepExpired,
  fileSave:                fileSave,
  fileLoad:                fileLoad,
  fileDelete:              fileDelete,
  fileExists:              fileExists,
  fileRename:              fileRename,
  fileList:                fileList,
  fileSearch:              fileSearch,
  dirExists:               dirExists,
  dirMake:                 dirMake,
  dirChange:               dirChange,
  dirRemove:               dirRemove,
  dirList:                 dirList,
  getDirEntries:           getDirEntries,
  formatDrive:             formatDrive,
  exportDrive:             exportDrive,
  importDriveData:         importDriveData,
  getDebugInfo:            getDebugInfo
};
