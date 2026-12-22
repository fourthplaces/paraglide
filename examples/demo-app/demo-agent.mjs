#!/usr/bin/env node
// Deterministic local demo coding agent invoked automatically by `paraglide dev --agent`.
// Proves the real file-edit -> Vite HMR -> live browser update loop at $0.

import fs from 'node:fs';
import path from 'node:path';

const jobFile = process.env.PARAGLIDE_JOB_FILE;
if (!jobFile || !fs.existsSync(jobFile)) {
  console.error('demo-agent: missing PARAGLIDE_JOB_FILE');
  process.exit(1);
}

const job = JSON.parse(fs.readFileSync(jobFile, 'utf8'));
const sub = job.submissions?.[0];
console.log(`demo-agent: received case ${job.case?.case_id} — note="${sub?.capture?.note}"`);

const targetPath = path.resolve(process.cwd(), 'src/comparePanel.js');
const src = fs.readFileSync(targetPath, 'utf8');
if (src.includes('export const COMPARE_BUG = true;')) {
  const fixed = src.replace('export const COMPARE_BUG = true;', 'export const COMPARE_BUG = false;');
  fs.writeFileSync(targetPath, fixed, 'utf8');
  console.log('demo-agent: patched src/comparePanel.js (COMPARE_BUG = false) -> triggering Vite HMR!');
} else {
  console.log('demo-agent: src/comparePanel.js already fixed.');
}
