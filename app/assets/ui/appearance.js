const presets = {
    ocean:'#375abc',
    iris:'#7652bc',
    pine:'#24765d',
    clay:'#ad4e47',
};

export const defaultColor = presets.ocean;
export const validColor = input => /^#[0-9a-f]{6}$/i.test(input);

function rgb(color) {
    return [1, 3, 5].map(index => Number.parseInt(color.slice(index, index + 2), 16));
}

function luminance(channels) {
    const [r, g, b] = channels.map(value => {
        const normalized = value / 255;
        return normalized <= .04045 ? normalized / 12.92 : ((normalized + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
}

const ratio = (left, right) => (Math.max(left, right) + .05) / (Math.min(left, right) + .05);
const hex = channels => '#' + channels.map(value => Math.round(value).toString(16).padStart(2, '0')).join('');

export function appearance(settings, reading) {
    const root = document.documentElement;
    const theme = ['day','paper','night','black'].includes(settings.theme) ? settings.theme : 'day';
    root.dataset.theme = theme;
    const seed = settings.palette === 'custom' && validColor(settings.customColor)
        ? settings.customColor : presets[settings.palette] || defaultColor;
    const palette = getComputedStyle(root);
    const surfaces = ['--shell','--paper','--card'].map(name => palette.getPropertyValue(name).trim());
    const targets = surfaces.map(color => luminance(rgb(color)));
    const seedChannels = rgb(seed);
    const dark = palette.colorScheme === 'dark';
    const toward = dark ? 255 : 0;
    let accessible = seedChannels;
    for (let step = 0; step <= 20; step++) {
        accessible = seedChannels.map(value => Math.round(value + (toward - value) * step / 20));
        if (targets.every(background => ratio(background, luminance(accessible)) >= 4.5)) break;
    }
    const accentLuminance = luminance(accessible);
    root.style.setProperty('--green', hex(accessible));
    root.style.setProperty('--green-ink', ratio(accentLuminance, 0) >= ratio(accentLuminance, 1) ? '#000000' : '#ffffff');
    return { background:reading ? surfaces[1] : surfaces[0], dark };
}
