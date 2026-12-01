export const IMAGE_LIMIT = 36 * 1024 * 1024;
const SOURCE_PIXELS = 28_000_000;
const SOURCE_EDGE = 16_384;
const HEADER_LIMIT = 2 * 1024 * 1024;
let resizeQueue = Promise.resolve();

function checkSize(width, height) {
    if (!(width > 0 && height > 0)) throw new Error('无法读取图片尺寸。');
    if (width * height > SOURCE_PIXELS || Math.max(width, height) > SOURCE_EDGE)
        throw new Error(`图片尺寸过大（${width} × ${height}），请缩小后重试。`);
    return { width, height };
}

const tag = (view, offset) => String.fromCharCode(...new Uint8Array(view.buffer, offset, 4));

function jpegSize(view) {
    let offset = 2;
    while (offset + 4 <= view.byteLength && view.getUint8(offset++) === 0xff) {
        while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset++;
        if (offset + 3 > view.byteLength) break;
        const marker = view.getUint8(offset++);
        if (marker === 0xda || marker === 0xd9) break;
        const length = view.getUint16(offset);
        if (length < 2 || offset + length > view.byteLength) break;
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && length >= 8)
            return checkSize(view.getUint16(offset + 5), view.getUint16(offset + 3));
        offset += length;
    }
}

function avifSize(view) {
    // AVIF stores image, grid and tile dimensions in Image Spatial Extents properties.
    let largest;
    function visit(start, end, parent) {
        for (let offset = start; offset + 8 <= end;) {
            const type = tag(view, offset + 4);
            let length = view.getUint32(offset);
            let data = offset + 8;
            if (length === 1 && data + 8 <= end && !view.getUint32(data)) {
                length = view.getUint32(data + 4);
                data += 8;
            }
            if (length < data - offset || offset + length > end) break;
            const next = offset + length;
            if (type === 'meta' && parent === '' && data + 4 <= next) visit(data + 4, next, type);
            if ((type === 'iprp' && parent === 'meta') || (type === 'ipco' && parent === 'iprp'))
                visit(data, next, type);
            if (type === 'ispe' && parent === 'ipco' && data + 12 <= next) {
                const size = checkSize(view.getUint32(data + 4), view.getUint32(data + 8));
                if (!largest || size.width * size.height > largest.width * largest.height) largest = size;
            }
            offset = next;
        }
    }
    visit(0, view.byteLength, '');
    return largest;
}

async function imageSize(blob) {
    if (blob.size > IMAGE_LIMIT) throw new Error('图片文件过大。');
    if (blob.type === 'image/svg+xml' && blob.size <= HEADER_LIMIT) {
        const svg = new DOMParser().parseFromString(await blob.text(), 'image/svg+xml').documentElement;
        if (svg.localName === 'svg') {
            const viewBox = (svg.getAttribute('viewBox') || '').trim().split(/[ ,]+/).map(Number);
            const pixels = value => /^\d+(\.\d+)?(px)?$/.test(value) ? parseFloat(value) : 0;
            return checkSize(pixels(svg.getAttribute('width')) || viewBox[2] || 300,
                pixels(svg.getAttribute('height')) || viewBox[3] || 150);
        }
    }
    let view = new DataView(await blob.slice(0, 32).arrayBuffer());
    if (view.byteLength >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a
            && tag(view, 12) === 'IHDR') return checkSize(view.getUint32(16), view.getUint32(20));
    if (view.byteLength >= 10 && tag(view, 0) === 'GIF8')
        return checkSize(view.getUint16(6, true), view.getUint16(8, true));
    if (view.byteLength >= 30 && tag(view, 0) === 'RIFF' && tag(view, 8) === 'WEBP') {
        const chunk = tag(view, 12);
        const u24 = i => view.getUint16(i, true) + 65536 * view.getUint8(i + 2);
        if (chunk === 'VP8X') return checkSize(u24(24) + 1, u24(27) + 1);
        if (chunk === 'VP8 ') return checkSize(view.getUint16(26, true) & 16383, view.getUint16(28, true) & 16383);
        if (chunk === 'VP8L') {
            const bits = view.getUint32(21, true);
            return checkSize((bits & 16383) + 1, ((bits >> 14) & 16383) + 1);
        }
    }
    const jpeg = view.byteLength >= 4 && view.getUint16(0) === 0xffd8;
    const avif = view.byteLength >= 16 && tag(view, 4) === 'ftyp' && blob.type === 'image/avif';
    if (jpeg || avif) {
        view = new DataView(await blob.slice(0, HEADER_LIMIT).arrayBuffer());
        const size = jpeg ? jpegSize(view) : avifSize(view);
        if (size) return size;
    }
    throw new Error('图片格式或尺寸无法识别。');
}

