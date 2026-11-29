import { COMICS, NOVELS, bookTitle, extension, labelFormat, nodeWithText } from './formats.js';
import { Reader, convert } from './reader.js';
import { appearance, defaultColor, validColor } from './appearance.js';
import { connectOnline } from './online-view.js';

const element = id => document.getElementById(id);
const bridge = window.PaperAndroid;
const preview = new Map();
const standard = { theme:'day', palette:'ocean', customColor:defaultColor,
    layout:'horizontal', script:'original', font:21, leading:1.8, encoding:'auto', comic:'ltr' };
const PREFS = 'paper.preferences';
const LOCATIONS = 'paper.locations';
const ONLINE_SHELF = 'paper.onlineShelf';
const SAMPLE = { id:'sample-mobi', name:'雨夜书店.mobi', format:'mobi' };

function getStored(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
    catch { return fallback; }
}

let prefs = { ...standard, ...getStored(PREFS, {}) };
const locations = getStored(LOCATIONS, {});
const storedOnline = getStored(ONLINE_SHELF, []);
const onlineShelf = new Map((Array.isArray(storedOnline) ? storedOnline : [])
    .filter(book => book && /^wenku8-[1-9]\d{0,8}$/.test(book.id)).map(book => [book.id, book]));
let localItems = [];
let homePanel = 'shelf';
let category = 'all';
let active = null;
let toastTimer;
let saveTimer;
let pendingRemoval;

function saveLocations() {
    clearTimeout(saveTimer);
    localStorage.setItem(LOCATIONS, JSON.stringify(locations));
}
window.addEventListener('pagehide', saveLocations);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveLocations(); });

const reader = new Reader((book, position) => {
    const record = locations[book.id] ??= {};
    record.position = position;
    record.lastRead = Date.now();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveLocations, 150);
});

function toast(text) {
    clearTimeout(toastTimer);
    const node = element('toast');
    node.textContent = text;
    node.hidden = false;
    toastTimer = setTimeout(() => { node.hidden = true; }, 3400);
}

function refreshLocalLibrary() {
    if (bridge) {
        try { localItems = JSON.parse(bridge.books()); }
        catch { localItems = []; }
    } else {
        localItems = [...preview.values()].map(value => value.item);
    }
}

function storeOnlineShelf() {
    localStorage.setItem(ONLINE_SHELF, JSON.stringify([...onlineShelf.values()]));
}

