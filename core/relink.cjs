/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
'use strict';
const path = require('node:path');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { promises: fs, constants } = process.versions.electron ? require('original-fs') : require('node:fs');

const windows = process.platform === 'win32';
const statOptions = { bigint: true };
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const counts = () => ({ linked: 0, ambiguous: 0, missing: 0, failed: 0 });
const pathKey = filename => windows ? filename.toLowerCase() : filename;
const extensionOf = filename => path.extname(filename).toLowerCase();

class UnsafePath extends Error {
  constructor(message, fileInfo) {
    super(message);
    this.fileInfo = fileInfo;
  }
}

function absolutePath(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input) || input.includes('\0')
    || (windows && !/^[a-z]:[/\\]/i.test(input))) throw new UnsafePath('Expected an absolute local path');
  const parts = input.slice(path.parse(input).root.length).split(windows ? /[/\\]/ : '/').filter(Boolean);
  if (parts.some(part => part === '.' || part === '..' || (windows && (
    /[<>:"|?*\x00-\x1f]|[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)
  )))) throw new UnsafePath('Path contains an invalid component');
  return path.resolve(input);
}

function inside(root, filename) {
  const relative = path.relative(root, filename);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

async function checkedPath(filename, directory = false) {
  const root = path.parse(filename).root;
  const parts = path.relative(root, filename).split(path.sep).filter(Boolean);
  let entry = root;
  let info = await fs.lstat(root, statOptions);
  for (const part of parts) {
    if (!info.isDirectory() || info.isSymbolicLink()) throw new UnsafePath('Path includes a link or a non-directory');
    entry = path.join(entry, part);
    info = await fs.lstat(entry, statOptions);
  }
  if (info.isSymbolicLink() || (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n)) {
    throw new UnsafePath('Expected an unlinked regular file or directory', info.isFile() ? info : undefined);
  }
  const canonical = await fs.realpath(filename);
  if (pathKey(canonical) !== pathKey(filename)) throw new UnsafePath('Path resolves through an alias');
  return { filename: canonical, info };
}

function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs && left.nlink === right.nlink;
}

async function readCandidate(filename) {
  const candidate = await checkedPath(filename);
  const handle = await fs.open(candidate.filename, readFlags);
  try {
    const opened = await handle.stat(statOptions);
    if (!opened.isFile() || !sameFile(candidate.info, opened)) throw new Error('File changed before reading');
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false, highWaterMark: 256 * 1024 })) {
      hash.update(chunk);
    }
    if (!sameFile(opened, await handle.stat(statOptions)) || !await currentCandidate(candidate)) {
      throw new Error('File changed while reading');
    }
    return { ...candidate, hash: hash.digest('hex') };
  } finally {
    await handle.close();
  }
}

async function currentCandidate(candidate) {
  const current = await checkedPath(candidate.filename);
  return sameFile(candidate.info, current.info);
}

function contentKey({ extension, hash }) {
  return extension + ':' + hash;
}

function linkedAsset(asset) {
  return asset?.managedPath === null && typeof asset.linkedPath === 'string';
}

