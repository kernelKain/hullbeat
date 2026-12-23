import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const failures = [];

function checkGitignore() {
  const p = path.join(ROOT, '.gitignore');
  if (!fs.existsSync(p)) {
    failures.push('.gitignore is missing');
    return;
  }
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/).map((l) => l.trim());
  if (!lines.includes('.env')) failures.push('.gitignore must ignore .env');
  if (!lines.includes('docs/')) failures.push('.gitignore must ignore docs/');
}

function checkTrackedFiles() {
  const tracked = execSync('git ls-files', { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean);
  for (const f of tracked) {
    const base = path.basename(f);
    if ((base === '.env' || base.startsWith('.env.')) && base !== '.env.example') {
      failures.push(`Tracked env file forbidden: ${f}`);
    }
    if (f.startsWith('docs/')) {
      failures.push(`Tracked docs/ file forbidden: ${f}`);
    }
  }
}

function collectFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else out.push(full);
  }
  return out;
}

const SECRET_PATTERNS = [
  /SMARTSPECTRA_API_KEY\s*=\s*(?!your_smartspectra_api_key_here|<|\[|\$|'|"|\s*$)[A-Za-z0-9._-]{12,}/,
  /\bELEVENLABS_API_KEY\s*[:=]\s*['"]?sk_[A-Za-z0-9]{24,}/,
  /-----BEGIN [A-Z ]+ PRIVATE KEY-----/,
  /ghp_[A-Za-z0-9]{20,}/,
  /AKIA[0-9A-Z]{16}/,
];

const PROHIBITED_CLAIMS = [
  /\bdiagnos(?:e|is|tic|ing)\b/i,
  /\bmedical\s+treatment\b/i,
  /\bclinical\s+(?:grade|use|assessment|tool|monitor)\b/i,
  /\bcure[sd]?\b/i,
  /\bcovert(?:ly)?\s+monitor/i,
  /\bsecretly\s+monitor/i,
];

const DISCLAIMER_ALLOW =
  /\b(?:non-medical|not\s+a\s+medical|no\s+medical|zero\s+medical|no\s+diagnos|does\s+not\s+diagnos|never\s+diagnos|non-consensual|never\s+covert)\b/i;

function scanContent() {
  const targets = [
    ...collectFiles(path.join(ROOT, 'src')),
    ...collectFiles(path.join(ROOT, 'scripts')).filter(
      (f) => path.basename(f) !== 'compliance-check.mjs',
    ),
    path.join(ROOT, 'README.md'),
    path.join(ROOT, 'index.html'),
    path.join(ROOT, 'package.json'),
    path.join(ROOT, '.env.example'),
  ].filter((f) => fs.existsSync(f));

  for (const file of targets) {
    const rel = path.relative(ROOT, file);
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const re of SECRET_PATTERNS) {
        if (re.test(line)) {
          failures.push(`Potential secret literal in ${rel}:${idx + 1}`);
        }
      }
      if (rel.startsWith('src/') || rel === 'README.md' || rel === 'index.html') {
        if (DISCLAIMER_ALLOW.test(line)) return;
        for (const re of PROHIBITED_CLAIMS) {
          if (re.test(line)) {
            failures.push(`Prohibited medical/covert claim in ${rel}:${idx + 1}: ${line.trim()}`);
          }
        }
      }
    });
  }
}

function checkTelemetryDefaultOff() {
  const contractsPath = path.join(ROOT, 'src', 'shared', 'contracts.ts');
  if (!fs.existsSync(contractsPath)) {
    failures.push('src/shared/contracts.ts is missing');
  } else {
    const txt = fs.readFileSync(contractsPath, 'utf8');
    if (!/enableTelemetry:\s*false/.test(txt)) {
      failures.push('src/shared/contracts.ts must default enableTelemetry: false');
    }
  }

  const bridgePath = path.join(ROOT, 'src', 'main', 'sensorBridge.ts');
  if (fs.existsSync(bridgePath)) {
    const txt = fs.readFileSync(bridgePath, 'utf8');
    if (!/enableTelemetry.*false/.test(txt)) {
      failures.push('src/main/sensorBridge.ts must default enableTelemetry to false');
    }
  }
}

checkGitignore();
checkTrackedFiles();
scanContent();
checkTelemetryDefaultOff();

if (failures.length > 0) {
  console.error('COMPLIANCE CHECK FAILED:');
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log('COMPLIANCE CHECK PASSED: 0 secrets, 0 prohibited claims, .env/docs ignored, enableTelemetry defaults false.');
