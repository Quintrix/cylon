#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const QANDY_SYM   = "0123456789_,-+=;'()[]@%{}^";
const QANDY_LOWER = "abcdefghijklmnopqrstuvwxyz";

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const updateIndex = args.includes('--update-index');
const dirArg = args.find(a => !a.startsWith('-')) || '.';
const targetDir = path.resolve(dirArg);

const files = fs.readdirSync(targetDir).sort();
const copiedNames = [];

for (const file of files) {
  const m = /^([A-Za-z])(.)\.png$/.exec(file);
  if (!m) {
    console.log(`skip: ${file}`);
    continue;
  }

  const first = m[1].toUpperCase();
  const idx = QANDY_SYM.indexOf(m[2]);
  if (idx === -1) {
    console.log(`skip (not in symbol set): ${file}`);
    continue;
  }

  const newName = first + QANDY_LOWER[idx] + '.png';
  const srcPath = path.join(targetDir, file);
  const dstPath = path.join(targetDir, newName);

  if (fs.existsSync(dstPath)) {
    console.log(`exists (skipping): ${file} -> ${newName}`);
    continue;
  }

  console.log(`${dryRun ? '[dry-run] ' : ''}copy: ${file} -> ${newName}`);
  if (!dryRun) {
    fs.copyFileSync(srcPath, dstPath, fs.constants.COPYFILE_EXCL);
  }
  copiedNames.push(newName);
}

if (updateIndex && copiedNames.length > 0) {
  const indexPath = path.join(targetDir, 'index.json');
  let data = [];
  let isWrappedObj = false;

  if (fs.existsSync(indexPath)) {
    const raw = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    if (Array.isArray(raw)) {
      data = raw;
    } else if (raw && Array.isArray(raw.files)) {
      isWrappedObj = true;
      data = raw;
    }
  }

  const list = isWrappedObj ? data.files : data;
  const set = new Set(list);
  for (const name of copiedNames) set.add(name);
  const updated = Array.from(set).sort();

  if (isWrappedObj) data.files = updated;
  else data = updated;

  console.log(`${dryRun ? '[dry-run] ' : ''}update index.json (+${copiedNames.length} entries)`);
  if (!dryRun) {
    fs.writeFileSync(indexPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  }
}