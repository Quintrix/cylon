'use strict';

//
// ──── Qandyland Control Panel & Server Administration ────────────────────────
//
// Handles CPANEL: requests — server installation, HDD partition path checks,
// adding drives to qandyland.cfg, drive /a/ switch editing, world random-drop
// controls, and Admin overview/moderation actions.
//

const fs   = require('fs');
const path = require('path');
const os   = require('os');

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

const NON_MOUNTABLE_FILES = new Set([
  'cylon.json',
  'cylon-fetch.json',
  'package.json',
  'package-lock.json'
]);

let deps = null;

function init(injectedDeps) {
  deps = injectedDeps;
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

function getServerDrivesSnapshot() {
  const DOS = deps.dos;
  return DOS.mounts().map(m => ({
    name: m.name,
    type: m.type,
    source: m.source,
    readOnly: !!m.readOnly,
    used: m.used,
    count: m.count,
    quota: m.quota
  }));
}

function getAvailableMountFiles() {
  const DOS = deps.dos;
  const serverDir = deps.serverDir || process.cwd();
  const mountedSources = new Set();
  const mountedNames = new Set();

  DOS.mounts().forEach(m => {
    mountedNames.add(m.name.toLowerCase());
    if (m.source) {
      const base = path.basename(String(m.source).split(/[?#]/)[0]).toLowerCase();
      if (base) mountedSources.add(base);
    }
  });

  const out = [];
  try {
    const files = fs.readdirSync(serverDir).sort();
    for (const f of files) {
      const lower = f.toLowerCase();
      if (!/\.(gfx|json)$/i.test(lower)) continue;
      if (NON_MOUNTABLE_FILES.has(lower)) continue;
      const defaultName = DOS.sourceName(f);
      if (mountedSources.has(lower) || (defaultName && mountedNames.has(defaultName.toLowerCase()))) continue;
      out.push({ source: f, name: defaultName || f.replace(/\.(gfx|json)$/i, ''), type: 'ram' });
    }
  } catch (e) {}

  if (!mountedNames.has('messages')) {
    out.push({ source: 'ram:', name: 'messages', type: 'ram' });
  }

  return out;
}

function appendMountToCfg(mountLine) {
  if (!deps.cfgFilePath) throw new Error('Config path not configured.');
  let existing = '';
  if (fs.existsSync(deps.cfgFilePath)) {
    existing = fs.readFileSync(deps.cfgFilePath, 'utf8');
  }
  const sep = (existing && !existing.endsWith('\n')) ? '\n' : '';
  fs.writeFileSync(deps.cfgFilePath, existing + sep + mountLine + '\n', 'utf8');
}

function getWebRootReal() {
  const dir = (deps && deps.serverDir) ? deps.serverDir : process.cwd();
  try { return fs.realpathSync(dir); } catch (e) { return path.resolve(dir); }
}

function getCwdReal() {
  try { return fs.realpathSync(process.cwd()); } catch (e) { return path.resolve(process.cwd()); }
}

function isSameOrInside(candidate, base) {
  const rel = path.relative(base, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function expandUserPath(rawPath) {
  const trimmed = String(rawPath == null ? '' : rawPath).trim();
  if (!trimmed) return '';
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function resolveWithExistingAncestor(targetPath) {
  const abs = path.resolve(targetPath);
  const tail = [];
  let cur = abs;
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  const realAnc = fs.existsSync(cur) ? fs.realpathSync(cur) : cur;
  const resolved = tail.length ? path.join(realAnc, ...tail) : realAnc;
  return { resolved, existingAncestor: realAnc };
}

function validateHddDir(rawInput) {
  const expanded = expandUserPath(rawInput);
  if (!expanded) {
    return { ok: false, error: 'Enter a storage directory path outside the web root.' };
  }
  if (!path.isAbsolute(expanded)) {
    return { ok: false, error: 'Path must be absolute (e.g. /home/user/qandydrives) or start with ~/.' };
  }

  const webRoot = getWebRootReal();
  const cwdRoot = getCwdReal();
  const { resolved, existingAncestor } = resolveWithExistingAncestor(expanded);

  if (resolved === path.parse(resolved).root) {
    return { ok: false, error: 'Storage directory cannot be the filesystem root.' };
  }
  if (isSameOrInside(resolved, webRoot) || isSameOrInside(resolved, cwdRoot)) {
    return { ok: false, error: 'Storage directory cannot be inside the web root (' + webRoot + ').' };
  }
  if (isSameOrInside(webRoot, resolved) || isSameOrInside(cwdRoot, resolved)) {
    return { ok: false, error: 'Storage directory cannot contain the web root (' + webRoot + ').' };
  }

  try {
    if (fs.existsSync(resolved)) {
      if (!fs.statSync(resolved).isDirectory()) {
        return { ok: false, error: 'Path exists and is not a directory.' };
      }
      fs.accessSync(resolved, fs.constants.W_OK);
    } else {
      if (!fs.statSync(existingAncestor).isDirectory()) {
        return { ok: false, error: 'Parent path is not a directory: ' + existingAncestor };
      }
      fs.accessSync(existingAncestor, fs.constants.W_OK);
    }
  } catch (e) {
    return { ok: false, error: 'Directory is not writable by the server process.' };
  }

  return { ok: true, path: resolved };
}

function getHddInstallInfo() {
  const webRoot = getWebRootReal();
  const candidates = [];
  const envDir = (process.env.QANDY_HDD_DIR || '').trim();

  if (envDir) {
    candidates.push({ label: 'Configured (QANDY_HDD_DIR)', raw: envDir });
  }
  candidates.push({ label: 'Home folder (~/qandydrives)', raw: path.join(os.homedir(), 'qandydrives') });
  candidates.push({ label: 'Sibling folder (../qandydrives)', raw: path.resolve(webRoot, '..', 'qandydrives') });
  if (process.platform !== 'win32') {
    candidates.push({ label: 'System folder (/var/lib/qandydrives)', raw: '/var/lib/qandydrives' });
  }

  const seen = new Set();
  const suggestions = [];
  for (const c of candidates) {
    const check = validateHddDir(c.raw);
    if (!check.ok || seen.has(check.path)) continue;
    seen.add(check.path);
    suggestions.push({ label: c.label, path: check.path });
  }

  return {
    webRoot,
    envHddDir: envDir,
    suggestions
  };
}

function upsertDotEnvVar(envPath, key, value) {
  const needsQuotes = /[\s#"']/.test(value);
  const formattedVal = needsQuotes
    ? '"' + String(value).replace(/"/g, '\\"') + '"'
    : String(value);
  const newLine = key + '=' + formattedVal;

  let lines = [];
  if (fs.existsSync(envPath)) {
    lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
  }

  const keyRe = new RegExp('^\\s*' + key + '\\s*=');
  let replaced = false;
  lines = lines.map(line => {
    if (!replaced && keyRe.test(line)) {
      replaced = true;
      return newLine;
    }
    return line;
  });
  if (!replaced) lines.push(newLine);

  fs.writeFileSync(envPath, lines.join('\n') + '\n', 'utf8');
}

async function handleRequest(req, res, rawPayload, session) {
  function send(ok, data) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(Object.assign({ ok: !!ok }, data || {})));
  }

  if (!deps || !deps.login) {
    return send(false, { error: 'Control Panel module is not initialized.' });
  }

  let body;
  try {
    body = JSON.parse(rawPayload);
  } catch (e) {
    return send(false, { error: 'Invalid CPANEL request payload.' });
  }

  const action = String(body.action || '').toLowerCase();
  const DOS    = deps.dos;
  const Login  = deps.login;

  try {
    switch (action) {
      case 'controls_status':
      case 'cpanel_status': {
        const serverInstalled = deps.isServerInstalled ? !!deps.isServerInstalled() : true;
        const hddInstall = !serverInstalled ? getHddInstallInfo() : null;
        const cookieUser = await Login.resolveAuthCookie(req, null);
        if (cookieUser && cookieUser.banned) {
          await Login.revokeAuthCookie(req, res, null);
          return send(true, {
            user: null,
            isAdmin: false,
            devDrives: [],
            serverInstalled,
            hddInstall,
            server: { id: deps.serverId || '', port: deps.port || '' },
            kicked: true,
            error: Login.AUTH_ERRORS['22']
          });
        }
        if (!cookieUser) {
          return send(true, {
            user: null,
            isAdmin: false,
            devDrives: [],
            serverInstalled,
            hddInstall,
            server: { id: deps.serverId || '', port: deps.port || '' }
          });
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
          serverInstalled,
          hddInstall,
          server: { id: deps.serverId || '', port: deps.port || '' },
          serverDrives: (isAdmin && serverInstalled) ? getServerDrivesSnapshot() : [],
          availableDrives: (isAdmin && serverInstalled) ? getAvailableMountFiles() : []
        });
      }

      case 'test_hdd_dir': {
        if (deps.isServerInstalled && deps.isServerInstalled()) {
          return send(false, { error: 'Server is already installed.' });
        }
        const check = validateHddDir(body.hddDir);
        if (!check.ok) return send(false, { error: check.error });
        return send(true, {
          path: check.path,
          exists: fs.existsSync(check.path)
        });
      }

      case 'install_server': {
        if (deps.isServerInstalled && deps.isServerInstalled()) {
          return send(false, { error: 'Server is already installed (qandyland.cfg exists).' });
        }

        const check = deps.verifyInstallCode
          ? deps.verifyInstallCode(body.installCode)
          : { ok: false, error: 'Install verification unavailable.' };
        if (!check.ok) {
          return send(false, { error: check.error || 'Invalid install code.' });
        }

        const hddCheck = validateHddDir(body.hddDir);
        if (!hddCheck.ok) {
          return send(false, { error: hddCheck.error });
        }

        const password = String(body.password || '');
        const confirm  = String(body.confirm || '');
        if (password.length < 4) {
          return send(false, { error: Login.AUTH_ERRORS['08'] });
        }
        if (/[\r\n]/.test(password) || password.indexOf('--') !== -1) {
          return send(false, { error: Login.AUTH_ERRORS['07'] });
        }
        if (password !== confirm) {
          return send(false, { error: 'Passwords do not match.' });
        }

        const quotaRaw = String(body.quota || '32M').trim() || '32M';
        DOS.parseSize(quotaRaw); // throws on invalid size

        const envPath = path.join(getWebRootReal(), '.env');
        try {
          if (fs.existsSync(envPath)) fs.accessSync(envPath, fs.constants.W_OK);
          else fs.accessSync(getWebRootReal(), fs.constants.W_OK);
        } catch (e) {
          return send(false, { error: 'Cannot write .env in ' + getWebRootReal() });
        }

        // Apply HDD directory immediately and create partition
        fs.mkdirSync(hddCheck.path, { recursive: true });
        process.env.QANDY_HDD_DIR = hddCheck.path;

        // 1. Create or reuse qandy HDD partition and mount as qandy:/
        const fdiskInfo = await DOS.fdiskList();
        const existingPart = (fdiskInfo.partitions || []).find(p => p.slug.toLowerCase() === 'qandy');
        if (!existingPart) {
          await DOS.fdiskNew('qandy', quotaRaw);
        }
        if (!DOS.getDrive('qandy')) {
          await DOS.mount('qandy', 'qandy', { type: 'hdd' });
        }

        // 2. Ensure desktop (cylon-desktop.gfx) is mounted in RAM
        if (!DOS.getDrive('desktop')) {
          await DOS.mount('cylon-desktop.gfx', 'desktop', { type: 'ram' });
        }

        // 3. Create Admin account (file: u/user-admin, display: "Admin") + cpanelAdmins
        const nowTs = DOS.timestamp();
        const adminSave = await Login.saveUserAuthRecord('qandy', 'admin', {
          username: 'Admin',
          password: Login.hashPassword(password),
          email:    '',
          status:   'player',
          created:  nowTs
        }, false);
        if (!adminSave.success) {
          return send(false, { error: adminSave.error || 'Failed to save Admin account.' });
        }

        await deps.ensureDirPath('qandy', 'a');
        const admListSave = await DOS.fileSave('qandy', '/', 'a/cpanelAdmins', 'admin\n', 'system', 'Admin');
        if (!admListSave.success) {
          return send(false, { error: admListSave.error || 'Failed to save a/cpanelAdmins.' });
        }

        // 4. Persist QANDY_HDD_DIR in .env and write qandyland.cfg
        upsertDotEnvVar(envPath, 'QANDY_HDD_DIR', hddCheck.path);

        const cfgLines = [
          'mount qandy hdd',
          'mount cylon-desktop.gfx ram desktop'
        ];
        fs.writeFileSync(deps.cfgFilePath, cfgLines.join('\n') + '\n', 'utf8');
        if (deps.markServerInstalled) deps.markServerInstalled();

        // 5. Issue session cookie for Admin
        const issued = await Login.issueAuthCookie(req, res, 'qandy', {
          username: 'Admin',
          userKey:  'admin',
          created:  nowTs
        }, { saveUser: true, savePassword: false });

        return send(true, {
          serverInstalled: true,
          hddDir: hddCheck.path,
          user: { username: 'Admin', created: nowTs },
          accounts: (issued && Array.isArray(issued.accounts)) ? issued.accounts : [],
          isAdmin: true,
          server: { id: deps.serverId || '', port: deps.port || '' },
          serverDrives: getServerDrivesSnapshot(),
          availableDrives: getAvailableMountFiles()
        });
      }

      case 'add_drive': {
        if (!deps.isServerInstalled || !deps.isServerInstalled()) {
          return send(false, { error: 'Server must be installed first.' });
        }
        const cookieUser = await Login.resolveAuthCookie(req, null);
        if (!cookieUser || cookieUser.banned) return send(false, { error: 'Login required.' });
        if (!(await isCpanelAdmin(cookieUser.userKey))) {
          return send(false, { error: 'Admin access required.' });
        }

        const rawSource = String(body.source || '').trim();
        const mountType = String(body.type || 'ram').trim().toLowerCase();
        const customName = String(body.name || '').trim().replace(/:$/, '');
        if (!['ram', 'rom', 'hdd'].includes(mountType)) {
          return send(false, { error: 'Invalid drive type (use ram, rom, or hdd).' });
        }
        if (!rawSource) return send(false, { error: 'Drive source is required.' });

        const serverDir = fs.realpathSync(deps.serverDir || process.cwd());
        let driveName = customName;
        let cfgLine = '';

        if (rawSource === 'ram:') {
          if (!driveName) return send(false, { error: 'Drive name is required for a blank drive.' });
          if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(driveName) || driveName.toLowerCase() === 'none') {
            return send(false, { error: 'Invalid drive name.' });
          }
          if (DOS.getDrive(driveName)) {
            return send(false, { error: 'Drive "' + driveName + '" is already mounted.' });
          }

          if (mountType === 'hdd') {
            const fdiskInfo = await DOS.fdiskList();
            if (!(fdiskInfo.partitions || []).some(p => p.slug.toLowerCase() === driveName.toLowerCase())) {
              await DOS.fdiskNew(driveName, body.quota || '32M');
            }
            await DOS.mount(driveName, driveName, { type: 'hdd' });
            cfgLine = `mount ${driveName} hdd`;
          } else {
            await DOS.mount('ram:', driveName, { type: 'ram' });
            cfgLine = `mount ram: ${driveName}`;
          }
        } else {
          if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*\.(gfx|json)$/i.test(rawSource) || NON_MOUNTABLE_FILES.has(rawSource.toLowerCase())) {
            return send(false, { error: 'Invalid drive image filename.' });
          }
          const fullFile = path.join(serverDir, rawSource);
          if (!fs.existsSync(fullFile)) {
            return send(false, { error: 'File not found on server: ' + rawSource });
          }
          const realFile = fs.realpathSync(fullFile);
          if (path.dirname(realFile) !== serverDir) {
            return send(false, { error: 'Invalid file path.' });
          }

          if (!driveName) driveName = DOS.sourceName(rawSource);
          if (!driveName || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(driveName) || driveName.toLowerCase() === 'none') {
            return send(false, { error: 'Invalid drive name.' });
          }
          if (DOS.getDrive(driveName)) {
            return send(false, { error: 'Drive "' + driveName + '" is already mounted.' });
          }

          if (mountType === 'hdd') {
            const fdiskInfo = await DOS.fdiskList();
            const hasPart = (fdiskInfo.partitions || []).some(p => p.slug.toLowerCase() === driveName.toLowerCase());
            if (!hasPart) {
              await DOS.fdiskNew(driveName, body.quota || '32M');
              await DOS.mount(driveName, driveName, { type: 'hdd' });
              const rawText = fs.readFileSync(realFile, 'utf8');
              const impRes = await DOS.importDriveData(driveName, rawText, 'system', { mode: 'replace' });
              if (!impRes.success) return send(false, { error: impRes.error || 'Import failed.' });
            } else {
              await DOS.mount(driveName, driveName, { type: 'hdd' });
            }
            cfgLine = `mount ${driveName} hdd`;
          } else {
            await DOS.mount(rawSource, driveName, { type: mountType });
            cfgLine = `mount ${rawSource} ${mountType} ${driveName}`;
          }
        }

        appendMountToCfg(cfgLine);
        if (typeof deps.onDriveMounted === 'function') {
          await deps.onDriveMounted(driveName);
        }

        return send(true, {
          mounted: driveName,
          cfgLine,
          serverDrives: getServerDrivesSnapshot(),
          availableDrives: getAvailableMountFiles()
        });
      }

      case 'get_drive_alpha': {
        const cookieUser = await Login.resolveAuthCookie(req, null);
        if (!cookieUser || cookieUser.banned) return send(false, { error: 'Login required.' });
        if (!(await isCpanelAdmin(cookieUser.userKey))) {
          return send(false, { error: 'Admin access required.' });
        }
        const drive = DOS.resolveDriveName(body.drive || '');
        const dObj = drive ? DOS.getDrive(drive) : null;
        if (!dObj) return send(false, { error: 'Server drive not found.' });

        const entries = [];
        if (await DOS.dirExists(drive, 'a')) {
          const dirRes = await DOS.getDirEntries(drive, 'a', { includeSizes: false });
          for (const f of (dirRes.files || [])) {
            const key = DOS.rawBaseName(f.name);
            if (!key || key === DOS.MANIFEST_KEY) continue;
            const loaded = await DOS.fileLoad(drive, '/', 'a/' + key, 'system');
            entries.push({
              key,
              value: (loaded.success && loaded.content != null) ? String(loaded.content) : '',
              readOnly: DOS.isWriteProtected(f.name)
            });
          }
        }
        return send(true, {
          drive,
          readOnly: !!dObj.readOnly,
          entries
        });
      }

      case 'save_drive_alpha': {
        const cookieUser = await Login.resolveAuthCookie(req, null);
        if (!cookieUser || cookieUser.banned) return send(false, { error: 'Login required.' });
        if (!(await isCpanelAdmin(cookieUser.userKey))) {
          return send(false, { error: 'Admin access required.' });
        }
        const drive = DOS.resolveDriveName(body.drive || '');
        const dObj = drive ? DOS.getDrive(drive) : null;
        if (!dObj) return send(false, { error: 'Server drive not found.' });
        if (dObj.readOnly) return send(false, { error: 'Drive ' + drive + ':/ is read-only.' });

        const key = String(body.key || '').trim();
        if (!key || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(key)) {
          return send(false, { error: 'Invalid variable name.' });
        }

        if (body.remove) {
          const delRes = await DOS.fileDelete(drive, '/', 'a/' + key, 'system');
          if (!delRes.success) return send(false, { error: delRes.error || 'Delete failed.' });
          return send(true, { drive, key, removed: true });
        }

        await deps.ensureDirPath(drive, 'a');
        const val = String(body.value == null ? '' : body.value);
        const svRes = await DOS.fileSave(drive, '/', 'a/' + key, val, 'system', cookieUser.username);
        if (!svRes.success) return send(false, { error: svRes.error || 'Save failed.' });
        return send(true, { drive, key, value: val });
      }

      case 'get_drive': {
        const cookieUser = await Login.resolveAuthCookie(req, null);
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
        const cookieUser = await Login.resolveAuthCookie(req, null);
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
        const cookieUser = await Login.resolveAuthCookie(req, null);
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
        const cookieUser = await Login.resolveAuthCookie(req, null);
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
        const cookieUser = await Login.resolveAuthCookie(req, null);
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
        const tosRes = await Login.loadTosText();
        const drives = getServerDrivesSnapshot();

        return send(true, { players, krystals, tos: tosRes.tos, drives });
      }

      case 'admin_save_tos': {
        const cookieUser = await Login.resolveAuthCookie(req, null);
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
        const cookieUser = await Login.resolveAuthCookie(req, null);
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

      default:
        return send(false, { error: 'Unknown CPANEL action: ' + action });
    }
  } catch (err) {
    return send(false, { error: err && err.message ? err.message : String(err) });
  }
}

module.exports = {
  init,
  handleRequest
};
