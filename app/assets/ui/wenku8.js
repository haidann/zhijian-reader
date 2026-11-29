const ORIGIN = 'https://www.wenku8.net';
const BOOK_ID = /^[1-9]\d{0,8}$/;
const DETAIL_PATH = /^\/book\/([1-9]\d{0,8})\.htm$/;
const CHAPTER_PATH = /^\/novel\/(\d{1,6})\/([1-9]\d{0,8})\/(index|[1-9]\d{0,9})\.htm$/;
const pending = new Map();
let sequence = 0;

const tidy = value => (value ?? '').replace(/\s+/gu, ' ').trim();
const text = (container, selector) => tidy(container.querySelector(selector)?.textContent);
const markedTitle = value => value.match(/《([^》]+)》/u)?.[1];

window.paperWenkuReply = (key, ok, value) => {
    const request = pending.get(key);
    if (!request) return;
    pending.delete(key);
    clearTimeout(request.timer);
    if (ok) request.resolve(value);
    else request.reject(new Error(value));
};

function request(action, value = '') {
    if (!window.PaperAndroid?.fetchWenku) return Promise.reject(new Error('在线书库可在 Android 版使用。'));
    const key = ++sequence;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            pending.delete(key);
            reject(new Error('文库8响应超时，请稍后重试。'));
        }, 26000);
        pending.set(key, { resolve, reject, timer });
        try {
            window.PaperAndroid.fetchWenku(key, action, value);
        } catch {
            clearTimeout(timer);
            pending.delete(key);
            reject(new Error('无法启动在线书库请求。'));
        }
    });
}

function sitePath(value, relativeTo = '/') {
    try {
        const url = new URL(value, ORIGIN + relativeTo);
        if (!['www.wenku8.net','wenku8.net'].includes(url.hostname) ||
                !['https:','http:'].includes(url.protocol) || url.port || url.username || url.password) return null;
        return url.pathname;
    } catch {
        return null;
    }
}

export function bookIdFromInput(value) {
    if (BOOK_ID.test(value)) return value;
    const isLink = /^https?:\/\/|^\/\//i.test(value);
    if (!isLink) return null;
    const path = sitePath(value);
    const id = path?.match(DETAIL_PATH)?.[1] ?? path?.match(CHAPTER_PATH)?.[2];
    if (!id) throw new Error('请使用文库8的书页、目录或章节链接。');
    return id;
}

function documentOf(html) {
    const result = new DOMParser().parseFromString(html, 'text/html');
    if (/attention required|just a moment|access denied/i.test(result.title) || result.querySelector('#challenge-form')) {
        throw new Error('文库8要求在浏览器完成访问检查。请打开原站。');
    }
    if ((/用户登录|會員登入|用戶登錄/u.test(result.title) || !result.querySelector('#content, a[href*="/book/"], a[href*="/novel/"], table.css')) &&
            result.querySelector('form[action*="login"] input[type="password"]')) {
        throw new Error('文库8要求登录。请在网站搜索，再把书页链接贴到纸间。');
    }
    return result;
}

function byline(context) {
    return tidy(context.match(/(?:小说|小說)?作者[：:]\s*([^\/|\n]{1,55}?)(?=\s*(?:状态|狀態|类别|類別|分类|分類|更新|长度|長度)[：:]|[\/|\n]|$)/u)?.[1]);
}

export function parseListings(html, recent = false) {
    const page = documentOf(html);
    const books = new Map();
    for (const link of page.querySelectorAll('a[href]')) {
        const path = sitePath(link.getAttribute('href'));
        const item = path?.match(DETAIL_PATH);
        const chapter = recent ? path?.match(CHAPTER_PATH) : null;
        if (!item && !chapter) continue;
        const row = link.closest('li,tr') || link.parentElement;
        const label = tidy(link.textContent || link.getAttribute('title') || link.querySelector('img')?.alt);
        const title = (recent ? markedTitle(tidy(row?.textContent)) : null) || (item ? (markedTitle(label) || label) : null);
        if (!title || title.length > 135 || /在线阅读|下載|下载|书籍封面|加入书架/u.test(title)) continue;
        const id = item ? item[1] : chapter[2];
        if (!books.has(id)) books.set(id, { id, title, author:byline(row?.textContent ?? '') });
        if (books.size >= 45) break;
    }
    if (!recent && !books.size) {
        const title = markedTitle(page.title);
        const chapter = [...page.querySelectorAll('#content a[href]')]
            .map(link => sitePath(link.getAttribute('href'))?.match(CHAPTER_PATH)).find(Boolean);
        if (title && chapter) books.set(chapter[2], { id:chapter[2], title, author:byline(page.body.textContent ?? '') });
    }
    return [...books.values()];
}

