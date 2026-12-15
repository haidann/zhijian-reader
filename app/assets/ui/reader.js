import { NOVELS, bookTitle, labelFormat, nodeWithText, openNovel, openComic } from './formats.js';
import { prepareImage } from './image-budget.js';
import { SectionProgress } from './vendor/foliate/progress.js';
import { clamp, pageMetrics, pickPitch, coverWidths, snapOffset, pageTarget } from './paging.js';
import { captureTurn, playTurn, stopTurn, turnEffect } from './page-motion.js';
import { UpscaleSession } from './upscale-session.js';

const byId = id => document.getElementById(id);
const surface = byId('surface');
const STRIP_BYTES = 56 * 1024 * 1024;
const STRIP_PAGES = 8;
const converters = Object.create(null);
async function loadConverter(script) {
    if ((script !== 'simplified' && script !== 'traditional') || converters[script]) return;
    const { Converter } = await import('./vendor/opencc.js');
    converters[script] ||= Converter(script === 'simplified' ? { from:'twp', to:'cn' } : { from:'cn', to:'t' });
}
const convert = (text, script) => converters[script]?.(text) ?? text;

export class Reader {
    constructor(onPosition, onContinuous, onUpscaleUnavailable) {
        this.onPosition = onPosition;
        this.onContinuous = onContinuous;
        this.onUpscaleUnavailable = onUpscaleUnavailable;
        this.session = 0;
        this.draw = 0;
        this.upscaler = new UpscaleSession();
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
        surface.parentElement.addEventListener('pointerdown', stopTurn, { capture:true });
        new ResizeObserver(() => {
            stopTurn();
            if (this.stripFrames) {
                this.updateStripEnd();
                this.restoreStrip(this.stripFrames[this.index]);
            } else if (this.zoomBase && !this.busy) {
                this.resizeComicZoom();
            } else if (this.isNovel && !this.isNovelContinuous && this.engine && !this.busy) {
                if (!this.isVertical || this.measureVerticalColumns()) this.restore(this.ratio);
            }
        }).observe(surface);
        document.fonts?.addEventListener('loadingdone', () => {
            if (!this.isNovel || this.isNovelContinuous || !this.engine || this.busy || this.turnFrame) return;
            if (this.isVertical) this.measuredArticle = null;
            if (!this.isVertical || this.measureVerticalColumns()) this.restore(this.ratio);
        });
        this.readingGestures();
    }

