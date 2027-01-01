# Architecture

0.4.0 使用 v2 索引。外部素材由 linkedPath 定位，managedPath 只用于旧素材、内置示例和显式创建的独立副本。统一解析路径，按文件状态检查变动。旧库先提交索引与撤销关联，再校验并回收同内容文件。桌面端和 CEP 通过 library-location.json 与库标记定位同一目录。

- Windows 本机命令使用当前用户 LocalAppData 下的一次性请求／回执，通过 Electron 单实例事件传递随机请求编号。与 HTTP 共用工具校验与同一个 Host。搜索定位由主窗口 IPC 设置全库关键词，遇到编辑对话框时保留编辑，待关闭后切换。

## 本机 Agent 接口（0.4.0）

- Electron 主进程按用户操作启动仅绑定 `127.0.0.1` 的 MCP Streamable HTTP 端点，使用 JSON 响应且不维持会话。`agent-access.cjs` 负责协议、鉴权、限流和生命周期；`agent-tools.cjs` 负责工具清单、参数校验和响应字段；`agent-import.cjs` 只解析已授权目录内的普通文件。
- Agent 复用运行中 Host 和 Library 的原子写入、分类验证、去重及预览队列。Electron 列表沿用按修订号同步，Animate 插件使用原有素材库和桥接接口。无需起第二个库、改磁盘格式或调整 CEP。Agent 导入 FLA 使用自动预览，不自动读取同名预览文件。
- 文件夹授权从原生选择器进入，本次会话有效。主进程写剪贴板，渲染进程只取得替代密钥的预览。关闭连接便清空授权并撤销密钥，回退不涉及库结构迁移。

## 0.3.27 更新传输恢复

`desktop/update-download.cjs` 对每次网络等待设置 25 秒无数据超时，总时限为 30 分钟；下载中断最多自动重连两次。再次从固定官方附件请求，支持 Range 时校验 Content-Range 并从已写入字节继续，不支持时清空部分文件后从头下载。所有字节始终按官方大小与 SHA256 校验，通过后才发布本地文件；终止或取消清理部分文件。更新窗口只接收进度与重连状态，不接收可执行路径或任意下载地址。不新增发布源或后台服务。

## 0.3.26 统一 CEP 面板、音频元数据与配色

CEP 每页获取至多 40 份经过验证的本机音频 URL，最多同时读取 3 份音频头部元数据。读出的时长在本次目录快照内缓存；换页、隐藏或关闭面板时中止未完成读取。JSFL 只读查询当前文档帧率，无可用文档时不估算帧数。常用历史只在插入回执成功后写入音频面板的本机浏览器存储，最多保留 300 个素材 ID。

CEP 保留 `com.anshelf.receiver.panel`，入口为 `audio-search.html`，旧音频扩展 ID 退出清单。主控继续持有唯一的素材接收心跳和处理队列；音频插入与舞台插入、当前文档保存互斥。导入设置仍为独立的 `Modeless` 扩展，打开时验证文档和请求标识。

新版素材管理器在启动和切换主题时原子写入 bridge 目录，只共享主题 ID。面板默认读取并校验该配置，缺失时用暗色。素材管理器在自己的外观设置中分别保存页面主题与 AN 插件配色，只把解析好的 AN 主题写到 bridge；面板和导入设置读取同一份配置。

## 0.3.25 可停靠音频面板与原层插帧

音频扩展保留原 ID 和本机桥接，CEP UI 类型改为 `Panel`，注册为独立菜单入口。工作区停靠和标签组由 Animate 管理。音频面板内收小仅折叠列表、搜索、分类和页码；请求浮动面板尺寸，失败时仍切换内容。列表的本地布局偏好独立于超级小主面板。

JSFL 在导入前检查所选图层、帧和所属关键帧。命中普通延长帧时使用 `insertKeyframe` 复制已有画面；其余可编辑关键帧直接绑定音频。成功前读回并确认 `frame.soundSync` 为 `stream`；不接受数据流时按失败处理。已有声音与补间中间帧会被拒绝。失败时仅尝试还原本次新增的关键帧或绑定，未使用的本次音频元件才可移除。

## AN 面板布局（待发布）

主面板 CSS Grid 根据本地偏好切换布局。偏好只存放在 CEP 面板自己的 `localStorage`，无有效值时默认为单排，存储不可用时当前打开的面板仍可切换。两种布局都沿用原 CEP 尺寸，不调用宿主的面板调整尺寸接口。

## 0.3.22 AN 音频试听与分类

CEP 搜索窗从与管理器相同的本机索引投影出音频、分类关系和系统分类；保留多分类成员关系。选择分类时按后代聚合，音效和 BGM 的语义沿用管理器。每次点击刷新读取最新快照；试听和插入均按 ID 重新校验管理路径及文件。试听使用窗口内单个 HTML 音频播放器和经过转换的标准本机 file URL，CSP 只允许本机媒体；切换或关闭窗口时释放上一份音频。插入仍由 JSFL 写入当前时间轴，使用 AN 专用文件 URI。

## 0.3.21 音频快插与监控文件夹