export function parseDetails(html, id) {
    const page = documentOf(html);
    const root = page.querySelector('#content');
    if (!root) throw new Error('文库8暂未返回书籍详情。');
    const label = [...root.querySelectorAll('td,span,p')].find(node => /^(?:小说作者|小說作者|作者)[：:]/u.test(tidy(node.textContent)));
    const title = markedTitle(page.title) || text(root, 'h1') || text(root, 'h2') ||
        text(root, 'td b,strong') || tidy(page.title.split(/\s+-\s+|\s+\|\s+/u)[0]);
    if (!title || /不存在|没找到|沒有找到/u.test(title)) throw new Error('文库8没有找到这本书。');
    const prefix = '/book/' + id + '.htm';
    const matches = [...root.querySelectorAll('a[href]')].map(link => sitePath(link.getAttribute('href'), prefix)?.match(CHAPTER_PATH))
        .filter(match => match?.[2] === id);
    const result = matches.find(match => match[3] === 'index') ?? matches[0];
    const summaryLabel = [...root.querySelectorAll('b,strong,span')].find(node => /^内容简介[：:]?$|^內容簡介[：:]?$/u.test(tidy(node.textContent)));
    let summary = summaryLabel ? tidy(summaryLabel.parentElement?.textContent)
        .replace(/^(?:内容简介|內容簡介)[：:]?\s*/u, '') : '';
    if (!summary && summaryLabel) summary = tidy(summaryLabel.parentElement?.nextElementSibling?.textContent);
    return {
        id, title:title.slice(0, 150), author:byline(label?.textContent ?? root.textContent ?? ''),
        summary:summary.slice(0, 650), catalog:result ? '/novel/' + result[1] + '/' + id + '/index.htm' : null,
    };
}

export function parseCatalog(html, catalog) {
    const page = documentOf(html);
    const pathBook = catalog.match(CHAPTER_PATH);
    const chapters = new Map();
    let volume = '';
    for (const node of page.querySelectorAll('td.vcss, a[href]')) {
        if (node.classList.contains('vcss')) {
            volume = tidy(node.textContent).slice(0, 110);
            continue;
        }
        const path = sitePath(node.getAttribute('href'), catalog);
        const target = path?.match(CHAPTER_PATH);
        if (!target || target[3] === 'index' || target[1] !== pathBook?.[1] || target[2] !== pathBook?.[2]) continue;
        const title = tidy(node.textContent).slice(0, 145);
        if (title && !chapters.has(path)) chapters.set(path, { path, title, volume });
        if (chapters.size >= 2000) break;
    }
    return [...chapters.values()];
}

export function parseChapter(html) {
    const page = documentOf(html);
    const root = page.querySelector('#content');
    if (!root) throw new Error('文库8没有返回章节正文。');
    root.querySelectorAll('script,style,form,table,iframe,object,nav,#contentdp,aside,[hidden],.ad,.ads')
        .forEach(node => node.remove());
    const body = root.textContent.trim();
    if (body.length < 620 && /(?:由于|因|涉及|基于|因應)[^。]{0,18}(?:版权|版權)|暂不提供阅读|暫不提供閱讀|暂无阅读权限|暫無閱讀權限/u.test(body)) {
        throw new Error('文库8目前没有开放这章正文。');
    }
    const lines = [];
    let line = '';
    const flush = () => {
        const value = tidy(line);
        if (value) lines.push(value);
        line = '';
    };
    const blocks = new Set(['BR','P','DIV','BLOCKQUOTE','LI','H1','H2','H3','HR','SECTION']);
    function visit(node) {
        if (node.nodeType === Node.TEXT_NODE) {
            line += node.textContent;
            return;
        }
        const block = blocks.has(node.nodeName);
        if (block) flush();
        for (const child of node.childNodes) visit(child);
        if (block) flush();
    }
    visit(root);
    flush();
    if (!lines.length) throw new Error('文库8没有可显示的章节正文。');
    return lines;
}

export async function discoverWenku(keyword) {
    return keyword
        ? parseListings(await request('search', keyword))
        : parseListings(await request('recent'), true);
}

export async function describeWenku(id) {
    return parseDetails(await request('detail', id), id);
}

export async function catalogWenku(book) {
    return book.catalog ? parseCatalog(await request('catalog', book.catalog), book.catalog) : [];
}

export async function chapterWenku(chapter) {
    return parseChapter(await request('chapter', chapter.path));
}

export function toShelfBook(book, chapters) {
    return {
        id:'wenku8-' + book.id, bookId:book.id, format:'online',
        name:book.title, author:book.author, added:Date.now(), chapters,
    };
}
