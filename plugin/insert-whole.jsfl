/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
/** AnShelf guarded receiver. Opens the verified FLA directly.
 * Native Animate compatibility is verified separately for each supported host.
 */
function AnShelfCurrentDocumentInfoForLibrary() {
    var result = { version: 1, ok: false };
    try {
        var current = fl.getDocumentDOM();
        if (!current) throw new Error("请先打开要加入素材库的 AN 文档");
        if (typeof current.id !== "number" || !isFinite(current.id) || current.id < 0 || current.id > 9007199254740991 || Math.floor(current.id) !== current.id) throw new Error("无法确认当前 AN 文档，请重新打开面板");
        if (current.pathURI && !/\.fla$/i.test(current.pathURI)) throw new Error("请先将当前文档另存为 FLA，再加入素材库");
        result.ok = true;
        result.documentId = current.id;
        result.name = current.name || "未命名文档";
        result.file = current.path || null;
    } catch (error) { result.error = String(error.message || error); }
    return AnShelfJSON(result);
}

function AnShelfCurrentDocumentForLibrary(confirmedDocumentId) {
    var result = { version: 1, ok: false };
    try {
        var current = fl.getDocumentDOM();
        if (!current) throw new Error("请先打开要加入素材库的 AN 文档");
        if (current.pathURI && !/\.fla$/i.test(current.pathURI)) throw new Error("请先将当前文档另存为 FLA，再加入素材库");
        if (confirmedDocumentId !== undefined && confirmedDocumentId !== null) {
            if (!/^(0|[1-9][0-9]*)$/.test(String(confirmedDocumentId)) || Number(confirmedDocumentId) !== current.id) throw new Error("确认期间当前文档已切换，请重新点击加入素材库");
        } else if (!confirm("将当前文档保存并加入安安素材管理器？\n当前文档：" + (current.name || "未命名文档") + "\n若为库内文档将更新原素材。\n当前停靠栏无法显示导入设置，将沿用原素材设置；新素材按普通素材导入，分类可回管理器调整。\n是否继续？")) { result.cancelled = true; return AnShelfJSON(result); }
        // Animate returns false for an already-saved, unmodified FLA.  Its
        // isModified API is a method; only skip Save when that state is known
        // explicitly.  Unknown state, dirty documents, and untitled documents
        // still go through native Save so cancellation remains observable.
        var cleanSavedFla = false;
        if (current.path && current.pathURI && /\.fla$/i.test(current.pathURI) && typeof current.isModified === "function") {
            try { cleanSavedFla = current.isModified() === false; } catch (stateError) { cleanSavedFla = false; }
        }
        // Native Save opens Animate's own save dialog for an untitled document.
        if (!cleanSavedFla && !fl.saveDocument(current)) { result.cancelled = true; return AnShelfJSON(result); }
        if (!current.path || !current.pathURI || !/\.fla$/i.test(current.pathURI)) throw new Error("请先将当前文档保存为 FLA 文件");
        result.ok = true;
        result.file = current.path;
        result.name = current.name;
    } catch (error) { result.error = String(error.message || error); }
    return AnShelfJSON(result);
}