- CEP Modeless 音频搜索窗只读本机 `library.json`，按名称、原名、标签筛选；点击插入时以 ID 重读索引，只接受素材库自管目录下的 WAV/MP3。JSFL 使用执行时的当前时间轴和播放头，新建音频层、绑定声音元件并返回实际帧号。声音元件以管理文件名隔离；重复插入可复用同一声音元件。无需管理器保持运行。
- Electron 主进程仅通过原生目录选择器添加监控位置，设置和已处理指纹保存在本机的 `watched-folders.json`。串行扫描直属文件，两次连续同样的非空文件指纹才导入；下次启动补收，暂停后保持状态。自动导入经过既有 `host.api.importPaths` 和仅新增选项，不改变已在库的素材。拒绝库内、库上级、联接点和重叠监控，不做常驻监听或网络 IO。

## 0.3.20 offline feedback, community and clean-document import

The tools menu exposes a separate feedback dialog alongside the existing voluntary-support dialog. Fixed author email and bundled QQ group QR are local presentation content. Copying the fixed email requires a user click and reports clipboard failure without claiming success; selecting the visible address remains possible. There is no mail sender, feedback upload, QQ launch, new IPC or background process. The QR derivative preserves source pixels and a quiet zone; the user's original card stays outside the repository. Library and category metadata are not modified.

Actual Animate 2023 reproduction in an independent FLA found that `fl.saveDocument(doc)` returns boolean `false` when an already saved document has no new changes. The old import entry treated every false result as cancellation and stopped before writing a document-import request; adding a rectangle made the same entry return `ok:true`. The pre-fix evidence is `test-output/native-save-0320/before-fix.json`.

The document-import entry skips the native save only when the captured document already has an FLA path and its callable `isModified()` returns strictly `false`. An unnamed document, a modified document, or an unavailable/throwing/unknown modification state keeps the original native-save path and cancellation handling. A failed save for a modified document must never become an import success. Existing Document.id binding, post-save FLA validation, import options, bounded descriptor and receipt handling remain in force. This changes neither stage insertion nor library reconciliation. Manager and plugin versions are both 0.3.20; final runtime edits require a new signature, fixed-source installation verification and a panel reopen. Post-fix actual-host checks remain separate from automated contracts.

The post-fix native entry was separately rechecked in actual Animate 2023: `cleanModified:false` and native `cleanSave:false` now produce `cleanResult.ok:true`; a modified FLA also produces `modifiedResult.ok:true`. The previous document was restored with its modification state false before and after. Evidence is `test-output/native-save-0320/result.json`. This certifies the native save/import entry in independent test documents, not the full settings-window-to-real-user-library flow, unnamed-save cancellation or Animate 2024. The final 11 runtime files passed Adobe signature verification and the real installer completed (`test-output/sign-plugin-0320.log`, `test-output/install-plugin-0320.log`). The local test handoff passed 741 tests and 40 fixed-EXE flows with source/runtime/signature and desktop checks recorded in PROJECT_STATE.md; final public-package gates remain separate.

On 2026-11-16 the user explicitly authorized building installers and publishing 0.3.20, superseding the earlier local-only pause. The public release aggregates the unpublicized 0.3.11–0.3.20 changes described below. The reviewed source commit `1ef1cf5f33a79511f0f32c35562f1eb456577165` and tag `v0.3.20` were pushed, and release `447122956` was published in `anyv-DH/anshelf`. Installer/portable builds retain the verified signed plugin bytes; source/ASAR/external-resource/license audits and all five public attachment sizes/SHA256 passed. The exact portable passed seven isolated runtime groups; the NSIS payload was extracted and compared without running its installation wizard. The public release and latest metadata were read back after publication. The desktop shortcut now launches the published portable, its extracted runtime matches the final build, and the live library index is unchanged across the switch. Evidence is recorded in PROJECT_STATE.md. Current published files contain project code, documentation and release artifacts, excluding user libraries, recovery backups, private asset-source paths and signing material; this audit does not assert that previously published Git history has been rewritten. Historical version sections retain their original delivery status.

## 0.3.19 preview layout and root navigation preferences

Preview and scene-group views share the reusable application dialog. A native `close` event is queued asynchronously: if the same dialog has already reopened, the old event must not remove its new presentation classes or dispose its newly mounted viewer. Explicit close still disposes immediately, and genuine native closure still releases the viewer/details. Return-to-group belongs to the preview heading action group with a single-line label. Layout regression verification inspects visible image geometry and live zoom controls, not only image loading or dialog containment.

`ui/root-navigation.mjs` stores `{hidden,order}` under localStorage key `anshelf-root-navigation-v1`, separate from category metadata. A projected root list keeps saved order, appends new roots and temporarily exposes an active hidden root without changing its preference. The independent 「更多分类」 dialog supports direct selection, search, visibility checkboxes, move-first and single-step order controls. It reports session-only application when storage fails. The navigation retains stable IDs for onboarding and existing category entry points. Overflow arrows use coalesced scroll/resize/mutation events and observe layout changes; disposal removes listeners and observers. Dialog rendering preserves search/scroll/focus and skips unchanged lists, with no polling or new dependency.

## 0.3.18 local onboarding

`ui/onboarding.mjs` owns an offline, six-step guide in a transparent full-window native modal. A spotlight exposes the actual page control and a compact adjacent card explains it. `ui/onboarding-targets.mjs` resolves visible controls, clips their bounds, fits the card within the viewport and coalesces resize/scroll/ResizeObserver events with requestAnimationFrame; it never polls or scrolls the library. Preview steps choose an actually visible card, exclude the sticky toolbar and clip to the main pane; an empty library highlights its existing import button. The AN step temporarily opens tools and restores their previous state on leave, close or disposal. Focus returns to a visible trigger or its menu summary, then search. The versioned localStorage key `anshelf-onboarding-v1` records only `{status:new|completed|skipped}`; the guide has no library or network API. Missing/corrupt storage falls back safely and an unavailable store retains the session choice. Manual replay preserves completed status and resets to the first lesson. Explicit finish shortcuts close first, then call existing import/bridge UI entry points.