export async function inspectImage(source) {
    let blob = source;
    if (typeof source === 'string') {
        if (source.length > IMAGE_LIMIT * 1.4) throw new Error('图片文件过大。');
        const response = await fetch(source);
        if (!response.ok) throw new Error('无法读取图片文件。');
        const reader = response.body?.getReader();
        if (!reader) blob = await response.blob();
        else {
            const chunks = [];
            let size = 0;
            try {
                for (;;) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    size += value.length;
                    if (size > IMAGE_LIMIT) {
                        await reader.cancel();
                        throw new Error('图片文件过大。');
                    }
                    chunks.push(value);
                }
            } finally {
                reader.releaseLock();
            }
            blob = new Blob(chunks, { type:response.headers.get('content-type')?.split(';')[0] || '' });
        }
    }
    return { blob, ...await imageSize(blob) };
}

async function resizeImage(blob, width, type, maxHeight, maxPixels) {
    let bitmap;
    let url;
    try {
        if (typeof createImageBitmap === 'function' && blob.type !== 'image/svg+xml') {
            try {
                bitmap = await createImageBitmap(blob, { resizeWidth:width, resizeQuality:'high' });
            } catch {
                // Some WebView versions can display formats they cannot pass to createImageBitmap.
            }
        }
        if (!bitmap) {
            url = URL.createObjectURL(blob);
            bitmap = new Image();
            bitmap.src = url;
            await bitmap.decode();
        }
        const canvas = document.createElement('canvas');
        const scale = Math.min(width / bitmap.width, maxHeight / bitmap.height,
            Math.sqrt(maxPixels / (bitmap.width * bitmap.height)));
        canvas.width = Math.max(1, Math.floor(bitmap.width * scale));
        canvas.height = Math.max(1, Math.floor(bitmap.height * scale));
        checkSize(canvas.width, canvas.height);
        const context = canvas.getContext('2d', { alpha:type !== 'image/jpeg' });
        if (type === 'image/jpeg') {
            context.fillStyle = 'white';
            context.fillRect(0, 0, canvas.width, canvas.height);
        }
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const result = await new Promise(resolve => canvas.toBlob(resolve, type, .92));
        if (!result?.size) throw new Error('无法缩放这张图片。');
        return { blob:result, width:canvas.width, height:canvas.height };
    } finally {
        bitmap?.close?.();
        if (url) URL.revokeObjectURL(url);
    }
}

export async function prepareImage(source, { maxWidth, maxHeight, maxPixels, type }) {
    let image = await inspectImage(source);
    const { width, height } = image;
    const scale = Math.min(1, maxWidth / width, maxHeight / height, Math.sqrt(maxPixels / (width * height)));
    if (scale < 1 || type || image.blob.size > 12 * 1024 * 1024 || image.blob.type === 'image/svg+xml') {
        const pending = resizeQueue.then(() => resizeImage(image.blob, Math.max(1, Math.floor(width * scale)),
            type || 'image/webp', maxHeight, maxPixels));
        resizeQueue = pending.catch(() => {});
        image = await pending;
    }
    return { ...image, bytes:image.blob.size + image.width * image.height * 4 };
}

export function chapterImages() {
    const images = new Map();
    let bytes = 0;
    let released = false;
    return {
        async set(node, key, source) {
            if (released) return false;
            if (!images.has(key)) {
                let image = null;
                try {
                    if (bytes < 48 * 1024 * 1024) {
                        const result = await prepareImage(await source(), {
                            maxWidth:1800, maxHeight:6000, maxPixels:3_000_000,
                        });
                        if (!released && bytes + result.bytes <= 48 * 1024 * 1024) {
                            bytes += result.bytes;
                            image = { url:URL.createObjectURL(result.blob), width:result.width, height:result.height };
                        }
                    }
                } catch {
                    // A damaged or oversized illustration does not hide the chapter's text.
                }
                if (released) return false;
                images.set(key, image);
            }
            const image = images.get(key);
            if (!image) return false;
            node.setAttribute('width', image.width);
            node.setAttribute('height', image.height);
            node.setAttribute('src', image.url);
            return true;
        },
        release() {
            released = true;
            for (const image of images.values()) if (image) URL.revokeObjectURL(image.url);
            images.clear();
        },
    };
}
