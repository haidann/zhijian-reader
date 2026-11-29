import { bookIdFromInput, catalogWenku, describeWenku, discoverWenku, toShelfBook } from './wenku8.js';
import { nodeWithText } from './formats.js';

const byId = id => document.getElementById(id);

export function connectOnline({ open, save, has }) {
    let generation = 0;
    let detail = null;
    let chapters = [];

    function message(place, value = '', retry) {
        byId(place + '-feedback').hidden = !value;
        byId(place + '-message').textContent = value;
        const button = byId(place + '-retry');
        button.hidden = !retry;
        button.onclick = retry ?? null;
    }

    function dismissDetail() {
        if (byId('online-detail').hidden) return false;
        generation++;
        detail = null;
        chapters = [];
        byId('online-detail').hidden = true;
        byId('online-discover').hidden = false;
        return true;
    }

    async function list(keyword) {
        const pass = ++generation;
        const results = byId('online-results');
        results.replaceChildren();
        message('online', keyword ? '正在搜索文库8…' : '正在读取最近更新…');
        try {
            const books = await discoverWenku(keyword);
            if (generation !== pass) return;
            for (const book of books) {
                const row = document.createElement('li');
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'book-row online-card';
                const cover = nodeWithText('span', '文库');
                cover.className = 'book-cover';
                cover.setAttribute('aria-hidden', 'true');
                const info = document.createElement('span');
                info.className = 'book-copy';
                info.append(nodeWithText('strong', book.title));
                if (book.author) info.append(nodeWithText('small', book.author));
                button.append(cover, info);
                button.onclick = () => showBook(book);
                row.append(button);
                results.append(row);
            }
            message('online', books.length ? '' : '这一页没有找到书目。可粘贴文库8的书页链接。');
        } catch (error) {
            if (generation === pass) message('online', error.message, () => list(keyword));
        }
    }

    async function showBook(book) {
        const pass = ++generation;
        detail = book;
        chapters = [];
        byId('online-discover').hidden = true;
        byId('online-detail').hidden = false;
        byId('home-panels').scrollTop = 0;
        const readButton = byId('online-read');
        const saveButton = byId('online-save');
        const rows = byId('online-chapters');
        const title = byId('online-book-title');
        const author = byId('online-book-author');
        const summary = byId('online-book-summary');
        readButton.hidden = saveButton.hidden = true;
        byId('online-contents-label').hidden = true;
        rows.replaceChildren();
        title.textContent = book.title || '文库8书籍';
        author.textContent = '';
        summary.textContent = '';
        message('online-detail', '正在读取书籍和目录…');
        try {
            const info = await describeWenku(book.id);
            if (generation !== pass) return;
            detail = info;
            title.textContent = info.title;
            author.textContent = info.author;
            summary.textContent = info.summary;
            const entries = await catalogWenku(info);
            if (generation !== pass) return;
            chapters = entries;
            if (!chapters.length) {
                message('online-detail', '文库8当前没有开放可读取的章节目录。');
                return;
            }
            message('online-detail');
            saveButton.hidden = readButton.hidden = false;
            updateSaved();
            byId('online-contents-label').hidden = false;
            const rowsFragment = document.createDocumentFragment();
            for (const [index, chapter] of chapters.entries()) {
                if (chapter.volume && chapter.volume !== chapters[index - 1]?.volume) {
                    const heading = nodeWithText('li', chapter.volume);
                    heading.className = 'volume-label';
                    rowsFragment.append(heading);
                }
                const row = document.createElement('li');
                const button = nodeWithText('button', chapter.title);
                button.type = 'button';
                button.onclick = () => open(toShelfBook(info, chapters), index);
                row.append(button);
                rowsFragment.append(row);
            }
            rows.append(rowsFragment);
        } catch (error) {
            if (generation === pass) message('online-detail', error.message, () => showBook(book));
        }
    }

    function updateSaved() {
        if (!detail) return;
        const saved = has('wenku8-' + detail.id);
        byId('online-save').disabled = saved;
        byId('online-save').textContent = saved ? '已在书架' : '加入书架';
    }

    byId('online-search').onsubmit = event => {
        event.preventDefault();
        const query = byId('online-query').value.trim();
        if (!query) {
            message('online', '请输入书名或粘贴文库8书页链接。');
            return;
        }
        try {
            const id = bookIdFromInput(query);
            if (id) showBook({ id });
            else list(query);
        } catch (error) {
            message('online', error.message);
        }
    };
    byId('online-recent').onclick = () => list('');
    byId('online-site').onclick = () => window.PaperAndroid?.openWenkuSite?.('');
    byId('online-original').onclick = () => window.PaperAndroid?.openWenkuSite?.(detail?.id ?? '');
    byId('online-back').onclick = dismissDetail;
    byId('online-read').onclick = () => { if (detail && chapters.length) open(toShelfBook(detail, chapters)); };
    byId('online-save').onclick = () => {
        if (!detail || !chapters.length) return;
        save(toShelfBook(detail));
        updateSaved();
    };
    return { dismissDetail, updateSaved };
}