    get isNovel() { return this.engine ? Boolean(this.engine.sections) : NOVELS.has(this.item?.format); }
    get count() { return this.isNovel ? this.engine?.sections.length || 0 : this.engine?.pages.length || 0; }
    get isVertical() { return this.isNovel && this.prefs.layout === 'vertical'; }
    get isHorizontalPaged() { return this.isNovel && this.prefs.layout === 'horizontal'; }
    get isNovelContinuous() { return this.isNovel && this.prefs.layout === 'continuous'; }
    get pageStride() { return this.isVertical ? this.stride : surface.clientWidth; }
    get isStrip() { return !this.isNovel && this.prefs.comic === 'scroll'; }
    get isSpread() { return !this.isNovel && this.prefs.comic?.startsWith('spread-'); }
    get isReversed() {
        return this.isVertical || (!this.isNovel && (this.prefs.comic === 'rtl'
            || this.prefs.comic === 'spread-rtl'
            || (['auto','single'].includes(this.prefs.comic) && this.engine?.direction === 'rtl')));
    }
    spreadStart(index) { return this.isSpread && index > 0 ? 1 + 2 * Math.floor((index - 1) / 2) : index; }
    get lastVisiblePage() { return this.isSpread && this.index > 0 ? Math.min(this.count - 1, this.index + 1) : this.index; }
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
        this.cancelPageMotion();
        this.session++;
        this.draw++;
        this.novelLoading = new Set();
        this.clearArticles();
        this.stopEnhancement?.();
        this.releasePageEnhancements();
        this.engine?.dispose?.()?.catch?.(error => console.warn(error));
        this.engine = null;
        this.item = null;
        this.toc = null;
        this.sectionProgress = null;
        this.seeking = false;
        this.suppressTap = false;
        this.index = 0;
        this.ratio = 0;
        this.busy = false;
        this.zoom = 1;
        this.zoomBase = null;
        this.displayedPage = null;
        this.columns = [];
        this.stride = 0;
        this.measuredArticle = null;
        this.resetImages();
        surface.className = '';
        this.edgeCover();
        surface.replaceChildren();
    }

    resetImages() {
        this.upscaler.clear();
        byId('upscale-stats').hidden = true;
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
        const maxWidth = strip ? clamp(width, 480, 1800) : clamp(width * 2, 800, 3000);
        const prepare = async () => {
            if (!current()) throw new Error('Page superseded');
            const source = await engine.load(index);
            if (!current()) throw new Error('Page superseded');
            const { blob, bytes } = await prepareImage(source, {
                maxWidth, maxHeight:14_000, maxPixels:4_500_000,
            });
            if (!current()) throw new Error('Page superseded');
            return { url:URL.createObjectURL(blob), bytes };
        };
        // Online pages are independent. Keep archive decoders on their serial queue.
        if (this.item.online) return Promise.resolve().then(prepare);
        const pending = this.comicQueue.then(prepare);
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

    releaseCaches() {
        this.stopEnhancement?.();
        this.upscaler.clear();
        if (this.engine && !this.isNovel && !this.isStrip && !this.busy && this.displayedPage !== null) {
            this.keepPagedImages(this.isSpread ? [this.displayedPage, this.lastVisiblePage] : [this.displayedPage]);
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
            : this.lastVisiblePage !== this.index
                ? (this.index + 1) + '–' + (this.lastVisiblePage + 1) + ' / ' + this.count
                : (this.index + 1) + ' / ' + this.count;
        byId('reader-chapter').textContent = this.isNovel ? convert(this.chapterName, this.prefs.script)
            : this.item && this.count ? (this.item.online ? '在线' : labelFormat(this.item)) + ' · '
                + (this.isStrip ? '条漫' : this.isReversed ? '右起' : '左起') : '';
        byId('bookmark').disabled = !this.engine || !this.count;
        byId('toc').disabled = !this.engine || !this.count;
        byId('toc').textContent = this.isNovel ? '目录' : '跳页';
        byId('exit-spread').hidden = !this.isSpread || !this.count;
        const next = byId('next');
        const prev = byId('previous');
        next.disabled = !this.count || ((!this.isNovel && this.lastVisiblePage >= this.count - 1)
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

    persist(immediate = false) {
        if (this.item && this.engine && this.count)
            this.onPosition(this.item, this.position(), this.isNovel, this.progress(), immediate);
        this.refresh();
    }

    extent() {
        return this.isVertical || this.isHorizontalPaged ? Math.max(0, surface.scrollWidth - surface.clientWidth)
            : Math.max(0, surface.scrollHeight - surface.clientHeight);
    }

    restore(ratio) {
        this.cancelPageMotion();
        this.ratio = clamp(Number(ratio) || 0, 0, 1);
        if (this.isHorizontalPaged) this.measureHorizontalPages();
        const extent = this.extent();
        const offset = extent * this.ratio;
        this.setPageOffset(this.isHorizontalPaged ? snapOffset(offset, extent, this.pageStride) : offset);
        if (this.isHorizontalPaged) this.ratio = extent ? this.pageOffset() / extent : 1;
    }

    measureHorizontalPages() {
        const width = this.pageStride;
        const article = surface.firstElementChild;
        if (!width || !article) return;
        surface.style.setProperty('--page-width', width + 'px');
        // Multicol overflow ends at the last column without its trailing gutter.
        const trackWidth = Math.ceil(article.scrollWidth / width) * width;
        surface.style.setProperty('--page-end', trackWidth + 'px');
    }

    pageOffset() {
        if (this.isVertical) return Math.max(0, -surface.scrollLeft);
        return this.isHorizontalPaged ? surface.scrollLeft : surface.scrollTop;
    }

    setPageOffset(offset) {
        if (this.isVertical) surface.scrollLeft = -offset;
        else if (this.isHorizontalPaged) surface.scrollLeft = offset;
        else surface.scrollTop = offset;
        this.programmaticOffset = this.pageOffset();
        this.edgeCover();
    }

    measureVerticalColumns() {
        const article = surface.querySelector('.novel.vertical');
        if (!this.isVertical || !article) {
            this.columns = [];
            this.stride = 0;
            this.measuredArticle = null;
            this.edgeCover();
            return false;
        }
        const size = surface.clientWidth + 'x' + surface.clientHeight;
        if (this.measuredArticle === article && this.measureSize === size) return false;
        this.measuredArticle = article;
        this.measureSize = size;
        this.columns = [];
        const edge = surface.getBoundingClientRect().right - surface.scrollLeft;
        const style = getComputedStyle(article);
        const fontSize = parseFloat(style.fontSize) || 21;
        const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.8;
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
        const pitch = pickPitch(this.columns.map(column => column.start), lineHeight);
        this.glyph = fontSize;
        this.stride = pageMetrics({ width:surface.clientWidth, padStart:parseFloat(style.paddingRight) || 0,
            glyph:fontSize, pitch }).stride;
        this.edgeCover();
        return true;
    }

    edgeCover() {
        const { left, right } = this.isVertical && this.columns?.length
            ? coverWidths(this.columns, this.pageOffset(), surface.clientWidth, this.glyph * 1.4)
            : { left:0, right:0 };
        byId('edge-cover').style.width = left + 'px';
        byId('edge-cover-right').style.width = right + 'px';
    }

    cancelPageMotion() {
        clearTimeout(this.settleTimer);
        clearTimeout(this.turnTimer);
        cancelAnimationFrame(this.turnFrame);
        stopTurn();
        this.turnFrame = 0;
        surface.classList.remove('turning');
    }

    scheduleSettle() {
        clearTimeout(this.settleTimer);
        if (this.draggingColumn) return;
        this.settleTimer = setTimeout(() => {
            if (this.busy || this.turnFrame || this.draggingColumn || !this.isNovel || this.isNovelContinuous) return;
            const offset = this.pageOffset();
            const target = snapOffset(offset, this.extent(), this.pageStride);
            if (Math.abs(target - offset) > 1) this.turnTo(target, true);
        }, 220);
    }

    turnTo(target, settle = false) {
        this.cancelPageMotion();
        const extent = this.extent();
        target = clamp(target, 0, extent);
        const from = this.pageOffset();
        const effect = turnEffect(this.prefs.novelTurn);
        const finish = () => {
            this.cancelPageMotion();
            this.setPageOffset(target);
            this.ratio = extent ? clamp(this.pageOffset() / extent, 0, 1) : 1;
            this.persist(true);
        };
        if (effect === 'none' || Math.abs(target - from) <= 1) return finish();
        if (!settle && effect !== 'slide') {
            const direction = Math.sign(target - from) * (this.isReversed ? -1 : 1);
            const capture = captureTurn(surface, effect, direction);
            if (capture) {
                finish();
                playTurn(surface, capture);
                return;
            }
        }
        const start = performance.now();
        const duration = clamp(150 + Math.abs(target - from) * .25, 170, 340);
        surface.classList.add('turning');
        const frame = now => {
            const time = clamp((now - start) / duration, 0, 1);
            if (time >= 1) return finish();
            this.setPageOffset(from + (target - from) * (1 - Math.pow(1 - time, 3)));
            this.turnFrame = requestAnimationFrame(frame);
        };
        this.turnFrame = requestAnimationFrame(frame);
        this.turnTimer = setTimeout(finish, 420);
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
            if (this.turnFrame) return;
            this.edgeCover();
            const extent = this.extent();
            const offset = this.pageOffset();
            const ratio = extent < 2 ? 1 : clamp(offset / extent, 0, 1);
            if (Math.abs(ratio - this.ratio) > .0001) {
                this.ratio = ratio;
                this.persist();
            }
            if (Math.abs(offset - this.programmaticOffset) > 1) this.scheduleSettle();
        } else if (this.stripFrames && !this.stripRestore && surface.scrollTop !== this.lastStripOffset) {
            this.lastStripOffset = surface.scrollTop;
            this.updateStrip();
        }
    }

    async show(index, ratio = 0, target = null, turnDirection = 0) {
        if (!this.count) return;
        this.cancelPageMotion();
        this.draggingColumn = false;
        this.index = this.spreadStart(clamp(Math.floor(Number(index) || 0), 0, this.count - 1));
        this.ratio = clamp(Number(ratio) || 0, 0, 1);
        if (this.isStrip && this.stripFrames) {
            this.restoreStrip(this.stripFrames[this.index]);
            return;
        }
        const renderId = ++this.draw;
        const requestedPage = this.index;
        this.busy = true;
        this.notify();
        let failed = false;
        try {
            if (this.isNovel) {
                await this.drawNovel(renderId, this.index, this.ratio, target, turnDirection);
            } else if (this.isStrip) this.drawStrip(renderId);
            else await this.drawPage(renderId, this.index, turnDirection);
        } catch (error) {
            if (this.draw !== renderId) return;
            failed = true;
            const pagedComic = !this.isNovel && !this.isStrip;
            if (pagedComic && surface.querySelector('.comic-page img') && this.displayedPage !== null) {
                this.index = this.displayedPage;
            }
            this.failure(error, '这一页读取失败，请重试或跳页。');
            if (pagedComic) {
                if (!surface.querySelector('.comic-page img')) surface.replaceChildren();
                const retry = nodeWithText('button', '重试');
                retry.type = 'button';
                retry.onclick = () => this.show(requestedPage);
                byId('reader-message').append(retry);
            }
        } finally {
            if (this.draw === renderId) {
                this.busy = false;
                if (!failed) this.persist(true);
            }
        }
    }

    async makeNovelArticle(index, target, renderId) {
        const { layout, script } = this.prefs;
        const engine = this.engine;
        await loadConverter(script);
        const pending = this.novelQueue.then(() => {
            if (this.draw !== renderId) throw new Error('Chapter superseded');
            return engine.content(index, target);
        });
        this.novelQueue = pending.catch(() => {});
        const result = await pending;
        const article = document.createElement('article');
        article.className = 'novel ' + layout;
        article.lang = script === 'traditional' ? 'zh-Hant' : 'zh-CN';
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

    async drawNovel(renderId, index, ratio, target, direction) {
        const { article, result } = await this.makeNovelArticle(index, target, renderId);
        if (this.isVertical && document.fonts?.status === 'loading') await document.fonts.ready;
        if (this.draw !== renderId) {
            result.release?.();
            return;
        }
        const capture = captureTurn(surface, turnEffect(this.prefs.novelTurn), direction);
        surface.className = this.prefs.layout;
        byId('reader-title').textContent = convert(this.engine.title || bookTitle(this.item), this.prefs.script);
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
        playTurn(surface, capture);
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
        const extent = this.extent();
        if (this.isHorizontalPaged) {
            const first = element.getClientRects()[0];
            const offset = first ? this.pageOffset() + first.left - surface.getBoundingClientRect().left : 0;
            const width = this.pageStride;
            this.setPageOffset(width ? clamp(Math.floor(offset / width) * width, 0, extent) : 0);
        } else {
            element.scrollIntoView({ block:'start', inline:'start' });
            this.programmaticOffset = this.pageOffset();
            this.edgeCover();
        }
        this.ratio = extent ? clamp(this.pageOffset() / extent, 0, 1) : 1;
    }

    anchorClick(event) {
        const link = event.target.closest('a[data-anchor]');
        if (!link || this.suppressTap) return;
        const target = [...surface.querySelectorAll('[data-book-id]')]
            .find(element => element.dataset.bookId === link.dataset.anchor);
        if (target) {
            this.goToAnchor(target);
            this.persist(true);
        }
    }

    releasePageEnhancements() {
        for (const url of this.enhancedPages || []) URL.revokeObjectURL(url);
        this.enhancedPages = [];
    }

    async drawPage(renderId, index, direction) {
        this.stopEnhancement?.();
        if (!surface.querySelector('.comic-page img')) {
            surface.className = 'comic-surface';
            const loading = nodeWithText('p', '正在读取页面…');
            loading.className = 'page-error comic-page';
            surface.replaceChildren(loading);
        }
        const indexes = this.lastVisiblePage > index ? [index, index + 1] : [index];
        const pair = indexes.length === 2;
        const images = await Promise.all(indexes.map(async page => {
            const { url } = await this.image(page);
            const image = document.createElement('img');
            image.alt = '第 ' + (page + 1) + ' 页';
            image.draggable = false;
            image.dataset.original = url;
            image.dataset.page = page;
            image.src = url;
            await image.decode();
            return image;
        }));
        if (this.draw !== renderId) return;
        const frame = document.createElement('div');
        frame.className = 'comic-page' + (pair ? ' spread' : '');
        if (pair) {
            const spread = document.createElement('div');
            spread.className = 'comic-spread';
            spread.append(...(this.isReversed ? images.slice().reverse() : images));
            frame.append(spread);
        } else frame.append(images[0]);
        const capture = captureTurn(surface, turnEffect(this.prefs.comicTurn), direction);
        this.zoom = 1;
        this.zoomBase = null;
        surface.className = 'comic-surface';
        surface.replaceChildren(frame);
        this.releasePageEnhancements();
        this.displayedPage = index;
        byId('upscale-stats').hidden = true;
        surface.scrollTo(0, 0);
        playTurn(surface, capture);
        const following = index + indexes.length;
        const ahead = this.item.online ? 3 : 1;
        const upcoming = [];
        for (let page = following; page < Math.min(this.count, following + ahead); page++) upcoming.push(page);
        this.keepPagedImages([...indexes, ...upcoming]);
        for (const page of upcoming) this.image(page).catch(() => {});
        if (this.prefs.upscale !== 'off')
            this.enhancePage(images[0], renderId, images[1]);
    }

    async enhancePage(image, renderId, nextImage) {
        if (this.stopEnhancement || !image || !surface.contains(image)) return;
        const mode = this.prefs.upscale;
        const model = mode === 'anime4k-m' ? 'M' : 'S';
        const page = Number(image.dataset.page);
        const strip = this.isStrip ? this.stripImages.get(page) : null;
        const original = image.dataset.original;
        const started = performance.now();
        const controller = new AbortController();
        const stop = () => {
            clearTimeout(timer);
            if (this.stopEnhancement === stop) {
                this.stopEnhancement = null;
                this.enhancingImage = null;
            }
            controller.abort();
        };
        const current = () => this.prefs.upscale === mode && this.draw === renderId
            && surface.contains(image) && image.dataset.original === original
            && (!strip || (this.stripImages.get(page) === strip && page === this.stripIndex(surface.scrollTop)));
        const live = () => !controller.signal.aborted && current();
        const timer = setTimeout(() => {
            if (live()) {
                stop();
                this.onUpscaleUnavailable?.();
            } else stop();
        }, 20000);
        this.stopEnhancement = stop;
        this.enhancingImage = image;
        let pendingURL;
        try {
            if (!window.Worker || !window.createImageBitmap || !window.OffscreenCanvas)
                throw Error('GPU unavailable');
            if (!image.complete || !image.naturalWidth) await image.decode();
            if (!live() || document.hidden) return;
            const width = image.naturalWidth;
            const height = image.naturalHeight;
            const scale = Math.min(1, 2048 / Math.max(width, height), Math.sqrt(2400000 / (width * height)));
            if (!width || !height || scale <= .6) {
                if (strip) strip.tooLarge = true;
                return;
            }
            const w = Math.floor(width * scale), h = Math.floor(height * scale);
            if (strip && this.stripBytes + 16 * w * h > STRIP_BYTES) return;
            const resized = scale < 1 ? { width:w, height:h } : null;
            const key = [model, page, w, h].join(':');
            const result = await this.upscaler.run(key, model, original, resized, controller.signal);
            if (!live()) return;
            const extraBytes = result.image.size + 16 * w * h;
            if (strip && this.stripBytes + extraBytes > STRIP_BYTES) return;
            const enhanced = new Image();
            pendingURL = URL.createObjectURL(result.image);
            enhanced.src = pendingURL;
            await enhanced.decode();
            if (!live() || enhanced.naturalWidth !== w * 2 || enhanced.naturalHeight !== h * 2) return;
            if (strip) {
                strip.bytes += extraBytes;
                this.stripBytes += extraBytes;
                strip.enhancedURL = pendingURL;
                strip.enhancedBytes = extraBytes;
            } else {
                image.style.setProperty('--base-image-width', width + 'px');
                this.enhancedPages.push(pendingURL);
            }
            const applied = pendingURL;
            image.src = applied;
            image.dataset.enhanced = model;
            pendingURL = null;
            // The second frame is a paint opportunity, not a hardware presentation timestamp.
            image.decode().then(() => requestAnimationFrame(() => requestAnimationFrame(() => {
                if (!current() || image.src !== applied || !image.complete) return;
                const stats = byId('upscale-stats');
                const t = { ...result.timings, visible:performance.now() - started, model };
                const text = t.cached ? '缓存命中' : '启动 ' + Math.round(t.startup) + ' · 解码 ' + Math.round(t.decode)
                    + ' · 初始化 ' + Math.round(t.setup) + ' · 推理 ' + Math.round(t.inference) + ' · PNG ' + Math.round(t.encode);
                stats.textContent = model + ' · ' + text + ' · 可见约 ' + Math.round(t.visible) + ' ms';
                stats.hidden = false;
                window.dispatchEvent(new CustomEvent('paper-upscale', { detail:t }));
            }))).catch(() => {
                if (current() && image.src === applied) this.onUpscaleUnavailable?.();
            });
        } catch (error) {
            if (live()) {
                console.warn('Image enhancement unavailable', error);
                if (error.message === 'GPU unavailable') this.onUpscaleUnavailable?.();
            }
        } finally {
            if (pendingURL) URL.revokeObjectURL(pendingURL);
            const advance = nextImage && live();
            stop();
            if (advance) this.enhancePage(nextImage, renderId);
        }
    }

    drawStrip() {
        this.zoom = 1;
        this.zoomBase = null;
        this.releasePageEnhancements();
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
        if (this.enhancingImage && Number(this.enhancingImage.dataset.page) !== index)
            this.stopEnhancement?.();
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
            if (entry && !entry.tooLarge && !entry.enhancedURL && !this.stopEnhancement && this.prefs.upscale !== 'off')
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
            image.dataset.page = index;
            image.dataset.original = entry.url;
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
        if (this.busy || this.turnFrame || !this.count) return;
        const visualDirection = this.isReversed ? -direction : direction;
        if (!this.isNovel) {
            const target = direction > 0 ? this.lastVisiblePage + 1 : this.spreadStart(this.index - 1);
            if (target < 0 || target >= this.count) return;
            if (target !== this.index) return this.show(target, 0, null, visualDirection);
            return;
        }
        if (this.isNovelContinuous) {
            const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            surface.scrollBy({ top:direction * surface.clientHeight * .9, behavior:reduced ? 'auto' : 'smooth' });
            return;
        }
        const extent = this.extent();
        const offset = this.pageOffset();
        if (extent > 2 && ((direction > 0 && offset < extent - 2) || (direction < 0 && offset > 2))) {
            this.turnTo(pageTarget(offset, direction, extent, this.pageStride, surface.clientWidth));
        } else if (this.index + direction >= 0 && this.index + direction < this.count) {
            await this.show(this.index + direction, direction < 0 ? 1 : 0, null, visualDirection);
        }
    }

    async settings(next, position = this.position()) {
        if (!this.item) return;
        stopTurn();
        const previous = this.prefs;
        if (this.isNovel && this.item.format === 'txt' && previous.encoding !== next.encoding) {
            return this.open(this.item, this.getFile, next, position);
        }
        this.prefs = { ...next };
        if (this.engine && this.isNovel && (previous.script !== next.script || previous.layout !== next.layout
            || previous.font !== next.font || previous.leading !== next.leading)) {
            return this.show(position.index, position.ratio);
        }
        if (this.engine && !this.isNovel && previous.comic !== next.comic) {
            this.stopEnhancement?.();
            if ((previous.comic === 'scroll') !== this.isStrip) this.resetImages();
            return this.show(position.index, this.isStrip ? position.ratio : 0);
        }
        if (this.engine && !this.isNovel && previous.upscale !== next.upscale) {
            this.stopEnhancement?.();
            this.upscaler.forgetWorker();
            byId('upscale-stats').hidden = true;
            if (this.isStrip) {
                for (const entry of this.stripImages.values()) {
                    if (!entry.enhancedURL) continue;
                    entry.figure.firstElementChild.src = entry.url;
                    delete entry.figure.firstElementChild.dataset.enhanced;
                    URL.revokeObjectURL(entry.enhancedURL);
                    entry.enhancedURL = null;
                    entry.bytes -= entry.enhancedBytes;
                    this.stripBytes -= entry.enhancedBytes;
                    entry.enhancedBytes = 0;
                }
                this.updateStrip();
                return;
            }
            // Keep the current page and pinch anchor in place when changing image quality.
            const images = surface.querySelectorAll('.comic-page img');
            if (!images.length || this.busy) return;
            for (const image of images) {
                if (!image.dataset.enhanced) continue;
                image.src = image.dataset.original;
                delete image.dataset.enhanced;
            }
            this.releasePageEnhancements();
            if (next.upscale !== 'off') return this.enhancePage(images[0], this.draw, images[1]);
        }
    }

    readingGestures() {
        let point = null;
        let pinch = null;
        let nativePinch = null;
        let viewport;
        const comicPage = () => this.item && !this.isNovel && !this.isStrip && surface.querySelector('.comic-page img');
        const zoomAnchor = (x, y) => {
            if (this.isStrip && this.stripFrames?.length) {
                const frame = surface.firstElementChild;
                const image = this.stripFrames[this.stripIndex(surface.scrollTop + y)];
                const rect = image.getBoundingClientRect();
                return { frame, image, strip:true, x:(x - rect.left) / Math.max(1, rect.width),
                    y:(y - rect.top) / Math.max(1, rect.height) };
            }
            const frame = comicPage()?.closest('.comic-page');
            if (!frame) return null;
            const images = Array.from(frame.querySelectorAll('img'));
            const image = images.find(item => {
                const rect = item.getBoundingClientRect();
                return x >= rect.left && x <= rect.right;
            }) || images[0];
            const rect = image.getBoundingClientRect();
            return { frame, image, x:clamp((x - rect.left) / Math.max(rect.width, 1), 0, 1),
                y:clamp((y - rect.top) / Math.max(rect.height, 1), 0, 1) };
        };
        const zoomTo = (value, clientX, clientY, anchor) => {
            if (!anchor?.frame.isConnected || anchor.frame !== surface.firstElementChild) return;
            const { frame, image, x, y } = anchor;
            this.zoom = value <= 1.04 ? 1 : clamp(value, 1, 3.6);
            if (anchor.strip) {
                frame.style.width = (this.zoom * 100) + '%';
                this.updateStripEnd();
            } else if (this.zoom === 1) {
                frame.classList.remove('zoomed');
                this.zoomBase = null;
            } else {
                if (!this.zoomBase) {
                    viewport = { width:surface.clientWidth, height:surface.clientHeight };
                    this.zoomBase = Array.from(frame.querySelectorAll('img'), image => {
                        const { width, height } = image.getBoundingClientRect();
                        return { image, width, height };
                    });
                }
                for (const base of this.zoomBase) {
                    base.image.style.setProperty('--zoom-image-width', base.width * this.zoom + 'px');
                    base.image.style.setProperty('--zoom-image-height', base.height * this.zoom + 'px');
                }
                frame.classList.add('zoomed');
            }
            // Anchor both zoom directions. The scroll container clamps at the real image edges.
            const after = image.getBoundingClientRect();
            surface.scrollLeft += after.left + x * after.width - clientX;
            surface.scrollTop += after.top + y * after.height - clientY;
            if (anchor.strip) this.updateStrip();
        };
        const distance = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
        const center = touches => [(touches[0].clientX + touches[1].clientX) / 2, (touches[0].clientY + touches[1].clientY) / 2];
        this.toggleComicZoom = (x, y) => {
            zoomTo(this.zoom > 1.02 ? 1 : 1.75, x, y, zoomAnchor(x, y));
        };
        window.paperPinch = (phase, u, v, scale) => {
            if (phase === 'end' || !this.engine || this.isNovel || document.querySelector('dialog[open]')) {
                nativePinch = null;
                return;
            }
            const x = u * surface.clientWidth;
            const y = v * surface.clientHeight;
            if (phase === 'start') {
                stopTurn();
                this.suppressTap = true;
                point = pinch = null;
                nativePinch = { zoom:this.zoom, anchor:zoomAnchor(x, y) };
            } else if (nativePinch) {
                zoomTo(nativePinch.zoom * scale, x, y, nativePinch.anchor);
            }
        };
        this.resizeComicZoom = () => {
            const width = surface.clientWidth;
            const height = surface.clientHeight;
            if (!width || !height || width === viewport.width && height === viewport.height) return;
            const anchor = zoomAnchor(viewport.width / 2, viewport.height / 2);
            if (!anchor) return;
            pinch = null;
            this.zoomBase = null;
            anchor.frame.classList.remove('zoomed');
            zoomTo(this.zoom, width / 2, height / 2, anchor);
        };
        surface.addEventListener('pointerdown', event => {
            // Ignore the click synthesized for a gesture, never the next independent tap.
            this.suppressTap = !event.isPrimary;
        });
        surface.addEventListener('touchstart', event => {
            if (!this.engine || event.target.closest('button')) return;
            if (event.touches.length === 2) {
                this.suppressTap = true;
                point = null;
                if (this.draggingColumn) {
                    this.draggingColumn = false;
                    this.scheduleSettle();
                }
                if (comicPage() || this.isStrip) {
                    if (event.cancelable) event.preventDefault();
                    pinch = { distance:distance(event.touches), zoom:this.zoom, anchor:zoomAnchor(...center(event.touches)) };
                }
            } else if (event.touches.length === 1 && (this.isNovel || comicPage() && this.zoom <= 1.02)) {
                point = { x:event.touches[0].clientX, y:event.touches[0].clientY, session:this.session,
                    offset:this.pageOffset() };
            }
        }, { passive:false });
        surface.addEventListener('touchmove', event => {
            if (pinch && event.touches.length === 2) {
                if (event.cancelable) event.preventDefault();
                zoomTo(pinch.zoom * distance(event.touches) / Math.max(1, pinch.distance), ...center(event.touches), pinch.anchor);
                return;
            }
            if (point?.session === this.session && this.isVertical && !this.busy && !this.turnFrame && event.cancelable) {
                const dx = event.touches[0].clientX - point.x;
                const dy = event.touches[0].clientY - point.y;
                if (this.draggingColumn || Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                    event.preventDefault();
                    this.suppressTap = true;
                    this.draggingColumn = true;
                    surface.scrollLeft = -(point.offset + dx);
                }
            }
        }, { passive:false });
        surface.addEventListener('touchend', event => {
            if (event.touches.length === 0 && point && point.session === this.session && !window.getSelection()?.toString()) {
                const dx = event.changedTouches[0].clientX - point.x;
                const dy = event.changedTouches[0].clientY - point.y;
                if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
                    this.suppressTap = true;
                    if (this.draggingColumn && (dx > 0 ? point.offset < this.extent() - 2 : point.offset > 2)) {
                        this.turnTo(pageTarget(point.offset, Math.sign(dx), this.extent(), this.stride, surface.clientWidth));
                    } else this.step(Math.sign(dx) * (this.isReversed ? 1 : -1));
                } else if (comicPage() && (dy > 80 || this.isSpread && dy < -80) && Math.abs(dy) > Math.abs(dx) * 1.4) {
                    this.suppressTap = true;
                    this.onContinuous?.();
                }
            }
            if (event.touches.length === 0 && this.draggingColumn) {
                this.draggingColumn = false;
                if (!this.turnFrame && !this.busy) this.scheduleSettle();
            }
            if (event.touches.length === 0) point = null;
            if (event.touches.length < 2) pinch = null;
        }, { passive:true });
        surface.addEventListener('touchcancel', () => {
            point = null;
            pinch = null;
            if (this.draggingColumn) {
                this.draggingColumn = false;
                this.scheduleSettle();
            }
        }, { passive:true });
    }
}

export { convert };
