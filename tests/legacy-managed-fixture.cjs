/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

async function writeLegacyManagedLibrary(root, source, overrides = {}, state = {}) {
  const bytes = await fs.readFile(source);
  const hash = createHash('sha256').update(bytes).digest('hex');
  const extension = path.extname(source).toLowerCase();
  const kind = overrides.kind ?? (extension === '.fla' ? 'fla' : 'audio');
  const asset = {
    id: 'legacy-asset', hash, name: path.parse(source).name, originalName: path.basename(source),
    kind, assetType: kind === 'audio' ? 'audio' : 'ordinary', extension,
    managedPath: `assets/${hash}${extension}`, sourcePaths: [await fs.realpath(source)],
    categoryId: null, categoryIds: [], tags: [], favorite: false, likedAt: null,
    previewPath: null, previewStatus: kind === 'audio' ? 'none' : kind === 'image' ? 'ready' : 'pending',
    previewResolution: null, createdAt: '2026-01-01T00:00:00.000Z', ...overrides,
  };
  for (const relative of [asset.managedPath, asset.previewPath].filter(Boolean)) {
    const payload = path.join(root, relative);
    await fs.mkdir(path.dirname(payload), { recursive: true });
    await fs.writeFile(payload, bytes);
  }
  await fs.writeFile(path.join(root, 'library.json'), JSON.stringify({
    categories: [], history: [], ...state, version: 1, assets: [asset],
  }));
  return asset;
}

module.exports = { writeLegacyManagedLibrary };
