import { NOVELS, bookTitle, labelFormat, nodeWithText, openNovel, openComic } from './formats.js';
import { prepareImage } from './image-budget.js';
import { SectionProgress } from './vendor/foliate/progress.js';
import * as OpenCC from './vendor/opencc.js';

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const byId = id => document.getElementById(id);
const surface = byId('surface');
const STRIP_BYTES = 56 * 1024 * 1024;
const STRIP_PAGES = 8;
const converters = {
    simplified: OpenCC.Converter({ from:'twp', to:'cn' }),
    taiwan: OpenCC.Converter({ from:'cn', to:'twp' }),
};
const convert = (text, script) => converters[script]?.(text) ?? text;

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
        this.comicQueue = Promise.resolve();
        this.novelQueue = Promise.resolve();
        this.articles = new Map();
        let scrollFrame;
        surface.addEventListener('scroll', () => {
            if (scrollFrame) return;
            scrollFrame = requestAnimationFrame(() => {
                scrollFrame = null;
                this.scrolled();
            });
        }, { passive:true });
        surface.addEventListener('click', event => this.anchorClick(event));
        new ResizeObserver(() => {
            if (this.stripFrames) {
                this.updateStripEnd();
                this.restoreStrip(this.stripFrames[this.index]);
            } else if (this.isNovel && !this.isNovelContinuous && this.engine && !this.busy) {
                if (!this.isVertical || this.measureVerticalColumns()) this.restore(this.ratio);
            }
        }).observe(surface);
        this.readingGestures();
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
        const toc = this.toc || [];
        for (let i = toc.length - 1; i >= 0; i--) if (toc[i].index <= this.index) return toc[i].label;
        return '第 ' + (this.index + 1) + ' 节';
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
        byId('reader-seek').disabled = true;
        this.notify('正在打开书籍…');
        await new Promise(requestAnimationFrame);
        if (session !== this.session) return;
        const novel = this.isNovel;
        try {
            const engine = novel ? await openNovel(item, getFile, prefs.encoding) : await openComic(item, getFile);
            if (session !== this.session) {
                await engine.dispose?.();
                return;
            }
            this.engine = engine;
            if (!this.count) throw new Error('文件里没有可显示的内容。');
            if (this.isNovel) {
                const sections = engine.sections;
                const known = sections.filter(section => section.linear !== 'no' && section.size > 0);
                const typical = known.length ? known.reduce((sum, section) => sum + section.size, 0) / known.length : 1;
                const linear = sections.some(section => section.linear !== 'no');
                this.sectionProgress = new SectionProgress(sections.map(section => ({
                    size:section.size > 0 ? section.size : typical,
                    linear:linear ? section.linear : undefined,
                })), 1, 1);
            }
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
        this.novelLoading = new Set();
        this.clearArticles();
        this.stopEnhancement?.();
        if (this.upscaledURL) URL.revokeObjectURL(this.upscaledURL);
        this.upscaledURL = null;
        this.spreadEnhancedURLs?.forEach(url => URL.revokeObjectURL(url));
        this.spreadEnhancedURLs = [];
        this.engine?.dispose?.()?.catch?.(error => console.warn(error));
        this.engine = null;
        this.item = null;
        this.toc = null;
        this.sectionProgress = null;
        this.seeking = false;
        this.lastGesture = 0;
        this.index = 0;
        this.ratio = 0;
        this.busy = false;
        this.zoom = 1;
        this.displayedPage = null;
        this.columns = [];
        this.measuredArticle = null;
        this.resetImages();
        surface.className = '';
        surface.style.removeProperty('clip-path');
        surface.replaceChildren();
    }

    resetImages() {
        this.stripFrames = null;
        this.stripRestore = null;
        this.stripLoading = null;
        this.stripImages?.forEach(image => this.releaseStripImage(image));
        this.stripImages = new Map();
        this.stripFailed = new Set();
        this.stripBytes = 0;
        this.lastStripOffset = -1;
        this.images?.forEach(pending => pending.then(image => URL.revokeObjectURL(image.url), () => {}));
        this.images = new Map();
    }

    prepareComic(index, current, strip) {
        const engine = this.engine;
        const width = surface.clientWidth * (window.devicePixelRatio || 1);
        const maxWidth = strip ? clamp(width, 480, 1800)
            : clamp(width * (this.isSpread ? 1 : 2), 800, 3000);
        const pending = this.comicQueue.then(async () => {
            if (!current()) throw new Error('Page superseded');
            const source = await engine.load(index);
            if (!current()) throw new Error('Page superseded');
            const { blob, bytes } = await prepareImage(source, {
                maxWidth, maxHeight:14_000, maxPixels:4_500_000,
            });
            if (!current()) throw new Error('Page superseded');
            return { url:URL.createObjectURL(blob), bytes };
        });
        this.comicQueue = pending.catch(() => {});
        return pending;
    }

    image(index) {
        const cache = this.images;
        if (!cache.has(index)) {
            const pending = this.prepareComic(index, () => this.images === cache && cache.has(index), false);
            cache.set(index, pending);
            pending.catch(() => { if (cache.get(index) === pending) cache.delete(index); });
        }
        return cache.get(index);
    }

    keepPagedImages(visible) {
        for (const [page, pending] of this.images) {
            if (visible.includes(page)) continue;
            this.images.delete(page);
            pending.then(image => URL.revokeObjectURL(image.url), () => {});
        }
    }

    refresh() {
        const progress = this.progress();
        const seek = byId('reader-seek');
        seek.disabled = !this.count || (!this.isNovel && this.count === 1);
        seek.dir = this.isReversed ? 'rtl' : 'ltr';
        if (!this.seeking) {
            seek.value = Math.round(1000 * (this.isNovel ? progress : this.index / Math.max(1, this.count - 1)));
            seek.setAttribute('aria-valuetext', this.isNovel ? Math.floor(progress * 100) + '%' : '第 ' + (this.index + 1) + ' 页');
        }
        byId('progress').textContent = !this.count ? '' : this.isNovel
            ? Math.min(100, Math.floor(progress * 100)) + '%'
            : this.isSpread && this.index + 1 < this.count
                ? (this.index + 1) + '–' + (this.index + 2) + ' / ' + this.count
                : (this.index + 1) + ' / ' + this.count;
        byId('reader-chapter').textContent = this.isNovel ? convert(this.chapterName, this.prefs.script)
            : this.item && this.count ? labelFormat(this.item) + ' · ' + (this.isStrip ? '条漫' : this.isReversed ? '右起' : '左起') : '';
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

    progress() {
        if (!this.count) return 0;
        if (!this.isNovel) return (this.index + 1) / this.count;
        const fractions = this.sectionProgress?.sectionFractions;
        if (!fractions) return (this.index + this.ratio) / this.count;
        const start = fractions[this.index];
        return clamp(start + this.ratio * (fractions[this.index + 1] - start), 0, 1);
    }

    seekTarget(fraction) {
        fraction = clamp(fraction, 0, 1);
        if (!this.isNovel) return [Math.round(fraction * (this.count - 1)), 0];
        if (!this.sectionProgress) return [this.index, this.ratio];
        if (fraction <= 0) return [Math.max(0, this.sectionProgress.sizes.findIndex(size => size > 0)), 0];
        if (fraction >= 1) {
            const sizes = this.sectionProgress.sizes;
            let index = sizes.length - 1;
            while (index > 0 && !sizes[index]) index--;
            return [index, 1];
        }
        return this.sectionProgress.getSection(fraction);
    }

    persist() {
        if (this.item && this.engine && this.count) this.onPosition(this.item, this.position(), this.isNovel, this.progress());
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
        const article = surface.querySelector('.novel.vertical');
        if (!this.isVertical || !article) {
            this.columns = [];
            this.measuredArticle = null;
            return false;
        }
        const size = surface.clientWidth + 'x' + surface.clientHeight;
        if (this.measuredArticle === article && this.measureSize === size) return false;
        this.measuredArticle = article;
        this.measureSize = size;
        this.columns = [];
        const edge = surface.getBoundingClientRect().right - surface.scrollLeft;
        const lineHeight = parseFloat(getComputedStyle(article).lineHeight);
        const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        const segments = [];
        while (walker.nextNode()) {
            const node = walker.currentNode;
            if (!node.data.trim() || node.parentElement.closest('rt,rp')) continue;
            range.selectNodeContents(node);
            for (const rect of range.getClientRects()) {
                if (rect.width > 1 && rect.height > 1) segments.push({ start:edge - rect.right, end:edge - rect.left });
            }
        }
        segments.sort((a, b) => a.start - b.start);
        for (const segment of segments) {
            const last = this.columns[this.columns.length - 1];
            if (last && segment.start < last.end && segment.start - last.start < lineHeight * .5)
                last.end = Math.max(last.end, segment.end);
            else this.columns.push(segment);
        }
        return true;
    }

    firstColumnAt(offset) {
        let low = 0;
        let high = this.columns.length;
        while (low < high) {
            const middle = (low + high) >>> 1;
            if (this.columns[middle].start < offset) low = middle + 1;
            else high = middle;
        }
        return low;
    }

    maskVerticalEdges() {
        if (!this.isVertical || !this.columns?.length) {
            surface.style.removeProperty('clip-path');
            return;
        }
        // A column crossing a screen edge disappears as a whole, so glyphs stay intact.
        const start = -surface.scrollLeft;
        const end = start + surface.clientWidth;
        const right = this.columns[this.firstColumnAt(start) - 1];
        const left = this.columns[this.firstColumnAt(end) - 1];
        const leftInset = left?.end > end ? Math.min(surface.clientWidth / 2, end - left.start + 1) : 0;
        const rightInset = right?.end > start ? Math.min(surface.clientWidth / 2, right.end - start + 1) : 0;
        surface.style.clipPath = 'inset(0 ' + rightInset + 'px 0 ' + leftInset + 'px)';
    }

    verticalTurn(offset, direction) {
        const width = surface.clientWidth;
        const gap = parseFloat(getComputedStyle(surface).getPropertyValue('--column-gutter')) || 20;
        if (direction > 0) {
            const edge = offset + width - gap;
            const index = this.firstColumnAt(edge);
            const crossing = this.columns[index - 1];
            const column = crossing?.end > edge && crossing.start > offset + width / 2
                ? crossing : this.columns[index];
            return column ? column.start - gap : offset + width * .91;
        }
        const target = offset - width + gap;
        const column = this.columns[this.firstColumnAt(target)];
        return column && column.start < offset - width / 2 ? column.start - gap : offset - width * .91;
    }

    scrolled() {
        if (!this.engine || this.busy) return;
        if (this.isNovelContinuous) {
            const articles = Array.from(surface.children);
            const last = articles[articles.length - 1];
            const bounds = surface.getBoundingClientRect();
            const readingLine = bounds.top + bounds.height * .35;
            const atEnd = surface.scrollTop + surface.clientHeight >= surface.scrollHeight - 2
                && Number(last?.dataset.section) === this.count - 1;
            const current = atEnd ? last : articles.find(article => article.getBoundingClientRect().bottom > readingLine) ?? last;
            if (current) {
                const rect = current.getBoundingClientRect();
                this.index = Number(current.dataset.section);
                this.ratio = clamp((readingLine - rect.top) / Math.max(1, rect.height), 0, 1);
                this.persist();
            }
            if (surface.scrollTop < surface.clientHeight && Number(articles[0]?.dataset.section) > 0)
                this.loadNovelNeighbor(Number(articles[0].dataset.section) - 1, true, this.draw);
            if (surface.scrollHeight - surface.scrollTop - surface.clientHeight < surface.clientHeight * 2
                    && Number(last?.dataset.section) < this.count - 1)
                this.loadNovelNeighbor(Number(last.dataset.section) + 1, false, this.draw);
        } else if (this.isNovel) {
            this.maskVerticalEdges();
            const extent = this.extent();
            const offset = this.isVertical ? -surface.scrollLeft : surface.scrollTop;
            const ratio = extent < 2 ? 1 : clamp(offset / extent, 0, 1);
            if (Math.abs(ratio - this.ratio) > .0001) {
                this.ratio = ratio;
                this.persist();
            }
        } else if (this.stripFrames && !this.stripRestore && surface.scrollTop !== this.lastStripOffset) {
            this.lastStripOffset = surface.scrollTop;
            this.updateStrip();
        }
    }

    async show(index, ratio = 0, target = null) {
        if (!this.count) return;
        this.index = clamp(Math.floor(Number(index) || 0), 0, this.count - 1);
        this.ratio = clamp(Number(ratio) || 0, 0, 1);
        if (this.isStrip && this.stripFrames) {
            this.restoreStrip(this.stripFrames[this.index]);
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

    async makeNovelArticle(index, target, renderId) {
        const { layout, script } = this.prefs;
        const engine = this.engine;
        const pending = this.novelQueue.then(() => {
            if (this.draw !== renderId) throw new Error('Chapter superseded');
            return engine.content(index, target);
        });
        this.novelQueue = pending.catch(() => {});
        const result = await pending;
        const article = document.createElement('article');
        article.className = 'novel ' + layout;
        article.lang = script === 'taiwan' ? 'zh-TW' : 'zh-CN';
        article.append(result.fragment ?? result);
        for (const image of article.querySelectorAll('img[width][height]')) {
            const width = image.getAttribute('width');
            image.style.width = width + 'px';
            image.style.aspectRatio = width + ' / ' + image.getAttribute('height');
            image.decoding = 'async';
        }
        const transformer = converters[script];
        if (transformer) {
            const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) walker.currentNode.data = transformer(walker.currentNode.data);
        }
        if (layout === 'vertical') {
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
        const { article, result } = await this.makeNovelArticle(index, target, renderId);
        if (this.draw !== renderId) {
            result.release?.();
            return;
        }
        surface.className = this.prefs.layout;
        if (this.isNovelContinuous) article.dataset.section = index;
        this.novelLoading = new Set();
        surface.replaceChildren(article);
        this.clearArticles();
        this.articles.set(article, result.release);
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
    }

    async loadNovelNeighbor(index, before, renderId) {
        if (this.draw !== renderId || !this.isNovelContinuous || index < 0 || index >= this.count || this.novelLoading.has(index)
                || surface.querySelector('article[data-section="' + index + '"]')) return;
        const loading = this.novelLoading;
        loading.add(index);
        try {
            const { article, result } = await this.makeNovelArticle(index, null, renderId);
            if (this.draw !== renderId || !this.isNovelContinuous) {
                result.release?.();
                return;
            }
            article.dataset.section = index;
            const anchor = surface.querySelector('article[data-section="' + this.index + '"]') || surface.firstElementChild;
            const top = anchor.getBoundingClientRect().top;
            if (before) surface.prepend(article);
            else surface.append(article);
            this.articles.set(article, result.release);
            while (this.articles.size > 5) {
                const first = surface.firstElementChild;
                const last = surface.lastElementChild;
                const remove = Math.abs(Number(first.dataset.section) - this.index) >= Math.abs(Number(last.dataset.section) - this.index)
                    ? first : last;
                remove.remove();
                this.articles.get(remove)?.();
                this.articles.delete(remove);
            }
            surface.scrollTop += anchor.getBoundingClientRect().top - top;
            if (!before && article.isConnected && surface.scrollHeight <= surface.clientHeight * 2)
                requestAnimationFrame(() => this.loadNovelNeighbor(index + 1, false, renderId));
        } catch (error) {
            if (this.draw === renderId) console.warn(error);
        } finally {
            loading.delete(index);
        }
    }

    clearArticles() {
        for (const release of this.articles.values()) release?.();
        this.articles.clear();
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
        this.stopEnhancement?.();
        if (!surface.querySelector('.comic-page img')) {
            surface.className = 'comic-surface';
            const loading = nodeWithText('p', '正在读取页面…');
            loading.className = 'page-error comic-page';
            surface.replaceChildren(loading);
        }
        const indexes = this.isSpread && index + 1 < this.count ? [index, index + 1] : [index];
        const images = await Promise.all(indexes.map(async page => {
            const { url } = await this.image(page);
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
            spread.append(...(this.isReversed ? images.slice().reverse() : images));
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
        const following = index + indexes.length;
        this.keepPagedImages([...indexes, following]);
        if (following < this.count) this.image(following).catch(() => {});
        if (this.prefs.upscale === 'anime4k' && !this.upscaleUnavailable)
            this.enhancePage(images[0], renderId, images[1]);
    }

    async enhancePage(image, renderId, nextImage) {
        if (this.stopEnhancement || image.naturalWidth * image.naturalHeight > 2400000
                || Math.max(image.naturalWidth, image.naturalHeight) > 2048) return;
        let worker;
        let workerURL;
        let timer;
        const stop = () => {
            clearTimeout(timer);
            worker?.terminate();
            if (workerURL) URL.revokeObjectURL(workerURL);
            if (this.stopEnhancement === stop) this.stopEnhancement = null;
        };
        this.stopEnhancement = stop;
        try {
            if (!window.Worker || !window.createImageBitmap || !window.OffscreenCanvas) {
                this.upscaleUnavailable = true;
                this.onUpscaleUnavailable?.();
                return stop();
            }
            const response = await fetch(image.src);
            if (!response.ok || this.stopEnhancement !== stop) return stop();
            const source = await response.blob();
            if (this.stopEnhancement !== stop) return stop();
            const { createUpscaleWorker } = await import('./upscale-loader.js');
            ({ worker, url:workerURL } = await createUpscaleWorker());
            if (this.stopEnhancement !== stop || !image.isConnected) return stop();
            timer = setTimeout(stop, 20000);
            worker.onmessage = async event => {
                stop();
                if (event.data.error?.includes('GPU unavailable')) {
                    this.upscaleUnavailable = true;
                    this.onUpscaleUnavailable?.();
                }
                if (!event.data.image || this.draw !== renderId || !image.isConnected || this.zoom > 1.02) return;
                const stripEntry = this.stripImages.get(Number(image.parentElement.dataset.page));
                const extraBytes = event.data.image.size + 16 * image.naturalWidth * image.naturalHeight;
                if (stripEntry && this.stripBytes + extraBytes > STRIP_BYTES) return;
                const url = URL.createObjectURL(event.data.image);
                if (stripEntry) {
                    this.stripBytes += extraBytes;
                    stripEntry.bytes += extraBytes;
                    stripEntry.enhancedURL = url;
                }
                const enhanced = new Image();
                enhanced.src = url;
                try {
                    await enhanced.decode();
                    if (this.draw !== renderId || !image.isConnected || this.zoom > 1.02) throw new Error('Page superseded');
                    image.src = url;
                    if (!stripEntry) {
                        if (this.isSpread) this.spreadEnhancedURLs.push(url);
                        else this.upscaledURL = url;
                    }
                    if (nextImage) this.enhancePage(nextImage, renderId);
                } catch {
                    if (stripEntry && image.isConnected) {
                        this.stripBytes -= extraBytes;
                        stripEntry.bytes -= extraBytes;
                        stripEntry.enhancedURL = null;
                    }
                    URL.revokeObjectURL(url);
                }
            };
            worker.onerror = stop;
            worker.postMessage(source);
        } catch (error) {
            stop();
            console.warn('Image enhancement unavailable', error);
        }
    }

    drawStrip() {
        const strip = document.createElement('article');
        strip.className = 'strip';
        this.stripFrames = [];
        for (let index = 0; index < this.count; index++) {
            const figure = document.createElement('figure');
            figure.dataset.page = index;
            strip.append(figure);
            this.stripFrames.push(figure);
        }
        surface.className = 'comic-surface strip-surface';
        surface.replaceChildren(strip);
        this.updateStripEnd();
        this.restoreStrip(this.stripFrames[this.index]);
    }

    updateStripEnd() {
        const last = this.stripFrames[this.stripFrames.length - 1];
        // Keep the last page alignable while its image still has a placeholder height.
        last.parentElement.style.paddingBottom = Math.max(0, surface.clientHeight - last.offsetHeight) + 'px';
    }

    restoreStrip(figure) {
        const index = Number(figure.dataset.page);
        const ratio = this.stripFailed.has(index) ? 0 : this.ratio;
        this.stripRestore = this.stripImages.has(index) || this.stripFailed.has(index) ? null : { index, ratio };
        this.alignStrip(figure, this.stripRestore ? 0 : ratio);
        this.updateStrip();
    }

    alignStrip(figure, ratio) {
        surface.scrollTop = figure.offsetTop + figure.offsetHeight * ratio;
        this.lastStripOffset = surface.scrollTop;
    }

    stripIndex(top) {
        let low = 0;
        let high = this.stripFrames.length - 1;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if (this.stripFrames[middle].offsetTop <= top + 1) low = middle;
            else high = middle - 1;
        }
        return low;
    }

    releaseStripImage(entry) {
        entry.figure.replaceChildren();
        URL.revokeObjectURL(entry.url);
        if (entry.enhancedURL) URL.revokeObjectURL(entry.enhancedURL);
        this.stripBytes -= entry.bytes;
    }

    updateStrip() {
        if (!this.stripFrames) return;
        const top = surface.scrollTop;
        const index = this.stripRestore?.index ?? this.stripIndex(top);
        const limit = this.stripIndex(top + surface.clientHeight + 160);
        const wanted = [index];
        for (let i = index + 1; i <= limit && wanted.length < STRIP_PAGES - 1; i++) wanted.push(i);
        if (index > 0 && this.stripFrames[index].offsetTop > top - 160) wanted.push(index - 1);
        this.stripWanted = wanted;
        for (const [page, entry] of this.stripImages) {
            if (wanted.includes(page)) continue;
            this.releaseStripImage(entry);
            this.stripImages.delete(page);
        }
        if (!this.stripRestore && (this.stripImages.has(index) || this.stripFailed.has(index))) {
            const frame = this.stripFrames[index];
            const ratio = clamp((top - frame.offsetTop) / Math.max(1, frame.offsetHeight), 0, 1);
            if (index !== this.index || Math.abs(this.ratio - ratio) > .0001) {
                this.index = index;
                this.ratio = ratio;
                this.persist();
            }
            const entry = this.stripImages.get(index);
            if (entry && !entry.enhancedURL && !this.stopEnhancement && this.prefs.upscale === 'anime4k' && !this.upscaleUnavailable)
                this.enhancePage(entry.figure.firstElementChild, this.draw);
        }
        const page = wanted.find(value => !this.stripImages.has(value) && !this.stripFailed.has(value));
        if (!this.stripLoading && page !== undefined) this.stripPage(page, this.draw);
    }

    async stripPage(index, renderId) {
        const frames = this.stripFrames;
        const figure = frames[index];
        this.stripLoading = figure;
        const current = () => this.draw === renderId && this.stripFrames === frames;
        let entry;
        let applied = false;
        let reserved = false;
        let waitForScroll = false;
        try {
            entry = await this.prepareComic(index, current, true);
            if (!current() || !this.stripWanted.includes(index)) return;
            const rank = this.stripWanted.indexOf(index);
            for (const value of this.stripWanted.slice(rank + 1).reverse()) {
                if (this.stripBytes + entry.bytes <= STRIP_BYTES) break;
                const victim = this.stripImages.get(value);
                if (!victim) continue;
                this.releaseStripImage(victim);
                this.stripImages.delete(value);
            }
            if (this.stripBytes + entry.bytes > STRIP_BYTES) {
                waitForScroll = true;
                return;
            }
            this.stripBytes += entry.bytes;
            reserved = true;
            const image = document.createElement('img');
            image.alt = '第 ' + (index + 1) + ' 页';
            image.src = entry.url;
            await image.decode();
            if (!current() || !this.stripWanted.includes(index)) return;
            const anchor = frames[this.stripIndex(surface.scrollTop)];
            const offset = anchor.offsetTop;
            figure.style.aspectRatio = image.naturalWidth + ' / ' + image.naturalHeight;
            figure.style.minHeight = '0';
            figure.replaceChildren(image);
            if (index === frames.length - 1) this.updateStripEnd();
            entry.figure = figure;
            this.stripImages.set(index, entry);
            applied = true;
            surface.scrollTop += anchor.offsetTop - offset;
        } catch (error) {
            if (!current()) return;
            this.stripFailed.add(index);
            const detail = /[\u3400-\u9fff]/u.test(error.message) ? ' · ' + error.message : '';
            const message = nodeWithText('p', '第 ' + (index + 1) + ' 页读取失败' + detail);
            message.className = 'page-error';
            figure.replaceChildren(message);
        } finally {
            if (entry && !applied) URL.revokeObjectURL(entry.url);
            if (current()) {
                if (reserved && !applied) this.stripBytes -= entry.bytes;
                this.stripLoading = null;
                if (this.stripRestore?.index === index && (applied || this.stripFailed.has(index))) {
                    this.ratio = applied ? this.stripRestore.ratio : 0;
                    this.alignStrip(figure, this.ratio);
                    this.stripRestore = null;
                    this.persist();
                }
                if (!waitForScroll) this.updateStrip();
            }
        }
    }

    async step(direction) {
        if (this.busy || !this.count) return;
        if (!this.isNovel) {
            const target = clamp(this.index + direction * (this.isSpread ? 2 : 1), 0, this.count - 1);
            if (target !== this.index) return this.show(target);
            return;
        }
        if (this.isNovelContinuous) {
            const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            surface.scrollBy({ top:direction * surface.clientHeight * .9, behavior:reduced ? 'auto' : 'smooth' });
            return;
        }
        const extent = this.extent();
        const offset = this.isVertical ? -surface.scrollLeft : surface.scrollTop;
        const viewport = this.isVertical ? surface.clientWidth : surface.clientHeight;
        if (extent > 2 && ((direction > 0 && offset < extent - 2) || (direction < 0 && offset > 2))) {
            const target = this.isVertical ? this.verticalTurn(offset, direction) : this.horizontalTurn(offset, viewport, direction);
            this.restore(clamp(target / extent, 0, 1));
            this.persist();
        } else if (this.index + direction >= 0 && this.index + direction < this.count) {
            await this.show(this.index + direction, direction < 0 ? 1 : 0);
        }
    }

    horizontalTurn(offset, viewport, direction) {
        const article = surface.firstElementChild;
        const line = article && parseFloat(getComputedStyle(article).lineHeight) || 34;
        const linesPerPage = Math.max(1, Math.floor(viewport / line));
        const lineIndex = direction > 0 ? Math.floor((offset + 1) / line) : Math.ceil((offset - 1) / line);
        return (lineIndex + linesPerPage * direction) * line;
    }

    async settings(next, position = this.position()) {
        if (!this.item) return;
        const previous = this.prefs;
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
            this.stopEnhancement?.();
            this.resetImages();
            return this.show(position.index, this.isStrip ? position.ratio : 0);
        }
        if (this.engine && !this.isNovel && previous.upscale !== next.upscale) {
            this.stopEnhancement?.();
            if (this.isStrip) {
                this.resetImages();
            }
            return this.show(position.index, this.isStrip ? position.ratio : 0);
        }
    }

    readingGestures() {
        let point = null;
        let pinch = null;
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
            if (!this.engine || event.target.closest('a,button')) return;
            if (event.touches.length === 2) {
                point = null;
                if (comicPage()) pinch = { distance:distance(event.touches), zoom:this.zoom };
            } else if (event.touches.length === 1 && (this.isNovel || comicPage() && this.zoom <= 1.02)) {
                point = { x:event.touches[0].clientX, y:event.touches[0].clientY, session:this.session };
            }
        }, { passive:true });
        surface.addEventListener('touchmove', event => {
            if (pinch && event.touches.length === 2 && comicPage() && event.cancelable) {
                event.preventDefault();
                this.lastGesture = performance.now();
                zoomTo(pinch.zoom * distance(event.touches) / Math.max(1, pinch.distance),
                    (event.touches[0].clientX + event.touches[1].clientX) / 2,
                    (event.touches[0].clientY + event.touches[1].clientY) / 2);
            }
        }, { passive:false });
        surface.addEventListener('touchend', event => {
            if (event.touches.length === 0 && point && point.session === this.session && !window.getSelection()?.toString()) {
                const dx = event.changedTouches[0].clientX - point.x;
                const dy = event.changedTouches[0].clientY - point.y;
                if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                    this.lastGesture = performance.now();
                    this.step(Math.sign(dx) * (this.isReversed ? 1 : -1));
                } else if (comicPage() && dy > 80 && dy > Math.abs(dx) * 1.4) {
                    this.lastGesture = performance.now();
                    this.onContinuous?.();
                }
            }
            if (event.touches.length === 0) point = null;
            if (event.touches.length < 2) pinch = null;
        }, { passive:true });
        surface.addEventListener('touchcancel', () => { point = null; pinch = null; }, { passive:true });
    }
}

export { convert };