function AnShelfInsertWhole(requestJson, trustedRootURI, trustedSourceURI) {
    var target = null, source = null, oldLayer = null, oldFrame = null, request = null;
    var result = { version: 1, ok: false };
    try {
        request = AnShelfParseJSON(requestJson);
        AnShelfValidateRequest(request, trustedRootURI, false, trustedSourceURI);
        result.requestId = request.requestId;
        result.assetId = request.asset.id;
        var prefix = "AnShelf/" + request.asset.hash;
        var rootName = prefix + "/whole";
        var activeTarget = fl.getDocumentDOM();
        if (!activeTarget) throw new Error("请先打开要插入素材的 AN 文档");
        if (request.delivery === "stage-drop" && activeTarget.id !== request.targetDocumentId) throw new Error("拖拽目标文档已切换或关闭，请回到原文档重新拖入");
        if (activeTarget.pathURI && AnShelfURI(activeTarget.pathURI) === AnShelfURI(request.asset.sourceURI)) throw new Error("当前文档就是素材源文档，请切换到接收素材的文档");
        target = activeTarget;
        var rootItem = AnShelfFindItem(target.library, rootName);
        var openDocuments = rootItem ? null : AnShelfOpenDocuments(request.asset.sourceURI);
        var targetTimeline = AnShelfStageTimeline(target);
        oldLayer = targetTimeline.currentLayer;
        oldFrame = targetTimeline.currentFrame;
        var stageCenter = { x: target.width / 2, y: target.height / 2 };
        var targetLayer = targetTimeline.layers[oldLayer];
        if (!targetLayer || targetLayer.locked || targetLayer.visible === false) throw new Error("当前图层已锁定或隐藏，请选择可编辑图层");
        if (targetLayer.layerType && targetLayer.layerType !== "normal") throw new Error("请选择普通图层插入素材");
        if (rootItem) {
            AnShelfPrepareFrame(targetTimeline, oldLayer, oldFrame);
            target.selectNone();
            if (target.addItem(stageCenter, rootItem) === false) throw new Error("已有素材元件放置失败");
            AnShelfCenterSelection(target, stageCenter);
            result.reused = true;
            result.frameCount = rootItem.timeline ? rootItem.timeline.frameCount : 0;
        } else {
            for (var q = 0; q < target.library.items.length; q++) {
                if (target.library.items[q].name.indexOf(prefix + "/") === 0) throw new Error("目标库存在未完成的同素材导入，请先整理该素材命名空间");
            }
            var openedSource = fl.openDocument(request.asset.sourceURI);
            if (!openedSource || openedSource === target) throw new Error("无法直接打开素材库中的 FLA");
            for (var p = 0; p < openDocuments.length; p++) {
                var previous = openDocuments[p];
                if (previous === openedSource || typeof previous.id === "number" && previous.id === openedSource.id) throw new Error("素材文件已经在 AN 打开，请先关闭该素材文档再粘贴");
            }
            if (!openedSource.pathURI || AnShelfURI(openedSource.pathURI) !== AnShelfURI(request.asset.sourceURI)) throw new Error("AN 打开的 FLA 路径与请求不一致");
            source = openedSource;
            AnShelfNamespaceLibrary(source.library, prefix + "/source");
            var scenes = AnShelfCollectScenes(source, prefix);
            rootItem = AnShelfBuildRoot(source, prefix, scenes);
            source.editScene(0);
            var transferTimeline = source.getTimeline();
            var transferLayer = transferTimeline.addNewLayer("__AnShelf_transfer", "normal", true);
            transferTimeline.currentLayer = transferLayer;
            transferTimeline.currentFrame = 0;
            source.selectNone();
            if (source.addItem(stageCenter, rootItem) === false) throw new Error("素材总元件创建失败");
            AnShelfCenterSelection(source, stageCenter);
            source.clipCopy();
            fl.setActiveWindow(target);
            AnShelfPrepareFrame(targetTimeline, oldLayer, oldFrame);
            target.selectNone();
            target.clipPaste(true);
            AnShelfCenterSelection(target, stageCenter);
            if (!target.library.itemExists(rootName)) throw new Error("AN 未返回预期元件；请检查目标库，当前文件尚未自动保存");
            result.reused = false;
            result.sceneCount = scenes.length;
            result.frameCount = rootItem.timeline.frameCount;
            if (source.frameRate && target.frameRate && source.frameRate !== target.frameRate) result.warning = "素材与目标帧率不同，播放时长按目标文档帧率计算";
        }
        result.ok = true;
        result.rootSymbol = rootName;
        result.message = "已插入当前舞台，元件可继续编辑";
    } catch (error) {
        result.error = String(error.message || error);
    } finally {
        if (source && source !== target) {
            try { source.close(false); } catch (closeError) { result.warning = "素材源文档未能关闭，请手动关闭且不要保存"; }
        }
        if (target) {
            try {
                fl.setActiveWindow(target);
                if (oldLayer !== null) target.getTimeline().currentLayer = oldLayer;
                if (oldFrame !== null) target.getTimeline().currentFrame = oldFrame;
            } catch (restoreError) { result.warning = "请切回原目标文档检查插入结果"; }
        }
    }
    return AnShelfJSON(result);
}

