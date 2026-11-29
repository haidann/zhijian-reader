import DOMPurify from './vendor/purify.es.mjs';
import { catalogWenku, chapterWenku, describeWenku } from './wenku8.js';

export const NOVELS = new Set(['mobi', 'azw3', 'epub', 'txt', 'online']);
export const COMICS = new Set(['cbz', 'zip', 'cbr', 'rar', 'cb7', '7z', 'pdf', 'folder']);
const PAGE_LIMIT = 4000;
const IMAGE_LIMIT = 36 * 1024 * 1024;
const TEXT_LIMIT = 32 * 1024 * 1024;
const archiveSizes = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });
const allowedImages = { jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp',
    gif:'image/gif', avif:'image/avif' };

export const extension = name => name.split('.').at(-1).toLowerCase();
export const bookTitle = item => ['folder','online'].includes(item.format) ? item.name : item.name.replace(/\.[^.]+$/, '');
export const labelFormat = item => item.format === 'folder' ? '图片' : item.format === 'online' ? '文库8' : item.format.toUpperCase();

const imageType = name => allowedImages[extension(name)];
const localPath = path => {
    const parts = path.replaceAll('\\', '/').split('/');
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

async function packedImage(file, path) {
    if (file.size > IMAGE_LIMIT) throw new Error('图片文件过大');
    return URL.createObjectURL(new Blob([file], { type: imageType(path) }));
}

async function fromZip(file) {
    const { configure, ZipReader, BlobReader, BlobWriter } = await import('./vendor/foliate/vendor/zip.js');
    configure({ useWebWorkers: false });
    const reader = new ZipReader(new BlobReader(file));
    try {
        const entries = (await reader.getEntries()).filter(entry => !entry.directory);
        const pages = sortedPages(entries.map(entry => ({ path: entry.filename, entry })));
        return {
            pages,
            load: async index => {
                const { path, entry } = pages[index];
                if (entry.encrypted) throw new Error('此压缩包需要密码');
                if (entry.uncompressedSize > IMAGE_LIMIT) throw new Error('图片文件过大');
                return packedImage(await entry.getData(new BlobWriter(imageType(path))), path);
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
    return first[0] === 0x50 && first[1] === 0x4b ? fromZip(source) : fromArchive(source);
}

function splitTxt(text) {
    const chapters = [];
    const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
    let heading = '';
    let paragraphs = [];
    let size = 0;
    const push = () => {
        if (heading || paragraphs.length) chapters.push({ title: heading || '正文 ' + (chapters.length + 1), heading, paragraphs });
        heading = '';
        paragraphs = [];
        size = 0;
    };
    for (const line of lines) {
        const value = line.trim();
        if (!value) continue;
        if (value.length < 64 && /^(?:第[\d〇零一二三四五六七八九十百千萬万兩两上中下]+[章节節回卷部篇集幕話话]|(?:序章|楔子|尾声|尾聲|后记|後記|番外)(?:$|[\s：:]|\d))/.test(value)) {
            push();
            heading = value;
            continue;
        }
        const characters = Array.from(value);
        for (let index = 0; index < characters.length; index += 6000) {
            if (size >= 8500) push();
            const part = characters.slice(index, index + 6000).join('');
            paragraphs.push(part);
            size += part.length;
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

export function safeContent(raw, contentType) {
    const parser = new DOMParser();
    let document = parser.parseFromString(raw,
        /xhtml|xml/.test(contentType) ? 'application/xhtml+xml' : 'text/html');
    if (!document.body) document = parser.parseFromString(raw, 'text/html');
    const fragment = DOMPurify.sanitize(document.body.innerHTML, {
        RETURN_DOM_FRAGMENT:true, ALLOWED_TAGS:permittedTags,
        ALLOWED_ATTR:['src','alt','id','href','colspan','rowspan'],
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

function inspectToc(items, book, level = 0) {
    if (level > 12) return [];
    const records = [];
    for (const item of items || []) {
        if (item.href && item.label) {
            try {
                const resolved = book.resolveHref(item.href);
                if (Number.isInteger(resolved?.index) && resolved.index >= 0) {
                    records.push({ ...resolved, label:String(item.label), level });
                }
            } catch {
                // The body can still be read when an individual TOC link is broken.
            }
        }
        records.push(...inspectToc(item.subitems, book, level + 1));
    }
    return records;
}

async function openOnlineNovel(item) {
    const sections = item.chapters ?? await catalogWenku(await describeWenku(item.bookId));
    if (!sections.length) throw new Error('文库8当前没有开放可读的章节。');
    const content = new Map();
    return {
        title:item.name, sections,
        toc:sections.map((chapter, index) => ({ label:chapter.title, index })),
        content:async index => {
            const chapter = sections[index];
            let paragraphs = content.get(index);
            if (!paragraphs) {
                paragraphs = await chapterWenku(chapter);
                if (content.size >= 3) content.delete(content.keys().next().value);
                content.set(index, paragraphs);
            }
            const fragment = document.createDocumentFragment();
            fragment.append(nodeWithText('h1', chapter.title));
            for (const paragraph of paragraphs) fragment.append(nodeWithText('p', paragraph));
            return fragment;
        },
    };
}

export async function openNovel(item, getFile, encoding) {
    if (item.format === 'online') return openOnlineNovel(item);
    const source = await getFile();
    if (item.format === 'txt') return openTxt(source, encoding);
    if (item.format === 'mobi' || item.format === 'azw3') await checkMobi(source);
    const { makeBook } = await import('./vendor/foliate/view.js');
    const book = await makeBook(source);
    const sections = book.sections || [];
    const rawDocuments = new Map();
    try {
        const toc = [];
        for (const entry of inspectToc(book.toc, book)) {
            toc.push({ ...entry, index:entry.index });
        }
        return {
            title: typeof book.metadata?.title === 'string' ? book.metadata.title : undefined,
            sections, toc,
            content: async (index, target) => {
                const section = sections[index];
                if (!section) throw new Error('未找到这个章节。');
                if (!rawDocuments.has(index)) {
                    const url = await section.load();
                    const response = await fetch(url);
                    if (!response.ok) throw new Error('章节无法读取。');
                    if (rawDocuments.size >= 3) rawDocuments.delete(rawDocuments.keys().next().value);
                    rawDocuments.set(index, { raw:await response.text(), type:response.headers.get('content-type') || '' });
                }
                const { raw, type } = rawDocuments.get(index);
                const fragment = safeContent(raw, type);
                let anchorId;
                if (target?.anchor) {
                    const source = new DOMParser().parseFromString(raw, 'text/html');
                    anchorId = target.anchor(source)?.id;
                }
                return { fragment, anchorId };
            },
            dispose: () => book.destroy?.(),
        };
    } catch (error) {
        book.destroy?.();
        throw error;
    }
}
