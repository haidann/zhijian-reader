import { fields, updateHero, setupSections, bookInfo, thumbnail } from './book-details.js';
import { nodeWithText as node } from './formats.js';

const ttl = 24 * 60 * 60 * 1000;
const valid = id => Number.isInteger(id) && id > 0 && id < 1e9;
const book = item => item?.type === 1 && valid(item.id);
const cacheKey = id => 'bgm.subject.' + id;

function button(label, action) {
    const el = node('button', label);
    el.type = 'button';
    el.className = 'quiet';
    el.onclick = action;
    return el;
}

const authorOf = item => item.author || fields(item, '作者')[0] || '';

function readCache(id) {
    try {
        const saved = JSON.parse(localStorage.getItem(cacheKey(id)));
        if (book(saved) && saved.id === id) return saved;
    } catch { /* Cache is optional. */ }
}

function cache(subject) {
    const { id, type, name, name_cn, summary, rating, date, volumes, images, collection, infobox, tags } = subject;
    try {
        const keys = Object.keys(localStorage).filter(key => key.startsWith('bgm.subject.'));
        if (keys.length >= 64 && !keys.includes(cacheKey(id))) {
            const oldest = keys.reduce((a,b) => (readCache(+a.slice(12))?.time || 0) < (readCache(+b.slice(12))?.time || 0) ? a : b);
            localStorage.removeItem(oldest);
        }
        localStorage.setItem(cacheKey(id), JSON.stringify({ id, type, name, name_cn,
            summary, platform:subject.platform, series:subject.series, author:authorOf(subject), date, volumes, images, collection, infobox,
            tags:tags?.slice(0,24), rating:{ score:rating?.score, total:rating?.total, rank:rating?.rank },
            time:Date.now(), version:2 }));
    } catch { /* Storage pressure must not prevent reading. */ }
}