function AnShelfImportImage(requestJson, trustedRootURI, trustedSourceURI) {
    var result = { version: 1, ok: false };
    try {
        var request = AnShelfParseJSON(requestJson);
        AnShelfValidateRequest(request, trustedRootURI, true, trustedSourceURI);
        result.requestId = request.requestId; result.assetId = request.asset.id;
        var target = fl.getDocumentDOM();
        if (!target || target.id !== request.targetDocumentId) throw new Error("图片目标文档已切换或关闭，请返回原文档重新导入");
        var timeline = AnShelfStageTimeline(target), layer = timeline.currentLayer, frame = timeline.currentFrame;
        var currentLayer = timeline.layers[layer];
        if (!currentLayer || currentLayer.locked || currentLayer.visible === false || currentLayer.layerType && currentLayer.layerType !== "normal") throw new Error("请选择可编辑的普通图层导入图片");
        var folder = "AnShelfImages/" + request.asset.hash, item = null, before = {}, i;
        for (i = 0; i < target.library.items.length; i++) {
            var existing = target.library.items[i]; before["$" + existing.name] = true;
            if (existing.itemType === "bitmap" && existing.name.indexOf(folder + "/") === 0) item = existing;
        }
        result.reused = !!item;
        if (!item) {
            if (fl.getDocumentDOM() !== target || new Date().getTime() >= request.expiresAt) throw new Error("图片导入请求已失效，请重新导入");
            if (target.importFile(request.asset.sourceURI, true) === false) throw new Error("AN 未能导入图片");
            for (i = 0; i < target.library.items.length; i++) {
                var imported = target.library.items[i];
                if (imported.itemType === "bitmap" && !before["$" + imported.name]) { item = imported; break; }
            }
            if (!item) throw new Error("AN 未返回新图片，请检查元件库后重试");
            AnShelfFolders(target.library, folder);
            if (target.library.moveToFolder(folder, item.name, false) === false) throw new Error("图片元件归类失败，请检查 AN 元件库");
        }
        if (fl.getDocumentDOM() !== target || target.id !== request.targetDocumentId) throw new Error("图片目标文档已变化，请检查 AN");
        AnShelfPrepareFrame(timeline, layer, frame); target.selectNone();
        var center = { x: target.width / 2, y: target.height / 2 };
        if (target.addItem(center, item) === false) throw new Error("图片放置到舞台失败");
        AnShelfCenterSelection(target, center);
        result.ok = true; result.rootSymbol = item.name; result.message = "图片已导入当前舞台";
    } catch (error) { result.error = String(error.message || error); }
    return AnShelfJSON(result);
}

function AnShelfAudioFrame(timeline, layerIndex, frame) {
    var layer = timeline.layers[layerIndex];
    if (!layer || (layer.layerType !== "normal" && layer.layerType !== "masked" && layer.layerType !== "guided")) {
        throw new Error("请选择可编辑的内容图层，不能插入到文件夹、引导层或遮罩层");
    }
    for (var parent = layer; parent; parent = parent.parentLayer) {
        if (parent.locked) throw new Error("所选图层已锁定，请解锁后再插入");
    }
    var cell = layer.frames[frame], start = cell && layer.frames[cell.startFrame];
    if (!cell || !start) throw new Error("请选择所选图层内有效的帧");
    if (cell.startFrame !== frame && (start.tweenType !== "none" || (start.isMotionObject && start.isMotionObject()))) {
        throw new Error("当前帧位于补间中，请选择已有关键帧，以免改变动画");
    }
    return cell;
}

// Animate exposes the sound on every cell in a held span, including the tail
// after it has finished. Only the keyframe owns the binding.
function AnShelfBoundSound(cell) {
    var item = cell && cell.soundLibraryItem;
    return item && item.itemType === "sound" && item.name ? item : null;
}

function AnShelfAudioScratchDirectory(rootURI, id) {
    if (typeof id !== "string" || !/^audio-check-[A-Za-z0-9]{6}$/.test(id)) throw new Error("无法准备本机音频临时目录，请检查素材库写入权限");
    var directory = rootURI + "/bridge/" + id;
    if (!FLfile.exists(directory)) throw new Error("本机音频临时目录不存在，请重试");
    return directory;
}

