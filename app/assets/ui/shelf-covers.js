import { NOVELS, openComic, openNovel } from './formats.js';
import { prepareImage } from './image-budget.js';

async function thumbnail(source) {
    const { blob } = await prepareImage(source, { maxWidth:240, maxHeight:360, maxPixels:86400, type:'image/jpeg' });
    return blob;
}

async function readCover(item, getFile) {
    const engine = NOVELS.has(item.format) ? await openNovel(item, getFile, 'auto') : await openComic(item, getFile);
    try {
        const cover = await Promise.resolve().then(() => engine.cover?.()).catch(() => null);
        if (cover?.size) {
            const image = await thumbnail(cover).catch(() => null);
            if (image) return image;
        }
        if (engine.pages?.length) return await thumbnail(await engine.load(0));
        return null;
    } finally {
        await engine.dispose?.();
    }
}

const coverPath = id => '/book/' + id + '/cover.jpg';

function jpegBase64(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

function showImage(placeholder, url) {
    const image = new Image();
    image.alt = '';
    image.decoding = 'async';
    image.addEventListener('load', () => placeholder.replaceChildren(image), { once:true });
    image.src = url;
}

export function shelfCovers(shelf, bridge, getSource) {
    const placeholders = new Map();
    const memo = new Map();
    const pending = new Map();
    const removed = new Set();
    const books = new WeakMap();
    let loading = false;

    async function fill() {
        if (loading) return;
        loading = true;
        try {
            while (pending.size) {
                const [id, item] = pending.entries().next().value;
                pending.delete(id);
                if (![...(placeholders.get(id) || [])].some(node => node.isConnected) || memo.has(id) || shelf.hidden) continue;
                try {
                    const cover = await readCover(item, () => getSource(item));
                    if (removed.has(id)) continue;
                    if (cover) {
                        const saved = bridge?.saveCover?.(id, await jpegBase64(cover));
                        const url = saved ? coverPath(id) : URL.createObjectURL(cover);
                        memo.set(id, url);
                        placeholders.get(id)?.forEach(placeholder => showImage(placeholder, url));
                    } else {
                        bridge?.saveCover?.(id, null);
                        memo.set(id, null);
                    }
                } catch {
                    // Keep the title cover if extraction fails, and try again after restarting the app.
                    memo.set(id, null);
                }
            }
        } finally {
            loading = false;
        }
    }

    const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            observer.unobserve(entry.target);
            const item = books.get(entry.target);
            if (item && !memo.has(item.id)) pending.set(item.id, item);
        }
        fill();
    }, { root:shelf, rootMargin:'80px 0px' });

    return {
        reset() {
            observer.disconnect();
            placeholders.clear();
            pending.clear();
        },
        observe(item, placeholder) {
            if (!placeholders.has(item.id)) placeholders.set(item.id, new Set());
            placeholders.get(item.id).add(placeholder);
            const url = item.cover === 'image' ? coverPath(item.id) : memo.get(item.id);
            if (url) showImage(placeholder, url);
            else if (item.cover !== 'none' && item.format !== 'txt' && !memo.has(item.id)) {
                books.set(placeholder, item);
                observer.observe(placeholder);
            }
        },
        remove(id) {
            removed.add(id);
            const url = memo.get(id);
            if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
            memo.delete(id);
            pending.delete(id);
        },
    };
}
