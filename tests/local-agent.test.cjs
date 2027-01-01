/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { createHost } = require('../desktop/host.cjs');
const { createLocalAgent, commandId } = require('../desktop/local-agent.cjs');

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'anshelf-local-agent-'));
  const root = path.join(base, 'library');
  const commands = path.join(base, 'commands');
  const source = path.join(base, 'source');
  await fs.mkdir(source);
  const original = Buffer.from('fixture audio');
  const file = path.join(source, '周野.wav');
  await fs.writeFile(file, original);
  const host = await createHost({ root });
  const navigation = [];
  const agent = createLocalAgent({ host, commands, showSearch: query => navigation.push(query) });
  t.after(async () => { host.close(); await fs.rm(base, { recursive: true, force: true }); });
  async function submit(request) {
    const id = randomUUID();
    const dir = path.join(commands, id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'request.json'), JSON.stringify(request));
    await agent.handle(id);
    await assert.rejects(fs.stat(path.join(dir, 'request.json')), { code: 'ENOENT' });
    const response = JSON.parse(await fs.readFile(path.join(dir, 'response.json'), 'utf8'));
    await agent.handle(id); // relaunching with the same request ID cannot repeat a write
    return response;
  }
  return { agent, navigation, submit, source, file, original };
}

const tool = (name, args, importDirectory) => ({ method: 'tools/call', name, arguments: args, ...(importDirectory ? { importDirectory } : {}) });

test('local launch accepts only one exact command ID', () => {
  const id = randomUUID();
  assert.equal(commandId(['manager.exe', `--anshelf-agent-command=${id}`]), id);
  assert.equal(commandId(['manager.exe', '--anshelf-agent-command=../../outside']), null);
  assert.equal(commandId([`--anshelf-agent-command=${id}`, `--anshelf-agent-command=${id}`]), null);
});

test('local agent can import, search on screen, rename and organize without HTTP or a dialog', async t => {
  const { submit, navigation, source, file, original } = await fixture(t);
  const call = async (...args) => {
    const reply = await submit(tool(...args));
    assert.equal(reply.ok, true, reply.error);
    return reply.result;
  };
  assert.ok((await submit({ method: 'tools/list' })).result.tools.some(item => item.name === 'asset_show_in_app'));
  assert.equal((await submit(tool('asset_import', { mode: 'audio', directory: '.' }))).ok, false);
  const { assets: [asset] } = await call('asset_import', { mode: 'audio', paths: ['周野.wav'] }, source);
  assert.deepEqual(await fs.readFile(file), original);
  assert.equal((await call('asset_search', { query: '周野' })).items[0].id, asset.id);
  assert.deepEqual(navigation, []);
  const shown = await call('asset_show_in_app', { query: '周野' });
  assert.equal(shown.items[0].id, asset.id);
  assert.deepEqual(navigation, ['周野']);
  const { category } = await call('category_create', { name: '角色配音', scope: 'audio' });
  await call('asset_categorize', { ids: [asset.id], categoryId: category.id, action: 'add' });
  await call('asset_update', { id: asset.id, name: '周野 - 配音', tags: ['对白'] });
  assert.equal((await call('asset_search', { categoryId: category.id, query: '对白' })).items[0].name, '周野 - 配音');
  assert.equal((await submit(tool('removeAssets', { ids: [asset.id] }))).ok, false);
});
