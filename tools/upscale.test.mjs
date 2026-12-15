import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';

// A reproducible synthetic scan. No user pages are loaded or saved by this test.
function sample(offset = 0) {
    const canvas = document.createElement('canvas');
    canvas.width = 210 + offset;
    canvas.height = 300;
    const c = canvas.getContext('2d');
    c.fillStyle = 'white';
    c.fillRect(0,0,canvas.width,300);
    c.lineWidth = 1.2;
    c.beginPath();
    c.ellipse(105,46,99,40,0,0,Math.PI*2);
    c.stroke();
    c.fillStyle = '#151516';
    for (const [index,size] of [10,12,14].entries()) {
        c.font = size + 'px "Microsoft YaHei",sans-serif';
        c.textAlign = 'center';
        c.fillText('窗外的雨已经停了吗？',105,30 + index*20);
    }
    c.save();
    c.beginPath();
    c.rect(5,96,200,91);
    c.clip();
    for (let x = 0; x < 215; x += 4) {
        for (let y = 94; y < 190; y += 4) {
            c.beginPath();
            c.arc(x + (y%8 === 2 ? 0 : 2),y,.55+x/170,0,Math.PI*2);
            c.fill();
        }
    }
    c.beginPath();
    c.moveTo(-5,186);
    c.bezierCurveTo(34,104,146,196,211,105);
    c.lineWidth = 2;
    c.stroke();
    c.restore();
    const sky = c.createLinearGradient(0,197,0,296);
    sky.addColorStop(0,'#4576b1');
    sky.addColorStop(1,'#ffb889');
    c.fillStyle = sky;
    c.fillRect(5,197,200,98);
    c.fillStyle = '#ffe5af';
    c.beginPath();
    c.arc(143,240,22,0,Math.PI*2);
    c.fill();
    c.fillStyle = '#243957';
    c.beginPath();
    c.moveTo(5,272);
    c.lineTo(61,222); c.lineTo(113,267); c.lineTo(188,244); c.lineTo(205,259);
    c.lineTo(205,295); c.lineTo(5,295); c.fill();
    c.strokeStyle = '#142638';
    c.lineWidth = 1;
    c.beginPath();
    c.moveTo(5,203); c.quadraticCurveTo(90,237,205,202);
    c.moveTo(174,208); c.lineTo(174,273); c.stroke();
    return canvas.toDataURL('image/jpeg',.73);
}

