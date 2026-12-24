#!/usr/bin/env node
'use strict';

//
// remove metadata for android:
// mogrify - strip *.png
//

const fs = require('fs');
const path = require('path');

const DEFAULT_DIRS = ['t', 'i', 'c'];

function generateTilesetIndexes(options) {
    const opts = options || {};
    const rootDir = path.resolve(opts.rootDir || __dirname);
    const dirs = Array.isArray(opts.dirs) && opts.dirs.length ? opts.dirs : DEFAULT_DIRS;
    const results = {};

    for (const dirName of dirs) {
        const dirPath = path.resolve(rootDir, dirName);

        if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
            console.warn(`[tileset] Skipping missing directory: ${dirPath}`);
            results[dirName] = null;
            continue;
        }

        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        const pngFiles = entries
            .filter(entry => (entry.isFile() || entry.isSymbolicLink()) && /\.png$/i.test(entry.name))
            .map(entry => entry.name)
            .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

        const outPath = path.join(dirPath, 'index.json');
        fs.writeFileSync(outPath, JSON.stringify(pngFiles, null, 2) + '\n', 'utf8');

        console.log(`[tileset] Wrote ${path.relative(rootDir, outPath)} (${pngFiles.length} images)`);
        results[dirName] = pngFiles.length;
    }

    return results;
}

if (require.main === module) {
    const args = process.argv.slice(2);
    let rootDir = __dirname;
    const customDirs = [];

    for (let i = 0; i < args.length; i++) {
        if ((args[i] === '--root' || args[i] === '-r') && args[i + 1]) {
            rootDir = args[++i];
        } else {
            customDirs.push(args[i]);
        }
    }

    generateTilesetIndexes({
        rootDir,
        dirs: customDirs.length ? customDirs : DEFAULT_DIRS
    });
}

module.exports = {
    DEFAULT_DIRS,
    generateTilesetIndexes
};

