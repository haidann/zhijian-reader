import { NOVELS, bookTitle, nodeWithText, openNovel, openComic } from './formats.js';
import * as OpenCC from './vendor/opencc.js';

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const byId = id => document.getElementById(id);
const surface = byId('surface');
const converters = {
    simplified: OpenCC.Converter({ from:'twp', to:'cn' }),
    taiwan: OpenCC.Converter({ from:'cn', to:'twp' }),
};
const convert = (text, script) => converters[script]?.(text) ?? text;
let pinch = null;

export class Reader {
    constructor(onPosition, onContinuous, onUpscaleUnavailable) {
        this.onPosition = onPosition;
        this.onContinuous = onContinuous;
        this.onUpscaleUnavailable = onUpscaleUnavailable;
        this.session = 0;
        this.draw = 0;
        this.index = 0;
        this.ratio = 0;
        this.prefs = {};
        surface.addEventListener('scroll', () => this.scrolled(), { passive:true });
        surface.addEventListener('click', event => this.anchorClick(event));
        new ResizeObserver(() => {
            if (this.isNovel && !this.isNovelContinuous && this.engine && !this.busy) {
                this.measureVerticalColumns();
                this.restore(this.ratio);
            }
        }).observe(surface);
        this.comicGestures();
    }

    get isNovel() { return this.engine ? Boolean(this.engine.sections) : NOVELS.has(this.item?.format); }
    get count() { return this.isNovel ? this.engine?.sections.length || 0 : this.engine?.pages.length || 0; }
    get isVertical() { return this.isNovel && this.prefs.layout === 'vertical'; }
    get isNovelContinuous() { return this.isNovel && this.prefs.layout === 'continuous'; }
    get isStrip() { return !this.isNovel && this.prefs.comic === 'scroll'; }
    get isSpread() { return !this.isNovel && this.prefs.comic?.startsWith('spread-'); }
    get isReversed() {
        return this.isVertical || (!this.isNovel && (this.prefs.comic === 'rtl'
            || this.prefs.comic === 'spread-rtl'
            || (this.prefs.comic === 'auto' && this.engine?.direction === 'rtl')));
    }
    get chapterName() {
        if (!this.isNovel) return '';
        return this.toc?.findLast(item => item.index <= this.index)?.label ?? '第 ' + (this.index + 1) + ' 节';
    }

    notify(message = '') {
        const node = byId('reader-message');
        node.hidden = !message;
        node.textContent = message;
    }

    async open(item, getFile, prefs, position = {}) {
        this.close();
        const session = this.session;
        this.item = item;
        this.getFile = getFile;
        this.prefs = { ...prefs };
        byId('reader-title').textContent = bookTitle(item);
        byId('reader-chapter').textContent = '';
        byId('progress').textContent = '';
        this.notify('正在打开书籍…');
        const novel = this.isNovel;
        try {
            const engine = novel ? await openNovel(item, getFile, prefs.encoding) : await openComic(item, getFile);
            if (session !== this.session) {
                await engine.dispose?.();
                return;
            }
            this.engine = engine;
            if (!this.count) throw new Error('文件里没有可显示的内容。');
            this.toc = engine.toc?.length ? engine.toc : this.isNovel
                ? engine.sections.map((_, index) => ({ index, label:'第 ' + (index + 1) + ' 节' }))
                : [];
            if (engine.title) byId('reader-title').textContent = convert(engine.title, prefs.script);
            await this.show(position.index ?? engine.startIndex ?? 0, position.ratio ?? 0);
        } catch (error) {
            if (this.session === session) this.failure(error, '无法打开这本书。请检查文件格式、密码或完整性。');
        }
    }

    failure(error, fallback) {
        console.warn(error);
        this.notify(/[\u3400-\u9fff]/u.test(error?.message ?? '') ? error.message : fallback);
        this.refresh();
    }

    close() {
        this.session++;
        this.draw++;
        this.observer?.disconnect();
        this.observer = null;
        this.stripRestore = null;
        this.novelLoading = new Set();
        this.upscaleWorker?.terminate();
        this.upscaleWorker = null;
        if (this.upscaledURL) URL.revokeObjectURL(this.upscaledURL);
        this.upscaledURL = null;
        this.spreadEnhancedURLs?.forEach(url => URL.revokeObjectURL(url));
        this.spreadEnhancedURLs = [];
        this.engine?.dispose?.()?.catch?.(error => console.warn(error));
        this.engine = null;
        this.item = null;
        this.toc = null;
        this.index = 0;
        this.ratio = 0;
        this.busy = false;
        this.zoom = 1;
        this.displayedPage = null;
        this.columns = [];
        this.resetImages();
        surface.className = '';
        surface.style.removeProperty('clip-path');
        surface.replaceChildren();
    }

