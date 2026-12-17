import { COMICS, NOVELS, bookFormat, bookTitle, labelFormat, nodeWithText, openComic, openNovel } from './formats.js';
import { Reader, convert } from './reader.js';
import { appearance, defaultColor, validColor } from './appearance.js';
import { shelfCovers } from './shelf-covers.js';
import { inspectImage } from './image-budget.js';
import { onlineCatalog } from './catalog.js';
import { bangumiCard } from './bangumi.js';

const element = id => document.getElementById(id);
const bridge = window.PaperAndroid;
const covers = shelfCovers(element('library'), bridge, getSource);
const preview = new Map();
const standard = { theme:'day', palette:'ocean', customColor:defaultColor,
    layout:'horizontal', script:'original', font:21, leading:1.8, encoding:'auto', comic:'auto',
    mobiImport:'original', upscale:'anime4k', comicDim:25, fullscreen:true, keepAwake:true, volumeFlip:false,
    shelfOrder:'recent', shelfView:'grid', shelfTheme:'black', comicTurn:'cover', novelTurn:'slide' };
const PREFS = 'paper.preferences';
const LOCATIONS = 'paper.locations';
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
    try {
        if (bridge?.storeState) return bridge.storeState(key, value) === true;
        localStorage.setItem(key, value);
        return true;
    } catch (error) {
        console.warn('Could not save reader data', error);
        return false;
    }
}

const savedPrefs = getStored(PREFS, {});
const FOLLOWING = 'paper.following';
let following = getStored(FOLLOWING, {});
let prefs = { ...standard, ...savedPrefs, comicDirectionVersion:1 };
// Old builds saved the default list even when only reading settings were changed.
// Once a view is chosen in this layout, keep that choice across launches.
if (savedPrefs.shelfViewVersion !== 1 || !['grid', 'list'].includes(prefs.shelfView)) {
    prefs.shelfView = 'grid';
    prefs.shelfViewVersion = 1;
    if (savedPrefs.shelfView === 'list') storeState(PREFS, JSON.stringify({ ...savedPrefs, shelfView:'grid', shelfViewVersion:1 }));
}
if (prefs.script === 'taiwan') prefs.script = 'traditional';
// Earlier versions saved their left-to-right default alongside unrelated settings.
if (!savedPrefs.comicDirectionVersion && prefs.comic === 'ltr') prefs.comic = 'auto';
const nativeLocations = typeof bridge?.loadLocations === 'function';
const legacyLocations = getStored(LOCATIONS, {});
let locations = legacyLocations;
let locationStoreReady = !nativeLocations;
if (nativeLocations) {
    try {
        const stored = JSON.parse(bridge.loadLocations(JSON.stringify(legacyLocations)) || 'null');
        if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
            locations = stored;
            locationStoreReady = true;
        }
    } catch (error) {
        console.warn('Could not restore reading locations', error);
    }
}
const dirtyLocations = new Set();
let localItems = [];
let category = 'all';
let active = null;
let toastTimer;
let saveTimer;
let lastSave = 0;
let locationSaveFailed = false;
let searchTimer;
let pendingRemoval;
let externalOpen = 0;
let controlsTimer;
let edgeTurnTimer;
let comicTap;
let toastNode;
let settingsTab = 'general';
let outline = [];
let importBatch;
let typographyPreview;
let upscaleUnavailable = false;

function showReaderControls() {
    element('reader').classList.remove('controls-hidden');
    scheduleControls();
}

function hideReaderControls() {
    clearTimeout(controlsTimer);
    cancelSeeking();
    element('reader').classList.add('controls-hidden');
}

function cancelComicTap() {
    clearTimeout(edgeTurnTimer);
    comicTap = null;
}

function scheduleControls() {
    clearTimeout(controlsTimer);
    if (!active || document.querySelector('dialog[open]') || element('reader').classList.contains('controls-hidden')) return;
    controlsTimer = setTimeout(() => {
        if (reader.seeking) return scheduleControls();
        if (active && !document.querySelector('dialog[open]')) element('reader').classList.add('controls-hidden');
    }, 3000);
}

function openDialog(id) {
    cancelComicTap();
    const dialog = element(id);
    if (active) showReaderControls();
    dialog.showModal();
    dialog.scrollTop = 0;
    clearTimeout(controlsTimer);
}

function syncReaderMode() {
    bridge?.setReading?.(Boolean(active), prefs.fullscreen, prefs.keepAwake, prefs.volumeFlip);
}

