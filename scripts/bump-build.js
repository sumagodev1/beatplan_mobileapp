#!/usr/bin/env node
// Increments version.json buildNumber (used for android.versionCode AND ios.buildNumber).
// Usage: node scripts/bump-build.js [--set <n>]
const fs = require('fs');
const path = require('path');
const file = path.join(__dirname, '..', 'version.json');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const setIdx = process.argv.indexOf('--set');
const next = setIdx > -1 ? Number(process.argv[setIdx + 1]) : data.buildNumber + 1;
if (!Number.isInteger(next) || next <= 0) throw new Error('Build number must be a positive integer');
if (next < data.buildNumber) throw new Error(`Build number cannot go down (${data.buildNumber} -> ${next})`);
data.buildNumber = next;
fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
console.log(`buildNumber = ${next} (version ${data.version})`);
