/**
 * 直排（vertical-rl）分页的纯几何计算。
 * 不碰 DOM，读写都在 reader.js 里完成，这样可以直接在 Node 里跑 tools/paging.test.mjs。
 *
 * 坐标系统：offset 表示"从正文右边缘往左读了多少像素"，
 * 一列写作 { start, end }，start 是字身右缘、end 是字身左缘，两者都随 offset 增大而增大。
 */

export const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/**
 * 一页放几列、页长多少。
 * 列数由「字身能否完整落在屏内」决定，不能由「屏宽减内边距」推出：
 * 内边距属于可滚动内容，扣掉它会让每页少排一列，于是每页都重复一列。
 */
export function pageMetrics({ width, padStart, glyph, pitch }) {
    const lead = Math.max(0, (pitch - glyph) / 2);
    const fits = (width - padStart - lead - glyph) / pitch;
    const perPage = Math.max(1, Math.floor(fits) + 1);
    return { lead, perPage, stride: perPage * pitch };
}

/**
 * 从实测列位置里挑正文列距。
 * 标题（更小的 line-height）、插图（成百像素的空白）、段距（+0.8em）都会制造别的间距，
 * 所以取「出现过不止一次、且最接近 line-height」的那个值，而不是最小间距。
 */
export function pickPitch(starts, lineHeight) {
    const buckets = new Map();
    for (let index = 1; index < starts.length; index++) {
        const gap = Math.round((starts[index] - starts[index - 1]) * 2) / 2;
        if (gap > 2) buckets.set(gap, (buckets.get(gap) || 0) + 1);
    }
    let pitch = lineHeight;
    let closest = Infinity;
    for (const [gap, count] of buckets) {
        const delta = Math.abs(gap - lineHeight);
        if (count > 1 && delta < closest && delta < lineHeight * .3) {
            closest = delta;
            pitch = gap;
        }
    }
    return pitch;
}

/**
 * 当前页左右两侧各有多少像素是被屏幕切开、需要遮住的字。
 * 返回的宽度只会覆盖"被切掉的那一小截"，不按固定值硬遮，
 * 所以即使插图打乱了对齐（页界落在列中间），也不会露出半截字形。
 */
export function coverWidths(columns, offset, width, limit) {
    const end = offset + width;
    let index = 0;
    while (index < columns.length && columns[index].end <= offset) index++;
    let left = 0;
    let right = 0;
    const first = columns[index];
    if (first && first.start < offset) right = first.end - offset;
    for (let cursor = index; cursor < columns.length && columns[cursor].start < end; cursor++) {
        const column = columns[cursor];
        if (column.end > end) left = end - column.start;
    }
    return { left:clamp(left, 0, limit), right:clamp(right, 0, limit) };
}

/** 把偏移吸附到整列页边界；靠近章末时允许停在真正的末尾（章末通常不落在栅格上）。 */
export function snapOffset(offset, extent, stride) {
    if (!stride) return clamp(offset, 0, extent);
    const snapped = clamp(Math.round(offset / stride) * stride, 0, extent);
    return Math.abs(extent - offset) < Math.abs(snapped - offset) ? extent : snapped;
}

/** 下一页 / 上一页的目标偏移。 */
export function pageTarget(offset, direction, extent, stride, width) {
    if (!stride) return clamp(offset + direction * width * .92, 0, extent);
    const page = direction > 0
        ? Math.floor(offset / stride + .02) + 1
        : Math.ceil(offset / stride - .02) - 1;
    return clamp(page * stride, 0, extent);
}