The renderer considers the guide once at initialization, resumes after the first snapshot and on existing close/idle/visibility events, and defers the startup release prompt only while the guide is ready to open or already open. A failed initial library read does not suppress release notifications. The import shortcut holds the existing busy flag until its asynchronous launcher opens, so deferred reminders cannot replace it. Disposal removes the dialog/listeners without treating app exit as a user skip. Native modal focus, isolated datasets and existing keyboard handling keep tutorial navigation separate from library actions.

## 0.3.17 navigation visibility and startup reminders

The renderer builds root navigation from all metadata categories with no parent. Canonical system roots remain first; other roots retain their stored order. Rendering preserves manual horizontal scrolling until the selected root changes, when only the navigation container scrolls to reveal the selected button. Category creation selects a newly committed regular root without changing files or category identity.

Startup reminder preferences are separate from the asset library: localStorage stores `{days,snoozedUntil}` under `anshelf-update-reminder`. The existing fixed official release request supplies one startup result. An event-driven controller opens only an available update after active dialogs and busy work finish and the window is visible, with no polling. Manual update opening cancels a deferred startup popup and bypasses snoozing. Exit disposes listeners and pending work. The redundant top-more trigger is removed; tools retain the skin entry.

The primary one-click update reuses the existing download service and verified launch handoff. One explicit confirmation authorizes both download and launch; transfer cancellation, disposal, stale generations and validation failure prevent launch. Download-only and later-launch actions remain available. The bundled signed plugin installer remains a separate in-app action. No installer is downloaded during a passive startup check.

Explicit preview retry can recover a missing managed FLA from at most 64 recorded original locations, requiring the recorded SHA256. It rejects unsafe paths and links, publishes a verified temporary copy without overwriting a concurrently created file, and uses exclusive copy plus verification when the filesystem lacks hard links. Normal startup does not consult sources or repair files. Category-scoped removal remains membership-based, while an explicit library-removal action is available for aggregate-view selections without a matching category membership.

## 0.3.16 image delivery and scene composition

Scene groups are metadata in the existing library transaction and undo boundary: `{id,name,assetIds,coverAssetId,createdAt,updatedAt}`. Existing image members have at most one group membership. Removing assets reconciles membership and removes empty groups. Renderer collapses only matching members before pagination. Group dialogs show a flat member grid without a view switcher. Grouping never changes source or managed image bytes.

Optional image `groupByFolder` belongs to the existing trusted import transaction. Native-selected source paths determine immediate containing folders; the renderer submits only an opaque selection ID and a boolean. Nested folder images never roll into an ancestor group. A private normalized folder identity hash distinguishes same-named paths and supports idempotent reimports, while group names remain editable metadata. Single-member imported groups are allowed; manual creation still requires two. Over-capacity groups emit explicit warnings without dropping successfully imported images.

Image-import requests use the sender-validated host / bridge / CEP queue, bind a fresh capable heartbeat document, and expire after five seconds. CEP revalidates the target immediately before importing. Native image dragging exposes a validated managed file or local PNG cache, preserving FLA stage dragging. Support QR images are bundled copies of the two official project images; opening the dialog makes no network request.

Support presentation uses local cropped PNG derivatives, retaining original QR pixels and quiet zones. The original official JPGs remain unchanged for provenance. No visible username or payment-method caption is included.

## 0.3.15 top actions and finite scroll pages

Both browse modes render only `pageAssets(...).items`. Scroll mode permits natural scrolling within that finite page; it does not install a scroll-to-load controller or automatically advance. Existing page-size persistence, filtering resets, explicit navigation and reveal-by-page continue to share the same paginator.

Modern navigation hosts the existing import/tools controls at the right of the root category row. Layout changes move the same DOM controls between the top navigation and classic toolbar, retaining their identity, IDs and event listeners. The unused modern action row is hidden; menu styling applies in both locations. Category navigation shrinks and scrolls horizontally while actions remain visible.

## 0.3.14 workspace import and viewport pagination

Taxonomy v2 defines eight canonical roots and idempotently adopts legacy background/audio roots without replacing identities or memberships. Assignment navigation indexes compatible branches once and exposes only the current level; search retains ancestor branches. Duplicate destinations are validated in both renderer and host, then use the existing confirmation broker and managed-copy transaction.

`desktop/import-selection.cjs` owns opaque, bounded native file-selection sessions. Sandboxed preload converts actual dropped File objects through Electron webUtils; renderer cannot submit arbitrary filesystem paths. Sender-bound IPC stages files, then imports only a validated media subset. Remaining failed files stay available for retry. Image import validates local pixels and copies into managed storage without modifying sources.

`ui/browse-preferences.mjs` persists mode and requested page size independently of transient viewport geometry. Fixed fit computes whole-row automatic capacity or caps a custom request to capacity; scroll uses passive scroll events with one request per page and no idle timer. ResizeObserver coalesces measurement into animation frames and accounts for toolbar, contextual controls and audio-player clearance. Shutdown disposes observers/listeners. `preview-details.mjs` persists deliberate disclosure choices and guards title drafts against stale asynchronous updates.

