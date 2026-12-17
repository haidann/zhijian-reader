import { nodeWithText as node } from './formats.js';

function element(tag, className, text = '') {
    const el = node(tag, text);
    el.className = className;
    return el;
}

function action(label, click) {
    const el = element('button', 'quiet', label);
    el.type = 'button';
    el.onclick = click;
    return el;
}

export function fields(item, key) {
    return (item.infobox || []).filter(row => row.key === key)
        .flatMap(row => Array.isArray(row.value) ? row.value.map(entry => entry.v) : [row.value])
        .filter(value => typeof value === 'string' && value.trim());
}

export function thumbnail(src, label = '') {
    const holder = element('span', 'detail-picture', label.slice(0, 1));
    if (src) {
        const image = new Image();
        image.alt = '';
        image.loading = 'lazy';
        image.onerror = () => image.remove();
        image.src = '/bangumi/cover?' + new URLSearchParams({ url:src });
        holder.append(image);
    }
    holder.setAttribute('aria-hidden', 'true');
    return holder;
}

function stars(score) {
    const stars = element('span', 'book-stars', '★★★★★');
    stars.setAttribute('aria-label', score + ' 分，满分 10 分');
    stars.setAttribute('role', 'img');
    stars.style.setProperty('--filled', Math.min(100, score * 10) + '%');
    return stars;
}

function ratingLine(rating = {}) {
    const line = element('div', 'book-score');
    if (!(rating.score > 0) || rating.total === 0) {
        line.append(node('small', '暂无评分'));
        return line;
    }
    const detail = element('div', 'score-detail');
    const count = Number.isInteger(rating.total) ? rating.total + ' 人评' : '';
    const rank = rating.rank > 0 ? '#' + rating.rank : '';
    detail.append(stars(rating.score), node('small', [count, rank].filter(Boolean).join('  |  ')));
    line.append(node('strong', Number(rating.score).toFixed(1)), detail);
    return line;
}

export function updateHero(panel, subject, online) {
    const date = panel.querySelector('#work-date');
    const month = /^([1-9]\d{3})-(0[1-9]|1[0-2])/.exec(subject?.date);
    date.hidden = !month;
    if (month) date.textContent = month[1] + ' 年 ' + Number(month[2]) + ' 月';
    const author = online.author || subject?.author || fields(subject || {}, '作者')[0];
    const kind = online.type === 'manga' ? '漫画' : '轻小说';
    const status = fields(subject || {}, '连载结束').length ? '已完结' : kind;
    const volumes = subject?.volumes > 0 ? subject.volumes + ' 卷' : '';
    panel.querySelector('#work-byline').textContent = [status, volumes, author].filter(Boolean).join(' · ');
    const rating = panel.querySelector('#work-rating');
    rating.replaceChildren();
    if (subject) rating.append(ratingLine(subject.rating));
    const stats = panel.querySelector('#book-stats');
    stats.replaceChildren();
    const collection = subject?.collection;
    if (collection) {
        const values = [collection.wish,collection.collect,collection.doing,collection.on_hold,collection.dropped];
        if (values.every(Number.isInteger)) {
            stats.append(node('b', values.reduce((sum, n) => sum + n, 0)), ' 收藏 / ',
                node('b', collection.doing), ' 在读 / ', node('b', collection.dropped), ' 抛弃');
        }
    }
    panel.querySelector('#source-info').open = !subject?.summary?.trim();
    if (panel.querySelector('#work-cover .detail-picture')) {
        panel.querySelector('#work-cover').replaceChildren();
        panel.querySelector('.book-backdrop').replaceChildren();
    }
    if (!panel.querySelector('#work-cover img') && subject?.images?.common) {
        const src = subject.images.common;
        panel.querySelector('#work-cover').replaceChildren(thumbnail(src,subject.name));
        panel.querySelector('.book-backdrop').replaceChildren(thumbnail(src));
    }
}

