/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
function agentPrompt({ url, token = '〔复制时自动填入本次密钥〕' }) {
  return [
    '请连接我电脑上的「安安素材管理器」。这是本机 MCP（Streamable HTTP）接口。请直接在这台电脑上调用，先获取工具清单并告诉我是否连接成功；等我提出具体要求后再操作素材。',
    '',
    `连接地址：${url}`,
    `Authorization: Bearer ${token}`,
    '',
    '有本机 MCP 客户端时，可用上面的 URL 和请求头连接。也可以直接在本机 PowerShell 执行下面的连接测试，无需改配置：',
    '',
    `$endpoint = '${url}'`,
    `$headers = @{ Authorization = 'Bearer ${token}'; Accept = 'application/json, text/event-stream' }`,
    'function Invoke-AnShelf($message) { Invoke-RestMethod -Uri $endpoint -Method Post -Headers $headers -ContentType "application/json; charset=utf-8" -Body ($message | ConvertTo-Json -Depth 12 -Compress) }',
    `$init = Invoke-AnShelf @{ jsonrpc='2.0'; id=1; method='initialize'; params=@{ protocolVersion='2025-11-25'; capabilities=@{}; clientInfo=@{ name='local-agent'; version='1.0' } } }`,
    `if (-not $init.result.protocolVersion) { throw '没有收到安安素材管理器的连接回执' }`,
    `$headers['MCP-Protocol-Version'] = $init.result.protocolVersion`,
    `$null = Invoke-AnShelf @{ jsonrpc='2.0'; method='notifications/initialized' }`,
    `(Invoke-AnShelf @{ jsonrpc='2.0'; id=2; method='tools/list' }).result.tools | ConvertTo-Json -Depth 12`,
    '',
    '此后在同一本机会话向此地址发送 JSON-RPC POST：method 为 tools/call，params 为 {"name":"工具名","arguments":{…}}。用工具描述中的参数；导入前需要我在素材管理器选好导入文件夹。不要把密钥写入文件、回显或分享。',
  ].join('\n');
}
module.exports = { agentPrompt };