function AnShelfCheckAudioPosition(target, timeline, layer, frame, request, rootURI, result, afterImport) {
    var cell = AnShelfAudioFrame(timeline, layer, frame);
    var row = timeline.layers[layer], start = row.frames[cell.startFrame], sound = AnShelfBoundSound(start);
    var positionName = "「" + row.name + "」第 " + (frame + 1) + " 帧";
    var previous = request.previousAudio, position;
    if (cell.startFrame !== frame && sound) {
        var limits = typeof start.getSoundEnvelopeLimits === "function" ? start.getSoundEnvelopeLimits() : null;
        position = AnShelfJSON({ document: target.id, timeline: timeline.name, layer: layer, layerName: row.name, frame: frame,
            rate: target.frameRate, start: cell.startFrame, span: start.duration, sound: sound.name, modified: sound.lastModifiedDate,
            sync: start.soundSync, repeat: start.soundLoop, loopMode: start.soundLoopMode, trimStart: limits && limits.start, trimEnd: limits && limits.end });
    }
    if (previous && previous.position !== position) throw new Error("检查期间 AN 插入位置已变化，请重新点击插入");
    if (cell.startFrame === frame || !sound) {
        if (sound || start.soundName || AnShelfBoundSound(cell)) throw new Error(positionName + "已有音频，请选择其他帧");
        return true;
    }
    var conflict = positionName + "已有音频帧段（从第 " + (cell.startFrame + 1) + " 帧开始）";
    if (start.soundSync === "stop") return true;
    var count = Number(start.soundLoop), rate = Number(target.frameRate);
    if (start.soundLoopMode !== "repeat" || !isFinite(count) || count < 1 || !isFinite(rate) || rate <= 0) throw new Error(conflict + "，请选用空白关键帧");
    var trimStart = limits && typeof limits.start === "number" && limits.start > 0 ? limits.start / 44100 : 0;
    // Animate returns 0x3fffffff when the envelope has no explicit end trim.
    var trimEnd = limits && typeof limits.end === "number" && limits.end > 0 && limits.end < 1073741823 ? limits.end / 44100 : Infinity;
    var seconds = previous && typeof previous.seconds === "number" && isFinite(previous.seconds) && previous.seconds > 0 ? previous.seconds : Infinity;
    var duration = Math.min(seconds, trimEnd) - trimStart;
    // Round up so a partial frame of the older sound is still protected.
    if (duration > 0 && frame - cell.startFrame >= Math.ceil(duration * count * rate)) return true;
    if (previous || afterImport || !request.audioCheck) throw new Error(conflict + "；请选择声音结束后的空白关键帧");
    var dir = AnShelfAudioScratchDirectory(rootURI, request.audioCheck);
    var format = sound.originalCompressionType === "MP3" ? "mp3" : "wav";
    var file = dir + "/previous." + format;
    if (FLfile.exists(file) || typeof sound.exportToFile !== "function" || !sound.exportToFile(file)) {
        throw new Error(conflict + "，无法读取旧音频时长；请选择空白关键帧");
    }
    result.probeFormat = format;
    result.probePosition = position;
    return false;
}