function expandable(container, text, lines = 5) {
    const body = element('p', 'folded-text', text);
    body.style.setProperty('--lines', String(lines));
    container.append(body);
    const toggle = action('显示更多', () => {
        const expanded = body.classList.toggle('expanded');
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.textContent = expanded ? '显示更少' : '显示更多';
    });
    toggle.className = 'quiet text-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    container.append(toggle);
    const measure = () => {
        if (!body.classList.contains('expanded')) toggle.hidden = body.scrollHeight <= body.clientHeight + 1;
    };
    measure();
    return { body, measure };
}

function relatedSection(container, kind, heading, query, signal) {
    const section = element('section', 'detail-group');
    const items = element('div', 'detail-' + kind);
    section.append(node('h4', heading), items);
    container.append(section);
    async function load() {
        items.replaceChildren(node('small', '正在加载…'));
        try {
            const response = await query(kind);
            if (signal.aborted) return;
            const data = response.data.filter(item => item.name && (kind !== 'subjects' || item.type === 1));
            items.replaceChildren();
            if (!data.length) return section.remove();
            for (const item of data.slice(0, 30)) {
                const title = item.name_cn || item.name;
                const card = element('div', 'related-entry');
                if (kind === 'persons') card.append(node('small', item.relation));
                else card.append(thumbnail(item.images?.small || item.images?.grid, title));
                card.append(node('span', title));
                if (kind !== 'persons') card.append(node('small', item.relation));
                items.append(card);
            }
        } catch {
            if (!signal.aborted) items.replaceChildren(action('加载失败，重试', load));
        }
    }
    const watcher = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting) || signal.aborted) return;
        watcher.disconnect();
        load();
    }, { rootMargin:'160px' });
    watcher.observe(section);
    signal.addEventListener('abort', () => watcher.disconnect(), { once:true });
}

export function bookInfo(container, subject, query, signal) {
    const { body, measure } = expandable(container, subject.summary?.trim() || '暂无简介');
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    signal.addEventListener('abort', () => observer.disconnect(), { once:true });
    const tags = element('div', 'detail-tags');
    const names = [...new Set((subject.tags || []).map(t => t.name).filter(Boolean))];
    for (const name of names.slice(0, 24)) tags.append(node('span', name));
    if (tags.children.length) container.append(tags);
    if (tags.children.length > 10) {
        const extra = Array.from(tags.children).slice(10);
        const more = action('显示更多标签', () => {
            const expanded = more.getAttribute('aria-expanded') !== 'true';
            more.setAttribute('aria-expanded', String(expanded));
            more.textContent = expanded ? '收起标签' : '显示更多标签';
            for (const tag of extra) tag.hidden = !expanded;
        });
        for (const tag of extra) tag.hidden = true;
        more.className = 'quiet text-toggle';
        more.setAttribute('aria-expanded','false');
        container.append(more);
    }
    const info = element('dl', 'book-facts');
    function field(label, value) {
        if (value) info.append(node('dt', label), node('dd', value));
    }
    field('原名', subject.name);
    for (const key of ['作者','原作','作画','插图','出版社','连载杂志']) field(key, fields(subject, key).join(' / '));
    field('发售日', subject.date || fields(subject, '发售日')[0]);
    field('册数', subject.volumes > 0 ? subject.volumes + ' 卷' : fields(subject, '册数')[0]);
    field('话数', fields(subject, '话数')[0]);
    field('别名', fields(subject, '别名').join(' / '));
    if (info.children.length) container.append(node('h4', '作品信息'), info);
    relatedSection(container,'characters','角色',query,signal);
    relatedSection(container,'persons','创作与出版',query,signal);
    relatedSection(container,'subjects','关联书籍',query,signal);
    container.append(element('small','book-credit','资料来自 Bangumi · #' + subject.id));
}

