import { nodeWithText } from './formats.js';

const byId = id => document.getElementById(id);
const route = (action, values) => '/catalog/' + action + '?' + new URLSearchParams(values);

export function onlineCatalog(bridge, { openBook, lookup, refreshLibrary, toast }) {
    const dialog = byId('catalog');
    const types = Array.from(dialog.querySelectorAll('[data-catalog-type]'));
    const list = byId('catalog-list');
    const more = byId('catalog-more');
    const status = byId('catalog-status');
    const group = byId('catalog-group');
    const keyword = byId('catalog-keyword');
    let type = 'manga';
    let searchTerm = '';
    let work = null;
    let results = [];
    let chapters = [];
    let resultNext = -1;
    let chapterNext = -1;
    let request;
    let download;
    let downloadId = 0;

    function message(text) { status.textContent = text; }

    async function load(action, values, waiting, done) {
        request?.abort();
        const current = new AbortController();
        request = current;
        message(waiting);
        more.disabled = true;
        try {
            const response = await fetch(route(action, { type, ...values }), { signal:current.signal, cache:'no-store' });
            if (!response.ok) throw new Error('书源请求失败，请检查网络后重试。');
            const data = await response.json();
            if (current.signal.aborted) {
                if (data.online) bridge?.closeCatalog?.(data.online);
                return;
            }
            if (data.error) throw new Error(data.error);
            done(data);
        } catch (error) {
            if (!current.signal.aborted) message(error.message);
        } finally {
            if (request === current) {
                request = null;
                more.disabled = false;
            }
        }
    }

    function button(text, action, style = 'quiet') {
        const node = nodeWithText('button', text);
        node.type = 'button';
        node.className = style;
        node.onclick = action;
        return node;
    }

    function showResults() {
        byId('catalog-search-view').hidden = false;
        byId('catalog-work').hidden = true;
        byId('catalog-back').hidden = true;
        byId('catalog-title').textContent = '在线书源';
        list.replaceChildren();
        for (const item of results) {
            const row = document.createElement('li');
            const entry = button('', () => openWork(item), 'catalog-entry');
            const cover = document.createElement('span');
            cover.className = 'catalog-cover';
            if (item.cover) {
                const image = new Image();
                image.alt = '';
                image.loading = 'lazy';
                image.src = route('cover', { url:item.cover });
                image.onerror = () => image.remove();
                cover.append(image);
            }
            const details = document.createElement('span');
            details.className = 'catalog-entry-text';
            details.append(nodeWithText('strong', item.name), nodeWithText('small', item.author || (type === 'manga' ? '漫画' : '轻小说')));
            entry.append(cover, details, nodeWithText('span', '›'));
            row.append(entry);
            list.append(row);
        }
        more.hidden = resultNext < 0;
        message(results.length ? '' : searchTerm ? '没有搜到相关作品。' : '搜索拷贝书源的漫画和轻小说。');
    }

    function search(offset = 0) {
        if (offset === 0) {
            searchTerm = keyword.value.trim();
            results = [];
            resultNext = -1;
        }
        showResults();
        if (!searchTerm) return;
        load('search', { q:searchTerm, offset }, '正在搜索…', data => {
            results.push(...data.items);
            resultNext = data.next;
            showResults();
        });
    }

    function openWork(item) {
        work = item;
        chapters = [];
        chapterNext = -1;
        byId('catalog-search-view').hidden = true;
        byId('catalog-work').hidden = false;
        byId('catalog-back').hidden = false;
        byId('catalog-title').textContent = type === 'manga' ? '漫画目录' : '轻小说目录';
        byId('catalog-work-title').textContent = item.name;
        byId('catalog-summary').textContent = '';
        byId('catalog-group-label').hidden = true;
        list.replaceChildren();
        more.hidden = true;
        load('detail', { work:item.id }, '正在加载作品…', data => {
            item.name = data.name;
            byId('catalog-work-title').textContent = data.name;
            byId('catalog-summary').textContent = data.summary;
            group.replaceChildren(...data.groups.map(item => new Option(item.name, item.id)));
            byId('catalog-group-label').hidden = data.groups.length < 2;
            loadChapters();
        });
    }

    function renderChapters() {
        list.replaceChildren();
        for (const item of chapters) {
            const row = document.createElement('li');
            row.className = 'catalog-chapter';
            const saved = lookup(item.bookId);
            row.append(nodeWithText('strong', item.name));
            if (saved) row.append(button('离线阅读', () => read(saved), 'secondary'));
            else if (item.locked) row.append(nodeWithText('small', '需书源授权'));
            else {
                row.append(button('在线阅读', () => openChapter(item), 'secondary'));
                const action = button('下载', () => downloadChapter(item));
                action.disabled = Boolean(download);
                row.append(action);
            }
            list.append(row);
        }
        more.hidden = chapterNext < 0;
    }

    function loadChapters(offset = 0) {
        if (offset === 0) {
            chapters = [];
            chapterNext = -1;
            renderChapters();
        }
        load('chapters', { work:work.id, group:group.value, offset }, '正在加载目录…', data => {
            chapters.push(...data.items);
            chapterNext = data.next;
            renderChapters();
            message(chapters.length ? '' : '这个分组没有可用内容。');
        });
    }

    function read(book) {
        dialog.close();
        openBook({ ...book, fromCatalog:true });
    }

    function openChapter(item) {
        load('preview', { work:work.id, chapter:item.id, title:work.name, name:item.name }, '正在打开…', read);
    }

    function downloadChapter(item) {
        if (download) return;
        download = { id:++downloadId, name:item.name };
        byId('catalog-download').hidden = false;
        byId('catalog-cancel').disabled = false;
        byId('catalog-download-progress').removeAttribute('value');
        byId('catalog-download-status').textContent = '正在准备下载 ' + item.name;
        renderChapters();
        bridge.downloadCatalog(download.id, type, work.id, item.id, work.name, item.name);
    }

    window.paperCatalogDownload = event => {
        if (event.id !== download?.id) return;
        if (event.running) {
            const progress = byId('catalog-download-progress');
            progress.max = Math.max(1, event.total);
            progress.value = event.done;
            byId('catalog-download-status').textContent = download.name + ' · ' + event.done + ' / ' + event.total;
            return;
        }
        download = null;
        byId('catalog-download').hidden = true;
        if (event.book) refreshLibrary();
        if (work) renderChapters();
        const text = event.book ? '下载完成，已加入书架。' : event.error || '下载没有完成。';
        if (dialog.open) message(text);
        else toast(text);
    };

    const launch = byId('open-catalog');
    launch.hidden = typeof bridge?.downloadCatalog !== 'function';
    const open = () => {
        if (!dialog.open) dialog.showModal();
        if (work) renderChapters();
        else showResults();
    };
    launch.onclick = open;
    byId('catalog-back').onclick = () => {
        request?.abort();
        work = null;
        showResults();
    };
    byId('catalog-cancel').onclick = event => {
        event.currentTarget.disabled = true;
        bridge.cancelCatalog();
    };
    dialog.addEventListener('close', () => request?.abort());
    byId('catalog-search').onsubmit = event => { event.preventDefault(); search(); };
    group.onchange = () => loadChapters();
    more.onclick = () => work ? loadChapters(chapterNext) : search(resultNext);
    for (const tab of types) tab.onclick = () => {
        if (type === tab.dataset.catalogType) return;
        type = tab.dataset.catalogType;
        for (const option of types) option.setAttribute('aria-pressed', String(option === tab));
        search();
    };
    return open;
}