function AnShelfInsertAudio(requestJson, trustedRootURI, trustedSourceURI) {
    var result = { version: 1, ok: false }, target, timeline, library, frame, layer;
    var importedName = null, item = null, splitFrom = null, bindingAttempted = false, stagedURI = null;
    try {
        var request = AnShelfParseJSON(requestJson);
        var filename, soundKey;
        if (request.linked === true) {
            AnShelfRequireLinkedSource(request.sourceURI, trustedSourceURI, trustedRootURI);
            if (!/^[a-zA-Z0-9-]{1,80}$/.test(request.id || "") || !/^[a-f0-9]{64}$/.test(request.hash || "") || !/\.(wav|mp3)$/i.test(request.sourceURI)) throw new Error("无效的原文件音频");
            filename = decodeURIComponent(request.sourceURI.substring(request.sourceURI.lastIndexOf("/") + 1));
            soundKey = request.hash + "-" + filename.substring(filename.lastIndexOf(".") + 1).toLowerCase();
        } else {
            if (request.linked !== undefined && request.linked !== false || trustedSourceURI) throw new Error("无效的音频路径类型");
            AnShelfRequireInside(request.sourceURI, trustedRootURI, "assets/");
            var relative = AnShelfURI(request.sourceURI).substring(AnShelfURI(trustedRootURI).length + 8);
            var segments = relative.split("/");
            filename = segments[segments.length - 1];
            var managed = /^[a-f0-9]{64}\.(wav|mp3)$/.test(relative);
            var copy = segments.length === 2 && /^[a-f0-9-]{36}$/.test(segments[0]) && /^[^:\x00-\x1f]+\.(wav|mp3)$/.test(filename);
            if (!managed && !copy) throw new Error("库中缺少可插入的 WAV 或 MP3 文件");
            soundKey = copy ? segments[0] : relative.replace(/\./g, "-");
        }
        if (!FLfile.exists(request.sourceURI)) throw new Error("库中缺少可插入的 WAV 或 MP3 文件");
        target = fl.getDocumentDOM();
        if (!target) throw new Error("请先在 AN 中打开文档，并将播放头移到目标帧");
        if (request.linked === true && target.id !== request.targetDocumentId) throw new Error("音频目标文档已切换或关闭，请重新插入");
        timeline = target.getTimeline(); library = target.library;
        frame = timeline.currentFrame; layer = timeline.currentLayer;
        if (!AnShelfCheckAudioPosition(target, timeline, layer, frame, request, trustedRootURI, result, false)) return AnShelfJSON(result);
        var folder = "AnShelfAudio/" + soundKey, before = {}, i;
        for (i = 0; i < library.items.length; i++) {
            var existing = library.items[i];
            before["$" + existing.name.toLowerCase()] = true;
            if (existing.itemType === "sound" && existing.name.indexOf(folder + "/") === 0) item = existing;
        }
        if (!item) {
            var importURI = request.sourceURI;
            if (before["$" + filename.toLowerCase()]) {
                // Animate imports by basename at the library root. Use a unique local
                // copy only when that name already belongs to another library item.
                var scratch = AnShelfAudioScratchDirectory(trustedRootURI, request.audioCheck);
                var stagedName = "anshelf-" + request.audioCheck + filename.substring(filename.lastIndexOf("."));
                var candidateURI = scratch + "/" + stagedName;
                if (before["$" + stagedName.toLowerCase()] || FLfile.exists(candidateURI)) throw new Error("本次音频临时名称已占用，请重新点击插入");
                stagedURI = candidateURI;
                if (!FLfile.copy(request.sourceURI, stagedURI)) throw new Error("无法准备同名音频的临时副本，请检查素材库写入权限");
                importURI = stagedURI;
            }
            target.importFile(importURI, true, false, false);
            for (i = 0; i < library.items.length; i++) {
                var added = library.items[i];
                if (added.itemType === "sound" && !before["$" + added.name.toLowerCase()]) { item = added; break; }
            }
            if (!item) throw new Error("AN 未能读取该音频，请检查文件编码");
            importedName = item.name;
            AnShelfFolders(library, folder);
            if (library.moveToFolder(folder, importedName, false) === false) throw new Error("无法归类 AN 音频元件");
            importedName = folder + "/" + importedName.substring(importedName.lastIndexOf("/") + 1);
            item = AnShelfFindItem(library, importedName);
            if (!item) throw new Error("无法定位新的音频元件");
        }
        if (fl.getDocumentDOM() !== target || target.getTimeline() !== timeline) throw new Error("当前文档或时间轴已切换，请重试");
        AnShelfCheckAudioPosition(target, timeline, layer, frame, request, trustedRootURI, result, true);
        var cell = timeline.layers[layer].frames[frame];
        if (timeline.currentLayer !== layer) timeline.currentLayer = layer;
        if (cell.startFrame !== frame) {
            splitFrom = cell.startFrame;
            timeline.insertKeyframe(frame);
            cell = timeline.layers[layer].frames[frame];
        }
        if (!cell || cell.startFrame !== frame || AnShelfBoundSound(cell) || cell.soundName) throw new Error("无法在所选图层的当前帧建立可用关键帧");
        bindingAttempted = true;
        cell.soundLibraryItem = item;
        if (!AnShelfBoundSound(cell) || cell.soundLibraryItem.name !== item.name) throw new Error("AN 未能把声音绑定到所选图层的当前帧");
        cell.soundSync = "stream";
        if (cell.soundSync !== "stream") throw new Error("AN 未能将声音设为数据流，请检查当前文档类型");
        result.ok = true; result.frame = frame + 1;
    } catch (error) {
        result.error = String(error.message || error);
        var safeToDeleteItem = !bindingAttempted;
        if (splitFrom !== null || bindingAttempted) {
            try {
                if (fl.getDocumentDOM() !== target || target.getTimeline() !== timeline) throw new Error("时间轴已切换");
                var current = timeline.layers[layer].frames[frame];
                if (splitFrom !== null) {
                    if (current && current.startFrame === frame) {
                        if (timeline.currentLayer !== layer) timeline.currentLayer = layer;
                        timeline.clearKeyframes(frame, frame + 1);
                    }
                    current = timeline.layers[layer].frames[frame];
                    if (!current || current.startFrame !== splitFrom) throw new Error("无法撤回新建的关键帧");
                } else if (AnShelfBoundSound(current) && current.soundLibraryItem.name === item.name) {
                    current.soundName = "";
                }
                if (!current || (splitFrom === null && (AnShelfBoundSound(current) || current.soundName))) throw new Error("无法撤回本次音频");
                safeToDeleteItem = true;
            } catch (frameError) { result.error += "；请检查所选图层的当前帧"; }
        }
        try {
            if (importedName && safeToDeleteItem && library.deleteItem(importedName) === false) throw new Error("无法删除本次元件");
        } catch (itemError) { result.error += "；请检查新导入的元件"; }
    } finally {
        if (stagedURI) {
            try { if (FLfile.exists(stagedURI)) FLfile.remove(stagedURI); } catch (cleanupError) {}
        }
        if (timeline && fl.getDocumentDOM() === target && target.getTimeline() === timeline) {
            try {
                if (timeline.currentLayer !== layer) timeline.currentLayer = layer;
                if (timeline.currentFrame !== frame) timeline.currentFrame = frame;
            } catch (restoreError) {}
        }
    }
    return AnShelfJSON(result);
}


