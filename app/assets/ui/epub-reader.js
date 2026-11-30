import { EPUB } from './vendor/foliate/epub.js';

const TEXT_LIMIT = 12 * 1024 * 1024;
const IMAGE_LIMIT = 36 * 1024 * 1024;
const EPUB_ORIGIN = 'https://epub.invalid';
const rasterTypes = {
    jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp',
    gif:'image/gif', avif:'image/avif', svg:'image/svg+xml',
};

function decodePath(path) {
    try { return decodeURIComponent(path); }
    catch { return path; }
}

function normalize(path) {
    return path.replaceAll('\\', '/').replace(/^(?:\.\/|\/)+/, '').normalize('NFC');
}

function pathFor(href, base) {
    if (!href) return;
    try {
        const url = new URL(href, EPUB_ORIGIN + '/' + base);
        if (url.origin === EPUB_ORIGIN) return normalize(decodePath(url.pathname));
    } catch {
        // The reader uses only paths that resolve within the EPUB archive.
    }
}

function imageType(path, type) {
    if (Object.values(rasterTypes).includes(type)) return type;
    const suffix = path.split('.').at(-1).toLowerCase();
    return Object.hasOwn(rasterTypes, suffix) ? rasterTypes[suffix] : undefined;
}

async function decodeText(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c))
        return new TextDecoder('utf-16be').decode(bytes);
    if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0))
        return new TextDecoder('utf-16le').decode(bytes);
    return new TextDecoder().decode(bytes);
}

function parseChapter(raw, type) {
    const parser = new DOMParser();
    const xml = type === 'application/xhtml+xml' || type === 'image/svg+xml';
    if (xml) {
        const doc = parser.parseFromString(raw, 'application/xml');
        if (!doc.querySelector('parsererror')) {
            const body = doc.getElementsByTagNameNS('*', 'body')[0];
            if (body || doc.documentElement?.localName === 'svg') return doc;
        }
    }
    return parser.parseFromString(raw, 'text/html');
}

function imageReference(node) {
    return node.getAttribute('src') || node.getAttribute('href')
        || node.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
}

export async function openEpub(source) {
    const { configure, ZipReader, BlobReader, BlobWriter } = await import('./vendor/foliate/vendor/zip.js');
    configure({ useWebWorkers:false });
    const zip = new ZipReader(new BlobReader(source));
    const objectURLs = new Map();
    let book;
    let closed = false;
    const dispose = () => {
        if (closed) return;
        closed = true;
        book?.destroy();
        objectURLs.forEach(pending => pending.then(url => { if (url) URL.revokeObjectURL(url); }, () => {}));
        objectURLs.clear();
        return zip.close();
    };
    try {
        const entries = new Map();
        for (const entry of await zip.getEntries()) {
            if (!entry.directory) entries.set(normalize(entry.filename), entry);
        }
        const entryFor = path => entries.get(normalize(path)) ?? entries.get(normalize(decodePath(path)));
        const loadBlob = (path, type, limit = IMAGE_LIMIT) => {
            const entry = entryFor(path);
            if (!entry) return null;
            if (entry.encrypted) throw new Error('此 EPUB 受加密保护，无法离线阅读。');
            if (entry.uncompressedSize > limit) throw new Error('此 EPUB 的单项资源过大，无法显示。');
            return entry.getData(new BlobWriter(type), { checkSignature:true });
        };
        const loadText = async path => {
            const file = await loadBlob(path, 'application/octet-stream', TEXT_LIMIT);
            return file ? decodeText(file) : null;
        };
        const getSize = path => entryFor(path)?.uncompressedSize ?? 0;
        book = new EPUB({ loadText, loadBlob, getSize });
        await book.init();
        const manifest = new Map(book.resources.manifest.map(item => [normalize(decodePath(item.href)), item]));

        const findImage = (href, base) => {
            const path = pathFor(href, base);
            if (!path) return;
            const type = imageType(path, manifest.get(path)?.mediaType);
            if (type && entryFor(path)) return { path, type };
        };
        const imageURL = ({ path, type }) => {
            if (!objectURLs.has(path)) {
                const pending = Promise.resolve(loadBlob(path, type)).then(blob => {
                    if (blob && !closed) return URL.createObjectURL(blob);
                });
                objectURLs.set(path, pending);
            }
            return objectURLs.get(path);
        };
        const readBody = async section => {
            const path = section.id;
            const type = manifest.get(normalize(decodePath(path)))?.mediaType;
            const detectedType = imageType(path, type);
            const image = detectedType && entryFor(path) ? { path, type:detectedType } : null;
            const raw = !image || image.type === 'image/svg+xml' ? await loadText(path) : null;
            if (!raw && !image) throw new Error('EPUB 中找不到这章的正文文件。');
            const doc = raw ? parseChapter(raw, type) : new DOMParser().parseFromString('', 'text/html');
            const body = doc.body ?? doc.getElementsByTagNameNS('*', 'body')[0];
            const output = body ?? new DOMParser().parseFromString('', 'text/html').body;
            if (!body && doc.documentElement?.localName === 'svg') {
                const link = [...doc.getElementsByTagNameNS('*', 'image')]
                    .map(node => findImage(imageReference(node), path)).find(Boolean);
                const url = await (link || image ? imageURL(link ?? image) : null);
                if (url) {
                    const node = output.ownerDocument.createElement('img');
                    node.src = url;
                    output.append(node);
                }
            } else if (image && !raw) {
                const node = doc.createElement('img');
                node.src = await imageURL(image);
                output.append(node);
            } else {
                const images = [...output.getElementsByTagNameNS('*', 'img'),
                    ...output.getElementsByTagNameNS('*', 'image')];
                await Promise.all(images.map(async node => {
                    const href = imageReference(node);
                    const target = findImage(href, path);
                    const url = target ? await imageURL(target).catch(() => null)
                        : /^data:image\/(?:jpeg|png|gif|webp|avif);base64,/i.test(href ?? '') ? href : null;
                    if (!url) return node.remove();
                    if (node.localName === 'img') node.setAttribute('src', url);
                    else {
                        const replacement = doc.createElementNS('http://www.w3.org/1999/xhtml', 'img');
                        replacement.setAttribute('src', url);
                        const svg = node.closest('svg');
                        if (svg?.getElementsByTagNameNS('*', 'image').length === 1) svg.replaceWith(replacement);
                        else node.replaceWith(replacement);
                    }
                }));
            }
            return { body:output, document:doc };
        };

        const cover = async () => {
            const candidate = book.resources.cover ?? book.resources.manifest.find(item =>
                /^(?:cover|cover[-_]?image)$/i.test(item.id ?? '') && imageType(item.href, item.mediaType));
            if (!candidate?.href) return null;
            const type = imageType(candidate.href, candidate.mediaType);
            if (type && type !== 'image/svg+xml') return loadBlob(candidate.href, type);
            const raw = await loadText(candidate.href);
            if (!raw) return null;
            const doc = parseChapter(raw, candidate.mediaType);
            const refs = [...doc.getElementsByTagNameNS('*', 'img'), ...doc.getElementsByTagNameNS('*', 'image')];
            const image = refs.map(node => findImage(imageReference(node), candidate.href)).find(Boolean);
            if (image) return loadBlob(image.path, image.type);
            return type ? new Blob([raw], { type }) : null;
        };
        return { book, cover, readBody, dispose };
    } catch (error) {
        await dispose();
        if (/[\u3400-\u9fff]/u.test(error.message ?? '')) throw error;
        throw new Error('无法读取 EPUB。请检查文件是否完整，或是否受 DRM 保护。', { cause:error });
    }
}
