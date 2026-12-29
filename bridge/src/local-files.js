import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_LIST_ENTRIES = 200;
const MAX_UPLOAD_FILES = 100;

const BLOCKED_PATH_SEGMENTS = new Set([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.antigravity-chrome',
  '.gemini',
  '.claude',
  '.config',
]);

const BLOCKED_SUBPATHS = [
  ['appdata', 'roaming', 'claude'],
  ['appdata', 'local', 'google', 'chrome', 'user data'],
  ['appdata', 'local', 'microsoft', 'edge', 'user data'],
  ['windows', 'system32'],
];

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${idx === 0 ? val : val.toFixed(val >= 10 ? 1 : 2)} ${units[idx]}`;
}

export function normalizeAllowedDirs(rawDirs) {
  if (!Array.isArray(rawDirs)) return [];
  const resolved = [];
  for (const dir of rawDirs) {
    const trimmed = String(dir || '').trim();
    if (!trimmed) continue;
    try {
      const real = fs.realpathSync(path.resolve(trimmed));
      resolved.push(real);
    } catch {
      resolved.push(path.resolve(trimmed));
    }
  }
  return resolved;
}

export function isSensitiveSystemPath(targetRealPath) {
  const parts = path
    .resolve(targetRealPath)
    .split(path.sep)
    .map((p) => p.toLowerCase())
    .filter(Boolean);

  for (const seg of parts) {
    if (BLOCKED_PATH_SEGMENTS.has(seg)) return true;
  }

  for (const seq of BLOCKED_SUBPATHS) {
    for (let i = 0; i <= parts.length - seq.length; i++) {
      let match = true;
      for (let j = 0; j < seq.length; j++) {
        if (parts[i + j] !== seq[j]) {
          match = false;
          break;
        }
      }
      if (match) return true;
    }
  }

  const base = path.basename(targetRealPath).toLowerCase();
  if (
    base === '.env' ||
    base.startsWith('.env.') ||
    base === 'id_rsa' ||
    base === 'id_ed25519' ||
    base === 'credentials.json' ||
    base.endsWith('.pem') ||
    base.endsWith('.key')
  ) {
    return true;
  }

  // Block listing the raw home root itself (must pick a subfolder)
  try {
    const homeReal = fs.realpathSync(os.homedir());
    const a = process.platform === 'win32' ? targetRealPath.toLowerCase() : targetRealPath;
    const b = process.platform === 'win32' ? homeReal.toLowerCase() : homeReal;
    if (a === b) return true;
  } catch {
    // ignore
  }

  return false;
}

export function isPathInsideAllowedDirs(targetRealPath, allowedDirs) {
  if (!allowedDirs || allowedDirs.length === 0) return true;
  const targetNorm =
    process.platform === 'win32' ? targetRealPath.toLowerCase() : targetRealPath;

  return allowedDirs.some((dir) => {
    const dirNorm = process.platform === 'win32' ? dir.toLowerCase() : dir;
    const rel = path.relative(dirNorm, targetNorm);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

function assertAllowed(realPath, allowedDirs) {
  if (isSensitiveSystemPath(realPath)) {
    throw new Error(
      `Access denied: "${realPath}" is a protected credential/config/system path and cannot be listed or uploaded.`,
    );
  }
  if (!isPathInsideAllowedDirs(realPath, allowedDirs)) {
    throw new Error(
      `Access denied: "${realPath}" is outside your Allowed Upload Folders. Add its folder in Side Panel Settings → Allowed Local Upload Folders.`,
    );
  }
}

function normalizeExtensions(extensions) {
  if (!Array.isArray(extensions) || extensions.length === 0) return null;
  return new Set(
    extensions
      .map((e) => String(e || '').trim().toLowerCase())
      .filter(Boolean)
      .map((e) => (e.startsWith('.') ? e : `.${e}`)),
  );
}

// Linear-time wildcard matcher (avoids ReDoS — SEC-10)
export function matchesPattern(name, pattern) {
  if (!pattern) return true;
  const p = String(pattern).trim().toLowerCase();
  if (!p) return true;
  const s = String(name || '').toLowerCase();
  if (!p.includes('*')) return s.includes(p);

  let si = 0;
  let pi = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (si < s.length) {
    if (pi < p.length && p[pi] === s[si]) {
      si++;
      pi++;
    } else if (pi < p.length && p[pi] === '*') {
      starIdx = pi;
      matchIdx = si;
      pi++;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx++;
      si = matchIdx;
    } else {
      return false;
    }
  }
  while (pi < p.length && p[pi] === '*') pi++;
  return pi === p.length;
}

export function listLocalFolder(args = {}, { allowedDirs = [] } = {}) {
  const folderInput = String(args.folderPath || '').trim();
  if (!folderInput) {
    throw new Error('folderPath is required.');
  }

  let folderReal;
  try {
    folderReal = fs.realpathSync(path.resolve(folderInput));
  } catch {
    throw new Error(`Folder does not exist: "${folderInput}"`);
  }

  const stat = fs.statSync(folderReal);
  if (!stat.isDirectory()) {
    throw new Error(`Path is not a directory: "${folderReal}"`);
  }

  const normalizedAllowed = normalizeAllowedDirs(allowedDirs);
  assertAllowed(folderReal, normalizedAllowed);

  const extSet = normalizeExtensions(args.extensions);
  const pattern = args.pattern || '';
  const recursive = Boolean(args.recursive);
  const limit = Math.min(Math.max(Number(args.limit) || 100, 1), MAX_LIST_ENTRIES);

  const files = [];
  let truncated = false;

  function walk(dir, depth) {
    if (files.length >= limit) {
      truncated = true;
      return;
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= limit) {
        truncated = true;
        return;
      }
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (recursive && depth < 4) {
          try {
            const subReal = fs.realpathSync(fullPath);
            if (!isSensitiveSystemPath(subReal) && isPathInsideAllowedDirs(subReal, normalizedAllowed)) {
              walk(subReal, depth + 1);
            }
          } catch {
            // skip unreadable subdirectories
          }
        }
        continue;
      }
      if (!entry.isFile()) continue;

      const ext = path.extname(entry.name).toLowerCase();
      if (extSet && !extSet.has(ext)) continue;
      if (!matchesPattern(entry.name, pattern)) continue;

      try {
        const realFile = fs.realpathSync(fullPath);
        if (isSensitiveSystemPath(realFile) || !isPathInsideAllowedDirs(realFile, normalizedAllowed)) {
          continue;
        }
        const st = fs.statSync(realFile);
        files.push({
          name: entry.name,
          path: realFile,
          extension: ext,
          sizeBytes: st.size,
          sizeHuman: formatBytes(st.size),
          modifiedAt: st.mtime.toISOString(),
        });
      } catch {
        // skip unreadable files
      }
    }
  }

  walk(folderReal, 0);

  const totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);
  return {
    folderPath: folderReal,
    count: files.length,
    truncated,
    totalBytes,
    totalHuman: formatBytes(totalBytes),
    files,
  };
}

export function resolveUploadFiles(args = {}, { allowedDirs = [] } = {}) {
  const normalizedAllowed = normalizeAllowedDirs(allowedDirs);
  const candidatePaths = [];

  if (Array.isArray(args.paths) && args.paths.length > 0) {
    for (const p of args.paths) {
      const s = String(p || '').trim();
      if (s) candidatePaths.push(s);
    }
  }

  if (args.folderPath) {
    const listed = listLocalFolder(
      {
        folderPath: args.folderPath,
        extensions: args.extensions,
        pattern: args.pattern,
        recursive: args.recursive,
        limit: Math.min(Number(args.maxFiles) || 50, MAX_UPLOAD_FILES),
      },
      { allowedDirs: normalizedAllowed },
    );
    for (const f of listed.files) {
      candidatePaths.push(f.path);
    }
  }

  if (candidatePaths.length === 0) {
    throw new Error(
      'No files to upload. Provide `paths` (array of local file paths) or `folderPath` (with optional `extensions`/`pattern`).',
    );
  }

  if (candidatePaths.length > MAX_UPLOAD_FILES) {
    throw new Error(`Too many files (${candidatePaths.length}). Maximum per upload call is ${MAX_UPLOAD_FILES}.`);
  }

  const seen = new Set();
  const resolvedFiles = [];

  for (const rawPath of candidatePaths) {
    let real;
    try {
      real = fs.realpathSync(path.resolve(rawPath));
    } catch {
      throw new Error(`File not found on local device: "${rawPath}"`);
    }
    const st = fs.statSync(real);
    if (!st.isFile()) {
      throw new Error(`Expected a regular file, not a directory: "${real}"`);
    }
    assertAllowed(real, normalizedAllowed);

    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    if (seen.has(key)) continue;
    seen.add(key);

    resolvedFiles.push({
      name: path.basename(real),
      path: real,
      sizeBytes: st.size,
      sizeHuman: formatBytes(st.size),
    });
  }

  const totalBytes = resolvedFiles.reduce((sum, f) => sum + f.sizeBytes, 0);
  return {
    files: resolvedFiles,
    paths: resolvedFiles.map((f) => f.path),
    count: resolvedFiles.length,
    totalBytes,
    totalHuman: formatBytes(totalBytes),
  };
}