The user-supplied vector monogram is stored as sanitized local paths. Theme ink masks the UI version; PNG and seven-frame ICO share the same geometry. Signed Animate plugin bytes remain unchanged at0.3.11. Local delivery uses `electron-builder --win --dir` only and verifies ASAR/source, external resources and the copied directory before changing the Windows shortcut.

## 0.3.13 practical two-level navigation

Library taxonomy adds a versioned, idempotent metadata upgrade with six systemKey roots and optional project roots. Existing category identity, hierarchy, names, scope and asset memberships remain; shared legacy roots retain their all scope. Projects use the existing multi-membership model and never copy payloads. System roots are protected from removal/reparenting; project creation is validated by the host and core.

The renderer derives persistent first-level tabs from ancestry in library-navigation.mjs. The modern sidebar remains a compact root bar; a sticky library-toolbar retains search and first-level tabs within the main scroll region. Deeper children remain separate from that stable navigation. Collection filtering intersects the actual category selection rather than replacing its root context. asset-details.mjs provides editable metadata inside previewDialog; there is no independent inspector. Preview background is an independent local appearance preference and CSS-only operation. No new polling or third-party packages are introduced.

The optional sixth palette, 清爽蓝白 (`bluewhite`), extends the existing renderer and desktop theme allowlists with a matching native white window background. Its semantic tokens use white surfaces, light-gray category pills and blue selected states. Adding this option does not migrate the default or an existing saved theme. Explicit theme selection uses the existing `anshelf-theme` persistence path, leaving layout and preview-background preferences intact. Selecting this palette does not force a white preview canvas or change cached image bytes.

Acceptance uses isolated old/new library fixtures, persistent category/project/undo tests, preference/model tests, and real Electron geometry, edits, restart and original-file hashes. Deliver a separate 0.3.13 runnable directory and reversible desktop shortcut; preserve the verified 0.3.11 plugin bytes and defer installers and publication.


## 0.3.12 appearance and material-first layout

Appearance preferences are renderer-local allowlisted values, independent of library metadata: `anshelf-layout` (`modern|classic`, default modern) and existing `anshelf-theme` (dark/warm retained, paper/slate/sage added). A dedicated appearance controller owns its dialog and listeners. Changes apply root data attributes and recompute grid density, without rebuilding assets, resetting filters/pages/selections or interrupting playback. Storage errors retain session choices. Host theme validation and native window background use the same five supported identities.

Classic styles remain the baseline. A separate modern stylesheet changes the sidebar into a full-width horizontal top navigation only behind `data-layout=modern`, giving the asset grid the full window width. The same category tree lives in a top-triggered panel, and existing skin/bridge/update controls live in a More panel; classic restores their original sidebar flow. A small top-navigation controller manages exclusive open states, Escape/outside/category-selection dismissal, focus and disposal without moving/rebuilding the underlying nodes. New palettes are semantic tokens in a separate stylesheet. The existing grid density measurement supports a larger automatic target for modern while preserving explicit column choices and available-width limits. Existing pagination, lazy image loading, visibility-aware polling and skin lifecycle remain in force; appearance introduces no polling, external assets or runtime dependencies. Reference blueprint: `docs/layout-0.3.12.md`.

## 0.3.11 import habits and independent CEP settings

The manager's `ui/import-preferences.mjs` stores only allowlisted preview reuse, resolution-enabled and resolution values, separately for ordinary/effect imports. Local storage failures fall back to defaults; dialog category and external file paths are not persisted. Audio cannot overwrite these image preferences.

Creating an import folder keeps import actions busy until the category snapshot is refreshed. The committed `createCategory` result supplements a failed/stale refresh so the newly selected ID always has an option. A still-open original form then selects that category, switches the browsing type/path and clears old searches that would hide it, while preserving preview controls. Closing the dialog or replacing the form prevents a late refresh from reopening it. This changes metadata and presentation only, never the original file location.

The existing `com.anshelf.receiver.panel` keeps its compact geometry and paste/import actions. A second CEP `Modeless` extension, `com.anshelf.receiver.import-settings`, opens `import-settings.html` for import configuration. Its lifecycle uses `AutoVisible=true` so an explicit open request shows the native window; it has no startup event or menu and opens only on request. Unhiding the page alone cannot show a hidden CEP host window, and CEP's `isWindowVisible` always returns true for Modeless windows, so actual host observation is required. The panel and settings window exchange fixed CEP events bound to a request and the captured Document.id; the settings window never resizes the panel. Main-panel document inspection/save guards, timeouts and late-callback rejection remain responsible for choosing the correct document. Preview habits are held in the settings window's local storage, while an already registered asset supplies its own type/category/resolution defaults.

The settings page builds a null-prototype category ID lookup and caches each category's path, lowercase search label and inherited scope once per opened snapshot. Search, type switching and submission validation reuse that snapshot; cycle protection and explicit child scopes remain intact. The page adds no heartbeat, JSFL call or polling timer and removes its CEP request listener on unload.

The desktop document receiver retains receipt deduplication and a single serial drain. `fs.watch` is supplemented by one unreferenced 10-second recovery deadline for the small inbox, which retries a failed watcher and missed notifications while the manager is running. Closing cancels recovery and awaits any current receipt. It does not scan assets or keep a process alive after exit.

