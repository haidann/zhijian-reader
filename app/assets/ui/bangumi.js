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

let simplify;
async function matchSeries(items, keyword, online) {
    const { Converter } = await import('./vendor/opencc.js');
    simplify ||= Converter({ from:'t', to:'cn' });
    const normalize = value => simplify(String(value || '').normalize('NFKC').trim().toLowerCase());
    const title = normalize(keyword);
    if (!title) return;
    const eligible = items.filter(item => {
        if (!book(item) || item.series !== true) return false;
        if (item.platform !== (online.type === 'manga' ? '漫画' : '小说')) return false;
        return [item.name, item.name_cn, ...fields(item, '别名')].some(name => normalize(name) === title);
    });
    if (online.author) {
        const matches = eligible.filter(item => fields(item, '作者').some(a => normalize(a) === normalize(online.author)));
        if (matches.length === 1) return matches[0];
        if (eligible.length === 1 && authorOf(eligible[0])) return;
    }
    if (eligible.length === 1) return eligible[0];
}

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
            summary, author:authorOf(subject), date, volumes, images, collection, infobox,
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
    function show(key, title, online) {
        clear();
        root.hidden = false;
        const binding = 'paper.bangumi.' + key;
        (online?.panel || root).dataset.currentSection = 'details';
        let id;
        try {
            const raw = bridge?.restoreState ? bridge.restoreState(binding) : localStorage.getItem(binding);
            id = JSON.parse(raw)?.bangumiSubjectId;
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
        function bind(item) {
            const value = JSON.stringify({ bangumiSubjectId:item.id });
            if (bridge?.storeState) {
                if (!bridge.storeState(binding, value)) throw Error('Binding unavailable');
            } else localStorage.setItem(binding, value);
            id = item.id;
        }
        function render(subject, note = '') {
            view?.abort();
            view = new AbortController();
            const signal = view.signal;
            root.replaceChildren();
            const header = document.createElement('div');
            header.className = 'bgm-head';
            const choose = button(valid(id) ? '换绑' : '匹配 Bangumi', () => search(title()));
            header.append(node('strong', subject ? '简介' : 'Bangumi'), choose);
            if (online) {
                header.hidden = Boolean(subject);
                updateHero(online.panel, subject, online);
            }
            const panel = online?.panel || root;
            if (!online && subject) {
                const intro = document.createElement('div');
                intro.className = 'local-intro';
                const title = node('strong', subject.name_cn || subject.name || '#' + id);
                const info = document.createElement('div');
                const count = subject.rating?.total;
                const ratings = Number.isInteger(count) ? ' · ' + count + ' 人评' : '';
                info.append(title, node('small', authorOf(subject)), node('p', subject.rating?.score > 0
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
            content.append(header);
            const sectionQuery = (online || subject) && setupSections(panel, valid(id) ? id : null, query, signal);
            if (!valid(id)) {
                content.append(node('small', online ? note || '未找到唯一匹配的书籍系列，可手动选择。'
                    : '点匹配时仅发送书名，不上传书籍文件。'));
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
        async function search(keyword) {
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
            input.value = keyword.trim().slice(0, 250);
            input.setAttribute('aria-label', '匹配书名');
            form.onsubmit = event => { event.preventDefault(); search(input.value); };
            form.append(input, button('搜索', () => search(input.value)), button('取消', load));
            const results = document.createElement('div');
            root.replaceChildren(form, results);
            const message = node('small', '正在搜索书籍…');
            results.append(message);
            if (!input.value) { message.textContent = '请输入书名'; return; }
            try {
                const data = await query('search', { title:input.value }, signal);
                if (signal.aborted) return;
                const items = data.data.filter(book).sort((a,b) => Number(!!b.series) - Number(!!a.series)).slice(0,5);
                message.textContent = items.length ? '请选择书籍并确认绑定' : '没有匹配的书籍，试试其他书名。';
                for (const item of items) {
                    const row = document.createElement('div');
                    row.className = 'bgm-row';
                    const cover = new Image();
                    cover.alt = '';
                    const src = item.images?.small || item.images?.grid;
                    if (src) cover.src = '/bangumi/cover?' + new URLSearchParams({ url:src });
                    const info = document.createElement('div');
                    info.append(node('strong', item.name_cn || item.name),
                        node('small', item.name || ''), node('small', (item.platform || '书籍') + (item.series ? ' · 系列' : '') + ' · #' + item.id));
                    row.append(cover, info, button('确认绑定', () => {
                        if (signal.aborted) return;
                        try { bind(item); }
                        catch { message.textContent = '保存失败，请检查存储空间'; return; }
                        load();
                    }));
                    results.append(row);
                }
            } catch {
                if (!signal.aborted) message.textContent = '搜索失败，请稍后重试。';
            }
        }
        async function matchOnline() {
            const signal = start();
            setupSections(online.panel, null, query, signal, true);
            root.replaceChildren(node('small', '正在匹配 Bangumi 书籍…'));
            const keyword = title().trim();
            try {
                const data = await query('search', { title:keyword }, signal);
                if (signal.aborted) return;
                const match = await matchSeries(data.data, keyword, online);
                if (signal.aborted) return;
                if (match) bind(match);
                load();
            } catch {
                if (!signal.aborted) render(null, '自动匹配失败，仍可阅读或手动查询。');
            }
        }
        if (online && !valid(id)) matchOnline();
        else load();
    }
    return { show, clear };
}