export function bangumiCard(root, bridge) {
    let request;
    let view;
    function clear() {
        request?.abort();
        view?.abort();
        root.replaceChildren();
        root.hidden = true;
    }
    function show(key, title, online, type = online?.type) {
        clear();
        root.hidden = false;
        const binding = 'paper.bangumi.' + key;
        (online?.panel || root).dataset.currentSection = 'details';
        let id, matchedName, automatic = false;
        let keyword = title().trim().slice(0,250);
        try {
            const raw = bridge?.restoreState ? bridge.restoreState(binding) : localStorage.getItem(binding);
            const saved = JSON.parse(raw);
            id = saved?.bangumiSubjectId;
            matchedName = saved?.matchedName;
            automatic = saved?.automatic === true;
        } catch { /* An invalid binding can be replaced manually. */ }
        function start() {
            request?.abort();
            request = new AbortController();
            return request.signal;
        }
        async function query(route, params, signal) {
            const response = await fetch('/bangumi/' + route + '?' + new URLSearchParams(params), { signal, cache:'no-store' });
            if (!response.ok) throw Error('Bangumi unavailable');
            return response.json();
        }
        function bind(item, auto) {
            const name = (item.name_cn || item.name || '').slice(0,250);
            const value = JSON.stringify({ bangumiSubjectId:item.id, matchedName:name, automatic:auto });
            try {
                if (bridge?.storeState) {
                    if (!bridge.storeState(binding, value)) return false;
                } else localStorage.setItem(binding, value);
            } catch { return false; }
            id = item.id;
            matchedName = name;
            automatic = auto;
            return true;
        }
        async function candidates(term, signal) {
            const { rankBooks } = await import('./bangumi-match.js');
            if (signal.aborted) return [];
            const data = await query('search', { title:term }, signal);
            return rankBooks(term, data.data.filter(book).slice(0,10), type, online?.author);
        }
        async function autoMatch() {
            const signal = start();
            render(null, '正在匹配…', true);
            try {
                const { searchTitle } = await import('./bangumi-match.js');
                if (signal.aborted) return;
                keyword = searchTitle(title());
                const [best] = keyword ? await candidates(keyword, signal) : [];
                if (signal.aborted) return;
                if (!best || best.score < .8) return render();
                if (!bind(best.item, true)) return render(null, '保存匹配失败');
                await load();
            } catch {
                if (!signal.aborted) render(null, '匹配失败，请检查网络');
            }
        }
        function render(subject, note = '', matching = false) {
            view?.abort();
            view = new AbortController();
            const signal = view.signal;
            root.replaceChildren();
            const header = document.createElement('div');
            header.className = 'bgm-head';
            const choose = button(valid(id) ? '修改匹配' : '手动匹配', () => search(keyword, true));
            const match = document.createElement('div');
            match.className = 'bgm-match';
            match.append(node('small', valid(id) ? 'Bangumi · ' + (automatic ? '自动匹配' : '已匹配') + ' · #' + id : 'Bangumi'));
            const name = subject?.name_cn || subject?.name || matchedName;
            if (valid(id) && name) {
                const label = node('strong', name);
                label.className = 'bgm-title';
                match.append(label);
                const details = [subject?.name !== name && subject?.name, subject?.platform, subject?.series && '系列'];
                if (details.some(Boolean)) match.append(node('small', details.filter(Boolean).join(' · ')));
            }
            header.append(match, choose);
            if (online) updateHero(online.panel, subject, online);
            const panel = online?.panel || root;
            if (!online && subject) {
                const intro = document.createElement('div');
                intro.className = 'local-intro';
                const info = document.createElement('div');
                const count = subject.rating?.total;
                const ratings = Number.isInteger(count) ? ' · ' + count + ' 人评' : '';
                info.append(header, node('small', authorOf(subject)), node('p', subject.rating?.score > 0 && count !== 0
                    ? subject.rating.score + ' 分' + ratings : '暂无评分'));
                intro.append(thumbnail(subject.images?.common, subject.name), info);
                root.append(intro);
                for (const className of ['book-tabs', 'book-details', 'community']) {
                    const section = document.createElement('div');
                    section.className = className;
                    root.append(section);
                }
            }
            const content = online || !subject ? root : root.querySelector('.book-details');
            if (!subject || online) content.append(header);
            const sectionQuery = (online || subject) && setupSections(panel, valid(id) ? id : null, query, signal, matching);
            if (!valid(id)) {
                content.append(node('small', note || '未匹配到，暂无数据'));
                if (note.includes('失败')) content.append(button('重试', autoMatch));
                return;
            }
            if (note) content.append(node('small', note));
            if (note.includes('失败')) content.append(button('重试', load));
            if (subject) {
                if (online) content.append(node('h4', '简介'));
                bookInfo(content, subject, sectionQuery, signal);
            }
        }
        async function load() {
            const signal = start();
            if (!valid(id)) return render();
            const saved = readCache(id);
            const age = Date.now() - saved?.time;
            if (saved?.version === 2 && age >= 0 && age < ttl) return render(saved);
            render(saved, saved ? '已显示缓存，正在更新…' : '正在加载资料…');
            try {
                const data = await query('subject', { id }, signal);
                if (signal.aborted) return;
                if (!book(data) || data.id !== id) throw Error('Wrong subject');
                cache(data);
                render(data);
            } catch {
                if (!signal.aborted) render(saved, saved ? '更新失败，已显示缓存' : '资料加载失败');
            }
        }
        async function search(term, clean = false) {
            const signal = start();
            view?.abort();
            if (online) {
                online.panel.dataset.currentSection = 'details';
                setupSections(online.panel, null, query, signal);
            }
            const form = document.createElement('form');
            form.className = 'bgm-head';
            const input = document.createElement('input');
            input.maxLength = 250;
            input.value = term.trim().slice(0, 250);
            input.setAttribute('aria-label', '匹配书名');
            form.onsubmit = event => { event.preventDefault(); search(input.value); };
            form.append(input, button('搜索', () => search(input.value)), button('取消', load));
            const results = document.createElement('div');
            root.replaceChildren(form, results);
            if (!online) root.dataset.currentSection = 'details';
            const message = node('small', '正在搜索书籍…');
            results.append(message);
            if (!input.value) { message.textContent = '请输入书名'; return; }
            try {
                if (clean) {
                    const { searchTitle } = await import('./bangumi-match.js');
                    if (signal.aborted) return;
                    input.value = searchTitle(term);
                }
                const ranked = await candidates(input.value, signal);
                if (signal.aborted) return;
                message.textContent = ranked.length ? '请选择正确的作品' : '未匹配到，暂无数据';
                for (const { item } of ranked) {
                    const row = document.createElement('div');
                    row.className = 'bgm-row';
                    const cover = new Image();
                    cover.alt = '';
                    const src = item.images?.small || item.images?.grid;
                    if (src) cover.src = '/bangumi/cover?' + new URLSearchParams({ url:src });
                    const info = document.createElement('div');
                    info.append(node('strong', item.name_cn || item.name),
                        node('small', item.name || ''), node('small', (item.platform || '书籍') + (item.series ? ' · 系列' : '') + ' · #' + item.id));
                    const choose = button(item.id === id ? '当前匹配' : '确认绑定', () => {
                        if (signal.aborted) return;
                        if (!bind(item, false)) { message.textContent = '保存失败，请检查存储空间'; return; }
                        load();
                    });
                    choose.disabled = item.id === id;
                    row.append(cover, info, choose);
                    results.append(row);
                }
            } catch {
                if (!signal.aborted) message.textContent = '搜索失败，请稍后重试。';
            }
        }
        if (valid(id)) load();
        else autoMatch();
    }
    return { show, clear };
}
