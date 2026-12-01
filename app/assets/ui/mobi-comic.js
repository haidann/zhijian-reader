function embedded(uri) {
    const match = /^kindle:embed:([0-9a-v]+)(?:\?|$)/i.exec(uri);
    return match ? parseInt(match[1], 32) - 1 : NaN;
}

async function collectPages(root, book, flows) {
    const pages = [];
    for (const element of root.querySelectorAll('img, image, [background], [style*="kindle:embed:"]')) {
        const recindex = element.getAttribute('recindex') ?? '';
        if (/^\d+$/.test(recindex)) {
            pages.push(Number(recindex) - 1);
            continue;
        }
        const uri = element.getAttribute('src') || element.getAttribute('href')
            || element.getAttribute('xlink:href') || element.getAttribute('background') || '';
        const index = embedded(uri);
        if (Number.isSafeInteger(index)) {
            pages.push(index);
            continue;
        }
        const svg = /^kindle:flow:([0-9a-v]+)\?mime=image\/svg\+xml$/i.exec(uri);
        if (svg && flows && book.loadFlow) {
            const key = svg[1];
            if (!flows.has(key)) {
                let images = [];
                try {
                    const data = await book.loadFlow(parseInt(key, 32));
                    const doc = new DOMParser().parseFromString(book.mobi.decode(data), 'image/svg+xml');
                    images = await collectPages(doc, book);
                } catch {
                    // A damaged wrapper does not prevent subsequent pages from opening.
                }
                flows.set(key, images);
            }
            pages.push(...flows.get(key));
            continue;
        }
        const background = /(?:^|;)\s*background(?:-image)?\s*:[^;]*?url\(\s*['"]?(kindle:embed:[^\s'")]+)/i
            .exec(element.getAttribute('style') ?? '');
        if (background) pages.push(embedded(background[1]));
    }
    return pages.filter(index => Number.isSafeInteger(index) && index >= 0);
}

async function imageType(blob) {
    const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const ascii = String.fromCharCode(...bytes);
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
    if (ascii.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
    if (/^GIF8[79]a/.test(ascii)) return 'image/gif';
    if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') return 'image/webp';
    if (ascii.slice(4, 12) === 'ftypavif') return 'image/avif';
}

export async function openMobiComic(book, pageLimit, imageLimit) {
    const meta = book.mobi.headers.exth ?? {};
    const comic = /^(comic|manga)$/i.test(meta.bookType?.trim() ?? '');
    const fixed = meta.fixedLayout?.trim().toLowerCase() === 'true';
    const sections = book.sections.filter(section => section.createDocument);
    const pages = [];
    const flows = new Map();
    for (const [offset, section] of sections.entries()) {
        let doc;
        try {
            doc = await section.createDocument();
        } catch (error) {
            if (!comic) return;
            console.warn(error);
            continue;
        }
        const body = doc.body ?? doc.querySelector('body') ?? doc.documentElement;
        if (!comic) {
            body.querySelectorAll('script,style,svg title,svg desc,nav').forEach(node => node.remove());
            if (body.textContent.replace(/\s/g, '').length > 24) return;
        }
        pages.push(...await collectPages(body, book, flows));
        // Unmarked books with no image in their first eight sections are treated as novels.
        if (!comic && !fixed && offset === 7 && !pages.length) return;
        if (pages.length > pageLimit) {
            if (!comic && !fixed) return;
            throw new Error('漫画超过 4000 页。请分成多个文件导入。');
        }
    }
    if (pages.length < (comic || fixed ? 1 : 2)) {
        if (comic) throw new Error('MOBI 漫画中没有找到可读取的内嵌图片。');
        return;
    }
    return {
        title:book.metadata?.title,
        direction:(meta.pageProgressionDirection ?? book.dir)?.trim().toLowerCase(),
        pages,
        async load(index) {
            const image = book.mobi.getResource(pages[index]);
            if (image.size > imageLimit) throw new Error('图片文件过大');
            const type = await imageType(image);
            if (!type) throw new Error('MOBI 的这一页图片格式无法显示。');
            return image.slice(0, image.size, type);
        },
        dispose: () => book.destroy?.(),
    };
}
