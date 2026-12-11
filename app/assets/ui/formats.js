import { chapterImages, IMAGE_LIMIT } from './image-budget.js';

export const NOVELS = new Set(['mobi', 'azw3', 'epub', 'txt']);
export const COMICS = new Set(['cbz', 'zip', 'cbr', 'rar', 'cb7', '7z', 'pdf', 'folder']);
const PAGE_LIMIT = 4000;
const TEXT_LIMIT = 32 * 1024 * 1024;
const archiveSizes = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });
const allowedImages = { jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp',
    gif:'image/gif', avif:'image/avif' };

export const extension = name => name.slice(name.lastIndexOf('.') + 1).toLowerCase();
export const bookFormat = name => {
    const suffix = extension(name);
    return suffix === 'equb' ? 'epub' : suffix;
};
export const bookTitle = item => item.format === 'folder' ? item.name : item.name.replace(/\.[^.]+$/, '');
export const labelFormat = item => item.format === 'folder' ? '图片' : item.format.toUpperCase();

const imageType = name => Object.prototype.hasOwnProperty.call(allowedImages, extension(name))
    ? allowedImages[extension(name)] : undefined;
const localPath = path => {
    const parts = path.replace(/\\/g, '/').split('/');
    return parts.length > 0 && parts.every(part => part && !part.startsWith('.') &&
        !['__MACOSX', '__proto__', 'prototype', 'constructor'].includes(part));
};

function sortedPages(entries) {
    const pages = entries.filter(entry => imageType(entry.path) && localPath(entry.path))
        .sort((a, b) => archiveSizes.compare(a.path, b.path));
    if (!pages.length) throw new Error('文件中没有可显示的漫画图片。');
    if (pages.length > PAGE_LIMIT) throw new Error('漫画超过 4000 页。请分成多个文件导入。');
    return pages;
}

function packedImage(file, path) {
    if (file.size > IMAGE_LIMIT) throw new Error('图片文件过大');
    return file.slice(0, file.size, imageType(path));
}

async function fromZip(file) {
    const { configure, ZipReader, BlobReader, BlobWriter } = await import('./vendor/foliate/vendor/zip.js');
    configure({ useWebWorkers: false });
    const reader = new ZipReader(new BlobReader(file));
    try {
        const entries = (await reader.getEntries()).filter(entry => !entry.directory);
        const pages = sortedPages(entries.map(entry => ({ path: entry.filename, entry })));
        if (pages.some(({ entry }) => entry.encrypted)) throw new Error('此压缩包需要密码。');
        return {
            pages,
            load: async index => {
                const { path, entry } = pages[index];
                if (entry.uncompressedSize > IMAGE_LIMIT) throw new Error('图片文件过大');
                return packedImage(await entry.getData(new BlobWriter(imageType(path)), { checkSignature:true }), path);
            },
            dispose: () => reader.close(),
        };
    } catch (error) {
        await reader.close();
        throw error;
    }
}

function timeLimit(promise, limit = 26000) {
    let timer;
    const time = new Promise((_, reject) => timer = setTimeout(
        () => reject(new Error('解压耗时过长，文件可能损坏或使用了特殊压缩方式。')), limit));
    return Promise.race([promise, time]).finally(() => clearTimeout(timer));
}

async function fromArchive(file) {
    if (file.size > 150 * 1024 * 1024) throw new Error('RAR／7Z 测试版支持不超过 150 MB 的单个压缩包。');
    const { Archive } = await import('./vendor/archive/libarchive.js');
    const pending = Archive.open(file);
    let archive;
    try {
        archive = await timeLimit(pending);
        if (await timeLimit(archive.hasEncryptedData())) throw new Error('此压缩包需要密码。');
        // Use the indexed archive paths directly. The library's tree-shaped API treats paths as object keys.
        const entries = await timeLimit(archive.client.listFiles());
        const pages = sortedPages(entries.filter(entry => entry.type === 'FILE'));
        return {
            pages,
            load: async index => {
                const { path, size } = pages[index];
                if (size > IMAGE_LIMIT) throw new Error('图片文件过大');
                return packedImage(await timeLimit(archive.extractSingleFile(path)), path);
            },
            dispose: () => archive.close(),
        };
    } catch (error) {
        if (archive) await archive.close();
        else pending.then(value => value.close(), () => {});
        throw error;
    }
}

