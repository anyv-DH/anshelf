/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const path = require('node:path');
const fs = (process.versions.electron ? require('original-fs') : require('node:fs')).promises;
const { createAgentTools } = require('./agent-tools.cjs');
const { selectImportDirectory } = require('./agent-import.cjs');

const PREFIX = '--anshelf-agent-command=';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_BYTES = 64 * 1024;
const MAX_ACTIVE = 4;
const record = value => value && typeof value === 'object' && !Array.isArray(value);

function commandId(argv = []) {
  const matches = argv.filter(arg => arg.startsWith(PREFIX));
  const id = matches.length === 1 ? matches[0].slice(PREFIX.length) : '';
  return ID.test(id) ? id : null;
}

function createLocalAgent({ host, commands, showSearch }) {
  const tools = createAgentTools(host, { showSearch });
  let active = 0;
  let importing = false;
  let closed = false;
  const running = new Set();
  const assertActive = () => { if (closed) throw new Error('素材管理器正在退出'); };

  async function execute(request) {
    if (!record(request)) throw new Error('本机 Agent 命令格式不正确');
    if (request.method === 'tools/list' && Object.keys(request).length === 1) return { tools: tools.list() };
    const { method, name, arguments: args = {}, importDirectory } = request;
    if (method !== 'tools/call' || !tools.has(name) || Object.keys(request).some(key => !['method', 'name', 'arguments', 'importDirectory'].includes(key))) {
      throw new Error('未知的本机 Agent 命令，请先查询工具清单');
    }
    const usesDirectory = name === 'asset_import' || name === 'import_list';
    if (importDirectory !== undefined && (!usesDirectory || typeof importDirectory !== 'string' || !importDirectory || importDirectory.length > 1024)) {
      throw new Error('请只为导入工具指定本机导入文件夹');
    }
    if (name === 'asset_import' && importing) throw new Error('正在处理另一项本机导入，请稍后重试');
    if (name === 'asset_import') importing = true;
    try {
      const scope = importDirectory === undefined ? null : await selectImportDirectory(importDirectory, host.root);
      return await tools.call(name, args, { scope, assertActive });
    } finally { if (name === 'asset_import') importing = false; }
  }

  async function handle(id) {
    if (closed || typeof id !== 'string' || !ID.test(id) || running.has(id)) return;
    running.add(id);
    const dir = path.join(commands, id);
    const requestPath = path.join(dir, 'request.json');
    try {
      for (const folder of [commands, dir]) {
        const info = await fs.lstat(folder);
        if (!info.isDirectory() || info.isSymbolicLink()) return;
      }
      const info = await fs.lstat(requestPath);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) return;
      const file = await fs.open(requestPath, 'r');
      let read;
      const bytes = Buffer.alloc(MAX_BYTES + 1);
      try { read = await file.read(bytes, 0, bytes.length, 0); }
      finally { await file.close(); }
      // Consume before dispatch. A replay of the launch does not repeat a mutation.
      await fs.unlink(requestPath);
      let response;
      if (active >= MAX_ACTIVE) response = { ok: false, error: '本机 Agent 忙，请稍后重试' };
      else {
        active++;
        try {
          assertActive();
          if (read.bytesRead > MAX_BYTES) throw new Error('本机 Agent 命令过长');
          let request;
          try { request = JSON.parse(bytes.subarray(0, read.bytesRead).toString('utf8')); }
          catch { throw new Error('本机 Agent 命令需要有效的 JSON'); }
          response = { ok: true, result: await execute(request) };
        } catch (error) {
          response = { ok: false, error: error.code ? '素材库当前无法完成操作，请检查管理器后重试' : error.message || '操作失败' };
        } finally { active--; }
      }
      const temporary = path.join(dir, 'response.tmp');
      await fs.writeFile(temporary, JSON.stringify(response), { flag: 'wx' });
      await fs.rename(temporary, path.join(dir, 'response.json'));
    } catch { /* request expired, was already consumed, or its directory is gone */ }
    finally { running.delete(id); }
  }

  return { handle, close: () => { closed = true; } };
}

module.exports = { commandId, createLocalAgent };
