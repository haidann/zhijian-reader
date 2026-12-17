// Loaded only when searching. Use the bundled dictionary for traditional titles,
// but leave kana-containing Japanese search terms in their original spelling.
import { Converter } from './vendor/opencc.js';
import { fields } from './book-details.js';

const simplified = Converter({ from:'t', to:'cn' });
const volume = /[\s._·—-]*(?:第?\s*[0-9一二三四五六七八九十百]+\s*[卷巻冊册話话章集]|(?:卷|巻|vol(?:ume)?\.?|ch(?:apter)?\.?)\s*\d+|\(\d{1,3}\)|\[\d{1,3}\])\s*$/i;

export function searchTitle(raw) {
    const text = String(raw || '').slice(0,512).normalize('NFKC').trim();
    const cleaned = text.replace(/(?:\s*[\[【](?:完结|完結|全彩|高清|電子版|电子版|汉化|漢化|简体|繁體|繁体|全\d+卷)[\]】])+$/i, '')
        .replace(volume, '').replace(/[\s._-]+0\d{1,2}$/, '').trim()
        .replace(/^(?:\[[^\]]+\]|【[^】]+】)\s*(?=[^\s])/, '')
        .replace(/^(?:《(.+)》|\[(.+)\]|【(.+)】)$/, '$1$2$3').trim() || text;
    return (/[\u3040-\u30ff]/.test(cleaned) ? cleaned : simplified(cleaned)).slice(0,250);
}

function normalize(name) {
    return simplified(searchTitle(name)).toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
}

// Normalized edit similarity. A short name must match exactly; a single
// different character can refer to an entirely unrelated book.
function similarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (String(a.match(/\d+/g)) !== String(b.match(/\d+/g))) return 0;
    const length = Math.max(a.length, b.length);
    if (length < 5 || Math.min(a.length,b.length) < .8 * length) return 0;
    const costs = Array.from({length:b.length + 1}, (_,i) => i);
    for (let i = 1; i <= a.length; i++) {
        let previous = costs[0];
        costs[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const old = costs[j];
            costs[j] = Math.min(old + 1, costs[j-1] + 1, previous + Number(a[i-1] !== b[j-1]));
            previous = old;
        }
    }
    return 1 - costs[b.length] / length;
}

export function rankBooks(keyword, items, type, author) {
    const query = normalize(keyword);
    const by = normalize(author);
    return items.map(item => {
        const names = [item.name_cn, item.name, ...fields(item,'别名')];
        const score = Math.max(...names.map(name => similarity(query, normalize(name))));
        const platform = type === 'manga' ? /漫画/.test(item.platform) : type === 'novel' && /小说/.test(item.platform);
        const sameAuthor = by && fields(item,'作者').some(value => normalize(value) === by);
        return { item, score, preference:(platform ? 4 : 0) + (sameAuthor ? 2 : 0) + (item.series ? 1 : 0) };
    }).sort((a,b) => b.score - a.score || b.preference - a.preference);
}
