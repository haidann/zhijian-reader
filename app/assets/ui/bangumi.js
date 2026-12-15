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

function fields(item, key) {
    return (item.infobox || []).filter(row => row.key === key)
        .flatMap(row => Array.isArray(row.value) ? row.value.map(entry => entry.v) : [row.value])
        .filter(value => typeof value === 'string' && value.trim());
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
    const { id, type, name, name_cn, summary, rating } = subject;
    try {
        const keys = Object.keys(localStorage).filter(key => key.startsWith('bgm.subject.'));
        if (keys.length >= 64 && !keys.includes(cacheKey(id))) {
            const oldest = keys.reduce((a,b) => (readCache(+a.slice(12))?.time || 0) < (readCache(+b.slice(12))?.time || 0) ? a : b);
            localStorage.removeItem(oldest);
        }
        localStorage.setItem(cacheKey(id), JSON.stringify({ id, type, name, name_cn,
            summary, author:authorOf(subject), rating:{ score:rating?.score, total:rating?.total }, time:Date.now() }));
    } catch { /* Storage pressure must not prevent reading. */ }
}

export function bangumiCard(root, bridge) {
    let request;
    function clear() {
        request?.abort();
        root.replaceChildren();
        root.hidden = true;
    }
    function show(key, title, online) {
        clear();
        root.hidden = false;
        const binding = 'paper.bangumi.' + key;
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
        function reviews(section) {
            if (bridge?.openBangumi) bridge.openBangumi(String(id), section);
            else root.append(node('small', '请在纸间 Android 应用内查看评论。'));
        }
        function render(subject, note = '') {
            const header = document.createElement('div');
            header.className = 'bgm-head';
            const heading = online && subject ? '作品简介' : 'Bangumi';
            const choose = button(valid(id) ? '换绑' : '匹配 Bangumi', () => search(title()));
            header.append(node('strong', heading));
            if (online && subject) {
                const options = document.createElement('details');
                const toggle = node('summary', '⋯');
                toggle.setAttribute('aria-label', 'Bangumi 资料选项');
                options.append(toggle, choose);
                header.append(options);
            } else header.append(choose);
            root.replaceChildren(header);
            if (!valid(id)) {
                root.append(node('small', online ? note || '未找到唯一匹配的书籍系列，可手动选择。'
                    : '点匹配时仅发送书名，不上传书籍文件。'));
                return;
            }
            if (!subject) online?.details();
            if (subject) {
                const { score, total } = subject.rating || {};
                const rating = Number.isFinite(score) && score > 0 && total !== 0
                    ? score.toFixed(1) + ' 分' + (Number.isInteger(total) ? ' · ' + total + ' 人评分' : '') : '暂无评分';
                if (online) online.details(subject, authorOf(subject), rating);
                else root.append(node('strong', subject.name_cn || subject.name || '#' + id), node('p', rating));
                const summary = node('p', subject.summary?.trim() || '暂无简介');
                summary.className = 'bgm-summary';
                root.append(summary);
                if (summary.scrollHeight > summary.clientHeight + 1) {
                    const more = button('展开简介', () => {
                        const expanded = summary.classList.toggle('expanded');
                        more.textContent = expanded ? '收起简介' : '展开简介';
                        more.setAttribute('aria-expanded', String(expanded));
                    });
                    more.setAttribute('aria-expanded', 'false');
                    root.append(more);
                }
            }
            if (note) root.append(node('small', note));
            if (note.includes('失败')) root.append(button('重试', load));
            const sections = document.createElement('div');
            sections.className = 'work-sections';
            if (online) {
                const directory = button('目录', online.directory);
                directory.setAttribute('aria-current', 'page');
                sections.append(directory);
            }
            sections.append(button('短评', () => reviews('comments')), button('长评', () => reviews('reviews')));
            root.append(sections);
        }
        async function load() {
            const signal = start();
            if (!valid(id)) return render();
            const saved = readCache(id);
            const age = Date.now() - saved?.time;
            if (saved && age >= 0 && age < ttl) return render(saved);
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
