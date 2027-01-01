/* Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE. */
(function () {
    'use strict';
    function el(id) { return document.getElementById(id); }
    var api = window.__adobe_cep__, queue, script, rootURI;
    var query = el('audio-query'), refresh = el('audio-refresh'), results = el('audio-results'), message = el('audio-message');
    var layout = el('audio-layout'), receiver = window.anshelfReceiver;
    var frequent = el('audio-frequent'), frequentOnly = false, useHistory = new Map();
    var historyKey = 'anshelf.audio.frequent.v1', historyLimit = 300;
    var durations = new Map(), lengthLabels = new Map(), cancelDurationReads = null;
    var frameRate = null, frameRateTimer = 0, contextTimer = 0;
    var count = el('audio-count'), pageLabel = el('audio-page'), prev = el('audio-prev'), next = el('audio-next');
    var categoryToggle = el('audio-category-toggle'), categoryList = el('audio-category-list'), categoryLabel = el('audio-category-label');
    var player = el('audio-preview'), transport = el('audio-transport'), trackLabel = el('audio-track'), time = el('audio-time');
    var playerToggle = el('audio-play-toggle'), seek = el('audio-seek');
    var records = [], matches = [], page = 0, pageSize = 40, inserting = false, cancelInsert = null;
    var categories = new Map(), children = new Map(), expanded = new Set(), selectedCategory = 'all';
    var activeTrack = null, activeSource = null, playbackGeneration = 0, playbackCheck = null;

    function restoreHistory() {
        try {
            var raw = localStorage.getItem(historyKey);
            var rows = raw && raw.length <= 65536 ? JSON.parse(raw) : [];
            if (!Array.isArray(rows)) return;
            rows.slice(0, historyLimit).forEach(function (row) {
                if (Array.isArray(row) && typeof row[0] === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(row[0]) &&
                        Number.isSafeInteger(row[1]) && row[1] > 0 && Number.isSafeInteger(row[2]) && row[2] >= 0) {
                    useHistory.set(row[0], [row[1], row[2]]);
                }
            });
        } catch (error) { /* The list remains usable if preferences are unavailable. */ }
    }
    function compareUses(a, b) { return b[0] - a[0] || b[1] - a[1]; }
    function rememberUse(id) {
        var previous = useHistory.get(id);
        useHistory.set(id, [previous ? Math.min(previous[0] + 1, Number.MAX_SAFE_INTEGER) : 1, Date.now()]);
        if (useHistory.size > historyLimit) {
            var oldest = Array.from(useHistory.keys()).sort(function (a, b) { return useHistory.get(a)[1] - useHistory.get(b)[1]; })[0];
            useHistory.delete(oldest);
        }
        try {
            localStorage.setItem(historyKey, JSON.stringify(Array.from(useHistory, function (entry) { return [entry[0], entry[1][0], entry[1][1]]; })));
        } catch (error) {}
    }
    function updateLength(id) {
        var label = lengthLabels.get(id);
        if (!label) return;
        var seconds = durations.get(id), text;
        if (seconds === undefined) text = '读取时长…';
        else if (seconds === null) text = '时长未知';
        else {
            text = (seconds < 0.01 ? '<0.01' : String(Number(seconds.toFixed(2)))) + ' 秒';
            if (frameRate !== null) {
                var frames = seconds * frameRate;
                text += ' · ' + Math.max(1, Math.ceil(frames - Math.max(1, frames) * Number.EPSILON * 4)) + ' 帧';
            }
        }
        label.textContent = text;
        label.title = text + (seconds && frameRate !== null ? '（按当前文档 ' + frameRate + ' fps 向上取整）' : '');
    }
    function setFrameRate(value) {
        var rate = typeof value === 'string' && value.trim() ? Number(value) : NaN;
        var next = Number.isFinite(rate) && rate > 0 ? rate : null;
        if (next === frameRate) return;
        frameRate = next; lengthLabels.forEach(function (_label, id) { updateLength(id); });
    }
    function refreshContext() {
        if (document.hidden || inserting || frameRateTimer || (receiver && receiver.isBusy())) return;
        var pending = true;
        function finish(value) {
            if (!pending) return;
            pending = false;
            clearTimeout(frameRateTimer); frameRateTimer = 0;
            setFrameRate(value);
        }
        frameRateTimer = setTimeout(function () { finish(null); }, 4000);
        try {
            api.evalScript('(function(){try{var d=fl.getDocumentDOM();return d?String(d.frameRate):"null";}catch(e){return "null";}})();', finish);
        } catch (error) { finish(null); }
    }
    function stopDurationReads() {
        if (cancelDurationReads) { cancelDurationReads(); cancelDurationReads = null; }
    }
    async function readVisibleDurations() {
        stopDurationReads();
        if (document.hidden) return;
        var pending = Array.from(lengthLabels.keys()).filter(function (id) { return !durations.has(id); });
        if (!pending.length) return;
        var readers = new Set(), controller = new AbortController(), urls;
        cancelDurationReads = function () {
            controller.abort();
            readers.forEach(function (cancel) { cancel(); }); readers.clear();
        };
        try { urls = await queue.audioMetadataUrls(pending, controller.signal); } catch (error) { urls = new Map(); }
        if (controller.signal.aborted) return;
        function next() {
            while (pending.length) {
                var id = pending.shift(), source = urls.get(id);
                if (source) { read(id, source); return; }
                durations.set(id, null); updateLength(id);
            }
        }
        function read(id, source) {
            var media = new Audio(), timeout;
            function cancel() {
                clearTimeout(timeout); media.onloadedmetadata = media.onerror = null;
                media.removeAttribute('src'); media.load();
            }
            function complete(value) {
                if (!readers.delete(cancel)) return;
                cancel();
                durations.set(id, Number.isFinite(value) && value > 0 ? value : null);
                updateLength(id); next();
            }
            readers.add(cancel);
            media.preload = 'metadata';
            media.onloadedmetadata = function () { complete(media.duration); };
            media.onerror = function () { complete(null); };
            timeout = setTimeout(function () { complete(null); }, 4000);
            media.src = source;
        }
        for (var i = 0; i < 3; i++) next();
    }
    function setLayout(double) {
        results.dataset.layout = double ? 'double' : 'single';
        layout.setAttribute('aria-pressed', String(double));
        layout.textContent = double ? '双排' : '单排';
    }
    function setMessage(text, error) {
        message.textContent = text;
        message.setAttribute('data-error', error ? 'true' : 'false');
    }
    function categoryName(id) {
        return id === 'all' ? '全部音频' : id === 'uncategorized' ? '未分类' : categories.get(id).name;
    }
    function setCategoryList(open, focus) {
        categoryList.hidden = !open;
        categoryToggle.setAttribute('aria-expanded', String(open));
        if (open) renderCategories();
        if (focus) categoryToggle.focus();
    }
    function buildCategories(list) {
        categories = new Map(list.map(function (entry) { return [entry.id, entry]; }));
        children = new Map();
        list.forEach(function (category) {
            var parent = categories.has(category.parentId) ? category.parentId : null;
            if (!children.has(parent)) children.set(parent, []);
            children.get(parent).push(category);
        });
        if (selectedCategory !== 'all' && selectedCategory !== 'uncategorized' && !categories.has(selectedCategory)) selectedCategory = 'all';
        expanded.forEach(function (id) { if (!categories.has(id)) expanded.delete(id); });
    }
    function renderCategories() {
        categoryLabel.textContent = '分类：' + categoryName(selectedCategory);
        categoryToggle.title = categoryLabel.textContent;
        if (categoryList.hidden) return;
        categoryList.textContent = '';
        function row(id, parent, hasChildren) {
            var line = document.createElement('div'), choose = document.createElement('button');
            line.className = 'audio-category-row';
            if (hasChildren) {
                var disclosure = document.createElement('button'), open = expanded.has(id);
                disclosure.type = 'button'; disclosure.className = 'audio-category-disclosure'; disclosure.textContent = open ? '▾' : '▸';
                disclosure.setAttribute('data-toggle-category', id); disclosure.setAttribute('aria-expanded', String(open));
                disclosure.setAttribute('aria-label', (open ? '折叠 ' : '展开 ') + categoryName(id));
                disclosure.addEventListener('click', function (event) {
                    event.stopPropagation();
                    if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
                    renderCategories();
                    var target = categoryList.querySelector('[data-toggle-category="' + id + '"]');
                    if (target) target.focus();
                });
                line.appendChild(disclosure);
            } else {
                var spacer = document.createElement('span'); spacer.className = 'audio-category-spacer'; line.appendChild(spacer);
            }
            choose.type = 'button'; choose.className = 'audio-category-choice'; choose.textContent = categoryName(id); choose.title = choose.textContent;
            choose.setAttribute('data-category-id', id); choose.setAttribute('aria-pressed', String(selectedCategory === id));
            choose.addEventListener('click', function () {
                selectedCategory = id; setCategoryList(false, true); renderCategories(); filter(true);
            });
            line.appendChild(choose); parent.appendChild(line);
        }
        row('all', categoryList, false);
        row('uncategorized', categoryList, false);
        var stack = [{ parent: categoryList, list: children.get(null) || [] }];
        while (stack.length) {
            var branch = stack.pop();
            branch.list.forEach(function (category) {
                var nested = children.get(category.id) || [];
                row(category.id, branch.parent, nested.length > 0);
                if (nested.length && expanded.has(category.id)) {
                    var group = document.createElement('div'); group.className = 'audio-category-children';
                    branch.parent.appendChild(group); stack.push({ parent: group, list: nested });
                }
            });
        }
    }
    function belongs(audio) {
        if (selectedCategory === 'all') return true;
        if (selectedCategory === 'uncategorized') return !audio.categoryIds.length;
        var category = categories.get(selectedCategory);
        return category.systemKey === 'audio' ? !audio.isBgm : audio.ancestors.has(selectedCategory);
    }

    function formatTime(value) {
        if (!isFinite(value) || value < 0) return '—';
        var seconds = Math.floor(value % 60);
        return Math.floor(value / 60) + ':' + (seconds < 10 ? '0' : '') + seconds;
    }
    function playing() { return !!activeTrack && !player.paused && !player.ended; }
    function updateTime() {
        var ready = isFinite(player.duration) && player.duration > 0;
        seek.disabled = !ready; seek.max = ready ? player.duration : 0;
        seek.value = ready ? player.currentTime : 0;
        time.textContent = formatTime(player.currentTime) + ' / ' + formatTime(player.duration);
    }
    function updatePlayer() {
        var on = playing();
        transport.hidden = !activeTrack;
        trackLabel.textContent = activeTrack ? activeTrack.name : '';
        trackLabel.title = trackLabel.textContent;
        playerToggle.textContent = on ? 'Ⅱ' : '▶';
        playerToggle.setAttribute('aria-label', on ? '暂停当前试听' : '继续试听');
        Array.prototype.forEach.call(results.querySelectorAll('[data-listen-id]'), function (button) {
            var current = !!activeTrack && button.dataset.listenId === activeTrack.id, pause = current && on;
            button.textContent = pause ? 'Ⅱ 暂停' : '▶ 试听';
            button.setAttribute('aria-label', (pause ? '暂停 ' : '试听 ') + button.dataset.audioName);
            button.setAttribute('aria-pressed', String(pause));
            button.closest('li').classList.toggle('audio-row-active', current);
        });
        updateTime();
    }
    function stopPlayback() {
        cancelPlaybackCheck(); activeTrack = activeSource = null;
        player.pause(); player.removeAttribute('src'); player.load(); updatePlayer();
    }
    function cancelPlaybackCheck() {
        playbackGeneration++;
        if (playbackCheck) { playbackCheck.abort(); playbackCheck = null; }
    }
    function playbackFailed() {
        stopPlayback(); setMessage('无法试听此音频，请检查文件，或转成 WAV 后重试。', true);
    }
    async function listen(audio) {
        cancelPlaybackCheck();
        if (activeTrack && activeTrack.id === audio.id && playing()) {
            player.pause(); updatePlayer(); return;
        }
        var sameTrack = activeTrack && activeTrack.id === audio.id;
        if (!sameTrack) stopPlayback();
        var generation = playbackGeneration, source;
        playbackCheck = new AbortController();
        try {
            source = await queue.audioMediaUrl(audio.id, playbackCheck.signal);
            if (generation !== playbackGeneration) return;
            if (!/^file:\/\/\//i.test(source)) throw new Error('仅可试听本机素材库音频');
        } catch (error) {
            if (generation === playbackGeneration) {
                stopPlayback(); setMessage(String(error.message || error), true);
            }
            return;
        }
        playbackCheck = null;
        if (!sameTrack || source !== activeSource) {
            activeTrack = audio; player.src = activeSource = source;
        } else if (player.ended) player.currentTime = 0;
        setMessage('', false);
        try {
            var pending = player.play();
            if (pending && typeof pending.catch === 'function') pending.catch(function () {
                if (generation === playbackGeneration) playbackFailed();
            });
        } catch (error) { if (generation === playbackGeneration) playbackFailed(); }
        updatePlayer();
    }

    function updateInsertControls() {
        var pages = Math.ceil(matches.length / pageSize);
        prev.disabled = inserting || page === 0;
        next.disabled = inserting || page + 1 >= pages;
        refresh.disabled = inserting;
        Array.prototype.forEach.call(results.querySelectorAll('[data-insertable]'), function (button) {
            button.disabled = inserting || button.dataset.insertable !== 'true';
        });
    }
    function render() {
        var pages = Math.ceil(matches.length / pageSize);
        page = Math.max(0, Math.min(page, pages - 1));
        count.textContent = matches.length + ' 份音频';
        pageLabel.textContent = pages ? '第 ' + (page + 1) + ' / ' + pages + ' 页' : '';
        stopDurationReads(); lengthLabels.clear();
        results.textContent = '';
        if (!matches.length) {
            var empty = document.createElement('li'); empty.className = 'audio-empty';
            empty.textContent = frequentOnly && !useHistory.size ? '成功插入的音频会出现在这里。' : records.length ? '没有匹配的音频。试试其他关键词或分类。' : '素材库里还没有音频。'; results.appendChild(empty);
        }
        matches.slice(page * pageSize, (page + 1) * pageSize).forEach(function (audio) {
            var row = document.createElement('li'), detail = document.createElement('div'), actions = document.createElement('div');
            var label = document.createElement('strong'), length = document.createElement('small');
            var listenButton = document.createElement('button'), insertButton = document.createElement('button');
            detail.className = 'audio-row-detail'; actions.className = 'audio-row-actions';
            label.textContent = audio.name; label.title = audio.originalName || audio.name;
            lengthLabels.set(audio.id, length); updateLength(audio.id);
            detail.appendChild(label); detail.appendChild(length); row.appendChild(detail);
            listenButton.type = 'button'; listenButton.className = 'audio-listen';
            listenButton.dataset.listenId = audio.id; listenButton.dataset.audioName = audio.name;
            listenButton.addEventListener('click', function () { listen(audio); });
            insertButton.type = 'button'; insertButton.className = 'audio-insert'; insertButton.textContent = '插入';
            insertButton.dataset.insertable = String(audio.insertable);
            insertButton.title = audio.insertable ? '插入到所选图层的当前帧' : '请另存为 WAV 或 MP3 再插入';
            insertButton.setAttribute('aria-label', '插入 ' + audio.name + ' 到当前帧');
            insertButton.addEventListener('click', function () { insert(audio); });
            actions.appendChild(listenButton); actions.appendChild(insertButton); row.appendChild(actions); results.appendChild(row);
        });
        updateInsertControls(); updatePlayer(); readVisibleDurations();
    }
    function filter(reset) {
        var terms = query.value.toLowerCase().trim().split(/\s+/);
        matches = records.filter(function (audio) {
            return (!frequentOnly || useHistory.has(audio.id)) && belongs(audio) && terms.every(function (term) { return audio.searchText.indexOf(term) >= 0; });
        });
        if (frequentOnly) matches.sort(function (a, b) { return compareUses(useHistory.get(a.id), useHistory.get(b.id)); });
        if (reset) { page = 0; results.scrollTop = 0; }
        render();
    }
    function load(showNotice) {
        try {
            cancelPlaybackCheck();
            var catalog = queue.audioCatalog();
            durations.clear();
            buildCategories(catalog.categories);
            records = catalog.assets.map(function (audio) {
                var ancestors = new Set(), isBgm = false;
                audio.categoryIds.forEach(function (id) {
                    var node = categories.get(id);
                    while (node && !ancestors.has(node.id)) {
                        ancestors.add(node.id); if (node.systemKey === 'bgm') isBgm = true;
                        node = categories.get(node.parentId);
                    }
                });
                audio.ancestors = ancestors; audio.isBgm = isBgm;
                audio.searchText = [audio.name, audio.originalName].concat(audio.tags).join(' ').toLowerCase();
                return audio;
            });
            if (activeTrack) {
                var updatedTrack = records.find(function (audio) { return audio.id === activeTrack.id; });
                if (updatedTrack) activeTrack = updatedTrack; else stopPlayback();
            }
            setMessage(showNotice ? '已刷新本机素材库' : '', false);
            renderCategories(); filter(false);
        } catch (error) { setMessage('无法读取素材库：' + String(error.message || error), true); }
    }
    async function insert(audio) {
        if (inserting) return;
        var release = receiver && receiver.beginAudioInsert();
        if (!release) { setMessage('面板正在处理素材或尚未连接，请稍后再插入。', true); return; }
        cancelPlaybackCheck();
        if (playing()) { player.pause(); updatePlayer(); }
        inserting = true; setMessage('正在插入「' + audio.name + '」…', false); updateInsertControls();
        var request, trustedSourceURI, done = false, check, cancelRead;
        var controller = new AbortController();
        function clearCheck() { if (check) { try { check.dispose(); } catch (error) {} } }
        function finish(text, error) {
            if (done) return;
            done = true; clearTimeout(timer); inserting = false;
            cancelInsert = null; controller.abort();
            if (cancelRead) cancelRead();
            clearCheck(); release(); setMessage(text, error); updateInsertControls();
        }
        cancelInsert = function () { finish('', false); };
        var timer = setTimeout(function () { finish('未收到 AN 回执，请先查看时间轴以免重复插入。', true); }, 20000);
        try {
            var documentId = await new Promise(function (resolve) {
                api.evalScript('(function(){try{var d=fl.getDocumentDOM();return d?String(d.id):"null";}catch(e){return "null";}})();', resolve);
            });
            if (done) return;
            request = await queue.audioInsertRequest(audio.id, controller.signal);
            if (done) return;
            trustedSourceURI = request.trustedSourceURI;
            delete request.trustedSourceURI;
            if (trustedSourceURI) {
                if (!/^(0|[1-9][0-9]*)$/.test(documentId) || !Number.isSafeInteger(Number(documentId))) throw new Error('请先在 AN 中打开接收音频的文档');
                request.targetDocumentId = Number(documentId);
            }
        } catch (error) { finish(String(error.message || error), true); return; }
        try { check = queue.createAudioCheck(); request.audioCheck = check.id; } catch (error) {}
        function checkPrevious(receipt) {
            var media = new Audio();
            function unreadable() { finish('无法确认上一段音频已结束，请在所选图层选择或建立空白关键帧。', true); }
            cancelRead = function () {
                media.onloadedmetadata = media.onerror = null;
                media.removeAttribute('src'); media.load(); cancelRead = null;
            };
            try {
                media.preload = 'metadata';
                media.onloadedmetadata = function () {
                    if (done) return;
                    var seconds = media.duration;
                    if (!Number.isFinite(seconds) || seconds <= 0) { unreadable(); return; }
                    cancelRead();
                    request.previousAudio = { position: receipt.probePosition, seconds: seconds };
                    send();
                };
                media.onerror = unreadable;
                media.src = check.url(receipt.probeFormat);
            } catch (error) { unreadable(); }
        }
        async function send() {
            if (trustedSourceURI && request.previousAudio) {
                try {
                    var refreshed = await queue.audioInsertRequest(audio.id, controller.signal);
                    if (done) return;
                    if (refreshed.hash !== request.hash || refreshed.trustedSourceURI !== trustedSourceURI) throw new Error('原文件已变更，请重新插入');
                } catch (error) { finish(String(error.message || error), true); return; }
            }
            var trust = trustedSourceURI ? ',' + JSON.stringify(trustedSourceURI) : '';
            var code = 'fl.runScript(' + JSON.stringify(script) + ',"AnShelfInsertAudio",' + JSON.stringify(JSON.stringify(request)) + ',' + JSON.stringify(rootURI) + trust + ');';
            try {
                api.evalScript(code, function (response) {
                    if (done) { clearCheck(); return; }
                    var receipt;
                    try { receipt = JSON.parse(response); } catch (error) {}
                    if (!receipt || receipt.version !== 1) { finish('未收到有效的 AN 回执，请查看时间轴。', true); return; }
                    if (receipt.ok === true && receipt.frame > 0) {
                        rememberUse(audio.id);
                        finish('「' + audio.name + '」已作为数据流插入所选图层的第 ' + receipt.frame + ' 帧。', false);
                        if (frequentOnly) filter(false);
                    } else if (check && !request.previousAudio && typeof receipt.probePosition === 'string' && (receipt.probeFormat === 'wav' || receipt.probeFormat === 'mp3')) {
                        checkPrevious(receipt);
                    } else finish('插入失败：' + (receipt.error || '请确认 AN 文档和当前帧。'), true);
                });
            } catch (error) { finish('无法连接 AN：' + String(error.message || error), true); }
        }
        send();
    }

    try { setLayout(localStorage.getItem('anshelf.audio.layout') === 'double'); } catch (error) { setLayout(false); }
    layout.addEventListener('click', function () {
        var double = layout.getAttribute('aria-pressed') !== 'true';
        setLayout(double);
        try { localStorage.setItem('anshelf.audio.layout', double ? 'double' : 'single'); } catch (error) {}
    });

    try {
        if (!api || !api.evalScript || !api.getSystemPath) throw new Error('CEP 环境不可用');
        var nodeRequire = window.cep_node && window.cep_node.require ? window.cep_node.require : require;
        var path = nodeRequire('path'), appData = nodeRequire('process').env.APPDATA;
        if (!appData) throw new Error('无法定位 Windows AppData');
        var extension = decodeURI(api.getSystemPath('extension').replace(/^file:\/\//, ''));
        if (extension.charAt(0) === '/' && /^[A-Za-z]:/.test(extension.substring(1))) extension = extension.substring(1);
        var bridge = nodeRequire(path.join(extension, 'queue.cjs'));
        queue = new bridge.Queue(path.join(appData, 'AnShelf'), { resolveLocation: true });
        script = bridge.localURI(path.join(extension, 'insert-whole.jsfl')); rootURI = bridge.localURI(queue.root);
        query.addEventListener('input', function () { filter(true); });
        refresh.addEventListener('click', function () { load(true); refreshContext(); });
        restoreHistory();
        frequent.addEventListener('click', function () {
            frequentOnly = !frequentOnly;
            frequent.setAttribute('aria-pressed', String(frequentOnly));
            filter(true);
        });
        document.querySelector('form').addEventListener('submit', function (event) { event.preventDefault(); });
        categoryToggle.addEventListener('click', function () { setCategoryList(categoryList.hidden, false); });
        document.addEventListener('click', function (event) { if (!categoryList.hidden && !categoryToggle.parentNode.contains(event.target)) setCategoryList(false, false); });
        document.addEventListener('keydown', function (event) { if (event.key === 'Escape' && !categoryList.hidden) setCategoryList(false, true); });
        prev.addEventListener('click', function () { page--; results.scrollTop = 0; render(); });
        next.addEventListener('click', function () { page++; results.scrollTop = 0; render(); });
        ['play', 'pause', 'ended'].forEach(function (name) { player.addEventListener(name, updatePlayer); });
        ['timeupdate', 'loadedmetadata', 'durationchange'].forEach(function (name) { player.addEventListener(name, updateTime); });
        player.addEventListener('error', function () { if (activeTrack && player.error) playbackFailed(); });
        playerToggle.addEventListener('click', function () { if (activeTrack) listen(activeTrack); });
        el('audio-stop').addEventListener('click', stopPlayback);
        seek.addEventListener('input', function () { if (!seek.disabled) player.currentTime = Number(seek.value); });
        document.addEventListener('visibilitychange', function () {
            readVisibleDurations(); if (!document.hidden) refreshContext();
        });
        window.addEventListener('pagehide', function () {
            if (cancelInsert) cancelInsert();
            stopPlayback(); stopDurationReads(); clearInterval(contextTimer); clearTimeout(frameRateTimer);
        });
        window.addEventListener('focus', refreshContext);
        refreshContext(); contextTimer = setInterval(refreshContext, 1500);
        load(false); query.focus();
    } catch (error) {
        setMessage('无法打开音频搜索：' + String(error.message || error), true);
        query.disabled = refresh.disabled = categoryToggle.disabled = prev.disabled = next.disabled = true;
    }
}());
