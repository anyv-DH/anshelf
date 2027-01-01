/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createMigration } = require('../core/storage-migration.cjs');
const { relinkOne, relinkFolder } = require('../core/relink.cjs');
const { storageUsage, clearPreviewCache } = require('../core/storage-usage.cjs');
const { resolveLibraryRoot, relocateLibrary } = require('./storage-location.cjs');
const { atomicJson } = require('../core/files.cjs');
const { rejectLinks } = require('../core/preview-cache.cjs');

const moveFile = base => path.join(base, 'storage-move.json');

async function openStorage({ app, base, dialog, onProgress }) {
  const request = moveFile(base);
  await rejectLinks(request);
  let move;
  try { move = JSON.parse(await fs.readFile(request,'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const root = await resolveLibraryRoot(base, { documents:app.getPath('documents') });
  if (!move) return root;
  if (move.version !== 1 || typeof move.destination !== 'string' || !path.isAbsolute(move.destination)) {
    throw new Error('搬迁请求已损坏，请检查素材库位置');
  }
  try {
    const result = await relocateLibrary(base, move.destination, { onProgress });
    if (!result.cleanupPending) await fs.rm(request, {force:true});
    if (result.cleanupPending || result.retainedFiles.length || result.retainedStaging.length) {
      const details = [result.previousRoot, ...result.retainedStaging];
      if (result.cleanupPending) details.push('下次启动将重试清理。');
      dialog.showErrorBox('搬迁完成，部分旧文件仍保留', details.join('\n'));
    }
    return result.root;
  } catch (error) {
    if (error.code !== 'CLEANUP_PENDING') await fs.rm(request, {force:true});
    else await atomicJson(request,{version:1,destination:error.destinationParent});
    dialog.showErrorBox('素材库搬迁未全部完成',error.message);
    return resolveLibraryRoot(base);
  }
}

function registerStorage({ ipcMain, win, host, base, shell, app, dialog }) {
  const { library } = host;
  const recycle = file => shell.trashItem(file);
  let busy = false, paused = false, task = null, report = null, lastProgress = 0;
  const notify = data => {
    if (!win.isDestroyed()) win.webContents.send('shelf:storage-progress', data);
  };
  function progress(value) {
    task = value;
    if (Date.now() - lastProgress > 180) {
      lastProgress = Date.now();
      notify({ ...value, paused });
    }
  }
  const migration = createMigration(library, {
    recycle, onProgress:progress,
    busy:() => Boolean(host.queue.active || win.isFocused?.())
  });
  async function confirm(message, detail, label) {
    const result = await dialog.showMessageBox(win, { type:'question', title:'存储管理',
      message, detail, buttons:[label,'取消'], defaultId:1, cancelId:1, noLink:true });
    return result.response === 0;
  }
  async function pickDirectory(title) {
    const picked = await dialog.showOpenDialog(win,{title, properties:['openDirectory','createDirectory']});
    return picked.canceled ? null : picked.filePaths[0];
  }
  async function summary() {
    const missing = library.state.assets.filter(a=>a.linkedPath && a.sourceMissing)
      .map(({id,name,linkedPath})=>({id,name,linkedPath}));
    return { root:library.root, canMove:!process.env.ANSHELF_DATA_DIR, missing,
      legacy:library.state.assets.filter(a=>a.pendingCleanup || (a.managedPath && !a.independentCopy)).length,
      report, task, paused, usage:await storageUsage(library) };
  }
  async function run(action, id) {
    switch (action) {
      case 'scan':
        report = await migration.scan();
        return { report };
      case 'restore': {
        if (!report || !await confirm('恢复缺失的库内文件？',
          '从已核对内容的历史工作副本恢复，保留原文件和工作副本。','恢复')) return {cancelled:true};
        const restored = await migration.apply('restore');
        report = await migration.scan();
        return restored;
      }
      case 'identical':
      case 'opened':
      case 'keepBoth':
      case 'writeBack': {
        if (!report) throw new Error('请先扫描旧素材库');
        const conflicts = report.items.filter(item=>item.status==='different' && (!id || item.id === id));
        if (action === 'writeBack') {
          const list = conflicts.slice(0,8).map(item=>item.source).join('\n');
          if (!conflicts.length || !await confirm('将 '+conflicts.length+' 个库内编辑版写回原路径？',
            '原件会另存为“迁移前原件”并留在同一目录。写回后，原路径上的文件将是库内编辑版。请先关闭相关文档。\n\n'+list+
            (conflicts.length > 8 ? '\n…另有 '+(conflicts.length-8)+' 项' : ''),'确认写回')) return {cancelled:true};
        } else if (action === 'keepBoth') {
          if (!conflicts.length || !await confirm('将 '+conflicts.length+' 个编辑版移到原件旁边？',
            '保留两个版本。卡片将关联带有“编辑版”字样的新文件，旧库中的相同文件移入回收站。','保留两份')) return {cancelled:true};
        } else if (!await confirm('整理内容一致的旧副本？',
          action === 'opened' ? '仅将与已关联原件内容相同的历史工作副本移入回收站。'
            : '卡片将直接关联原文件。核对成功后，旧副本移入回收站。以后在 AN 中保存会更新原文件。','确认整理')) return {cancelled:true};
        const result = await migration.apply(action,id ? [id] : undefined);
        report = null;
        await host.checkSources();
        return result;
      }
      case 'clear': {
        if (!await confirm('清理已失效的预览缓存？','正在使用的预览和可撤回的预览会保留。','清理缓存')) return {cancelled:true};
        return clearPreviewCache(library,{ recycle });
      }
      case 'folder':
      case 'relink': {
        let result;
        if (action === 'folder') {
          const directory = await pickDirectory('在此文件夹内匹配丢失的原文件');
          if (!directory) return {cancelled:true};
          result = await relinkFolder(library,directory,{onProgress:progress});
        } else {
          const asset = library.getAsset(id);
          if (!asset?.linkedPath) throw new Error('请选择已关联的素材');
          const pick = await dialog.showOpenDialog(win,{title:'重新定位 · '+asset.name, properties:['openFile'],
            filters:[{name:'原文件', extensions:[asset.extension.slice(1)]}]});
          if (pick.canceled) return {cancelled:true};
          result = await relinkOne(library,id,pick.filePaths[0]);
        }
        if (result.linked) await host.checkSources();
        return result;
      }
      case 'move': {
        if (process.env.ANSHELF_DATA_DIR) throw new Error('自定义数据目录由启动参数指定');
        const destination = await pickDirectory('选择其他盘上的素材库目录');
        if (!destination) return {cancelled:true};
        if (path.parse(destination).root.toLowerCase() === 'c:\\' || destination.startsWith('\\\\')) throw new Error('请选择非 C 盘的本地文件夹');
        if (!await confirm('重启并搬迁素材库？','目标文件夹\n'+destination+
          '\n\n启动时将核对并移动库内文件、预览和索引。搬迁期间请等待管理器重新打开，随后重新打开 AN 面板。','搬迁并重启')) return {cancelled:true};
        if (host.queue.snapshot().active || host.queue.snapshot().pending) throw new Error('请等待预览生成完成再搬迁');
        await atomicJson(moveFile(base),{version:1,destination});
        app.relaunch();
        app.quit();
        return { restarting:true };
      }
      case 'show': {
        const error = await shell.openPath(library.root);
        if (error) throw new Error(error);
        return {};
      }
      default: throw new Error('存储操作无效');
    }
  }
  ipcMain.handle('shelf:storage',async(event, action, id)=>{
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('操作不允许');
    if (action === 'status') return summary();
    if (action === 'pause' || action === 'resume') {
      paused = action === 'pause';
      migration.pause(paused);
      return {paused};
    }
    if (busy) throw new Error('整理任务进行中');
    busy = true;
    paused = false;
    try { return await run(action,id); }
    finally { busy = false; paused = false; task = null; notify(null); }
  });
  return { close:()=>migration.close() };
}

module.exports = { openStorage, registerStorage };
