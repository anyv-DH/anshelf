/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
export function mountAgentAccess({ document, api, closeDialog, icon }) {
  const dialog = document.querySelector('#dialog');
  const content = document.querySelector('#dialog-content');

  function render(panel, state) {
    const { enabled, importDirectory, promptPreview } = state;
    const find = selector => panel.querySelector(selector);
    find('[data-agent-state]').textContent = enabled ? '接口已开启' : '接口未开启';
    find('[data-agent-local]').hidden = !state.localCommands;
    find('[data-agent-directory]').textContent = importDirectory || '未选取。搜索和整理素材仍可用。';
    find('textarea').value = promptPreview || '请连接我电脑上的「安安素材管理器」，读取可用工具。等我提出具体要求后再搜索、整理或导入素材。\n\n点击下方按钮，自动填入本机地址、连接密钥与连接方法，然后把复制的提示词发给 Agent。';
    find('[data-action="agent-copy"]').textContent = enabled ? '复制提示词给 Agent' : '开启并复制提示词';
    find('[data-action="agent-pick"]').hidden = !enabled;
    find('[data-action="agent-clear"]').hidden = !importDirectory;
    find('[data-action="agent-stop"]').hidden = !enabled;
  }

  async function request(action) {
    const panel = content.querySelector('[data-agent-panel]');
    if (!panel || panel.getAttribute('aria-busy') === 'true') return;
    const controls = [...panel.querySelectorAll('button[data-action^="agent-"]')];
    const message = panel.querySelector('[data-agent-message]');
    panel.setAttribute('aria-busy', 'true');
    controls.forEach(button => { button.disabled = true; });
    message.textContent = '';
    try {
      const state = await api.agentAccess(action);
      if (!panel.isConnected || !dialog.open) return;
      render(panel, state);
      if (action === 'copy') message.textContent = '已复制。粘贴到 Agent 聊天框发送即可。';
      if (action === 'stop') message.textContent = '已断开 Agent，此前复制的提示词已失效。';
    } catch (error) {
      if (panel.isConnected) message.textContent = String(error.message || error);
    } finally {
      panel.removeAttribute('aria-busy');
      controls.forEach(button => { button.disabled = false; });
    }
  }

  return {
    handle(action) {
      if (action === 'agent-access') {
        closeDialog();
        content.innerHTML = `<section data-agent-panel class="agent-panel"><div class="dialog-heading"><div><div class="eyebrow">本机连接</div><h2 id="dialog-title">Agent 接口</h2></div><button class="icon-button" data-action="close-dialog" aria-label="关闭">${icon('close', 18)}</button></div>
          <p class="dialog-copy" data-agent-local hidden>装在这台 Windows 电脑上的 Agent 可直接调用素材管理器，搜索、定位、改名、归类或导入，无需开启下方接口。</p>
          <p class="dialog-copy">需要用 MCP 地址连接的客户端，可使用下方的临时授权提示词。</p>
          <p class="agent-state" data-agent-state>接口未开启</p>
          <label class="agent-prompt-label" for="agent-prompt">给 Agent 的提示词</label><textarea id="agent-prompt" rows="5" readonly></textarea>
          <div class="agent-directory"><strong>导入文件夹</strong><p data-agent-directory>未选取。搜索和整理素材仍可用。</p><div class="agent-actions"><button class="text-button" data-action="agent-pick" hidden>选取导入文件夹</button><button class="text-button" data-action="agent-clear" hidden>取消授权</button></div></div>
          <p class="agent-help">提示词含临时密钥，只发给你信任的 Agent。断开连接或退出后，下次需要重新复制。</p>
          <p data-agent-message role="status"></p><div class="dialog-actions agent-actions"><button class="button secondary" data-action="agent-stop" hidden>断开 Agent</button><button class="button primary" data-action="agent-copy">开启并复制提示词</button></div></section>`;
        dialog.showModal();
        void request('status');
        return true;
      }
      if (!['agent-copy', 'agent-stop', 'agent-pick', 'agent-clear'].includes(action)) return false;
      void request(action.slice(6));
      return true;
    },
  };
}
