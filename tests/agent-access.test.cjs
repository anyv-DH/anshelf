/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createHost } = require('../desktop/host.cjs');
const { createAgentAccess } = require('../desktop/agent-access.cjs');

async function fixture(t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'anshelf-agent-'));
  const root = path.join(tmp, 'library');
  const incoming = path.join(tmp, 'incoming');
  await fs.mkdir(path.join(incoming, '拟音'), { recursive: true });
  await fs.writeFile(path.join(incoming, '拟音', '门声.wav'), 'audio fixture');
  await fs.writeFile(path.join(incoming, 'readme.txt'), 'ignored');
  await fs.writeFile(path.join(tmp, 'private.wav'), 'private fixture');
  const host = await createHost({ root, render: async () => { throw new Error('not required'); } });
  const agent = createAgentAccess({ host, version: '0.0.0-test', port: 0 });
  t.after(async () => { await agent.disable(); host.close(); await fs.rm(tmp, { recursive: true, force: true }); });
  return { agent, host, root, incoming, tmp };
}

function client({ url, token }) {
  let id = 0;
  function post(body, headers = {}, options = {}) {
    const bytes = Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const request = http.request(url, { method: 'POST', ...options, headers: {
        authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream',
        'content-type': 'application/json', 'content-length': bytes.length, ...headers,
      } }, response => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, body: text ? JSON.parse(text) : null }));
        response.on('error', reject);
      });
      request.on('error', reject);
      request.end(bytes);
    });
  }
  const rpc = (method, params, headers) => post({ jsonrpc: '2.0', id: ++id, method, params }, headers);
  const call = async (name, args) => {
    const response = await rpc('tools/call', { name, arguments: args });
    assert.equal(response.status, 200);
    return response.body.result || response.body.error;
  };
  const tool = async (name, args) => {
    const result = await call(name, args);
    assert.ok(result.structuredContent, result.content?.[0]?.text || result.message);
    return result.structuredContent;
  };
  return { post, rpc, call, tool };
}

const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
const init = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } };

test('Agent access is off by default, negotiates MCP, rejects unauthorized requests and revokes tokens', async t => {
  const { agent } = await fixture(t);
  assert.equal(agent.status().enabled, false);
  assert.throws(() => agent.connection(), /启用/);
  await agent.enable();
  const first = agent.connection();
  assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  assert.match(first.token, /^[a-zA-Z0-9_-]{43}$/);
  assert.equal(Object.hasOwn(agent.status(), 'token'), false);
  const c = client(first);
  assert.equal((await c.post(ping, { authorization: 'Bearer invalid' })).status, 401);
  assert.equal((await c.post(ping, { origin: 'https://example.org' })).status, 403);
  assert.equal((await c.post(ping, { host: 'example.org' })).status, 403);
  assert.equal((await c.post(ping, { 'mcp-protocol-version': 'invalid' })).status, 400);
  assert.equal((await c.post(ping, {}, { method: 'GET' })).status, 405);
  const handshake = await c.rpc('initialize', init);
  assert.equal(handshake.body.result.protocolVersion, init.protocolVersion);
  assert.deepEqual(handshake.body.result.capabilities, { tools: {} });
  assert.deepEqual(await c.post({ jsonrpc: '2.0', method: 'notifications/initialized' }), { status: 202, body: null });
  const listed = (await c.rpc('tools/list')).body.result.tools;
  assert.equal(listed.find(tool => tool.name === 'asset_search').annotations.readOnlyHint, true);
  assert.equal(listed.find(tool => tool.name === 'asset_update').annotations.readOnlyHint, false);
  assert.equal((await c.call('removeAssets', { ids: ['anything'] })).code, -32602);
  await agent.disable();
  await assert.rejects(c.post(ping), /ECONNREFUSED|ECONNRESET/);
  await agent.enable();
  const second = agent.connection();
  assert.notEqual(second.token, first.token);
  assert.equal((await client({ ...second, token: first.token }).post(ping)).status, 401);
});

test('Agent auth listener can recover from a port already in use', async t => {
  const { host } = await fixture(t);
  const busy = http.createServer();
  await new Promise(resolve => busy.listen(0, '127.0.0.1', resolve));
  t.after(() => busy.close());
  const agent = createAgentAccess({ host, version: 'test', port: busy.address().port });
  t.after(() => agent.disable());
  await assert.rejects(agent.enable(), /端口/);
  assert.equal(agent.status().enabled, false);
  await new Promise(resolve => busy.close(resolve));
  await agent.enable();
  assert.equal(agent.status().enabled, true);
});