    resetImages() {
        this.stripEnhancedURLs?.forEach(url => URL.revokeObjectURL(url));
        this.stripEnhancedURLs = new Map();
        this.images?.forEach(async pending => {
            try {
                const url = await pending;
                if (url.startsWith('blob:')) URL.revokeObjectURL(url);
            } catch {
                // Failed image loads do not own an object URL.
            }
        });
        this.images = new Map();
    }

    async image(index) {
        if (!this.images.has(index)) {
            const engine = this.engine;
            const pending = Promise.resolve().then(() => engine.load(index));
            this.images.set(index, pending);
        }
        return this.images.get(index);
    }

    evictImages(index, radius) {
        for (const [page, pending] of this.images) {
            if (Math.abs(index - page) <= radius) continue;
            this.images.delete(page);
            pending.then(url => { if (url.startsWith('blob:')) URL.revokeObjectURL(url); }, () => {});
            if (this.isStrip) {
                const frame = surface.querySelector('[data-page="' + page + '"]');
                if (frame && !frame.classList.contains('loading')) {
                    const image = frame.querySelector('img');
                    const enhanced = this.stripEnhancedURLs?.get(image);
                    if (enhanced) {
                        URL.revokeObjectURL(enhanced);
                        this.stripEnhancedURLs.delete(image);
                    }
                    frame.style.minHeight = frame.offsetHeight + 'px';
                    frame.replaceChildren();
                    this.observer?.observe(frame);
                }
            }
        }
    }

    refresh() {
        const progress = this.count ? (this.isNovel ? (this.index + this.ratio) / this.count : (this.index + 1) / this.count) : 0;
        byId('progress-line').style.width = (progress * 100).toFixed(1) + '%';
        byId('progress').textContent = !this.count ? '' : this.isNovel
            ? Math.min(100, Math.floor(progress * 100)) + '%'
            : this.isSpread && this.index + 1 < this.count
                ? (this.index + 1) + '–' + (this.index + 2) + ' / ' + this.count
                : (this.index + 1) + ' / ' + this.count;
        byId('reader-chapter').textContent = this.isNovel
            ? convert(this.chapterName, this.prefs.script) : this.item?.format.toUpperCase() ?? '';
        byId('bookmark').disabled = !this.engine || !this.count;
        byId('toc').disabled = !this.engine || !this.count;
        byId('toc').textContent = this.isNovel ? '目录' : '跳页';
        const next = byId('next');
        const prev = byId('previous');
        next.disabled = !this.count || ((!this.isNovel && this.index + (this.isSpread ? 2 : 1) >= this.count)
            || (this.isNovel && this.index === this.count - 1 && (this.extent() < 2 || this.ratio >= .995)));
        prev.disabled = !this.count || (this.index === 0 && (!this.isNovel || this.extent() < 2 || this.ratio <= .005));
        const controls = byId('bookmark');
        const counter = byId('progress');
        const first = this.isReversed ? next : prev;
        if (controls.previousElementSibling !== first) {
            controls.before(first);
            counter.after(this.isReversed ? prev : next);
        }
        next.textContent = this.isReversed ? '‹ 下一页' : '下一页 ›';
        prev.textContent = this.isReversed ? '上一页 ›' : '‹ 上一页';
    }

    position() { return { index:this.index, ratio:this.ratio }; }

    persist() {
        if (this.item && this.engine && this.count) this.onPosition(this.item, this.position(), this.isNovel);
        this.refresh();
    }

    extent() {
        return this.isVertical ? Math.max(0, surface.scrollWidth - surface.clientWidth)
            : Math.max(0, surface.scrollHeight - surface.clientHeight);
    }

    restore(ratio) {
        this.ratio = clamp(Number(ratio) || 0, 0, 1);
        const distance = this.extent() * this.ratio;
        if (this.isVertical) surface.scrollLeft = -distance;
        else surface.scrollTop = distance;
        this.maskVerticalEdges();
    }