export async function checkUpscale(browser, origin, fixtures) {
    const page = await browser.newPage({ viewport:{ width:390,height:844 }, isMobile:true, hasTouch:true });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const jpeg = await page.evaluate(sample);
    const bytes = Buffer.from(jpeg.split(',')[1],'base64');
    await writeFile(resolve(fixtures,'qa-upscale.jpg'),bytes);
    await page.addInitScript(() => {
        window.metrics = [];
        window.addEventListener('paper-upscale', e => window.metrics.push(e.detail));
        window.PaperAndroid = { books:() => JSON.stringify(['chart','other'].map(id => ({
            id, format:'folder', name:id, pages:Array.from({length:6},(_,n) => ({ path:n + '.jpg',file:n + '.jpg' })),
        }))) };
        localStorage.setItem('paper.preferences', JSON.stringify({ upscale:'off', comicTurn:'none' }));
    });
    const scans = await Promise.all([0,1,2,3,4,5,6].map(async n =>
        Buffer.from((await page.evaluate(sample,n)).split(',')[1],'base64')));
    await page.route('**/book/**', route => {
        const url = route.request().url();
        const index = url.includes('/other/') ? 6 : Number(url.split('/').at(-1)[0]);
        return route.fulfill({body:scans[index],contentType:'image/jpeg'});
    });
    await page.goto(origin);
    assert.deepEqual(await page.evaluate(async () => {
        const { UpscaleSession } = await import('./upscale-session.js');
        const session = new UpscaleSession();
        for (let n=0;n<5;n++) session.remember(n,{size:1024});
        const count = session.recent.size;
        session.remember(5,{size:11*1024*1024});
        session.remember(6,{size:2*1024*1024});
        session.remember(7,{size:13*1024*1024});
        return [count,Array.from(session.recent.keys()),session.bytes];
    }),[3,[6],2*1024*1024]);
    const open = id => page.locator('.book-row').filter({hasText:id}).click();
    const visible = '#surface .comic-page img';
    const turn = async (direction,n) => {
        await page.evaluate(dir => window.paperTurn(dir),direction);
        await page.locator(visible + '[data-page="' + n + '"]').waitFor();
    };
    const set = async (key,value) => page.evaluate(([k,v]) => {
        document.querySelector('[data-setting="' + k + '"][data-value="' + v + '"]').click();
    },[key,value]);
    const waitMetric = async model => {
        await page.waitForFunction(m => window.metrics.at(-1)?.model === m,model);
        return page.evaluate(() => window.metrics.at(-1));
    };
    const snapshot = () => page.locator(visible).evaluate(async img => {
        const blob = await (await fetch(img.src)).blob();
        return new Promise(resolve => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.readAsDataURL(blob);
        });
    });
    await open('chart');
    await page.locator(visible).waitFor();
    const outputs = [jpeg];
    for (const model of ['S','M']) {
        await set('upscale',model === 'S' ? 'anime4k' : 'anime4k-m');
        const times = await waitMetric(model);
        for (const stage of ['startup','decode','setup','inference','encode','visible']) assert.ok(times[stage] >= 0);
        console.log('2x synthetic page',JSON.stringify(times));
        assert.equal(await page.locator(visible).evaluate(img => img.naturalWidth),420);
        outputs.push(await snapshot());
    }
    assert.notEqual(outputs[1],outputs[2]);
    const comparison = await browser.newPage({viewport:{width:1300,height:682}});
    await comparison.evaluate(async images => {
        document.body.style.cssText='margin:0;display:flex;gap:10px;padding:10px;background:#1c1e23;color:white';
        await Promise.all(images.map(async (src,index) => {
            const panel = document.createElement('section');
            const label = document.createElement('div');
            label.style.cssText='font:600 20px/52px system-ui;text-align:center';
            label.textContent=['原图 · 浏览器放大','流畅 S · 2×','高清 M · 2×'][index];
            const image = new Image(420,600);
            image.src=src;
            panel.append(label,image);
            document.body.append(panel);
            await image.decode();
        }));
    },outputs);
    await comparison.screenshot({path:resolve(fixtures,'qa-upscale-comparison.png')});
    await comparison.close();
    await page.evaluate(() => { window.metrics.length=0; });
    await turn(1,1);
    console.log('M next page', JSON.stringify(await waitMetric('M')));
    await page.evaluate(() => { window.metrics.length=0; });
    await turn(-1,0);
    assert.equal((await waitMetric('M')).cached,true);
    for (let n=1;n<=4;n++) await turn(1,n);
    await page.locator(visible + '[data-page="4"][data-enhanced=M]').waitFor();
    assert.equal(await page.locator(visible).evaluate(i => i.naturalWidth),428);
    await set('comic','spread-rtl');
    await page.waitForFunction(() => document.querySelectorAll('#surface .comic-spread img[data-enhanced=M]').length === 2);
    assert.deepEqual(await page.locator(visible).evaluateAll(images => images.map(i=>i.naturalWidth)),[428,426]);
    await set('comic','scroll');
    await page.locator('.strip img[data-enhanced=M]').first().waitFor();
    await set('upscale','off');
    await set('comic','single');
    await page.locator(visible).waitFor();
    await set('upscale','anime4k-m');
    await page.evaluate(() => document.querySelector('#back').click());
    await page.evaluate(() => { window.metrics.length=0; });
    await open('other');
    assert.ok(!(await waitMetric('M')).cached);
    assert.equal(await page.locator(visible).evaluate(i => i.naturalWidth),432);
    await set('upscale','off');
    await turn(1,1);
    await page.evaluate(() => {
        window.Worker = class {
            postMessage() { setTimeout(() => this.onmessage?.({data:{ error:'GPU unavailable' }}),20); }
            terminate() {}
        };
    });
    await set('upscale','anime4k-m');
    await page.getByText(/正在显示原图/).waitFor();
    assert.equal(await page.locator(visible).evaluate(i => i.src === i.dataset.original && i.naturalWidth > 0),true);
    await page.evaluate(() => {
        document.getElementById('toast').hidden = true;
        const schedule = window.setTimeout;
        window.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 20000 ? 80 : ms, ...args);
        window.Worker = class {
            postMessage() {}
            terminate() { window.timedOut = true; }
        };
    });
    await set('upscale','anime4k-m');
    await page.waitForFunction(() => window.timedOut);
    assert.equal(await page.locator(visible).evaluate(i => i.src === i.dataset.original && i.naturalWidth > 0),true);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('PASS S/M comparison, warm worker, cache, fast turns, spread, strip, different book and GPU fallback');
}