The new settings entry is part of every fixed runtime allowlist: installer, updater integrity/status and signing input. Plugin source advances to 0.3.11. The user's latest request resumes local signing, plugin installation, a runnable local build and desktop-shortcut delivery for testing; installer and portable packages wait until after user testing, and remote publication stays paused. Verify the final changed runtime with a new signature before delivery. Actual AN host acceptance remains a separate check.

## 0.3.11 replaceable previews and persistent recovery

`core/custom-preview.cjs` validates and copies a user-picked image to a unique cache file. The renderer IPC exposes only `replacePreview(assetId)` and `restorePreview(assetId)`; the native main process owns the single-file picker. GIF replacements use the existing bounded poster decoder. Automatic render outputs also have unique names so an old preview remains recoverable.

The library mutation queue records replaced image/poster paths in `retiredPreviews` and preview-only snapshots in `previewHistory`, each with a 48-hour deadline. Restore consumes the latest unexpired entry for that asset and changes only preview fields and revision. Ordinary metadata undo preserves the current preview. Cache cleanup protects current references, unexpired preview history and removal undo, validates cache containment and regular files, and retries locked files. The host maintains one unreferenced deadline timer, cleans on startup and releases the timer on close. No background process survives exit.

Preview revisions reject stale render commits; manual replacement and restore cancel queued retries. Image/index failure rolls back new cache files without changing originals. Preview operations do not require the AN host. The later independent-settings change also advances plugin source to 0.3.11, awaiting re-signing and host acceptance.

## 0.3.10 independent copies, category picker and AN import options

`Library.duplicateAsset(id)` runs under the existing mutation queue after the host's second confirmation and current-file reconciliation. It allocates one fresh UUID directory, exclusively copies the managed FLA/audio payload once, verifies the copied/current hashes, and atomically registers an `independentCopy: true` asset. Categories/type/tags/preview settings inherit; favorite/like/source paths reset. Existing preview bytes are copied to unique small cache names so subsequent original rendering cannot overwrite the copy. Pending/missing previews use the normal single preview queue. On payload/index failure, only newly created files are removed.

The compatibility IPC name `duplicateInFolder` now returns the new managed asset identity and attempts Explorer selection after registration; Explorer failure does not undo a committed copy. No second external payload is created. UI closes the prior lightbox, clears search/child-only filtering when needed and selects the new card on its actual page. `core/independent-copy.cjs` owns readable collision-safe names and identity matching: exact managed path, known source path with matching content, then hash fallback only to normal imports. Deletion undo may merge one shared physical path, or equal hashes only for two normal imports; it never collapses separately stored explicit copies.

`ui/category-select.mjs` enhances all five existing manager selects: import category, preview resolution, category parent, category scope/type and inspector category. Native options remain the authority for compatible categories, disabled state and values. Three category menus search full paths and present leaf/parent/depth; resolution and type menus use compact non-search lists preserving declared order. A delegated controller handles selection, keyboard/focus and disposal without idle timers, observers or one listener per option. Opening, closing or filtering a picker changes no library metadata until an existing mutation is submitted.

The CEP panel also replaces the category/resolution native selects with its own purple themed option menus; category search and keyboard selection stay event-driven. The AN save-before-import confirmation loads local category metadata/defaults and lets the user select ordinary/effect, a compatible category, `null|256|512|1024|2048` preview resolution and same-stem preview reuse. `core/document-import-options.cjs` allowlists and validates these fields. The bounded version-1 document-import descriptor accepts an optional `options` object, preserving compatibility with old requests. The receiver validates again before passing options to the host; `Library.configureDocumentImport` applies explicit settings to an existing asset while preserving its identity and other category memberships. New external documents still pass through the regular importer. Missing options preserve old defaults and existing metadata.

The CEP confirmation remains bound to the captured Document.id before saving. It attempts a temporary expanded viewport for settings and restores its old size afterward. A docked host that rejects expansion uses the old native confirmation with no options; no unreadable settings panel is left in the 48px column. Manager/plugin versions are both 0.3.10, so signed runtime edits require re-signing, fixed-source installation validation and a panel reopen. Historical native confirmation/save evidence does not certify the new full-host flow. Final signing, complete regression and package evidence are tracked in PROJECT_STATE.md; AN 2023/2024 full-host acceptance remains independent.

Historical 0.3.8 external-export behavior and 0.3.9 confirmation-only descriptions below are superseded where they conflict with this section.

## 0.3.9 shared storage, scoped removal and explicit updates

`reconcileManagedFile` resolves both existing source and proposed target with the same `fs.realpath` implementation before treating either as a duplicate. Separator, Windows case and short-name aliases of one physical FLA update only metadata; they never enter payload rename/removal. Missing paths may recover only from the same asset ID directory through bounded candidate scanning; conflicting saved versions require human selection. No recovery copy is created. Legacy metadata undo restores user-editable fields only, preserving storage/hash/preview changes; deletion undo merges an independently reimported equivalent record and remaps older metadata history without allowing an old creation to delete the fresh record.

`ui/removal.mjs` resolves the action scope before confirmation. A real category passes its subtree IDs to `removeFromCategories`, cancelling only those memberships atomically. The separate library removal uses `removeAssets`. Virtual views explicitly describe their global effect. A shared theme confirmation handles UI deletion, while the main-process confirmation broker binds copy confirmations to the current webContents and request ID; cancellation performs no persistent mutation.

