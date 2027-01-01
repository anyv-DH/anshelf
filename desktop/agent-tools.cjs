/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const { filterAssets, assetCategoryIds } = require('../core/library.cjs');
const { MAX_IMPORT_FILES, listImportPaths, resolveImportPaths, relativeTo } = require('./agent-import.cjs');

const text = (maxLength, minLength = 1) => ({ type: 'string', minLength, maxLength });
const choice = (...values) => ({ type: 'string', enum: values });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const array = (items, maxItems, minItems = 1) => ({ type: 'array', items, minItems, maxItems });
const fields = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const bool = { type: 'boolean' };
const id = text(128);
const name = text(200);
const mode = choice('ordinary', 'effect', 'audio', 'image');
const directory = { ...text(1024), description: 'Relative subfolder; use . for the selected folder itself.' };
const paging = { limit: integer(1, 100), offset: integer(0, 1_000_000) };

function valid(value, schema) {
  switch (schema.type) {
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        && schema.required.every(key => Object.hasOwn(value, key))
        && Object.keys(value).every(key => Object.hasOwn(schema.properties, key) && valid(value[key], schema.properties[key]));
    case 'string':
      return typeof value === 'string' && (schema.enum ? schema.enum.includes(value) : value.length >= schema.minLength && value.length <= schema.maxLength);
    case 'boolean': return typeof value === 'boolean';
    case 'integer': return Number.isInteger(value) && value >= schema.minimum && value <= schema.maximum;
    case 'array': return Array.isArray(value) && value.length >= schema.minItems && value.length <= schema.maxItems && value.every(item => valid(item, schema.items));
    default: return false;
  }
}

function categoryView(category) {
  const { id, name, parentId, scope, kind } = category;
  return { id, name, parentId, scope, kind: kind || 'category' };
}

function assetView(asset) {
  const { id, name, originalName, kind, assetType, extension, tags, favorite, createdAt, previewStatus } = asset;
  return { id, name, originalName, kind: kind || 'fla', assetType, extension, tags, favorite, createdAt, previewStatus, categoryIds: assetCategoryIds(asset) };
}

function page(items, { limit = 30, offset = 0 }, map) {
  const end = offset + limit;
  return { items: items.slice(offset, end).map(map), total: items.length, nextOffset: end < items.length ? end : null };
}

function description(name, description, inputSchema, readOnlyHint, destructiveHint = false) {
  return { name, description, inputSchema, annotations: { readOnlyHint, destructiveHint, idempotentHint: name !== 'category_create', openWorldHint: false } };
}

