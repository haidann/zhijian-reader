function modules(model) {
    return [
        './vendor/anime4k/utils/index.mjs',
        './vendor/anime4k/glsl/shader.mjs',
        './vendor/anime4k/glsl/passthrough.mjs',
        './vendor/anime4k/glsl/Upscale/Anime4K_Upscale_CNN_x2_' + model + '.mjs',
        './vendor/anime4k/upscaler/image.mjs',
        './upscale-worker.js',
    ];
}
const sources = new Map();

export async function createUpscaleWorker(model = 'S') {
    if (!['S','M'].includes(model)) throw Error('Unknown enhancement model');
    if (!sources.has(model)) sources.set(model, Promise.all(modules(model).map(async path => {
        const response = await fetch(path);
        if (!response.ok) throw new Error('Cannot load enhancement module');
        return (await response.text()).replace(/^import .*;\s*$/gm, '').replace(/^export \{.*\};\s*$/gm, '');
    })).then(parts => parts.slice(0, -1).join('\n') +
        '\nconst UpscaleCNN = Anime4K_Upscale_CNN_x2_' + model + ';\n' + parts[parts.length - 1])
        .catch(error => { sources.delete(model); throw error; }));
    const source = await sources.get(model);
    const url = URL.createObjectURL(new Blob([source], { type:'text/javascript' }));
    try {
        return { worker:new Worker(url), url };
    } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
    }
}
