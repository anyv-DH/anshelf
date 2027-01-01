# Local processing and trust boundaries

0.4.0 仅解析已登记且类型一致的本机原件。面板再次核对卡片、请求路径与文件内容。旧版清理在索引提交后复核副本，只把可确认的重复文件移入系统回收站。写回需单独确认且先保留迁移前原件。异盘库通过目录身份标记验证，盘符失效时停止打开。

Windows 同账户 Agent 命令使用当前用户的 LocalAppData 和一次性请求编号；命令无公开监听，不接受任意命令或来自渲染器的文件路径。该通道信任已经能以当前 Windows 账户执行本机程序的 Agent。导入位置按调用明确给出，沿用原件保护和路径校验。


This single-user application records paths to external originals in a local index. Existing managed versions, explicit copies and previews stay in the selected library. It has no accounts, telemetry or cloud upload. The optional software updater queries the fixed official release endpoint. Original material may be confidential and is kept locally. Shipped demo material is synthetic; representative user-owned materials were tested only in local isolated work directories and the user's local library, never shipped.

The optional Agent interface listens on 127.0.0.1 only, is off on startup, and runs only while the desktop manager is open. It rejects browser-origin requests and unexpected Host headers, requires a random per-activation Bearer token on each request, and limits body size, concurrent requests, and import batches. The token is written to the clipboard on user request; it is not persisted by the app or returned to the renderer. Disabling revokes it and clears the selected import folder. Requests already committed to the library may finish when the interface is stopped.

Tool access is allowlisted to library metadata and path-based import of supported files in one folder selected in the native picker. Imported paths are relative; traversal, device names, file links and directory junctions are refused. The chosen folder must not overlap the library. There is no arbitrary index, shell, executable, raw media read, delete, or Animate-editing tool. A process that has the current clipboard token can use the allowed tools until revoked; the user should share it only with agents they trust. The service does not issue outgoing requests or expose library data to a LAN.

The main window is sandboxed with context isolation and no Node integration. Preload exposes a fixed method set; IPC verifies the sender and excludes arbitrary import paths. The offline FLA parser runs in a separate sandboxed hidden renderer with a file-size ceiling and timeout; CSP restricts scripts and assets. Complex/malicious compressed files may still consume resources until the worker exits, so this is not a general untrusted-file scanning service.

IPC requires string method names and known asset IDs. File location and Animate opening resolve the same validated local path. Saving an opened linked FLA in Animate changes the original. Legacy managed documents and explicit copies use checked paths under the library. Historical working copies remain until a user requests cleanup of verified duplicates.

The CEP panel intentionally uses Node because it exchanges local files. Its receiver checks a fixed root, version, path boundaries, links and content hash before opening the registered FLA. It invokes one fixed JSFL receiver; requests cannot carry executable code. Target FLA contents are only changed by native Animate operations and are never automatically saved.

Atomic JSON writes avoid partial files. Metadata is not encrypted; backup copies inherit the original material's confidentiality. The optional development server binds only to localhost and is not started by the packaged application. Do not publish it or expose it to a LAN. The application is packaged without signing for this local delivery.

No secrets are needed to build or run. Build dependencies come from npm/GitHub and are pinned by pnpm-lock.yaml. Upstream provenance and declared licenses are recorded in THIRD_PARTY_NOTICES.md. Review and patch dependencies before public distribution.