function saveLocations(warn = true) {
    clearTimeout(saveTimer);
    lastSave = Date.now();
    if (!dirtyLocations.size) return true;
    if (!nativeLocations) {
        if (storeState(LOCATIONS, JSON.stringify(locations))) dirtyLocations.clear();
    } else if (locationStoreReady) {
        for (const id of dirtyLocations) {
            const record = locations[id];
            try {
                if (bridge.saveLocation(id, record ? JSON.stringify(record) : null)) dirtyLocations.delete(id);
            } catch (error) {
                console.warn('Could not save reading location', error);
            }
        }
    }
    const failed = dirtyLocations.size > 0;
    if (failed && !locationSaveFailed && warn !== false) toast('阅读进度暂时无法保存，请检查设备可用空间。');
    locationSaveFailed = failed;
    return !failed;
}
window.addEventListener('pagehide', saveLocations);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveLocations(); });

const reader = new Reader((book, position, novel, fraction, immediate) => {
    const record = locations[book.id] || (locations[book.id] = {});
    const changedPage = record.position?.index !== position.index;
    record.position = position;
    record.novel = novel;
    record.fraction = fraction;
    record.lastRead = Date.now();
    dirtyLocations.add(book.id);
    updateBookmarkButton();
    if (immediate || changedPage || Date.now() - lastSave > 750) saveLocations();
    else {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(saveLocations, 150);
    }
}, () => {
    if (document.querySelector('dialog[open]')) return;
    if (reader.isSpread) exitSpread();
    else openDialog('spread-choice');
}, () => {
    // Fall back for this session. The user can retry if the GPU becomes available.
    upscaleUnavailable = true;
    reader.settings(bookPrefs());
    applySettings();
    toast('超分暂不可用，正在显示原图');
});
window.paperReleaseCaches = () => reader.releaseCaches();

