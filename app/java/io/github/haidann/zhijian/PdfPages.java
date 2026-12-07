package io.github.haidann.zhijian;

import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.os.ParcelFileDescriptor;
import android.util.LruCache;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

final class PdfPages {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final LruCache<String, byte[]> cache = new LruCache<String, byte[]>(8 * 1024 * 1024) {
        @Override protected int sizeOf(String key, byte[] value) { return value.length; }
    };
    private volatile int generation;
    // Renderer and its file are confined to the worker thread.
    private PdfRenderer renderer;
    private File source;
    private int rendererGeneration;

    int count(File file) throws IOException {
        int request = generation;
        return await(worker.submit(() -> renderer(file, request).getPageCount()));
    }

    InputStream page(File file, int index) {
        String key = file.getAbsolutePath() + '#' + index;
        byte[] cached = cache.get(key);
        if (cached != null) return new ByteArrayInputStream(cached);
        int request = generation;
        Future<byte[]> result = worker.submit(() -> render(file, index, key, request));
        return new InputStream() {
            private ByteArrayInputStream image;
            private volatile boolean closed;

            private ByteArrayInputStream image() throws IOException {
                if (closed) throw new IOException("PDF request closed");
                if (image == null) image = new ByteArrayInputStream(await(result));
                return image;
            }

            @Override public int read() throws IOException { return image().read(); }
            @Override public int read(byte[] buffer, int offset, int length) throws IOException {
                return image().read(buffer, offset, length);
            }
            @Override public void close() {
                closed = true;
                result.cancel(false);
            }
        };
    }

    private <T> T await(Future<T> result) throws IOException {
        try {
            return result.get(20, TimeUnit.SECONDS);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new IOException("Interrupted PDF request", error);
        } catch (ExecutionException | TimeoutException | CancellationException error) {
            throw new IOException("Could not render PDF", error);
        } finally {
            if (!result.isDone()) result.cancel(false);
        }
    }

    private PdfRenderer renderer(File file, int request) throws IOException {
        if (generation != request) throw new IOException("PDF request superseded");
        if (renderer != null && file.equals(source) && request == rendererGeneration) return renderer;
        closeRenderer();
        ParcelFileDescriptor descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
        try {
            renderer = new PdfRenderer(descriptor);
        } catch (IOException | RuntimeException error) {
            descriptor.close();
            throw error;
        }
        source = file;
        rendererGeneration = request;
        return renderer;
    }

    private byte[] render(File file, int index, String key, int request) throws IOException {
        PdfRenderer current = renderer(file, request);
        if (index < 0 || index >= current.getPageCount()) throw new IOException("Unknown PDF page");
        byte[] cached = cache.get(key);
        if (cached != null) return cached;
        try (PdfRenderer.Page page = current.openPage(index)) {
            float scale = Math.min(3f, 1920f / Math.max(page.getWidth(), page.getHeight()));
            int width = Math.max(1, Math.round(page.getWidth() * scale));
            int height = Math.max(1, Math.round(page.getHeight() * scale));
            Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
            try {
                bitmap.eraseColor(Color.WHITE);
                page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 92, output)) throw new IOException("Could not encode PDF page");
                byte[] bytes = output.toByteArray();
                synchronized (cache) {
                    if (generation != request) throw new IOException("PDF request superseded");
                    cache.put(key, bytes);
                }
                return bytes;
            } finally {
                bitmap.recycle();
            }
        }
    }

    private void closeRenderer() {
        if (renderer == null) return;
        renderer.close();
        renderer = null;
        source = null;
    }

    void release() {
        final int released;
        synchronized (cache) {
            released = ++generation;
            cache.evictAll();
        }
        worker.execute(() -> {
            if (rendererGeneration < released) closeRenderer();
        });
    }

    void close() {
        release();
        worker.shutdown();
    }
}
