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
            summary, rating:{ score:rating?.score, total:rating?.total }, time:Date.now() }));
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
        function external(section) {
            if (bridge?.openBangumi) bridge.openBangumi(String(id), section);
            else window.open('https://bgm.tv/subject/' + id + '/' + section, '_blank', 'noopener');
        }
        function render(subject, note = '') {
            const header = document.createElement('div');
            header.className = 'bgm-head';
            header.append(node('strong', 'Bangumi'), button(valid(id) ? '换绑' : '匹配 Bangumi', () => search(title())));
            root.replaceChildren(header);
            if (!valid(id)) {
                root.append(node('small', '点匹配时仅发送书名，不上传书籍文件。'));
                return;
            }
            if (subject) {
                const { score, total } = subject.rating || {};
                const rating = Number.isFinite(score) && score > 0 && total !== 0
                    ? score.toFixed(1) + ' 分' + (Number.isInteger(total) ? ' · ' + total + ' 人评分' : '') : '暂无评分';
                root.append(node('strong', subject.name_cn || subject.name || '#' + id), node('p', rating));
                const summary = node('p', subject.summary?.trim() || '暂无简介');
                summary.className = 'bgm-summary';
                root.append(summary);
                if (summary.scrollHeight > summary.clientHeight + 1) {
                    const more = button('展开简介', () => {
                        more.textContent = summary.classList.toggle('expanded') ? '收起简介' : '展开简介';
                    });
                    root.append(more);
                }
            }
            if (note) root.append(node('small', note));
            root.append(button('短评 ↗', () => external('comments')), button('长评 ↗', () => external('reviews')));
            if (note.includes('失败')) root.append(button('重试', load));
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
                        const value = JSON.stringify({ bangumiSubjectId:item.id });
                        try {
                            if (bridge?.storeState) {
                                if (!bridge.storeState(binding, value)) throw Error('Not saved');
                            } else localStorage.setItem(binding, value);
                        } catch { message.textContent = '保存失败，请检查存储空间'; return; }
                        id = item.id;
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
            root.hidden = true;
            const normalize = value => String(value || '').normalize('NFKC').trim().toLowerCase();
            const keyword = title().trim();
            try {
                const data = await query('search', { title:keyword }, signal);
                if (signal.aborted) return;
                const candidates = data.data.filter(item => {
                    if (!book(item) || item.series !== true) return false;
                    if (item.platform !== (online.type === 'manga' ? '漫画' : '小说')) return false;
                    const values = field => (item.infobox || []).filter(row => row.key === field)
                        .flatMap(row => Array.isArray(row.value) ? row.value.map(v => v.v) : [row.value]);
                    const names = [item.name, item.name_cn, ...values('别名')];
                    if (!names.some(name => normalize(name) === normalize(keyword))) return false;
                    const authors = values('作者');
                    return !online.author || !authors.length || authors.some(a => normalize(a) === normalize(online.author));
                });
                if (candidates.length === 1) {
                    const value = JSON.stringify({ bangumiSubjectId:candidates[0].id });
                    if (bridge?.storeState) {
                        if (!bridge.storeState(binding, value)) throw Error('Binding unavailable');
                    } else localStorage.setItem(binding, value);
                    id = candidates[0].id;
                }
            } catch { /* Manual lookup remains available offline. */ }
            if (signal.aborted) return;
            root.hidden = false;
            load();
        }
        if (online && !valid(id)) matchOnline();
        else load();
    }
    return { show, clear };
}
