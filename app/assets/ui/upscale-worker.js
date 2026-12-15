import ImageUpscaler from './vendor/anime4k/upscaler/image.mjs';
import UpscaleCNN from './vendor/anime4k/glsl/Upscale/Anime4K_Upscale_CNN_x2_S.mjs';

// One serial queue per model. Keep compiled shaders between adjacent pages.
let upscaler;
let canvas;
self.onmessage = async event => {
    let bitmap;
    const received = performance.now();
    try {
        const { source, resized } = event.data;
        bitmap = resized ? await createImageBitmap(source, {
            resizeWidth:resized.width, resizeHeight:resized.height, resizeQuality:'high',
        }) : await createImageBitmap(source ?? event.data);
        if (bitmap.width * bitmap.height > 2400000 || bitmap.width > 2048 || bitmap.height > 2048)
            throw new Error('Image exceeds the GPU processing limit');
        const decoded = performance.now();
        if (!upscaler) {
            canvas = new OffscreenCanvas(1, 1);
            upscaler = new ImageUpscaler([UpscaleCNN]);
            upscaler.attachSource(bitmap, canvas);
        } else {
            upscaler.source = bitmap;
            if (canvas.width !== bitmap.width * 2 || canvas.height !== bitmap.height * 2)
                upscaler.adjustCanvasSize();
        }
        const gl = upscaler.gl;
        if (!gl || !upscaler.supported || gl.isContextLost() || canvas.width !== bitmap.width * 2
                || canvas.height !== bitmap.height * 2 || gl.drawingBufferWidth !== canvas.width
                || gl.drawingBufferHeight !== canvas.height) throw new Error('GPU unavailable');
        const ready = performance.now();
        upscaler.upscale();
        // Read a single pixel to wait for submitted GPU work before timing PNG encoding.
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw new Error('GPU unavailable');
        const drawn = performance.now();
        const image = await canvas.convertToBlob({ type:'image/png' });
        if (!image.size || gl.isContextLost()) throw new Error('Empty GPU output');
        self.postMessage({ image, timings:{
            received:performance.timeOrigin + received, decode:decoded - received, setup:ready - decoded,
            inference:drawn - ready, encode:performance.now() - drawn,
        } });
    } catch (error) {
        self.postMessage({ error:String(error) });
    } finally {
        if (upscaler) upscaler.source = null;
        bitmap?.close();
    }
};