function AnShelfStageTimeline(doc) {
    for (var depth = 0; depth < 64; depth++) {
        var current = doc.getTimeline();
        for (var s = 0; s < doc.timelines.length; s++) if (doc.timelines[s] === current) return current;
        doc.exitEditMode();
    }
    throw new Error("无法退出元件编辑模式，请手动返回当前场景舞台再插入");
}

function AnShelfOpenDocuments(sourceURI) {
    if (!fl.documents || typeof fl.documents.length !== "number") throw new Error("无法确认素材是否已在 AN 打开，请重启新版 AN 面板后重试");
    var expected = AnShelfURI(sourceURI), documents = [];
    for (var i = 0; i < fl.documents.length; i++) {
        var document = fl.documents[i];
        if (!document) continue;
        if (document.pathURI && AnShelfURI(document.pathURI) === expected) throw new Error("素材文件已经在 AN 打开，请先关闭该素材文档再粘贴，避免改动当前编辑文档");
        documents.push(document);
    }
    return documents;
}

function AnShelfPrepareFrame(timeline, layer, frame) {
    timeline.currentLayer = layer;
    var cell = timeline.layers[layer].frames[frame];
    if (!cell) throw new Error("目标帧不存在");
    timeline.currentFrame = frame;
    if (cell.startFrame !== frame) timeline.insertKeyframe(frame);
}

function AnShelfCenterSelection(doc, center) {
    if (!doc.selection || !doc.selection.length) throw new Error("AN 未选中已放置的素材元件");
    var item = doc.selection[0];
    var values = [item.left, item.top, item.width, item.height, item.x, item.y, center.x, center.y];
    for (var i = 0; i < values.length; i++) if (typeof values[i] !== "number" || !isFinite(values[i])) throw new Error("AN 返回的素材位置或边界无效");
    var nextX = item.x + center.x - (item.left + item.width / 2);
    var nextY = item.y + center.y - (item.top + item.height / 2);
    if (!isFinite(nextX) || !isFinite(nextY)) throw new Error("素材居中位置无效");
    item.x = nextX;
    item.y = nextY;
}

function AnShelfFindItem(library, name) {
    for (var i = 0; i < library.items.length; i++) if (library.items[i].name === name) return library.items[i];
    return null;
}

function AnShelfFolders(library, folder) {
    var parts = folder.split("/"), built = "";
    for (var i = 0; i < parts.length; i++) {
        built += (built ? "/" : "") + parts[i];
        if (!library.itemExists(built) && library.newFolder(built) === false) throw new Error("无法创建元件库分类");
    }
}

function AnShelfNamespaceLibrary(library, prefix) {
    var names = [];
    for (var i = 0; i < library.items.length; i++) if (library.items[i].itemType !== "folder") names.push(library.items[i].name);
    for (var n = 0; n < names.length; n++) {
        var oldName = names[n], slash = oldName.lastIndexOf("/");
        var folder = prefix + (slash >= 0 ? "/" + oldName.substring(0, slash) : "");
        AnShelfFolders(library, folder);
        if (library.moveToFolder(folder, oldName, false) === false) throw new Error("元件命名空间整理失败：" + oldName);
    }
}

function AnShelfCollectScenes(doc, prefix) {
    var scenes = [], count = doc.timelines.length;
    if (!count || count > 1000) throw new Error("素材没有有效场景，或场景数量过多");
    AnShelfFolders(doc.library, prefix + "/scenes");
    for (var s = 0; s < count; s++) {
        doc.editScene(s);
        var original = doc.getTimeline(), frames = original.frameCount;
        if (!frames || !original.layers.length) throw new Error("场景没有可复制的时间轴：" + (s + 1));
        var sceneName = prefix + "/scenes/scene_" + (s + 1);
        original.copyLayers(0, original.layers.length - 1);
        if (doc.library.addNewItem("graphic", sceneName) === false || doc.library.editItem(sceneName) === false) throw new Error("无法创建完整场景元件");
        var sceneTimeline = doc.getTimeline(), emptyLayer = sceneTimeline.layers[0];
        sceneTimeline.pasteLayers(0);
        for (var j = sceneTimeline.layers.length - 1; j >= 0; j--) {
            if (sceneTimeline.layers[j] === emptyLayer && sceneTimeline.layers.length > 1) sceneTimeline.deleteLayer(j);
        }
        if (sceneTimeline.frameCount < frames) throw new Error("场景时间轴复制不完整");
        doc.exitEditMode();
        scenes.push({ name: original.name || "场景 " + (s + 1), symbol: sceneName, frames: frames });
    }
    return scenes;
}