test('Agent imports and edits the same library, leaves source files intact and does not recategorize duplicates', async t => {
  const { agent, host, incoming } = await fixture(t);
  await agent.enable();
  const { call, tool } = client(agent.connection());
  assert.equal((await call('asset_import', { mode: 'audio', directory: '.' })).isError, true);
  await agent.setImportDirectory(incoming);
  const parent = (await tool('category_create', { name: 'Agent 音频', scope: 'audio' })).category;
  const category = (await tool('category_create', { name: '门', parentId: parent.id })).category;
  const second = (await tool('category_create', { name: '常用' })).category;
  const scan = await tool('import_list', { mode: 'audio' });
  assert.deepEqual(scan.items, [{ path: '拟音/门声.wav' }]);
  const first = await tool('asset_import', { mode: 'audio', paths: [scan.items[0].path], categoryId: category.id });
  assert.equal(first.added, 1);
  assert.equal(first.duplicates, 0);
  const { id } = first.assets[0];
  assert.equal(Object.hasOwn(first.assets[0], 'managedPath'), false);
  assert.equal(Object.hasOwn(first.assets[0], 'sourcePaths'), false);
  assert.equal(await fs.readFile(path.join(incoming, '拟音', '门声.wav'), 'utf8'), 'audio fixture');
  assert.equal((await host.api.snapshot()).assets.find(asset => asset.id === id).kind, 'audio');
  const repeated = await tool('asset_import', { mode: 'audio', directory: '.', categoryId: second.id });
  assert.equal(repeated.added, 0);
  assert.equal(repeated.duplicates, 1);
  assert.deepEqual((await tool('asset_get', { id })).asset.categoryIds, [category.id]);
  assert.equal((await call('asset_update', { id, name: '不会修改', sourcePaths: [] })).isError, true);
  await tool('asset_update', { id, name: '大门打开', tags: ['拟音'], favorite: true });
  await tool('asset_categorize', { ids: [id], categoryId: second.id, action: 'add' });
  const found = await tool('asset_search', { query: '门声.wav 拟音', categoryId: parent.id, kind: 'audio', favorites: true, limit: 1 });
  assert.equal(found.total, 1);
  assert.equal(found.items[0].name, '大门打开');
  assert.deepEqual(found.items[0].categoryIds, [category.id, second.id]);
  await tool('asset_categorize', { ids: [id], categoryId: category.id, action: 'remove' });
  await tool('category_rename', { id: second.id, name: '经常使用' });
  assert.equal((await tool('category_list', {})).items.find(item => item.id === second.id).name, '经常使用');
  assert.deepEqual((await tool('asset_get', { id })).asset.categoryIds, [second.id]);
  assert.deepEqual((await tool('asset_search', { categoryId: parent.id })).items, []);
});

test('Import rejects out-of-scope paths and folder links, and reports only relative paths', async t => {
  const { agent, host, incoming, root, tmp } = await fixture(t);
  await agent.enable();
  await assert.rejects(agent.setImportDirectory(root), /素材库/);
  await assert.rejects(agent.setImportDirectory(tmp), /素材库/);
  const outside = path.join(tmp, 'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'hidden.wav'), 'hidden fixture');
  await fs.symlink(outside, path.join(incoming, 'outside-link'), process.platform === 'win32' ? 'junction' : 'dir');
  await agent.setImportDirectory(incoming);
  const { call, tool } = client(agent.connection());
  for (const value of ['../private.wav', '拟音/../../private.wav', path.join(tmp, 'private.wav'), 'C:private.wav', '拟音/门声.wav:data', 'outside-link/hidden.wav', '拟音/门声.wav.']) {
    const result = await call('asset_import', { mode: 'audio', paths: ['拟音/门声.wav', value] });
    assert.equal(result.isError, true, value);
    assert.equal(JSON.stringify(result).includes(tmp.replaceAll('\\', '\\\\')), false);
  }
  assert.equal((await host.api.snapshot()).assets.length, 0);
  assert.equal((await call('asset_import', { mode: 'audio', directory: 'outside-link' })).isError, true);
  await fs.writeFile(path.join(incoming, 'bad.png'), 'this is not an image');
  const bad = await tool('asset_import', { mode: 'image', paths: ['bad.png'] });
  assert.equal(bad.added, 0);
  assert.equal(bad.failed[0].path, 'bad.png');
  assert.equal(JSON.stringify(bad).includes(tmp.replaceAll('\\', '\\\\')), false);
  assert.equal((await tool('asset_import', { mode: 'audio', directory: '.' })).added, 1);
  await agent.setImportDirectory(null);
  assert.equal((await call('import_list', { mode: 'audio' })).isError, true);
});
