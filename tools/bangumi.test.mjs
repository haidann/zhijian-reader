import assert from 'node:assert/strict';

export async function checkBangumi(browser, origin) {
    const page = await browser.newPage({ viewport:{ width:384,height:832 }, isMobile:true,hasTouch:true });
    page.setDefaultTimeout(5000);
    const errors = [], requests = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(() => {
        if (!localStorage.getItem('paper.bangumi.local:old'))
            localStorage.setItem('paper.bangumi.local:old', JSON.stringify({ bangumiSubjectId:987 }));
        window.PaperAndroid = {
            books:() => JSON.stringify(['A','B','old'].map(id => ({
                id, name:id === 'old' ? '旧版手动选择.cbz' : '[Kmoe][迷宮飯]卷01.cbz', format:'cbz',
            }))),
            catalogTasks:() => '[]', queueCatalog:() => true,
            restoreState:key => localStorage.getItem(key),
            storeState:(key,value) => { localStorage.setItem(key,value); return true; },
        };
    });
    await page.route('**/catalog/**', route => {
        const action = new URL(route.request().url()).pathname.split('/').at(-1);
        const data = action === 'detail' ? { name:'迷宫饭',summary:'书源简介', groups:[{ id:'main', name:'正篇' }] }
            : action === 'chapters' ? { items:[{ id:'one',name:'第1话',bookId:'one' }], next:-1 }
            : { items:[{ id:'dungeon',name:'迷宫…',author:'九井谅子' }],next:-1 };
        return route.fulfill({ json:data });
    });
    const series = { id:105206,type:1,series:true,name:'ダンジョン飯',name_cn:'迷宫饭',platform:'漫画',infobox:[{key:'作者',value:'九井諒子'}],
        images:{small:'https://lain.bgm.tv/r/200/pic/cover/l/3b/19/105206_7e2mV.jpg'} };
    const other = { type:1,id:987,series:false,name:'单卷' };
    let state = 'ok';
    let feedback = 'failed';
    let releaseMatch;
    const pendingMatch = new Promise(resolve => { releaseMatch = resolve; });
    let started;
    const searching = new Promise(resolve => { started = resolve; });
    let unblock;
    const late = new Promise(resolve => { unblock = resolve; });
    await page.route('**/bangumi/**', async route => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith('/cover')) return route.fulfill({ status:404 });
        if (/\/(subjects|persons|characters)$/.test(url.pathname)) return route.fulfill({json:{data:[]}});
        if (url.pathname.endsWith('/comments')) {
            if (feedback === 'failed') return route.fulfill({status:503});
            return route.fulfill({json:{data:feedback === 'empty' ? [] : [
                { id:1,comment:'测试短评 <b>文本</b>',user:{nickname:'示例读者'},rate:8,updatedAt:1700000000 },
            ],total:1}});
        }
        if (url.pathname.endsWith('/reviews')) return route.fulfill({json:{data:[
            { user:{nickname:'示例作者'},entry:{id:123,title:'测试长评',summary:'测试摘要',public:true} },
            { entry:{id:222,title:'隐藏内容',public:false} },
        ],total:2}});
        if (url.pathname.endsWith('/blog')) return route.fulfill({json:{id:123,public:true,content:'测试正文'}});
        requests.push(url);
        if (state === 'error') return route.fulfill({ status:503 });
        if (url.pathname.endsWith('/search')) {
            if (state === 'late-search') { started(); await late; }
            if (state === 'unrelated') return route.fulfill({json:{data:[other]}});
            if (state === 'delayed') await pendingMatch;
            const items = [{ ...series, type:2,id:888 },other,{ ...series,id:985,series:false },series];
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
    const saved = key => page.evaluate(k => JSON.parse(localStorage.getItem('paper.bangumi.' + k)), key);
    assert.equal(requests.length,0);
    await page.locator('#open-catalog').click();
    await page.locator('.feed-card').first().click();
    await page.locator('#catalog-list').getByText('第1话').first().waitFor();
    await online.getByText('系列简介').waitFor();
    assert.match(await page.locator('#work-rating').textContent(), /8.5.*2755/);
    assert.match(await online.locator('.book-facts').textContent(), /ダンジョン飯/);
    assert.equal(await page.locator('#resume-work').isEnabled(),true);
    assert.equal(requests[0].searchParams.get('title'),'迷宫饭');
    assert.equal(await online.locator('.bgm-title').textContent(),'迷宫饭');
    assert.match(await online.textContent(), /自动匹配.*105206/);
    assert.equal(await online.getByText('修改匹配').isVisible(),true);
    await page.locator('#work-options').click();
    await online.locator('.bgm-row').first().waitFor();
    assert.equal(await online.locator('.bgm-row').count(),3);
    assert.match(await online.locator('.bgm-row').first().textContent(),/ダンジョン飯.*漫画.*系列.*当前匹配/);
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
    const tabs = page.locator('#catalog-work .book-tabs');
    await tabs.getByText('评价').click();
    await page.getByText('Bangumi 加载失败').waitFor();
    assert.ok(await page.locator('#resume-work').isEnabled());
    feedback = 'ready';
    await page.locator('.review-state button').click();
    await page.getByText('测试短评 <b>文本</b>').waitFor();
    assert.equal(await page.locator('.review-copy b').count(),0);
    await tabs.getByText('讨论').click();
    await page.getByText('展开长评').click();
    await page.getByText('测试正文').waitFor();
    assert.equal(await page.getByText('隐藏内容').count(),0);
    await tabs.getByText('详情').click();
    await page.locator('#work-index').click();
    assert.equal(await page.locator('#quick-chapters button').count(),1);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('paper.bangumi.copycopy:manga:dungeon')).bangumiSubjectId),105206);
    const binding = 'paper.bangumi.copycopy:manga:dungeon';
    for (const scenario of ['ambiguous','error','delayed','novel']) {
        await page.locator('[data-screen=library]').click();
        await page.evaluate(key => localStorage.removeItem(key),binding);
        state = scenario;
        await page.locator('#open-catalog').click();
        if (scenario === 'novel') await page.locator('[data-catalog-type=novel]').click();
        await page.locator('.feed-card').first().click();
        await page.locator('#resume-work:enabled').waitFor();
        if (scenario === 'delayed') {
            await tabs.getByText('评价').click();
            await page.locator('.review-state').getByText('正在匹配 Bangumi 书籍…').waitFor();
            releaseMatch();
            await page.getByText('测试短评 <b>文本</b>').waitFor();
            assert.equal(await tabs.getByText('评价').getAttribute('aria-pressed'),'true');
        } else if (scenario === 'novel') {
            await online.getByText('系列简介').waitFor();
            feedback = 'empty';
            await tabs.getByText('评价').click();
            await page.getByText('暂无公开评价').waitFor();
            await tabs.getByText('详情').click();
            assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('paper.bangumi.copycopy:novel:dungeon')).bangumiSubjectId),765);
        } else {
            if (scenario === 'ambiguous') {
                await online.getByText('系列简介').waitFor();
                assert.equal((await saved('copycopy:manga:dungeon')).bangumiSubjectId,105206);
                continue;
            }
            await online.getByText(/匹配失败/).waitFor();
            assert.equal(await page.evaluate(key => localStorage.getItem(key),binding),null);
        }
    }
    await page.locator('[data-screen=library]').click();
    state = 'ok';
    await open(0);
    await local.getByText('系列简介').waitFor();
    assert.equal(requests.at(-1).searchParams.get('title'),'迷宫饭');
    assert.equal((await saved('local:A')).bangumiSubjectId,105206);
    feedback = 'ready';
    await local.getByText('评价',{exact:true}).click();
    await local.getByText('测试短评 <b>文本</b>').waitFor();
    await local.getByText('详情',{exact:true}).click();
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
    for (const issue of ['empty','unrelated','error']) {
        state = issue;
        await open(1);
        await local.getByText(issue === 'error' ? /匹配失败/ : /未匹配到，暂无数据/).waitFor();
        assert.equal(await saved('local:B'),null);
        assert.equal(await local.locator('.bgm-title').count(),0);
        assert.equal(await local.getByText('手动匹配').isVisible(),true);
        await close();
    }

    state = 'late-search';
    await open(1);
    await searching;
    await close();
    state = 'ok';
    await open(2);
    await local.getByText('暂无评分').waitFor();
    unblock();
    assert.match(await local.textContent(),/已匹配.*987.*暂无简介/);
    assert.equal(requests.at(-1).searchParams.get('id'),'987');
    assert.equal(await saved('local:B'),null);
    await close();

    await open(0);
    await local.getByText('修改匹配').click();
    await local.getByLabel('匹配书名').fill('单卷');
    await local.getByText('搜索',{ exact:true }).click();
    await local.locator('.bgm-row').filter({ hasText:'单卷' }).getByText('确认绑定').click();
    await local.getByText('暂无评分').waitFor();
    assert.equal((await saved('local:A')).automatic,false);
    const after = requests.length;
    await page.reload();
    await open(0);
    await local.getByText('暂无简介').waitFor();
    assert.equal(await local.locator('.bgm-title').textContent(),'单卷');
    assert.equal(requests.length,after);
    assert.equal((await saved('copycopy:novel:dungeon')).bangumiSubjectId,765);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('PASS automatic online/local ranking, ambiguous titles, legacy binding, edit, empty/error, stale, fast switches and inline reviews');
}