export async function openComic(item, getFile) {
    if (item.online) {
        if (!Number.isInteger(item.count) || item.count < 1 || item.count > PAGE_LIMIT) throw new Error('书源没有返回有效页数。');
        return { pages:Array(item.count).fill(null), load:index => '/online/' + item.online + '/' + index };
    }
    if (item.format === 'folder') {
        const pages = sortedPages(item.pages || []);
        return { pages, load: index => '/book/' + item.id + '/' + pages[index].file };
    }
    if (item.format === 'pdf') {
        const response = await fetch('/pdf/' + item.id + '/count');
        if (!response.ok) throw new Error('无法打开 PDF。请检查文件是否完整或受密码保护。');
        const count = Number(await response.text());
        if (!Number.isInteger(count) || count < 1 || count > PAGE_LIMIT) throw new Error('PDF 页数超出支持范围。');
        return { pages: Array(count).fill(null), load: index => '/pdf/' + item.id + '/' + index };
    }
    const source = await getFile();
    const first = new Uint8Array(await source.slice(0, 4).arrayBuffer());
    const comic = await (first[0] === 0x50 && first[1] === 0x4b ? fromZip(source) : fromArchive(source));
    comic.direction = item.direction;
    return comic;
}

function splitTxt(text) {
    const chapters = [];
    const lineBreak = /\r\n|[\r\n]/g;
    let heading = '';
    let paragraphs = [];
    let size = 0;
    const push = () => {
        if (heading || paragraphs.length) chapters.push({
            title:heading || '正文 ' + (chapters.length + 1), heading, paragraphs, size:size + heading.length,
        });
        heading = '';
        paragraphs = [];
        size = 0;
    };
    for (let start = 0; start <= text.length;) {
        const next = lineBreak.exec(text);
        const value = text.slice(start, next ? next.index : text.length).trim();
        start = next ? lineBreak.lastIndex : text.length + 1;
        if (!value) continue;
        if (value.length < 64 && /^(?:第\s*[\d０-９〇零一二三四五六七八九十百千萬万兩两上中下]+\s*[章节節回卷部篇集幕話话]|(?:序章|楔子|尾声|尾聲|后记|後記|番外)(?:$|[\s：:]|\d))/.test(value)) {
            push();
            heading = value;
            continue;
        }
        for (let index = 0; index < value.length;) {
            if (size >= 8500) push();
            let end = Math.min(index + 6000, value.length);
            const nextCode = value.charCodeAt(end);
            if (nextCode >= 0xdc00 && nextCode <= 0xdfff) end++;
            const part = value.slice(index, end);
            paragraphs.push(part);
            size += part.length;
            index = end;
        }
    }
    push();
    return chapters;
}

function decodeTxt(buffer, encoding) {
    const bytes = new Uint8Array(buffer);
    if (encoding !== 'auto') return new TextDecoder(encoding).decode(bytes);
    if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder('utf-16be').decode(bytes);
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return new TextDecoder('gb18030').decode(bytes);
    }
}

async function openTxt(source, encoding) {
    if (source.size > TEXT_LIMIT) throw new Error('TXT 超过 32 MB。请分卷导入。');
    const chapters = splitTxt(decodeTxt(await source.arrayBuffer(), encoding));
    if (!chapters.length) throw new Error('这份 TXT 没有可阅读的正文。');
    return {
        sections: chapters,
        toc: chapters.map(({ title }, index) => ({ label: title, index })),
        content: async index => {
            const fragment = document.createDocumentFragment();
            const { heading, paragraphs } = chapters[index];
            if (heading) fragment.append(nodeWithText('h1', heading));
            for (const paragraph of paragraphs) fragment.append(nodeWithText('p', paragraph));
            return fragment;
        },
    };
}

export function nodeWithText(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
}

const permittedTags = 'p div span section article h1 h2 h3 h4 h5 h6 br hr em i strong b u s del ins sup sub ruby rt rp rb blockquote q ul ol li dl dt dd table caption thead tbody tfoot tr td th pre code img a figure figcaption small'.split(' ');
const safeImage = value => /^blob:/.test(value) || /^data:image\/(?:jpeg|png|gif|webp|avif);base64,/i.test(value);

function safeContent(raw, contentType, purify) {
    const parser = new DOMParser();
    let document = parser.parseFromString(raw,
        /xhtml|xml/.test(contentType) ? 'application/xhtml+xml' : 'text/html');
    if (!document.body) document = parser.parseFromString(raw, 'text/html');
    return sanitizeBody(document.body, purify);
}