function createAgentTools(host, { showSearch } = {}) {
  const find = id => {
    const asset = host.library.getAsset(id);
    if (!asset) throw new Error('素材不存在，请先搜索或确认素材 ID');
    return assetView(asset);
  };
  const assets = (...ids) => ids.map(find);
  const tools = new Map();
  function add(spec, execute) { tools.set(spec.name, { spec, execute }); }

  const searchAssets = ({ query = '', categoryId, kind, assetType, favorites, sort, ...pagination }, exactPhrase = false) => {
    const { assets, categories } = host.library.snapshot();
    if (categoryId && categoryId !== 'uncategorized' && !categories.some(category => category.id === categoryId)) throw new Error('分类不存在');
    const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const matching = assets.filter(asset => {
      if ((kind && (asset.kind || 'fla') !== kind) || (assetType && asset.assetType !== assetType)) return false;
      const values = [asset.name, asset.originalName, ...(asset.tags || [])];
      if (exactPhrase) return values.some(value => String(value || '').toLocaleLowerCase().includes(query.toLocaleLowerCase()));
      const text = values.join(' ').toLocaleLowerCase();
      return words.every(word => text.includes(word));
    });
    return page(filterAssets(matching, { categoryId, categories, favorites, sort }), pagination, assetView);
  };
  add(description('asset_search', 'Search the local AnShelf library by name, original filename, or tags. A category filter includes its descendants; use uncategorized for assets without a category.', fields({
    query: text(300, 0), categoryId: id, kind: choice('fla', 'audio', 'image'), assetType: choice('ordinary', 'effect', 'audio'), favorites: bool, sort: choice('newest', 'oldest', 'name-asc', 'name-desc'), ...paging,
  }), true), args => searchAssets(args));
  if (showSearch) add(description('asset_show_in_app', 'Bring AnShelf to the front and show matching assets in the desktop search box, across all categories. Returns matching metadata. Does not modify the library.', fields({ query: text(300), ...paging }, ['query']), true), async ({ query, ...pagination }) => {
    const term = query.trim();
    if (!term) throw new Error('请输入要查找的素材名称或标签');
    await showSearch(term);
    return { query: term, ...searchAssets({ query: term, ...pagination }, true) };
  });

  add(description('asset_get', 'Get one asset’s metadata and category IDs. Does not return media data or filesystem paths.', fields({ id }, ['id']), true), args => ({ asset: find(args.id) }));
  add(description('category_list', 'List local categories and project folders, including their parent IDs and scopes.', fields(paging), true), args => page(host.library.snapshot().categories, args, categoryView));
  add(description('category_create', 'Create a category. Omit parentId for a top-level category. Child categories inherit the scope of their parent.', fields({ name, parentId: id, scope: choice('all', 'ordinary', 'effect', 'audio') }, ['name']), false), async ({ name, parentId, scope }) => ({ category: categoryView(await host.api.createCategory(name, parentId, scope)) }));
  add(description('category_rename', 'Rename a user-created category. Supply parentId to move it into another category; use an empty parentId to move it to the top level.', fields({ id, name, parentId: text(128, 0) }, ['id', 'name']), false, true), async ({ id, name, parentId }) => {
    return { category: categoryView(await host.api.renameCategory(id, name, parentId === '' ? null : parentId)) };
  });

  add(description('asset_update', 'Edit the display name, tags or favorite flag. Supply only fields to change. Supplying tags replaces the whole list; read existing tags first if you intend to add to them.', fields({ id, name, tags: array(text(200), 100, 0), favorite: bool }, ['id']), false, true), async ({ id, ...patch }) => {
    if (!Object.keys(patch).length) throw new Error('请至少指定一个需要修改的字段');
    return { asset: assetView(await host.api.updateAsset(id, patch)) };
  });

  add(description('asset_categorize', 'Add assets to a category, remove them from just that category, or explicitly replace all their assigned categories (replace). This changes metadata only.', fields({ ids: array(id, 100), categoryId: id, action: choice('add', 'remove', 'replace') }, ['ids', 'categoryId', 'action']), false, true), async ({ ids, categoryId, action }) => {
    const change = { add: host.api.addToCategory, remove: host.api.removeFromCategory, replace: host.api.assignCategory }[action];
    await change(ids, categoryId);
    return { assets: assets(...new Set(ids)) };
  });

  add(description('import_list', 'Discover supported files inside the user-selected import folder, recursively. Results are relative paths. Use these paths with asset_import.', fields({ mode, directory, ...paging }, ['mode']), true), async ({ mode, directory, ...pagination }, context) => {
    const items = await listImportPaths(context.scope, { mode, directory });
    context.assertActive();
    return page(items, pagination, path => ({ path }));
  });

  add(description('asset_import', 'Register supported local files by original path in AnShelf. Editing via Animate saves to the original file. Provide either relative file paths or one relative directory to import recursively (use . for the root). A call imports at most 100 files. Duplicate assets are skipped. Set mode to ordinary or effect for FLA, audio for MP3/WAV/OGG/FLAC, or image for PNG/JPG/JPEG/WEBP/GIF.', fields({ mode, directory, paths: array(text(1024), MAX_IMPORT_FILES), categoryId: id }, ['mode']), false), async ({ mode, directory, paths, categoryId }, context) => {
    const files = await resolveImportPaths(context.scope, { mode, directory, paths });
    context.assertActive();
    if (!files.length) return { added: 0, duplicates: 0, failed: [], assets: [] };
    const result = await host.api.importPaths(files, { mode, categoryId, onlyNew: true, preferExistingPreview: false });
    return { added: result.added, duplicates: result.duplicates, assets: result.assets.map(assetView), failed: result.failed.map(item => ({ path: relativeTo(context.scope.directory, item.path), error: /\bE[A-Z]{3,}\b/.test(item.error) ? '无法读取或保存此素材' : item.error })) };
  });

  return {
    list: () => [...tools.values()].map(tool => tool.spec),
    has: name => tools.has(name),
    call: (name, args, context) => {
      const { spec, execute } = tools.get(name);
      if (!valid(args, spec.inputSchema)) throw new Error('工具参数无效，请参阅其 inputSchema');
      context.assertActive();
      return execute(args, context);
    },
  };
}

module.exports = { createAgentTools };