function AnShelfBuildRoot(doc, prefix, scenes) {
    var rootName = prefix + "/whole", total = 0;
    for (var s = 0; s < scenes.length; s++) total += scenes[s].frames;
    if (total > 1000000) throw new Error("素材时间轴过长");
    if (doc.library.addNewItem("movie clip", rootName) === false || doc.library.editItem(rootName) === false) throw new Error("无法创建素材总元件");
    var timeline = doc.getTimeline(), offset = 0;
    if (total > 1) timeline.insertFrames(total - 1, true, 0);
    for (var i = 0; i < scenes.length; i++) {
        if (i > 0) timeline.addNewLayer(scenes[i].name, "normal", true);
        else timeline.layers[timeline.currentLayer].name = scenes[i].name;
        if (offset > 0) timeline.insertBlankKeyframe(offset);
        timeline.currentFrame = offset;
        doc.selectNone();
        var item = AnShelfFindItem(doc.library, scenes[i].symbol);
        if (doc.addItem({ x: 0, y: 0 }, item) === false || !doc.selection.length) throw new Error("场景元件放置失败");
        doc.selection[0].matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
        doc.selection[0].firstFrame = 0;
        doc.selection[0].loop = "play once";
        timeline.layers[timeline.currentLayer].frames[offset].name = scenes[i].name;
        offset += scenes[i].frames;
        if (offset < total) timeline.insertBlankKeyframe(offset);
    }
    doc.exitEditMode();
    return AnShelfFindItem(doc.library, rootName);
}

function AnShelfValidateRequest(request, trustedRootURI, image, trustedSourceURI) {
    if (!request || request.version !== 2 || !request.asset || !/^[A-Za-z0-9-]{1,80}$/.test(request.requestId || "")) throw new Error("无效的插入请求");
    if (request.delivery !== undefined) {
        if (request.delivery !== (image ? "image-import" : "stage-drop") || typeof request.targetDocumentId !== "number" || !isFinite(request.targetDocumentId) || request.targetDocumentId < 0 || request.targetDocumentId > 9007199254740991 || Math.floor(request.targetDocumentId) !== request.targetDocumentId
            || typeof request.createdAt !== "number" || !isFinite(request.createdAt) || request.createdAt < 0 || Math.floor(request.createdAt) !== request.createdAt
            || typeof request.expiresAt !== "number" || !isFinite(request.expiresAt) || request.expiresAt > 9007199254740991 || request.expiresAt !== request.createdAt + 5000) throw new Error("舞台拖拽目标文档或请求时效无效");
        var now = new Date().getTime();
        if (request.createdAt > now + 1000 || request.expiresAt <= now) throw new Error("舞台拖拽请求已过期，请重新拖入");
    } else if (request.expiresAt !== undefined || request.targetDocumentId !== undefined) throw new Error("舞台拖拽请求缺少传递方式");
    if (!/^[a-f0-9]{64}$/.test(request.asset.hash || "")) throw new Error("无效的素材哈希");
    if (AnShelfURI(request.managedRoot) !== AnShelfURI(trustedRootURI)) throw new Error("素材库根目录不匹配");
    if (request.asset.linked === true) {
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(request.asset.id || "")) throw new Error("无效的素材编号");
        AnShelfRequireLinkedSource(request.asset.sourceURI, trustedSourceURI, trustedRootURI);
    } else {
        if (request.asset.linked !== undefined && request.asset.linked !== false || trustedSourceURI) throw new Error("无效的素材路径类型");
        AnShelfRequireInside(request.asset.sourceURI, trustedRootURI, "assets/");
    }
    if (image ? request.asset.kind !== "image" || request.delivery !== "image-import" || !/\.(png|jpg|jpeg)$/i.test(request.asset.sourceURI) : request.asset.kind === "image" || !/\.fla$/i.test(request.asset.sourceURI)) throw new Error("插入素材格式无效");
    if (!FLfile.exists(request.asset.sourceURI)) throw new Error("素材文件不存在");
}