The CEP manifest defaults to 48×88 (40×80 minimum), with two vertical actions. The local themed confirmation temporarily requests 340×230 via CEP resize; if the host does not grant a readable size, the fixed JSFL entry uses native confirmation. Accepting the theme passes only the confirmed Document.id to fixed JSFL, which rejects a changed document before save. Closing the confirmation restores the original panel size; no extra idle timer is introduced.

Plugin installation uses the runtime shipped outside ASAR and the existing signed-install transaction: fixed local source, hash checks, staged replacement and recoverable backup outside the extensions directory. Sender-checked IPC exposes status and installation; the renderer does not supply a source/destination path or executable. Completion requests a panel reopen or user-controlled Animate restart, never closes or saves host documents.

Startup checking remains a single optional official metadata request. `update-download.cjs` runs only after the user requests download, fetches the fixed project's official release attachment for the detected installed/portable mode, validates HTTPS redirect hosts, streams into an exclusive `.part`, caps time/size and verifies exact length plus SHA256 before publication. `update-service.cjs` accepts only the internally remembered verified file, rechecks it before launching, and exposes cancellation and reveal. A bundled helper waits for manager exit and rechecks the hash before opening the installer or portable EXE. Downloads live in `%APPDATA%\AnShelfUpdates`; portable updates do not overwrite the previous executable/shortcut. The unchanged `%APPDATA%\AnShelf` owns user data. Closing cancels active checks/downloads; no recurring update daemon is installed.

## 0.3.7 edit managed FLA in place

`openInAnimate` no longer creates `opened/<uuid>` copies. Before the first open, `Library.reconcileManagedFile` renames the existing content-addressed managed file to `assets/<asset-id>/<safe asset name>.fla` on the same volume, so no second FLA payload is written and Animate receives a readable filename. Repeated or concurrent opens target that one file. The external source path recorded at import remains untouched.

AN saves mutate the single managed file. On the next AN open, stage send, or drag preparation, the host recalculates its SHA-256 and persists a changed hash. A changed hash clears stale preview fields and queues a new local preview; stage delivery then uses the new managed bytes. Path moves are same-volume renames and metadata updates are non-undoable because the old bytes are intentionally not retained. Audio remains separate. Existing per-open files created by older releases are left untouched.

Stage paste uses bridge request version 2. The CEP receiver verifies the managed FLA using a 1 MiB streaming SHA-256 buffer and opens `asset.sourceURI` directly; it does not read the full FLA into one Node buffer or create `bridge/temp/*.fla`. It closes the source document with `save=false` after transfer. If that managed source is already open in Animate, insertion stops with an instruction to close it first, preventing changes to a user's active source document. A connected older CEP panel is rejected until its updated, signed package is installed.

## 0.3.6 portable runtime isolation

Set `build.portable.unpackDirName` to boolean `true`, so electron-builder's NSIS portable launcher uses a per-launch `$PLUGINSDIR/app` rather than a build-wide fixed temporary directory. The default launcher removes its extraction directory both before extraction and after exit; a second launch could therefore delete the first instance's worker/runtime files even though Electron's single-instance lock keeps its main window alive. Runtime extraction is isolated from the unchanged persistent library location. `scripts/portable-relaunch-e2e.cjs` exercises the packaged executable, second launch, preview retry and image decoding with an isolated library/profile.

## 0.3.4 contracts

Version-one records retain `categoryId` as the primary category and gain ordered unique `categoryIds`. Reading old records derives their membership in memory without rewriting the index. `assignCategory` and explicit import destinations replace memberships; `addToCategory` preserves them and validates the destination scope. `removeFromCategory` and category deletion remove only that link, promoting the next surviving category when necessary. Atomic history stores both fields; legacy undo entries mentioning only `categoryId` restore the matching single membership. Whole-library counts, category browsing, favorite groups and child-folder hiding match all memberships, while cards and the complete asset count remain unique.

Before 0.3.7, AN-open copies used `opened/<unique directory>/<safe material name>.fla`; 0.3.7 replaces that behavior with direct edits to the single managed FLA described above.

Since 0.3.5, imports and preview retries never probe or launch Animate. The host queues the local worker and returns after metadata/sidecar validation; process discovery is not on that path, even after a failed preview. Main no longer wires an automatic launcher into the host. Explicit `openInAnimate` opens the single named managed FLA through the configured executable or file association. Stage insertion continues to require a running receiver. This supersedes 0.3.4's unconditional background startup behavior.

Classic tween matrix interpolation preserves the symbol-local transformation point in parent space: interpolate its authored endpoint positions, then solve translation after rotation/scale interpolation. All classic consumers (visible symbols, masks, camera sampling and rig-parent matrices) use the same correction. The GIF worker retains its fixed union crop, so authored movement is preserved rather than recentered per frame.

## 0.3.2 contracts

The compact CEP panel uses a 48×48 default content viewport (40×40 minimum) and a single stateful action button. CSS switches from the button icon to readable status text as width permits; this does not assume that Animate will honor a requested outer window size. Desktop window mode owns the always-on-top lifecycle: mini mode records/restores bounds, while blur, maximize, fullscreen, and minimize immediately remove topmost state.