function sanitizeBody(body, purify) {
    const fragment = purify.sanitize(body.innerHTML, {
        RETURN_DOM_FRAGMENT:true, ALLOWED_TAGS:permittedTags,
        ALLOWED_ATTR:['src','alt','id','href','colspan','rowspan','width','height'],
        ADD_URI_SAFE_ATTR:['width','height','colspan','rowspan'],
        ALLOW_DATA_ATTR:false, ALLOW_ARIA_ATTR:false,
        ALLOWED_URI_REGEXP:/^(?:#|blob:|data:image\/(?:jpeg|png|gif|webp|avif);base64,)/i,
    });
    for (const element of fragment.querySelectorAll('[id]')) {
        element.dataset.bookId = element.id;
        element.removeAttribute('id');
    }
    for (const element of fragment.querySelectorAll('a[href]')) {
        const href = element.getAttribute('href');
        if (href.startsWith('#')) element.dataset.anchor = href.slice(1);
        element.removeAttribute('href');
    }
    for (const element of fragment.querySelectorAll('img')) {
        if (!safeImage(element.getAttribute('src') || '')) element.remove();
        for (const dimension of ['width','height']) {
            const value = element.getAttribute(dimension);
            if (!/^[1-9]\d{0,4}$/.test(value || '') || Number(value) > 16_384) element.removeAttribute(dimension);
        }
    }
    return fragment;
}

async function checkMobi(source) {
    if (source.size < 100 || source.size > 125 * 1024 * 1024) throw new Error('MOBI 文件不完整或超过 125 MB。');
    const header = new DataView(await source.slice(0, 86).arrayBuffer());
    const offset = header.getUint32(78);
    if (offset < 86 || offset + 16 > source.size) throw new Error('无法识别 MOBI 的文件头。');
    const palm = new DataView(await source.slice(offset, offset + 16).arrayBuffer());
    if (palm.getUint16(12) !== 0) throw new Error('此 MOBI 受 DRM 保护，无法打开。');
    if (palm.getUint32(4) > 48 * 1024 * 1024) throw new Error('MOBI 解压后正文过大，请分卷导入。');
}

function inspectToc(items, book, mobi, level = 0) {
    if (level > 12) return [];
    const records = [];
    for (const item of items || []) {
        if (item.href && item.label) {
            try {
                const index = mobi ? book.splitTOCHref(item.href)[0] : book.resolveHref(item.href)?.index;
                if (Number.isInteger(index) && index >= 0) {
                    records.push({ index, href:item.href, label:String(item.label), level });
                }
            } catch {
                // The body can still be read when an individual TOC link is broken.
            }
        }
        records.push(...inspectToc(item.subitems, book, mobi, level + 1));
    }
    return records;
}

export async function openNovel(item, getFile, encoding) {
    const source = await getFile();
    if (item.format === 'txt') return openTxt(source, encoding);
    const mobi = item.format === 'mobi' || item.format === 'azw3';
    if (mobi) await checkMobi(source);
    const epub = item.format === 'epub' ? await (await import('./epub-reader.js')).openEpub(source) : null;
    const book = epub?.book ?? await (await import('./vendor/foliate/view.js')).makeBook(source);
    const sections = book.sections || [];
    const rawDocuments = new Map();
    try {
        if (mobi) {
            const { openMobiComic } = await import('./mobi-comic.js');
            const comic = await openMobiComic(book, PAGE_LIMIT, IMAGE_LIMIT);
            if (comic) return { ...comic, cover:() => book.getCover?.() };
        }
        const toc = inspectToc(book.toc, book, mobi);
        return {
            title: typeof book.metadata?.title === 'string' ? book.metadata.title : undefined,
            sections, toc,
            startIndex:epub ? Math.max(0, sections.findIndex(section => section.linear !== 'no')) : 0,
            cover:epub?.cover ?? (() => book.getCover?.()),
            content: async (index, target) => {
                const { default:purify } = await import('./vendor/purify.es.mjs');
                const section = sections[index];
                if (!section) throw new Error('未找到这个章节。');
                if (epub) {
                    const { body, document, release } = await epub.readBody(section);
                    try {
                        const anchor = target && book.resolveHref(target.href)?.anchor(document);
                        const fragment = sanitizeBody(body, purify);
                        if (!fragment.textContent.trim() && !fragment.querySelector('img')) {
                            throw new Error('这一章没有可显示的正文或图片。');
                        }
                        return { fragment, anchorId:anchor?.id, release };
                    } catch (error) {
                        release();
                        throw error;
                    }
                }
                if (!rawDocuments.has(index)) {
                    const url = await section.load();
                    const response = await fetch(url);
                    if (!response.ok) throw new Error('章节无法读取。');
                    if (rawDocuments.size >= 3) rawDocuments.delete(rawDocuments.keys().next().value);
                    rawDocuments.set(index, { raw:await response.text(), type:response.headers.get('content-type') || '' });
                }
                const { raw, type } = rawDocuments.get(index);
                const fragment = safeContent(raw, type, purify);
                const images = chapterImages();
                for (const node of fragment.querySelectorAll('img')) {
                    const src = node.getAttribute('src');
                    if (!await images.set(node, src, () => src)) node.remove();
                }
                let anchorId;
                if (target?.href) {
                    try {
                        const resolved = await book.resolveHref(target.href);
                        const source = new DOMParser().parseFromString(raw, 'text/html');
                        anchorId = resolved?.anchor?.(source)?.id;
                    } catch {
                        // The chapter is still readable when a single link cannot be resolved.
                    }
                }
                return { fragment, anchorId, release:images.release };
            },
            dispose: epub?.dispose ?? (() => book.destroy?.()),
        };
    } catch (error) {
        if (epub) await epub.dispose();
        else book.destroy?.();
        throw error;
    }
}