function AnShelfURI(value) {
    if (typeof value !== "string" || !/^file:\/\/\//i.test(value)) throw new Error("无效的本地文件 URI");
    var decoded = decodeURIComponent(value).replace(/\\/g, "/");
    if (/(^|\/)\.\.?($|\/)/.test(decoded) || decoded.indexOf("\x00") >= 0) throw new Error("路径不能包含目录跳转");
    return decoded.replace(/^(file:\/\/\/[a-z]):\//i, "$1|/").replace(/\/+$/, "").toLowerCase();
}

function AnShelfRequireLinkedSource(value, trustedSourceURI, root) {
    if (typeof value !== "string" || value !== trustedSourceURI || !/^file:\/\/\/[a-z]\|\/[^?#]+$/i.test(value)
        || /\\|%(?:2f|5c)/i.test(value)) throw new Error("原文件 URI 未经面板校验");
    var normalized = AnShelfURI(value), relative = normalized.substring("file:///C|/".length);
    if (!relative || /[<>:"|?*\x00-\x1f]|(^|\/)(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:[ .\/]|$)|[ .](?:\/|$)|\/\//i.test(relative)
        || normalized === AnShelfURI(root) || normalized.indexOf(AnShelfURI(root) + "/") === 0) throw new Error("原文件 URI 不安全");
}

function AnShelfRequireInside(value, root, folder) {
    var expected = AnShelfURI(root) + "/" + folder;
    if (AnShelfURI(value).indexOf(expected.toLowerCase()) !== 0) throw new Error("文件不在受管理素材目录内");
}

/* ES3-safe JSON reader: no eval and no scripts supplied by the queue. */
function AnShelfParseJSON(text) {
    if (typeof text !== "string" || text.length > 65536) throw new Error("插入请求过大或不是 JSON");
    if (typeof JSON !== "undefined" && JSON.parse) return JSON.parse(text);
    var position = 0;
    function whitespace() { while (/\s/.test(text.charAt(position)) && position < text.length) position++; }
    function stringValue() {
        var start = position++, out = "";
        while (position < text.length) {
            var c = text.charAt(position++);
            if (c === '"') return out;
            if (c === "\\") {
                c = text.charAt(position++);
                if (c === "u") { var hex = text.substr(position, 4); if (!/^[0-9a-f]{4}$/i.test(hex)) throw new Error("无效 JSON 字符"); out += String.fromCharCode(parseInt(hex, 16)); position += 4; }
                else { var escaped = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" }; if (escaped[c] === undefined) throw new Error("无效 JSON 转义"); out += escaped[c]; }
            } else { if (c.charCodeAt(0) < 32) throw new Error("无效 JSON 字符"); out += c; }
        }
        throw new Error("无效 JSON 字符串：" + start);
    }
    function value(depth) {
        if (depth > 12) throw new Error("JSON 嵌套过深");
        whitespace(); var c = text.charAt(position);
        if (c === '"') return stringValue();
        if (c === "{" || c === "[") {
            var object = c === "{", out = object ? {} : [], end = object ? "}" : "]";
            position++; whitespace(); if (text.charAt(position) === end) { position++; return out; }
            while (position < text.length) {
                var key; if (object) { if (text.charAt(position) !== '"') throw new Error("无效 JSON 键"); key = stringValue(); if (key === "__proto__" || key === "constructor" || key === "prototype") throw new Error("不允许的 JSON 键"); whitespace(); if (text.charAt(position++) !== ":") throw new Error("无效 JSON 对象"); }
                var item = value(depth + 1); if (object) out[key] = item; else out.push(item);
                whitespace(); c = text.charAt(position++); if (c === end) return out; if (c !== ",") throw new Error("无效 JSON 分隔符"); whitespace();
            }
            throw new Error("JSON 未结束");
        }
        var rest = text.substring(position), literal = /^(true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(rest);
        if (!literal) throw new Error("无效 JSON 值"); position += literal[0].length;
        return literal[0] === "true" ? true : literal[0] === "false" ? false : literal[0] === "null" ? null : Number(literal[0]);
    }
    var result = value(0); whitespace(); if (position !== text.length) throw new Error("JSON 尾部无效"); return result;
}

function AnShelfJSON(value) {
    function quoted(s) { return '"' + String(s).replace(/["\\\x00-\x1f]/g, function(c) { var n = c.charCodeAt(0).toString(16); return "\\u" + ("0000" + n).substr(-4); }) + '"'; }
    var fields = [];
    for (var key in value) if (value.hasOwnProperty(key)) {
        var v = value[key]; if (v !== undefined) fields.push(quoted(key) + ":" + (typeof v === "number" || typeof v === "boolean" ? String(v) : v === null ? "null" : quoted(v)));
    }
    return "{" + fields.join(",") + "}";
}