Category navigation is type-scoped. `category-browser` receives the selected sidebar root and current asset type, returns direct children plus a parent path, and never flattens all category roots into the top bar. Creation resolves a child scope from its parent and rejects cross-scope parents. Legacy `all` categories remain visible only when their descendants contain assets in the current type.

The import dialog keeps an optional `importCategoryId`. New top-level and child categories are created through the same validated category mutation, then the new ID is selected before the import resumes. `desktop/host.cjs` forwards the ID to `core/library.cjs`; the core checks that the category exists and its inherited scope matches the import mode. An omitted ID leaves new assets unclassified and does not reclassify duplicates, while an explicit ID applies to both new and duplicate records in the import transaction.

Favorite navigation is derived from the same category metadata: `favoriteCategoryGroups` groups only favorited assets by their direct `categoryId` and displays each existing path (for example, `都市人物 / 女`). The UI does not persist a second favorite taxonomy. A private sentinel represents missing or stale category IDs, and liked assets never render this favorite category bar.

Preview import options carry `previewResolution: null|256|512|1024|2048`. A numeric value is a longest-edge ceiling for newly generated PNG/GIF previews; `null` preserves the default renderer behavior. Existing same-stem sidecars are reused before rendering when the preference is enabled. Effect animation workers enforce frame, pixel, and time budgets and retain a static cover on timeout or oversize input.

The taskbar handoff is a gesture-scoped native helper. It waits for the verified Animate taskbar button, confirms the expected executable/PID, and then requires a renderer handshake before foregrounding Animate. The renderer performs a second mouse, capability, and document check; only then is a five-second stage-drop request created. No idle watcher runs, no arbitrary process is foregrounded, and FLA bytes never enter the native importer.

## 0.3 incremental contracts

Existing version-1 metadata remains readable. Assets gain kind ('fla' or 'audio'), assetType ('ordinary', 'effect', 'audio'), extension and preview metadata. Import takes mode ('ordinary' by default, 'effect', 'audio'); categories do not change assetType. Core validates modes and filters paths, initially stores content-addressed FLA/audio data, and never modifies the external imported source. After a user opens and saves a FLA in AN, its single managed library file becomes editable and its content hash is reconciled on the next open/send/drag. Categories gain pinned:false by default; setCategoryPinned(id, bool) uses the existing undoable atomic mutation.

Host snapshots expose mediaUrl for known audio IDs. Only FLA enters the preview queue and AN send/open APIs. Audio uses a validated internal file descriptor and native startDrag. FLA uses beginStageDrag/endStageDrag/cancelStageDrag: no OS file is exported. Main verifies source window and mouse, CEP capability/current document, then a read-only native subprocess observes release for at most30s. Release to an Animate work area creates a five-second stage-drop request; CEP auto-consumes it once and JSFL verifies the document ID again before touching a timeline. Multiple Animate instances without a bound PID reject. Manual button sends retain confirmation. Legacy CEP marker reception remains for old clients, but new FLA drags never create markers.

Library revision advances only after a successful atomic mutation. host-sync combines revision, next like expiry, preview queue and semantic bridge state, excluding heartbeat timestamps. Unchanged polls return only a version token; UI serializes requests and adapts delays to visible idle(1500ms), hidden(6000ms), or active work(700ms). Pagination mounts at most60 cards after whole-library filtering/sorting, keeping search complete and image/DOM allocations bounded.

Main-process media protocol accepts only known audio IDs and allowed managed paths, supports byte ranges and local streaming. Preview worker returns png plus optional gif and bounded animation metadata. desktop/previews chooses GIF only for effect imports, retains PNG fallback, and caps large/slow animation work. UI has independent preview-viewer and audio-controller lifecycles; closing dialogs disposes listeners, snapshot rendering does not replace a playing audio element. Sidebar layout keeps navigation/footer fixed while category tree scrolls independently.

Ownership for this slice: root owns core/library and desktop/host plus shared documentation; GIF agent owns preview/ and desktop/previews; bridge agent owns desktop/main/preload, native drag/media helpers and plugin; UI agent owns ui/. Final signature regeneration and packaging happen after all signed runtime edits and tests.
Electron-style local desktop app with a vanilla web UI and Node host. JSON metadata + immutable content-addressed assets and cached previews avoid native database dependencies. An upstream local FLA parser/renderer is integrated for offline thumbnails. CEP/JSFL is a separate bridge that receives managed asset requests and inserts full source content into the active Animate document.

## Modules
- core/library.cjs: import, SHA256 deduplication, categories, search, undo, atomic metadata.
- core/bridge.cjs: atomic pending transfer and status under a local app data bridge directory.
- core/preview.cjs: preview queue adapter; sidecar reuse and renderer invocation are isolated.
- desktop/server.cjs: local API and static UI host; never exposes remote binding.
- ui/: Chinese visual library interface.
- plugin/: CEP manifest, panel and guarded JSFL receiver. Whole-file import is implemented as scene/timeline grouping; duplicate symbols use source hash namespace.

Original FLA paths are never modified or moved. Metadata stores managed relative paths. Parser rendering is best-effort for legacy FLA, fonts and complex effects. The app remains useful when Animate is unavailable; send then reports pending.

## 0.2 data/UI slice

