import { COMICS, NOVELS, bookFormat, bookTitle, labelFormat, nodeWithText, openComic, openNovel } from './formats.js';
import { Reader, convert } from './reader.js';
import { appearance, defaultColor, validColor } from './appearance.js';
import { shelfCovers } from './shelf-covers.js';
import { inspectImage } from './image-budget.js';

const element = id => document.getElementById(id);
const bridge = window.PaperAndroid;
const covers = shelfCovers(element('library'), bridge, getSource);
const preview = new Map();
const standard = { theme:'day', palette:'ocean', customColor:defaultColor,
    layout:'horizontal', script:'original', font:21, leading:1.8, encoding:'auto', comic:'auto',
    mobiImport:'original', upscale:'anime4k' };
const PREFS = 'paper.preferences';
const LOCATIONS = 'paper.locations';
const LOCATION_LIMIT = 512 * 1024;
const SAMPLE = { id:'sample-mobi', name:'雨夜书店.mobi', format:'mobi' };

function getStored(key, fallback) {
    try {
        const native = JSON.parse(bridge?.restoreState?.(key) || 'null');
        if (native && typeof native === 'object' && !Array.isArray(native)) return native;
    } catch {
        // Older installs can restore their previous WebView storage.
    }
    try {
        const value = JSON.parse(localStorage.getItem(key));
        return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback;
    }
    catch { return fallback; }
}

function storeState(key, value) {
    let stored = false;
    try { stored = bridge?.storeState?.(key, value) === true; }
    catch (error) { console.warn('Android storage is unavailable', error); }
    try { localStorage.setItem(key, value); }
    catch (error) {
        if (!stored) console.warn('WebView storage is unavailable', error);
        return stored;
    }
    return true;
}

const savedPrefs = getStored(PREFS, {});
let prefs = { ...standard, ...savedPrefs, comicDirectionVersion:1 };
// Earlier versions saved their left-to-right default alongside unrelated settings.
if (!savedPrefs.comicDirectionVersion && prefs.comic === 'ltr') prefs.comic = 'auto';
const locations = getStored(LOCATIONS, {});
let localItems = [];
let category = 'all';
let active = null;
let toastTimer;
let saveTimer;
let lastSave = 0;
let searchTimer;
let pendingRemoval;
let externalOpen = 0;
let controlsTimer;
let tapTimer;

function showReaderControls() {
    element('reader').classList.remove('controls-hidden');
    scheduleControls();
}

function scheduleControls() {
    clearTimeout(controlsTimer);
    if (!active || reader.isNovel || document.querySelector('dialog[open]')) return;
    controlsTimer = setTimeout(() => {
        if (active && !document.querySelector('dialog[open]')) element('reader').classList.add('controls-hidden');
    }, 5000);
}

function saveLocations() {
    clearTimeout(saveTimer);
    lastSave = Date.now();
    const value = JSON.stringify(locations);
    if (value.length <= LOCATION_LIMIT) return storeState(LOCATIONS, value);
    let length = 2;
    const entries = [];
    for (const [id, record] of Object.entries(locations).sort((a,b) => {
        if (a[0] === active?.id) return -1;
        if (b[0] === active?.id) return 1;
        return (Number(Boolean(b[1].bookmarks?.length)) - Number(Boolean(a[1].bookmarks?.length)))
            || (b[1].lastRead || 0) - (a[1].lastRead || 0);
    })) {
        const entry = JSON.stringify(id) + ':' + JSON.stringify(record);
        if (length + entry.length + 1 > LOCATION_LIMIT) continue;
        entries.push(entry);
        length += entry.length + 1;
    }
    return storeState(LOCATIONS, '{' + entries.join(',') + '}');
}
window.addEventListener('pagehide', saveLocations);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveLocations(); });