function commentRow(item, longForm, query, signal) {
    const row = element('article', 'review-row');
    const user = item.user || {};
    const name = user.nickname || user.username || '匿名';
    const entry = item.entry;
    const body = element('div','review-copy');
    const byline = element('div','review-byline');
    byline.append(node('span', name));
    if (!longForm && item.rate > 0) byline.append(stars(item.rate));
    body.append(byline);
    if (longForm) body.append(node('strong', entry.title));
    const text = node('p', longForm ? entry.summary : item.comment);
    body.append(text);
    if (longForm) {
        const read = action('展开长评', async () => {
            read.disabled = true;
            read.textContent = '正在加载…';
            try {
                const blog = await query('blog', { id:entry.id });
                if (signal.aborted) return;
                if (!blog.public || blog.id !== entry.id || !blog.content) throw Error('Unavailable');
                text.textContent = blog.content;
                read.remove();
            } catch {
                if (signal.aborted) return;
                read.disabled = false;
                read.textContent = '长评加载失败，重试';
            }
        });
        body.append(read);
    }
    const stamp = longForm ? entry.createdAt : item.updatedAt;
    const date = stamp > 0 ? new Date(stamp * 1000).toLocaleDateString('zh-CN') + ' · ' : '';
    body.append(node('small', date + 'Bangumi'));
    row.append(thumbnail(user.avatar?.small || user.avatar?.medium, name), body);
    return row;
}

export function setupSections(panel, id, fetchData, signal, matching = false) {
    const tabs = panel.querySelector('.book-tabs');
    const details = panel.querySelector('.book-details');
    const community = panel.querySelector('.community');
    const scroll = panel.closest('#catalog,dialog');
    const lists = new Map();
    tabs.replaceChildren();
    details.hidden = false;
    community.hidden = true;
    community.replaceChildren();
    const query = (route, params = {}) => fetchData(route, { id, ...params }, signal);
    function loadSection(section) {
        const entries = element('div', 'review-feed');
        const status = element('div', 'review-state');
        status.setAttribute('role', 'status');
        const block = element('section','review-page');
        block.append(entries, status);
        let offset = 0;
        const longForm = section === 'reviews';
        async function next() {
            status.replaceChildren(node('small', '正在加载…'));
            try {
                const { data, total } = await query(section, { offset });
                if (signal.aborted) return;
                if (!Array.isArray(data)) throw Error('Unavailable');
                const batch = document.createDocumentFragment();
                for (const item of data) {
                    if (longForm ? !item.entry?.public : !item.comment?.trim()) continue;
                    batch.append(commentRow(item, longForm, query, signal));
                }
                entries.append(batch);
                offset += data.length;
                status.replaceChildren();
                if (data.length && offset < total) status.append(action('加载更多', next));
                else if (!entries.children.length) status.textContent = longForm ? '暂无公开长评' : '暂无公开评价';
            } catch {
                if (!signal.aborted) status.replaceChildren(node('small','Bangumi 加载失败'), action('重试', next));
            }
        }
        if (id) next();
        else status.textContent = matching ? '正在匹配 Bangumi 书籍…' : '未匹配到，暂无数据';
        return block;
    }
    function select(section) {
        panel.dataset.currentSection = section;
        const anchor = panel.querySelector('.book-hero,.local-intro');
        const boundary = anchor.getBoundingClientRect().bottom - scroll.getBoundingClientRect().top + scroll.scrollTop - 52;
        const position = Math.max(0, Math.min(scroll.scrollTop, boundary));
        for (const button of tabs.children) button.setAttribute('aria-pressed', String(button.dataset.section === section));
        details.hidden = section !== 'details';
        community.hidden = !details.hidden;
        if (details.hidden) {
            if (!lists.has(section)) lists.set(section, loadSection(section));
            community.replaceChildren(lists.get(section));
        }
        scroll.scrollTop = position;
    }
    for (const [section,label] of [['details','详情'],['comments','评价'],['reviews','讨论']]) {
        const control = action(label, () => select(section));
        control.dataset.section = section;
        control.setAttribute('aria-pressed', String(section === 'details'));
        tabs.append(control);
    }
    if (panel.dataset.currentSection && panel.dataset.currentSection !== 'details') {
        select(panel.dataset.currentSection);
    }
    return query;
}
