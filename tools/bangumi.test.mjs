import assert from 'node:assert/strict';

export async function checkBangumi(browser, origin) {
    const page = await browser.newPage({ viewport:{ width:384,height:832 }, isMobile:true,hasTouch:true });
    page.setDefaultTimeout(5000);
    const errors = [], requests = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
        window.links = [];
        window.PaperAndroid = {
            books:() => JSON.stringify(['A','B'].map(id => ({ id, name:'迷宫饭.cbz', format:'cbz' }))),
            catalogTasks:() => '[]', queueCatalog:() => true,
            openBangumi:(id, section) => window.links.push([id,section]),
            restoreState:key => localStorage.getItem(key),
            storeState:(key,value) => { localStorage.setItem(key,value); return true; },
        };
    });
    await page.route('**/catalog/**', route => {
        const action = new URL(route.request().url()).pathname.split('/').at(-1);
        const data = action === 'detail' ? { summary:'书源简介', groups:[{ id:'main', name:'正篇' }] }
            : action === 'chapters' ? { items:[{ id:'one',name:'第1话',bookId:'one' }], next:-1 }
            : { items:[{ id:'dungeon',name:'迷宫饭',author:'九井谅子' }],next:-1 };
        return route.fulfill({ json:data });
    });
    const series = { id:105206,type:1,series:true,name:'ダンジョン飯',name_cn:'迷宫饭',platform:'漫画',infobox:[{key:'作者',value:'九井諒子'}],
        images:{small:'https://lain.bgm.tv/r/200/pic/cover/l/3b/19/105206_7e2mV.jpg'} };
    const other = { ...series, id:987, series:false, name:'单卷' };
    let state = 'ok';
    let unblock;
    const late = new Promise(resolve => { unblock = resolve; });
    await page.route('**/bangumi/**', async route => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith('/cover')) return route.fulfill({ status:404 });
        requests.push(url);
        if (state === 'error') return route.fulfill({ status:503 });
        if (url.pathname.endsWith('/search')) {
            const items = [{ ...series, type:2,id:888 },other,series];
            if (state === 'ambiguous') items.push({ ...series,id:111 });
            if (state === 'novel') items.push({ ...series,id:765,platform:'小说',name_cn:'别名测试',
                infobox:[{ key:'别名',value:[{ v:'迷宫饭' }] }] });
            return route.fulfill({ json:{ data:state === 'empty' ? [] : items } });
        }
        if (state === 'late') await late;
        return route.fulfill({ json:url.searchParams.get('id') === '987' ? other
            : { ...series,id:Number(url.searchParams.get('id')),summary:'系列简介',rating:{ score:8.5,total:2755 } } });
    });
    await page.goto(origin);
    const online = page.locator('#online-bangumi');
    const local = page.locator('#local-bangumi');
    const open = index => page.locator('#books .book-more').nth(index).click();
    const close = () => page.locator('[data-close="book-actions"]').click();
    const match = card => card.getByText('匹配 Bangumi',{ exact:true }).click();
    await page.locator('#open-catalog').click();
    await page.locator('.feed-card').first().click();
    await page.locator('#catalog-list').getByText('第1话').first().waitFor();
    await online.getByText('系列简介').waitFor();
    assert.match(await page.locator('#work-rating').textContent(), /8.5 分.*2755/);
    assert.equal(await page.locator('#work-original').textContent(),series.name);
    assert.equal(await page.locator('#resume-work').isEnabled(),true);
    assert.equal(await online.getByText('换绑').isVisible(),false);
    await online.locator('summary').click();
    await online.getByText('换绑').click();
    await online.getByText('取消').click();
    await online.getByText('系列简介').waitFor();
    await page.setViewportSize({ width:320,height:760 });
    await page.evaluate(() => {
        document.documentElement.style.fontSize = '125%';
        document.documentElement.dataset.theme = 'black';
        document.querySelector('#catalog-work-title').textContent = '超长漫画书名'.repeat(10);
    });
    assert.ok(await page.locator('#catalog-work').evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.setViewportSize({ width:384,height:832 });
    await page.evaluate(() => {
        document.documentElement.style.fontSize = '';
        document.querySelector('#catalog-work-title').textContent = '迷宫饭';
    });
    assert.equal(await page.locator('#catalog-summary').textContent(),'书源简介');
    await online.getByText('短评').click();
    await online.getByText('长评').click();
    assert.deepEqual(await page.evaluate(() => window.links),[['105206','comments'],['105206','reviews']]);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('paper.bangumi.copycopy:manga:dungeon')).bangumiSubjectId),105206);
    const binding = 'paper.bangumi.copycopy:manga:dungeon';
    for (const scenario of ['ambiguous','error','novel']) {
        await page.locator('[data-screen=library]').click();
        await page.evaluate(key => localStorage.removeItem(key),binding);
        state = scenario;
        await page.locator('#open-catalog').click();
        if (scenario === 'novel') await page.locator('[data-catalog-type=novel]').click();
        await page.locator('.feed-card').first().click();
        await page.locator('#resume-work:enabled').waitFor();
        if (scenario === 'novel') {
            await online.getByText('系列简介').waitFor();
            assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('paper.bangumi.copycopy:novel:dungeon')).bangumiSubjectId),765);
        } else {
            await online.getByText('匹配 Bangumi',{ exact:true }).waitFor();
            assert.equal(await page.evaluate(key => localStorage.getItem(key),binding),null);
        }
    }
    await page.locator('[data-screen=library]').click();
    await open(0);
    state = 'empty';
    await match(local);
    await local.getByText(/没有匹配/).waitFor();
    state = 'error';
    await local.getByText('搜索',{ exact:true }).click();
    await local.getByText(/搜索失败/).waitFor();
    state = 'ok';
    await local.getByText('搜索',{ exact:true }).click();
    await local.getByText('确认绑定',{ exact:true }).first().click();
    await local.getByText('系列简介').waitFor();
    const before = requests.length;
    state = 'error';
    await page.reload();
    await open(0);
    await local.getByText('系列简介').waitFor();
    assert.equal(requests.length,before);
    await close();
    await page.evaluate(() => {
        const key='bgm.subject.105206';
        localStorage.setItem(key,JSON.stringify({ ...JSON.parse(localStorage.getItem(key)),time:1 }));
    });
    await open(0);
    await local.getByText(/更新失败/).waitFor();
    assert.match(await local.textContent(), /系列简介/);
    await close();
    state = 'late';
    await open(0);
    await local.getByText(/正在更新/).waitFor();
    await close();
    await open(1);
    unblock();
    await match(local);
    await local.getByText('确认绑定',{ exact:true }).last().click();
    await local.getByText('暂无评分').waitFor();
    assert.match(await local.textContent(),/暂无简介/);
    assert.doesNotMatch(await local.textContent(),/系列简介/);
    state = 'ok';
    await local.getByText('换绑').click();
    await local.getByText('确认绑定',{ exact:true }).first().click();
    await local.getByText('系列简介').waitFor();
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('PASS Bangumi online/local matching, series, explicit binding, empty/error, stale, races, rebind and links');
}