const reader = new Reader((book, position, novel) => {
    const record = locations[book.id] || (locations[book.id] = {});
    const changedPage = record.position?.index !== position.index;
    record.position = position;
    record.novel = novel;
    record.lastRead = Date.now();
    if (changedPage || Date.now() - lastSave > 750) saveLocations();
    else {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(saveLocations, 150);
    }
}, () => {
    updateSetting('comic', reader.isReversed ? 'spread-rtl' : 'spread-ltr');
    toast('已合并相邻两页，可在设置中切换阅读模式');
}, () => {
    toast('当前设备暂不支持轻量超分，正在显示原图');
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

function sizeLabel(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

const isShelfNovel = item => locations[item.id]?.novel ?? NOVELS.has(item.format);

function visibleItems(items) {
    const term = element('search').value.trim().toLocaleLowerCase();
    return items.filter(item => {
        const content = isShelfNovel(item) ? 'novel' : 'comic';
        return (category === 'all' || category === content) && bookTitle(item).toLocaleLowerCase().includes(term);
    }).sort((a,b) => (locations[b.id]?.lastRead || b.added) - (locations[a.id]?.lastRead || a.added));
}

function displayShelf() {
    const items = localItems;
    element('shelf-count').textContent = items.length + ' 本藏书';
    const books = visibleItems(items);
    const list = element('books');
    covers.reset();
    const fragment = document.createDocumentFragment();
    for (const item of books) {
        const row = document.createElement('li');
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'book-row';
        const title = bookTitle(item);
        const cover = nodeWithText('span', Array.from(title.trim()).slice(0, 2).join('') || labelFormat(item));
        cover.className = 'book-cover' + (isShelfNovel(item) ? '' : ' comic');
        cover.setAttribute('aria-hidden', 'true');
        const text = document.createElement('span');
        text.className = 'book-copy';
        const position = locations[item.id]?.position;
        text.append(nodeWithText('strong', title), nodeWithText('small', item.damaged ? '书库文件损坏，可以移除后重新导入' : [
            labelFormat(item), sizeLabel(item.size),
            position && (isShelfNovel(item) ? '读到第 ' + (position.index + 1) + ' 节' : '读到第 ' + (position.index + 1) + ' 页'),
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
            element('remove-book').returnValue = '';
            element('remove-book').showModal();
        });
        row.append(open, more);
        fragment.append(row);
        if (!item.damaged) covers.observe(item, cover);
    }
    list.replaceChildren(fragment);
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

async function openBook(item) {
    if (item.damaged) return toast('书库文件损坏，请重新导入。');
    active = item;
    bridge?.setReading?.(true);
    element('library').hidden = true;
    element('reader').hidden = false;
    applyAppearance();
    element('reader').classList.remove('comic-reader', 'controls-hidden');
    await reader.open(item, () => getSource(item), prefs, locations[item.id]?.position);
    if (active !== item || !reader.engine) return;
    element('reader').classList.toggle('comic-reader', !reader.isNovel);
    showReaderControls();
}

function backToShelf() {
    if (!active) return false;
    saveLocations();
    reader.close();
    active = null;
    clearTimeout(controlsTimer);
    clearTimeout(tapTimer);
    element('reader').classList.remove('comic-reader', 'controls-hidden');
    bridge?.setReading?.(false);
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
    return backToShelf();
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
    const isNovel = active && reader.isNovel;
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

function updateSetting(key, value) {
    prefs = { ...prefs, [key]:value };
    applySettings();
    reader.settings(prefs);
    if (!storeState(PREFS, JSON.stringify(prefs))) toast('本次设置已生效，设备暂时无法保存。');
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
    const record = locations[active.id] || (locations[active.id] = {});
    const bookmarks = record.bookmarks || (record.bookmarks = []);
    const position = reader.position();
    if (bookmarks.some(item => item.index === position.index && Math.abs(item.ratio - position.ratio) < .02)) {
        toast('这里已经留有书签');
        return;
    }
    bookmarks.unshift({ ...position, chapter:reader.chapterName });
    if (bookmarks.length > 100) bookmarks.pop();
    toast(saveLocations() ? '已添加书签' : '书签已添加，设备暂时无法保存。');
}

window.paperImportStarted = () => {
    const status = element('import-status');
    status.textContent = '正在将所选文件复制到本机书库…';
    status.hidden = false;
};

async function confirmImport(book) {
    if (bridge && prefs.mobiImport === 'convert' && ['mobi', 'azw3'].includes(book.format)) {
        let engine;
        let converting = false;
        try {
            engine = await openNovel(book, () => getSource(book), prefs.encoding);
            if (engine.pages) {
                if (!bridge.beginConversion(book.id, engine.pages.length)) throw new Error('无法创建转换文件');
                converting = true;
                const extensions = { 'image/jpeg':'jpg', 'image/png':'png', 'image/gif':'gif',
                    'image/webp':'webp', 'image/avif':'avif' };
                for (let index = 0; index < engine.pages.length; index++) {
                    const { blob:image } = await inspectImage(await engine.load(index));
                    const extension = extensions[image.type];
                    if (!extension || !bridge.conversionPage(book.id, index + 1, extension, image.size))
                        throw new Error('无法保存漫画图片');
                    for (let offset = 0; offset < image.size; offset += 98304) {
                        const bytes = new Uint8Array(await image.slice(offset, offset + 98304).arrayBuffer());
                        let binary = '';
                        for (const byte of bytes) binary += String.fromCharCode(byte);
                        if (!bridge.conversionChunk(book.id, index + 1, offset, btoa(binary)))
                            throw new Error('无法写入漫画图片');
                    }
                }
                const converted = bridge.finishConversion(book.id, engine.direction || '', true);
                converting = false;
                if (!converted) throw new Error('无法保存转换后的漫画');
                book = JSON.parse(converted);
            }
        } catch (error) {
            console.warn(error);
            toast('转换未完成，已保留 MOBI 文件');
        } finally {
            if (converting) bridge.finishConversion(book.id, '', false);
            await engine?.dispose?.();
        }
    }
    if (!book.pendingArchive) return book;
    try {
        const archive = await openComic(book, () => getSource(book));
        await archive.dispose?.();
    } catch (error) {
        bridge.finishArchive(book.id, false);
        throw new Error(/[\u3400-\u9fff]/u.test(error?.message ?? '') ? error.message
            : '无法读取 ' + book.name + ' 中的漫画图片。');
    }
    const saved = bridge.finishArchive(book.id, true);
    if (!saved) throw new Error('无法保存 ' + book.name + '。');
    return JSON.parse(saved);
}

window.paperImportFinished = async (imported, problems) => {
    let count = 0;
    for (const book of imported) {
        try {
            await confirmImport(book);
            count++;
        } catch (error) {
            problems.push(error.message);
        }
    }
    refreshLocalLibrary();
    displayShelf();
    const status = element('import-status');
    status.textContent = count ? '已导入 ' + count + ' 项。' : '';
    if (problems.length) status.textContent += problems[0] + (problems.length > 1 ? ' 等 ' + problems.length + ' 项。' : '');
    status.hidden = !status.textContent;
};

window.paperLibraryResumed = () => {
    refreshLocalLibrary();
    displayShelf();
};

window.paperExternalOpen = async book => {
    if (!book?.id) return;
    const request = ++externalOpen;
    try {
        book = await confirmImport(book);
    } catch (error) {
        if (request === externalOpen) {
            await window.paperImportFinished([], [error.message]);
            if (active) toast(error.message);
        }
        return;
    }
    if (request !== externalOpen) return;
    saveLocations();
    document.querySelector('dialog[open]')?.close();
    window.paperLibraryResumed();
    element('import-status').hidden = true;
    openBook(book);
};

element('import-files').onclick = () => bridge ? bridge.selectFiles() : element('browser-files').click();
element('import-folder').onclick = () => bridge ? bridge.selectFolder() : toast('图片目录导入可在 Android 版使用');
element('browser-files').onchange = event => {
    const imported = [];
    const failures = [];
    for (const file of event.target.files) {
        const format = bookFormat(file.name);
        if (!NOVELS.has(format) && !COMICS.has(format)) {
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
    const removed = bridge ? bridge.deleteBook(item.id) : preview.delete(item.id);
    if (!removed) return toast('移除失败');
    covers.remove(item.id);
    delete locations[item.id];
    refreshLocalLibrary();
    saveLocations();
    displayShelf();
});
element('search').oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(displayShelf, 120);
};
for (const tab of document.querySelectorAll('[data-category]')) tab.onclick = () => {
    category = tab.dataset.category;
    for (const item of document.querySelectorAll('[data-category]')) item.setAttribute('aria-pressed', String(item === tab));
    displayShelf();
};
element('sample-book').onclick = () => openBook(SAMPLE);
element('back').onclick = backToShelf;
element('reader-settings').onclick = openSettings;
element('library-settings').onclick = openSettings;
element('previous').onclick = () => reader.step(-1);
element('next').onclick = () => reader.step(1);
element('toc').onclick = contents;
element('bookmark').onclick = addBookmark;
element('reader').addEventListener('pointerdown', event => {
    if (event.target.closest('.reader-header,.reader-footer')) scheduleControls();
});
element('surface').addEventListener('click', event => {
    if (!active || reader.isNovel || !reader.engine || event.target.closest('a,button')) return;
    clearTimeout(tapTimer);
    if (event.detail > 1 || window.getSelection()?.toString()) return;
    const bounds = element('surface').getBoundingClientRect();
    const position = (event.clientX - bounds.left) / bounds.width;
    tapTimer = setTimeout(() => {
        if (!active || reader.isNovel || document.querySelector('dialog[open]')) return;
        if (position >= .3 && position <= .7) {
            if (element('reader').classList.contains('controls-hidden')) showReaderControls();
            else {
                clearTimeout(controlsTimer);
                element('reader').classList.add('controls-hidden');
            }
        } else if (!reader.isStrip && reader.zoom <= 1.02) {
            const direction = position < .5 ? -1 : 1;
            reader.step(reader.isReversed ? -direction : direction);
        }
    }, 260);
});
element('surface').addEventListener('dblclick', () => clearTimeout(tapTimer));
for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('close', scheduleControls);
}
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
bridge?.readyForFiles?.();