Product name is 安安素材管理器; appId and AppData/AnShelf remain stable. Version-1 JSON categories gain optional parentId, normalized to null for roots. Likes store likedAt and derive their visible 24-hour state at read time. Tree validation lives in core; UI mirrors descendant filtering. Theme preference is localStorage, with native background updates via fixed IPC. Frameless titlebar uses three allowlisted window actions. Opening AN resolves known asset IDs to managed FLAs, never renderer-supplied paths/executables. Inspector, classification tools and transfer details are conditional; preview zoom is modal.

Before 0.3.7, opening validated the content-addressed source and copied it to root/opened/UUID/material-name.fla. Current opens rename and use the single managed file directly, and AN saves update the managed content. Insertion uses the exact current playhead on the existing target layer: a hold frame becomes a normal keyframe, inheriting content, then complete source root is appended and visually centered. No blank target keyframe or new target layer.

Grid density is a local UI preference (automatic or 4/5/6 columns). The available content width limits the effective columns so narrow windows and the inspector cannot force card actions outside their bounds. Compact headings bring the first row upwards. The revealInFolder IPC takes an asset ID, resolves an existing absolute source FLA from library metadata, and falls back to a validated managed copy. The renderer never supplies the destination path; Explorer selection is the only side effect.

`visibleAssets` accepts the view-only `hideChildCategories` option. It keeps direct assignments when a real category is selected, keeps only unclassified records at a typed virtual root, and bypasses the option for all, favorites, and daily-like views. The renderer clears selection and pagination anchors when the option changes; no metadata mutation or undo entry is created.

Original-path visibility uses Electron's original-fs rather than its archive-aware fs, so packaged virtual demo files fall back to real library copies. Native paths and every ancestor must be regular files/directories without links; an actual directory named .asar remains a valid original location.

Since 0.3.14 the interface uses the user-supplied AN vector mark, stored as a sanitized local SVG and styled through brand.css. It introduces no font dependency or remote request and uses local theme ink for contrast. PNG and ICO program icons derive from the same supplied geometry; the asset source and attribution boundaries are recorded in THIRD_PARTY_NOTICES.md.

## Deployed boundaries

The packaged application uses no HTTP server. Its sandboxed UI calls a fixed IPC method list and reads thumbnails through an anshelf scheme that resolves known asset IDs. HTTP(S) requests are blocked. The optional localhost dev server is only a development helper.

The preview worker reads one managed file in an isolated renderer; 128 MB input ceiling and 45-second timeout limit resource use. A preview revision token changes every successful render/reuse so cached images update after retry. Vendor parser dependencies are bundled in worker.js. Source originals are only read/copied.

The CEP extension is also copied outside app.asar to resources/AnimatePlugin so users can install it. The panel reads the fixed AppData root, validates files up to 512 MB with bounded memory, and invokes a guarded JSFL function with JSON input. Its default content area is compact (about 48×48, minimum 40×40) and exposes one paste button; connection, pending, busy, success and failure are represented by that button, with asset/error details available through its title. It opens the single managed FLA directly, exits nested edit mode into the existing scene, inserts the whole source MovieClip at the target frame, then restores the active target and closes the source without saving. Hash namespaces prevent name collisions and reuse exact file duplicates; cross-file symbol content equivalence is not inferred from names.

The delivered CEP runtime is locally self-signed with Adobe ZXPSignCmd. Its mimetype and META-INF/signatures.xml travel with every plugin copy. install.ps1 is outside the signed runtime file set: it validates declared SHA256 payload digests before staging and replaces the whole extension with rollback, retaining backups outside CEP's extension discovery directory. Default installation does not change registry keys or certificate stores; unsigned source development requires explicit EnableDebug. Any signed runtime edit requires regenerating the signature. No signing private key or password is delivered. Signing works around this machine's observed refusal to load the unsigned extension despite correct CEP11 PlayerDebugMode; the reason that development bypass was not honored is not established.

## 0.3.8 当前文档收件桥接与主动复制

`desktop/document-import.cjs`监听`bridge/document-import/inbox`，只消费固定版本的≤16KiB描述，校验本地FLA、大小、路径链接及有效期，串行调用host.importCurrentDocument，再原子写results回执。插件使用固定JSFL入口，二次确认后保存当前文档，仅等待该次回执期间检查结果。管理器退出关闭watcher。已登记managedPath原位reconcile；相同hash仅补充sourcePaths，保留预览设置，外部新内容走普通导入。

`duplicateInFolder`只接受素材ID，读取最新管理文件、选择原始文件夹或用户指定目标；注入的原生确认框同意后使用COPYFILE_EXCL创建中文递增副本并在Explorer选中。拒绝链接及库内目标，取消无文件写入。复制不改变分类或登记新素材。

`desktop/update-check.cjs`只通过Node HTTPS读取固定的GitHub官方latest-release API，8秒截止、256KiB响应上限；正式数字版本与官方发布URL双重验证。合并并发请求，成功缓存10分钟、失败缓存30秒，不使用轮询。三个受限IPC只允许当前窗口检查版本、打开核验过的官方发布页或固定项目主页。渲染器网络仍被阻断，启动检查开关仅存本机。更新提示不下载安装器，也不上传任何库数据。

`desktop/skin.cjs`只记录用户原生选择的本地文件路径与小型skin.json设置，独立于素材索引；不复制媒体。`anshelf://skin/background?rev=...`仅提供当前已选文件，验证格式、大小、链接、版本令牌及GET/HEAD，采用流式Range响应。`ui/skin.mjs`负责遮罩与动态可见性，视频静音；后台暂停、GIF卸载，卡片继续使用实色底。
