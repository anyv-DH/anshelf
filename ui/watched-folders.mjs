/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
export function mountWatchedFolders({ document, api, closeDialog, icon, escapeHtml: e }) {
  const dialog = document.querySelector('#dialog');
  const content = document.querySelector('#dialog-content');
  async function request(action, target) {
    const list = content.querySelector('#watched-folder-list');
    if (!list || list.getAttribute('aria-busy') === 'true') return;
    const controls = [...content.querySelectorAll('[data-action^="watched-"]')];
    const status = content.querySelector('#watched-folder-status');
    list.setAttribute('aria-busy', 'true');
    controls.forEach(button => { button.disabled = true; });
    status.textContent = '';
    try {
      const folders = await api.watchedFolders(action, target?.dataset.id);
      if (!list.isConnected || !dialog.open) return;
      list.innerHTML = folders.length ? folders.map(folder => `<li><strong>${e(folder.directory)}</strong><p>${e(folder.enabled ? '监控中' : '已暂停')}${folder.failed ? ` · ${folder.failed} 个文件待处理` : ''}${folder.error ? ` · ${e(folder.error)}` : ''}</p><div class="watched-folder-actions"><button class="text-button" data-action="watched-${folder.enabled ? 'pause' : 'resume'}" data-id="${e(folder.id)}">${folder.enabled ? '暂停' : '恢复'}</button>${folder.failed ? `<button class="text-button" data-action="watched-retry" data-id="${e(folder.id)}">重试失败文件</button>` : ''}<button class="text-button" data-action="watched-remove" data-id="${e(folder.id)}">移除监控</button></div></li>`).join('') : '<li>还没有监控文件夹。</li>';
      if (action === 'retry') status.textContent = '将在下一轮扫描中重试。';
    } catch (error) {
      if (status.isConnected) status.textContent = error.message || String(error);
    } finally {
      list.removeAttribute('aria-busy');
      controls.forEach(button => { button.disabled = false; });
    }
  }
  return {
    handle(action, target) {
      if (action === 'watch-folders') {
        closeDialog();
        content.innerHTML = `<div class="dialog-heading"><div><div class="eyebrow">自动导入</div><h2 id="dialog-title">监控文件夹</h2></div><button class="icon-button" data-action="close-dialog" aria-label="关闭">${icon('close', 18)}</button></div><p class="dialog-copy">把下载好的素材放进选定目录。管理器运行时会自动接收已经写入完成的文件；关闭期间新增的素材会在下次启动时补收。</p><p class="dialog-copy">仅检查此目录里的 FLA、图片和音频，不包括子文件夹。新素材进入未分类，原文件留在原处。</p><ul id="watched-folder-list" class="watched-folder-list"></ul><p id="watched-folder-status" role="status"></p><div class="dialog-actions"><button class="button secondary" data-action="watched-list">刷新状态</button><button class="button primary" data-action="watched-add">选取文件夹</button></div>`;
        dialog.showModal();
        void request('list');
        return true;
      }
      if (!action.startsWith('watched-')) return false;
      void request(action.slice(8), target);
      return true;
    },
  };
}