    measureVerticalColumns() {
        this.columns = [];
        const article = surface.querySelector('.novel.vertical');
        if (!this.isVertical || !article) return;
        const edge = surface.getBoundingClientRect().right - surface.scrollLeft;
        const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        const segments = [];
        while (walker.nextNode()) {
            const node = walker.currentNode;
            if (!node.data.trim()) continue;
            range.selectNodeContents(node);
            for (const rect of range.getClientRects()) {
                if (rect.width > 1 && rect.height > 1) segments.push({ start:edge - rect.right, end:edge - rect.left });
            }
        }
        segments.sort((a, b) => a.start - b.start);
        for (const segment of segments) {
            const last = this.columns.at(-1);
            if (last && segment.start < last.end) last.end = Math.max(last.end, segment.end);
            else this.columns.push(segment);
        }
    }

    maskVerticalEdges() {
        if (!this.isVertical || !this.columns?.length) {
            surface.style.removeProperty('clip-path');
            return;
        }
        // A column crossing a screen edge disappears as a whole, so glyphs stay intact.
        const start = -surface.scrollLeft;
        const end = start + surface.clientWidth;
        const right = this.columns.find(column => column.start < start && column.end > start);
        const left = this.columns.find(column => column.start < end && column.end > end);
        const leftInset = left ? Math.min(65, end - left.start + 1) : 0;
        const rightInset = right ? Math.min(65, right.end - start + 1) : 0;
        surface.style.clipPath = 'inset(0 ' + rightInset + 'px 0 ' + leftInset + 'px)';
    }

    verticalTurn(offset, direction) {
        const width = surface.clientWidth;
        const gap = 14;
        if (direction > 0) {
            const column = this.columns.find(candidate => candidate.end > offset + width - gap
                && candidate.start > offset + width / 2);
            return column ? column.start - gap : offset + width * .91;
        }
        const target = offset - width + gap;
        const column = this.columns.find(candidate => candidate.start >= target);
        return column && column.start < offset - width / 2 ? column.start - gap : offset - width * .91;
    }

    scrolled() {
        if (!this.engine || this.busy) return;
        if (this.isNovelContinuous) {
            const articles = [...surface.querySelectorAll('article[data-section]')];
            const bounds = surface.getBoundingClientRect();
            const readingLine = bounds.top + bounds.height * .35;
            const atEnd = surface.scrollTop + surface.clientHeight >= surface.scrollHeight - 2
                && Number(articles.at(-1)?.dataset.section) === this.count - 1;
            const current = atEnd ? articles.at(-1)
                : articles.find(article => article.getBoundingClientRect().bottom > readingLine) ?? articles.at(-1);
            if (current) {
                const rect = current.getBoundingClientRect();
                this.index = Number(current.dataset.section);
                this.ratio = clamp((readingLine - rect.top) / Math.max(1, rect.height), 0, 1);
                this.persist();
            }
            if (surface.scrollTop < surface.clientHeight && Number(articles[0]?.dataset.section) > 0)
                this.loadNovelNeighbor(Number(articles[0].dataset.section) - 1, true, this.draw);
            if (surface.scrollHeight - surface.scrollTop - surface.clientHeight < surface.clientHeight * 2
                    && Number(articles.at(-1)?.dataset.section) < this.count - 1)
                this.loadNovelNeighbor(Number(articles.at(-1).dataset.section) + 1, false, this.draw);
        } else if (this.isNovel) {
            this.maskVerticalEdges();
            const extent = this.extent();
            const offset = this.isVertical ? -surface.scrollLeft : surface.scrollTop;
            const ratio = extent < 2 ? 1 : clamp(offset / extent, 0, 1);
            if (Math.abs(ratio - this.ratio) > .0001) {
                this.ratio = ratio;
                this.persist();
            }
        } else if (this.isStrip && !this.stripRestore && surface.scrollTop !== this.lastStripOffset) {
            this.lastStripOffset = surface.scrollTop;
            const bounds = surface.getBoundingClientRect();
            const page = [...surface.querySelectorAll('[data-page]')].find(figure => {
                const frame = figure.getBoundingClientRect();
                return frame.top <= bounds.top + 1 && frame.bottom > bounds.top + 1;
            });
            if (!page || page.classList.contains('loading') || !page.firstElementChild) return;
            const index = Number(page.dataset.page);
            const frame = page.getBoundingClientRect();
            const ratio = clamp((bounds.top - frame.top) / Math.max(1, frame.height), 0, 1);
            if (index !== this.index) this.evictImages(index, 12);
            this.index = index;
            this.ratio = ratio;
            this.persist();
            const image = page.querySelector('img');
            if (image && this.prefs.upscale === 'anime4k' && !this.upscaleUnavailable && !this.upscaleWorker && !this.stripEnhancedURLs.has(image))
                this.enhancePage(image, this.draw);
        }
    }

