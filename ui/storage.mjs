/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
function size(bytes = 0) {
  let unit = 0;
  while (bytes >= 1024 && unit < sizes.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return Number(bytes.toFixed(2)) + ' ' + sizes[unit];
}

const statuses = {
  identical:'内容相同', different:'版本不同', multiple:'有多个来源', independent:'独立副本',
  missingSource:'找不到原件', missingManaged:'找不到库内版本', recoverable:'可恢复关联',
  protected:'保留待核对', completed:'已关联'
};
const phases = { scan:'核对文件', opened:'核对工作副本', apply:'关联原件', recycle:'移入回收站', commit:'更新路径' };
const sum = items => items.reduce((total, item) => total + item.bytes, 0);

export function mountStorage({ document, api, closeDialog, icon, escapeHtml:e, toast, refresh }) {
  const dialog = document.querySelector('#dialog');
  const content = document.querySelector('#dialog-content');
  const panel = () => document.querySelector('#storage-panel');
  let task = null;
  let pending = false;
  let paused = false;
  let offered = false;
  let letterOpen;
  let notice = '';
  const lists = [];

  function button(action, label, primary = false, id = '') {
    return `<button class="button ${primary?'primary':'secondary'}" data-action="storage-${action}" data-id="${e(id)}">${e(label)}</button>`;
  }
  function detail(item) {
    const conflict = item.status === 'different';
    return `<li><div><strong>${e(item.name)}</strong><span>${e(item.source || item.linkedPath || '')}</span></div>
      ${item.linkedPath ? button('relink','定位',false,item.id) : conflict ?
        button('keepBoth','保留两份',false,item.id) + button('writeBack','写回',false,item.id)
        : '<span>' + e(statuses[item.status] || '待核对') + '</span>'}</li>`;
  }
  function group(title, items, actions = '') {
    if (!items.length) return '';
    const index = lists.push(items) - 1;
    return `<details class="storage-details" data-list="${index}"><summary>${e(title)} · ${items.length}</summary>
      ${actions ? '<div class="storage-line">' + actions + '</div>' : ''}
      <ul></ul></details>`;
  }
  function more(list) {
    const items = lists[list.dataset.list];
    const target = list.querySelector('ul');
    const start = target.children.length;
    target.insertAdjacentHTML('beforeend',items.slice(start,start + 50).map(detail).join(''));
    list.querySelector('[data-action="storage-more"]')?.remove();
    if (items.length > target.children.length) list.insertAdjacentHTML('beforeend',button('more','显示更多'));
  }
  function results(report) {
    if (!report) return '';
    const same = report.items.filter(item => ['identical','recoverable','completed'].includes(item.status));
    const changes = report.items.filter(item => item.status === 'different');
    const restore = report.items.filter(item => item.status === 'restore');
    const ready = new Set([...same, ...changes, ...restore]);
    const hold = report.items.filter(item => !ready.has(item));
    return [
      restore.length ? `<div class="storage-line"><strong>${restore.length} 份库内文件可从工作副本恢复</strong>${button('restore','恢复文件',true)}</div>` : '',
      same.length ? `<div class="storage-line"><strong>${same.length} 项可关联原件 · ${size(sum(same))}</strong>${button('identical','整理相同副本',true)}</div>` : '',
      report.opened.length ? `<div class="storage-line"><strong>重复工作副本 · ${size(sum(report.opened))}</strong>${button('opened','整理工作副本')}</div>` : '',
      group('版本不同，当前使用库内版本', changes, button('keepBoth','全部保留两份') + button('writeBack','批量写回原路径')),
      group('保留在库中', hold),
      !report.items.length && !report.opened.length ? '<p>没有可整理的重复文件。</p>' : ''
    ].join('');
  }
  function showProgress() {
    const node = panel();
    if (!node) return;
    const status = node.querySelector('[role=status]');
    const bar = node.querySelector('progress');
    const pause = node.querySelector('[data-storage-pause]');
    node.querySelectorAll('button[data-action^="storage-"]').forEach(b => { b.disabled = pending; });
    if (bar) {
      bar.hidden = !task;
      bar.max = task?.total || 1;
      bar.value = task?.done || 0;
    }
    if (pause) {
      pause.hidden = !task || !['scan','opened','apply','recycle'].includes(task.phase);
      pause.dataset.action = paused ? 'storage-resume' : 'storage-pause';
      pause.textContent = paused ? '继续' : '暂停';
      pause.disabled = false;
    }
    if (status) status.textContent = task
      ? (paused ? '已暂停' : phases[task.phase] || '正在整理') + (task.total ? ' · ' + (task.done || 0) + ' / ' + task.total : '')
      : pending ? '正在处理…' : notice;
  }
  api?.onStorageProgress?.(value => { task = value; showProgress(); });

  async function render() {
    const node = panel();
    if (!node) return;
    const data = await api.storage('status');
    if (!node.isConnected) return;
    const { usage, root, missing, report } = data;
    lists.length = 0;
    task = data.task;
    paused = data.paused;
    letterOpen ??= data.legacy > 0 || usage.opened > 0;
    node.innerHTML = `<div class="storage-path"><strong>${e(root)}</strong>${button('show','打开')}${data.canMove?button('move','迁移到其他盘'):''}</div>
      <div class="storage-sizes"><span>库内文件<b>${size(usage.assets)}</b></span><span>工作副本<b>${size(usage.opened)}</b></span><span>预览缓存<b>${size(usage.previews)}</b></span></div>
      <div class="storage-line"><p>新导入直接关联原文件，在 AN 中保存会修改原件。</p>${button('scan',report?'重新扫描':'扫描旧副本',!report)}</div>
      <div class="storage-line storage-status"><span role="status"></span><button data-storage-pause class="text-button" hidden>暂停</button></div>
      <progress hidden></progress>
      ${results(report)}
      ${group('原文件已失效',missing,button('folder','选择文件夹批量定位'))}
      ${usage.reclaimable ? '<div class="storage-line"><span>可清理缓存 · '+size(usage.reclaimable)+'</span>'+button('clear','清理缓存')+'</div>' : ''}
      <details class="storage-letter"${letterOpen ? ' open' : ''}>
        <summary>给旧版用户的一封信</summary>
        <p>大家好，我是安屿动画。</p>
        <p>旧版导入时会在素材库里多存一份文件。从卡片点「用 AN 打开」后，你的修改可能只保存在库内那一份。</p>
        <p>我没有在导入和打开时把这件事说清楚，既多占了大家的磁盘空间，又让大家花时间查找、核对改过的文件。<strong>对不起，给大家添麻烦了。</strong></p>
        <p>请先保留原文件夹和旧素材库。点「扫描旧副本」可以核对内容。遇到两个版本都改过的情况，先选「保留两份」，再打开核对。</p>
      </details>
    `;
    const letter = node.querySelector('.storage-letter');
    letter.addEventListener('toggle', () => { letterOpen = letter.open; });
    node.querySelectorAll('.storage-details').forEach(list => {
      list.addEventListener('toggle', () => { if (list.open && !list.querySelector('li')) more(list); });
    });
    showProgress();
  }
  async function execute(action, id) {
    if (action === 'pause' || action === 'resume') {
      paused = (await api.storage(action)).paused;
      showProgress();
      return;
    }
    if (pending) return;
    pending = true;
    notice = '';
    showProgress();
    try {
      const result = await api.storage(action,id || undefined);
      if (result.cancelled || result.restarting) return;
      if (action === 'scan') notice = '扫描完成';
      if (action === 'relink' || action === 'folder') {
        notice = '已定位 ' + result.linked + ' 项';
        if (result.ambiguous) notice += ' · 多个匹配 ' + result.ambiguous + ' 项';
        if (result.missing || result.failed) notice += ' · 未匹配 ' + (result.missing+result.failed) + ' 项';
      }
      if (['identical','opened','writeBack','keepBoth'].includes(action)) {
        notice = '已关联 ' + result.linked + ' 项，移入回收站 ' + size(result.bytes);
        if (result.failed.length) notice += ' · 已保留 ' + result.failed.length + ' 项 · ' + result.failed[0].message;
      }
      if (action === 'restore') notice = '已恢复 ' + result.restored + ' 份库内文件' + (result.failed.length ? ' · ' + result.failed[0].message : '');
      if (action === 'clear') notice = '已清理 ' + size(result.bytes);
      await refresh();
    } finally {
      pending = false;
      task = null;
      if (panel()) await render();
      else if (notice) toast(notice);
    }
  }
  const showError = error => {
    pending = false;
    notice = error.message || '存储操作失败';
    if (panel()) showProgress();
    else toast(notice);
  };
  function open() {
    closeDialog();
    document.querySelector('#workspace-tools').open = false;
    content.innerHTML = `<div class="dialog-heading"><h2 id="dialog-title">存储管理</h2><button class="icon-button" data-action="close-dialog" aria-label="关闭">${icon('close',18)}</button></div>
      <div id="storage-panel"><p role="status">正在统计空间…</p></div>`;
    dialog.showModal();
    void render().catch(showError);
  }
  return {
    offer(assets) {
      if (offered || !api?.storage || !assets.some(a=>a.pendingCleanup || a.managedPath && !a.independentCopy)) return;
      offered = true;
      try {
        if (localStorage.getItem('anshelf-storage-offer-v2')) return;
        localStorage.setItem('anshelf-storage-offer-v2','seen');
      } catch { /* Show once per session when preferences are unavailable. */ }
      toast('旧版素材可整理为原文件关联',{action:'storage',label:'存储管理',icon:'folder'},12000);
    },
    handle(action, target) {
      if (action === 'storage-more') { more(target.closest('.storage-details')); return true; }
      if (action === 'storage') { open(); return true; }
      if (action !== 'relink-source' && !action.startsWith('storage-')) return false;
      void execute(action === 'relink-source' ? 'relink' : action.slice(8),target.dataset.id).catch(showError);
      return true;
    }
  };
}
