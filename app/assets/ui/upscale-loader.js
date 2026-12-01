const modules = [
    './vendor/anime4k/utils/index.mjs',
    './vendor/anime4k/glsl/shader.mjs',
    './vendor/anime4k/glsl/passthrough.mjs',
    './vendor/anime4k/glsl/Upscale/Anime4K_Upscale_CNN_x2_S.mjs',
    './vendor/anime4k/upscaler/image.mjs',
    './upscale-worker.js',
];
let sourcePromise;

export async function createUpscaleWorker() {
    if (!sourcePromise) sourcePromise = Promise.all(modules.map(async path => {
        const response = await fetch(path);
        if (!response.ok) throw new Error('Cannot load enhancement module');
        return (await response.text()).replace(/^import .*;\s*$/gm, '').replace(/^export \{.*\};\s*$/gm, '');
    })).then(parts => parts.slice(0, -1).join('\n') +
        '\nconst UpscaleCNN = Anime4K_Upscale_CNN_x2_S;\n' + parts[parts.length - 1]);
    const source = await sourcePromise;
    const url = URL.createObjectURL(new Blob([source], { type:'text/javascript' }));
    try {
        return { worker:new Worker(url), url };
    } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
    }
}
