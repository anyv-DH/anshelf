/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const http = require('node:http');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { createAgentTools } = require('./agent-tools.cjs');
const { selectImportDirectory } = require('./agent-import.cjs');

const PORT = 48732;
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const BODY_LIMIT = 64 * 1024;
const MAX_REQUESTS = 4;

function reply(res, status, body) {
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  if (body === undefined) return res.end();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);

async function readBody(req) {
  const chunks = [];
  let length = 0;
  for await (const bytes of req.iterator({ destroyOnReturn: false })) {
    length += bytes.length;
    if (length > BODY_LIMIT) return null;
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function createListener({ tools, token, version, getContext }) {
  const expected = Buffer.from(`Bearer ${token}`);
  let active = 0;
  let importing = false;
  const server = http.createServer({ headersTimeout: 7000, requestTimeout: 12000, connectionsCheckingInterval: 1000, keepAliveTimeout: 3500 }, async (req, res) => {
    const address = server.address();
    if (!address || req.headers.host !== `127.0.0.1:${address.port}` || req.headers.origin !== undefined) return reply(res, 403);
    if (req.url !== '/mcp') return reply(res, 404);
    const authorization = Buffer.from(req.headers.authorization || '');
    if (authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="AnShelf"');
      return reply(res, 401);
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return reply(res, 405);
    }
    if (!/^application\/json\s*(?:;|$)/i.test(req.headers['content-type'] || '')) return reply(res, 415);
    if (req.headers['mcp-protocol-version'] !== undefined && !PROTOCOLS.includes(req.headers['mcp-protocol-version'])) {
      return reply(res, 400, rpcError(null, -32600, 'Unsupported MCP protocol version'));
    }
    if (active >= MAX_REQUESTS) return reply(res, 429, rpcError(null, -32000, 'Too many requests'));
    active++;
    try {
      const body = await readBody(req);
      if (body === null) {
        res.setHeader('Connection', 'close');
        return reply(res, 413, rpcError(null, -32600, 'Request too large'));
      }
      let message;
      try { message = JSON.parse(body); }
      catch { return reply(res, 400, rpcError(null, -32700, 'Invalid JSON')); }
      const id = message?.id;
      if (!record(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string'
        || (id !== undefined && typeof id !== 'string' && !Number.isFinite(id))) {
        return reply(res, 400, rpcError(null, -32600, 'Invalid JSON-RPC request'));
      }
      if (id === undefined) return reply(res, 202);
      const { method, params } = message;
      const result = value => reply(res, 200, rpcResult(id, value));
      const fail = (code, text) => reply(res, 200, rpcError(id, code, text));
      if (method === 'initialize') {
        if (typeof params?.protocolVersion !== 'string') return fail(-32602, 'Missing protocol version');
        return result({ protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
          serverInfo: { name: 'anshelf', version }, capabilities: { tools: {} },
          instructions: 'Operate only on the local AnShelf library. Search or list first when an asset or category is ambiguous. Perform writes only when the user asked for them.' });
      }
      if (method === 'ping') return result({});
      if (method === 'tools/list') return result({ tools: tools.list() });
      if (method !== 'tools/call') return fail(-32601, 'Method not found');
      const name = params?.name;
      if (!tools.has(name)) return fail(-32602, 'Unknown tool');
      if (name === 'asset_import' && importing) return result({ isError: true, content: [{ type: 'text', text: '正在导入另一批素材，请稍后再试' }] });
      if (name === 'asset_import') importing = true;
      try {
        const value = await tools.call(name, params.arguments === undefined ? {} : params.arguments, getContext(res));
        return result({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value });
      } catch (error) {
        const text = error.code ? '素材库当前无法完成操作，请检查管理器后重试' : error.message || '操作失败';
        return result({ isError: true, content: [{ type: 'text', text }] });
      } finally {
        if (name === 'asset_import') importing = false;
      }
    } catch {
      if (!res.headersSent && !res.destroyed) return reply(res, 500, rpcError(null, -32603, 'Internal error'));
    } finally { active--; }
  });
  return server;
}

function createAgentAccess({ host, version, port = PORT, showSearch }) {
  const tools = createAgentTools(host, { showSearch });
  let session = null;
  let scope = null;
  let starting = null;

  const status = () => ({ enabled: Boolean(session?.url), url: session?.url || null, importDirectory: scope?.directory || null });
  async function enable() {
    if (starting) await starting;
    if (session) return status();
    const entry = { token: randomBytes(32).toString('base64url'), url: null };
    const server = createListener({ tools, token: entry.token, version, getContext: res => {
      const selected = scope;
      return { scope: selected, assertActive() {
        if (session !== entry || scope !== selected || res.destroyed) throw new Error('Agent 已断开，或导入文件夹已改变，请重新连接或重试');
      } };
    } });
    entry.server = server;
    starting = new Promise((resolve, reject) => {
      const failed = () => reject(new Error('无法开启 Agent 接口：本机连接端口被占用或不可用'));
      server.once('error', failed);
      server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
        server.off('error', failed);
        server.on('error', () => { if (session === entry) void disable(); });
        entry.url = `http://127.0.0.1:${server.address().port}/mcp`;
        session = entry;
        resolve();
      });
    });
    try { await starting; return status(); }
    finally { starting = null; }
  }

  async function disable() {
    if (starting) await starting.catch(() => {});
    const server = session?.server;
    session = null;
    scope = null;
    if (server) {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await closed;
    }
    return status();
  }

  return { status, enable, disable,
    connection() {
      if (!session) throw new Error('请先启用 Agent 接口');
      return { url: session.url, token: session.token };
    },
    async setImportDirectory(directory) {
      const current = session;
      if (!current) throw new Error('请先启用 Agent 接口');
      const selected = directory === null ? null : await selectImportDirectory(directory, host.root);
      if (session !== current) throw new Error('Agent 接口已关闭');
      scope = selected;
      return status();
    },
  };
}

module.exports = { createAgentAccess };
