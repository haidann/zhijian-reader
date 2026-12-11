import { nodeWithText } from './formats.js';
import { downloadPanel } from './downloads.js';

const byId = id => document.getElementById(id);
const route = (action, values) => '/catalog/' + action + '?' + new URLSearchParams(values);
const names = { home:'首页', category:'分类', rank:'排行榜', search:'搜索' };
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
    const navigation = byId('paper-navigation');
    const tabs = Array.from(navigation.querySelectorAll('[data-screen]'));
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
    const feeds = new Map();
    let screen = 'library';
    let mode = 'home';
    let type = 'manga';
    let period = 'day';
    let feed = 'latest';
    let term = '';
    let work;
    let previous;
    let works = [];
    let chapters = [];
    let nextWorks = -1;
    let nextChapters = -1;
    let selecting = false;
    const selected = new Set();
    let request;
    let suspended = false;
    const downloads = downloadPanel(bridge, {
        ...callbacks, changed() { if (mode === 'work' && !catalog.hidden) renderChapters(); },
    });

    function message(text) { status.textContent = text; }

    async function query(action, values, signal) {
        const response = await fetch(route(action, { type, ...values }), { signal, cache:'no-store' });
        if (!response.ok) throw new Error('书源请求失败，请检查网络。');
        const data = await response.json();
        if (data.error) throw new Error(data.error);
        if (signal.aborted && data.online) bridge?.closeCatalog?.(data.online);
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
        navigation.hidden = !downloads.supported || suspended;
        for (const tab of tabs) tab.setAttribute('aria-current', tab.dataset.screen === screen ? 'page' : 'false');
    }

    function go(page) {
        request?.abort();
        screen = page;
        suspended = false;
        pane();
        if (page === 'downloads') downloads.open();
        else if (page !== 'library') enter(page);
    }

    function setMode() {
        byId('catalog-work').hidden = mode !== 'work';
        byId('catalog-browse').hidden = mode === 'work';
        byId('catalog-search').hidden = mode !== 'home' && mode !== 'search';
        byId('catalog-filters').hidden = mode !== 'category';
        byId('catalog-rank').hidden = mode !== 'rank';
        byId('catalog-home').hidden = mode !== 'home';
        byId('catalog-back').hidden = !['work','feed','search'].includes(mode);
        byId('catalog-title').textContent = mode === 'feed' ? sections[feed]
            : mode === 'work' ? (type === 'manga' ? '漫画目录' : '轻小说目录') : names[mode];
    }

    function makeCover(item, style) {
        const cover = document.createElement('span');
        cover.className = style;
        cover.append(nodeWithText('span', item.name.trim().slice(0, 1)));
        cover.setAttribute('aria-hidden', 'true');
        if (item.cover) {
            const img = new Image();
            img.alt = '';
            img.loading = 'lazy';
            img.src = route('cover', { url:item.cover });
            img.onerror = () => img.remove();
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
        list.replaceChildren(...works.map(workRow));
        more.hidden = nextWorks < 0;
        message(works.length ? '' : mode === 'search' ? '没有搜到相关作品。' : '这个列表暂时没有作品。');
    }

    function renderHome(feedsForType) {
        setMode();
        list.replaceChildren();
        more.hidden = true;
        const home = byId('catalog-home');
        home.replaceChildren();
        for (const [key, title] of Object.entries(sections)) {
            if (!feedsForType[key]?.length) continue;
            const section = document.createElement('section');
            section.className = 'feed-section';
            const top = document.createElement('header');
            const moreButton = button('更多', () => { feed = key; enter('feed'); });
            moreButton.setAttribute('aria-label', title + '更多');
            top.append(nodeWithText('h3', title), moreButton);
            section.append(top);
            const rail = document.createElement('div');
            rail.className = 'feed-rail';
            for (const item of feedsForType[key].slice(0, 8)) {
                const card = button('', () => openWork(item), 'feed-card');
                card.append(makeCover(item, 'feed-cover'), nodeWithText('strong', item.name));
                rail.append(card);
            }
            section.append(rail);
            home.append(section);
        }
        message(home.childElementCount ? '' : '首页暂时没有可用作品。');
    }

    function loadHome() {
        const cached = feeds.get(type);
        if (cached) return renderHome(cached);
        byId('catalog-home').replaceChildren();
        list.replaceChildren();
        more.hidden = true;
        const keys = Object.keys(sections);
        load(async signal => {
            const output = {};
            const results = await Promise.allSettled(keys.map(sort => query('browse', { sort }, signal)));
            results.forEach((result, index) => {
                if (result.status === 'fulfilled') output[keys[index]] = result.value.items;
            });
            if (!Object.keys(output).length) throw new Error('书源暂不可用，请检查网络。');
            return output;
        }, data => {
            if (Object.keys(data).length === keys.length) feeds.set(type, data);
            renderHome(data);
        }, '正在加载首页…');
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

    function loadWorks(offset = 0, includeThemes = false) {
        const action = mode === 'search' ? 'search' : mode === 'rank' ? 'rank' : 'browse';
        const params = action === 'search' ? { q:term, offset } : action === 'rank' ? { period, audience:audience.value, offset }
            : { sort:mode === 'feed' ? feed : order.value, theme:mode === 'category' ? theme.value : '', offset };
        if (!offset) {
            works = [];
            nextWorks = -1;
            renderWorks();
        }
        load(async signal => {
            const entries = query(action, params, signal);
            if (!includeThemes) return { results:await entries };
            const [results, choices] = await Promise.allSettled([entries, query('themes', {}, signal)]);
            if (results.status === 'rejected') throw results.reason;
            return { results:results.value, choices:choices.value?.items };
        }, ({ results, choices }) => {
            if (choices) {
                themes.set(type, choices);
                syncFilters(choices);
            }
            const ids = new Set(works.map(item => item.id));
            const additional = results.items.filter(item => !ids.has(item.id));
            works.push(...additional);
            nextWorks = additional.length ? results.next : -1;
            renderWorks();
        }, mode === 'search' ? '正在搜索…' : '正在加载书源…');
    }

    function enter(page) {
        request?.abort();
        mode = page;
        work = null;
        setMode();
        catalog.scrollTop = 0;
        if (page === 'home') return loadHome();
        if (page === 'rank') renderPeriods();
        if (page === 'category') syncFilters(themes.get(type) || []);
        loadWorks(0, page === 'category' && !themes.has(type));
    }

    function openWork(item) {
        previous = { mode, scroll:catalog.scrollTop };
        mode = 'work';
        work = { ...item };
        chapters = [];
        nextChapters = -1;
        selecting = false;
        selected.clear();
        setMode();
        catalog.scrollTop = 0;
        byId('catalog-work-title').textContent = item.name;
        byId('catalog-summary').textContent = '';
        byId('catalog-group-label').hidden = true;
        renderChapters();
        load(signal => query('detail', { work:item.id }, signal), data => {
            work.name = data.name || work.name;
            byId('catalog-work-title').textContent = work.name;
            byId('catalog-summary').textContent = data.summary || '';
            group.replaceChildren(...data.groups.map(option => new Option(option.name, option.id)));
            byId('catalog-group-label').hidden = data.groups.length < 2;
            loadChapters();
        }, '正在加载作品…');
    }

    function updateSelection() {
        const toggle = byId('catalog-select');
        const batch = byId('catalog-batch');
        toggle.setAttribute('aria-pressed', String(selecting));
        toggle.textContent = selecting ? '完成选择' : '多选';
        batch.hidden = !selecting;
        batch.disabled = !selected.size;
        batch.textContent = selected.size ? '下载所选 (' + selected.size + ')' : '下载所选';
    }

    function renderChapters() {
        list.replaceChildren();
        byId('catalog-selection').hidden = !chapters.length;
        updateSelection();
        for (const item of chapters) {
            const row = document.createElement('li');
            row.className = 'catalog-chapter';
            const saved = callbacks.lookup(item.bookId);
            const queued = downloads.task(item.bookId);
            row.append(nodeWithText('strong', item.name));
            if (saved) row.append(button('离线阅读', () => read(saved), 'secondary'));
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

    function read(book) { callbacks.openBook({ ...book, fromCatalog:true }); }
    function openChapter(item) {
        load(signal => query('preview', { work:work.id, chapter:item.id, title:work.name, name:item.name }, signal), read, '正在打开…');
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
            request?.abort();
            mode = previous.mode;
            work = null;
            if (mode === 'home') { setMode(); loadHome(); }
            else renderWorks();
            catalog.scrollTop = previous.scroll;
        } else if (screen === 'home' && mode !== 'home') enter('home');
        else go('library');
        return true;
    }

    for (const tab of tabs) tab.onclick = () => go(tab.dataset.screen);
    const launch = byId('open-catalog');
    launch.hidden = !downloads.supported;
    launch.onclick = () => go('home');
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
    };
    byId('catalog-batch').onclick = () => enqueue(chapters.filter(item => selected.has(item.id)));
    for (const tab of types) tab.onclick = () => {
        if (type === tab.dataset.catalogType) return;
        type = tab.dataset.catalogType;
        for (const option of types) option.setAttribute('aria-pressed', String(option === tab));
        enter(mode);
    };
    document.body.classList.toggle('has-navigation', downloads.supported);
    pane();
    return {
        go, back, downloads,
        suspend() { suspended = true; pane(); },
        resume() {
            suspended = false;
            pane();
            if (screen === 'downloads') downloads.open();
            else if (mode === 'work') { message(''); renderChapters(); }
        },
    };
}