function toast(text) {
    clearTimeout(toastTimer);
    if (toastNode) toastNode.hidden = true;
    const node = document.querySelector('dialog[open] .dialog-toast') || element('toast');
    toastNode = node;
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

const isShelfNovel = item => item.catalogId ? item.type === 'novel' : locations[item.id]?.novel ?? NOVELS.has(item.format);
const shelfTitle = item => item.catalogId ? item.name : bookTitle(item);
const shelfRecord = item => locations[item?.lastChapter?.bookId ?? item?.id];

function saveFollowing(next) {
    if (!storeState(FOLLOWING, JSON.stringify(next))) {
        toast('无法保存在线书架，请检查设备存储。');
        return false;
    }
    following = next;
    displayShelf();
    return true;
}

function openShelfItem(item, resume = false) {
    if (!item.catalogId) return openBook(item);
    if (resume && item.lastChapter) {
        const saved = localItems.find(book => book.id === item.lastChapter.bookId && !book.damaged);
        if (saved) return openBook(saved);
    }
    catalogUI.openSaved(item, resume);
}
const byTitle = new Intl.Collator('zh-Hans', { numeric:true, sensitivity:'base' });

function bookCover(item) {
    const title = shelfTitle(item).trim();
    const cover = document.createElement('span');
    const fallback = nodeWithText('span', Array.from(title).slice(0, 16).join('') || '书');
    fallback.className = 'cover-title';
    cover.dataset.tone = String((title.codePointAt(0) || 0) % 4);
    cover.append(fallback);
    cover.className = 'book-cover' + (isShelfNovel(item) ? '' : ' comic');
    cover.setAttribute('aria-hidden', 'true');
    if (item.catalogId) {
        if (item.cover) {
            const image = new Image();
            image.alt = '';
            image.loading = 'lazy';
            image.decoding = 'async';
            image.onerror = () => image.remove();
            image.src = '/catalog/cover?' + new URLSearchParams({ url:item.cover });
            cover.append(image);
        }
    } else if (!item.damaged) covers.observe(item, cover);
    return cover;
}

function visibleItems(items) {
    const term = element('search').value.trim().toLocaleLowerCase();
    return items.filter(item => {
        const content = isShelfNovel(item) ? 'novel' : 'comic';
        const source = item.catalogId ? 'online' : 'local';
        return (category === 'all' || category === content || category === source)
            && shelfTitle(item).toLocaleLowerCase().includes(term);
    }).sort((a,b) => {
        if (prefs.shelfOrder === 'title') return byTitle.compare(shelfTitle(a), shelfTitle(b));
        if (prefs.shelfOrder === 'added') return b.added - a.added;
        return (shelfRecord(b)?.lastRead || 0) - (shelfRecord(a)?.lastRead || 0) || b.added - a.added;
    });
}

function displayResume(books) {
    const container = element('resume-reading');
    container.replaceChildren();
    const last = books.reduce((recent, item) => {
        const record = shelfRecord(item);
        return !item.damaged && record?.position && record.lastRead > (shelfRecord(recent)?.lastRead || 0) ? item : recent;
    }, null);
    container.hidden = !last || Boolean(element('search').value.trim());
    if (container.hidden) return;
    const card = document.createElement('div');
    card.className = 'resume-card';
    const copy = document.createElement('div');
    copy.className = 'resume-copy';
    copy.append(nodeWithText('h2', '正在阅读'));
    const title = nodeWithText('span', shelfTitle(last));
    title.className = 'resume-title';
    const record = shelfRecord(last);
    const kind = isShelfNovel(last) ? '轻小说' : last.format === 'pdf' ? 'PDF' : '漫画';
    const chapter = last.lastChapter?.name || '第 ' + (record.position.index + 1) + (isShelfNovel(last) ? ' 节' : ' 页');
    const percent = Number.isFinite(record.fraction) ? Math.floor(record.fraction * 100) + '%' : '';
    copy.append(title, nodeWithText('small', [kind, chapter, percent].filter(Boolean).join(' · ')));
    if (percent) {
        const meter = document.createElement('progress');
        meter.setAttribute('aria-label', '已读进度');
        meter.value = record.fraction;
        copy.append(meter);
    }
    const actions = document.createElement('span');
    actions.className = 'resume-actions';
    const action = nodeWithText('button', '继续阅读');
    action.className = 'resume-label';
    action.type = 'button';
    const more = nodeWithText('button', '⋯');
    more.type = 'button';
    more.setAttribute('aria-label', '管理正在阅读的书');
    more.onclick = event => {
        event.stopPropagation();
        bookActions(last);
    };
    actions.append(action, more);
    copy.append(actions);
    card.append(bookCover(last), copy);
    card.onclick = () => openShelfItem(last, true);
    container.append(card);
}

function displayShelf() {
    const items = [...Object.values(following), ...localItems];
    element('shelf-count').textContent = items.length + ' 本';
    const books = visibleItems(items);
    element('shelf-total').textContent = books.length;
    const list = element('books');
    covers.reset();
    displayResume(books);
    const view = prefs.shelfView;
    element('shelf-order').value = prefs.shelfOrder;
    list.dataset.view = view;
    const toggle = element('shelf-view-switch');
    toggle.dataset.current = view;
    toggle.setAttribute('aria-label', view === 'grid' ? '切换为列表' : '切换为网格');
    for (const button of document.querySelectorAll('button[data-view]'))
        button.setAttribute('aria-pressed', String(button.dataset.view === view));
    const fragment = document.createDocumentFragment();
    for (const item of books) {
        const row = document.createElement('li');
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'book-row';
        const title = shelfTitle(item);
        const cover = bookCover(item);
        const text = document.createElement('span');
        text.className = 'book-copy';
        const type = item.format === 'pdf' ? 'PDF' : isShelfNovel(item) ? '小说' : '漫画';
        const record = shelfRecord(item);
        const progress = Number.isFinite(record?.fraction) ? Math.floor(record.fraction * 100) : null;
        const source = item.catalogId ? '在线' : item.source === 'copycopy' ? '已下载' : '本地 ' + labelFormat(item);
        const status = progress === null ? source : progress >= 100 ? '已读完' : progress + '%';
        text.append(nodeWithText('small', item.damaged ? '文件损坏' : status),
            nodeWithText('strong', title), nodeWithText('small', type));
        open.append(cover, text);
        open.addEventListener('click', () => openShelfItem(item));
        const more = nodeWithText('button', '⋯');
        more.type = 'button';
        more.className = 'quiet book-more';
        more.setAttribute('aria-label', '管理《' + title + '》');
        more.addEventListener('click', () => bookActions(item));
        row.append(open, more);
        fragment.append(row);
    }
    list.replaceChildren(fragment);
    element('empty').hidden = books.length !== 0;
    element('empty-title').textContent = items.length ? '没有匹配的书籍' : '添加第一本书';
    element('empty-description').textContent = items.length ? '换个书名或查看全部藏书。' : '导入小说或漫画，随时离线阅读。';
    element('sample-book').hidden = items.length !== 0;
    element('empty-import').hidden = items.length !== 0;
    element('reset-shelf').hidden = items.length === 0;
}

const localBangumi = bangumiCard(element('local-bangumi'), bridge);
element('book-actions').addEventListener('close', () => {
    if (!element('book-actions').open) localBangumi.clear();
});
function bookActions(item) {
    element('action-title').textContent = shelfTitle(item);
    element('action-open').textContent = item.catalogId ? '查看作品目录' : '打开阅读';
    element('action-open').onclick = () => {
        element('book-actions').close();
        openShelfItem(item);
    };
    element('action-remove').onclick = () => {
        element('book-actions').close();
        requestRemoval(item);
    };
    openDialog('book-actions');
    if (!item.catalogId) localBangumi.show('local:' + item.id, () => shelfTitle(item), null,
        isShelfNovel(item) ? 'novel' : 'manga');
    else localBangumi.clear();
}

function requestRemoval(item) {
    pendingRemoval = item;
    element('remove-name').textContent = '《' + shelfTitle(item) + '》';
    element('remove-detail').textContent = item.catalogId ? '仅取消在线收藏，已下载的章节和阅读进度会保留。' : item.source === 'copycopy'
        ? '本地下载文件和这本书的阅读记录会被移除。' : '手机中的原文件会保留。';
    element('remove-book').returnValue = '';
    openDialog('remove-book');
}

async function getSource(item) {
    if (preview.has(item.id)) return preview.get(item.id).file;
    const url = item.online ? '/online/' + item.online + '/text'
        : item.id === SAMPLE.id ? './sample.mobi' : '/book/' + item.id + '/content';
    const response = await fetch(url);
    if (!response.ok) throw new Error(item.online ? '书源正文无法读取，请检查网络或从目录重试。' : '书籍文件丢失，请重新导入。');
    return new File([await response.blob()], item.name);
}

async function openBook(item) {
    if (item.damaged) return toast('书库文件损坏，请重新导入。');
    bridge?.setComicInput?.(false);
    cancelComicTap();
    clearTimeout(controlsTimer);
    if (active?.online && active.online !== item.online) bridge?.closeCatalog?.(active.online);
    active = item;
    element('back').setAttribute('aria-label', item.fromCatalog ? '返回书源目录' : '返回书架');
    syncReaderMode();
    document.body.classList.add('reader-open');
    catalogUI.suspend();
    element('reader').hidden = false;
    applyAppearance();
    updateUpscaleControl();
    element('reader').classList.remove('controls-hidden');
    element('reader').classList.toggle('comic-reader', !isShelfNovel(item));
    element('seek-preview').hidden = true;
    await reader.open(item, () => getSource(item), bookPrefs(), locations[item.id]?.position);
    if (active !== item || !reader.engine) return;
    bridge?.setComicInput?.(!reader.isNovel);
    element('reader').classList.toggle('comic-reader', !reader.isNovel);
    showReaderControls();
}

function backToShelf() {
    if (!active) return false;
    bridge?.setComicInput?.(false);
    const { fromCatalog, online } = active;
    saveLocations();
    reader.close();
    if (online) bridge?.closeCatalog?.(online);
    active = null;
    document.body.classList.remove('reader-open');
    clearTimeout(controlsTimer);
    cancelComicTap();
    element('reader').classList.remove('comic-reader', 'controls-hidden');
    syncReaderMode();
    element('reader').hidden = true;
    if (fromCatalog) catalogUI.resume();
    else catalogUI.go('library');
    displayShelf();
    return true;
}

function back() {
    const dialog = document.querySelector('dialog[open]');
    if (dialog) {
        dialog.close();
        return true;
    }
    return backToShelf() || catalogUI.back();
}
window.paperBack = back;

function applyAppearance() {
    const shelf = !active && !element('library').hidden;
    const theme = shelf && prefs.shelfTheme !== 'auto' ? prefs.shelfTheme : prefs.theme;
    const { background, dark } = appearance({ ...prefs, theme }, Boolean(active));
    bridge?.applyTheme?.(background, dark);
}

function catalogText(item) { return item?.format === 'txt' && (item.online || item.source === 'copycopy'); }

function bookPrefs() {
    const comic = locations[active?.id]?.view ?? (active?.strip && prefs.comic === 'auto' ? 'scroll' : prefs.comic);
    return { ...prefs, comic, upscale:upscaleUnavailable ? 'off' : prefs.upscale,
        encoding:catalogText(active) ? 'utf-8' : prefs.encoding };
}

function setComicView(view, position = reader.position()) {
    if (!active || reader.isNovel) return;
    const record = locations[active.id] || (locations[active.id] = {});
    record.view = view;
    dirtyLocations.add(active.id);
    saveLocations();
    applySettings();
    reader.settings(bookPrefs(), position);
}

function exitSpread() {
    const index = reader.isReversed ? reader.lastVisiblePage : reader.index;
    setComicView('single', { index, ratio:0 });
}

function applySettings() {
    const root = document.documentElement;
    root.style.setProperty('--reading-size', prefs.font + 'px');
    root.style.setProperty('--leading', prefs.leading);
    root.style.setProperty('--comic-dim', prefs.comicDim / 100);
    applyAppearance();
    updateUpscaleControl();
    const settings = element('settings');
    settings.classList.toggle('bottom-sheet', Boolean(active));
    element('settings-title').textContent = active ? '阅读设置' : '设置';
    element('settings-tabs').hidden = Boolean(active);
    element('release-version').hidden = Boolean(active) || settingsTab !== 'general';
    for (const tab of document.querySelectorAll('[data-settings-tab]')) {
        tab.setAttribute('aria-pressed', String(tab.dataset.settingsTab === settingsTab));
    }
    for (const group of document.querySelectorAll('#settings fieldset[data-for]')) {
        const scope = group.dataset.for;
        if (group.id === 'encoding-setting') group.hidden = active?.format !== 'txt' || Boolean(catalogText(active));
        else if (active) group.hidden = scope !== 'reading' && scope !== (reader.isNovel ? 'novel' : 'comic');
        else group.hidden = (scope === 'general') !== (settingsTab === 'general');
    }
    const selected = active ? bookPrefs() : { ...prefs, upscale:upscaleUnavailable ? 'off' : prefs.upscale };
    for (const choice of document.querySelectorAll('[data-setting]'))
        choice.setAttribute('aria-pressed', String(selected[choice.dataset.setting] === choice.dataset.value));
    for (const toggle of document.querySelectorAll('[data-toggle]')) toggle.checked = Boolean(prefs[toggle.dataset.toggle]);
    const custom = element('custom-color');
    custom.value = validColor(prefs.customColor) ? prefs.customColor : defaultColor;
    custom.parentElement.toggleAttribute('data-selected', prefs.palette === 'custom');
    element('font-size').value = prefs.font;
    element('font-size').nextElementSibling.textContent = prefs.font;
    element('line-spacing').value = prefs.leading;
    element('line-spacing').nextElementSibling.textContent = prefs.leading.toFixed(1);
    element('comic-dim').value = prefs.comicDim;
    element('comic-dim').nextElementSibling.textContent = prefs.comicDim + '%';
}

function updateUpscaleControl() {
    const button = element('reader-upscale');
    button.hidden = !active?.online || NOVELS.has(active.format);
    const mode = bookPrefs().upscale;
    button.setAttribute('aria-pressed', String(mode !== 'off'));
    button.textContent = mode === 'off' ? '超分' : mode === 'anime4k-m' ? '超分 M' : '超分 S';
}

function updateSetting(key, value, position) {
    if (key === 'upscale') {
        upscaleUnavailable = false;
        if (value !== 'off') prefs.lastUpscale = value;
    }
    if (active && key === 'comic' && !reader.isNovel) {
        if (value === 'single' && reader.isSpread) return exitSpread();
        return setComicView(value);
    }
    prefs = { ...prefs, [key]:value };
    applySettings();
    if (active && ['fullscreen','keepAwake','volumeFlip'].includes(key)) syncReaderMode();
    reader.settings(bookPrefs(), position);
    if (!storeState(PREFS, JSON.stringify(prefs))) toast('本次设置已生效，设备暂时无法保存。');
}

function openSettings() {
    settingsTab = 'general';
    applySettings();
    openDialog('settings');
}

function renderContents() {
    const list = element('contents-list');
    const term = element('contents-search').value.trim().toLocaleLowerCase();
    const fragment = document.createDocumentFragment();
    for (const { item, label, current } of outline) {
        if (term && !label.toLocaleLowerCase().includes(term)) continue;
        const button = nodeWithText('button', label);
        button.type = 'button';
        if (current) button.setAttribute('aria-current', 'true');
        button.style.paddingInlineStart = (10 + Math.min(item.level || 0, 5) * 11) + 'px';
        button.onclick = () => {
            element('contents').close();
            reader.show(item.index, 0, item);
        };
        fragment.append(button);
    }
    element('contents-empty').hidden = !reader.isNovel || Boolean(fragment.childElementCount);
    list.replaceChildren(fragment);
}

function contents() {
    if (!reader.count || !active) return;
    const novel = reader.isNovel;
    element('contents-title').textContent = novel ? '目录' : '跳页';
    element('contents-search-box').hidden = !novel;
    element('contents-search').value = '';
    element('jump-form').hidden = novel;
    const toc = novel ? reader.toc : [];
    let current;
    for (const item of toc) if (item.index <= reader.index && (!current || item.index > current.index)) current = item;
    outline = toc.map(item => ({ item, label:convert(item.label, prefs.script), current:item === current }));
    if (!novel) {
        const jump = element('jump-page');
        jump.max = reader.count;
        jump.value = reader.index + 1;
    }
    renderContents();
    renderBookmarks();
    openDialog('contents');
    requestAnimationFrame(() => {
        if (element('contents').open) element('contents-list').querySelector('[aria-current="true"]')?.scrollIntoView({ block:'center' });
    });
}

const bookmarksForActive = () => locations[active?.id]?.bookmarks || [];
const samePosition = (a,b) => a.index === b.index && Math.abs(a.ratio - b.ratio) < .02;

function updateBookmarkButton() {
    const marked = Boolean(active && reader.count && bookmarksForActive().some(item => samePosition(item, reader.position())));
    const button = element('bookmark');
    button.setAttribute('aria-pressed', String(marked));
    button.setAttribute('aria-label', marked ? '移除书签' : '添加书签');
    button.textContent = marked ? '−书签' : '＋书签';
}

function renderBookmarks() {
    const bookmarks = element('bookmarks-list');
    bookmarks.replaceChildren();
    const stored = bookmarksForActive();
    element('bookmarks-heading').hidden = stored.length === 0;
    for (const bookmark of stored) {
        const label = reader.isNovel
            ? convert(bookmark.chapter || '第 ' + (bookmark.index + 1) + ' 节', prefs.script) + ' · ' + Math.floor(bookmark.ratio * 100) + '%'
            : '第 ' + (bookmark.index + 1) + ' 页';
        const row = document.createElement('div');
        row.className = 'bookmark-row';
        const button = nodeWithText('button', label);
        button.type = 'button';
        button.addEventListener('click', () => {
            element('contents').close();
            reader.show(bookmark.index, bookmark.ratio);
        });
        const remove = nodeWithText('button', '×');
        remove.className = 'quiet';
        remove.type = 'button';
        remove.setAttribute('aria-label', '移除书签 ' + label);
        remove.onclick = () => removeBookmark(bookmark);
        row.append(button, remove);
        bookmarks.append(row);
    }
}

function removeBookmark(bookmark) {
    const bookmarks = bookmarksForActive();
    const index = bookmarks.indexOf(bookmark);
    if (index < 0) return;
    bookmarks.splice(index, 1);
    dirtyLocations.add(active.id);
    updateBookmarkButton();
    if (element('contents').open) renderBookmarks();
    toast(saveLocations(false) ? '已移除书签' : '书签已移除，设备暂时无法保存。');
}

function toggleBookmark() {
    if (!active || !reader.count) return;
    const record = locations[active.id] || (locations[active.id] = {});
    const bookmarks = record.bookmarks || (record.bookmarks = []);
    const position = reader.position();
    const marked = bookmarks.find(item => samePosition(item, position));
    if (marked) return removeBookmark(marked);
    if (bookmarks.length >= 100) return toast('这本书已有 100 个书签，请先移除一个。');
    bookmarks.unshift({ ...position, chapter:reader.chapterName });
    dirtyLocations.add(active.id);
    updateBookmarkButton();
    toast(saveLocations(false) ? '已添加书签' : '书签已添加，设备暂时无法保存。');
}

function importStatus(message) {
    element('import-panel').hidden = !message;
    element('import-status').textContent = message;
}

function importResults(count, problems, cancelled = false) {
    const errors = element('import-errors');
    const list = element('import-error-list');
    list.replaceChildren(...problems.map(problem => nodeWithText('li', typeof problem === 'string'
        ? problem : [problem.name, problem.detail].filter(Boolean).join(' · '))));
    errors.hidden = !problems.length;
    errors.open = Boolean(problems.length);
    element('import-error-count').textContent = problems.length + ' 项未能导入';
    element('cancel-import').hidden = true;
    element('import-progress').hidden = true;
    const message = cancelled ? '已停止导入，已收录 ' + count + ' 项。' : count || problems.length ? '已导入 ' + count + ' 项。' : '';
    importStatus(message);
}

window.paperImportStarted = () => {
    if (importBatch) return;
    element('import-errors').hidden = true;
    importStatus('正在打开所选书籍…');
};

window.paperBatchStarted = (id, total) => {
    importBatch = { id, total, count:0, problems:[], cancelling:false };
    element('empty-import').disabled = element('import-files').disabled = true;
    element('import-folder').disabled = true;
    const stop = element('cancel-import');
    stop.hidden = false;
    stop.disabled = false;
    element('import-errors').hidden = true;
    const progress = element('import-progress');
    progress.max = total;
    progress.value = 0;
    progress.hidden = false;
    importStatus('正在准备导入 ' + total + ' 项…');
};

window.paperBatchCopying = ([id, current, name]) => {
    const batch = importBatch;
    if (batch?.id === id && !batch.cancelling) importStatus('正在导入 ' + current + '/' + batch.total + ' · ' + name);
};

window.paperBatchItem = async ([id, current, name, book, problem]) => {
    const batch = importBatch;
    if (batch?.id !== id) return;
    try {
        if (book) {
            if (!batch.cancelling) importStatus('正在检查 ' + current + '/' + batch.total + ' · ' + name);
            await confirmImport(book);
            batch.count++;
        } else batch.problems.push({ name, detail:problem });
    } catch (error) {
        batch.problems.push({ name, detail:error.message });
    } finally {
        if (importBatch === batch) {
            element('import-progress').value = current;
            bridge?.nextImport?.(id);
        }
    }
};

window.paperBatchFinished = (id, cancelled) => {
    const batch = importBatch;
    if (batch?.id !== id) return;
    importBatch = null;
    element('empty-import').disabled = element('import-files').disabled = false;
    element('import-folder').disabled = false;
    refreshLocalLibrary();
    displayShelf();
    importResults(batch.count, batch.problems, cancelled);
};

element('cancel-import').onclick = () => {
    if (!importBatch) return;
    importBatch.cancelling = true;
    element('cancel-import').disabled = true;
    importStatus('正在取消，已导入的书会保留…');
    bridge?.cancelImport?.(importBatch.id);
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
    if (importBatch && !imported.length) {
        if (problems[0]) toast(problems[0]);
        return;
    }
    let count = 0;
    for (const book of imported) {
        try {
            await confirmImport(book);
            count++;
        } catch (error) {
            problems.push({ name:book.name, detail:error.message });
        }
    }
    refreshLocalLibrary();
    displayShelf();
    importResults(count, problems);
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
    if (!importBatch) importStatus('');
    openBook(book);
};

element('library').onscroll = event => event.currentTarget.classList.toggle('compact', event.currentTarget.scrollTop > 32);
element('toggle-search').onclick = () => {
    const box = element('shelf-search');
    box.hidden = !box.hidden;
    element('toggle-search').setAttribute('aria-expanded', String(!box.hidden));
    element('library').scrollTop = 0;
    if (!box.hidden) element('search').focus();
    else {
        element('search').value = '';
        displayShelf();
    }
};
element('import-files').onclick = () => openDialog('import-sheet');
element('empty-import').onclick = () => element('import-files').click();
element('reset-shelf').onclick = () => {
    element('search').value = '';
    document.querySelector('[data-category="all"]').click();
    element('shelf-layout').focus();
};
element('pick-books').onclick = () => {
    element('import-sheet').close();
    if (bridge) bridge.selectFiles();
    else element('browser-files').click();
};
element('import-folder').hidden = !bridge?.selectFolder;
element('import-folder').onclick = () => {
    element('import-sheet').close();
    bridge.selectFolder();
};
element('browser-files').onchange = event => {
    const imported = [];
    const failures = [];
    for (const file of event.target.files) {
        const format = bookFormat(file.name);
        if (!NOVELS.has(format) && !COMICS.has(format)) {
            failures.push({ name:file.name, detail:'无法识别此格式' });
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
    if (item.catalogId) {
        const next = { ...following };
        delete next[item.id];
        if (saveFollowing(next)) catalogUI.refreshSaved();
        return;
    }
    const removed = bridge ? bridge.deleteBook(item.id) : preview.delete(item.id);
    if (!removed) return toast('移除失败');
    covers.remove(item.id);
    delete locations[item.id];
    dirtyLocations.add(item.id);
    refreshLocalLibrary();
    saveLocations();
    displayShelf();
    if (item.source === 'copycopy') catalogUI.downloads.forget(item.id);
});
element('search').oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(displayShelf, 120);
};
function setShelfOption(setting, value) {
    prefs = { ...prefs, [setting]:value };
    displayShelf();
    if (!storeState(PREFS, JSON.stringify(prefs))) toast('设备暂时无法保存书架设置。');
}
element('shelf-order').onchange = event => setShelfOption('shelfOrder', event.target.value);
element('shelf-layout').onclick = () => openDialog('shelf-options');
element('shelf-view-switch').onclick = () => setShelfOption('shelfView', prefs.shelfView === 'grid' ? 'list' : 'grid');
for (const button of document.querySelectorAll('button[data-view]'))
    button.onclick = () => setShelfOption('shelfView', button.dataset.view);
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
element('exit-spread').onclick = exitSpread;
for (const button of document.querySelectorAll('[data-spread]')) button.onclick = () => {
    element('spread-choice').close();
    setComicView(button.dataset.spread);
};
element('bookmark').onclick = toggleBookmark;
element('contents-search').oninput = renderContents;

window.paperTurn = direction => {
    if (active && !document.querySelector('dialog[open]')) reader.step(direction < 0 ? -1 : 1);
};

function cancelSeeking() {
    element('seek-preview').hidden = true;
    if (reader.seeking) {
        reader.seeking = false;
        reader.refresh();
    }
}

const seek = element('reader-seek');
seek.oninput = () => {
    if (!active || !reader.count) return;
    reader.seeking = true;
    const fraction = Number(seek.value) / 1000;
    const [index] = reader.seekTarget(fraction);
    const label = reader.isNovel ? Math.round(fraction * 100) + '%'
        : '第 ' + (index + 1) + ' / ' + reader.count + ' 页';
    const preview = element('seek-preview');
    preview.textContent = label;
    preview.hidden = false;
    preview.style.setProperty('--seek-label', ((reader.isReversed ? 1 - fraction : fraction) * 100) + '%');
    seek.setAttribute('aria-valuetext', label);
    scheduleControls();
};
seek.onchange = () => {
    if (!active || !reader.count) return cancelSeeking();
    const [index, ratio] = reader.seekTarget(Number(seek.value) / 1000);
    cancelSeeking();
    reader.show(index, ratio);
    scheduleControls();
};
seek.addEventListener('pointercancel', cancelSeeking);
seek.addEventListener('blur', cancelSeeking);
element('reader').addEventListener('pointerdown', event => {
    clearTimeout(edgeTurnTimer);
    if (event.target.closest('.reader-header,.reader-footer')) {
        cancelComicTap();
        scheduleControls();
    }
});
element('surface').addEventListener('pointercancel', cancelComicTap);
element('surface').addEventListener('click', event => {
    if (!active || !reader.engine || reader.suppressTap || event.target.closest('a,button')
            || window.getSelection()?.toString() || document.querySelector('dialog[open]')) return;
    const previous = comicTap;
    cancelComicTap();
    const frame = reader.isNovel ? null : event.currentTarget.firstElementChild;
    const hidden = element('reader').classList.contains('controls-hidden');
    if (frame && previous?.frame === frame && event.detail === 2) {
        // Undo the first tap's menu change only when a second tap confirms zoom.
        if (previous.hidden !== hidden) {
            if (previous.hidden) hideReaderControls();
            else showReaderControls();
        }
        reader.toggleComicZoom(event.clientX, event.clientY);
        return;
    }
    if (!frame && event.detail > 1) return;
    if (frame) comicTap = { frame, hidden };
    const bounds = element('surface').getBoundingClientRect();
    const position = (event.clientX - bounds.left) / bounds.width;
    if (position >= .3 && position <= .7) {
        if (hidden) showReaderControls();
        else hideReaderControls();
        return;
    }
    if (reader.isStrip || reader.zoom > 1.02) return;
    const direction = position < .5 ? -1 : 1;
    const step = reader.isReversed ? -direction : direction;
    if (reader.isNovel) return reader.step(step);
    // Only a page turn needs to wait for a possible second tap on the same image.
    if (frame) edgeTurnTimer = setTimeout(() => {
        if (frame.isConnected && !reader.suppressTap && reader.zoom <= 1.02) reader.step(step);
    }, 210);
});
for (const dialog of document.querySelectorAll('dialog')) {
    dialog.addEventListener('close', () => {
        const message = dialog.querySelector('.dialog-toast');
        if (message) message.hidden = true;
        if (dialog.id === 'settings' && typographyPreview) {
            typographyPreview = null;
            applySettings();
        }
        scheduleControls();
    });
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
for (const toggle of document.querySelectorAll('[data-toggle]'))
    toggle.onchange = () => updateSetting(toggle.dataset.toggle, toggle.checked);
for (const tab of document.querySelectorAll('[data-settings-tab]')) tab.onclick = () => {
    settingsTab = tab.dataset.settingsTab;
    element('settings').scrollTop = 0;
    applySettings();
};
element('custom-color').onchange = event => {
    if (!validColor(event.target.value)) return;
    prefs = { ...prefs, customColor:event.target.value };
    updateSetting('palette', 'custom');
};
const style = document.documentElement.style;
for (const [id, name, live] of [
    ['font-size','font', value => style.setProperty('--reading-size', value + 'px')],
    ['line-spacing','leading', value => style.setProperty('--leading', value)],
    ['comic-dim','comicDim', value => style.setProperty('--comic-dim', value / 100)],
]) {
    const slider = element(id);
    slider.oninput = () => {
        if (active && reader.isNovel && name !== 'comicDim' && !typographyPreview)
            typographyPreview = { book:active, position:reader.position() };
        slider.nextElementSibling.textContent = slider.value + (name === 'comicDim' ? '%' : '');
        live(slider.value);
    };
    slider.onchange = () => {
        const position = typographyPreview?.book === active ? typographyPreview?.position : undefined;
        typographyPreview = null;
        updateSetting(name, Number(slider.value), position);
    };
}
document.addEventListener('keydown', event => {
    if (!active || document.querySelector('dialog[open]') || event.target.matches('input,select')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const forward = reader.isReversed ? 'ArrowLeft' : 'ArrowRight';
        reader.step(event.key === forward ? 1 : -1);
        event.preventDefault();
    }
});

element('reader-upscale').onclick = () => updateSetting('upscale',
    bookPrefs().upscale === 'off' ? prefs.lastUpscale || 'anime4k' : 'off');

const catalogUI = onlineCatalog(bridge, {
    openBook,
    applyAppearance,
    saved:id => following[id],
    saveWork:item => saveFollowing({ ...following, [item.id]:item }),
    books:() => localItems,
    removeBook:requestRemoval,
    lookup:id => localItems.find(item => item.id === id && !item.damaged),
    refreshLibrary:window.paperLibraryResumed,
    toast,
});
applySettings();
refreshLocalLibrary();
displayShelf();
catalogUI.downloads.sync();
bridge?.readyForFiles?.();
