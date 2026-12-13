import { nodeWithText } from './formats.js';

const byId = id => document.getElementById(id);
const pending = new Set(['queued', 'running', 'cancelling']);
const statusText = {
    queued:'排队中', running:'下载中', cancelling:'正在取消', completed:'已完成', failed:'失败', cancelled:'已取消',
};

function sizeLabel(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 ** 2).toFixed(1) + ' MB';
}

export function downloadPanel(bridge, callbacks) {
    const supported = typeof bridge?.queueCatalog === 'function';
    const panel = byId('downloads');
    const list = byId('download-list');
    const count = byId('downloads-count');
    const filters = panel.querySelectorAll('[data-download-filter]');
    let filter = 'all';
    let tasks = new Map();
    let timer;
    let lastSeen;

    function action(label, run, style = 'quiet') {
        const node = nodeWithText('button', label);
        node.type = 'button';
        node.className = style;
        node.onclick = run;
        return node;
    }

    function read(book) { callbacks.openBook({ ...book, fromCatalog:true }); }

    function updateProgress(row, task) {
        const progress = row.querySelector('progress');
        row.querySelector('p').textContent = task.error || statusText[task.state]
            + (progress && task.total ? ' · ' + task.done + ' / ' + task.total : '');
        if (progress && task.total) {
            progress.max = task.total;
            progress.value = task.done;
        }
    }

    function render() {
        if (panel.hidden) return;
        const rows = new Map(tasks);
        const books = callbacks.books().filter(book => book.source === 'copycopy');
        for (const book of books) {
            const task = rows.get(book.id);
            rows.set(book.id, { ...task, id:book.id, title:book.name.replace(/\.[^.]+$/, ''),
                size:book.size, state:'completed', type:book.format === 'txt' ? 'novel' : 'manga', book });
        }
        const active = Array.from(rows.values()).filter(task => pending.has(task.state)).length;
        const sum = books.reduce((bytes, book) => bytes + (Number(book.size) || 0), 0);
        byId('downloads-summary').textContent = active + ' 项进行中 · ' + books.length + ' 项已下载 · ' + sizeLabel(sum);
        list.replaceChildren();
        for (const task of Array.from(rows.values()).reverse()) {
            const isPending = pending.has(task.state);
            const completed = task.state === 'completed';
            if (filter === 'pending' && !isPending || filter === 'completed' && !completed
                    || filter === 'other' && (isPending || completed)) continue;
            const row = document.createElement('li');
            row.className = 'download-task';
            row.dataset.task = task.id;
            const details = document.createElement('div');
            const title = task.book ? task.title : task.title + ' · ' + task.name;
            details.append(nodeWithText('strong', title));
            details.append(document.createElement('p'));
            if (isPending) {
                const bar = document.createElement('progress');
                bar.setAttribute('aria-label', '下载进度');
                details.append(bar);
            }
            const actions = document.createElement('div');
            actions.className = 'download-task-actions';
            if (task.book) actions.append(action('离线阅读', () => read(task.book), 'secondary'), action('移除', () => callbacks.removeBook(task.book)));
            else if (isPending && task.state !== 'cancelling') actions.append(action('取消', () => change(task.id, 'cancel')));
            else if (!isPending) {
                if (!completed) actions.append(action('重试', () => change(task.id, 'retry'), 'secondary'));
                actions.append(action('清除记录', () => change(task.id, 'forget')));
            }
            row.append(details, actions);
            updateProgress(row, task);
            list.append(row);
        }
        if (!list.childElementCount) list.append(nodeWithText('li', '没有符合条件的下载任务。'));
    }

    function sync(forceRender = false) {
        clearTimeout(timer);
        if (!supported) return;
        let fresh;
        try { fresh = JSON.parse(bridge.catalogTasks()); }
        catch {
            if (forceRender) render();
            timer = setTimeout(sync, 3000);
            return;
        }
        const snapshot = new Map(fresh.map(task => [task.id, task]));
        const completed = fresh.filter(task => task.state === 'completed').map(task => task.id).join(',');
        if (lastSeen !== undefined && lastSeen !== completed) callbacks.refreshLibrary();
        lastSeen = completed;
        const states = map => Array.from(map.values(), task => task.id + ':' + task.state).join(',');
        const changed = states(tasks) !== states(snapshot);
        tasks = snapshot;
        const active = fresh.filter(task => pending.has(task.state)).length;
        count.hidden = !active;
        count.textContent = active > 99 ? '99+' : String(active);
        if (changed) callbacks.changed();
        if (changed || forceRender) render();
        else if (!panel.hidden) {
            // A progress tick must not detach a button between pointerdown and click.
            for (const row of list.querySelectorAll('.download-task')) {
                const task = tasks.get(row.dataset.task);
                if (task && pending.has(task.state)) updateProgress(row, task);
            }
        }
        if (active) timer = setTimeout(sync, 850);
    }

    function change(id, command) {
        if (!bridge.updateCatalogTask(id, command)) callbacks.toast('下载操作暂时无法保存。');
        sync();
    }

    for (const option of filters) option.onclick = () => {
        filter = option.dataset.downloadFilter;
        for (const peer of filters) peer.setAttribute('aria-pressed', String(peer === option));
        render();
    };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });

    return {
        supported,
        sync,
        task:id => tasks.get(id),
        enqueue(type, work, chapter) { return bridge.queueCatalog(type, work.id, chapter.id, work.name, chapter.name); },
        change,
        forget(id) {
            if (supported && tasks.has(id)) change(id, 'forget');
            else render();
        },
        open() { sync(true); },
    };
}
