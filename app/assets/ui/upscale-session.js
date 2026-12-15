import { createUpscaleWorker } from './upscale-loader.js';

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_PAGES = 3;

// Per open book. Only compressed PNGs survive page turns. No decoded bitmaps or
// object URLs are retained here. The reader serializes the visible pages of a spread.
export class UpscaleSession {
    recent = new Map();
    bytes = 0;

    forgetWorker() {
        clearTimeout(this.idle);
        if (!this.slot) return;
        const { worker } = this.slot;
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        worker.terminate();
        URL.revokeObjectURL(this.slot.url);
        this.slot = null;
    }

    clear() {
        this.forgetWorker();
        this.recent.clear();
        this.bytes = 0;
    }

    remember(key, image) {
        if (image.size > MAX_BYTES) return;
        while (this.recent.size >= MAX_PAGES || this.bytes + image.size > MAX_BYTES) {
            const oldest = this.recent.keys().next().value;
            this.bytes -= this.recent.get(oldest).size;
            this.recent.delete(oldest);
        }
        this.recent.set(key, image);
        this.bytes += image.size;
    }

    async run(key, model, url, resized, signal) {
        const hit = this.recent.get(key);
        if (hit) {
            this.recent.delete(key);
            this.recent.set(key, hit);
            return { image:hit, timings:{ cached:true } };
        }
        const response = await fetch(url, { signal });
        if (!response.ok) throw Error('Missing page');
        const source = await response.blob();
        if (signal.aborted) throw signal.reason;
        const start = performance.now();
        if (this.slot?.model !== model) {
            this.forgetWorker();
            const slot = await createUpscaleWorker(model);
            if (signal.aborted) {
                slot.worker.terminate();
                URL.revokeObjectURL(slot.url);
                throw signal.reason;
            }
            this.slot = { ...slot, model };
        }
        clearTimeout(this.idle);
        const { worker } = this.slot;
        return new Promise((resolve, reject) => {
            const fail = () => {
                signal.removeEventListener('abort', fail);
                if (worker === this.slot?.worker) this.forgetWorker();
                reject(Error('GPU unavailable'));
            };
            signal.addEventListener('abort', fail, { once:true });
            worker.onerror = worker.onmessageerror = fail;
            worker.onmessage = ({ data }) => {
                if (signal.aborted || worker !== this.slot?.worker) return;
                signal.removeEventListener('abort', fail);
                if (!data.image) return fail();
                worker.onmessage = worker.onerror = worker.onmessageerror = null;
                this.idle = setTimeout(() => this.forgetWorker(), 12000);
                this.remember(key, data.image);
                const { received, ...timings } = data.timings;
                timings.startup = Math.max(0, received - performance.timeOrigin - start);
                resolve({ image:data.image, timings });
            };
            try { worker.postMessage({ source, resized }); }
            catch { fail(); }
        });
    }
}
