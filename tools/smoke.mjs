import assert from 'node:assert/strict';
import { checkBangumi } from './bangumi.test.mjs';
import { checkUpscale } from './upscale.test.mjs';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../app/assets/ui');
const fixtures = resolve(process.argv[2]);
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PAPER_PLAYWRIGHT || 'playwright');
const contentTypes = {
    html:'text/html; charset=utf-8', js:'text/javascript; charset=utf-8', mjs:'text/javascript; charset=utf-8',
    css:'text/css; charset=utf-8', wasm:'application/wasm',
};
const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const filename = resolve(root, decodeURIComponent(path === '/' ? '/index.html' : path).slice(1));
    try {
        if (!filename.startsWith(root + sep)) throw Error('Invalid path');
        const file = await readFile(filename);
        response.setHeader('Content-Type', contentTypes[filename.split('.').at(-1)] || 'application/octet-stream');
        response.end(file);
    } catch {
        response.writeHead(404).end();
    }
});

async function checkMenuTap(tab) {
    const result = await tab.locator('#surface').evaluate(surface => {
        const reader = document.querySelector('#reader');
        const hidden = () => reader.classList.contains('controls-hidden');
        const before = hidden();
        const tap = () => surface.dispatchEvent(new MouseEvent('click', {
            bubbles:true, detail:1, clientX:innerWidth / 2, clientY:innerHeight / 2,
        }));
        tap();
        const changed = hidden() !== before;
        tap();
        return changed && hidden() === before;
    });
    assert.ok(result, 'Center taps must toggle controls synchronously');
}
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
    browser = await chromium.launch({ executablePath:process.env.PAPER_CHROMIUM, headless:true,
        args:['--disable-background-networking','--disable-component-update'] });
    await checkBangumi(browser, 'http://127.0.0.1:' + server.address().port);
    const page = await browser.newPage({ viewport:{ width:412, height:915 }, isMobile:true, hasTouch:true });
    page.setDefaultTimeout(9000);
    const fatal = [];
    const requestedModules = new Set();
    page.on('request', request => requestedModules.add(new URL(request.url()).pathname));
    page.on('pageerror', error => fatal.push(error.message));
    page.on('console', message => {
        if (message.type() === 'error' && !message.text().includes('favicon.ico')) {
            console.log('Browser:', message.text().slice(0, 250));
        }
    });
    await page.addInitScript(() => {
        if (!localStorage.getItem('paper.preferences')) {
            localStorage.setItem('paper.preferences', JSON.stringify({ comic:'ltr', palette:'iris', upscale:'off' }));
        }
    });
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.locator('#library-settings').click();
    assert.equal(await page.locator('[data-setting="palette"][data-value="iris"]').getAttribute('aria-pressed'), 'true');
    await page.locator('[data-close="settings"]').click();
    assert.equal(requestedModules.has('/vendor/opencc.js'), false);
    assert.equal(requestedModules.has('/vendor/purify.es.mjs'), false);

    const surface = page.locator('#surface');
    const novel = page.locator('article.novel');
    const background = (tab, selector) => tab.locator(selector).evaluate(node => getComputedStyle(node).backgroundColor);
    const black = 'rgb(0, 0, 0)';
    const expectText = (selector, text) => page.waitForFunction(
        ({ selector, text }) => document.querySelector(selector)?.textContent.includes(text), { selector, text });
    const change = async (key, value) => {
        await page.locator('#reader-settings').click();
        await page.locator('[data-setting="' + key + '"][data-value="' + value + '"]').click();
        const done = page.locator('[data-close="settings"]');
        try { await done.click(); }
        catch (error) {
            console.log(await surface.evaluate(node => ({
                scrollWidth:node.scrollWidth, clientWidth:node.clientWidth, screen:innerWidth,
                viewport:visualViewport.width, documentWidth:document.documentElement.scrollWidth,
                done:document.querySelector('[data-close="settings"]').getBoundingClientRect().toJSON(),
            })));
            await page.screenshot({ path:resolve(fixtures, 'qa-settings-error.png') });
            throw error;
        }
    };

    await page.locator('#empty-import').click();
    await page.locator('#import-sheet[open]').waitFor();
    await page.locator('[data-close="import-sheet"]').click();
    assert.equal(await page.locator('#shelf-total').textContent(), '0');
    await page.locator('#sample-book').click();
    await expectText('.novel', '计算机和一部旧收音机');
    assert.equal(requestedModules.has('/vendor/purify.es.mjs'), true);
    assert.equal(requestedModules.has('/vendor/opencc.js'), false);
    await change('script', 'traditional');
    await expectText('.novel', '計算機和一部舊收音機');
    await expectText('.novel', '軟件');
    assert.equal(await novel.getAttribute('lang'), 'zh-Hant');
    assert.equal(requestedModules.has('/vendor/opencc.js'), true);
    await change('layout', 'vertical');
    await page.locator('article.novel.vertical').waitFor();
    assert.equal(await novel.evaluate(node => getComputedStyle(node).writingMode), 'vertical-rl');
    assert.equal(await surface.evaluate(node => getComputedStyle(node).direction), 'rtl');
    assert.ok(await surface.evaluate(node => node.scrollWidth > node.clientWidth + 50));
    await page.locator('#next').click();
    await page.waitForFunction(() => {
        const node = document.querySelector('#surface');
        return node.scrollLeft < -20 && !node.classList.contains('turning');
    });
    assert.equal(await surface.evaluate(node => getComputedStyle(node).clipPath), 'none');
    const prior = await surface.evaluate(node => node.scrollLeft);
    await page.locator('#bookmark').click();
    await page.locator('#back').click();
    await page.locator('#sample-book').click();
    await page.waitForFunction(() => document.querySelector('#surface').scrollLeft < -20);
    assert.ok(Math.abs(await surface.evaluate(node => node.scrollLeft) - prior) < 7);
    await change('script','original');
    await expectText('.novel','计算机');
    await change('script','simplified');
    await expectText('.novel','计算机');
    await change('theme','night');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'night');
    assert.notEqual(await background(page, '#reader'), black);
    await page.screenshot({ path:resolve(fixtures, 'qa-vertical.png') });
    await change('theme','black');
    for (const selector of ['#reader', '.reader-header', '.reader-footer', '#edge-cover'])
        assert.equal(await background(page, selector), black);
    assert.equal(await novel.evaluate(node => getComputedStyle(node).color), 'rgb(237, 240, 248)');
    await change('layout', 'continuous');
    await page.waitForFunction(() => document.querySelector('article[data-section="1"]'));
    await surface.evaluate(node => { node.scrollTop = node.scrollHeight; });
    await page.waitForFunction(() => document.querySelector('#reader-chapter')?.textContent.includes('第 2 节'));
    await page.locator('#back').click();
    await page.locator('#sample-book').click();
    await page.waitForFunction(() => document.querySelector('article[data-section="1"]'));
    await expectText('#reader-chapter', '第 2 节');
    await page.locator('#back').click();
    console.log('PASS classic MOBI, generic Traditional Chinese, original/simplified toggle, true RTL scroll, resume, night and pure black');

    const inputs = (await readdir(fixtures)).filter(name => !name.startsWith('qa-') && /\.(txt|epub|equb|mobi|azw3|cbz|cb7|cbr)$/i.test(name));
    await page.locator('#browser-files').setInputFiles(inputs.map(name => resolve(fixtures, name)));
    const rowFor = title => page.locator('.book-row').filter({ hasText:title });
    for (const [title, width] of [['樣本小說', 82], ['旧版带封面', 62], ['ZIP排序', 62], ['comic-kf8', 75]]) {
        const row = rowFor(title);
        await row.scrollIntoViewIfNeeded();
        const cover = row.locator('.book-cover img');
        await cover.waitFor();
        assert.equal(await cover.evaluate(image => image.naturalWidth), width);
    }
    for (const [name, text] of [['简体测试', '简体小说'], ['繁體測試', '图书'], ['樣本小說', '电子书']]) {
        await page.getByRole('button', { name:new RegExp(name) }).filter({ has:page.locator('strong') }).click();
        await expectText('.novel', text);
        assert.notEqual(await page.locator('.novel').textContent(), '');
        if (name === '樣本小說') {
            await page.locator('#toc').click();
            await page.locator('#contents-list').getByRole('button', { name:'第一章 山路' }).click();
            await page.waitForFunction(() => document.querySelector('.novel [data-book-id="chapter"]'));
        }
        await page.locator('#back').click();
    }
    console.log('PASS file picker, TXT UTF-8/GBK, EPUB import and Traditional to Simplified');
    for (const name of ['旧版带封面', 'EPUB后缀兼容']) {
        await rowFor(name).click();
        await expectText('.novel', '雨滴落在老车站的屋顶上');
        await page.locator('#toc').click();
        await page.locator('#contents-list').getByRole('button', { name:'第二章 晴天' }).click();
        await expectText('.novel', '列车驶过河谷');
        await page.locator('#back').click();
        await rowFor(name).click();
        await expectText('.novel', '列车驶过河谷');
        await page.locator('#back').click();
    }
    console.log('PASS shelf thumbnails for EPUB 2/3, CBZ, KF8 and EPUB path/UTF-16 compatibility, TOC and resume');
    for (const filename of inputs.filter(name => name.startsWith('sample-'))) {
        const title = filename.replace(/\.[^.]+$/, '');
        await page.getByRole('button', { name:new RegExp(title) }).filter({ has:page.locator('strong') }).click();
        await page.waitForFunction(() => (document.querySelector('.novel')?.textContent.trim().length ?? 0) > 20);
        await page.locator('#back').click();
        console.log('PASS public MOBI/KF8 sample:', filename);
    }

    async function comicImage(width) {
        await page.waitForFunction(width => {
            const image = document.querySelector('.comic-page img');
            return image?.complete && image.naturalWidth === width;
        }, width);
    }
    for (const filename of ['comic-mobi6.mobi', 'comic-kf8.azw3']) {
        const title = filename.replace(/\.[^.]+$/, '');
        const book = page.getByRole('button', { name:new RegExp(title) }).filter({ has:page.locator('strong') });
        await book.click();
        await expectText('#progress', '1 / 3');
        await comicImage(75);
        assert.equal(await background(page, '#surface'), black);
        assert.equal(await page.locator('#next').textContent(), filename.endsWith('azw3') ? '‹ 下一页' : '下一页 ›');
        await page.locator('#next').click();
        await comicImage(62);
        await page.locator('#back').click();
        await book.click();
        await expectText('#progress', '2 / 3');
        await comicImage(62);
        await page.locator('#next').click();
        await comicImage(82);
        await change('comic', 'spread-rtl');
        await expectText('#progress', '2–3 / 3');
        assert.equal(await background(page, '#surface'), black);
        assert.deepEqual(await page.locator('.comic-spread img').evaluateAll(
            images => images.map(image => image.naturalWidth)), [82, 62]);
        await page.locator('#previous').click();
        await expectText('#progress', '1 / 3');
        await comicImage(75);
        assert.equal(await page.locator('.comic-spread').count(), 0);
        await page.locator('#next').click();
        await expectText('#progress', '2–3 / 3');
        await change('comic', 'auto');
        await page.locator('#back').click();
        console.log('PASS embedded images, reading direction, page order, resume:', filename);
    }

    for (const suffix of ['cbz', 'cb7', 'cbr']) {
        const names = inputs.filter(name => name.endsWith('.' + suffix) && !name.startsWith('strip-'));
        assert.ok(names.length, 'Missing archive fixture for ' + suffix);
        for (const filename of names) {
            const title = filename.slice(0, -4);
            await page.getByRole('button', { name:new RegExp(title) }).filter({ has:page.locator('strong') }).click();
            await page.waitForFunction(() => {
                const image = document.querySelector('.comic-page img');
                return image && image.complete && image.naturalWidth > 0;
            });
            await expectText('#progress', '1 / 3');
            await page.locator('#next').click();
            await expectText('#progress', '2 / 3');
            await page.waitForFunction(() => {
                const image = document.querySelector('.comic-page img');
                return image && image.complete && image.naturalWidth === 75;
            });
            await page.locator('#back').click();
            console.log('PASS image archive, natural order and page advance:', filename);
        }
    }
    const strip = page.getByRole('button', { name:/strip-resume/ }).filter({ has:page.locator('strong') });
    await strip.click();
    await change('comic', 'scroll');
    await page.waitForFunction(() => document.querySelector('.strip img')?.naturalHeight === 12000);
    assert.equal(await background(page, '#surface'), black);
    await surface.evaluate(node => { node.scrollTop = 2450; });
    await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('paper.locations')))
        .some(record => record.novel === false && record.position.ratio > .1 && record.position.ratio < .4));
    await page.locator('#back').click();
    await strip.click();
    await page.waitForFunction(() => Math.abs(document.querySelector('#surface').scrollTop - 2450) < 5);
    await page.locator('#back').click();
    console.log('PASS long strip restored the offset within the first image');
    assert.deepEqual(fatal, []);

    const native = await browser.newPage({ viewport:{ width:412, height:915 }, isMobile:true, hasTouch:true });
    native.setDefaultTimeout(9000);
    const nativeErrors = [];
    native.on('pageerror', error => nativeErrors.push(error.message));
    const payload = { id:'external-01', name:'系统漫画.cbz', format:'cbz', added:Date.now(), size:400 };
    await native.addInitScript(book => {
        if (!localStorage.getItem('paper.preferences')) localStorage.setItem('paper.preferences', JSON.stringify({
            upscale:'off', shelfView:'list', shelfOrder:'title', font:20, layout:'vertical', script:'traditional',
        }));
        window.PaperAndroid = { books:() => JSON.stringify([book]),
            applyTheme:(color, dark) => { window.appliedTheme = { color, dark }; },
            restoreState:key => sessionStorage.getItem(key),
            storeState:(key, value) => { sessionStorage.setItem(key, value); return true; },
            readyForFiles:() => { window.readyForOpen = true; } };
    }, payload);
    const cbz = await readFile(resolve(fixtures, 'ZIP排序.cbz'));
    await native.route('**/book/external-01/content', route => route.fulfill({ body:cbz }));
    await native.goto('http://127.0.0.1:' + server.address().port);
    await native.waitForFunction(() => window.readyForOpen);
    const viewSwitch = native.locator('#shelf-view-switch');
    const checkView = async view => {
        assert.equal(await native.locator('#books').getAttribute('data-view'), view);
        assert.equal(await native.locator('#shelf-options [aria-pressed=true]').getAttribute('data-view'), view);
        assert.equal(await viewSwitch.getAttribute('aria-label'), view === 'grid' ? '切换为列表' : '切换为网格');
        assert.equal(await viewSwitch.locator('svg:visible').count(), 1);
        assert.equal(await native.locator('#books').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length),
            view === 'grid' ? 3 : 1);
    };
    await checkView('grid');
    await native.locator('#toggle-search').click();
    await native.locator('#search').fill('未找到的书');
    await native.locator('[data-category="novel"]').click();
    assert.equal(await native.locator('#shelf-total').textContent(), '0');
    await native.locator('#reset-shelf').click();
    assert.equal(await native.locator('#search').inputValue(), '');
    assert.equal(await native.locator('[data-category="all"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await native.locator('#shelf-total').textContent(), '1');
    await native.locator('#toggle-search').click();
    console.log('PASS empty shelf import, result count, search and category reset');
    await viewSwitch.click();
    await native.reload();
    await checkView('list');
    await viewSwitch.click();
    await native.reload();
    await checkView('grid');
    const migrated = await native.evaluate(() => JSON.parse(sessionStorage.getItem('paper.preferences')));
    assert.deepEqual([migrated.shelfOrder, migrated.font, migrated.layout, migrated.script], ['title',20,'vertical','traditional']);
    const checkTabs = async selected => {
        const result = await native.locator('#settings-tabs').evaluate(group => {
            const [left, right] = Array.from(group.children, el => el.getBoundingClientRect());
            const box = group.getBoundingClientRect();
            const active = group.querySelector('[aria-pressed=true]');
            const style = getComputedStyle(active);
            return [active.dataset.settingsTab, Math.abs(left.width - right.width) < 1, left.height === right.height,
                [left.left - box.left, box.right - right.right, left.top - box.top, box.bottom - left.bottom]
                    .every(gap => Math.abs(gap - 4) < .1),
                parseFloat(style.borderRadius) >= left.height / 2,
                style.backgroundColor !== getComputedStyle(group).backgroundColor, group.scrollWidth <= group.clientWidth];
        });
        assert.deepEqual(result, [selected,true,true,true,true,true,true]);
    };
    await native.locator('#library-settings').click();
    await native.locator('#settings').evaluate(dialog => Promise.all(dialog.getAnimations().map(a => a.finished)));
    await checkTabs('general');
    for (const width of [320, 384, 412]) {
        await native.setViewportSize({ width, height:832 });
        await native.locator('[data-settings-tab="reading"]').click();
        await checkTabs('reading');
        await native.locator('[data-settings-tab="general"]').click();
        await checkTabs('general');
    }
    await native.setViewportSize({ width:412, height:915 });
    assert.equal(await background(native, '#library'), black);
    await native.locator('[data-setting="shelfTheme"][data-value="day"]').click();
    await checkTabs('general');
    console.log('PASS one-time shelf upgrade, saved list/grid choices, equal settings segments at 320/384/412px');
    assert.equal(await background(native, '#library'), 'rgb(255, 255, 255)');
    const color = () => native.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--green').trim());
    const initial = await color();
    await native.locator('[data-setting="palette"][data-value="iris"]').click();
    assert.notEqual(await color(), initial);
    await native.locator('#custom-color').fill('#ffff00');
    assert.notEqual(await color(), '#ffff00');
    await native.locator('[data-setting="shelfTheme"][data-value="black"]').click();
    await native.locator('[data-settings-tab="reading"]').click();
    await native.locator('[data-setting="theme"][data-value="black"]').click();
    const chosen = await color();
    await native.evaluate(() => localStorage.removeItem('paper.preferences'));
    await native.reload();
    assert.equal(await color(), chosen);
    assert.equal(await native.locator('html').getAttribute('data-theme'), 'black');
    assert.deepEqual(await native.evaluate(() => window.appliedTheme), { color:'#000000', dark:true });
    await native.evaluate(book => window.paperExternalOpen(book), payload);
    await native.waitForFunction(() => {
        const image = document.querySelector('.comic-page img');
        return image?.complete && image.naturalWidth === 62;
    });
    await native.locator('#next').click();
    await native.waitForFunction(() => document.querySelector('#progress').textContent === '2 / 3');
    await native.evaluate(book => window.paperExternalOpen(book), payload);
    await native.waitForFunction(() => {
        const image = document.querySelector('.comic-page img');
        return image?.complete && image.naturalWidth === 75;
    });
    assert.equal(await native.locator('#progress').textContent(), '2 / 3');
    assert.equal(await background(native, '#surface'), black);
    assert.deepEqual(nativeErrors, []);
    console.log('PASS customized colors, persisted pure black, Android theme and comic progress');

    const delayed = await browser.newPage({ viewport:{ width:412, height:915 } });
    const pdf = { id:'delayed-pdf', name:'delayed.pdf', format:'pdf', added:Date.now(), size:1 };
    await delayed.addInitScript(book => {
        localStorage.setItem('paper.preferences', JSON.stringify({ upscale:'off', theme:'black' }));
        window.PaperAndroid = { books:() => JSON.stringify([book]), applyTheme:() => {},
            readyForFiles:() => {} };
    }, pdf);
    const pageOne = await readFile(resolve(fixtures, 'images/1.png'));
    const pageTwo = await readFile(resolve(fixtures, 'images/2.png'));
    let releasePage;
    const waitPage = new Promise(resolve => { releasePage = resolve; });
    let requested;
    const pageRequested = new Promise(resolve => { requested = resolve; });
    await delayed.route('**/pdf/delayed-pdf/count', route => route.fulfill({ body:'3' }));
    let offline = true;
    await delayed.route('**/pdf/delayed-pdf/2', route => offline
        ? route.fulfill({ status:503 }) : route.fulfill({ body:pageOne, contentType:'image/png' }));
    await delayed.route('**/pdf/delayed-pdf/0', route => route.fulfill({ body:pageOne, contentType:'image/png' }));
    await delayed.route('**/pdf/delayed-pdf/1', async route => {
        requested();
        await waitPage;
        await route.fulfill({ body:pageTwo, contentType:'image/png' });
    });
    await delayed.goto('http://127.0.0.1:' + server.address().port);
    await delayed.getByRole('button', { name:/delayed/ }).filter({ has:delayed.locator('strong') }).click();
    await delayed.waitForFunction(() => document.querySelector('.comic-page img')?.naturalWidth === 62);
    assert.equal(await background(delayed, '#surface'), black);
    await delayed.locator('#next').click();
    await pageRequested;
    assert.equal(await delayed.locator('.comic-page img').evaluate(image => image.naturalWidth), 62);
    releasePage();
    await delayed.waitForFunction(() => document.querySelector('.comic-page img')?.naturalWidth === 75);
    await delayed.locator('#next').click();
    await delayed.locator('#reader-message').waitFor();
    assert.equal(await delayed.locator('#progress').textContent(), '2 / 3');
    assert.equal(await delayed.evaluate(() => JSON.parse(localStorage.getItem('paper.locations'))['delayed-pdf'].position.index), 1);
    offline = false;
    await delayed.getByRole('button', { name:'重试' }).click();
    await delayed.waitForFunction(() => document.querySelector('#progress').textContent === '3 / 3');
    assert.equal(await delayed.locator('.comic-page img').evaluate(image => image.naturalWidth), 62);
    await delayed.close();
    console.log('PASS delayed and failed page turns retain the last visible page and retry correctly');

    const motion = await browser.newPage({ viewport:{ width:412, height:891 }, isMobile:true, hasTouch:true });
    motion.setDefaultTimeout(7000);
    const motionErrors = [];
    motion.on('pageerror', error => motionErrors.push(error.message));
    await motion.addInitScript(() => {
        if (!localStorage.getItem('paper.preferences')) {
            localStorage.setItem('paper.preferences', JSON.stringify({ script:'taiwan', upscale:'off', comic:'rtl', theme:'paper' }));
        }
        window.turns = [];
        const animate = Element.prototype.animate;
        Element.prototype.animate = function(frames, options) {
            const animation = animate.call(this, frames, options);
            if (this.classList.contains('turn-sheet')) {
                window.turns.push({ effect:this.dataset.effect, end:frames.transform?.at(-1) });
            }
            return animation;
        };
    });
    await motion.goto('http://127.0.0.1:' + server.address().port);
    assert.equal(await background(motion, '#library'), black);
    await motion.locator('#browser-files').setInputFiles([
        { name:'测试图册.cbz', mimeType:'application/zip', buffer:cbz },
        { name:'翻页验收.txt', mimeType:'text/plain', buffer:Buffer.from('软件和网络。'.repeat(1200)) },
    ]);
    const chooseEffect = async (kind, effect) => {
        await motion.locator('#reader-settings').click();
        await motion.locator('[data-setting="' + kind + 'Turn"][data-value="' + effect + '"]').click();
        await motion.locator('[data-close="settings"]').click();
    };
    await motion.locator('.book-row').filter({ hasText:'测试图册' }).click();
    await motion.locator('#surface .comic-page img').waitFor();
    for (const effect of ['cover', 'slide', 'fade', 'depth', 'none']) {
        await chooseEffect('comic', effect);
        await motion.evaluate(() => { window.turns.length = 0; window.paperTurn(1); });
        await motion.waitForFunction(() => document.querySelector('#progress').textContent === '2 / 3');
        await motion.evaluate(() => window.paperTurn(-1));
        await motion.waitForFunction(() => document.querySelector('#progress').textContent === '1 / 3');
        const turns = await motion.evaluate(() => window.turns);
        assert.deepEqual(turns.map(turn => turn.effect), effect === 'none' ? [] : [effect, effect]);
        if (effect === 'slide' || effect === 'cover') {
            assert.deepEqual(turns.map(turn => turn.end), ['translateX(412px)', 'translateX(-412px)']);
        }
    }
    await motion.locator('#back').click();
    await motion.locator('.book-row').filter({ hasText:'翻页验收' }).click();
    await motion.waitForFunction(() => document.querySelector('#surface .novel')?.textContent.includes('軟件和網絡'));
    assert.notEqual(await background(motion, '#reader'), black);
    for (const effect of ['cover', 'fade', 'depth', 'none']) {
        await chooseEffect('novel', effect);
        const result = await motion.evaluate(() => {
            const surface = document.querySelector('#surface');
            window.turns.length = 0;
            window.paperTurn(1);
            const offset = surface.scrollLeft;
            window.paperTurn(-1);
            return [offset, surface.scrollLeft, window.turns.map(turn => turn.effect)];
        });
        assert.deepEqual(result, [412, 0, effect === 'none' ? [] : [effect, effect]]);
    }
    await chooseEffect('novel', 'depth');
    await motion.emulateMedia({ reducedMotion:'reduce' });
    await motion.evaluate(() => window.paperTurn(1));
    assert.equal(await motion.locator('.turn-sheet').count(), 0);
    await motion.locator('#back').click();
    await motion.reload();
    await motion.locator('#library-settings').click();
    await motion.locator('[data-settings-tab="reading"]').click();
    for (const [key, value] of [['script','traditional'], ['comicTurn','none'], ['novelTurn','depth']]) {
        assert.equal(await motion.locator('[data-setting="' + key + '"][aria-pressed="true"]').getAttribute('data-value'), value);
    }
    assert.deepEqual(motionErrors, []);
    await motion.close();
    console.log('PASS RTL comic effects, rapid reversal, novel effects, reduced motion, shelf theme and old preference migration');

    const catalog = await browser.newPage({ viewport:{ width:390, height:844 }, isMobile:true, hasTouch:true });
    const catalogErrors = [];
    const onlineRequests = [];
    const catalogRequests = [];
    const savedChapter = { id:'4ce2c2f3-5cf5-35c9-9c09-08d932e71904', name:'远山漫画 · 第 1 话.cbz',
        format:'cbz', size:200, source:'copycopy' };
    const secondId = 'f0f66efe-0044-3d6f-abd0-62e1d1b643f6';
    const largePng = await catalog.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 620;
        canvas.height = 2500;
        const context = canvas.getContext('2d');
        context.fillStyle = '#305080';
        context.fillRect(0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png').split(',')[1];
    });
    const pageThree = Buffer.from(largePng, 'base64');
    catalog.on('pageerror', error => catalogErrors.push(error.message));
    await catalog.addInitScript(({ book, secondId }) => {
        localStorage.setItem('paper.preferences', JSON.stringify({ upscale:'off', encoding:'big5' }));
        let saved = [];
        const tasks = new Map();
        window.loadLegacy = () => { saved = [{ ...book, id:'legacy', name:'旧下载.cbz' }]; window.paperLibraryResumed(); };
        window.advanceTask = () => Object.assign(tasks.get(secondId), { done:2, total:5 });
        window.closedOnline = [];
        window.finishDownload = () => {
            tasks.get(book.id).state = 'completed';
            saved = [book];
        };
        window.PaperAndroid = {
            books:() => JSON.stringify(saved),
            deleteBook:id => { saved = saved.filter(item => item.id !== id); return true; },
            closeCatalog:session => window.closedOnline.push(session),
            catalogTasks:() => JSON.stringify([...tasks.values()]),
            queueCatalog:(type, work, chapter, title, name) => {
                const id = chapter === 'chapter-1' ? book.id : secondId;
                tasks.set(id, { id, type, title, name, state:'queued' });
                return true;
            },
            updateCatalogTask(id, command) {
                if (command === 'forget') tasks.delete(id);
                else tasks.get(id).state = command === 'cancel' ? 'cancelled' : 'queued';
                return true;
            },
        };
    }, { book:savedChapter, secondId });
    let releasePopular;
    const pendingPopular = new Promise(resolve => { releasePopular = resolve; });
    await catalog.route('**/catalog/**', async route => {
        const url = new URL(route.request().url());
        catalogRequests.push(url.pathname + url.search);
        const manga = url.searchParams.get('type') === 'manga';
        const work = manga ? '远山漫画' : '远山小说';
        const action = url.pathname.split('/').at(-1);
        const data = {
            search:{ items:[{ id:'mountains', name:work }], next:-1 },
            browse:{ items:[{ id:'mountains', name:work, cover:'https://s3.mangafunb.fun/fictional.png' }], next:-1 },
            themes:{ items:[{ id:'adventure', name:'冒险' }], next:-1 },
            rank:{ items:[{ id:'mountains', name:work, rank:3 }], next:-1 },
            detail:{ name:work, summary:'验收作品', groups:[{ id:'default', name:'正篇' }] },
            chapters:{ items:[{ id:'chapter-1', name:'第 1 章', bookId:manga ? savedChapter.id : 'test-novel' },
                { id:'chapter-2', name:'第 2 章', bookId:secondId },
                { id:'locked', name:'授权样本', locked:true }], next:-1 },
            preview:manga ? { ...savedChapter, online:'manga-session', count:3 }
                : { id:'test-novel', name:'远山小说.txt', format:'txt', online:'novel-session' },
        };
        if (action === 'cover') return route.fulfill({ body:pageOne, contentType:'image/png' });
        if (action === 'browse' && url.searchParams.get('sort') === 'popular' && !url.searchParams.has('theme')) {
            await pendingPopular;
            const offset = Number(url.searchParams.get('offset'));
            data.browse.items = Array.from({ length:12 }, (_, i) => ({
                id:'popular-' + (offset + i), name:work + ' ' + (offset + i),
            }));
            data.browse.next = offset ? -1 : 12;
        }
        return route.fulfill({ json:data[action] });
    });
    await catalog.route('**/online/**', route => {
        const path = new URL(route.request().url()).pathname;
        onlineRequests.push(path);
        if (path.endsWith('/text')) return route.fulfill({ body:'第一章 远山\n月光照着远山的石阶。', contentType:'text/plain; charset=utf-8' });
        return route.fulfill({ body:path.endsWith('/0') ? pageOne : path.endsWith('/1') ? pageTwo : pageThree, contentType:'image/png' });
    });
    await catalog.route('**/book/' + savedChapter.id + '/content', route => route.fulfill({ body:cbz }));
    await catalog.goto('http://127.0.0.1:' + server.address().port);
    assert.equal(onlineRequests.length, 0);
    assert.equal(catalogRequests.length, 0);
    for (const reducedMotion of ['no-preference', 'reduce']) {
        await catalog.emulateMedia({ reducedMotion });
        const result = await catalog.evaluate(() => {
            for (const tab of ['downloads', 'library', 'downloads']) {
                document.querySelector('[data-screen="' + tab + '"]').click();
            }
            const motions = document.querySelector('#downloads').getAnimations().length;
            document.querySelector('[data-screen="library"]').click();
            document.querySelector('#library-settings').click();
            const dialog = document.querySelector('#settings');
            const animation = getComputedStyle(dialog).animationName;
            dialog.close();
            return [motions, animation, document.querySelector('main:not([hidden])').id];
        });
        assert.deepEqual(result, reducedMotion === 'reduce' ? [0, 'none', 'library'] : [1, 'dialog-in', 'library']);
    }
    await catalog.emulateMedia({ reducedMotion:'no-preference' });
    // A right-hand entrance must never enlarge WebView's layout viewport.
    // Check the first and intermediate frames, not just the settled screen.
    for (const width of [360, 390, 412]) {
        await catalog.setViewportSize({ width, height:844 });
        const samples = await catalog.evaluate(async () => {
            const nav = document.getElementById('paper-navigation');
            const geometry = () => [innerWidth, innerHeight, document.documentElement.scrollWidth,
                nav.getBoundingClientRect().top, ...Array.from(nav.querySelectorAll('svg'), icon => icon.getBoundingClientRect().top)];
            const baseline = geometry();
            const frames = [];
            for (const target of ['downloads', 'library']) {
                nav.querySelector('[data-screen="' + target + '"]').click();
                const [animation] = document.getElementById(target).getAnimations();
                animation.pause();
                for (const fraction of [0, .25, .5, .9]) {
                    animation.currentTime = animation.effect.getTiming().duration * fraction;
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                    frames.push(geometry());
                }
                animation.finish();
            }
            return { baseline, frames };
        });
        assert.equal(samples.baseline[0], width);
        for (const frame of samples.frames) assert.deepEqual(frame, samples.baseline);
    }
    await catalog.setViewportSize({ width:390, height:844 });
    console.log('PASS stable bottom navigation during forward and reverse transitions at 360/390/412px');
    await catalog.evaluate(() => window.loadLegacy());
    await catalog.locator('[data-screen="downloads"]').click();
    await catalog.locator('.download-task').getByText('移除').click();
    await catalog.locator('#remove-book [value="remove"]').click();
    await catalog.getByText('没有符合条件的下载任务。').waitFor({ timeout:2500 });
    const homeStart = performance.now();
    await catalog.locator('#open-catalog').click();
    await catalog.getByRole('heading', { name:'最近更新' }).waitFor();
    await catalog.getByRole('heading', { name:'人气推荐' }).waitFor();
    await catalog.waitForFunction(() => document.querySelector('.feed-cover img')?.naturalWidth === 62);
    console.log('PASS first home cover while the popular request is blocked (mock, ms)', Math.round(performance.now() - homeStart));
    releasePopular();
    await catalog.getByRole('button', { name:'加载更多人气推荐' }).click();
    await catalog.locator('#feed-popular .feed-card').nth(23).waitFor();
    const grid = await catalog.locator('#feed-popular .feed-grid').evaluate(node => ({
        overflow:node.scrollWidth - node.clientWidth,
        width:node.firstChild.offsetWidth,
        wraps:node.children[3].offsetTop > node.firstChild.offsetTop,
    }));
    assert.ok(grid.width >= 110 && grid.wraps && grid.overflow === 0);
    const scroll = await catalog.locator('#catalog').evaluate(node => {
        node.scrollTop = 600;
        node.querySelector('#feed-popular .feed-card').click();
        return 600;
    });
    await catalog.locator('.catalog-chapter').first().waitFor();
    await catalog.locator('#catalog-back').click();
    assert.equal(await catalog.locator('#catalog').evaluate(node => node.scrollTop), scroll);
    assert.equal(await catalog.locator('#feed-popular .feed-card').count(), 24);
    await catalog.getByRole('button', { name:'最近更新更多' }).click();
    await catalog.locator('.catalog-entry').waitFor();
    await catalog.locator('#catalog-back').click();
    await catalog.locator('[data-screen="category"]').click();
    await catalog.locator('#catalog-theme').selectOption('adventure');
    await catalog.locator('#catalog-order').selectOption('popular');
    await catalog.locator('.catalog-entry').waitFor();
    assert.ok(catalogRequests.some(url => url.includes('sort=popular') && url.includes('theme=adventure')));
    await catalog.locator('[data-screen="rank"]').click();
    await catalog.getByRole('button', { name:'周榜', exact:true }).click();
    await catalog.locator('#catalog-audience').selectOption('female');
    await catalog.locator('.catalog-position').getByText('3').waitFor();
    assert.ok(catalogRequests.some(url => url.includes('period=week') && url.includes('audience=female')));
    await catalog.getByRole('button', { name:'轻小说', exact:true }).click();
    await catalog.getByRole('button', { name:'人气榜', exact:true }).waitFor();
    await catalog.getByRole('button', { name:'漫画', exact:true }).click();
    await catalog.locator('[data-screen="library"]').click();
    assert.equal(await catalog.locator('#import-files').isVisible(), true);
    await catalog.locator('#open-catalog').click();
    await catalog.locator('#feed-latest .feed-card').first().waitFor();
    assert.equal(catalogRequests.filter(url => url.includes('/browse?type=manga&sort=latest&offset=0') && !url.includes('theme')).length, 1);
    await catalog.locator('#catalog-keyword').fill('远山');
    await catalog.getByRole('button', { name:'搜索', exact:true }).click();
    await catalog.locator('.catalog-entry').filter({ hasText:'远山漫画' }).click();
    await catalog.locator('#save-work').click();
    assert.equal(await catalog.locator('#save-work').getAttribute('aria-pressed'), 'true');
    await catalog.getByRole('button', { name:'在线阅读', exact:true }).first().click();
    await catalog.waitForFunction(() => document.querySelector('.comic-page img')?.naturalWidth === 62);
    await catalog.waitForFunction(() => performance.getEntriesByType('resource')
        .some(entry => entry.name.endsWith('/online/manga-session/2')));
    assert.equal(onlineRequests.filter(path => path.endsWith('/2')).length, 1);
    await checkMenuTap(catalog);
    const widthBeforeEnhancement = await catalog.locator('.comic-page img').evaluate(image => image.getBoundingClientRect().width);
    await catalog.evaluate(() => { window.savedCanvas = window.OffscreenCanvas; window.OffscreenCanvas = undefined; });
    await catalog.locator('#reader-upscale').click();
    await catalog.getByText(/正在显示原图/).waitFor();
    assert.equal(await catalog.locator('#reader-upscale').getAttribute('aria-pressed'), 'false');
    await catalog.evaluate(() => { window.OffscreenCanvas = window.savedCanvas; });
    await catalog.locator('#reader-upscale').click();
    await catalog.waitForFunction(() => document.querySelector('.comic-page img[data-enhanced]')?.naturalWidth === 124);
    assert.equal(await catalog.locator('.comic-page img').evaluate(image => image.getBoundingClientRect().width), widthBeforeEnhancement);
    assert.equal(onlineRequests.filter(path => path.endsWith('/0')).length, 1);
    await catalog.locator('#next').click();
    await catalog.waitForFunction(() => document.querySelector('.comic-page img[data-enhanced]')?.naturalWidth === 150);
    async function comicMode(mode) {
        await catalog.locator('#reader-settings').click();
        await catalog.locator('[data-setting="comic"][data-value="' + mode + '"]').click();
        await catalog.locator('[data-close="settings"]').click();
    }
    await comicMode('spread-rtl');
    await catalog.waitForFunction(() => document.querySelectorAll('.comic-spread img[data-enhanced]').length === 2);
    assert.ok(await catalog.locator('.comic-spread img').evaluateAll(images => images.some(image => image.naturalHeight >= 4094)));
    await checkMenuTap(catalog);
    await catalog.locator('#surface').dblclick({ position:{ x:165, y:400 } });
    const zoomedPage = () => catalog.locator('.comic-page.zoomed').evaluate(frame => [
        frame.scrollWidth, frame.scrollHeight, frame.parentNode.scrollLeft, frame.parentNode.scrollTop,
    ]);
    const beforeSwitch = await zoomedPage();
    await catalog.locator('#reader-upscale').click();
    await catalog.waitForFunction(() => !document.querySelector('.comic-spread img[data-enhanced]'));
    assert.deepEqual(await zoomedPage(), beforeSwitch);
    await catalog.locator('#reader-upscale').click();
    await catalog.waitForFunction(() => document.querySelectorAll('.comic-spread img[data-enhanced]').length === 2);
    assert.deepEqual(await zoomedPage(), beforeSwitch);
    await comicMode('scroll');
    await catalog.waitForFunction(() => document.querySelector('.strip img[data-enhanced]'));
    await checkMenuTap(catalog);
    const stripTouch = await catalog.context().newCDPSession(catalog);
    const pinchStrip = async (from, to) => {
        const touches = radius => [{ x:195-radius, y:390, id:1 }, { x:195+radius, y:460, id:2 }];
        await stripTouch.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:touches(from) });
        await stripTouch.send('Input.dispatchTouchEvent', { type:'touchMove', touchPoints:touches(to) });
        await stripTouch.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
    };
    await pinchStrip(40, 120);
    await catalog.waitForFunction(() => document.querySelector('.strip').clientWidth > innerWidth * 2);
    await pinchStrip(120, 40);
    await catalog.waitForFunction(() => document.querySelector('.strip').clientWidth === innerWidth);
    await catalog.locator('#reader-upscale').click();
    await catalog.waitForFunction(() => document.querySelector('.strip img') && !document.querySelector('.strip img[data-enhanced]'));
    await comicMode('single');
    await catalog.waitForFunction(() => document.querySelector('.comic-page img')?.naturalWidth === 75);
    await catalog.locator('#reader-settings').click();
    await catalog.locator('[data-setting=upscale][data-value=anime4k-m]').click();
    await catalog.locator('[data-close=settings]').click();
    await catalog.locator('#surface img[data-enhanced=M]').waitFor();
    await catalog.locator('#reader-upscale').click();
    await catalog.waitForFunction(() => document.querySelector('.comic-page img')?.naturalWidth === 75);
    await catalog.locator('#reader-upscale').click();
    await catalog.locator('#surface img[data-enhanced=M]').waitFor();
    await catalog.locator('#reader-upscale').click();
    await catalog.locator('#back').click();
    assert.deepEqual(await catalog.evaluate(() => window.closedOnline), ['manga-session']);
    await catalog.locator('#catalog-select').click();
    await catalog.getByRole('checkbox', { name:'选择 第 1 章' }).check();
    await catalog.getByRole('checkbox', { name:'选择 第 2 章' }).check();
    await catalog.locator('#catalog-batch').click();
    await catalog.locator('[data-screen="downloads"]').click();
    assert.equal(await catalog.locator('.download-task').count(), 2);
    await catalog.evaluate(() => {
        window.firstAction = document.querySelector('.download-task button');
        window.advanceTask();
    });
    await catalog.getByText(/2 \/ 5/).waitFor({ timeout:3000 });
    assert.ok(await catalog.evaluate(() => window.firstAction.isConnected));
    await catalog.locator('.download-task').filter({ hasText:'第 2 章' }).getByRole('button', { name:'取消' }).click();
    await catalog.locator('[data-download-filter="other"]').click();
    await catalog.locator('.download-task').getByRole('button', { name:'重试' }).click();
    await catalog.locator('[data-download-filter="pending"]').click();
    assert.equal(await catalog.locator('.download-task').count(), 2);
    await catalog.evaluate(() => window.finishDownload());
    await catalog.locator('[data-download-filter="completed"]').click();
    const priorOnline = onlineRequests.length;
    await catalog.getByRole('button', { name:'离线阅读', exact:true }).click();
    await catalog.waitForFunction(() => document.querySelector('#progress').textContent === '2 / 3');
    assert.equal(onlineRequests.length, priorOnline);
    await catalog.locator('#back').click();
    await catalog.locator('[data-screen="library"]').click();
    await catalog.locator('[data-category="online"]').click();
    assert.equal(await catalog.locator('.book-row').count(), 1);
    await catalog.locator('#resume-reading .resume-label').click();
    await catalog.waitForFunction(() => document.querySelector('#progress').textContent === '2 / 3');
    assert.equal(onlineRequests.length, priorOnline);
    await catalog.locator('#back').click();
    await catalog.locator('#open-catalog').click();
    await catalog.getByRole('button', { name:'轻小说', exact:true }).click();
    await catalog.locator('.feed-card').filter({ hasText:'远山小说' }).first().click();
    await catalog.locator('#save-work').click();
    await catalog.getByRole('button', { name:'在线阅读', exact:true }).first().click();
    await catalog.locator('.novel').getByText('月光照着远山的石阶。').waitFor();
    await catalog.locator('#back').click();
    assert.deepEqual(await catalog.evaluate(() => window.closedOnline), ['manga-session', 'novel-session']);
    await catalog.getByText('需书源授权').waitFor();
    let releasePreview;
    const pendingPreview = new Promise(resolve => { releasePreview = resolve; });
    await catalog.route('**/catalog/preview?**', async route => {
        await pendingPreview;
        await route.fulfill({ json:{ id:'late', name:'迟到的小说.txt', format:'txt', online:'late' } });
    });
    const started = catalog.waitForRequest('**/catalog/preview?**');
    await catalog.getByRole('button', { name:'在线阅读', exact:true }).first().click();
    await started;
    await catalog.evaluate(book => window.paperExternalOpen(book), savedChapter);
    await catalog.waitForFunction(() => document.querySelector('.comic-page img')?.naturalWidth === 75);
    releasePreview();
    await catalog.waitForLoadState('networkidle');
    assert.equal(await catalog.locator('#reader-title').textContent(), '远山漫画 · 第 1 话');
    await catalog.unroute('**/catalog/preview?**');
    await catalog.reload();
    await catalog.locator('.book-row').first().waitFor();
    assert.equal(await catalog.locator('.book-row').count(), 2);
    await catalog.locator('[data-category="novel"]').click();
    assert.equal(await catalog.locator('.book-row').count(), 1);
    await catalog.locator('.book-row').filter({ hasText:'远山小说' }).click();
    assert.equal(await catalog.locator('#save-work').getAttribute('aria-pressed'), 'true');
    await catalog.locator('#resume-work').click();
    await catalog.locator('.novel').getByText('月光照着远山的石阶。').waitFor();
    await catalog.locator('#back').click();
    await catalog.locator('#catalog-back').click();
    await catalog.locator('[data-category="comic"]').click();
    await catalog.locator('.book-row').filter({ hasText:'远山漫画' }).click();
    await catalog.locator('.catalog-chapter button').first().click();
    await catalog.waitForFunction(() => document.querySelector('#progress').textContent === '2 / 3');
    await catalog.locator('#back').click();
    await catalog.locator('#catalog-back').click();
    await catalog.locator('.book-more').click();
    await catalog.locator('#action-remove').click();
    await catalog.locator('#remove-book [value="remove"]').click();
    await catalog.locator('#empty').waitFor();
    await catalog.locator('[data-category="online"]').click();
    assert.equal(await catalog.locator('.book-row').count(), 1);
    await catalog.locator('#toggle-search').click();
    await catalog.locator('#search').fill('不存在');
    await catalog.locator('#empty').waitFor();
    await catalog.locator('#toggle-search').click();
    assert.equal(await catalog.locator('.book-row').count(), 1);
    console.log('PASS separate manga and novel favorites, restart, resume online and offline, search and removal');
    assert.deepEqual(catalogErrors, []);
    await catalog.close();
    console.log('PASS home, categories, ranks, online GPU upscaling in three modes, batch download controls and offline resume');

    const controls = await browser.newPage({ viewport:{ width:412, height:915 }, isMobile:true, hasTouch:true });
    await controls.addInitScript(() => {
        delete Array.prototype.toReversed;
        delete Array.prototype.findLast;
        localStorage.setItem('paper.preferences', JSON.stringify({ upscale:'off' }));
    });
    await controls.goto('http://127.0.0.1:' + server.address().port);
    await controls.locator('#browser-files').setInputFiles(['strip-resume.cbz','qa-spreads.cbz'].map(name => resolve(fixtures, name)));
    await controls.getByRole('button', { name:/strip-resume/ }).filter({ has:controls.locator('strong') }).click();
    await controls.waitForFunction(() => document.querySelector('.comic-page img')?.naturalHeight === 12000);
    const height = await controls.locator('#surface').evaluate(node => node.clientHeight);
    await controls.waitForFunction(() => document.querySelector('#reader').classList.contains('controls-hidden'), null, { timeout:7000 });
    assert.equal(await controls.locator('#surface').evaluate(node => node.clientHeight), height);
    await controls.locator('#surface').tap({ position:{ x:206, y:400 } });
    assert.equal(await controls.locator('#reader').evaluate(node => node.classList.contains('controls-hidden')), false);
    await controls.locator('#reader-settings').click();
    await controls.waitForTimeout(5500);
    assert.equal(await controls.locator('#settings').evaluate(node => node.open), true);
    assert.equal(await controls.locator('#reader').evaluate(node => node.classList.contains('controls-hidden')), false);
    await controls.locator('[data-close="settings"]').click();
    await controls.locator('#surface').tap({ position:{ x:380, y:400 } });
    await controls.waitForFunction(() => document.querySelector('#progress').textContent === '2 / 2');
    await controls.locator('#surface').tap({ position:{ x:20, y:400 } });
    await controls.waitForFunction(() => document.querySelector('#progress').textContent === '1 / 2');
    const focusBefore = await controls.locator('.comic-page img').evaluate(image => {
        const rect = image.getBoundingClientRect();
        return { x:(206 - rect.left) / rect.width, y:(400 - rect.top) / rect.height, width:rect.width };
    });
    await controls.touchscreen.tap(206, 400);
    await controls.touchscreen.tap(206, 400);
    await controls.waitForFunction(() => document.querySelector('.comic-page.zoomed img'));
    assert.equal(await controls.locator('#reader').evaluate(node => node.classList.contains('controls-hidden')), false);
    const focusAfter = await controls.locator('.comic-page img').evaluate(image => {
        const rect = image.getBoundingClientRect();
        return { x:(206 - rect.left) / rect.width, y:(400 - rect.top) / rect.height, width:rect.width };
    });
    assert.ok(Math.abs(focusBefore.x - focusAfter.x) < .02 && Math.abs(focusBefore.y - focusAfter.y) < .02,
        'Zoom should preserve the image point under the fingers');
    assert.ok(Math.abs(focusAfter.width / focusBefore.width - 1.75) < .02);
    assert.ok(await controls.locator('#surface').evaluate(node => node.scrollWidth > node.clientWidth && node.scrollHeight > node.clientHeight));
    await controls.locator('#surface').evaluate(node => { node.scrollLeft = 80; node.scrollTop = 500; });
    assert.ok(await controls.locator('#surface').evaluate(node => node.scrollLeft > 0 && node.scrollTop > 0));
    const focusY = () => controls.locator('.comic-page img').evaluate(image => {
        const rect = image.getBoundingClientRect();
        return (400 - rect.top) / rect.height;
    });
    const beforeRestore = await focusY();
    await controls.locator('#surface').dblclick({ position:{ x:206, y:400 } });
    assert.ok(Math.abs(await focusY() - beforeRestore) < .001, 'Zooming out must preserve the point on a long page');
    const cdp = await controls.context().newCDPSession(controls);
    await cdp.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[{ x:176, y:380, id:1 }, { x:236, y:380, id:2 }] });
    await cdp.send('Input.dispatchTouchEvent', { type:'touchMove', touchPoints:[{ x:128, y:380, id:1 }, { x:284, y:380, id:2 }] });
    await cdp.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
    await controls.waitForFunction(() => document.querySelector('.comic-page.zoomed img'));
    assert.equal(await controls.evaluate(() => visualViewport.scale), 1);
    await controls.touchscreen.tap(206, 400);
    assert.ok(await controls.locator('#reader').evaluate(node => node.classList.contains('controls-hidden')),
        'An immediate new tap after pinch should work');
    await controls.touchscreen.tap(206, 600);
    assert.equal(await controls.locator('#reader').evaluate(node => node.classList.contains('controls-hidden')), false);
    await controls.locator('#surface').dblclick({ position:{ x:206, y:400 } });
    const swipe = async (from, to) => {
        await cdp.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[{ x:206, y:from }] });
        await cdp.send('Input.dispatchTouchEvent', { type:'touchMove', touchPoints:[{ x:206, y:to }] });
        await cdp.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
    };
    await controls.evaluate(() => window.paperBack());
    const pairedBook = controls.locator('.book-row').filter({ hasText:'qa-spreads' });
    await pairedBook.click();
    await controls.locator('.comic-page img').waitFor();
    const coverURL = await controls.locator('.comic-page img').getAttribute('src');
    await swipe(300, 500);
    await controls.locator('#spread-choice[open]').waitFor();
    await controls.locator('[data-close="spread-choice"]').click();
    assert.equal(await controls.locator('#exit-spread').isVisible(), false);
    await swipe(300, 500);
    await controls.locator('[data-spread="spread-rtl"]').click();
    await controls.locator('#exit-spread').waitFor();
    assert.equal(await controls.locator('.comic-spread').count(), 0);
    assert.equal(await controls.locator('.comic-page img').getAttribute('src'), coverURL);
    await controls.locator('#next').click();
    await controls.waitForFunction(() => document.querySelectorAll('.comic-spread img').length === 2);
    assert.deepEqual(await controls.locator('.comic-spread img').evaluateAll(images => images.map(image => image.naturalWidth)), [240, 170]);
    const pairWidths = () => controls.locator('.comic-spread img').evaluateAll(images => images.map(image => image.getBoundingClientRect().width));
    const fitPair = await pairWidths();
    await controls.locator('#surface').dblclick({ position:{ x:155, y:425 } });
    const zoomPair = await pairWidths();
    assert.ok(zoomPair.every((width, index) => Math.abs(width / fitPair[index] - 1.75) < .02));
    const checkEdges = () => controls.locator('#surface').evaluate(node => {
        const images = node.querySelectorAll('.comic-spread img');
        const viewport = node.getBoundingClientRect();
        node.scrollLeft = 0;
        const left = images[0].getBoundingClientRect().left;
        node.scrollLeft = node.scrollWidth;
        const right = images[1].getBoundingClientRect().right;
        return left >= viewport.left - 1 && right <= viewport.right + 1;
    });
    assert.ok(await checkEdges(), 'Both outer page edges must be reachable');
    await controls.setViewportSize({ width:915, height:412 });
    await controls.waitForFunction(() => document.querySelector('.comic-spread img').getBoundingClientRect().width > 405);
    assert.ok(await checkEdges());
    await controls.setViewportSize({ width:412, height:915 });
    await controls.waitForFunction(() => document.querySelector('.comic-spread img').getBoundingClientRect().width < 365);
    await controls.locator('#surface').dblclick({ position:{ x:155, y:425 } });
    await controls.locator('#next').click();
    await controls.waitForFunction(() => document.querySelector('#progress').textContent === '4 / 4');
    assert.ok(await controls.locator('.comic-page img').evaluate(image => image.getBoundingClientRect().width >= 290));
    await controls.locator('#previous').click();
    await controls.waitForFunction(() => document.querySelector('#progress').textContent === '2–3 / 4');
    await controls.evaluate(() => window.paperBack());
    await controls.locator('.book-row').filter({ hasText:'strip-resume' }).click();
    await controls.locator('.comic-page img').waitFor();
    assert.equal(await controls.locator('#exit-spread').isVisible(), false);
    await controls.evaluate(() => window.paperBack());
    await pairedBook.click();
    await controls.locator('.comic-spread img').first().waitFor();
    await controls.locator('#exit-spread').click();
    await controls.waitForFunction(() => document.querySelector('#progress').textContent === '3 / 4');
    await controls.close();
    console.log('PASS idle controls, exact zoom, independent spreads, cover reuse and full-width last page');

    const interaction = await browser.newPage({ viewport:{ width:412, height:915 }, isMobile:true, hasTouch:true, reducedMotion:'reduce' });
    const interactionErrors = [];
    interaction.on('pageerror', error => interactionErrors.push(error.message));
    await interaction.goto('http://127.0.0.1:' + server.address().port);
    await interaction.locator('#library-settings').click();
    assert.equal(await interaction.locator('[data-setting="layout"]').first().isVisible(), false);
    await interaction.locator('[data-settings-tab="reading"]').click();
    assert.equal(await interaction.getByRole('button', { name:'横排 · 左右翻页' }).getAttribute('aria-pressed'), 'true');
    assert.equal(await interaction.locator('[data-setting="mobiImport"]').first().isVisible(), false);
    await interaction.locator('[data-close="settings"]').click();
    const novelText = Array.from({ length:80 }, (_, index) => '第 ' + (index + 1) + ' 章 庭院\n'
        + ('院子裡的山茶花開了，旅人沿著河堤走回安靜的老書店。').repeat(index === 0 ? 180 : 1)).join('\n');
    await interaction.locator('#browser-files').setInputFiles([
        { name:'庭院长篇.txt', mimeType:'text/plain', buffer:Buffer.from(novelText) },
        { name:'彩页漫画.cbz', mimeType:'application/zip', buffer:cbz },
        { name:'舊版帶封面.epub', mimeType:'application/epub+zip', buffer:await readFile(resolve(fixtures, '旧版带封面.epub')) },
    ]);
    await interaction.locator('.book-row').filter({ hasText:'庭院长篇' }).click();
    const uiSurface = interaction.locator('#surface');
    await uiSurface.locator('article.horizontal').waitFor();
    await checkMenuTap(interaction);
    const tap = x => uiSurface.evaluate((node, fraction) => {
        const rect = node.getBoundingClientRect();
        node.dispatchEvent(new MouseEvent('click', { bubbles:true, detail:1,
            clientX:rect.left + fraction * rect.width, clientY:rect.top + rect.height / 2 }));
        return { top:node.scrollTop, left:node.scrollLeft, width:node.clientWidth, height:node.clientHeight };
    }, x);
    const right = await tap(.9);
    assert.equal(right.top, 0);
    assert.equal(right.left, right.width);
    assert.equal((await tap(.1)).left, 0);
    const axis = await uiSurface.evaluate(node => ({
        end:node.scrollWidth - node.clientWidth, verticalOverflow:node.scrollHeight - node.clientHeight,
    }));
    assert.equal(axis.verticalOverflow, 0);
    assert.ok(axis.end >= 2 * right.width);
    assert.equal(axis.end % right.width, 0);
    const gestures = await interaction.context().newCDPSession(interaction);
    const swipeNovel = async (start, end) => {
        await gestures.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[{ x:start, y:340 }] });
        await gestures.send('Input.dispatchTouchEvent', { type:'touchMove', touchPoints:[{ x:end, y:344 }] });
        await gestures.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
    };
    const offsetIs = left => interaction.waitForFunction(left => {
        const node = document.querySelector('#surface');
        return node.scrollLeft === left && node.scrollTop === 0 && !node.classList.contains('turning');
    }, left);
    await swipeNovel(330, 72);
    await offsetIs(right.width);
    await swipeNovel(72, 330);
    await offsetIs(0);
    await interaction.emulateMedia({ reducedMotion:'no-preference' });
    await swipeNovel(330, 72);
    await interaction.waitForFunction(() => document.querySelector('#surface').classList.contains('turning'));
    await offsetIs(right.width);
    await interaction.emulateMedia({ reducedMotion:'reduce' });
    await interaction.evaluate(() => window.paperBack());
    await interaction.locator('#resume-reading .resume-label').click();
    await offsetIs(right.width);

    await interaction.waitForFunction(() => document.querySelector('#reader').classList.contains('controls-hidden'));
    assert.equal(await uiSurface.evaluate(node => node.clientHeight), right.height);
    assert.equal((await tap(.5)).height, right.height);
    await interaction.locator('#reader-settings').click();
    const quick = interaction.locator('#settings');
    assert.equal(await quick.evaluate(node => Math.round(node.getBoundingClientRect().bottom)), 915);
    assert.equal(await quick.locator('[data-setting="mobiImport"]').first().isVisible(), false);
    await interaction.locator('#font-size').evaluate(node => { node.value = '28'; node.dispatchEvent(new Event('input')); });
    assert.equal(await uiSurface.locator('article').evaluate(node => getComputedStyle(node).fontSize), '28px');
    await interaction.screenshot({ path:resolve(fixtures, 'qa-ui-settings.png') });
    await interaction.locator('#font-size').dispatchEvent('change');
    await interaction.locator('[data-setting="layout"][data-value="vertical"]').click();
    await interaction.locator('[data-close="settings"]').click();
    await uiSurface.locator('article.vertical').waitFor();
    const column = (await tap(.1)).left;
    assert.ok(column < -20);
    for (let i = 0; i < 10; i++) assert.equal((await tap(.5)).left, column);
    const followingColumn = (await tap(.1)).left;
    const thirdColumn = (await tap(.1)).left;
    assert.ok(followingColumn < column && thirdColumn < followingColumn);
    assert.ok(Math.abs((followingColumn - column) - (thirdColumn - followingColumn)) <= 2);

    async function scrub(value) {
        await interaction.locator('#reader-seek').evaluate((node, next) => {
            node.value = next;
            node.dispatchEvent(new Event('input'));
            node.dispatchEvent(new Event('change'));
        }, value);
    }
    await scrub('500');
    await interaction.waitForFunction(() => document.querySelector('#progress').textContent === '50%');
    assert.match(await interaction.locator('#reader-chapter').textContent(), /第 1 章/);
    await scrub('1000');
    await interaction.waitForFunction(() => document.querySelector('#reader-chapter').textContent.includes('第 80 章'));
    await interaction.locator('#toc').click();
    await interaction.waitForFunction(() => document.querySelector('#contents').scrollTop > 550);
    assert.match(await interaction.locator('#contents [aria-current=true]').textContent(), /第 80 章/);
    await interaction.locator('#contents-search').fill('第 34 章');
    assert.equal(await interaction.locator('#contents-list button').count(), 1);
    await interaction.locator('#contents-list button').click();
    await interaction.waitForFunction(() => document.querySelector('#reader-chapter').textContent.includes('第 34 章'));
    await interaction.locator('#bookmark').click();
    assert.equal(await interaction.locator('#bookmark').getAttribute('aria-pressed'), 'true');
    await interaction.locator('#bookmark').click();
    assert.equal(await interaction.locator('#bookmark').getAttribute('aria-pressed'), 'false');
    await interaction.locator('#bookmark').click();
    await interaction.locator('#toc').click();
    await interaction.locator('#bookmarks-list button[aria-label^="移除书签"]').click();
    assert.equal(await interaction.locator('#bookmarks-list button').count(), 0);
    await interaction.locator('[data-close="contents"]').click();
    await interaction.locator('#back').click();
    assert.match(await interaction.locator('#resume-reading').textContent(), /正在阅读.*庭院长篇.*继续阅读/);
    assert.ok(await interaction.locator('#resume-reading progress').evaluate(p => p.value > 0 && p.value <= 1));
    await interaction.locator('#shelf-layout').click();
    await interaction.locator('button[data-view=grid]').click();
    await interaction.locator('#shelf-order').selectOption('title');
    await interaction.locator('[data-close="shelf-options"]').click();
    assert.equal(await interaction.locator('#books').getAttribute('data-view'), 'grid');
    await interaction.locator('.book-row').filter({ hasText:'彩页漫画' }).locator('.book-cover img').waitFor();
    await interaction.locator('.book-row').filter({ hasText:'舊版帶封面' }).locator('.book-cover img').waitFor();
    await interaction.screenshot({ path:resolve(fixtures, 'qa-ui-shelf.png') });
    await interaction.locator('#resume-reading .resume-label').click();
    await interaction.waitForFunction(() => document.querySelector('#reader-chapter').textContent.includes('第 34 章'));
    assert.deepEqual(interactionErrors, []);
    await interaction.close();
    console.log('PASS horizontal novel pages, two-way swipe and resume, stable overlay on vertical text, live font, weighted seek, TOC search and bookmarks');

    const batch = await browser.newPage();
    await batch.addInitScript(() => {
        window.batchCalls = [];
        window.PaperAndroid = {
            books:() => '[]',
            nextImport:id => window.batchCalls.push(['next', id]),
            cancelImport:id => window.batchCalls.push(['cancel', id]),
        };
    });
    await batch.goto('http://127.0.0.1:' + server.address().port);
    await batch.evaluate(() => {
        window.paperBatchStarted(5, 3);
        window.paperBatchCopying([5, 1, '样本.txt']);
    });
    await batch.getByRole('status').filter({ hasText:'1/3 · 样本.txt' }).waitFor();
    await batch.evaluate(() => window.paperBatchItem([5, 1, '样本.txt', { format:'txt', name:'样本.txt' }, null]));
    assert.equal(await batch.locator('#import-progress').evaluate(node => node.value), 1);
    await batch.evaluate(() => window.paperBatchItem([5, 2, '损坏书籍.zip', null, '文件已损坏']));
    await batch.locator('#cancel-import').click();
    await batch.evaluate(() => window.paperBatchFinished(5, true));
    assert.match(await batch.locator('#import-status').textContent(), /已停止导入，已收录 1 项/);
    assert.match(await batch.locator('#import-error-list').textContent(), /损坏书籍.zip · 文件已损坏/);
    assert.deepEqual(await batch.evaluate(() => window.batchCalls), [['next',5], ['next',5], ['cancel',5]]);
    await batch.close();
    console.log('PASS per-file import progress, named failures and cancellation');

    const stability = await browser.newPage({ viewport:{ width:412, height:915 }, isMobile:true, hasTouch:true });
    const stabilityErrors = [];
    stability.on('pageerror', error => stabilityErrors.push(error.message));
    await stability.addInitScript(() => {
        delete Array.prototype.toReversed;
        delete Array.prototype.findLast;
        delete Object.hasOwn;
        const set = Storage.prototype.setItem;
        Reflect.apply(set, localStorage, ['paper.preferences', JSON.stringify({ upscale:'off' })]);
        Storage.prototype.setItem = function (key, value) {
            if (this === localStorage && key.startsWith('paper.')) throw new DOMException('Test quota', 'QuotaExceededError');
            return Reflect.apply(set, this, [key, value]);
        };
        window.PaperAndroid = {
            books:() => '[]',
            restoreState:key => sessionStorage.getItem(key),
            storeState(key, value) { sessionStorage.setItem(key, value); return true; },
        };
    });
    const home = 'http://127.0.0.1:' + server.address().port;
    const guardId = 'a9010130-89c5-4ef0-b04c-5ca855dd45ad';
    const scanId = 'a7010130-89c5-4ef0-b04c-5ca855dd45ad';
    for (const [id, filename] of [[guardId, 'qa-size-guard.cbz'], [scanId, 'qa-strip-window.cbz']]) {
        await stability.route('**/book/' + id + '/content', route => route.fulfill({
            path:resolve(fixtures, filename), contentType:'application/octet-stream',
        }));
    }
    const openMockBook = (id, name) => stability.evaluate(({ id, name }) => {
        window.paperExternalOpen({ id, name, format:'cbz' });
    }, { id, name });
    await stability.goto(home);
    await openMockBook(guardId, 'guard.cbz');
    await stability.waitForFunction(() => document.querySelector('#reader-message').textContent.includes('图片尺寸过大'));
    await stability.locator('#next').click();
    await stability.waitForFunction(() => document.querySelector('.comic-page img')?.naturalWidth === 75);
    await stability.waitForFunction(id => JSON.parse(sessionStorage.getItem('paper.locations'))?.[id]?.position?.index === 1, guardId);
    await stability.locator('#reader-settings').click();
    await stability.locator('[data-setting="theme"][data-value="night"]').click();
    await stability.locator('[data-close="settings"]').click();
    await stability.reload();
    await openMockBook(guardId, 'guard.cbz');
    await stability.waitForFunction(() => document.querySelector('.comic-page img')?.naturalWidth === 75);
    await stability.waitForFunction(() => getComputedStyle(document.querySelector('.comic-dimmer')).opacity === '0.25');
    await stability.locator('#reader-settings').click();
    assert.equal(await stability.locator('[data-setting="theme"][data-value="night"]').getAttribute('aria-pressed'), 'true');
    await stability.locator('[data-close="settings"]').click();
    await openMockBook(scanId, 'scans.cbz');
    await stability.locator('.comic-page img').waitFor();
    await stability.locator('#reader-settings').click();
    await stability.locator('[data-setting="comic"][data-value="scroll"]').click();
    await stability.locator('[data-close="settings"]').click();
    const scanSurface = stability.locator('#surface');
    const scanFrame = index => stability.locator('.strip [data-page="' + index + '"] img');
    await scanFrame(0).waitFor();
    const firstURL = await scanFrame(0).getAttribute('src');
    for (const index of [60, 160, 299, 0]) {
        await scanSurface.evaluate((node, page) => {
            const frame = node.querySelector('[data-page="' + page + '"]');
            node.scrollTop = page === 299 ? node.scrollHeight : frame.offsetTop;
        }, index);
        await scanFrame(index).waitFor({ timeout:20000 });
        const state = await stability.locator('.strip img').evaluateAll(images => ({
            loaded:images.length,
            peakPixels:Math.max(...images.map(image => image.naturalWidth * image.naturalHeight)),
            bytes:images.reduce((sum, image) => sum + image.naturalWidth * image.naturalHeight * 4, 0),
        }));
        assert.ok(state.loaded <= 8 && state.peakPixels <= 4_500_000 && state.bytes <= 56 * 1024 * 1024, JSON.stringify(state));
    }
    assert.equal(await stability.evaluate(url => fetch(url).then(() => true, () => false), firstURL), false);
    console.log('PASS oversized image guard, localStorage quota fallback, and bounded loading in a 300-page scan');

    const anchorId = 'a8010130-89c5-4ef0-b04c-5ca855dd45ad';
    await stability.route('**/book/' + anchorId + '/content', route => route.fulfill({
        path:resolve(fixtures, 'qa-illustrated-anchor.epub'), contentType:'application/epub+zip',
    }));
    await stability.addInitScript(id => {
        const prefs = JSON.parse(sessionStorage.getItem('paper.preferences'));
        const locations = JSON.parse(sessionStorage.getItem('paper.locations'));
        locations[id] = { position:{ index:1, ratio:.5 }, novel:true };
        sessionStorage.setItem('paper.preferences', JSON.stringify({ ...prefs, layout:'continuous' }));
        sessionStorage.setItem('paper.locations', JSON.stringify(locations));
    }, anchorId);
    await stability.reload();
    await stability.evaluate(id => {
        window.paperExternalOpen({ id, name:'illustrations.epub', format:'epub' });
    }, anchorId);
    await stability.waitForFunction(() => {
        const surface = document.querySelector('#surface');
        return surface.querySelector('[data-section="1"]') && surface.scrollTop > surface.clientHeight;
    });
    const anchorBefore = await scanSurface.evaluate(node => {
        node.scrollTop = 90;
        return node.querySelector('[data-section="1"]').getBoundingClientRect().top;
    });
    await stability.waitForFunction(() => {
        const images = [...document.querySelectorAll('[data-section="0"] img')];
        return images.length === 3 && images.every(image => image.complete && image.naturalHeight === 1200);
    });
    const anchorAfter = await stability.locator('[data-section="1"]').evaluate(article => article.getBoundingClientRect().top);
    assert.ok(Math.abs(anchorBefore - anchorAfter) <= 3, `EPUB anchor moved from ${anchorBefore} to ${anchorAfter}`);
    const chapterImage = await stability.locator('[data-section="0"] img').first().getAttribute('src');
    await stability.locator('#back').click();
    assert.equal(await stability.evaluate(url => fetch(url).then(() => true, () => false), chapterImage), false);
    await stability.evaluate(id => {
        window.paperExternalOpen({ id, name:'illustrations.epub', format:'epub' });
    }, anchorId);
    await stability.locator('article.continuous').first().waitFor();
    await stability.locator('#reader-settings').click();
    await stability.locator('[data-setting="layout"][data-value="vertical"]').click();
    await stability.locator('[data-close="settings"]').click();
    await stability.locator('article.vertical').waitFor();
    await stability.locator('#reader-seek').evaluate(node => { node.value = '0'; node.dispatchEvent(new Event('change')); });
    await stability.waitForFunction(() => document.querySelectorAll('article.vertical img').length === 3);
    const verticalGeometry = () => scanSurface.evaluate(node => ({ width:node.scrollWidth, left:node.scrollLeft }));
    const firstLayout = await verticalGeometry();
    await stability.waitForFunction(() => [...document.querySelectorAll('article.vertical img')].every(img => img.complete && img.naturalWidth));
    assert.deepEqual(await verticalGeometry(), firstLayout);
    await stability.locator('#reader-settings').click();
    await stability.locator('#font-size').evaluate(node => { node.value = '34'; node.dispatchEvent(new Event('change')); });
    await stability.locator('[data-close="settings"]').click();
    await stability.waitForFunction(() => getComputedStyle(document.querySelector('article.vertical')).fontSize === '34px');
    await stability.waitForFunction(() => [...document.querySelectorAll('article.vertical img')].every(img => img.complete && img.naturalWidth));
    const resizedLayout = await verticalGeometry();
    await stability.waitForTimeout(350);
    assert.deepEqual(await verticalGeometry(), resizedLayout);
    assert.deepEqual(stabilityErrors, []);
    await stability.close();
    console.log('PASS illustrated EPUB keeps its scroll anchor, releases chapter images and stabilizes vertical layout after font changes');

    const scaler = await browser.newPage();
    await scaler.goto('http://127.0.0.1:' + server.address().port);
    const result = await scaler.evaluate(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 64;
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, 64, 64);
        context.fillStyle = '#000';
        context.fillRect(20, 0, 5, 64);
        const source = await new Promise(resolve => canvas.toBlob(resolve));
        const { createUpscaleWorker } = await import('./upscale-loader.js');
        const { worker, url } = await createUpscaleWorker();
        return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Upscaling timed out')), 25000);
            worker.onerror = event => reject(new Error(event.message));
            worker.onmessage = async event => {
                clearTimeout(timer);
                worker.terminate();
                URL.revokeObjectURL(url);
                if (event.data.error) return reject(new Error(event.data.error));
                const bitmap = await createImageBitmap(event.data.image);
                const output = document.createElement('canvas');
                output.width = bitmap.width;
                output.height = bitmap.height;
                const ctx = output.getContext('2d');
                ctx.drawImage(bitmap, 0, 0);
                const white = ctx.getImageData(10, 60, 1, 1).data[0];
                const black = ctx.getImageData(44, 60, 1, 1).data[0];
                resolve([bitmap.width, bitmap.height, white > 180, black < 100]);
            };
            worker.postMessage(source);
        });
    });
    assert.deepEqual(result, [128, 128, true, true]);
    await scaler.close();
    console.log('PASS Anime4K worker produced a genuine 2x image');
    await checkUpscale(browser, 'http://127.0.0.1:' + server.address().port, fixtures);
} finally {
    await browser?.close();
    server.close();
}
