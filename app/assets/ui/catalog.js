import { nodeWithText } from './formats.js';
import { downloadPanel } from './downloads.js';
import { bangumiCard } from './bangumi.js';

const byId = id => document.getElementById(id);
const route = (action, values) => '/catalog/' + action + '?' + new URLSearchParams(values);
const names = { home:'在线阅读', category:'在线阅读', rank:'在线阅读', search:'搜索' };
const sections = { latest:'最近更新', popular:'人气推荐' };
const mangaRanks = [['day','日榜'], ['week','周榜'], ['month','月榜'], ['total','总榜']];
const novelRanks = [['popular','人气榜'], ['latest','更新榜']];
const pending = new Set(['queued', 'running', 'cancelling']);

function button(text, action, style = 'quiet') {
    const node = nodeWithText('button', text);
    node.type = 'button';
    node.className = style;
    node.onclick = action;
    return node;
}

export function onlineCatalog(bridge, callbacks) {
    const catalog = byId('catalog');
    const bangumi = bangumiCard(byId('online-bangumi'), bridge);
    const navigation = byId('paper-navigation');
    const tabs = Array.from(navigation.querySelectorAll('[data-screen]'));
    const channels = Array.from(byId('catalog-tabs').querySelectorAll('[data-screen]'));
    const saveButton = byId('save-work');
    const resumeButton = byId('resume-work');
    const types = Array.from(catalog.querySelectorAll('[data-catalog-type]'));
    const list = byId('catalog-list');
    const more = byId('catalog-more');
    const status = byId('catalog-status');
    const group = byId('catalog-group');
    const theme = byId('catalog-theme');
    const order = byId('catalog-order');
    const audience = byId('catalog-audience');
    const keyword = byId('catalog-keyword');
    const themes = new Map();
    const listings = new Map();
    const visibleCovers = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
            if (!isIntersecting) continue;
            visibleCovers.unobserve(target);
            target.src = target.dataset.src;
        }
    }, { root:catalog, rootMargin:'240px' });
    let screen = 'library';
    let mode = 'home';
    let type = 'manga';
    let period = 'day';
    let feed = 'latest';
    let term = '';
    let work;
    let lastChapter;
    let needsDirectory = false;
    let previous;
    let works = [];
    let chapters = [];
    let nextWorks = -1;
    let nextChapters = -1;
    let selecting = false;
    const selected = new Set();
    let request;
    let suspended = false;
    let entrance;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const downloads = downloadPanel(bridge, {
        ...callbacks, changed() { if (mode === 'work' && !catalog.hidden) renderChapters(); },
    });

    function message(text) { status.textContent = text; }

    async function query(action, values, signal) {
        const url = route(action, { type, ...values });
        const cached = listings.get(url);
        if (cached && performance.now() < cached.until) return cached.data;
        const response = await fetch(url, { signal, cache:'no-store' });
        if (!response.ok) throw new Error('书源请求失败，请检查网络。');
        const data = await response.json();
        if (data.error) throw new Error(data.error);
        if (signal?.aborted && data.online) bridge?.closeCatalog?.(data.online);
        if (!signal?.aborted && action !== 'preview') {
            listings.delete(url);
            if (listings.size >= 48) listings.delete(listings.keys().next().value);
            listings.set(url, { data, until:performance.now() + 90000 });
        }
        return data;
    }

    async function load(task, done, waiting) {
        request?.abort();
        const current = new AbortController();
        request = current;
        message(waiting || '正在加载…');
        more.disabled = true;
        try {
            const data = await task(current.signal);
            if (!current.signal.aborted) done(data);
        } catch (error) {
            if (!current.signal.aborted) {
                message(error.message);
                status.append(button('重试', () => load(task, done, waiting)));
            }
        } finally {
            if (request === current) {
                request = null;
                more.disabled = false;
            }
        }
    }

    function pane() {
        byId('library').hidden = suspended || screen !== 'library';
        catalog.hidden = suspended || screen === 'library' || screen === 'downloads';
        byId('downloads').hidden = suspended || screen !== 'downloads';
        placeNavigation(screen === 'online' && mode === 'work');
        if (!suspended) callbacks.applyAppearance();
        for (const tab of tabs) tab.setAttribute('aria-current', tab.dataset.screen === screen ? 'page' : 'false');
    }

    function reveal(direction) {
        entrance?.cancel();
        if (reducedMotion.matches || !direction) return;
        const page = catalog.hidden ? byId(screen) : catalog;
        entrance = page.animate([
            { opacity:.78, transform:'translateX(' + Math.sign(direction) * 12 + 'px)' },
            { opacity:1, transform:'none' },
        ], { duration:180, easing:'cubic-bezier(.2,.75,.3,1)' });
    }

    function go(page) {
        bangumi.clear();
        request?.abort();
        const direction = tabs.findIndex(tab => tab.dataset.screen === page)
            - tabs.findIndex(tab => tab.dataset.screen === screen);
        screen = page;
        suspended = false;
        pane();
        if (page === 'downloads') downloads.open();
        else if (page === 'online') enter('home');
        reveal(direction);
    }

    const workPanel = byId('catalog-work');
    const titleBar = byId('catalog-title');
    const directory = byId('full-directory');
    const showDirectory = () => {
        workPanel.querySelector('.book-tabs button')?.click();
        directory.scrollIntoView({ block:'start' });
    };
    byId('all-chapters').onclick = byId('work-index').onclick = showDirectory;
    function placeNavigation(inWork) {
        navigation.hidden = suspended || inWork;
        const [library, online, downloads] = tabs;
        if (inWork) {
            titleBar.before(library);
            titleBar.after(downloads);
        } else {
            online.before(library);
            online.after(downloads);
        }
    }
    byId('work-options').onclick = () => {
        workPanel.querySelector('.book-tabs button')?.click();
        const root = byId('online-bangumi');
        if (!root.querySelector('form')) root.querySelector('.bgm-head button')?.click();
        root.scrollIntoView({ block:'start' });
    };
    catalog.addEventListener('scroll', () => {
        catalog.classList.toggle('compact-work', mode === 'work' && catalog.scrollTop > 90);
    }, { passive:true });

    function setMode() {
        catalog.classList.toggle('work-mode', mode === 'work');
        catalog.classList.remove('compact-work');
        placeNavigation(mode === 'work');
        byId('work-options').hidden = mode !== 'work';
        if (mode === 'work') {
            directory.append(list, more);
            byId('quick-select').before(status);
        } else {
            byId('catalog-home').before(status);
            byId('catalog-home').after(list, more);
        }
        for (const tab of channels) {
            tab.setAttribute('aria-current', tab.dataset.screen === mode ? 'page' : 'false');
        }
        byId('catalog-tabs').hidden = mode === 'search' || mode === 'feed';
        byId('catalog-work').hidden = mode !== 'work';
        byId('catalog-browse').hidden = mode === 'work';
        byId('catalog-search').hidden = mode !== 'home' && mode !== 'search';
        byId('catalog-filters').hidden = mode !== 'category';
        byId('catalog-rank').hidden = mode !== 'rank';
        byId('catalog-home').hidden = mode !== 'home';
        byId('catalog-back').hidden = !['work','feed','search'].includes(mode);
        byId('catalog-title').textContent = mode === 'feed' ? sections[feed]
            : mode === 'work' ? work.name : names[mode];
    }

    function makeCover(item, style) {
        const cover = document.createElement('span');
        cover.className = style;
        cover.append(nodeWithText('span', item.name.trim().slice(0, 1)));
        cover.setAttribute('aria-hidden', 'true');
        if (item.cover) {
            const img = new Image();
            img.alt = '';
            img.decoding = 'async';
            img.dataset.src = route('cover', { url:item.cover });
            img.onerror = () => img.remove();
            visibleCovers.observe(img);
            cover.append(img);
        }
        return cover;
    }

    function workRow(item, index) {
        const row = document.createElement('li');
        const entry = button('', () => openWork(item), 'catalog-entry');
        if (mode === 'rank') {
            const rank = nodeWithText('span', String(item.rank || index + 1));
            rank.className = 'catalog-position';
            entry.append(rank);
        }
        const details = document.createElement('span');
        details.className = 'catalog-entry-text';
        details.append(nodeWithText('strong', item.name), nodeWithText('small', item.author || (type === 'manga' ? '漫画' : '轻小说')));
        entry.append(makeCover(item, 'catalog-cover'), details, nodeWithText('span', '›'));
        row.append(entry);
        return row;
    }

    function renderWorks() {
        setMode();
        visibleCovers.disconnect();
        list.replaceChildren(...works.map(workRow));
        more.hidden = nextWorks < 0;
        message(works.length ? '' : mode === 'search' ? '没有搜到相关作品。' : '这个列表暂时没有作品。');
    }

    function renderFeed(key, data, append = false) {
        const section = byId('feed-' + key);
        const grid = section.querySelector('.feed-grid');
        if (!append) grid.replaceChildren();
        const items = key === 'latest' ? data.items.slice(0, 6) : data.items;
        const ids = new Set(Array.from(grid.children, card => card.dataset.work));
        const before = grid.childElementCount;
        for (const item of items) {
            if (ids.has(item.id)) continue;
            ids.add(item.id);
            const card = button('', () => openWork(item), 'feed-card');
            card.dataset.work = item.id;
            card.append(makeCover(item, 'feed-cover'), nodeWithText('strong', item.name));
            grid.append(card);
        }
        const footer = section.querySelector('.feed-status');
        footer.replaceChildren();
        if (!grid.childElementCount) footer.textContent = '暂时没有作品。';
        else if (key === 'popular' && data.next >= 0 && grid.childElementCount > before) {
            footer.append(button('加载更多人气推荐', () => loadFeed(key, data.next), 'secondary'));
        }
    }

    async function loadFeed(key, offset = 0) {
        const signal = request.signal;
        const section = byId('feed-' + key);
        const footer = section.querySelector('.feed-status');
        section.dataset.pending = offset;
        footer.textContent = '正在加载…';
        try {
            const data = await query('browse', { sort:key, offset }, signal);
            if (!signal.aborted) renderFeed(key, data, offset > 0);
        } catch {
            if (signal.aborted) return;
            if (!offset) section.querySelector('.feed-grid').replaceChildren();
            footer.replaceChildren('加载失败，', button('重试', () => loadFeed(key, offset)));
        } finally {
            if (!signal.aborted) {
                section.removeAttribute('aria-busy');
                delete section.dataset.pending;
            }
        }
    }

    function loadHome() {
        visibleCovers.disconnect();
        request = new AbortController();
        message('');
        list.replaceChildren();
        more.hidden = true;
        const home = byId('catalog-home');
        home.replaceChildren();
        for (const [key, title] of Object.entries(sections)) {
            const section = document.createElement('section');
            section.className = 'feed-section';
            section.id = 'feed-' + key;
            section.setAttribute('aria-busy', 'true');
            const top = document.createElement('header');
            top.append(nodeWithText('h3', title));
            if (key === 'latest') {
                const moreButton = button('更多', () => { feed = key; enter('feed'); reveal(1); });
                moreButton.setAttribute('aria-label', title + '更多');
                top.append(moreButton);
            }
            const grid = document.createElement('div');
            grid.className = 'feed-grid';
            if (key === 'latest') {
                for (let i = 0; i < 6; i++) {
                    const placeholder = document.createElement('span');
                    placeholder.className = 'feed-cover';
                    placeholder.setAttribute('aria-hidden', 'true');
                    grid.append(placeholder);
                }
            }
            const footer = document.createElement('div');
            footer.className = 'feed-status muted';
            footer.setAttribute('role', 'status');
            section.append(top, grid, footer);
            home.append(section);
            loadFeed(key);
        }
    }

    function syncFilters(items) {
        theme.replaceChildren(new Option('全部题材', ''), ...items.map(item => new Option(item.name, item.id)));
    }

    function renderPeriods() {
        const options = type === 'manga' ? mangaRanks : novelRanks;
        if (!options.some(([id]) => id === period)) period = options[0][0];
        byId('catalog-audience-label').hidden = type !== 'manga';
        byId('catalog-periods').replaceChildren(...options.map(([id, label]) => {
            const choice = button(label, () => { period = id; renderPeriods(); loadWorks(); }, '');
            choice.setAttribute('aria-pressed', String(id === period));
            return choice;
        }));
    }

    function loadWorks(offset = 0) {
        const action = mode === 'search' ? 'search' : mode === 'rank' ? 'rank' : 'browse';
        const params = action === 'search' ? { q:term, offset } : action === 'rank' ? { period, audience:audience.value, offset }
            : { sort:mode === 'feed' ? feed : order.value, theme:mode === 'category' ? theme.value : '', offset };
        if (!offset) {
            works = [];
            nextWorks = -1;
            renderWorks();
        }
        load(signal => query(action, params, signal), results => {
            const ids = new Set(works.map(item => item.id));
            const additional = results.items.filter(item => !ids.has(item.id));
            works.push(...additional);
            nextWorks = additional.length ? results.next : -1;
            renderWorks();
        }, mode === 'search' ? '正在搜索…' : '正在加载书源…');
    }

    function enter(page) {
        bangumi.clear();
        request?.abort();
        mode = page;
        work = null;
        setMode();
        catalog.scrollTop = 0;
        if (page === 'home') return loadHome();
        if (page === 'rank') renderPeriods();
        if (page === 'category') {
            syncFilters(themes.get(type) || []);
            if (!themes.has(type)) {
                const requestedType = type;
                query('themes', {}).then(data => {
                    themes.set(requestedType, data.items);
                    if (mode === 'category' && type === requestedType && !theme.value) syncFilters(data.items);
                }).catch(() => { /* The unfiltered list is still usable. */ });
            }
        }
        loadWorks();
    }

    function refreshSaved() {
        if (mode !== 'work' || !work) return;
        const saved = callbacks.saved(work.shelfId);
        saveButton.textContent = saved ? '✓ 已加入书架' : '＋ 加入书架';
        saveButton.setAttribute('aria-pressed', String(Boolean(saved)));
        updateReadingAction();
    }

    function firstReadable() {
        return chapters.find(item => !item.locked || callbacks.lookup(item.bookId));
    }

    function updateReadingAction() {
        resumeButton.disabled = !lastChapter && !firstReadable();
        resumeButton.textContent = lastChapter ? '继续阅读 · ' + lastChapter.name : '开始阅读';
    }

    saveButton.onclick = () => {
        const saved = callbacks.saved(work.shelfId);
        if (saved) return callbacks.removeBook(saved);
        const added = callbacks.saveWork({
            id:work.shelfId, catalogId:work.id, type, name:work.name,
            cover:work.cover, author:work.author, added:Date.now(), lastChapter,
        });
        if (added) callbacks.toast('已加入书架');
        refreshSaved();
    };

    function readChapter(item, book) {
        lastChapter = { id:item.id, name:item.name, bookId:book.id };
        const saved = callbacks.saved(work.shelfId);
        if (saved && saved.lastChapter?.bookId !== book.id) callbacks.saveWork({ ...saved, lastChapter });
        callbacks.openBook({ ...book, fromCatalog:true });
    }

    function continueChapter() {
        const saved = callbacks.lookup(lastChapter.bookId);
        if (saved) readChapter(lastChapter, saved);
        else openChapter(lastChapter);
    }
    resumeButton.onclick = () => {
        if (lastChapter) return continueChapter();
        const first = firstReadable();
        if (!first) return;
        const saved = callbacks.lookup(first.bookId);
        if (saved) readChapter(first, saved);
        else openChapter(first);
    };

    function openSaved(item, resume) {
        request?.abort();
        type = item.type;
        for (const option of types) option.setAttribute('aria-pressed', String(option.dataset.catalogType === type));
        screen = 'online';
        pane();
        openWork({ ...item, id:item.catalogId }, true, resume);
    }

    function openWork(item, fromShelf = false, resume = false) {
        bangumi.clear();
        previous = { mode, scroll:catalog.scrollTop, fromShelf };
        mode = 'work';
        work = { ...item, shelfId:'copycopy:' + type + ':' + item.id };
        lastChapter = callbacks.saved(work.shelfId)?.lastChapter;
        chapters = [];
        nextChapters = -1;
        selecting = false;
        selected.clear();
        setMode();
        catalog.scrollTop = 0;
        byId('catalog-work-title').textContent = item.name;
        byId('work-cover').replaceChildren(makeCover(item, 'feed-cover'));
        byId('work-byline').textContent = [item.author, type === 'manga' ? '漫画' : '轻小说'].filter(Boolean).join(' · ');
        refreshSaved();
        byId('catalog-summary').textContent = '';
        byId('source-info').hidden = true;
        byId('source-info').open = true;
        byId('work-date').hidden = true;
        byId('quick-chapters').scrollLeft = 0;
        byId('book-stats').replaceChildren();
        const backdrop = workPanel.querySelector('.book-backdrop');
        backdrop.replaceChildren();
        if (item.cover) {
            const image = new Image();
            image.alt = '';
            image.src = route('cover', { url:item.cover });
            backdrop.append(image);
        }
        byId('work-rating').replaceChildren();
        byId('catalog-group-label').hidden = true;
        renderChapters();
        reveal(1);
        needsDirectory = Boolean(resume && lastChapter);
        if (needsDirectory) continueChapter();
        else loadDirectory();
    }

    function loadDirectory() {
        needsDirectory = false;
        const current = work;
        load(signal => query('detail', { work:work.id }, signal), data => {
            work.name = data.name || work.name;
            titleBar.textContent = byId('catalog-work-title').textContent = work.name;
            byId('catalog-summary').textContent = data.summary || '';
            byId('source-info').hidden = !data.summary;
            group.replaceChildren(...data.groups.map(option => new Option(option.name, option.id)));
            byId('catalog-group-label').hidden = data.groups.length < 2;
            loadChapters();
        }, '正在加载作品…').then(() => {
            // Prefer the complete title from the work page, even if the listing truncated it.
            if (current === work && mode === 'work' && !catalog.hidden)
                bangumi.show(current.shelfId, () => current.name, { type, author:current.author, panel:workPanel });
        });
    }

    function updateSelection() {
        const toggle = byId('catalog-select');
        const batch = byId('catalog-batch');
        toggle.setAttribute('aria-pressed', String(selecting));
        toggle.textContent = selecting ? '取消选择' : '批量下载';
        batch.hidden = !selecting;
        batch.disabled = !selected.size;
        batch.textContent = selected.size ? '下载所选 (' + selected.size + ')' : '下载所选';
    }

    function renderChapters() {
        updateReadingAction();
        list.replaceChildren();
        byId('quick-select').hidden = !chapters.length;
        byId('catalog-select').hidden = !downloads.supported;
        byId('catalog-selection').hidden = !selecting;
        const quick = byId('quick-chapters');
        quick.replaceChildren();
        for (const item of chapters.slice(0, 24)) {
            const saved = callbacks.lookup(item.bookId);
            const entry = button(item.name, () => saved ? readChapter(item, saved) : openChapter(item));
            entry.disabled = !saved && Boolean(item.locked);
            if (lastChapter?.id === item.id) entry.setAttribute('aria-current', 'true');
            quick.append(entry);
        }
        updateSelection();
        for (const item of chapters) {
            const row = document.createElement('li');
            row.className = 'catalog-chapter';
            const saved = callbacks.lookup(item.bookId);
            const queued = downloads.task(item.bookId);
            row.append(nodeWithText('strong', item.name));
            if (saved) row.append(button('离线阅读', () => readChapter(item, saved), 'secondary'));
            else if (item.locked) row.append(nodeWithText('small', '需书源授权'));
            else if (selecting && !pending.has(queued?.state)) {
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.checked = selected.has(item.id);
                checkbox.setAttribute('aria-label', '选择 ' + item.name);
                checkbox.onchange = () => {
                    if (checkbox.checked) selected.add(item.id);
                    else selected.delete(item.id);
                    updateSelection();
                };
                row.append(checkbox);
            } else {
                row.append(button('在线阅读', () => openChapter(item), 'secondary'));
                if (pending.has(queued?.state)) row.append(nodeWithText('small', queued.state === 'queued' ? '排队中' : '下载中'));
                else row.append(button('下载', () => enqueue([item])));
            }
            list.append(row);
        }
        more.hidden = nextChapters < 0;
    }

    function loadChapters(offset = 0) {
        if (!offset) {
            chapters = [];
            selected.clear();
            nextChapters = -1;
            renderChapters();
        }
        load(signal => query('chapters', { work:work.id, group:group.value, offset }, signal), data => {
            chapters.push(...data.items);
            nextChapters = data.next;
            renderChapters();
            message(chapters.length ? '' : '这个分组没有可用内容。');
        }, '正在加载目录…');
    }

    function openChapter(item) {
        load(signal => query('preview', { work:work.id, chapter:item.id, title:work.name, name:item.name }, signal),
            book => readChapter(item, book), '正在打开…');
    }
    function enqueue(entries) {
        const queued = entries.filter(item => downloads.enqueue(type, work, item)).length;
        selected.clear();
        selecting = false;
        downloads.sync();
        renderChapters();
        message(queued === entries.length ? '已加入下载队列。' : '部分章节未入列，请到下载管理检查。');
    }

    function back() {
        if (screen === 'library') return false;
        if (mode === 'work' && !catalog.hidden) {
            bangumi.clear();
            request?.abort();
            if (previous.fromShelf) {
                go('library');
                return true;
            }
            mode = previous.mode;
            work = null;
            if (mode === 'home') {
                // Keep appended recommendations and restart only interrupted requests.
                setMode();
                list.replaceChildren();
                more.hidden = true;
                message('');
                request = new AbortController();
                for (const key of Object.keys(sections)) {
                    const pendingOffset = byId('feed-' + key).dataset.pending;
                    if (pendingOffset !== undefined) loadFeed(key, Number(pendingOffset));
                }
            } else renderWorks();
            catalog.scrollTop = previous.scroll;
            reveal(-1);
        } else if (screen === 'online' && mode !== 'home') {
            enter('home');
            reveal(-1);
        } else go('library');
        return true;
    }

    for (const tab of tabs) tab.onclick = () => go(tab.dataset.screen);
    for (const channel of channels) channel.onclick = () => enter(channel.dataset.screen);
    byId('open-catalog').hidden = !downloads.supported;
    navigation.querySelector('[data-screen="downloads"]').hidden = !downloads.supported;
    byId('catalog-back').onclick = back;
    byId('catalog-search').onsubmit = event => {
        event.preventDefault();
        term = keyword.value.trim();
        if (term) enter('search');
        keyword.blur();
    };
    group.onchange = () => loadChapters();
    theme.onchange = order.onchange = audience.onchange = () => loadWorks();
    more.onclick = () => mode === 'work' ? loadChapters(nextChapters) : loadWorks(nextWorks);
    byId('catalog-select').onclick = () => {
        selecting = !selecting;
        selected.clear();
        renderChapters();
        if (selecting) showDirectory();
    };
    byId('cancel-selection').onclick = () => byId('catalog-select').click();
    byId('catalog-batch').onclick = () => enqueue(chapters.filter(item => selected.has(item.id)));
    for (const tab of types) tab.onclick = () => {
        if (type === tab.dataset.catalogType) return;
        type = tab.dataset.catalogType;
        for (const option of types) option.setAttribute('aria-pressed', String(option === tab));
        enter(mode);
    };
    document.body.classList.add('has-navigation');
    pane();
    return {
        go, back, downloads, openSaved, refreshSaved,
        suspend() {
            entrance?.cancel();
            request?.abort();
            suspended = true;
            pane();
        },
        resume() {
            suspended = false;
            pane();
            if (screen === 'downloads') downloads.open();
            else if (mode === 'work') {
                message('');
                renderChapters();
                refreshSaved();
                if (needsDirectory) loadDirectory();
            }
        },
    };
}