function sizeLabel(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function visibleItems(items) {
    const term = element('search').value.trim().toLocaleLowerCase();
    return items.filter(item => {
        const content = NOVELS.has(item.format) ? 'novel' : 'comic';
        return (category === 'all' || category === content) && bookTitle(item).toLocaleLowerCase().includes(term);
    }).sort((a,b) => (locations[b.id]?.lastRead || b.added) - (locations[a.id]?.lastRead || a.added));
}

function displayShelf() {
    const items = [...localItems, ...onlineShelf.values()];
    element('shelf-count').textContent = items.length + ' 本藏书';
    const books = visibleItems(items);
    const list = element('books');
    list.replaceChildren();
    for (const item of books) {
        const row = document.createElement('li');
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'book-row';
        const title = bookTitle(item);
        const cover = nodeWithText('span', labelFormat(item));
        cover.className = 'book-cover' + (NOVELS.has(item.format) ? '' : ' comic');
        cover.setAttribute('aria-hidden', 'true');
        const text = document.createElement('span');
        text.className = 'book-copy';
        const position = locations[item.id]?.position;
        text.append(nodeWithText('strong', title), nodeWithText('small', [
            labelFormat(item), item.format === 'online' ? item.author : sizeLabel(item.size),
            position && (NOVELS.has(item.format) ? '读到第 ' + (position.index + 1) + ' 节' : '读到第 ' + (position.index + 1) + ' 页'),
        ].filter(Boolean).join(' · ')));
        open.append(cover, text);
        open.addEventListener('click', () => openBook(item));
        const more = nodeWithText('button', '⋯');
        more.type = 'button';
        more.className = 'quiet book-more';
        more.setAttribute('aria-label', '移除《' + title + '》');
        more.addEventListener('click', () => {
            pendingRemoval = item;
            element('remove-name').textContent = '《' + title + '》';
            element('remove-tip').textContent = item.format === 'online'
                ? '将从纸间书架移除这本在线书及其阅读记录。' : '手机中的原文件会保留。';
            element('remove-book').returnValue = '';
            element('remove-book').showModal();
        });
        row.append(open, more);
        list.append(row);
    }
    element('empty').hidden = books.length !== 0;
    element('empty-title').textContent = items.length ? '没有匹配的书籍' : '书架空着';
    element('empty-description').textContent = items.length ? '换个书名或查看全部藏书。' : '导入手机里的小说或漫画，随时离线阅读。';
    element('sample-book').hidden = items.length !== 0;
}

async function getSource(item) {
    if (preview.has(item.id)) return preview.get(item.id).file;
    const url = item.id === SAMPLE.id ? './sample.mobi' : '/book/' + item.id + '/content';
    const response = await fetch(url);
    if (!response.ok) throw new Error('书籍文件丢失，请重新导入。');
    return new File([await response.blob()], item.name);
}

function openBook(item, chapterIndex) {
    active = item;
    element('library').hidden = true;
    element('reader').hidden = false;
    applyAppearance();
    const position = Number.isInteger(chapterIndex) ? { index:chapterIndex, ratio:0 } : locations[item.id]?.position;
    reader.open(item, () => getSource(item), prefs, position);
}

function backToShelf() {
    if (!active) return false;
    saveLocations();
    reader.close();
    active = null;
    element('reader').hidden = true;
    element('library').hidden = false;
    applyAppearance();
    displayShelf();
    return true;
}

function back() {
    const dialog = document.querySelector('dialog[open]');
    if (dialog) {
        dialog.close();
        return true;
    }
    if (backToShelf()) return true;
    if (homePanel === 'online') {
        if (!online.dismissDetail()) showHome('shelf');
        return true;
    }
    return false;
}
window.paperBack = back;

function applyAppearance() {
    const { background, dark } = appearance(prefs, Boolean(active));
    bridge?.applyTheme?.(background, dark);
}

function applySettings() {
    const root = document.documentElement;
    root.style.setProperty('--reading-size', prefs.font + 'px');
    root.style.setProperty('--leading', prefs.leading);
    applyAppearance();
    const isNovel = active && NOVELS.has(active.format);
    for (const group of document.querySelectorAll('#settings fieldset[data-for]')) {
        group.hidden = !active ? group.dataset.for === 'comic' || group.id === 'encoding-setting'
            : group.dataset.for !== (isNovel ? 'novel' : 'comic');
        if (group.id === 'encoding-setting') group.hidden = active?.format !== 'txt';
    }
    for (const choice of document.querySelectorAll('[data-setting]')) {
        choice.setAttribute('aria-pressed', String(prefs[choice.dataset.setting] === choice.dataset.value));
    }
    const custom = element('custom-color');
    custom.value = validColor(prefs.customColor) ? prefs.customColor : defaultColor;
    custom.parentElement.toggleAttribute('data-selected', prefs.palette === 'custom');
    element('font-size').value = prefs.font;
    element('font-size').nextElementSibling.textContent = prefs.font;
    element('line-spacing').value = prefs.leading;
    element('line-spacing').nextElementSibling.textContent = prefs.leading.toFixed(1);
}

function showHome(panel) {
    homePanel = panel;
    element('local-library').hidden = panel !== 'shelf';
    element('online-library').hidden = panel !== 'online';
    element('home-panels').scrollTop = 0;
    for (const button of document.querySelectorAll('[data-home]')) {
        if (button.dataset.home === panel) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
    }
}

const online = connectOnline({
    open:openBook,
    has:id => onlineShelf.has(id),
    save:item => {
        if (onlineShelf.has(item.id)) return;
        onlineShelf.set(item.id, item);
        storeOnlineShelf();
        displayShelf();
        toast('已加入书架');
    },
});

function updateSetting(key, value) {
    prefs = { ...prefs, [key]:value };
    localStorage.setItem(PREFS, JSON.stringify(prefs));
    applySettings();
    reader.settings(prefs);
}

function openSettings() {
    applySettings();
    element('settings').showModal();
}

function contents() {
    if (!reader.count) return;
    const novel = reader.isNovel;
    const list = element('contents-list');
    list.replaceChildren();
    element('contents-title').textContent = novel ? '目录' : '跳页';
    element('jump-form').hidden = novel;
    if (novel) {
        for (const item of reader.toc) {
            const button = nodeWithText('button', convert(item.label, prefs.script));
            button.type = 'button';
            button.setAttribute('aria-current', String(item.index === reader.index));
            button.style.paddingInlineStart = (10 + Math.min(item.level || 0, 5) * 11) + 'px';
            button.addEventListener('click', () => {
                element('contents').close();
                reader.show(item.index, 0, item);
            });
            list.append(button);
        }
    } else {
        const jump = element('jump-page');
        jump.max = reader.count;
        jump.value = reader.index + 1;
    }
    const bookmarks = element('bookmarks-list');
    bookmarks.replaceChildren();
    const stored = locations[active.id]?.bookmarks ?? [];
    element('bookmarks-heading').hidden = stored.length === 0;
    for (const bookmark of stored) {
        const button = nodeWithText('button', novel
            ? convert(bookmark.chapter, prefs.script) + ' · ' + Math.floor(bookmark.ratio * 100) + '%'
            : '第 ' + (bookmark.index + 1) + ' 页');
        button.type = 'button';
        button.addEventListener('click', () => {
            element('contents').close();
            reader.show(bookmark.index, bookmark.ratio);
        });
        bookmarks.append(button);
    }
    element('contents').showModal();
}

function addBookmark() {
    if (!active || !reader.count) return;
    const record = locations[active.id] ??= {};
    const bookmarks = record.bookmarks ??= [];
    const position = reader.position();
    if (bookmarks.some(item => item.index === position.index && Math.abs(item.ratio - position.ratio) < .02)) {
        toast('这里已经留有书签');
        return;
    }
    bookmarks.unshift({ ...position, chapter:reader.chapterName });
    if (bookmarks.length > 100) bookmarks.pop();
    saveLocations();
    toast('已添加书签');
}

window.paperImportStarted = () => {
    const status = element('import-status');
    status.textContent = '正在将所选文件复制到本机书库…';
    status.hidden = false;
};

window.paperImportFinished = (imported, problems) => {
    refreshLocalLibrary();
    displayShelf();
    const status = element('import-status');
    status.textContent = imported.length ? '已导入 ' + imported.length + ' 项。' : '';
    if (problems.length) status.textContent += problems[0] + (problems.length > 1 ? ' 等 ' + problems.length + ' 项。' : '');
    status.hidden = !status.textContent;
};

element('import-files').onclick = () => bridge ? bridge.selectFiles() : element('browser-files').click();
element('import-folder').onclick = () => bridge ? bridge.selectFolder() : toast('图片目录导入可在 Android 版使用');
element('browser-files').onchange = event => {
    const imported = [];
    const failures = [];
    for (const file of event.target.files) {
        const format = extension(file.name);
        if (format === 'online' || (!NOVELS.has(format) && !COMICS.has(format))) {
            failures.push('无法识别 ' + file.name);
            continue;
        }
        const item = { id:crypto.randomUUID(), name:file.name, format, size:file.size, added:Date.now() };
        preview.set(item.id, { item, file });
        imported.push(item);
    }
    window.paperImportFinished(imported, failures);
    event.target.value = '';
};
element('remove-book').addEventListener('close', event => {
    const item = pendingRemoval;
    pendingRemoval = null;
    if (event.target.returnValue !== 'remove' || !item) return;
    const removed = item.format === 'online' ? onlineShelf.delete(item.id)
        : bridge ? bridge.deleteBook(item.id) : preview.delete(item.id);
    if (!removed) return toast('移除失败');
    delete locations[item.id];
    if (item.format === 'online') {
        storeOnlineShelf();
        online.updateSaved();
    } else refreshLocalLibrary();
    saveLocations();
    displayShelf();
});
element('search').oninput = displayShelf;
for (const tab of document.querySelectorAll('[data-category]')) tab.onclick = () => {
    category = tab.dataset.category;
    for (const item of document.querySelectorAll('[data-category]')) item.setAttribute('aria-pressed', String(item === tab));
    displayShelf();
};
for (const button of document.querySelectorAll('[data-home]')) {
    button.onclick = () => showHome(button.dataset.home);
}
element('sample-book').onclick = () => openBook(SAMPLE);
element('back').onclick = backToShelf;
element('reader-settings').onclick = openSettings;
element('library-settings').onclick = openSettings;
element('previous').onclick = () => reader.step(-1);
element('next').onclick = () => reader.step(1);
element('toc').onclick = contents;
element('bookmark').onclick = addBookmark;
element('jump-form').onsubmit = event => {
    event.preventDefault();
    element('contents').close();
    reader.show(Number(element('jump-page').value) - 1);
};
for (const button of document.querySelectorAll('[data-close]')) {
    button.onclick = () => element(button.dataset.close).close();
}
for (const choice of document.querySelectorAll('[data-setting]')) {
    choice.onclick = () => updateSetting(choice.dataset.setting, choice.dataset.value);
}
element('custom-color').onchange = event => {
    if (!validColor(event.target.value)) return;
    prefs = { ...prefs, customColor:event.target.value };
    updateSetting('palette', 'custom');
};
for (const [id, name] of [['font-size','font'],['line-spacing','leading']]) {
    const slider = element(id);
    slider.oninput = () => { slider.nextElementSibling.textContent = slider.value; };
    slider.onchange = () => updateSetting(name, Number(slider.value));
}
document.addEventListener('keydown', event => {
    if (!active || document.querySelector('dialog[open]') || event.target.matches('input')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const forward = reader.isReversed ? 'ArrowLeft' : 'ArrowRight';
        reader.step(event.key === forward ? 1 : -1);
        event.preventDefault();
    }
});

applySettings();
refreshLocalLibrary();
displayShelf();