async function originalMissing(asset, root) {
  if (!linkedAsset(asset)) return false;
  const original = absolutePath(asset.linkedPath);
  if (inside(root, original)) return false;
  try {
    await checkedPath(original);
    return false;
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
}

function sameBinding(current, expected) {
  return linkedAsset(current) && current.linkedPath === expected.linkedPath
    && current.extension === expected.extension && current.hash === expected.hash;
}

function bind(asset, filename) {
  asset.linkedPath = filename;
  asset.sourcePaths = [filename];
}

function boundPaths(assets) {
  return new Set(assets.filter(linkedAsset).map(asset => pathKey(path.resolve(asset.linkedPath))));
}

async function commitMatches(library, root, matches, verifyScan) {
  if (!matches.length) return 0;
  try {
    return await library.change(async state => {
      if (state.version !== 2) return 0;
      const assets = new Map(state.assets.map(asset => [asset.id, asset]));
      const occupied = boundPaths(state.assets);
      const changedExtensions = await verifyScan?.(occupied);
      const competing = verifyScan ? await competingMatches(state.assets, matches, root) : null;
      let linked = 0;
      for (const { expected, candidate } of matches) {
        const asset = assets.get(expected.id);
        const key = pathKey(candidate.filename);
        if (changedExtensions?.has(expected.extension) || competing?.has(contentKey(expected))
          || !sameBinding(asset, expected) || occupied.has(key)) continue;
        try {
          if (!await originalMissing(asset, root) || !await currentCandidate(candidate)) continue;
        } catch {
          continue;
        }
        bind(asset, candidate.filename);
        occupied.add(key);
        linked++;
      }
      return linked;
    }, false);
  } catch {
    // Library.change installs the draft only after a successful index write.
    return 0;
  }
}

async function competingMatches(assets, matches, root) {
  const expectedIds = new Map(matches.map(({ expected }) => [contentKey(expected), expected.id]));
  const competing = new Set();
  for (const asset of assets) {
    if (!linkedAsset(asset)) continue;
    const key = contentKey(asset);
    if (!expectedIds.has(key) || expectedIds.get(key) === asset.id || competing.has(key)) continue;
    try {
      if (await originalMissing(asset, root)) competing.add(key);
    } catch {
      competing.add(key);
    }
  }
  return competing;
}

async function relinkOne(library, id, absoluteFilename) {
  const result = counts();
  try {
    const expected = library.getAsset(id);
    const root = await fs.realpath(library.root);
    const filename = absolutePath(absoluteFilename);
    if (!linkedAsset(expected) || inside(root, filename) || extensionOf(filename) !== expected.extension.toLowerCase()
      || !await originalMissing(expected, root)) throw new UnsafePath('File is ineligible for relinking');
    const candidate = await readCandidate(filename);
    if (inside(root, candidate.filename) || candidate.hash !== expected.hash) throw new UnsafePath('File does not match');

    result.linked = await commitMatches(library, root, [{ expected, candidate }]);
    result.failed = 1 - result.linked;
    return result;
  } catch (error) {
    return { ...result, [error.code === 'ENOENT' ? 'missing' : 'failed']: 1 };
  }
}

async function missingAssets(assets, root, result) {
  const groups = new Map();
  let total = 0;
  for (const asset of assets.filter(linkedAsset)) {
    try {
      if (!await originalMissing(asset, root)) continue;
      if (!groups.has(asset.extension)) groups.set(asset.extension, new Map());
      const hashes = groups.get(asset.extension);
      if (!hashes.has(asset.hash)) hashes.set(asset.hash, { assets: [], match: null, multiple: false });
      hashes.get(asset.hash).assets.push(asset);
      total++;
    } catch {
      result.failed++;
    }
  }
  return { groups, total };
}

async function scanFolder(directory, root, groups, occupied, onEntry) {
  const directories = [];
  const files = [];
  const reserved = [];
  const failedExtensions = new Set();

  async function scan(folder) {
    const checked = await checkedPath(folder, true);
    directories.push(checked);
    for await (const entry of await fs.opendir(checked.filename)) {
      const update = onEntry();
      if (update) await update;
      if (entry.isSymbolicLink()) continue;
      const filename = path.join(checked.filename, entry.name);
      if (inside(root, filename)) continue;
      if (entry.isDirectory()) {
        await scan(filename);
      } else if (entry.isFile()) {
        const extension = extensionOf(filename);
        const hashes = groups.get(extension);
        if (!hashes) continue;
        if (occupied.has(pathKey(filename))) {
          reserved.push({ filename, extension });
          continue;
        }
        try {
          const candidate = await readCandidate(absolutePath(filename));
          files.push({ filename: candidate.filename, info: candidate.info, extension });
          const group = hashes.get(candidate.hash);
          if (!group || occupied.has(pathKey(candidate.filename))) continue;
          if (group.match) group.multiple = true;
          else group.match = candidate;
        } catch (error) {
          // Ignore unsupported entries, but don't guess at uniqueness if a
          // regular file of the target extension couldn't be verified.
          if (error instanceof UnsafePath) {
            if (error.fileInfo) files.push({ filename, info: error.fileInfo, extension });
          } else {
            failedExtensions.add(extension);
          }
        }
      }
    }
  }

  await scan(directory);
  return { directories, files, reserved, failedExtensions };
}

async function changedScanExtensions(scan, extensions, occupied) {
  // Names can appear or disappear between listing and commit. Directory stamps
  // cover those changes, while file stamps cover in-place edits to any peer.
  for (const directory of scan.directories) {
    const current = await checkedPath(directory.filename, true);
    if (!sameFile(directory.info, current.info)) return extensions;
  }
  const changed = new Set();
  for (const { filename, extension } of scan.reserved) {
    if (!occupied.has(pathKey(filename))) changed.add(extension);
  }
  for (const { filename, info, extension } of scan.files) {
    if (!extensions.has(extension) || changed.has(extension)) continue;
    try {
      if (!sameFile(info, await fs.lstat(filename, statOptions))) changed.add(extension);
    } catch {
      changed.add(extension);
    }
  }
  return changed;
}

async function relinkFolder(library, absoluteDir, { onProgress } = {}) {
  const result = counts();
  let scanned = 0;
  let total = 0;
  let lastUpdate = -Infinity;
  const progress = async phase => {
    if (typeof onProgress !== 'function') return;
    lastUpdate = performance.now();
    // A UI progress listener can disappear or fail independently of the scan.
    try { await onProgress({ phase, scanned, total, ...result }); } catch {}
  };
  try {
    const root = await fs.realpath(library.root);
    const { assets } = library.snapshot();
    const pending = await missingAssets(assets, root, result);
    total = pending.total;
    if (!total) return result;
    const directory = absolutePath(absoluteDir);
    if (inside(root, directory)) throw new UnsafePath('Select a folder outside the library');
    await checkedPath(directory, true);

    await progress('scan');
    const scan = await scanFolder(directory, root, pending.groups, boundPaths(assets), () => {
      scanned++;
      if (typeof onProgress === 'function' && performance.now() - lastUpdate >= 250) return progress('scan');
    });

    const matches = [];
    for (const [extension, hashes] of pending.groups) {
      for (const { assets, match, multiple } of hashes.values()) {
        if (scan.failedExtensions.has(extension)) result.failed += assets.length;
        else if (!match) result.missing += assets.length;
        else if (multiple || assets.length > 1) result.ambiguous += assets.length;
        else matches.push({ expected: assets[0], candidate: match });
      }
    }
    if (matches.length) {
      await progress('commit');
      const extensions = new Set(matches.map(({ expected }) => expected.extension));
      result.linked = await commitMatches(library, root, matches, occupied => changedScanExtensions(scan, extensions, occupied));
      result.failed += matches.length - result.linked;
    }
  } catch (error) {
    if (!scanned && error.code === 'ENOENT') result.missing += total || 1;
    else result.failed += total || 1;
  } finally {
    await progress('done');
  }
  return result;
}

module.exports = { relinkOne, relinkFolder };
