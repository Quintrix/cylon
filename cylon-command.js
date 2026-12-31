/*
/*
 * Cylon terminal command layer.
 *
 * This file intentionally contains no IndexedDB code. It translates terminal
 * commands into calls to CylonDOS, keeping the command UI separate from the
 * filesystem backend.
 */
(function (global) {
  'use strict';

  var FLAG_ALIASES = {
    r: 'readOnly', ro: 'readOnly', readonly: 'readOnly',
    s: 'size', size: 'size',
    y: 'yes', yes: 'yes', f: 'yes', force: 'yes',
    l: 'list', k: 'keep', keep: 'keep',
    u: 'uninstall', uninstall: 'uninstall'
  };
  var VALUE_FLAGS = { size: true };
  var DRIVE_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}:$/;

  function parseArgs(line) {
    var tokens = [];
    var match;
    var re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
    line = String(line || '');
    while ((match = re.exec(line)) !== null) {
      tokens.push(match[1] !== undefined ? match[1].replace(/\\([\\"'])/g, '$1') :
        match[2] !== undefined ? match[2].replace(/\\(['"])/g, '$1') : match[3]);
    }
    return tokens;
  }

  function splitFlags(args) {
    var flags = {};
    var rest = [];
    for (var i = 0; i < args.length; i++) {
      var t = args[i];
      var m = /^--?([A-Za-z]+)$/.exec(t);
      var key = m && FLAG_ALIASES[m[1].toLowerCase()];
      if (!key) { rest.push(t); continue; }
      if (VALUE_FLAGS[key]) {
        if (i + 1 >= args.length) throw new Error('option ' + t + ' needs a value');
        flags[key] = args[++i];
      } else {
        flags[key] = true;
      }
    }
    return { flags: flags, rest: rest };
  }

  function errorText(error) {
    return 'Error: [.4]' + (error && error.message ? error.message : String(error)+'[.4]');
  }

  function usage(text) {
    return 'Usage: ' + text;
  }

  function pad(value, width) {
    value = String(value);
    while (value.length < width) value += ' ';
    return value;
  }

  function table(rows) {
    var widths = [];
    rows.forEach(function (row) {
      row.forEach(function (cell, i) { widths[i] = Math.max(widths[i] || 0, String(cell).length); });
    });
    return rows.map(function (row) {
      return row.map(function (cell, i) { return i === row.length - 1 ? String(cell) : pad(cell, widths[i] + 2); }).join('');
    }).join('\n');
  }

  var HELP_MAIN = [
    'Cylon DOS commands:\n',
    'Drives & Partitions',
    '  mount                          Manage mounts (type "help mount" for details)',
    '  fdisk                          Manage partitions (type "help fdisk" for details)',
    '  umount <name>                  Unmount a drive (also: eject)',
    '  <name>:                        Switch the current drive (e.g. live:)',
    '  pwd                            Show the current drive and directory',
    '  format <partition> [-y]        Erase a partition and start clean\n',
    'Files (paths may start with a drive, e.g. live:/bin/tool)',
    '  dir [path|pattern]             Detailed directory listing (e.g. dir *.txt)',
    '  ls [path|pattern]              List names in a directory',
    '  cd [path]                      Change directory (cd live:/ also switches drive)',
    '  mkdir <path>                   Create a directory',
    '  rmdir <path>                   Remove an empty directory',
    '  save <file> <text>             Save text to a file',
    '  load <file>                    Smart launch/execute a file based on extension',
    '  type <file>                    Dump raw text of a file to terminal',
    '  copy <src> <dest>              Copy a file or directory (across drives too), copy a file, dir, or <c> for clipboard',
    '  rename <old> <new>             Rename or move within a drive',
    '  delete <file|pattern> [-y]     Delete a file or files (use -y to skip confirm)',
    '  exists <path>                  Test whether a path exists',
    '  alpha [path]                   List variables and their contents',
    '  krystals [action] [opts]       Manage WebSocket hardware (type "help krystals")',
    '  export [drive] [filename]      Export a drive as JSON',
    '  livecd [drive] <file|<c>>      Export core Live CD JSON to file or clipboard',
    '  fetchcd [drive] <file|<c>>     Export fetch-drive index JSON to file or clipboard',
    '  import <file> [type] [drive]   Import JSON (creates/mounts drive if type given)',
    '  install [desktop file] [-y]    Install Cylon OS with selected desktop',
    '  uninstall [-y]                 Delete Cylon DOS from indexDB',
    '  update <file|*> [-y]           Update file on indexDB with newer version',
    '  echo [text]                    Print text to the console',
    '  pop <pos> <html>               Show popup, or: pop force|align|hide|status',
    '  cls                            Clear the terminal screen',
    '  reboot [-y]                    Reboot Cylon DOS', 
    '  help [command]                 Show help (e.g. "help mount" or "help fdisk")\n'
  ].join('\n');

  var HELP_KRYSTALS = [
    'Krystals Command Help:\n',
    '  krystals                       List devices currently hosted by this unit',
    '  krystals list                  List devices transmitting on the public network',
    '  krystals host <device> [pin]   Host a virtual device (e.g. keyboard) with optional PIN',
    '  krystals connect <freq> [pin]  Connect to a hosted device frequency',
    '  krystals disconnect <freq>     Disconnect from or stop hosting a frequency\n'
  ].join('\n');

  var HELP_MOUNT = [
    'Mount Command Help:\n',
    '  mount                               Show the mount table',
    '  mount <file> <where> [name] [-r]    Mount a drive. <where> says what kind:',
    '                                        idb    IndexedDB partition named <file>',
    '                                        ls     localStorage drive named <file>   (-s <size>)',
    '                                        ram    RAM drive loaded from <file|url>  (-s <size>)',
    '                                        rom    read-only image from <file|url>',
    '                                        fetch  RAM + lazy HTTP fetch from <file|url>',
    '  mount ram:                          Blank RAM drive named "ram"\n',
    '  The drive is named after <file> unless you give a [name]. Examples:',
    '    mount cylon.json idb',
    '    mount cylon.json ram',
    '    mount cylon-fetch.json fetch cylon',
    '    mount https://example.com/live.json rom live\n'
  ].join('\n');

  var HELP_FDISK = [
    'Fdisk Command Help:\n',
    '  fdisk [-l]                     List the disk and its partitions',
    '  fdisk new <name> [size]        Create a partition (default 10M, allocated on demand)',
    '  fdisk resize <name> <size>     Change a partition\'s size limit',
    '  fdisk delete <name> [-y]       Delete a partition and its data',
    '  fdisk boot <name|none>         Mark the partition to boot from\n'
  ].join('\n');

  function ownedBy(part) { return part.mountedAs.length ? part.mountedAs.join(',') : '-'; }

  async function fdiskList(dos) {
    var disks = await dos.disks();
    var out = [];
    disks.forEach(function (disk) {
      var line = 'Disk ' + disk.name + ': IndexedDB "' + disk.database + '"  ' +
        dos.formatSize(disk.used) + ' used, ' + dos.formatSize(disk.allocated) + ' allocated';
      if (disk.browserQuota) line += ', browser quota ' + dos.formatSize(disk.browserQuota);
      out.push(line);
      if (!disk.partitions.length) {
        out.push('(no partitions - create one with: fdisk new <name> [size])');
        return;
      }
      var rows = [['Type', 'Partition', 'Size', 'Used', 'Entries', 'Boot', 'Mounted']];
      disk.partitions.forEach(function (p) {
        rows.push(['indexDB', p.name, dos.formatSize(p.quota), dos.formatSize(p.used), p.count, p.boot ? '*' : '', ownedBy(p)]);
      });
      out.push(table(rows));
    });
    return out.join('\n');
  }

  async function fdiskCommand(dos, args, flags) {
    if (args[0] && /^idb\d+$/i.test(args[0])) {
      var device = args.shift().toLowerCase();
      if (device !== dos.constants.DISK) throw new Error('no such device: ' + device);
    }
    var sub = (args.shift() || 'list').toLowerCase();
    var part;

    switch (sub) {
      case 'list':
      case 'l':
        return fdiskList(dos);

      case 'new':
      case 'create':
      case 'add':
        if (!args[0]) return usage('fdisk new <name> [size]');
        var size = args[1] ? dos.parseSize(args[1]) : dos.constants.DEFAULT_QUOTA;
        var created = await dos.createPartition(args[0], size);
        return ['Created ' + created.partition.device + ' "' + created.partition.name + '" (' +
          dos.formatSize(created.partition.quota) + ' limit, allocated on demand).']
          .concat(created.warnings.map(function (w) { return 'Warning: ' + w; }))
          .concat(['Mount it with: mount ' + created.partition.name]).join('\n');

      case 'resize':
        if (!args[0] || !args[1]) return usage('fdisk resize <name> <size>');
        var resized = await dos.resizePartition(args[0], dos.parseSize(args[1]));
        return ['Resized ' + resized.partition.device + ' "' + resized.partition.name + '" to ' +
          dos.formatSize(resized.partition.quota) + ' (' + dos.formatSize(resized.partition.used) + ' used).']
          .concat(resized.warnings.map(function (w) { return 'Warning: ' + w; })).join('\n');

      case 'delete':
      case 'del':
      case 'rm':
        if (!args[0]) return usage('fdisk delete <name> [-y]');
        if (!flags.yes) {
          return 'This will destroy partition "' + args[0] + '" and all data on it.\nRe-run to confirm: fdisk delete ' + args[0] + ' -y';
        }
        await dos.deletePartition(args[0]);
        return 'Deleted partition: ' + args[0];
          
      case 'boot': 
        if (!args[0]) return usage('fdisk boot <name|none>');
        var booted = await dos.setBootPartition(args[0]);
        return booted ? 'Boot partition: ' + booted : 'Boot flag cleared.';

      default:
        return usage('fdisk [-l] | new <name> [size] | resize <name> <size> | delete <name> [-y] | boot <name|none>');
    }
  }

  function wildcardToRegExp(pattern) {
    var esc = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp('^' + esc + '$');
  }

  function matchPages(pattern) {
    if (typeof PAGES === 'undefined') throw new Error('PAGES is not defined (cylon.htm did not load)');
    var names = [];
    PAGES.forEach(function (n) {
      if (/\.htm$/i.test(n)) names.push(n);
    });
    names.sort();
    if (pattern.indexOf('*') === -1) {
      return (PAGES.has(pattern) && /\.htm$/i.test(pattern)) ? [pattern] : [];
    }
    var re = wildcardToRegExp(pattern);
    return names.filter(function (n) { return re.test(n); });
  }

  function parseHttpDate(text) {
    if (!text) return null;
    var d = new Date(text);
    return isNaN(d.getTime()) ? null : d;
  }

  function parseLocalStamp(stamp) {
    var m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(stamp || ''));
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  }

  function formatDateShort(d) {
    if (!d) return '?';
    function p(n) { return String(n).padStart(2, '0'); }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' +
      p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function toLocalStamp(d) {
    function p(n) { return String(n).padStart(2, '0'); }
    return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate()) +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  async function checkPageUpdate(dos, file, localEntry, verifyContent) {
    var localDate = localEntry ? parseLocalStamp(localEntry.timestamp) : null;
    var row = {
      file: file, localDate: localDate, remoteDate: null,
      needsUpdate: false, reason: '', error: null, fetchedText: null
    };

    var res;
    try {
      res = await fetch(file, { method: 'HEAD', cache: 'no-store' });
    } catch (e) {
      row.error = 'fetch failed: ' + (e && e.message ? e.message : String(e));
      return row;
    }
    if (!res.ok) {
      row.error = 'HTTP ' + res.status;
      return row;
    }

    row.remoteDate = parseHttpDate(res.headers.get('Last-Modified'));

    if (!localEntry) {
      row.needsUpdate = true;
      row.reason = 'new';
      return row;
    }

    // Fast path: server has Last-Modified and local copy is at least that recent
    if (row.remoteDate && localDate && row.remoteDate.getTime() <= localDate.getTime()) {
      row.needsUpdate = false;
      row.reason = 'current';
      return row;
    }

    // If Last-Modified is missing or newer, optionally check actual content on GET
    if (verifyContent || !row.remoteDate) {
      try {
        var getRes = await fetch(file, { cache: 'no-store' });
        if (!getRes.ok) {
          row.error = 'HTTP ' + getRes.status;
          return row;
        }
        row.remoteDate = row.remoteDate || parseHttpDate(getRes.headers.get('Last-Modified'));
        row.fetchedText = await getRes.text();

        var localText = await dos.load(file);
        if (row.fetchedText === localText) {
          row.needsUpdate = false;
          row.reason = 'current';
          // Sync local timestamp to server Last-Modified so future HEAD checks skip GET
          if (row.remoteDate && (!localDate || row.remoteDate.getTime() > localDate.getTime())) {
            await dos.save(file, localText, {
              timestamp: toLocalStamp(row.remoteDate),
              readOnly: !!localEntry.readOnly
            });
          }
          return row;
        }
        row.needsUpdate = true;
        row.reason = row.remoteDate ? 'newer' : 'changed';
        return row;
      } catch (e) {
        row.error = 'fetch failed: ' + (e && e.message ? e.message : String(e));
        return row;
      }
    }

    row.needsUpdate = true;
    row.reason = row.remoteDate ? 'newer' : 'unknown';
    return row;
  }

  async function updateCommand(dos, args, flags) {
    if (!args[0]) return usage('update <file|pattern> [-y]  (e.g. update *, update gfx*)');

    var files = matchPages(args[0]);
    if (!files.length) {
      if (typeof PAGES !== 'undefined' && PAGES.has(args[0]) && !/\.htm$/i.test(args[0])) {
        return 'Error: update only updates .htm files (skipping "' + args[0] + '")';
      }
      return 'Error: no .htm files in PAGES match "' + args[0] + '"';
    }

    var dirEntries;
    try { dirEntries = await dos.dir(''); } catch (e) { dirEntries = []; }
    var localByName = {};
    dirEntries.forEach(function (e) {
      if (e.type === 'file') localByName[e.name] = e;
    });

    var buffered = [];
    function emit(line) {
      if (typeof global.printDOS === 'function') {
        global.printDOS(line + '\n');
      } else {
        buffered.push(line);
      }
    }

    var STATUS_TEXT = {
      new: 'new (not local)',
      newer: 'update available',
      changed: 'content changed',
      unknown: 'unknown (will refresh)',
      current: 'up to date'
    };

    var colW = 26;
    if (!flags.yes) {
      emit(pad('File', colW) + pad('Status', 24) + pad('Remote modified', 18) + 'Local saved');
      var pending = 0;
      for (var i = 0; i < files.length; i++) {
        var r = await checkPageUpdate(dos, files[i], localByName[files[i]], false);
        if (r.error) {
          emit(pad(r.file, colW) + pad('error: ' + r.error, 24) + pad('-', 18) + formatDateShort(r.localDate));
          continue;
        }
        if (r.needsUpdate) pending++;
        emit(pad(r.file, colW) + pad(STATUS_TEXT[r.reason], 24) + pad(formatDateShort(r.remoteDate), 18) + formatDateShort(r.localDate));
      }
      emit('');
      emit(pending
        ? (pending + ' of ' + files.length + ' file(s) have updates available. Re-run with -y to apply.')
        : ('All ' + files.length + ' file(s) are up to date.'));
      return buffered.join('\n');
    }

    emit(pad('File', colW) + 'Result');
    var counts = { installed: 0, updated: 0, unchanged: 0, skipped: 0 };

    for (var j = 0; j < files.length; j++) {
      var r2 = await checkPageUpdate(dos, files[j], localByName[files[j]], true);
      if (r2.error) {
        counts.skipped++;
        emit(pad(r2.file, colW) + 'skipped: ' + r2.error);
        continue;
      }
      if (!r2.needsUpdate) {
        counts.unchanged++;
        emit(pad(r2.file, colW) + 'unchanged');
        continue;
      }
      try {
        var text = r2.fetchedText;
        if (text === null) {
          var res2 = await fetch(r2.file, { cache: 'no-store' });
          if (!res2.ok) {
            counts.skipped++;
            emit(pad(r2.file, colW) + 'skipped: HTTP ' + res2.status);
            continue;
          }
          text = await res2.text();
          r2.remoteDate = r2.remoteDate || parseHttpDate(res2.headers.get('Last-Modified'));
        }
        var meta = r2.remoteDate ? { timestamp: toLocalStamp(r2.remoteDate) } : undefined;
        await dos.save(r2.file, text, meta);
        var label = r2.reason === 'new' ? 'installed' : 'updated';
        counts[label]++;
        emit(pad(r2.file, colW) + label);
      } catch (e) {
        counts.skipped++;
        emit(pad(r2.file, colW) + 'failed: ' + (e && e.message ? e.message : String(e)));
      }
    }

    emit('');
    emit('Done: ' + counts.updated + ' updated, ' + counts.installed + ' installed, ' +
      counts.unchanged + ' unchanged, ' + counts.skipped + ' skipped.');
    return buffered.join('\n');
  }

  var MOUNT_WHERE = {
    idb: 'idb', indexdb: 'idb', indexeddb: 'idb',
    ls: 'ls', localstorage: 'ls',
    ram: 'ram', rom: 'rom', fetch: 'fetch'
  };

  async function mountCommand(dos, args, flags) {
    if (!args.length) {
      var friendlyTypes = {
        'idb': 'indexDB',
        'ls': 'localStorage',
        'rom': 'rom (json)',
        'ram': 'ram'
      };

      var rows = await dos.mounts();
      if (!rows.length) return '(nothing mounted)';
      var out = [['', 'Drive', 'Type', 'Source', 'Mode', 'Used', 'Size']];
      rows.forEach(function (r) {
        var displayType = friendlyTypes[r.type] || r.type;
        out.push([r.current ? '*' : '', r.name , displayType, r.source, r.readOnly ? 'ro' : 'rw',
          dos.formatSize(r.used), r.quota ? dos.formatSize(r.quota) : '-']);
      });      
      
      return table(out) + '\n(* = current drive)';
    }
    var options = { readOnly: !!flags.readOnly };
    if (flags.size) options.quota = dos.parseSize(flags.size);

    var source = args[0];
    var where = args[1] ? MOUNT_WHERE[String(args[1]).toLowerCase()] : null;

    var sLower = String(source).toLowerCase();
    var inferredType = where || (sLower.indexOf(':') !== -1 ? MOUNT_WHERE[sLower.split(':')[0]] : null);
    
    if (!inferredType) {
        if (sLower.endsWith('.gfx')) inferredType = 'ls';
        else if (sLower.endsWith('.json')) inferredType = 'ram';
    }
    
    if (inferredType === 'idb' && (sLower.endsWith('.gfx') || sLower === 'desktop')) {
        throw new Error('Security Violation: .gfx files (and the desktop data drive) cannot be mounted to IndexedDB.[.]');
    }
    if (inferredType === 'ls' && (sLower.endsWith('.json') || sLower === 'cylon')) {
        throw new Error('Security Violation: .json files (and the cylon OS drive) cannot be mounted to localStorage.[.]');
    }
    if (inferredType === 'fetch' && sLower.endsWith('.gfx')) {
        throw new Error('Security Violation: .gfx files cannot be mounted as a fetch drive.[.]');
    }
        
    var driveName;
    if (where) {
      options.type = where;
      driveName = args[2];
    } else if (/^(idb|rom|ram|ls|fetch|host):/i.test(source)) {
      driveName = args[1];
    } else if (inferredType && !args[1]) {
      options.type = inferredType; // Accept auto-inferred type seamlessly
    } else if (args[1]) {
      throw new Error('unknown mount location: ' + args[1] + ' (use idb, ls, ram, rom or fetch)');
    } else {
      return usage('mount <file> <idb|ls|ram|rom|fetch> [name] [-r] [-s size]');
    }
    
    var name = await dos.mount(source, driveName, options);
    var rows2 = await dos.mounts();
    var info = rows2.filter(function (r) { return r.name === name; })[0];
    return 'Mounted ' + name + ':/ (' + info.type + ', ' + (info.readOnly ? 'read-only' : 'read-write') + ')';
  }

async function handleCylonCommand(line) {
    if (!global.CylonDOS) return { handled: false };

    line = String(line || '');
    var tokens = parseArgs(line);
    var rawCommand = tokens.shift() || '';
    var command = rawCommand.toLowerCase();
    var dos = global.CylonDOS;
    var result;

    if (command === 'iferror') {
        if (global.CylonLastError) {
            global.CylonLastError = ''; 
            var restOfLine = line.substring(line.toLowerCase().indexOf('iferror') + 7).trim();
            return await handleCylonCommand(restOfLine);
        } else {
            return { handled: true, output: '' };
        }
    }

    global.CylonLastError = '';

    if (!command) return { handled: true, output: '' };

    try {
      if (DRIVE_TOKEN_RE.test(rawCommand) && !tokens.length) {
        dos.setDrive(rawCommand);
        return { handled: true, output: dos.pwd() };
      }

      var parsed = splitFlags(tokens);
      var flags = parsed.flags;
      var args = parsed.rest;

      switch (command) {
        case 'help':
        case 'doshelp':
          if (args[0] === 'mount') return { handled: true, output: HELP_MOUNT };
          if (args[0] === 'fdisk') return { handled: true, output: HELP_FDISK };
          if (args[0] === 'krystals') return { handled: true, output: HELP_KRYSTALS };
          return { handled: true, output: HELP_MAIN };

        case 'mount':
          return { handled: true, output: await mountCommand(dos, args, flags) };

        case 'umount':
        case 'unmount':
        case 'unmountrom':
        case 'eject':
          if (!args[0]) return { handled: true, output: usage('umount <drive>') };
          await dos.umount(args[0]);
          return { handled: true, output: 'Unmounted: ' + args[0].replace(/:$/, '') };

        case 'fdisk':
          return { handled: true, output: await fdiskCommand(dos, args, flags) };

        case 'format':
          if (!args[0]) return { handled: true, output: usage('format <partition> [-y]') };
          var target = await dos.getPartition(args[0]);
          if (target.mountedAs.length) {
            return { handled: true, output: 'Error: ' + target.name + ' is mounted as ' + target.mountedAs.join(', ') +
              '; unmount it first (umount ' + target.mountedAs[0] + ')' };
          }
          if (target.count > 0 && !flags.yes) {
            return { handled: true, output: 'This will erase ' + target.count + ' entries (' + dos.formatSize(target.used) +
              ') on ' + target.name + '. This cannot be undone.\nRe-run to confirm: format ' + target.name + ' -y' };
          }
          result = await dos.formatPartition(target.name);
          return { handled: true, output: 'Formatted ' + target.device + ' "' + target.name + '" (' + result.erased +
            ' entries erased). Mount it with: mount ' + target.name };

        case 'uninstall':
          flags.uninstall = true; 

        case 'install':
              var parts = await dos.partitions();
              var cylonPart = parts.filter(function(p) { return p.name === 'cylon' || p.name === 'cylon.json'; })[0];
              var dtPart = parts.filter(function(p) { return p.name === 'desktop' || p.name === 'cylon-desktop.gfx'; })[0];

              if (flags.uninstall) {
                var lsDesktopExists = false;
                if (typeof localStorage !== 'undefined') {
                    for (var i = 0; i < localStorage.length; i++) {
                        if (localStorage.key(i).startsWith('cylon:desktop:')) {
                            lsDesktopExists = true;
                            break;
                        }
                    }
                }

                if (!cylonPart && !dtPart && !lsDesktopExists) {
                  return { handled: true, output: 'System is not installed.' };
                }

                var uncmds = [];
                var mnts = await dos.mounts();
        
                if (!mnts.some(function(m) { return m.name === 'ram'; })) uncmds.push('mount ram:');
                uncmds.push('ram:');
        
                if (cylonPart) {
                    if (mnts.some(function(m) { return m.name === 'cylon'; })) uncmds.push('umount cylon');
                    uncmds.push('fdisk delete ' + cylonPart.name + ' -y');
                }
                if (dtPart) {
                    if (mnts.some(function(m) { return m.name === 'desktop' && m.type === 'idb'; })) uncmds.push('umount desktop');
                    uncmds.push('fdisk delete ' + dtPart.name + ' -y');
                }            
                if (lsDesktopExists) {
                    if (mnts.some(function(m) { return m.name === 'desktop' && m.type === 'ls'; })) uncmds.push('umount desktop');
                }
        
                uncmds.push('echo Uninstallation sequence complete!');
                uncmds.push('echo Please restart the system.');
                uncmds.push('echo Run: reboot -y');

                if (!flags.yes) {
                  var unLines = [
                    'To uninstall Cylon OS, the following commands will be executed:'
                  ];
                  for (var j = 0; j < uncmds.length; j++) unLines.push('  ' + uncmds[j]);
                  if (lsDesktopExists) unLines.push('  (Wipe localStorage desktop drive)');
                  unLines.push('To proceed, run: uninstall -y');
                  return { handled: true, output: unLines.join('\n') };
                }

                setTimeout(async function() {
                  try {
                    for (var i = 0; i < uncmds.length; i++) {
                       if (await global.injectAndExecute(uncmds[i]) === false) throw new Error('step failed: ' + uncmds[i]);
                    }
                    if (lsDesktopExists && typeof localStorage !== 'undefined') {
                        var keysToRemove = [];
                        for (var k = 0; k < localStorage.length; k++) {
                            if (localStorage.key(k).startsWith('cylon:desktop:')) {
                                keysToRemove.push(localStorage.key(k));
                            }
                        }
                        keysToRemove.forEach(function(k) { localStorage.removeItem(k); });
                        global.injectAndExecute('echo localStorage desktop drive erased.');
                    }
                  } catch (e) {
                    global.injectAndExecute('echo Uninstall macro failed: ' + e.message + '');
                  }
                }, 50);

                return { handled: true, output: 'Initializing automated uninstall script...' };
              }

              var sourceGfx = 'cylon-desktop.gfx'; 
              var profileStr = '';
              if (args[0]) {
                  profileStr = args[0] + ' ';
                  var pLower = args[0].toLowerCase();
                  if (pLower === 'cell' || pLower === 'monitor' || pLower === 'tv') {
                      sourceGfx = 'cylon-desktop-' + pLower + '.gfx';
                  } else {
                      sourceGfx = args[0]; 
                  }
              }

              if ((cylonPart || dtPart) && !flags.yes) {
                return { handled: true, output: [
                  'System already installed, input \'update\' to update or \'uninstall\' to remove.'
                ].join('\n') };
              }
      
              var mnts = await dos.mounts();
              var installcmds = [];
              
              if (!mnts.some(function(m) { return m.name === 'ram'; })) installcmds.push('mount ram:');
              installcmds.push('ram:');
      
              ['cylon', 'cylon.json', 'desktop', 'cylon-desktop.gfx', sourceGfx].forEach(function(n) {
                if (mnts.some(function(m) { return m.name === n && m.type !== 'idb'; })) installcmds.push('umount ' + n);
              });
      
              installcmds.push('import cylon.json idb cylon');
              installcmds.push('fdisk boot cylon');
              installcmds.push('import ' + sourceGfx + ' ls desktop'); // Flashes GFX to localStorage
              installcmds.push('cylon:');
              installcmds.push('reboot -y');

              if (!cylonPart && !dtPart && !flags.yes) {
                var totalBytes = 0;
                var allKnown = true;
                var filesToFetch = ['cylon.json', sourceGfx];

                for (var fi = 0; fi < filesToFetch.length; fi++) {
                  var fName = filesToFetch[fi];
                  var isLocal = false;
                  try { isLocal = await dos.exists(fName); } catch (e) {}
                  if (isLocal) continue;

                  try {
                    var headRes = await fetch(fName, { method: 'HEAD', cache: 'no-store' });
                    var len = headRes.ok ? headRes.headers.get('Content-Length') : null;
                    if (len !== null && /^\d+$/.test(len)) {
                      totalBytes += parseInt(len, 10);
                    } else {
                      allKnown = false;
                    }
                  } catch (e) {
                    allKnown = false;
                  }
                }

                var payloadStr = allKnown
                  ? dos.formatSize(totalBytes)
                  : (totalBytes > 0 ? ('~' + dos.formatSize(totalBytes) + '+') : 'Unknown');

                var inLines = [
                  '',
                  'This installs Cylon OS to your browser\'s IndexedDB.',
                  'Desktop profile selected: ' + (args[0] || 'default (' + sourceGfx + ')'),
                  'Estimated download size:  ' + payloadStr,
                  'Storage quota required: ' + dos.formatSize(dos.constants.DEFAULT_QUOTA * 2) + ' (IndexedDB + LocalStorage)',
                  '',
                  'To proceed, run: install ' + profileStr + '-y',
                  ''
                ];
                return { handled: true, output: inLines.join('\n') };
              }

              setTimeout(async function() {
                try {
                  for (var i = 0; i < installcmds.length; i++) {
                     if (await global.injectAndExecute(installcmds[i]) === false) throw new Error('step failed: ' + installcmds[i]);
                  }
                } catch (e) {
                  global.injectAndExecute('echo Install macro failed: ' + e.message + '');
                }
              }, 50);
              return { handled: true, output: 'Initializing automated installation script...' };

        case 'update':
          if (!args[0]) return { handled: true, output: usage('update <file|pattern> [-y]  (e.g. update *, update gfx*)') };
          return { handled: true, output: await updateCommand(dos, args, flags) };

        case 'reboot':
          if (!flags.yes) {
            return { handled: true, output: 'To confirm reboot, input reboot -y' };
          }
          setTimeout(function() {
             if (typeof window !== 'undefined') window.location.reload();
          }, 500);
          return { handled: true, output: 'Rebooting system...' };

        case 'gfx':
            // Send empty argument down as a request to refresh/reload the engine state
            var gfxCmd = args[0] ? args[0].toLowerCase() : 'refresh';
            var gfxDriveArg = null;
            var gfxData = '';

            if (args[1] && (args[1].toLowerCase() === 'id' || args[1].toLowerCase() === 'mod') &&
                gfxCmd !== 'id' && gfxCmd !== 'mod') {
                gfxDriveArg = args[0].replace(/:$/, '');
                gfxCmd = args[1].toLowerCase();
                var matchGfx2 = line.match(/^\s*gfx\s+\S+\s+\S+(?:\s+(.*))?$/i);
                gfxData = (matchGfx2 && matchGfx2[1]) ? matchGfx2[1] : '';
            } else if (args[0]) {
                var matchGfx = line.match(/^\s*gfx\s+\S+\s+(.*)$/i);
                gfxData = matchGfx ? matchGfx[1] : '';
            }

            var activeFrame = document.querySelector('.page-frame.active');
            var targetWindow = activeFrame ? activeFrame.contentWindow : window;

            if (gfxCmd === 'id' || gfxCmd === 'mod') {
                var targetGfx = (targetWindow && targetWindow.CylonGFX && typeof targetWindow.CylonGFX.handleGfxId === 'function')
                    ? targetWindow.CylonGFX
                    : (global.CylonGFX && typeof global.CylonGFX.handleGfxId === 'function' ? global.CylonGFX : null);
                if (!targetGfx) {
                    return { handled: true, ok: false, output: 'Error: [.4]CylonGFX engine is not available.[.]' };
                }
                var idRes = await targetGfx.handleGfxId(gfxData, gfxDriveArg);
                return { handled: true, ok: idRes.ok, output: idRes.output };
            }

            targetWindow.postMessage({
                type: 'QANDY_GFX_CMD',
                cmd: gfxCmd,
                data: gfxData
            }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));

            return { handled: true, output: 'GFX Engine: ' + gfxCmd + (gfxData ? ' ' + gfxData : '') };

        case 'krystals':
        case 'krystal':
            if (!args[0]) {
                if (!global.CylonKrystals || Object.keys(global.CylonKrystals.hosted).length === 0) {
                    return { handled: true, output: 'No devices currently hosted.' };
                }
                var outLines = [['Frequency', 'Device']];
                for (var f in global.CylonKrystals.hosted) {
                    outLines.push([f, global.CylonKrystals.hosted[f].device]);
                }
                return { handled: true, output: 'Hosted Devices:\n' + table(outLines) };
            }
            
            var ksub = args[0].toLowerCase();
            
            if (ksub === 'list') {
                try {
                    var baseUrl = global.cylonHostOrigin || '';
                    var kRes = await fetch(baseUrl + '/qandyland.js', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                        body: 'c=SYS:KRYSTALS_LIST'
                    });
                    var kList = await kRes.json();
                    if (!kList || kList.length === 0) return { handled: true, output: 'No krystals transmitting on the public network.' };
                    var kOut = [['Frequency', 'Device', 'Secure']];
                    kList.forEach(function(k) { kOut.push([k.frequency, k.device, k.secure ? 'YES' : 'NO']); });
                    return { handled: true, output: table(kOut) };
                } catch (e) {
                    return { handled: true, output: 'Error fetching network list: ' + e.message };
                }
                
            } else if (ksub === 'host') {
                if (!args[1]) return { handled: true, output: usage('krystals host <device> [pin]') };
                try {
                    var newFreq = await global.CylonKrystals.host(args[1].toLowerCase(), args[2] || '');
                    setTimeout(function() { global.PageOpen('cylon-krystals.htm', 'Krystals'); }, 100);
                    return { handled: true, output: 'Hosting ' + args[1] + ' on frequency: [.4]' + newFreq + '[.]\nShare this frequency with clients to connect.' };
                } catch(e) {
                    return { handled: true, output: 'Host error: ' + String(e) };
                }
                
            } else if (ksub === 'connect') {
                if (!args[1]) return { handled: true, output: usage('krystals connect <frequency> [pin]') };
                try {
                    var devName = await global.CylonKrystals.connect(args[1].toLowerCase(), args[2] || '');
                    return { handled: true, output: 'Connected to ' + devName + ' on frequency ' + args[1].toLowerCase() + '.' };
                } catch(e) {
                    return { handled: true, output: 'Connect error: ' + String(e) };
                }
                
            } else if (ksub === 'disconnect') {
                if (!args[1]) return { handled: true, output: usage('krystals disconnect <frequency>') };
                try {
                    var dMsg = await global.CylonKrystals.disconnect(args[1].toLowerCase());
                    return { handled: true, output: dMsg };
                } catch(e) {
                    return { handled: true, output: 'Disconnect error: ' + String(e) };
                }
            }
            return { handled: true, output: 'Unknown krystals subcommand.' };                  

        case 'pop':
          if (args[0]) {
              var popSub = args[0].toLowerCase();
              if (popSub === 'force') {
                  if (!args[1]) {
                      return { handled: true, output: 'PopForce: ' + (global.PopForce || 'hidden') };
                  }
                  var fVal = args[1].toLowerCase();
                  if (fVal !== 'visible' && fVal !== 'hidden') {
                      return { handled: true, output: usage('pop force <visible|hidden>') };
                  }
                  if (global.CylonPopManager) global.CylonPopManager.setPopForce(fVal);
                  return { handled: true, output: 'PopForce: ' + fVal };
              }
              if (popSub === 'align') {
                  if (!args[1]) {
                      return { handled: true, output: 'PopAlign: ' + (global.PopAlign || 'center') };
                  }
                  if (global.CylonPopManager) global.CylonPopManager.setPopAlign(args[1].toLowerCase());
                  return { handled: true, output: 'PopAlign: ' + args[1].toLowerCase() };
              }
              if (popSub === 'hide' || popSub === 'close') {
                  if (global.CylonPopManager) global.CylonPopManager.callHpop();
                  return { handled: true, output: '' };
              }
              if (popSub === 'status') {
                  return {
                      handled: true,
                      output: 'PopForce: ' + (global.PopForce || 'hidden') +
                              '\nPopUpVis: ' + (global.PopUpVis || 'hidden') +
                              '\nPopAlign: ' + (global.PopAlign || 'center')
                  };
              }
          }

          var popMatch = line.match(/^\s*pop\s+(\S+)\s+(.*)$/i);
          if (popMatch) {
              var posStr = popMatch[1].toLowerCase();
              var htmlStr = popMatch[2];
              if (global.CylonPopManager) {
                  global.CylonPopManager.callPopHtm(htmlStr, posStr);
              }
              return { handled: true, output: '' };
          }
          return { handled: true, output: usage('pop <center|click|cursor|full|Z-Hex> <html> | pop force <visible|hidden>') };
          
        case 'pwd':
          return { handled: true, output: dos.pwd() };

        case 'dir':
          result = await dos.dir(args[0]);
          return { handled: true, output: result.map(function (entry) {
            var bare = entry.name.replace(/^<|>$/g, '');
            var name = (bare.substring(bare.lastIndexOf('/') + 1)) + (entry.type === 'directory' ? '/' : '');
            return name + '  ' + entry.size + ' bytes  ' + (entry.timestamp || '') + (entry.readOnly ? '  [ro]' : '');
          }).join('\n') || '(empty)' };

        case 'ls':
        case 'list':
          result = await dos.list(args[0]);
          return { handled: true, output: result || '(empty)' };

        case 'cd':
        case 'chdir':
          result = await dos.chdir(args.join(' ') || '');
          return { handled: true, output: result };

        case 'mkdir':
        case 'md':
          if (!args[0]) return { handled: true, output: usage('mkdir <path>') };
          await dos.mkdir(args.join(' '));
          return { handled: true, output: 'Directory created.' };

        case 'rmdir':
        case 'rd':
          if (!args[0]) return { handled: true, output: usage('rmdir <path>') };
          await dos.rmdir(args.join(' '));
          return { handled: true, output: 'Directory removed.' };

        case 'echo':
          return { handled: true, output: args.join(' ') };

        case 'alpha':
          var targetDir = args[0] || '';
          var dirResult = await dos.dir(targetDir);
          
          var drivePrefix = '';
          var colonIdx = targetDir.indexOf(':');
          
          if (colonIdx !== -1) {
              drivePrefix = targetDir.substring(0, colonIdx + 1) + '/';
          } else {
              var pwdStr = dos.pwd();
              if (pwdStr !== '(no drive)') {
                  drivePrefix = pwdStr.substring(0, pwdStr.indexOf(':') + 1) + '/';
              }
          }

          var alphaOut = [];
          for (var i = 0; i < dirResult.length; i++) {
              var e = dirResult[i];
              // Ensure we are only reading files and skipping internal SYS files
              if (e.type === 'file' && e.name.indexOf('_dir.sys!') === -1) {
                  var fname = e.name.substring(e.name.lastIndexOf('/') + 1);
                  var fullPath = drivePrefix + e.name;
                  var val = await dos.load(fullPath);
                  
                  // Trim off trailing returns and condense multi-line values gracefully to stay terminal-friendly
                  val = String(val == null ? '' : val).trim().replace(/\r?\n/g, '\\n');
                  alphaOut.push(fname + ' = ' + val);
              }
          }
          if (!alphaOut.length) return { handled: true, output: '(no variables found)' };
          return { handled: true, output: alphaOut.join('\n') };

        case 'save':
        case 'write':
          if (typeof global.applyThemeFromAlpha === 'function' && /(^|\/)a\//i.test(args[0])) await global.applyThemeFromAlpha();
          if (args.length < 2) return { handled: true, output: usage('save <file> <text>') };
          await dos.save(args[0], args.slice(1).join(' '));
          return { handled: true, output: 'File saved.' };

        // === UPGRADED SMART LOAD / TYPE COMMANDS ===
        case 'load':
        case 'type':
          if (!args[0]) return { handled: true, output: usage((command === 'type' ? 'type' : 'load') + ' <file>') };
          var filePath = args.join(' ');
          result = await dos.load(filePath);
          
          if (result === null) return { handled: true, output: 'File not found.' };

          if (command === 'type') {
              return { handled: true, output: result }; // Strictly text dump
          }

          var lowerPath = filePath.toLowerCase();
          
          // Execute OS applications seamlessly
          if (lowerPath.endsWith('.htm') || lowerPath.endsWith('.html')) {
              await global.PageOpen(filePath);
              return { handled: true, output: 'Opened ' + filePath };
          } 
          // Evaluate pure JS natively
          else if (lowerPath.endsWith('.js')) {
              try {
                  var runFn = new Function(result);
                  runFn();
                  return { handled: true, output: 'Executed ' + filePath };
              } catch(e) {
                  return { handled: true, output: 'JS Error: ' + e.message };
              }
          } 
          // Pop image rendering inside a responsive OS Window
          else if (lowerPath.endsWith('.png') || lowerPath.endsWith('.jpg') || lowerPath.endsWith('.gif')) {
              var imgSrc = result.startsWith('data:image') ? result : filePath;
              if (global.CylonPopManager && typeof global.CylonPopManager.callPopHtm === 'function') {
                  global.CylonPopManager.callPopHtm('<div style="display:flex;align-items:center;justify-content:center;"><a href="gfx:hpop"><img style="max-width:85vw;max-height:75vh;image-rendering:pixelated;border:2px solid currentColor;display:block;" src="' + escapeAttr(imgSrc) + '"></a></div>', 'center');
              }
              return { handled: true, output: 'Displayed image ' + filePath };
          }
          // Fallback, display contents
          return { handled: true, output: result };

        case 'copy':
        case 'cp':
          if (args.length < 2) return { handled: true, output: usage('copy <src> <dst> [-k]') };
          
          // Case A: Copy FROM Clipboard TO File
          if (args[0] === '<c>') {
              if (!navigator.clipboard) return { handled: true, output: 'Error: [.4]Clipboard API not supported in this environment.[.]' };
              try {
                  var clipText = await navigator.clipboard.readText();
                  await dos.save(args[1], clipText);
                  return { handled: true, output: 'Copied clipboard to ' + args[1] };
              } catch (e) {
                  return { handled: true, output: 'Error reading clipboard: [.4]' + e.message + '[.]' };
              }
          } 
          // Case B: Copy FROM File TO Clipboard
          else if (args[1] === '<c>') {
              if (!navigator.clipboard) return { handled: true, output: 'Error: [.4]Clipboard API not supported in this environment.[.]' };
              try {
                  var fileText = await dos.load(args[0]);
                  if (fileText === null) return { handled: true, output: 'File not found.' };
                  await navigator.clipboard.writeText(fileText);
                  return { handled: true, output: 'Copied ' + args[0] + ' to clipboard.' };
              } catch (e) {
                  return { handled: true, output: 'Error writing to clipboard: [.4]' + e.message + '[.]' };
              }
          }
          
          // Default: Standard File-to-File DOS Copy
          result = await dos.copy(args[0], args[1], { keepFlags: !!flags.keep });
          return { handled: true, output: 'Copied to ' + result };

        case 'delete':
        case 'del':
        case 'rm':
          if (!args[0]) return { handled: true, output: usage('delete <file>') };
          await dos.delete(args.join(' '));
          return { handled: true, output: 'File deleted.' };

        case 'rename':
        case 'ren':
        case 'move':
        case 'mv':
          if (args.length < 2) return { handled: true, output: usage('rename <old> <new>') };
          await dos.rename(args[0], args.slice(1).join(' '));
          return { handled: true, output: 'Renamed.' };

        case 'exists':
          if (!args[0]) return { handled: true, output: usage('exists <path>') };
          result = await dos.exists(args.join(' '));
          return { handled: true, output: result ? 'TRUE' : 'FALSE' };

        case 'export':
          var targetDrive = null;
          var fileName = null;

          if (args.length >= 2) {
              targetDrive = args[0];
              fileName = args[1];
          } else if (args.length === 1) {
              fileName = args[0];
          }

          result = await dos.exportDrive(targetDrive, { compact: true });
          
          if (fileName === '<c>') {
              if (!navigator.clipboard) return { handled: true, output: 'Error: [.4]Clipboard API not supported in this environment.[.]' };
              try {
                  await navigator.clipboard.writeText(result);
                  return { handled: true, output: 'Drive exported to clipboard.' };
              } catch (e) {
                  return { handled: true, output: 'Error writing to clipboard: [.4]' + e.message + '[.]' };
              }
          } else if (fileName) {
            var blob = new Blob([result], { type: 'application/json' });
            var url = URL.createObjectURL(blob);
            var anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = fileName;
            anchor.click();
            setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
            return { handled: true, output: 'Drive exported to ' + fileName };
          }
          return { handled: true, output: result };

        case 'livecd':
          if (typeof LIVECD === 'undefined') {
            throw new Error('LIVECD is not defined (cylon.htm did not load)');
          }

          var lcdDrive = null;
          var lcdFile = null;
          if (args.length >= 2) {
            lcdDrive = args[0];
            lcdFile = args[1];
          } else if (args.length === 1) {
            lcdFile = args[0];
          } else {
            return { handled: true, output: usage('livecd [drive] <filename|<c>>') };
          }

          var exactFiles = [];
          var dirPrefixes = [];
          LIVECD.forEach(function (item) {
            var clean = String(item).replace(/^\/+/, '');
            if (clean.endsWith('/')) {
              dirPrefixes.push({ raw: item, dir: clean.slice(0, -1) });
            } else if (clean) {
              exactFiles.push({ raw: item, path: clean });
            }
          });

          var matched = Object.create(null);
          var entryCount = 0;

          var lcdJson = await dos.exportDrive(lcdDrive, {
            compact: true,
            filter: function (entry) {
              var p = entry.path;
              for (var i = 0; i < exactFiles.length; i++) {
                if (p === exactFiles[i].path) {
                  matched[exactFiles[i].raw] = true;
                  entryCount++;
                  return true;
                }
              }
              for (var j = 0; j < dirPrefixes.length; j++) {
                var d = dirPrefixes[j].dir;
                if (p === d || p.indexOf(d + '/') === 0) {
                  matched[dirPrefixes[j].raw] = true;
                  entryCount++;
                  return true;
                }
              }
              return false;
            }
          });

          var missing = [];
          LIVECD.forEach(function (item) {
            if (!matched[item]) missing.push(item);
          });
          var warn = missing.length ? ('Warning: missing on drive: ' + missing.join(', ') + '\n') : '';
          var stats = ' (' + entryCount + ' entries, ' + dos.formatSize(lcdJson.length) + ')';

          if (lcdFile === '<c>') {
            if (!navigator.clipboard) {
              return { handled: true, output: 'Error: [.4]Clipboard API not supported in this environment.[.]' };
            }
            try {
              await navigator.clipboard.writeText(lcdJson);
              return { handled: true, output: warn + 'Live CD exported to clipboard' + stats + '.' };
            } catch (e) {
              return { handled: true, output: 'Error writing to clipboard: [.4]' + e.message + '[.]' };
            }
          }

          var lcdBlob = new Blob([lcdJson], { type: 'application/json' });
          var lcdUrl = URL.createObjectURL(lcdBlob);
          var lcdAnchor = document.createElement('a');
          lcdAnchor.href = lcdUrl;
          lcdAnchor.download = lcdFile;
          lcdAnchor.click();
          setTimeout(function () { URL.revokeObjectURL(lcdUrl); }, 1000);
          return { handled: true, output: warn + 'Live CD exported to ' + lcdFile + stats };

        case 'fetchcd':
          if (typeof LIVECD === 'undefined' || typeof PAGES === 'undefined') {
            throw new Error('LIVECD/PAGES are not defined (cylon.htm did not load)');
          }

          var fcdDrive = null;
          var fcdFile = null;
          if (args.length >= 2) {
            fcdDrive = args[0];
            fcdFile = args[1];
          } else if (args.length === 1) {
            fcdFile = args[0];
          } else {
            return { handled: true, output: usage('fetchcd [drive] <filename|<c>>') };
          }

          var inlineExact = Object.create(null);
          inlineExact['cylon.cfg'] = true;
          var inlineDirs = ['a', 'cylon-theme'];

          var stubFiles = Object.create(null);
          var reqExact = [];
          var reqDirs = [];

          LIVECD.forEach(function (item) {
            var clean = String(item).replace(/^\/+/, '');
            if (clean.endsWith('/')) reqDirs.push({ raw: item, dir: clean.slice(0, -1) });
            else if (clean) { reqExact.push({ raw: item, path: clean }); stubFiles[clean] = true; }
          });
          PAGES.forEach(function (item) {
            var clean = String(item).replace(/^\/+/, '');
            if (clean && !clean.endsWith('/')) stubFiles[clean] = true;
          });

          function isInlinePath(p) {
            if (inlineExact[p]) return true;
            for (var i = 0; i < inlineDirs.length; i++) {
              var d = inlineDirs[i];
              if (p === d || p.indexOf(d + '/') === 0) return true;
            }
            return false;
          }

          var fcdMatched = Object.create(null);
          var rawJson = await dos.exportDrive(fcdDrive, {
            filter: function (entry) {
              var p = entry.path;
              if (p === 'a/gfxEditTarget') return false;
              if (isInlinePath(p) || stubFiles[p]) {
                for (var i = 0; i < reqExact.length; i++) {
                  if (p === reqExact[i].path) fcdMatched[reqExact[i].raw] = true;
                }
                for (var j = 0; j < reqDirs.length; j++) {
                  var d = reqDirs[j].dir;
                  if (p === d || p.indexOf(d + '/') === 0) fcdMatched[reqDirs[j].raw] = true;
                }
                return true;
              }
              return false;
            }
          });

          var parsedFcd = JSON.parse(rawJson);
          var inlineCount = 0;
          var stubCount = 0;
          var fcdEntries = (parsedFcd.entries || []).map(function (e) {
            if (e.type === 'directory' || isInlinePath(e.name)) {
              if (e.type === 'file') inlineCount++;
              return e;
            }
            stubCount++;
            return {
              name: e.name,
              type: 'file',
              fetch: true,
              size: e.size,
              timestamp: e.timestamp,
              readOnly: !!e.readOnly
            };
          });

          var fcdHead = JSON.stringify({
            format: dos.constants.FETCH_ARCHIVE_FORMAT,
            version: dos.constants.FETCH_ARCHIVE_VERSION,
            drive: parsedFcd.drive,
            created: new Date().toISOString()
          });
          var fcdLines = fcdEntries.map(function (e) { return JSON.stringify(e); });
          var fcdJson = fcdHead.slice(0, -1) + ',"entries":[\n' + fcdLines.join(',\n') + '\n]}';

          var fcdMissing = [];
          LIVECD.forEach(function (item) {
            if (!fcdMatched[item]) fcdMissing.push(item);
          });
          var fcdWarn = fcdMissing.length ? ('Warning: missing on drive: ' + fcdMissing.join(', ') + '\n') : '';
          var fcdStats = ' (' + inlineCount + ' inline, ' + stubCount + ' fetch, ' + dos.formatSize(fcdJson.length) + ')';

          if (fcdFile === '<c>') {
            if (!navigator.clipboard) {
              return { handled: true, output: 'Error: [.4]Clipboard API not supported in this environment.[.]' };
            }
            try {
              await navigator.clipboard.writeText(fcdJson);
              return { handled: true, output: fcdWarn + 'Fetch CD exported to clipboard' + fcdStats + '.' };
            } catch (e) {
              return { handled: true, output: 'Error writing to clipboard: [.4]' + e.message + '[.]' };
            }
          }

          var fcdBlob = new Blob([fcdJson], { type: 'application/json' });
          var fcdUrl = URL.createObjectURL(fcdBlob);
          var fcdAnchor = document.createElement('a');
          fcdAnchor.href = fcdUrl;
          fcdAnchor.download = fcdFile;
          fcdAnchor.click();
          setTimeout(function () { URL.revokeObjectURL(fcdUrl); }, 1000);
          return { handled: true, output: fcdWarn + 'Fetch CD exported to ' + fcdFile + fcdStats };

        case 'import':
          if (!args[0]) return { handled: true, output: usage('import <file|<c>> [type] [drive]') };
          var fileArg = args[0];
          var typeArg = args[1];
          var driveArg = args[2];
          
          var rawText = line.replace(/^\s*\S+\s*/, '').trim();

          var mnts = await dos.mounts();
          var targetDrive = null;
          var actualType = null;
          
          if (typeArg && driveArg && fileArg.charAt(0) !== '{') {
              var existingMount = mnts.find(function(m) { return m.name === driveArg; });
              actualType = existingMount ? existingMount.type : typeArg.toLowerCase();
              targetDrive = driveArg;
          } else {
              var currentMount = mnts.find(function(m) { return m.current; });
              actualType = currentMount ? currentMount.type : null;
          }

          if (fileArg.toLowerCase().endsWith('.gfx') && actualType === 'idb') {
              return { handled: true, output: 'Error: [.4]Security Violation: .gfx files cannot be flashed to IndexedDB.[.]' };
          }
          if (fileArg.toLowerCase().endsWith('.json') && actualType === 'ls') {
              return { handled: true, output: 'Error: [.4]Security Violation: .json files cannot be flashed to localStorage.[.]' };
          }

          if (fileArg === '<c>') {
              if (!navigator.clipboard) return { handled: true, output: 'Error: [.4]Clipboard API not supported in this environment.[.]' };
              try {
                  rawText = await navigator.clipboard.readText();
                  if (!rawText) throw new Error("Clipboard is empty.");
              } catch (e) {
                  return { handled: true, output: 'Error reading clipboard: [.4]' + e.message + '[.]' };
              }
          } else if (fileArg.charAt(0) !== '{') {
            var isFile = false;
            try { isFile = await dos.exists(fileArg); } catch (e) {}
            
            if (isFile) {
                rawText = await dos.load(fileArg);
            } else {
                var res = await fetch(fileArg, { cache: 'no-store' });
                if (!res.ok) throw new Error('cannot load ' + fileArg + ': HTTP ' + res.status);
                rawText = await res.text();
            }
          }
          
          if (typeArg && driveArg && fileArg.charAt(0) !== '{') {
              typeArg = typeArg.toLowerCase();
              if (typeArg === 'idb') {
                  var parts = await dos.partitions();
                  if (!parts.some(function(p) { return p.name === driveArg; })) {
                      await dos.createPartition(driveArg);
                  }
              }
              mnts = await dos.mounts();
              if (!mnts.some(function(m) { return m.name === driveArg; })) {
                  var mountSource = (typeArg === 'ram') ? 'ram:' : driveArg;
                  await dos.mount(mountSource, driveArg, { type: typeArg });
              }
          }
          
          await dos.importDrive(rawText, { drive: targetDrive });
          return { handled: true, output: 'Drive imported' + (targetDrive ? ' to ' + targetDrive + ':/' : '.') };

        default:
          return { handled: false };
      }
    } catch (error) {
    	global.CylonLastError = errorText(error);
      return { handled: true, ok: false, output: errorText(error) };
    }
  }

  /* ------------------------------------------------------------------ */
  /* Local application/window manager                                   */
  /* ------------------------------------------------------------------ */

  var openPages = Object.create(null);
  var activePage = null;

  function pageContainer() {
    return document.getElementById('browser-layer-container');
  }

  function pageName(filename) {
    return String(filename || '').replace(/^.*\//, '');
  }

  function pageTitle(filename, title) {
    return title || pageName(filename)
      .replace(/\.(html?|HTML?)$/, '')
      .replace(/[-_]+/g, ' ')
      .toUpperCase();
  }

  function resolveFaviconUrl(href) {
    if (!href) return '';
    href = String(href).trim();
    if (!href) return '';
    if (/^(data:|blob:|https?:\/\/)/i.test(href)) return href;

    var base = (typeof global.getHostBasePath === 'function')
      ? global.getHostBasePath().replace(/\/+$/, '')
      : '';
    if (!base) return href;

    if (href.charAt(0) === '/') return base + href;
    return base + '/' + href.replace(/^\.\//, '');
  }

  function extractFaviconFromHtml(html) {
    try {
      var doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
      var link = doc.querySelector('link[rel~="icon"], link[rel="shortcut icon"]');
      return link ? resolveFaviconUrl(link.getAttribute('href')) : '';
    } catch (e) {
      return '';
    }
  }

  function updateTaskbar() {
    if (typeof global.hideTaskbarTooltip === 'function') {
      global.hideTaskbarTooltip();
    }

    var cmdBtn = document.getElementById('os-cmd-btn');
    if (cmdBtn) {
      cmdBtn.classList.toggle('active', activePage === null);
    }

    var taskbar = document.getElementById('taskbar-app-list');
    if (!taskbar) return;

    taskbar.innerHTML = '';

    Object.keys(openPages).forEach(function (filename) {
      var frame = openPages[filename];
      var title = frame.dataset.title || filename;
      var iconSrc = frame.dataset.icon || global.QANDY_FALLBACK_ICON;

      var button = document.createElement('div');
      button.className = 'taskbar-app-tab';
      button.setAttribute('role', 'button');
      button.setAttribute('aria-label', title);
      if (filename === activePage) {
        button.classList.add('active');
      }

      var img = document.createElement('img');
      img.width = 32;
      img.height = 32;
      img.alt = title;
      img.src = iconSrc;
      img.style.imageRendering = 'pixelated';
      img.style.display = 'block';
      img.onerror = function () {
        this.onerror = null;
        this.src = global.QANDY_FALLBACK_ICON;
      };
      button.appendChild(img);

      if (typeof global.bindTaskbarTooltip === 'function') {
        global.bindTaskbarTooltip(button, title);
      }

      button.onclick = function (e) {
        if (e) e.stopPropagation();

        if (filename !== activePage) {
          global.showPage(filename);
        } else {
          if (global.CylonPopManager && typeof global.CylonPopManager.showContextMenu === 'function') {
            global.CylonPopManager.showContextMenu(e, [
              { label: 'Switch to ' + title, action: () => { if (typeof window.hpop === 'function') window.hpop(); } },
              { label: 'Close ' + title, action: () => global.PageClose(filename) }
            ]);
          } else {
            global.PageClose(filename);
          }
        }
      };

      taskbar.appendChild(button);
    });
  }

global.showTerminal = function () {
    var video = document.getElementById('video-layer');
    var container = pageContainer();

    if (video) video.style.display = 'flex';
    if (container) container.style.display = 'none';

    if (typeof global.switchKeyboardContext === 'function') {
        global.switchKeyboardContext('__terminal__');
    }

    document.body.classList.remove('app-mode');

    Object.keys(openPages).forEach(function (filename) {
      openPages[filename].classList.remove('active');
    });

    activePage = null;

    if (global.CylonPopManager && typeof global.CylonPopManager.switchContext === 'function') {
      global.CylonPopManager.switchContext('__terminal__');
    }

    updateTaskbar();
    if (typeof global.setOSMode === 'function') global.setOSMode('terminal');
  };

  global.showPage = function (filename) {
    var video = document.getElementById('video-layer');
    var container = pageContainer();
    var frame = openPages[filename];

    if (!frame) return;

    if (video) video.style.display = 'none';
    if (container) container.style.display = 'block';

    if (typeof global.switchKeyboardContext === 'function') {
        global.switchKeyboardContext(filename);
    }

    document.body.classList.add('app-mode');

    activePage = filename;

    Object.keys(openPages).forEach(function (name) {
      var isActive = (name === filename);
      openPages[name].classList.toggle('active', isActive);
      
      if (isActive && openPages[name].contentWindow) {
          openPages[name].contentWindow.postMessage({ type: 'QANDY_PAGE_ACTIVATED' }, (window.location.origin && window.location.origin !== "null" ? window.location.origin : "*"));
      }
    });
    
    if (typeof global.hideFullKeyboard === 'function') {
      global.hideFullKeyboard();
    }

    if (global.CylonPopManager && typeof global.CylonPopManager.switchContext === 'function') {
      global.CylonPopManager.switchContext(filename);
    }

    updateTaskbar();
    
    if (typeof global.setOSMode === 'function') {
        if (document.activeElement === frame) {
            global.setOSMode('app');
        } else {
            global.setOSMode('app-cli');
        }
    }
  };

  global.PageOpen = async function (filename, title, launchParams) {
    var rawSpec = String(filename || '').trim();
    filename = pageName(rawSpec).replace(/^[A-Za-z0-9_.-]+:/, '');

    if (!/\.html?$/i.test(filename)) {
      throw new Error('Not an HTML application: ' + filename);
    }

    var pendingParams = launchParams ||
      (global._pendingAppLaunchParams && global._pendingAppLaunchParams[filename]) ||
      null;
    if (global._pendingAppLaunchParams && global._pendingAppLaunchParams[filename]) {
      delete global._pendingAppLaunchParams[filename];
    }

    if (openPages[filename]) {
      global.showPage(filename);
      if (pendingParams && openPages[filename].contentWindow) {
        var existingOrigin = (window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
        openPages[filename].contentWindow.postMessage({ type: 'QANDY_LAUNCH_PARAMS', params: pendingParams }, existingOrigin);
      }
      return;
    }

    if (!global.CylonDOS) {
      throw new Error('CylonDOS is not available');
    }

    var html = await global.CylonDOS.load(rawSpec);
    if (html === null && rawSpec === filename) {
      try {
        var mnts = await global.CylonDOS.mounts();
        if (mnts.some(function (m) { return m.name === 'cylon'; })) {
          html = await global.CylonDOS.load('cylon:' + filename);
        }
      } catch (e) {}
    }

    if (html === null) {
      throw new Error('Application not found on the mounted drive: ' + rawSpec);
    }

    var frame = document.createElement('iframe');

    frame.className = 'page-frame';
    frame.tabIndex = 0;
    frame.dataset.title = pageTitle(filename, title);
    frame.dataset.filename = filename;
    frame.dataset.icon = extractFaviconFromHtml(html) || global.QANDY_FALLBACK_ICON;

    frame.addEventListener('load', function () {
      try {
        var doc = frame.contentDocument;
        if (doc) {
          var link = doc.querySelector('link[rel~="icon"], link[rel="shortcut icon"]');
          if (link) {
            var resolved = resolveFaviconUrl(link.getAttribute('href'));
            if (resolved && frame.dataset.icon !== resolved) {
              frame.dataset.icon = resolved;
              updateTaskbar();
            }
          }
        }
      } catch (e) {}

      if (pendingParams && frame.contentWindow) {
        var origin = (window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
        frame.contentWindow.postMessage({ type: 'QANDY_LAUNCH_PARAMS', params: pendingParams }, origin);
      }
    });

    frame.srcdoc = html;

    var container = pageContainer();
    if (!container) {
      throw new Error('Browser container (#browser-layer-container) is not available');
    }

    openPages[filename] = frame;
    container.appendChild(frame);
    global.showPage(filename);
  };

  global.PageClose = function (filename) {
    filename = pageName(filename);

    var frame = openPages[filename];
    if (!frame) return;

    if (global.CylonPopManager && typeof global.CylonPopManager.removeContext === 'function') {
      global.CylonPopManager.removeContext(filename);
    }

    if (typeof global.setKeyboardKeycaps === 'function') {
        global.setKeyboardKeycaps(null, filename);
    }

    frame.remove();
    delete openPages[filename];

    if (activePage === filename) {
      var remaining = Object.keys(openPages);

      if (remaining.length) {
        global.showPage(remaining[remaining.length - 1]);
      } else {
        global.showTerminal();
      }
    } else {
      updateTaskbar();
    }
  };

  global.handleCylonCommand = handleCylonCommand;
  global.parseCylonArgs = parseArgs;

  window.cycleActivePage = function() {
      var pages = Object.keys(openPages);
      if (pages.length === 0) return; // Nothing to cycle

      if (activePage === null) {
          // We are on the terminal, go to the first open app
          global.showPage(pages[0]);
      } else {
          var idx = pages.indexOf(activePage);
          if (idx === pages.length - 1) {
              // We are at the end of the app list, return to terminal
              global.showTerminal();
          } else {
              // Go to the next app in the list
              global.showPage(pages[idx + 1]);
          }
      }
  };
})(typeof window !== 'undefined' ? window : globalThis);


(function() {
    "use strict";

    const SAFE_POP_TAGS = new Set([
        'a', 'abbr', 'b', 'blockquote', 'br', 'center', 'code', 'dd', 'del',
        'div', 'dl', 'dt', 'em', 'font', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'hr', 'i', 'img', 'li', 'ol', 'p', 'pre', 's', 'small', 'span',
        'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'th', 'thead', 'tr',
        'u', 'ul'
    ]);

    const BLOCKED_POP_TAGS = new Set([
        'script', 'style', 'noscript', 'template', 'iframe', 'frame', 'frameset',
        'object', 'embed', 'applet', 'svg', 'math', 'meta', 'base', 'link',
        'form', 'input', 'textarea', 'select', 'button', 'option'
    ]);

    const SAFE_POP_ATTRS = new Set([
        'align', 'alt', 'border', 'cellpadding', 'cellspacing', 'color',
        'colspan', 'height', 'rowspan', 'size', 'style', 'title', 'width'
    ]);

    const SAFE_IMG_URL_RE = /^(?:https?:\/\/|data:image\/(?:png|gif|jpe?g|webp|bmp|x-icon|svg\+xml);|blob:)/i;
    const SAFE_PROXY_INPUT_TYPES = new Set(['text', 'password', 'email', 'tel', 'url', 'search', 'number', 'textarea']);

    function randomNonce() {
        const bytes = new Uint8Array(16);
        if (window.crypto && window.crypto.getRandomValues) {
            window.crypto.getRandomValues(bytes);
        } else {
            for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
        }
        return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }

    function sanitizeCssVal(val, fallback) {
        if (!val || typeof val !== 'string') return fallback;
        const clean = val.replace(/[;{}<>"'`]/g, '').trim();
        return clean || fallback;
    }

    function sanitizeInlineStyle(styleStr) {
        if (!styleStr) return '';
        const lower = styleStr.toLowerCase();
        if (lower.includes('expression(') || lower.includes('javascript:') ||
            lower.includes('behavior:') || lower.includes('-moz-binding') ||
            lower.includes('url(')) {
            return '';
        }
        return styleStr;
    }

    function resolveImgSrc(rawSrc) {
        const s = String(rawSrc || '').trim();
        if (!s) return null;
        if (SAFE_IMG_URL_RE.test(s)) return s;
        if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
            try {
                const abs = new URL(s, window.location.href).href;
                if (SAFE_IMG_URL_RE.test(abs)) return abs;
            } catch (e) {}
        }
        return null;
    }

    function sanitizePopHtml(html) {
        const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');

        function cleanNode(node) {
            const children = Array.from(node.childNodes);
            for (const child of children) {
                if (child.nodeType === Node.TEXT_NODE) continue;
                if (child.nodeType !== Node.ELEMENT_NODE) {
                    node.removeChild(child);
                    continue;
                }
                const tag = child.tagName.toLowerCase();
                if (BLOCKED_POP_TAGS.has(tag)) {
                    node.removeChild(child);
                    continue;
                }
                cleanNode(child);

                if (!SAFE_POP_TAGS.has(tag)) {
                    while (child.firstChild) node.insertBefore(child.firstChild, child);
                    node.removeChild(child);
                    continue;
                }

                for (const attr of Array.from(child.attributes)) {
                    const name = attr.name.toLowerCase();
                    if (name.startsWith('on')) {
                        child.removeAttribute(attr.name);
                        continue;
                    }
                    if (tag === 'a' && name === 'href') {
                        const href = attr.value.trim();
                        if (/^gfx:/i.test(href)) {
                            child.setAttribute('href', 'gfx:' + href.slice(4));
                        } else {
                            child.removeAttribute('href');
                        }
                        continue;
                    }
                    if (tag === 'img' && name === 'src') {
                        const safeSrc = resolveImgSrc(attr.value);
                        if (safeSrc) child.setAttribute('src', safeSrc);
                        else child.removeAttribute('src');
                        continue;
                    }
                    if (name === 'style') {
                        const safeStyle = sanitizeInlineStyle(attr.value);
                        if (safeStyle) child.setAttribute('style', safeStyle);
                        else child.removeAttribute('style');
                        continue;
                    }
                    if (!SAFE_POP_ATTRS.has(name)) {
                        child.removeAttribute(attr.name);
                    }
                }
            }
        }

        cleanNode(doc.body);
        return doc.body.innerHTML;
    }

    function buildPopFrameSrcdoc(sanitizedHtml) {
        const nonce = randomNonce();
        const c = window.CylonColors || {};
        const menuBg = sanitizeCssVal(c.MenuBgColor, '#111');
        const menuFg = sanitizeCssVal(c.MenuFgColor, '#aaa');
        const fontFace = sanitizeCssVal(c.Font, 'monospace');
        const htmlLink = sanitizeCssVal(c.HtmlLink, '#0066cc');
        const htmlVisited = sanitizeCssVal(c.HtmlVisited, '#800080');
        const htmlHover = sanitizeCssVal(c.HtmlHover, '#00aaff');
        const htmlActive = sanitizeCssVal(c.HtmlActive, '#ff0000');

        const prefix =
            `<!DOCTYPE html><html><head><meta charset="UTF-8">` +
            `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: http: data: blob:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">` +
            `<style>` +
            `:root{` +
                `--menu-bg:${menuBg};--menu-fg:${menuFg};--font-face:${fontFace},monospace;` +
                `--html-link:${htmlLink};--html-visited:${htmlVisited};--html-hover:${htmlHover};--html-active:${htmlActive};` +
            `}` +
            `html,body{margin:0;padding:0;background:transparent;color:var(--menu-fg);font-family:var(--font-face);font-size:14px;overflow:hidden;}` +
            `#pop-root{display:block;width:max-content;max-width:100%;box-sizing:border-box;}` +
            `a{color:var(--menu-fg);text-decoration:underline;cursor:pointer;}` +
            `a:visited{color:var(--menu-fg);}` +
            `a:hover{opacity:0.8;}` +
            `a:active{opacity:0.6;}` +
            `</style></head><body><div id="pop-root">`;

        const suffix =
            `</div><script nonce="${nonce}">` +
            `(function(){` +
                `var lastW=0,lastH=0;` +
                `function report(){` +
                    `var root=document.getElementById('pop-root');if(!root)return;` +
                    `var r=root.getBoundingClientRect();` +
                    `var w=Math.ceil(Math.max(r.width,root.scrollWidth));` +
                    `var h=Math.ceil(Math.max(r.height,root.scrollHeight));` +
                    `if(w!==lastW||h!==lastH){lastW=w;lastH=h;` +
                        `window.parent.postMessage({type:'resize',width:w,height:h},'*');` +
                    `}` +
                `}` +
                `document.addEventListener('click',function(e){` +
                    `var a=e.target&&e.target.closest?e.target.closest('a'):null;` +
                    `if(!a)return;` +
                    `var href=a.getAttribute('href')||'';` +
                    `e.preventDefault();` +
                    `if(/^gfx:/i.test(href)){` +
                        `window.parent.postMessage({type:'gfx',cmd:href.slice(4)},'*');` +
                    `}` +
                `});` +
                `if(typeof ResizeObserver!=='undefined'){` +
                    `new ResizeObserver(report).observe(document.getElementById('pop-root'));` +
                `}` +
                `window.addEventListener('load',report);` +
                `report();` +
            `})();` +
            `</script></body></html>`;

        return prefix + sanitizedHtml + suffix;
    }

    const CylonPopManager = {
        activeContext: null,
        pendingPop: null,
        activeContextKey: '__terminal__',
        pageStates: Object.create(null),
        isTaskbarMenu: false,
        isMenuOpen: false,
        menuElements: [],
        menuActions: [],
        selectedIndex: 0,

        init: function() {
            try {
                if (window.parent && window.parent !== window) {
                    if (window.location.pathname.includes('command')) {
                        this.activeContext = 'terminal';
                    } else if (window.location.pathname.includes('desktop')) {
                        this.activeContext = 'desktop';
                    }
                }
            } catch (e) {}

            if (window.PopAlign === undefined) window.PopAlign = 'center';
            if (window.PopUpVis === undefined) window.PopUpVis = 'hidden';
            if (window.PopForce === undefined) window.PopForce = 'hidden';
            window.PopUserTouched = false;
            window.PUV = null;

            window.addEventListener('message', (e) => this.handlePopMessage(e));
            window.addEventListener('resize', () => this.repositionActivePop());
            if (typeof MutationObserver !== 'undefined' && document.body) {
                new MutationObserver(() => this.repositionActivePop())
                    .observe(document.body, { attributes: true, attributeFilter: ['class'] });
            }
            const refit = () => this.repositionActivePop();
            document.addEventListener('transitionend', (ev) => {
                const id = ev.target && ev.target.id;
                if (id === 'kb-overlay' || id === 'input-bar' || id === 'screen-wrapper') refit();
            }, true);
            if (typeof MutationObserver !== 'undefined' && document.body) {
                let settleTimer = null;
                new MutationObserver(() => {
                    clearTimeout(settleTimer);
                    settleTimer = setTimeout(refit, 450);
                }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
            }
            this.exposePopFunctions();
        },

        getContextState: function(key) {
            key = key || this.activeContextKey || '__terminal__';
            if (!this.pageStates[key]) {
                this.pageStates[key] = {
                    mode: 'none', // 'none' | 'htm' | 'menu' | 'input'
                    visible: false,
                    popForce: 'hidden',
                    popAlign: 'center',
                    pos: 'center',
                    isMenuOpen: false,
                    menuElements: [],
                    menuActions: [],
                    selectedIndex: 0,
                    sanitizedHtml: '',
                    inputState: null,
                    fragment: null,
                    lastClickZ: -1
                };
            }
            return this.pageStates[key];
        },

        getContextKeyFromSource: function(sourceWin) {
            if (sourceWin && sourceWin !== window && sourceWin !== window.parent) {
                const frames = document.querySelectorAll('iframe.page-frame');
                for (let i = 0; i < frames.length; i++) {
                    if (frames[i].contentWindow === sourceWin) {
                        return frames[i].dataset.filename || this.activeContextKey;
                    }
                }
            }
            return this.activeContextKey || '__terminal__';
        },

        isPopupVisible: function() {
            if (this.isTaskbarMenu) return true;
            const st = this.getContextState(this.activeContextKey);
            return !!st.visible;
        },

        isPopInputOpen: function(key) {
            const st = this.getContextState(key || this.activeContextKey);
            return st.mode === 'input' && st.visible;
        },

        isMenuOpenForWindow: function(win) {
            const key = this.getContextKeyFromSource(win);
            if (this.isTaskbarMenu && key === this.activeContextKey) return true;
            const st = this.getContextState(key);
            return !!st.isMenuOpen;
        },

        syncGlobalsFromActive: function() {
            const st = this.getContextState(this.activeContextKey);
            window.PopForce = st.popForce;
            window.PopAlign = st.popAlign;
            window.PopUpVis = (this.isTaskbarMenu || st.visible) ? 'visible' : 'hidden';

            if (!this.isTaskbarMenu) {
                this.isMenuOpen = st.isMenuOpen;
                this.menuElements = st.menuElements;
                this.menuActions = st.menuActions;
                this.selectedIndex = st.selectedIndex;
            }

            const vis = this.isTaskbarMenu || st.visible;
            window.popupActive = vis;
            const shield = document.getElementById('qandy-popup-shield');
            if (shield) shield.style.display = vis ? 'block' : 'none';
        },

        saveActiveDOMToState: function() {
            const st = this.getContextState(this.activeContextKey);
            const popEl = document.getElementById('cylon-pop');
            if (!popEl || !st.visible || st.isMenuOpen) return;

            if (st.mode === 'input' && popEl.childNodes.length > 0) {
                const frag = document.createDocumentFragment();
                while (popEl.firstChild) {
                    frag.appendChild(popEl.firstChild);
                }
                st.fragment = frag;
            }
        },

        renderContextState: function(key) {
            const st = this.getContextState(key);
            clearTimeout(window.PUV);
            window.PopUserTouched = false;

            if (st.visible && st.mode === 'input' && st.fragment) {
                this.mountPopNode(st.fragment, st.pos);
                st.fragment = null;
            } else if (st.visible && st.mode === 'htm' && st.sanitizedHtml !== null) {
                this.mountPopFrame(st.sanitizedHtml, st.pos);
            } else {
                const popEl = document.getElementById('cylon-pop');
                if (popEl) popEl.innerHTML = '';
                const popWrapper = document.getElementById('cylon-pop-wrapper');
                if (popWrapper) popWrapper.style.visibility = 'hidden';
            }
            this.syncGlobalsFromActive();
        },

        switchContext: function(newKey) {
            newKey = newKey || '__terminal__';
            if (newKey === this.activeContextKey && !this.isTaskbarMenu) return;

            if (this.isTaskbarMenu) {
                this.isTaskbarMenu = false;
                this.isMenuOpen = false;
                this.menuElements = [];
                this.menuActions = [];
                this.selectedIndex = 0;
                const popEl = document.getElementById('cylon-pop');
                if (popEl) popEl.innerHTML = '';
            } else {
                const oldState = this.getContextState(this.activeContextKey);
                if (oldState.isMenuOpen) {
                    oldState.mode = 'none';
                    oldState.visible = false;
                    oldState.isMenuOpen = false;
                    oldState.menuElements = [];
                    oldState.menuActions = [];
                    oldState.selectedIndex = 0;
                    oldState.fragment = null;
                    const popEl = document.getElementById('cylon-pop');
                    if (popEl) popEl.innerHTML = '';
                } else {
                    this.saveActiveDOMToState();
                }
            }

            if (window.proxyInputInPopup) {
                window.proxyInputInPopup = false;
                window.proxyInputMask = false;
                if (typeof window.hideFullKeyboard === 'function') window.hideFullKeyboard();
                if (typeof window.setOSMode === 'function') {
                    window.setOSMode(newKey === '__terminal__' ? 'terminal' : 'app');
                }
            }

            this.activeContextKey = newKey;
            this.renderContextState(newKey);
        },

        removeContext: function(key) {
            if (!key) return;
            if (key === this.activeContextKey) {
                this.isTaskbarMenu = false;
                this.callHpopForContext(key);
            } else {
                const st = this.pageStates[key];
                if (st && st.mode === 'input' && st.inputState) {
                    this.notifyInputClosed(st.inputState);
                }
            }
            delete this.pageStates[key];
        },

        getViewportBounds: function() {
            // Use the FINAL layout implied by the current state, never live
            // getBoundingClientRect() values: the input bar and keyboard slide with a
            // 0.4s transform transition, so their on-screen rects are stale for the
            // whole animation (this made the popup get cut in half after closing the
            // keyboard). offsetHeight ignores transforms, so it is always the settled size.
            let maxBottom = window.innerHeight;
            let maxRight = window.innerWidth;

            const inputBar = document.getElementById('input-bar');
            const kbOverlay = document.getElementById('kb-overlay');
            const kbOpen = document.body.classList.contains('kb-open');

            const barH = inputBar ? inputBar.offsetHeight : 0;
            const kbH = (kbOpen && kbOverlay) ? kbOverlay.offsetHeight : 0;

            maxBottom = Math.max(0, window.innerHeight - barH - kbH);
            return { maxRight, maxBottom };
        },

        handlePopMessage: function(e) {
            if (!e.data || typeof e.data !== 'object') return;
            const { type } = e.data;

            // 1. Messages coming strictly from the sandboxed null-origin pop-frame
            if (type === 'resize' || type === 'gfx') {
                const popFrame = document.getElementById('pop-frame');
                if (!popFrame || e.source !== popFrame.contentWindow || e.origin !== 'null') return;

                if (type === 'resize') {
                    const st = this.getContextState(this.activeContextKey);
                    if (st.mode !== 'htm' || !st.visible || this.isTaskbarMenu) return;

                    // Remember the iframe's natural content size so it can be re-clamped
                    // (e.g. when the keyboard opens/closes) without a new report.
                    this.popContentSize = {
                        width: Math.max(1, Number(e.data.width) || 1),
                        height: Math.max(1, Number(e.data.height) || 1)
                    };
                    this.applyPopFrameSize();

                    const popEl = document.getElementById('cylon-pop');
                    if (popEl) {
                        this.applyPopPosition(popEl, st.pos);
                        popEl.style.visibility = 'visible';
                    }
                    return;
                }

                if (type === 'gfx') {
                    const cmd = String(e.data.cmd || '').trim();
                    if (cmd.toLowerCase() === 'hpop') {
                        window.hpop();
                        return;
                    }
                    const origin = (window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
                    const activeFrame = document.querySelector('.page-frame.active');
                    if (activeFrame && activeFrame.contentWindow) {
                        activeFrame.contentWindow.postMessage({ type: 'gfx', cmd: cmd }, origin);
                    } else {
                        window.postMessage({ type: 'gfx', cmd: cmd }, origin);
                    }
                    if (window.PopForce !== 'visible') {
                        window.hpop();
                    }
                    return;
                }
            }

            // 2. OS/App control messages coming only from parent/self or active page-frame apps
            if (window.location.origin !== 'null' && e.origin !== window.location.origin) return;
            const isKnownPageFrame = Array.from(document.querySelectorAll('iframe.page-frame')).some(f => f.contentWindow === e.source);
            if (e.source !== window && e.source !== window.parent && !isKnownPageFrame) return;

            const key = this.getContextKeyFromSource(e.source);

            const translatePosFromSource = (pos) => {
                if (pos && typeof pos === 'object' && e.source && e.source !== window && e.source !== window.parent) {
                    const frames = document.querySelectorAll('iframe.page-frame');
                    for (let i = 0; i < frames.length; i++) {
                        if (frames[i].contentWindow === e.source) {
                            const fRect = frames[i].getBoundingClientRect();
                            const copy = Object.assign({}, pos);
                            if (typeof copy.x === 'number') copy.x += fRect.left;
                            if (typeof copy.y === 'number') copy.y += fRect.top;
                            return copy;
                        }
                    }
                }
                return pos;
            };

            if (type === 'CYLON_POP_HTM') {
                this.callPopHtmForContext(key, e.data.html, translatePosFromSource(e.data.position));
            } else if (type === 'CYLON_POP_HIDE') {
                this.callHpopForContext(key);
            } else if (type === 'CYLON_POP_WEB') {
                this.callPopWeb(e.data.url);
            } else if (type === 'CYLON_POP_WEB_HIDE') {
                this.callHpopWeb();
            } else if (type === 'CYLON_POP_ALIGN') {
                this.setPopAlignForContext(key, e.data.align);
            } else if (type === 'CYLON_POP_FORCE') {
                this.setPopForceForContext(key, e.data.force);
            } else if (type === 'CYLON_POP_INPUT') {
                const cfg = Object.assign({}, e.data.config || {});
                if (cfg.position) cfg.position = translatePosFromSource(cfg.position);
                if (cfg.pos) cfg.pos = translatePosFromSource(cfg.pos);
                this.callPopInputForContext(key, cfg, null, e.source, e.data.requestId);
            } else if (type === 'CYLON_POP_INPUT_HIDE') {
                this.hidePopInputForContext(key);
            } else if (type === 'CYLON_POP_INPUT_UPDATE') {
                this.updatePopInputForContext(key, e.data.patch || {});
            } else if (type === 'CYLON_POP_CLIPBOARD') {
                this.callPopClipboardForContext(key, e.data.text, e.data.message);
            }
        },

        callPopHtmForContext: function(key, html, pos) {
            if (!html) return;
            key = key || this.activeContextKey;
            const st = this.getContextState(key);

            // Popup (popHtm) is disabled while popInput is open (one or the other, never both)
            if (st.mode === 'input' && st.visible) return;

            if (window.parent && window.parent !== window && typeof window.parent.popHtm === 'function' && window.parent.popHtm !== window.popHtm) {
                window.parent.popHtm(html, pos);
                return;
            }

            const sanitized = sanitizePopHtml(html);

            st.mode = 'htm';
            st.visible = true;
            st.isMenuOpen = false;
            st.menuElements = [];
            st.menuActions = [];
            st.selectedIndex = 0;
            st.pos = pos || st.popAlign || 'center';
            st.sanitizedHtml = sanitized;
            st.inputState = null;
            st.fragment = null;
            st.lastClickZ = (window.lastClickZ !== undefined && window.lastClickZ !== -1)
                ? window.lastClickZ
                : (window.lastClickedZ !== undefined ? window.lastClickedZ : -1);

            if (key === this.activeContextKey && !this.isTaskbarMenu) {
                clearTimeout(window.PUV);
                window.PopUserTouched = false;
                this.mountPopFrame(sanitized, st.pos);
                this.syncGlobalsFromActive();
            }
        },

        callPopHtm: function(html, pos) {
            this.callPopHtmForContext(this.activeContextKey, html, pos);
        },

        notifyInputClosed: function(inputState) {
            if (!inputState) return;
            if (typeof inputState.onClose === 'function') {
                try { inputState.onClose(); } catch (e) {}
            }
            if (inputState.sourceWin && inputState.requestId && inputState.sourceWin !== window) {
                const origin = (window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
                try {
                    inputState.sourceWin.postMessage({
                        type: 'CYLON_POP_INPUT_CLOSED',
                        requestId: inputState.requestId
                    }, origin);
                } catch (e) {}
            }
        },

        resetProxyInputIfActive: function(key) {
            if (key === this.activeContextKey && window.proxyInputInPopup) {
                window.proxyInputInPopup = false;
                window.proxyInputMask = false;
                window.proxyInputQandyCode = false;
                window.proxyInputType = 'text';
                window.proxyInputMaxLen = null;
                if (typeof window.hideFullKeyboard === 'function') window.hideFullKeyboard();
                if (typeof window.setOSMode === 'function') {
                    window.setOSMode(key === '__terminal__' ? 'terminal' : 'app');
                }
            }
        },

        hidePopInputForContext: function(key) {
            key = key || this.activeContextKey;
            const st = this.getContextState(key);
            if (st.mode !== 'input') return;
            this.callHpopForContext(key);
        },

        callHpopForContext: function(key) {
            key = key || this.activeContextKey;

            if (window.parent && window.parent !== window && typeof window.parent.hpop === 'function' && window.parent.hpop !== window.hpop) {
                window.parent.hpop();
                return;
            }

            if (this.isTaskbarMenu && key === this.activeContextKey) {
                this.isTaskbarMenu = false;
                this.isMenuOpen = false;
                this.menuElements = [];
                this.menuActions = [];
                this.selectedIndex = 0;
                this.renderContextState(this.activeContextKey);
                return;
            }

            const st = this.getContextState(key);
            if (st.mode === 'input') {
                this.notifyInputClosed(st.inputState);
                this.resetProxyInputIfActive(key);
                st.popForce = 'hidden';
            }

            st.mode = 'none';
            st.visible = false;
            st.isMenuOpen = false;
            st.menuElements = [];
            st.menuActions = [];
            st.selectedIndex = 0;
            st.sanitizedHtml = '';
            st.inputState = null;
            st.fragment = null;

            if (key === this.activeContextKey) {
                clearTimeout(window.PUV);
                window.PopUserTouched = false;
                const popEl = document.getElementById('cylon-pop');
                if (popEl) {
                    popEl.innerHTML = '';
                    popEl.style.visibility = '';
                }
                const popWrapper = document.getElementById('cylon-pop-wrapper');
                if (popWrapper) popWrapper.style.visibility = 'hidden';
                this.syncGlobalsFromActive();
            }
        },

        callHpop: function() {
            this.callHpopForContext(this.activeContextKey);
        },

        hideContextMenu: function() {
            this.callHpop();
        },

        applyMenuHighlight: function() {
            if (!this.menuElements) return;
            this.menuElements.forEach((btn, idx) => {
                if (idx === this.selectedIndex) {
                    btn.style.background = 'var(--sel-bg, #333)';
                    btn.style.color = 'var(--sel-fg, #0f0)';
                } else {
                    btn.style.background = 'transparent';
                    btn.style.color = 'var(--menu-fg, #aaa)';
                }
            });
        },

        handleMenuKey: function(key) {
            if (!this.isMenuOpen || !this.menuElements || this.menuElements.length === 0) return false;

            let k = key.toLowerCase();
            if (k === 'arrowup' || k === 'up') {
                this.selectedIndex = (this.selectedIndex - 1 + this.menuElements.length) % this.menuElements.length;
                this.applyMenuHighlight();
                return true;
            } else if (k === 'arrowdown' || k === 'down') {
                this.selectedIndex = (this.selectedIndex + 1) % this.menuElements.length;
                this.applyMenuHighlight();
                return true;
            } else if (k === 'enter') {
                let action = this.menuActions[this.selectedIndex];
                this.callHpop();
                if (action) action();
                return true;
            } else if (k === 'escape' || k === 'esc') {
                this.callHpop();
                return true;
            }
            return false;
        },

        showContextMenu: function(e, items) {
            const isFromIframe = !!(e && e.view && e.view !== window && e.view !== window.parent);
            const targetKey = isFromIframe ? this.getContextKeyFromSource(e.view) : this.activeContextKey;

            let posOrCoords;
            if (e === 'topleft' || (e && e.pos === 'topleft')) {
                posOrCoords = 'topleft';
            } else if (e && e.pos === 'topcenter') {
                posOrCoords = 'topcenter';
            } else {
                let absX = (e && e.clientX) || 0;
                let absY = (e && e.clientY) || 0;

                if (isFromIframe) {
                    let frames = document.querySelectorAll('iframe.page-frame');
                    for (let i = 0; i < frames.length; i++) {
                        if (frames[i].contentWindow === e.view) {
                            let rect = frames[i].getBoundingClientRect();
                            absX += rect.left;
                            absY += rect.top;
                            break;
                        }
                    }
                }
                posOrCoords = { x: absX, y: absY };
            }

            let menuElements = [];
            let menuActions = [];

            let menuFrag = document.createDocumentFragment();
            let menuContainer = document.createElement('div');
            menuContainer.style.cssText = `
                font-family: var(--font-face, monospace); font-size: 14px;
                min-width: 160px; display: flex; flex-direction: column;
            `;

            items.forEach((item, index) => {
                let btn = document.createElement('div');
                btn.textContent = item.label;
                btn.style.cssText = `
                    padding: 8px 12px; cursor: pointer; user-select: none; border-radius: 2px;
                `;

                btn.addEventListener('pointerdown', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                });

                btn.addEventListener('pointerup', (ev) => {
                    ev.stopPropagation();
                    window.hpop();
                    if (item.action) item.action();
                });

                btn.onmouseenter = () => {
                    this.selectedIndex = index;
                    this.applyMenuHighlight();
                };

                menuElements.push(btn);
                menuActions.push(item.action || function(){});
                menuContainer.appendChild(btn);
            });

            menuFrag.appendChild(menuContainer);

            if (!isFromIframe) {
                if (!this.isTaskbarMenu) {
                    this.saveActiveDOMToState();
                }
                this.isTaskbarMenu = true;
                this.isMenuOpen = true;
                this.menuElements = menuElements;
                this.menuActions = menuActions;
                this.selectedIndex = 0;

                this.mountPopNode(menuFrag, posOrCoords);
                this.syncGlobalsFromActive();
                this.applyMenuHighlight();
            } else {
                this.callHpopForContext(targetKey);
                const st = this.getContextState(targetKey);
                st.mode = 'menu';
                st.visible = true;
                st.isMenuOpen = true;
                st.menuElements = menuElements;
                st.menuActions = menuActions;
                st.selectedIndex = 0;
                st.pos = posOrCoords;

                if (targetKey === this.activeContextKey && !this.isTaskbarMenu) {
                    this.mountPopNode(menuFrag, posOrCoords);
                    this.syncGlobalsFromActive();
                    this.applyMenuHighlight();
                } else {
                    st.fragment = menuFrag;
                }
            }
        },

        // ------------------------------------------------------------------
        // Structured Input Form (popInput) & Clipboard Helper (popClipboard)
        // ------------------------------------------------------------------
        buildPopInputFragment: function(inputState) {
            const cfg = inputState.config || {};
            const frag = document.createDocumentFragment();
            const isInline = cfg.layout === 'inline';

            const root = document.createElement('div');
            root.style.cssText = [
                'font-family: var(--font-face, monospace)',
                'font-size: 14px',
                'color: var(--menu-fg, #aaa)',
                'padding: 8px 10px',
                'display: flex',
                'flex-direction: column',
                'gap: 7px',
                'box-sizing: border-box',
                cfg.width ? ('width:' + sanitizeCssVal(cfg.width, 'auto')) : ''
            ].filter(Boolean).join(';');

            if (cfg.align === 'center') {
                root.style.textAlign = 'center';
            }

            if (cfg.title) {
                const titleEl = document.createElement('div');
                titleEl.textContent = String(cfg.title);
                titleEl.style.cssText = 'font-weight:bold; color:var(--sel-fg, var(--fg-color, #0f0));';
                root.appendChild(titleEl);
            }

            if (cfg.subtitle) {
                const subEl = document.createElement('div');
                subEl.textContent = String(cfg.subtitle);
                subEl.style.cssText = 'font-size:13px; line-height:1.35;';
                root.appendChild(subEl);
            }

            if (cfg.image && cfg.image.src) {
                const safeSrc = resolveImgSrc(cfg.image.src);
                if (safeSrc) {
                    const imgWrap = document.createElement('div');
                    imgWrap.style.cssText = 'text-align:center; margin:2px 0;';
                    const imgEl = document.createElement('img');
                    imgEl.src = safeSrc;
                    if (cfg.image.alt) imgEl.alt = String(cfg.image.alt);
                    if (cfg.image.width) imgEl.width = Number(cfg.image.width) || 0;
                    if (cfg.image.height) imgEl.height = Number(cfg.image.height) || 0;
                    imgEl.style.cssText = 'display:block; margin:0 auto; image-rendering:pixelated;';
                    imgWrap.appendChild(imgEl);
                    root.appendChild(imgWrap);
                }
            }

            const fieldEls = Object.create(null);
            inputState.fieldEls = fieldEls;

            const collectValues = () => {
                const vals = {};
                for (const name of Object.keys(fieldEls)) {
                    const el = fieldEls[name];
                    vals[name] = (el.type === 'checkbox') ? !!el.checked : el.value;
                }
                return vals;
            };

            const triggerChange = (fieldName, fieldEl) => {
                if (!cfg.emitChange) return;
                const val = (fieldEl.type === 'checkbox') ? !!fieldEl.checked : fieldEl.value;
                const values = collectValues();
                if (typeof inputState.onChange === 'function') {
                    inputState.onChange(fieldName, val, values);
                } else if (inputState.sourceWin && inputState.requestId) {
                    const origin = (window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
                    inputState.sourceWin.postMessage({
                        type: 'CYLON_POP_INPUT_CHANGE',
                        requestId: inputState.requestId,
                        field: fieldName,
                        value: val,
                        values: values
                    }, origin);
                }
            };

            const triggerAction = (actionName) => {
                if (window.proxyInputInPopup) {
                    this.resetProxyInputIfActive(inputState.key);
                }
                const values = collectValues();
                if (typeof inputState.onAction === 'function') {
                    inputState.onAction(actionName, values);
                } else if (inputState.sourceWin && inputState.requestId) {
                    const origin = (window.location.origin && window.location.origin !== 'null') ? window.location.origin : '*';
                    inputState.sourceWin.postMessage({
                        type: 'CYLON_POP_INPUT_EVENT',
                        requestId: inputState.requestId,
                        action: actionName,
                        values: values
                    }, origin);
                }
            };

            const makeBtnStyle = (primary) => [
                'padding: 5px 10px',
                'font-family: inherit',
                'font-size: 13px',
                'font-weight: bold',
                'cursor: pointer',
                'border-radius: 3px',
                primary
                    ? 'background: var(--sel-bg, #333); color: var(--sel-fg, #0f0); border: 1px solid var(--sel-fg, #0f0)'
                    : 'background: var(--menu-bg, #111); color: var(--menu-fg, #aaa); border: 1px solid var(--menu-fg, #333)'
            ].join(';');

            const makeLinkEl = (label, onClick) => {
                const a = document.createElement('a');
                a.href = '#';
                a.textContent = String(label || '');
                a.style.cssText = 'color: var(--menu-fg, #aaa); text-decoration: underline; cursor: pointer; font-size: 13px;';
                a.addEventListener('click', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    onClick();
                });
                return a;
            };

            if (Array.isArray(cfg.topLinks) && cfg.topLinks.length) {
                const linksRow = document.createElement('div');
                linksRow.style.cssText = 'display:flex; justify-content:center; gap:10px; flex-wrap:wrap;';
                cfg.topLinks.forEach(item => {
                    linksRow.appendChild(makeLinkEl(item.label, () => triggerAction(item.action || 'link')));
                });
                root.appendChild(linksRow);
            }

            const msgEl = document.createElement('div');
            msgEl.style.cssText = 'background: #990000; color: #ffffff; padding: 4px 6px; border-radius: 3px; font-size: 12px; font-weight: bold; word-wrap: break-word;';
            if (cfg.align === 'center') msgEl.style.textAlign = 'center';
            if (cfg.message) {
                msgEl.textContent = String(cfg.message);
            } else {
                msgEl.style.display = 'none';
            }
            inputState.msgEl = msgEl;
            if (!isInline) root.appendChild(msgEl);

            const fields = Array.isArray(cfg.fields) ? cfg.fields : [];
            const actions = Array.isArray(cfg.actions) ? cfg.actions : [];

            const buildFieldInput = (f) => {
                const rawType = String(f.type || '').toLowerCase();
                if (rawType === 'checkbox') {
                    const cb = document.createElement('input');
                    cb.type = 'checkbox';
                    cb.id = 'qandy-pop-field-' + String(f.name || 'field').replace(/[^A-Za-z0-9_-]/g, '_');
                    cb.name = String(f.name || 'field');
                    cb.checked = !!f.checked;
                    cb.style.cssText = 'margin:0; cursor:pointer; accent-color:var(--fg-color, #0f0);';
                    cb.addEventListener('change', () => triggerChange(cb.name, cb));
                    fieldEls[cb.name] = cb;
                    return cb;
                }

                if (rawType === 'select') {
                    const sel = document.createElement('select');
                    sel.id = 'qandy-pop-field-' + String(f.name || 'field').replace(/[^A-Za-z0-9_-]/g, '_');
                    sel.name = String(f.name || 'field');
                    const opts = Array.isArray(f.options) ? f.options : [];
                    opts.forEach(opt => {
                        const optEl = document.createElement('option');
                        if (opt !== null && typeof opt === 'object') {
                            optEl.value = opt.value !== undefined ? String(opt.value) : String(opt.label || '');
                            optEl.textContent = opt.label !== undefined ? String(opt.label) : optEl.value;
                        } else {
                            optEl.value = String(opt == null ? '' : opt);
                            optEl.textContent = optEl.value;
                        }
                        sel.appendChild(optEl);
                    });
                    if (f.value !== undefined && f.value !== null) {
                        sel.value = String(f.value);
                    }
                    if (f.autoFocus) {
                        inputState.autoFocusEl = sel;
                    }
                    sel.style.cssText = [
                        'box-sizing: border-box',
                        'padding: 4px 6px',
                        'font-family: inherit',
                        'font-size: 13px',
                        'background: var(--input-bg, #000)',
                        'color: var(--input-fg, #0f0)',
                        'border: 1px solid var(--menu-fg, #444)',
                        'border-radius: 3px',
                        f.width ? ('width:' + sanitizeCssVal(f.width, '100%')) : (cfg.layout === 'grid' ? 'width:130px' : 'width:100%')
                    ].filter(Boolean).join(';');

                    sel.addEventListener('change', () => triggerChange(sel.name, sel));

                    if (f.submitAction) {
                        sel.addEventListener('keydown', (ev) => {
                            if (ev.key === 'Enter') {
                                ev.preventDefault();
                                ev.stopPropagation();
                                triggerAction(f.submitAction);
                            }
                        });
                    }

                    fieldEls[sel.name] = sel;
                    return sel;
                }

                const fType = SAFE_PROXY_INPUT_TYPES.has(rawType) ? rawType : 'text';
                const el = document.createElement(fType === 'textarea' ? 'textarea' : 'input');
                if (fType !== 'textarea') el.type = fType;
                el.id = 'qandy-pop-field-' + String(f.name || 'field').replace(/[^A-Za-z0-9_-]/g, '_');
                el.name = String(f.name || 'field');
                if (f.value !== undefined && f.value !== null) el.value = String(f.value);
                if (f.placeholder) el.placeholder = String(f.placeholder);
                if (f.maxLength) el.maxLength = Number(f.maxLength);
                if (f.qandyCode) {
                    el.dataset.qandyCode = 'true';
                    el.dataset.qandyPrev = (f.value !== undefined && f.value !== null) ? String(f.value) : 'Za';
                }
                if (f.autoFocus) {
                    inputState.autoFocusEl = el;
                }
                el.setAttribute('autocomplete', 'off');
                el.style.cssText = [
                    'box-sizing: border-box',
                    'padding: 4px 6px',
                    'font-family: inherit',
                    'font-size: 13px',
                    'background: var(--input-bg, #000)',
                    'color: var(--input-fg, #0f0)',
                    'border: 1px solid var(--menu-fg, #444)',
                    'border-radius: 3px',
                    f.qandyCode ? 'text-align:center; font-weight:bold' : '',
                    f.width ? ('width:' + sanitizeCssVal(f.width, '100%')) : (cfg.layout === 'grid' ? 'width:130px' : 'width:100%')
                ].filter(Boolean).join(';');

                el.addEventListener('input', () => triggerChange(el.name, el));

                if (f.submitAction) {
                    el.addEventListener('keydown', (ev) => {
                        if (ev.key === 'Enter') {
                            ev.preventDefault();
                            ev.stopPropagation();
                            triggerAction(f.submitAction);
                        }
                    });
                }

                fieldEls[el.name] = el;
                return el;
            };

            if (isInline) {
                const row = document.createElement('div');
                row.style.cssText = 'display:flex; align-items:center; justify-content:center; gap:8px; flex-wrap:wrap;';

                if (cfg.inlineTitle) {
                    const lbl = document.createElement('span');
                    lbl.textContent = String(cfg.inlineTitle);
                    lbl.style.cssText = 'font-weight:bold; color:var(--sel-fg, var(--fg-color, #0f0));';
                    row.appendChild(lbl);
                }

                if (cfg.preview) {
                    const prevWrap = document.createElement('div');
                    prevWrap.style.cssText = 'display:flex; flex-direction:column; align-items:center; gap:2px; min-width:56px;';
                    const pImg = document.createElement('img');
                    pImg.width = 32;
                    pImg.height = 32;
                    pImg.style.cssText = 'display:block; width:32px; height:32px; object-fit:contain; image-rendering:pixelated;';
                    pImg.onerror = function() { this.style.visibility = 'hidden'; };
                    const safePrevSrc = resolveImgSrc(cfg.preview.src);
                    if (safePrevSrc) pImg.src = safePrevSrc;
                    else pImg.style.visibility = 'hidden';

                    const pLbl = document.createElement('div');
                    pLbl.textContent = String(cfg.preview.label || '');
                    pLbl.style.cssText = 'font-size:11px; line-height:1.1; text-align:center; color:var(--menu-fg, #aaa); max-width:90px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;';

                    prevWrap.appendChild(pImg);
                    prevWrap.appendChild(pLbl);
                    row.appendChild(prevWrap);
                    inputState.previewImgEl = pImg;
                    inputState.previewLblEl = pLbl;
                }

                fields.forEach(f => {
                    const el = buildFieldInput(f);
                    if (el.type === 'checkbox') {
                        const cbLbl = document.createElement('label');
                        cbLbl.style.cssText = 'display:inline-flex; align-items:center; gap:4px; font-size:13px; cursor:pointer; user-select:none;';
                        cbLbl.appendChild(el);
                        if (f.label) cbLbl.appendChild(document.createTextNode(String(f.label)));
                        row.appendChild(cbLbl);
                    } else {
                        row.appendChild(el);
                    }
                });

                actions.forEach(a => {
                    if (a.kind === 'link') {
                        row.appendChild(makeLinkEl(a.label, () => triggerAction(a.action || 'cancel')));
                    } else {
                        const btn = document.createElement('button');
                        btn.type = 'button';
                        btn.textContent = String(a.label || 'OK');
                        btn.style.cssText = makeBtnStyle(!!a.primary);
                        btn.addEventListener('click', (ev) => {
                            ev.stopPropagation();
                            triggerAction(a.action || 'submit');
                        });
                        row.appendChild(btn);
                    }
                });

                root.appendChild(row);
                root.appendChild(msgEl);
                frag.appendChild(root);
                return frag;
            }

            if (fields.length > 0) {
                const isGrid = cfg.layout === 'grid';
                const fieldsWrap = document.createElement('div');
                fieldsWrap.style.cssText = isGrid
                    ? 'display:inline-grid; grid-template-columns:auto auto auto; align-items:center; gap:5px 6px; margin:0 auto;'
                    : 'display:flex; flex-direction:column; gap:6px;';

                fields.forEach(f => {
                    if (f.inlineAction) {
                        const row = document.createElement('div');
                        row.style.cssText = isGrid
                            ? 'grid-column: 1 / -1; text-align: center; padding: 2px 0;'
                            : 'display: flex; justify-content: center; padding: 2px 0;';
                        const btn = document.createElement('button');
                        btn.type = 'button';
                        btn.textContent = String(f.inlineAction.label || 'OK');
                        btn.style.cssText = makeBtnStyle(!!f.inlineAction.primary);
                        btn.addEventListener('click', (ev) => {
                            ev.stopPropagation();
                            triggerAction(f.inlineAction.action || 'submit');
                        });
                        row.appendChild(btn);
                        fieldsWrap.appendChild(row);
                        return;
                    }

                    const el = buildFieldInput(f);
                    if (isGrid) {
                        const lbl = document.createElement('label');
                        lbl.htmlFor = el.id;
                        lbl.textContent = f.label ? String(f.label) : '';
                        lbl.style.cssText = 'text-align:right; font-size:13px;';
                        fieldsWrap.appendChild(lbl);
                        fieldsWrap.appendChild(el);

                        if (f.button) {
                            const btn = document.createElement('button');
                            btn.type = 'button';
                            btn.textContent = String(f.button.label || 'OK');
                            btn.style.cssText = makeBtnStyle(!!f.button.primary);
                            btn.addEventListener('click', (ev) => {
                                ev.stopPropagation();
                                triggerAction(f.button.action || 'submit');
                            });
                            fieldsWrap.appendChild(btn);
                        } else {
                            fieldsWrap.appendChild(document.createElement('span'));
                        }
                    } else if (el.type === 'checkbox') {
                        const cbLbl = document.createElement('label');
                        cbLbl.style.cssText = 'display:inline-flex; align-items:center; gap:5px; font-size:13px; cursor:pointer;';
                        cbLbl.appendChild(el);
                        if (f.label) cbLbl.appendChild(document.createTextNode(String(f.label)));
                        fieldsWrap.appendChild(cbLbl);
                    } else {
                        if (f.label) {
                            const lbl = document.createElement('label');
                            lbl.htmlFor = el.id;
                            lbl.textContent = String(f.label);
                            lbl.style.cssText = 'font-size:12px;';
                            fieldsWrap.appendChild(lbl);
                        }
                        fieldsWrap.appendChild(el);
                    }
                });

                root.appendChild(fieldsWrap);
            }

            if (actions.length > 0) {
                const actRow = document.createElement('div');
                actRow.style.cssText = 'display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; margin-top:2px;';
                if (actions.length === 1) actRow.style.justifyContent = 'center';

                actions.forEach(a => {
                    if (a.kind === 'link') {
                        actRow.appendChild(makeLinkEl(a.label, () => triggerAction(a.action || 'cancel')));
                    } else {
                        const btn = document.createElement('button');
                        btn.type = 'button';
                        btn.textContent = String(a.label || 'OK');
                        btn.style.cssText = makeBtnStyle(!!a.primary);
                        if (actions.length <= 2 && !actions.some(x => x.kind === 'link')) {
                            btn.style.flex = '1';
                        }
                        btn.addEventListener('click', (ev) => {
                            ev.stopPropagation();
                            triggerAction(a.action || 'submit');
                        });
                        actRow.appendChild(btn);
                    }
                });
                root.appendChild(actRow);
            }

            frag.appendChild(root);
            return frag;
        },

        callPopInputForContext: function(key, config, onAction, sourceWin, requestId) {
            key = key || this.activeContextKey;
            const st = this.getContextState(key);

            if (st.mode === 'input' && st.inputState) {
                this.notifyInputClosed(st.inputState);
                this.resetProxyInputIfActive(key);
            }

            const cfg = config || {};
            const inputState = {
                key: key,
                config: cfg,
                onAction: typeof onAction === 'function' ? onAction : null,
                onClose: typeof cfg.onClose === 'function' ? cfg.onClose : null,
                sourceWin: sourceWin || null,
                requestId: requestId || null,
                fieldEls: {},
                msgEl: null
            };

            const frag = this.buildPopInputFragment(inputState);

            st.mode = 'input';
            st.visible = true;
            st.isMenuOpen = false;
            st.menuElements = [];
            st.menuActions = [];
            st.selectedIndex = 0;
            st.sanitizedHtml = '';
            st.popForce = cfg.force ? 'visible' : 'hidden';
            st.pos = cfg.position || cfg.pos || 'center';
            st.inputState = inputState;

            if (key === this.activeContextKey && !this.isTaskbarMenu) {
                clearTimeout(window.PUV);
                window.PopUserTouched = false;
                st.fragment = null;
                this.mountPopNode(frag, st.pos);
                this.syncGlobalsFromActive();
                if (inputState.autoFocusEl) {
                    const handledByProxy = (typeof window.activatePopProxyInput === 'function')
                        ? window.activatePopProxyInput(inputState.autoFocusEl)
                        : false;
                    if (!handledByProxy && typeof inputState.autoFocusEl.focus === 'function') {
                        inputState.autoFocusEl.focus();
                    }
                }
            } else {
                st.fragment = frag;
            }
        },

        callPopInput: function(config, onAction) {
            this.callPopInputForContext(this.activeContextKey, config, onAction, window, null);
        },

        updatePopInputForContext: function(key, patch) {
            key = key || this.activeContextKey;
            const st = this.getContextState(key);
            if (st.mode !== 'input' || !st.inputState || !patch) return;

            const inputState = st.inputState;
            if (Object.prototype.hasOwnProperty.call(patch, 'message') && inputState.msgEl) {
                const msg = patch.message ? String(patch.message) : '';
                inputState.msgEl.textContent = msg;
                inputState.msgEl.style.display = msg ? '' : 'none';
            }
            if (patch.preview && typeof patch.preview === 'object') {
                if (inputState.previewImgEl && Object.prototype.hasOwnProperty.call(patch.preview, 'src')) {
                    const safeSrc = resolveImgSrc(patch.preview.src);
                    if (safeSrc) {
                        inputState.previewImgEl.style.visibility = 'visible';
                        inputState.previewImgEl.src = safeSrc;
                    } else {
                        inputState.previewImgEl.style.visibility = 'hidden';
                    }
                }
                if (inputState.previewLblEl && Object.prototype.hasOwnProperty.call(patch.preview, 'label')) {
                    inputState.previewLblEl.textContent = String(patch.preview.label || '');
                }
            }
            if (patch.options && typeof patch.options === 'object' && inputState.fieldEls) {
                for (const name of Object.keys(patch.options)) {
                    const el = inputState.fieldEls[name];
                    if (el && el.tagName === 'SELECT' && Array.isArray(patch.options[name])) {
                        const prevVal = el.value;
                        el.innerHTML = '';
                        patch.options[name].forEach(opt => {
                            const optEl = document.createElement('option');
                            if (opt !== null && typeof opt === 'object') {
                                optEl.value = opt.value !== undefined ? String(opt.value) : String(opt.label || '');
                                optEl.textContent = opt.label !== undefined ? String(opt.label) : optEl.value;
                            } else {
                                optEl.value = String(opt == null ? '' : opt);
                                optEl.textContent = optEl.value;
                            }
                            el.appendChild(optEl);
                        });
                        if (prevVal) el.value = prevVal;
                    }
                }
            }
            if (patch.values && typeof patch.values === 'object' && inputState.fieldEls) {
                for (const name of Object.keys(patch.values)) {
                    const el = inputState.fieldEls[name];
                    if (el) {
                        if (el.type === 'checkbox') {
                            el.checked = !!patch.values[name];
                        } else {
                            el.value = String(patch.values[name] == null ? '' : patch.values[name]);
                        }
                    }
                }
            }
            if (key === this.activeContextKey && !this.isTaskbarMenu) {
                this.repositionActivePop();
            }
        },

        updatePopInput: function(patch) {
            this.updatePopInputForContext(this.activeContextKey, patch);
        },

        callPopClipboardForContext: function(key, text, message) {
            const payload = String(text == null ? '' : text);
            const subtitle = message ? String(message) : `Ready to copy (${payload.length} bytes)`;

            this.callPopInputForContext(key, {
                id: 'clipboard',
                subtitle: subtitle,
                align: 'center',
                position: 'center',
                force: false,
                actions: [
                    { label: 'Copy to Clipboard', action: 'copy', kind: 'button', primary: true }
                ]
            }, (action) => {
                if (action !== 'copy') return;
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(payload).catch(() => {});
                } else {
                    const ta = document.createElement('textarea');
                    ta.value = payload;
                    ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;';
                    document.body.appendChild(ta);
                    ta.select();
                    try { document.execCommand('copy'); } catch (e) {}
                    document.body.removeChild(ta);
                }
                this.callHpopForContext(key);
            }, window, null);
        },

        callPopClipboard: function(text, message) {
            this.callPopClipboardForContext(this.activeContextKey, text, message);
        },

        getPassthroughTarget: function(clientX, clientY) {
            const frame = document.querySelector('.page-frame.active');
            if (!frame || !frame.contentDocument) return null;

            const fRect = frame.getBoundingClientRect();
            if (clientX < fRect.left || clientX > fRect.right ||
                clientY < fRect.top || clientY > fRect.bottom) {
                return null;
            }

            const target = frame.contentDocument.elementFromPoint(
                clientX - fRect.left,
                clientY - fRect.top
            );
            if (!target) return null;

            return target.closest('[data-pop-passthrough="true"]');
        },

        getOrCreatePopWrapper: function() {
            let popWrapper = document.getElementById('cylon-pop-wrapper');
            if (!popWrapper) {
                const activePassthrough = new Map();
                const dismissCandidates = new Set();

                const forwardPointerEvent = (entry, srcEv, typeOverride) => {
                    const fRect = entry.frame.getBoundingClientRect();
                    entry.el.dispatchEvent(new PointerEvent(typeOverride || srcEv.type, {
                        bubbles: true,
                        cancelable: true,
                        pointerId: srcEv.pointerId,
                        pointerType: srcEv.pointerType,
                        isPrimary: srcEv.isPrimary,
                        button: srcEv.button,
                        buttons: srcEv.buttons,
                        clientX: srcEv.clientX - fRect.left,
                        clientY: srcEv.clientY - fRect.top
                    }));
                };

                popWrapper = document.createElement('div');
                popWrapper.id = 'cylon-pop-wrapper';
                popWrapper.style.cssText = `
                    position: fixed;
                    top: 0; left: 0; width: 100vw; height: 100vh;
                    background: transparent;
                    z-index: 90;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                `;

                popWrapper.addEventListener('pointerdown', (ev) => {
                    if (ev.target === popWrapper) {
                        const pt = this.getPassthroughTarget(ev.clientX, ev.clientY);
                        if (pt) {
                            const entry = {
                                el: pt,
                                frame: document.querySelector('.page-frame.active')
                            };
                            activePassthrough.set(ev.pointerId, entry);
                            try { popWrapper.setPointerCapture(ev.pointerId); } catch (err) {}
                            forwardPointerEvent(entry, ev, 'pointerdown');
                        } else {
                            dismissCandidates.add(ev.pointerId);
                        }
                        ev.preventDefault();
                        ev.stopPropagation();
                    }
                });

                popWrapper.addEventListener('pointerup', (ev) => {
                    const entry = activePassthrough.get(ev.pointerId);
                    if (entry) {
                        activePassthrough.delete(ev.pointerId);
                        try {
                            if (popWrapper.hasPointerCapture(ev.pointerId)) {
                                popWrapper.releasePointerCapture(ev.pointerId);
                            }
                        } catch (err) {}
                        forwardPointerEvent(entry, ev, 'pointerup');
                        if (ev.button === 0 || ev.pointerType !== 'mouse') {
                            const hit = this.getPassthroughTarget(ev.clientX, ev.clientY);
                            if (hit && (hit === entry.el || entry.el.contains(hit))) {
                                const fRect = entry.frame.getBoundingClientRect();
                                entry.el.dispatchEvent(new MouseEvent('click', {
                                    bubbles: true,
                                    cancelable: true,
                                    button: ev.button,
                                    buttons: ev.buttons,
                                    clientX: ev.clientX - fRect.left,
                                    clientY: ev.clientY - fRect.top
                                }));
                            }
                        }
                        ev.preventDefault();
                        ev.stopPropagation();
                        return;
                    }

                    const shouldDismiss = dismissCandidates.delete(ev.pointerId);
                    if (ev.target === popWrapper && shouldDismiss) {
                        if (this.isMenuOpen || window.PopForce !== 'visible') {
                            window.hpop();
                        }
                        ev.preventDefault();
                        ev.stopPropagation();
                    }
                });

                const cancelPassthrough = (ev) => {
                    dismissCandidates.delete(ev.pointerId);
                    const entry = activePassthrough.get(ev.pointerId);
                    if (!entry) return;
                    activePassthrough.delete(ev.pointerId);
                    forwardPointerEvent(entry, ev, 'pointercancel');
                };
                popWrapper.addEventListener('pointercancel', cancelPassthrough);
                popWrapper.addEventListener('lostpointercapture', cancelPassthrough);

                let popEl = document.createElement('div');
                popEl.id = 'cylon-pop';
                popEl.style.cssText = `
                    background: var(--menu-bg, #111);
                    color: var(--menu-fg, #aaa);
                    opacity: 0.90;
                    padding: 6px;
                    border: 1px solid var(--sel-bg, #333);
                    border-radius: 4px;
                    max-width: 90vw;
                    max-height: calc(100vh - var(--bar-height, 60px) - 16px);
                    overflow: auto;
                    box-shadow: 0 4px 15px rgba(0,0,0,0.8);
                `;

                popEl.addEventListener('mouseenter', () => {
                    window.PopUserTouched = true;
                    window.PopUpVis = 'visible';
                    clearTimeout(window.PUV);
                });

                popEl.addEventListener('mouseleave', () => {
                    if (this.isMenuOpen) return;
                    const st = this.getContextState(this.activeContextKey);
                    if (st.mode === 'input') return;
                    if (window.PopUserTouched) {
                        window.PopUpVis = (window.PopForce === 'visible') ? 'visible' : 'hidden';
                        clearTimeout(window.PUV);
                        window.PUV = setTimeout(() => {
                            if (window.PopUpVis === 'hidden' && window.PopForce !== 'visible') {
                                window.hpop();
                            }
                        }, 300);
                    }
                });

                popWrapper.appendChild(popEl);
                document.body.appendChild(popWrapper);
            }
            return document.getElementById('cylon-pop-wrapper');
        },

        mountPopFrame: function(sanitizedHtml, pos) {
            const popWrapper = this.getOrCreatePopWrapper();
            const popEl = document.getElementById('cylon-pop');
            const bounds = this.getViewportBounds();
            const maxW = Math.max(120, Math.floor(bounds.maxRight * 0.9) - 16);

            popEl.innerHTML = '';
            popEl.style.visibility = 'hidden';
            this.popContentSize = null;

            const frame = document.createElement('iframe');
            frame.id = 'pop-frame';
            frame.setAttribute('sandbox', 'allow-scripts');
            frame.style.cssText = `display:block; border:none; background:transparent; margin:0; padding:0; width:${maxW}px; height:1px;`;
            frame.srcdoc = buildPopFrameSrcdoc(sanitizedHtml);

            popEl.appendChild(frame);
            popWrapper.style.visibility = 'visible';
            this.applyPopPosition(popEl, pos);
        },

        mountPopNode: function(node, pos) {
            const popWrapper = this.getOrCreatePopWrapper();
            const popEl = document.getElementById('cylon-pop');

            popEl.innerHTML = '';
            popEl.style.visibility = '';
            if (node instanceof Node) {
                popEl.appendChild(node);
            }

            popWrapper.style.visibility = 'visible';
            this.applyPopPosition(popEl, pos);
        },

        // Only the WIDTH of the sandboxed frame is clamped to the viewport. The height
        // always matches the content so the frame never gets an internal scrollbar
        // (a scrollbar steals width, which re-wraps the text and shrinks it further).
        // If the popup is taller than the space above the keyboard, #cylon-pop
        // (overflow:auto, max-height) scrolls instead.
        applyPopFrameSize: function() {
            const popFrame = document.getElementById('pop-frame');
            const size = this.popContentSize;
            if (!popFrame || !size) return;
            const bounds = this.getViewportBounds();
            const maxW = Math.max(120, Math.floor(bounds.maxRight * 0.9) - 16);
            popFrame.style.width = Math.min(size.width, maxW) + 'px';
            popFrame.style.height = size.height + 'px';
        },

        repositionActivePop: function() {
            const popWrapper = document.getElementById('cylon-pop-wrapper');
            const popEl = document.getElementById('cylon-pop');
            if (!popWrapper || !popEl || popWrapper.style.visibility !== 'visible') return;
            const st = this.getContextState(this.activeContextKey);
            if (!this.isTaskbarMenu && !st.visible) return;
            if (st.mode === 'htm') this.applyPopFrameSize();
            this.applyPopPosition(popEl, st.pos);
        },

        applyPopPosition: function(popEl, pos) {
            const bounds = this.getViewportBounds();
            popEl.style.maxHeight = Math.max(80, bounds.maxBottom - 16) + 'px';

            popEl.style.position = 'relative';
            popEl.style.left = 'auto';
            popEl.style.top = 'auto';
            popEl.style.width = '';
            popEl.style.height = '';
            popEl.style.transform = 'none';
            popEl.style.margin = '0 auto';

            const st = this.getContextState(this.activeContextKey);
            pos = pos || st.popAlign || window.PopAlign || 'center';

            if (pos === 'center') {
                popEl.style.position = 'absolute';
                popEl.style.margin = '0';
                popEl.style.left = Math.round(bounds.maxRight / 2) + 'px';
                popEl.style.top = Math.round(bounds.maxBottom / 2) + 'px';
                popEl.style.transform = 'translate(-50%, -50%)';
            } else if (pos === 'topleft') {
                popEl.style.position = 'absolute';
                popEl.style.margin = '0';
                popEl.style.left = '0px';
                popEl.style.top = '0px';
            } else if (pos === 'topcenter') {
                popEl.style.position = 'absolute';
                popEl.style.margin = '0';
                popEl.style.width = 'max-content';
                const pxLeft = Math.round(bounds.maxRight / 2);
                const kbOpen = document.body.classList.contains('kb-open');
                const pxTop = kbOpen ? Math.round(bounds.maxBottom / 2) : Math.round(bounds.maxBottom * 0.25);

                popEl.style.left = pxLeft + 'px';
                popEl.style.top = pxTop + 'px';
                popEl.style.transform = 'translate(-50%, -50%)';

                const pRect = popEl.getBoundingClientRect();
                let shiftX = 0, shiftY = 0;
                if (pRect.left < 5) shiftX = 5 - pRect.left;
                else if (pRect.right > bounds.maxRight - 5) shiftX = (bounds.maxRight - 5) - pRect.right;
                if (pRect.top < 5) shiftY = 5 - pRect.top;
                else if (pRect.bottom > bounds.maxBottom - 5) shiftY = (bounds.maxBottom - 5) - pRect.bottom;

                if (shiftX !== 0 || shiftY !== 0) {
                    popEl.style.transform = `translate(calc(-50% + ${shiftX}px), calc(-50% + ${shiftY}px))`;
                }
            } else if (typeof pos === 'object' && (pos.x !== undefined || pos.y !== undefined)) {
                popEl.style.position = 'absolute';
                popEl.style.margin = '0';

                if (pos.center || pos.y === 'topcenter') {
                    popEl.style.width = 'max-content';
                    const pxLeft = (typeof pos.x === 'number') ? pos.x : Math.round(bounds.maxRight / 2);
                    const kbOpen = document.body.classList.contains('kb-open');
                    const pxTop = (typeof pos.y === 'number')
                        ? Math.min(pos.y, Math.round(bounds.maxBottom / 2))
                        : (kbOpen ? Math.round(bounds.maxBottom / 2) : Math.round(bounds.maxBottom * 0.25));

                    popEl.style.left = pxLeft + 'px';
                    popEl.style.top = pxTop + 'px';
                    popEl.style.transform = 'translate(-50%, -50%)';

                    const pRect = popEl.getBoundingClientRect();
                    let shiftX = 0, shiftY = 0;
                    if (pRect.left < 5) shiftX = 5 - pRect.left;
                    else if (pRect.right > bounds.maxRight - 5) shiftX = (bounds.maxRight - 5) - pRect.right;
                    if (pRect.top < 5) shiftY = 5 - pRect.top;
                    else if (pRect.bottom > bounds.maxBottom - 5) shiftY = (bounds.maxBottom - 5) - pRect.bottom;

                    if (shiftX !== 0 || shiftY !== 0) {
                        popEl.style.transform = `translate(calc(-50% + ${shiftX}px), calc(-50% + ${shiftY}px))`;
                    }
                } else {
                    popEl.style.left = Math.max(0, pos.x - 12) + 'px';
                    popEl.style.top = Math.max(0, pos.y - 8) + 'px';

                    let r = popEl.getBoundingClientRect();
                    if (r.right > bounds.maxRight - 5) {
                        popEl.style.left = Math.max(5, bounds.maxRight - r.width - 5) + 'px';
                    }
                    if (r.bottom > bounds.maxBottom - 5) {
                        popEl.style.top = Math.max(5, bounds.maxBottom - r.height - 5) + 'px';
                    }
                }
            }
        },

        callPopWeb: function(url) {
            if (!url) return;
            if (window.parent && window.parent !== window && typeof window.parent.popWeb === 'function' && window.parent.popWeb !== window.popWeb) {
                window.parent.popWeb(url);
            } else {
                this.createSimplePopWeb(url);
            }
        },

        callHpopWeb: function() {
            if (window.parent && window.parent !== window && typeof window.parent.hpopWeb === 'function' && window.parent.hpopWeb !== window.hpopWeb) {
                window.parent.hpopWeb();
            } else {
                const webPopWrapper = document.getElementById('cylon-popWeb-wrapper');
                const webPopEl = document.getElementById('cylon-popWeb');
                if (webPopEl) webPopEl.innerHTML = '';
                if (webPopWrapper) webPopWrapper.style.visibility = 'hidden';
            }
        },

        setPopForceForContext: function(key, force) {
            const val = (String(force || '').toLowerCase() === 'visible') ? 'visible' : 'hidden';
            key = key || this.activeContextKey;

            if (window.parent && window.parent !== window && typeof window.parent.setPopForce === 'function' && window.parent.setPopForce !== window.setPopForce) {
                window.parent.setPopForce(val);
            } else {
                const st = this.getContextState(key);
                st.popForce = val;
                if (key === this.activeContextKey) {
                    window.PopForce = val;
                }
            }
        },

        setPopForce: function(force) {
            this.setPopForceForContext(this.activeContextKey, force);
        },

        setPopAlignForContext: function(key, align) {
            key = key || this.activeContextKey;
            if (window.parent && window.parent !== window && window.parent.PopAlign !== undefined) {
                window.parent.PopAlign = align;
            } else {
                const st = this.getContextState(key);
                st.popAlign = align;
                if (key === this.activeContextKey) {
                    window.PopAlign = align;
                }
            }
        },

        setPopAlign: function(align) {
            this.setPopAlignForContext(this.activeContextKey, align);
        },

        createSimplePopWeb: function(url) {
            let safeUrl;
            try {
                const parsed = new URL(String(url), window.location.href);
                if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return;
                safeUrl = parsed.href;
            } catch (e) {
                return;
            }

            let webPopWrapper = document.getElementById('cylon-popWeb-wrapper');
            if (!webPopWrapper) {
                webPopWrapper = document.createElement('div');
                webPopWrapper.id = 'cylon-popWeb-wrapper';
                webPopWrapper.style.cssText = `
                    position: fixed;
                    top: 0; left: 0; width: 100vw; height: 100vh;
                    background: rgba(0,0,0,0.8);
                    z-index: 9998;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                `;

                webPopWrapper.addEventListener('click', function(e) {
                    if (e.target === webPopWrapper) {
                        window.hpopWeb();
                    }
                });

                let webPopEl = document.createElement('div');
                webPopEl.id = 'cylon-popWeb';
                webPopEl.style.cssText = `
                    width: 800px;
                    height: 600px;
                    max-width: 95vw;
                    max-height: 95vh;
                    background: white;
                    border: 2px solid #333;
                    border-radius: 4px;
                    overflow: hidden;
                    box-shadow: 0 4px 12px rgba(0,0,0,0.5);
                `;
                webPopWrapper.appendChild(webPopEl);
                document.body.appendChild(webPopWrapper);
            }

            const webPopEl = document.getElementById('cylon-popWeb');
            webPopEl.innerHTML = '';
            const frame = document.createElement('iframe');
            frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups');
            frame.style.cssText = 'width:100%; height:100%; border:none;';
            frame.src = safeUrl;
            webPopEl.appendChild(frame);
            webPopWrapper.style.visibility = 'visible';
        },

        exposePopFunctions: function() {
            const self = this;
            window.popHtm = function(html, pos) { self.callPopHtm(html, pos); };
            window.hpop = function() { self.callHpop(); };
            window.popWeb = function(url) { self.callPopWeb(url); };
            window.hpopWeb = function() { self.callHpopWeb(); };
            window.setPopAlign = function(align) { self.setPopAlign(align); };
            window.setPopForce = function(force) { self.setPopForce(force); };
            window.pop = window.popHtm;
            window.popInput = function(config, onAction) { self.callPopInput(config, onAction); };
            window.updatePopInput = function(patch) { self.updatePopInput(patch); };
            window.hpopInput = function() { self.hidePopInputForContext(self.activeContextKey); };
            window.popClipboard = function(text, message) { self.callPopClipboard(text, message); };
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            CylonPopManager.init();
        });
    } else {
        CylonPopManager.init();
    }

    window.CylonPopManager = CylonPopManager;

})();
