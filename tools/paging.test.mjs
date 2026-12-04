/**
 * 直排分页几何的回归测试（纯 Node，不需要浏览器）。
 *   node tools/paging.test.mjs
 *
 * 断言的是真正跑在阅读器里的同一份 paging.js，而不是另写一遍公式。
 */
import assert from 'node:assert/strict';
import { pageMetrics, pickPitch, coverWidths, snapOffset, pageTarget } from '../app/assets/ui/paging.js';

const EPS = 0.01;
let checks = 0;

/** 造一段直排列：pitch 为正常列距，可在任意位置插入一张 width 宽的插图。 */
function makeColumns({ cols, pitch, padStart, glyph, imageAt = null, imageWidth = 0 }) {
    const lead = (pitch - glyph) / 2;
    const columns = [];
    let extra = 0;
    for (let index = 0; index < cols; index++) {
        if (imageAt !== null && index === imageAt) extra += imageWidth;
        const start = padStart + lead + index * pitch + extra;
        columns.push({ start, end:start + glyph });
    }
    return columns;
}

function walk({ width, padStart, glyph, pitch, columns }, label) {
    const { lead, perPage, stride } = pageMetrics({ width, padStart, glyph, pitch });
    const extent = Math.max(0, columns.at(-1).end + padStart - width);
    let offset = 0;
    let pages = 0;
    let previous = -1;
    const limit = glyph * 1.4;
    while (pages < 2000) {
        const cover = coverWidths(columns, offset, width, limit);
        assert.ok(cover.left >= 0 && cover.left <= limit, `${label}: 左遮罩越界 ${cover.left}`);
        assert.ok(cover.right >= 0 && cover.right <= limit, `${label}: 右遮罩越界 ${cover.right}`);
        for (const column of columns) {
            const x0 = width - (column.end - offset);      // 字身左缘（屏幕坐标）
            const x1 = width - (column.start - offset);    // 字身右缘
            if (x0 < -EPS && x1 > EPS) {
                assert.ok(x1 <= cover.left + EPS, `${label}@${offset.toFixed(1)}: 左边缘露出 ${x1.toFixed(1)}px，只遮了 ${cover.left.toFixed(1)}px`);
                checks++;
            }
            if (x0 < width - EPS && x1 > width + EPS) {
                assert.ok(x0 >= width - cover.right - EPS, `${label}@${offset.toFixed(1)}: 右边缘露出 ${(width - x0).toFixed(1)}px，只遮了 ${cover.right.toFixed(1)}px`);
                checks++;
            }
        }
        assert.ok(offset > previous || pages === 0, `${label}: 第 ${pages} 页没有前进 (${previous} → ${offset})`);
        previous = offset;
        pages++;
        if (offset >= extent - 0.5) break;
        const next = pageTarget(offset, 1, extent, stride, width);
        assert.ok(next > offset - EPS, `${label}: 下一页目标没有前进`);
        offset = next;
    }
    assert.ok(Math.abs(offset - extent) < 0.5, `${label}: 末页应停在章末 ${extent}，实际 ${offset}`);
    return pages;
}

// 1. 常见排版：字号 × 行距 × 屏宽
for (const font of [15, 17, 21, 24, 34]) {
    for (const leading of [1.4, 1.6, 1.8, 2.1, 2.4]) {
        for (const width of [360, 412, 432, 1440]) {
            const padStart = width > 800 ? 60 : 20;
            const pitch = font * leading;
            const columns = makeColumns({ cols:90, pitch, padStart, glyph:font });
            walk({ width, padStart, glyph:font, pitch, columns }, `${font}px/${leading}/${width}w`);
        }
    }
}

// 2. 插图把栅格顶歪之后，遮罩仍要盖住被切的字
for (const imageWidth of [37, 120, 200, 333]) {
    const pitch = 37.8;
    const columns = makeColumns({ cols:80, pitch, padStart:20, glyph:21, imageAt:7, imageWidth });
    walk({ width:412, padStart:20, glyph:21, pitch, columns }, `插图 ${imageWidth}px`);
}

// 3. 列距选择：标题更小的 line-height、段距、插图都不能把正文列距带偏
{
    const lineHeight = 37.8;
    const starts = [20, 20 + 37.8, 20 + 37.8 * 2, 20 + 37.8 * 2 + 32.2, 20 + 37.8 * 3 + 32.2,
        20 + 37.8 * 4 + 32.2 + 200, 20 + 37.8 * 5 + 32.2 + 200, 20 + 37.8 * 6 + 32.2 + 200];
    assert.ok(Math.abs(pickPitch(starts, lineHeight) - 37.8) < 0.6, '列距被标题/插图带偏');
    assert.equal(pickPitch([0, 37.8], lineHeight), lineHeight, '样本不足时应回落到 line-height');
}

// 4. 吸附与末尾：靠近章末要能停在真正的末尾，而不是永远差半页
{
    const extent = 4164;
    const stride = 378;
    assert.equal(snapOffset(4162, extent, stride), extent, '比栅格更靠近章末时应停在章末');
    assert.equal(snapOffset(extent, extent, stride), extent, '拖到底就是章末');
    assert.equal(snapOffset(4160, extent, stride), 4158, '仍更靠近栅格时不要硬拉到章末');
    assert.equal(snapOffset(1000, extent, stride), 1134, '中间位置吸附到最近页');
    assert.equal(snapOffset(0, extent, stride), 0);
    assert.equal(pageTarget(extent, 1, extent, stride, 412), extent, '末页再翻不应越界');
    assert.equal(pageTarget(0, -1, extent, stride, 412), 0, '首页往前不应越界');
}

// 5. 退化情形：章长短于一页、没有可用列距
{
    const columns = makeColumns({ cols:2, pitch:37.8, padStart:20, glyph:21 });
    const { perPage } = pageMetrics({ width:412, padStart:20, glyph:21, pitch:37.8 });
    assert.ok(perPage >= 1);
    assert.equal(pageTarget(0, 1, 0, 0, 412), 0, '退化时不应越界');
    assert.equal(snapOffset(50, 0, 0), 0, '宽度为零时应回到起点');
    assert.equal(coverWidths(columns, 0, 412, 30).left, 0, '没有跨界的列就不该遮');
}

console.log(`PASS 直排分页几何：${checks} 处边界字形均在遮罩内，所有页面都有推进并停在章末`);
