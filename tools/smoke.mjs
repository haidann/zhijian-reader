import assert from 'node:assert/strict';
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
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
    browser = await chromium.launch({ executablePath:process.env.PAPER_CHROMIUM, headless:true,
        args:['--disable-background-networking','--disable-component-update'] });
    const page = await browser.newPage({ viewport:{ width:412, height:915 }, isMobile:true, hasTouch:true });
    page.setDefaultTimeout(9000);
    const fatal = [];
    page.on('pageerror', error => fatal.push(error.message));
    page.on('console', message => {
        if (message.type() === 'error' && !message.text().includes('favicon.ico')) {
            console.log('Browser:', message.text().slice(0, 250));
        }
    });
    await page.goto('http://127.0.0.1:' + server.address().port);

    const surface = page.locator('#surface');
    const novel = page.locator('article.novel');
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

    await page.locator('#sample-book').click();
    await expectText('.novel', '计算机和一部旧收音机');
    await change('script', 'taiwan');
    await expectText('.novel', '計算機和一部舊收音機');
    await expectText('.novel', '軟體');
    await change('layout', 'vertical');
    await page.locator('article.novel.vertical').waitFor();
    assert.equal(await novel.evaluate(node => getComputedStyle(node).writingMode), 'vertical-rl');
    assert.equal(await surface.evaluate(node => getComputedStyle(node).direction), 'rtl');
    assert.ok(await surface.evaluate(node => node.scrollWidth > node.clientWidth + 50));
    await page.locator('#next').click();
    assert.ok(await surface.evaluate(node => node.scrollLeft < -20));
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
    await page.screenshot({ path:resolve(fixtures, 'qa-vertical.png') });
    await page.locator('#back').click();
    console.log('PASS classic MOBI, Taiwan phrases, original/simplified toggle, true RTL scroll, resume and night theme');

    const inputs = (await readdir(fixtures)).filter(name => /\.(txt|epub|mobi|azw3|cbz|cb7|cbr)$/i.test(name));
    await page.locator('#browser-files').setInputFiles(inputs.map(name => resolve(fixtures, name)));
    for (const [name, text] of [['简体测试', '简体小说'], ['繁體測試', '图书'], ['樣本小說', '电子书']]) {
        await page.getByRole('button', { name:new RegExp(name) }).filter({ has:page.locator('strong') }).click();
        await expectText('.novel', text);
        assert.notEqual(await page.locator('.novel').textContent(), '');
        await page.locator('#back').click();
    }
    console.log('PASS file picker, TXT UTF-8/GBK, EPUB import and Traditional to Simplified');
    for (const filename of inputs.filter(name => name.startsWith('sample-'))) {
        const title = filename.replace(/\.[^.]+$/, '');
        await page.getByRole('button', { name:new RegExp(title) }).filter({ has:page.locator('strong') }).click();
        await page.waitForFunction(() => (document.querySelector('.novel')?.textContent.trim().length ?? 0) > 20);
        await page.locator('#back').click();
        console.log('PASS public MOBI/KF8 sample:', filename);
    }

    for (const suffix of ['cbz', 'cb7', 'cbr']) {
        const names = inputs.filter(name => name.endsWith('.' + suffix));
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
    assert.deepEqual(fatal, []);

    const online = await browser.newPage({ viewport:{ width:412, height:915 }, isMobile:true, hasTouch:true });
    online.setDefaultTimeout(9000);
    const onlineFatal = [];
    online.on('pageerror', error => onlineFatal.push(error.message));
    await online.addInitScript(() => {
        window.wenkuRequests = [];
        let secondChapter = 0;
        window.PaperAndroid = {
            books:() => '[]', applyTheme:() => {},
            fetchWenku(id, action, value) {
                window.wenkuRequests.push([action, value]);
                const pages = {
                    recent:'<ul><li>[文庫]《潮灯》 <a href="/novel/0/15/101.htm">最新</a></li></ul>',
                    search:'<title>用户登录</title><form action="/login.php"><input type="password"></form>',
                    detail:'<title>《潮灯》 - 文库8</title><div id="content"><table><tr><td>小说作者：测试员</td></tr></table><p><strong>内容简介：</strong>这是一段自制测试简介。</p><a href="/novel/0/15/index.htm">小说目录</a></div>',
                    catalog:'<table class="css"><tr><td class="vcss">第一卷</td></tr><tr><td class="ccss"><a href="101.htm">序章</a></td><td class="ccss"><a href="102.htm">后续</a></td><td><a href="/novel/0/16/110.htm">其他作品</a></td></tr></table>',
                };
                const reply = (ok, value) => setTimeout(() => window.paperWenkuReply(id, ok, value), 5);
                if (action !== 'chapter') return reply(true, pages[action]);
                if (value.endsWith('101.htm')) return reply(true, '<div id="content">第一段，灯亮了。<br>窗外开始下雨。<script>throw Error("unsafe fixture")</script></div>');
                if (++secondChapter === 1) return reply(false, '文库8暂时不可用（403）。');
                return reply(true, '<div id="content">第二段，潮水到了。</div>');
            },
        };
    });
    const home = 'http://127.0.0.1:' + server.address().port;
    await online.goto(home);
    assert.equal(await online.evaluate(() => window.wenkuRequests.length), 0);
    await online.screenshot({ path:resolve(fixtures, 'qa-shelf-020.png') });
    await online.locator('#library-settings').click();
    const color = () => online.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--green').trim());
    const initialColor = await color();
    await online.locator('[data-setting="palette"][data-value="iris"]').click();
    assert.notEqual(await color(), initialColor);
    await online.locator('#custom-color').fill('#ffff00');
    assert.notEqual(await color(), '#ffff00');
    await online.locator('[data-close="settings"]').click();
    const custom = await color();
    await online.reload();
    assert.equal(await color(), custom);
    assert.equal(await online.evaluate(() => window.wenkuRequests.length), 0);

    await online.locator('[data-home="online"]').click();
    const query = online.locator('#online-query');
    await query.fill('测试书名');
    await online.locator('#online-search button').click();
    await online.getByText('文库8要求登录。', { exact:false }).waitFor();
    await query.fill('https://example.com/book/15.htm');
    await online.locator('#online-search button').click();
    await online.getByText('请使用文库8的书页、目录或章节链接。').waitFor();
    assert.equal(await online.evaluate(() => window.wenkuRequests.length), 1);
    await online.locator('#online-recent').click();
    await online.getByRole('button', { name:'潮灯' }).waitFor();
    await online.screenshot({ path:resolve(fixtures, 'qa-online-020.png') });
    await query.fill('https://www.wenku8.net/book/15.htm');
    await online.locator('#online-search button').click();
    await online.getByRole('button', { name:'序章' }).waitFor();
    assert.equal(await online.getByRole('button', { name:'其他作品' }).count(), 0);
    await online.locator('#online-save').click();
    assert.equal(await online.locator('#online-save').textContent(), '已在书架');
    await online.locator('#online-read').click();
    await online.locator('article.novel').getByText('第一段，灯亮了。').waitFor();
    await online.locator('#next').click();
    await online.locator('#reader-feedback').getByText('文库8暂时不可用（403）。').waitFor();
    await online.locator('article.novel').getByText('第一段，灯亮了。').waitFor();
    await online.locator('#reader-retry').click();
    await online.locator('article.novel').getByText('第二段，潮水到了。').waitFor();
    await online.locator('#back').click();
    await online.locator('[data-home="shelf"]').click();
    await online.getByRole('button', { name:/潮灯.*读到第 2 节/u }).waitFor();
    assert.deepEqual(onlineFatal, []);
    console.log('PASS custom colors and persistence, Wenku8 listings, copied links, restricted pages, catalog, chapter retry and shelf save');
} finally {
    await browser?.close();
    server.close();
}
