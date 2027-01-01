# 在安安素材管理器使用 Agent

## 本机直接调用（Windows）

能在这台电脑上运行 PowerShell 的 Agent，可直接使用安装目录中的 `resources\Agent\Invoke-AnShelf.ps1`。程序未运行时，命令会启动它。无需在管理器里点按钮、开启 MCP 或复制密钥。

```powershell
$call = 'C:\安装路径\安安素材管理器\resources\Agent\Invoke-AnShelf.ps1'
& $call -List
& $call -Tool asset_show_in_app -Json '{"query":"角色名"}'
& $call -Tool asset_update -Json '{"id":"从搜索结果取得的 ID","name":"新名称"}'
& $call -Tool asset_import -ImportDirectory 'D:\待导入音频' -Json '{"mode":"audio","paths":["门声.wav"]}'
```

`asset_search` 只返回匹配数据；`asset_show_in_app` 也会带出管理器窗口，切到全库搜索。文件夹授权只用于本次命令。Agent 按用户提出的任务选择工具。

## 使用 MCP 地址连接

1. 打开桌面版安安素材管理器，点右上角「工具 → Agent 接口」。
2. 点「开启并复制提示词」，将剪贴板里的整段文字发给能在这台电脑上调用工具的 Agent。它会先做连接测试并读取工具清单；也可以用支持 MCP Streamable HTTP 的本机客户端连接。没有专门的客户端时，提示词自带 Windows PowerShell 连接方法。
3. 需要导入时，在同一个窗口点「选取导入文件夹」，再告诉 Agent 要导入什么。搜索和整理已有素材不需要选文件夹。

可以直接对 Agent 说：

- 「帮我找所有门声和脚步声，只列出音频。」
- 「把找到的脚步声加到『常用音效』，保留它原有的分类。」
- 「检查导入文件夹中有哪些 WAV，把脚步声导入『常用音效』，告诉我新增、重复和失败各有多少。」

这是本机接口。只接受这台电脑内的连接；只在远程运行、无法使用你电脑的 Agent 无法连接。提示词含临时授权密钥，只发给信任的 Agent。点「断开 Agent」或退出管理器，旧提示词立即失效；下次请重新复制。实际密钥不会显示在界面的预览里。

Agent 可以改显示名、标签、收藏及分类，导入直接关联原文件，重复路径会跳过。通过卡片用 AN 打开新导入的 FLA 后，保存会修改原件。目录导入含子文件夹，一次最多 100 份文件，超出时先列出再分批；FLA 支持普通和特效两种导入方式，图片支持 PNG、JPG、JPEG、WEBP、GIF，音频支持 WAV、MP3、OGG、FLAC。接口不删除素材或分类，不返回媒体文件内容和绝对素材路径，也不操作 Animate 工程。

| MCP 工具 | 用途 |
| --- | --- |
| `asset_show_in_app` | 在管理器窗口显示全库搜索结果并返回匹配项 |
| `asset_search`、`asset_get` | 按显示名、原文件名、标签、类型、收藏、分类搜索或查看详情 |
| `category_list`、`category_create`、`category_rename` | 查看分类树、创建或重命名分类 |
| `asset_update` | 修改显示名、标签列表或收藏 |
| `asset_categorize` | 加入分类、从指定分类移出，或显式替换全部分类 |
| `import_list`、`asset_import` | 列出授权文件夹内可导入的相对路径，按文件或子文件夹入库 |

`asset_search`、`category_list` 和 `import_list` 用 `limit` / `offset` 分页，响应里的 `nextOffset` 是下一页起点。导入文件和目录参数必须是相对路径；`directory: "."` 代表选中的导入文件夹。接口默认地址为 `http://127.0.0.1:48732/mcp`，只在主动开启时监听；请使用提示词里的实际地址和 Bearer 请求头。
