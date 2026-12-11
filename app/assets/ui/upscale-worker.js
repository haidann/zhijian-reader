import ImageUpscaler from './vendor/anime4k/upscaler/image.mjs';
import UpscaleCNN from './vendor/anime4k/glsl/Upscale/Anime4K_Upscale_CNN_x2_S.mjs';

self.onmessage = async event => {
    let bitmap;
    let upscaler;
    try {
        const { source, resized } = event.data;
        bitmap = resized ? await createImageBitmap(source, {
            resizeWidth:resized.width, resizeHeight:resized.height, resizeQuality:'high',
        }) : await createImageBitmap(source ?? event.data);
        if (bitmap.width * bitmap.height > 2400000 || bitmap.width > 2048 || bitmap.height > 2048)
            throw new Error('Image exceeds the GPU processing limit');
        const canvas = new OffscreenCanvas(1, 1);
        upscaler = new ImageUpscaler([UpscaleCNN]);
        upscaler.attachSource(bitmap, canvas);
        if (!upscaler.gl || canvas.width !== bitmap.width * 2) throw new Error('GPU unavailable');
        upscaler.upscale();
        upscaler.gl.finish();
        const image = await canvas.convertToBlob({ type:'image/png' });
        if (!image.size) throw new Error('Empty GPU output');
        self.postMessage({ image });
    } catch (error) {
        self.postMessage({ error:String(error) });
    } finally {
        upscaler?.detachSource();
        bitmap?.close();
    }
};