    async show(index, ratio = 0, target = null) {
        if (!this.count) return;
        this.index = clamp(Math.floor(Number(index) || 0), 0, this.count - 1);
        this.ratio = clamp(Number(ratio) || 0, 0, 1);
        if (this.isStrip && this.observer) {
            this.restoreStrip(surface.querySelector('[data-page="' + this.index + '"]'));
            return;
        }
        const renderId = ++this.draw;
        this.busy = true;
        this.notify();
        try {
            if (this.isNovel) await this.drawNovel(renderId, this.index, this.ratio, target);
            else if (this.isStrip) this.drawStrip(renderId);
            else await this.drawPage(renderId, this.index);
        } catch (error) {
            if (this.draw === renderId) this.failure(error, '这一页读取失败，可以尝试跳到下一页。');
        } finally {
            if (this.draw === renderId) {
                this.busy = false;
                this.persist();
            }
        }
    }

    async makeNovelArticle(index, target) {
        const result = await this.engine.content(index, target);
        const article = document.createElement('article');
        article.className = 'novel ' + this.prefs.layout;
        article.lang = this.prefs.script === 'taiwan' ? 'zh-TW' : 'zh-CN';
        article.append(result.fragment ?? result);
        const transformer = converters[this.prefs.script];
        if (transformer) {
            const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) walker.currentNode.data = transformer(walker.currentNode.data);
        }
        if (this.isVertical) {
            const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
            const numbers = [];
            while (walker.nextNode()) {
                if (/(?<![0-9])[0-9]{1,2}(?![0-9])/u.test(walker.currentNode.data)) numbers.push(walker.currentNode);
            }
            for (const node of numbers) {
                const text = node.data;
                const fragments = document.createDocumentFragment();
                let start = 0;
                for (const match of text.matchAll(/(?<![0-9])[0-9]{1,2}(?![0-9])/gu)) {
                    fragments.append(text.slice(start, match.index));
                    const span = nodeWithText('span', match[0]);
                    span.className = 'tcy';
                    fragments.append(span);
                    start = match.index + match[0].length;
                }
                fragments.append(text.slice(start));
                node.replaceWith(fragments);
            }
        }
        return { article, result };
    }

    async drawNovel(renderId, index, ratio, target) {
        const { article, result } = await this.makeNovelArticle(index, target);
        if (this.draw !== renderId) return;
        surface.className = this.prefs.layout;
        if (this.isNovelContinuous) article.dataset.section = index;
        surface.replaceChildren(article);
        const anchor = result.anchorId && [...article.querySelectorAll('[data-book-id]')]
            .find(element => element.dataset.bookId === result.anchorId);
        if (this.isNovelContinuous) {
            surface.scrollTop = Math.max(0, article.offsetHeight * ratio - surface.clientHeight * .35);
            this.ratio = ratio;
            if (anchor) anchor.scrollIntoView({ block:'start' });
            this.loadNovelNeighbor(index + 1, false, renderId);
            return;
        }
        this.measureVerticalColumns();
        this.restore(ratio);
        if (anchor) this.goToAnchor(anchor);
        if (this.extent() < 2) this.ratio = 1;
        if (ratio > 0 && !anchor) {
            for (const image of article.querySelectorAll('img')) {
                if (!image.complete) image.addEventListener('load', () => {
                    if (this.draw === renderId) {
                        this.measureVerticalColumns();
                        if (Math.abs(this.ratio - ratio) < .01) this.restore(ratio);
                    }
                }, { once:true });
            }
        }
    }

    async loadNovelNeighbor(index, before, renderId) {
        if (index < 0 || index >= this.count || this.novelLoading.has(index)
                || surface.querySelector('article[data-section="' + index + '"]')) return;
        this.novelLoading.add(index);
        try {
            const { article } = await this.makeNovelArticle(index);
            if (this.draw !== renderId || !this.isNovelContinuous) return;
            article.dataset.section = index;
            if (before) {
                const previous = surface.scrollHeight;
                surface.prepend(article);
                surface.scrollTop += surface.scrollHeight - previous;
            } else {
                surface.append(article);
                if (surface.scrollHeight <= surface.clientHeight * 2) {
                    requestAnimationFrame(() => this.loadNovelNeighbor(index + 1, false, renderId));
                }
            }
        } catch (error) {
            console.warn(error);
        } finally {
            this.novelLoading.delete(index);
        }
    }

    goToAnchor(element) {
        element.scrollIntoView({ block:'start', inline:'start' });
        const start = this.isVertical ? -surface.scrollLeft : surface.scrollTop;
        this.ratio = this.extent() ? clamp(start / this.extent(), 0, 1) : 1;
    }

    anchorClick(event) {
        const link = event.target.closest('a[data-anchor]');
        if (!link) return;
        const target = [...surface.querySelectorAll('[data-book-id]')]
            .find(element => element.dataset.bookId === link.dataset.anchor);
        if (target) {
            this.goToAnchor(target);
            this.persist();
        }
    }

    async drawPage(renderId, index) {
        this.upscaleWorker?.terminate();
        this.upscaleWorker = null;
        if (!surface.querySelector('.comic-page img')) {
            surface.className = 'comic-surface';
            const loading = nodeWithText('p', '正在读取页面…');
            loading.className = 'page-error comic-page';
            surface.replaceChildren(loading);
        }
        const indexes = this.isSpread && index + 1 < this.count ? [index, index + 1] : [index];
        const images = await Promise.all(indexes.map(async page => {
            const url = await this.image(page);
            const image = document.createElement('img');
            image.alt = '第 ' + (page + 1) + ' 页';
            image.draggable = false;
            image.src = url;
            await image.decode();
            return image;
        }));
        if (this.draw !== renderId) return;
        const frame = document.createElement('div');
        frame.className = 'comic-page' + (this.isSpread ? ' spread' : '');
        if (surface.querySelector('.comic-page img') && this.displayedPage !== index) {
            const forward = index > this.displayedPage;
            frame.classList.add(forward === this.isReversed ? 'turn-next' : 'turn-previous');
        }
        if (this.isSpread) {
            const spread = document.createElement('div');
            spread.className = 'comic-spread';
            spread.append(...(this.isReversed ? images.toReversed() : images));
            frame.append(spread);
        } else frame.append(images[0]);
        this.zoom = 1;
        surface.className = 'comic-surface';
        surface.replaceChildren(frame);
        if (this.upscaledURL) URL.revokeObjectURL(this.upscaledURL);
        this.upscaledURL = null;
        this.spreadEnhancedURLs?.forEach(url => URL.revokeObjectURL(url));
        this.spreadEnhancedURLs = [];
        this.displayedPage = index;
        surface.scrollTo(0, 0);
        this.evictImages(index, 2);
        const following = index + indexes.length;
        if (following < this.count) this.image(following).catch(() => {});
        if (this.prefs.upscale === 'anime4k' && !this.upscaleUnavailable)
            this.enhancePage(images[0], renderId, images[1]);
    }

    async enhancePage(image, renderId, nextImage) {
        try {
            if (!window.Worker || !window.createImageBitmap || !window.OffscreenCanvas) {
                this.upscaleUnavailable = true;
                this.onUpscaleUnavailable?.();
                return;
            }
            const response = await fetch(image.src);
            if (!response.ok || this.draw !== renderId) return;
            const source = await response.blob();
            if (this.draw !== renderId) return;
            const { createUpscaleWorker } = await import('./upscale-loader.js');
            const { worker, url:workerURL } = await createUpscaleWorker();
            if (this.draw !== renderId || !image.isConnected) {
                worker.terminate();
                URL.revokeObjectURL(workerURL);
                return;
            }
            this.upscaleWorker = worker;
            const timer = setTimeout(() => {
                worker.terminate();
                URL.revokeObjectURL(workerURL);
                if (this.upscaleWorker === worker) this.upscaleWorker = null;
            }, 20000);
            worker.onmessage = async event => {
                clearTimeout(timer);
                worker.terminate();
                URL.revokeObjectURL(workerURL);
                if (this.upscaleWorker === worker) this.upscaleWorker = null;
                if (event.data.error?.includes('GPU unavailable')) {
                    this.upscaleUnavailable = true;
                    this.onUpscaleUnavailable?.();
                }
                if (!event.data.image || this.draw !== renderId || !image.isConnected || this.zoom > 1.02) return;
                const url = URL.createObjectURL(event.data.image);
                const enhanced = new Image();
                enhanced.src = url;
                try {
                    await enhanced.decode();
                    if (this.draw !== renderId || !image.isConnected || this.zoom > 1.02) return URL.revokeObjectURL(url);
                    image.src = url;
                    if (this.isStrip) this.stripEnhancedURLs.set(image, url);
                    else if (this.isSpread) this.spreadEnhancedURLs.push(url);
                    else this.upscaledURL = url;
                    if (nextImage) this.enhancePage(nextImage, renderId);
                } catch {
                    URL.revokeObjectURL(url);
                }
            };
            worker.onerror = () => {
                clearTimeout(timer);
                worker.terminate();
                URL.revokeObjectURL(workerURL);
                if (this.upscaleWorker === worker) this.upscaleWorker = null;
            };
            worker.postMessage(source);
        } catch (error) {
            console.warn('Image enhancement unavailable', error);
        }
    }

    drawStrip(renderId) {
        const strip = document.createElement('article');
        strip.className = 'strip';
        this.observer = new IntersectionObserver(entries => {
            for (const entry of entries) {
                if (!entry.isIntersecting || this.draw !== renderId) continue;
                const figure = entry.target;
                this.observer.unobserve(figure);
                this.stripPage(figure, renderId);
            }
        }, { root:surface, rootMargin:'450px' });
        for (let index = 0; index < this.count; index++) {
            const figure = document.createElement('figure');
            figure.dataset.page = index;
            strip.append(figure);
            this.observer.observe(figure);
        }
        surface.className = 'comic-surface';
        surface.replaceChildren(strip);
        this.restoreStrip(strip.children[this.index]);
    }

    restoreStrip(figure) {
        this.stripRestore = { figure, ratio:this.ratio };
        const image = figure.querySelector('img');
        if (image?.complete && image.naturalWidth > 0) this.finishStripRestore(figure, true);
        else {
            this.alignStrip(figure, 0);
            if (!figure.classList.contains('loading')) {
                this.observer.unobserve(figure);
                this.stripPage(figure, this.draw);
            }
        }
    }

    alignStrip(figure, ratio) {
        const frame = figure.getBoundingClientRect();
        surface.scrollTop += frame.top - surface.getBoundingClientRect().top + frame.height * ratio;
        this.lastStripOffset = surface.scrollTop;
    }

    finishStripRestore(figure, loaded) {
        if (this.stripRestore?.figure !== figure) return;
        const ratio = loaded ? this.stripRestore.ratio : 0;
        this.alignStrip(figure, ratio);
        this.ratio = ratio;
        this.stripRestore = null;
        if (!this.busy) this.persist();
    }

    async stripPage(figure, renderId) {
        if (figure.classList.contains('loading')) return;
        const index = Number(figure.dataset.page);
        figure.classList.add('loading');
        const error = () => {
            const message = nodeWithText('p', '第 ' + (index + 1) + ' 页读取失败');
            message.className = 'page-error';
            figure.replaceChildren(message);
            figure.classList.remove('loading');
            this.finishStripRestore(figure, false);
        };
        try {
            const source = await this.image(index);
            if (this.draw !== renderId) return;
            const image = document.createElement('img');
            image.alt = '第 ' + (index + 1) + ' 页';
            image.addEventListener('error', error, { once:true });
            image.addEventListener('load', () => {
                figure.classList.remove('loading');
                figure.style.removeProperty('min-height');
                this.finishStripRestore(figure, true);
                if (index === this.index && this.prefs.upscale === 'anime4k' && !this.upscaleUnavailable && !this.upscaleWorker)
                    this.enhancePage(image, renderId);
            }, { once:true });
            image.src = source;
            figure.replaceChildren(image);
        } catch {
            if (this.draw === renderId) error();
        }
    }

    async step(direction) {
        if (this.busy || !this.count) return;
        if (!this.isNovel) return this.show(this.index + direction * (this.isSpread ? 2 : 1));
        if (this.isNovelContinuous) {
            surface.scrollBy({ top:direction * surface.clientHeight * .9, behavior:'smooth' });
            return;
        }
        const extent = this.extent();
        const offset = this.isVertical ? -surface.scrollLeft : surface.scrollTop;
        const viewport = this.isVertical ? surface.clientWidth : surface.clientHeight;
        if (extent > 2 && ((direction > 0 && offset < extent - 2) || (direction < 0 && offset > 2))) {
            const target = this.isVertical ? this.verticalTurn(offset, direction) : offset + direction * viewport * .91;
            this.restore(clamp(target / extent, 0, 1));
            this.persist();
        } else if (this.index + direction >= 0 && this.index + direction < this.count) {
            await this.show(this.index + direction, direction < 0 ? 1 : 0);
        }
    }

    async settings(next) {
        if (!this.item) return;
        const previous = this.prefs;
        const position = this.position();
        if (this.isNovel && this.item.format === 'txt' && previous.encoding !== next.encoding) {
            return this.open(this.item, this.getFile, next, position);
        }
        this.prefs = { ...next };
        if (this.engine && this.isNovel && (previous.script !== next.script || previous.layout !== next.layout
            || previous.font !== next.font || previous.leading !== next.leading)) {
            byId('reader-title').textContent = convert(this.engine.title || bookTitle(this.item), next.script);
            return this.show(position.index, position.ratio);
        }
        if (this.engine && !this.isNovel && previous.comic !== next.comic) {
            this.observer?.disconnect();
            this.observer = null;
            this.stripRestore = null;
            this.resetImages();
            return this.show(position.index, this.isStrip ? position.ratio : 0);
        }
        if (this.engine && !this.isNovel && previous.upscale !== next.upscale) {
            if (this.isStrip) {
                this.observer?.disconnect();
                this.observer = null;
                this.resetImages();
            }
            return this.show(position.index, this.isStrip ? position.ratio : 0);
        }
    }

    comicGestures() {
        let point = null;
        const comicPage = () => this.item && !this.isNovel && !this.isStrip && surface.querySelector('.comic-page img');
        const zoomTo = (value, clientX, clientY) => {
            if (!comicPage()) return;
            const frame = surface.firstElementChild;
            const image = this.isSpread ? frame.querySelector('.comic-spread') : comicPage();
            const before = image.getBoundingClientRect();
            const x = clamp((clientX - before.left) / Math.max(before.width, 1), 0, 1);
            const y = clamp((clientY - before.top) / Math.max(before.height, 1), 0, 1);
            this.zoom = clamp(value, 1, 3.6);
            frame.classList.toggle('zoomed', this.zoom > 1.02);
            frame.style.setProperty('--zoom-width', this.zoom * surface.clientWidth + 'px');
            if (this.zoom <= 1.02) surface.scrollTo(0, 0);
            else {
                const after = image.getBoundingClientRect();
                surface.scrollLeft += after.left + x * after.width - clientX;
                surface.scrollTop += after.top + y * after.height - clientY;
            }
        };
        const distance = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
        surface.addEventListener('dblclick', event => {
            if (comicPage()) zoomTo(this.zoom > 1.02 ? 1 : 1.75, event.clientX, event.clientY);
        });
        surface.addEventListener('touchstart', event => {
            if (!comicPage()) return;
            if (event.touches.length === 2) {
                point = null;
                pinch = { distance:distance(event.touches), zoom:this.zoom };
            } else if (event.touches.length === 1 && this.zoom <= 1.02) {
                point = { x:event.touches[0].clientX, y:event.touches[0].clientY };
            }
        }, { passive:true });
        surface.addEventListener('touchmove', event => {
            if (pinch && event.touches.length === 2 && comicPage() && event.cancelable) {
                event.preventDefault();
                zoomTo(pinch.zoom * distance(event.touches) / Math.max(1, pinch.distance),
                    (event.touches[0].clientX + event.touches[1].clientX) / 2,
                    (event.touches[0].clientY + event.touches[1].clientY) / 2);
            }
        }, { passive:false });
        surface.addEventListener('touchend', event => {
            if (event.touches.length === 0 && point && comicPage()) {
                const dx = event.changedTouches[0].clientX - point.x;
                const dy = event.changedTouches[0].clientY - point.y;
                if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                    this.step(Math.sign(dx) * (this.isReversed ? 1 : -1));
                } else if (dy > 80 && dy > Math.abs(dx) * 1.4) {
                    this.onContinuous?.();
                }
                point = null;
            }
            if (event.touches.length < 2) pinch = null;
        }, { passive:true });
        surface.addEventListener('touchcancel', () => { point = null; pinch = null; }, { passive:true });
    }
}

export { convert };
