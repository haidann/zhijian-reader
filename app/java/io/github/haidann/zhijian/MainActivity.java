package io.github.haidann.zhijian;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/ui/index.html";
    private static final int FILES = 11;
    private static final int FOLDER = 12;
    private static final String RESTORE_VIEW = "pendingView";
    private final ExecutorService imports = Executors.newSingleThreadExecutor();
    private final CopyCatalog catalog = new CopyCatalog();
    private CatalogDownloads downloads;
    private final PdfPages pdfPages = new PdfPages();
    private volatile WebView web;
    private FrameLayout surface;
    private Library library;
    private SharedPreferences readingState;
    private ReadingLocations readingLocations;
    private boolean readerReady;
    private boolean reading;
    private boolean comicInput;
    private boolean immersive;
    private boolean volumeFlip;
    private boolean darkTheme;
    private Intent pendingView;
    private Intent activeView;
    private ImportBatch importBatch;
    private int nextBatchId;

    private static final class ImportBatch {
        final int id;
        final WebView target;
        final List<Uri> files;
        final boolean folder;
        int next;
        boolean awaitingValidation;
        volatile boolean cancelled;

        ImportBatch(int id, WebView target, List<Uri> files, boolean folder) {
            this.id = id;
            this.target = target;
            this.files = files;
            this.folder = folder;
        }
    }

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        library = new Library(this);
        catalog.setCacheDirectory(getCacheDir());
        downloads = CatalogDownloads.get(this);
        imports.execute(library::cleanInterruptedWrites);
        readingState = getSharedPreferences("reading_state", MODE_PRIVATE);
        readingLocations = new ReadingLocations(this);
        surface = new FrameLayout(this);
        surface.setBackgroundColor(Color.rgb(247, 242, 231));
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            surface.setOnApplyWindowInsetsListener((view, insets) -> {
                int safe = WindowInsets.Type.displayCutout() | WindowInsets.Type.ime() | WindowInsets.Type.captionBar();
                if (!showingImmersive()) safe |= WindowInsets.Type.systemBars();
                android.graphics.Insets edges = insets.getInsets(safe);
                if (view.getPaddingLeft() != edges.left || view.getPaddingTop() != edges.top
                        || view.getPaddingRight() != edges.right || view.getPaddingBottom() != edges.bottom) {
                    view.setPadding(edges.left, edges.top, edges.right, edges.bottom);
                }
                return insets;
            });
        }
        setContentView(surface);
        createWebView();
        acceptView(state == null ? getIntent() : state.getParcelable(RESTORE_VIEW));
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
    }

    private void createWebView() {
        WebView view = new WebView(this);
        web = view;
        view.setBackgroundColor(Color.TRANSPARENT);
        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        view.setOnTouchListener(new ComicPinch(view));
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !HOME.equals(request.getUrl().toString());
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return "GET".equals(request.getMethod()) ? localResource(request.getUrl()) : missing();
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                if (view != web) return true;
                readerReady = false;
                abandonImportBatch();
                catalog.reset();
                destroyWebView();
                readerMode(false, false, false, false);
                imports.execute(() -> {
                    library.cancelTransfers();
                    library.cleanInterruptedWrites();
                });
                surface.post(() -> {
                    if (isFinishing() || isDestroyed() || web != null) return;
                    createWebView();
                    Toast.makeText(MainActivity.this, "阅读画面已恢复，可从书架打开并继续阅读。", Toast.LENGTH_LONG).show();
                });
                return true;
            }
        });
        view.addJavascriptInterface(new Bridge(view), "PaperAndroid");
        surface.addView(view, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        view.loadUrl(HOME);
    }

    /** Claim the second pointer before WebView turns a moving first finger into a scroll. */
    private final class ComicPinch implements View.OnTouchListener {
        private final WebView view;
        private boolean claimed;
        private boolean scaling;
        private float initialSpan;
        private float x, y, scale;
        private boolean posted;
        private final Runnable draw = () -> {
            posted = false;
            send("move");
        };

        ComicPinch(WebView view) { this.view = view; }

        private void send(String phase) {
            if (view != web || !reading || !comicInput) return;
            view.evaluateJavascript("window.paperPinch?.('" + phase + "'," + x + "," + y + "," + scale + ")", null);
        }

        private void measure(MotionEvent event) {
            x = (event.getX(0) + event.getX(1)) / (2f * Math.max(1, view.getWidth()));
            y = (event.getY(0) + event.getY(1)) / (2f * Math.max(1, view.getHeight()));
            float span = (float) Math.hypot(event.getX(0) - event.getX(1), event.getY(0) - event.getY(1));
            if (!scaling) initialSpan = Math.max(1f, span);
            scale = span / initialSpan;
        }

        @Override public boolean onTouch(View target, MotionEvent event) {
            int action = event.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN) {
                view.removeCallbacks(draw);
                claimed = scaling = posted = false;
            }
            if (!claimed && reading && comicInput && action == MotionEvent.ACTION_POINTER_DOWN
                    && event.getPointerCount() == 2) {
                MotionEvent cancel = MotionEvent.obtain(event);
                cancel.setAction(MotionEvent.ACTION_CANCEL);
                view.onTouchEvent(cancel);
                cancel.recycle();
                measure(event);
                claimed = scaling = true;
                send("start");
                return true;
            }
            if (!claimed) return false;
            if (scaling && action == MotionEvent.ACTION_MOVE && event.getPointerCount() == 2) {
                measure(event);
                if (!posted) {
                    posted = true;
                    view.postOnAnimation(draw);
                }
            } else if (scaling && action != MotionEvent.ACTION_MOVE) {
                view.removeCallbacks(draw);
                if (action == MotionEvent.ACTION_POINTER_UP && event.getPointerCount() == 2) {
                    measure(event);
                    send("move");
                }
                send("end");
                scaling = false;
            }
            if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) claimed = false;
            return true;
        }
    }

    private void destroyWebView() {
        WebView view = web;
        web = null;
        if (view == null) return;
        surface.removeView(view);
        view.destroy();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        acceptView(intent);
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putParcelable(RESTORE_VIEW, pendingView == null ? activeView : pendingView);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (readerReady && web != null) web.evaluateJavascript("window.paperLibraryResumed?.()", null);
        applySystemBars();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) applySystemBars();
    }

    @Override
    public void onMultiWindowModeChanged(boolean inMultiWindowMode, Configuration config) {
        super.onMultiWindowModeChanged(inMultiWindowMode, config);
        applySystemBars();
        if (surface != null) surface.requestApplyInsets();
    }

    private boolean showingImmersive() { return reading && immersive && !isInMultiWindowMode(); }

    private void readerMode(boolean reading, boolean immersive, boolean keepScreenOn, boolean volumeFlip) {
        if (this.reading && !reading) pdfPages.release();
        this.reading = reading;
        this.immersive = immersive;
        this.volumeFlip = volumeFlip;
        if (reading && keepScreenOn) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        applySystemBars();
        surface.requestApplyInsets();
    }

    private void applySystemBars() {
        if (surface == null) return;
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller == null) return;
            int appearance = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            controller.setSystemBarsAppearance(darkTheme ? 0 : appearance, appearance);
            controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            int bars = WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars();
            if (showingImmersive()) controller.hide(bars);
            else controller.show(bars);
        } else {
            int flags = darkTheme ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            if (showingImmersive()) flags |= View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            surface.setSystemUiVisibility(flags);
        }
    }

    private void acceptView(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        Uri uri = intent.getData();
        ClipData clip = intent.getClipData();
        if (uri == null && clip != null && clip.getItemCount() > 0) uri = clip.getItemAt(0).getUri();
        if (uri == null || !"content".equals(uri.getScheme())) {
            Toast.makeText(this, "请选择手机上的漫画或小说文件", Toast.LENGTH_LONG).show();
            return;
        }
        pendingView = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, intent.getType());
        openPendingFile();
    }

    private void openPendingFile() {
        if (!readerReady || activeView != null || pendingView == null || web == null) return;
        WebView target = web;
        Intent view = pendingView;
        activeView = view;
        pendingView = null;
        target.evaluateJavascript("window.paperImportStarted?.()", null);
        imports.execute(() -> {
            JSONObject book = null;
            String message = null;
            try {
                book = library.openFile(view.getData(), view.getType());
            } catch (Exception error) {
                message = fileError(error);
            }
            JSONObject result = book;
            String problem = message;
            runOnUiThread(() -> {
                activeView = null;
                if (web == target && pendingView == null) {
                    if (result != null) target.evaluateJavascript("window.paperExternalOpen?.(" + jsJson(result) + ")", null);
                    else {
                        target.evaluateJavascript("window.paperImportFinished?.([], " + jsJson(new JSONArray().put(problem)) + ")", null);
                        Toast.makeText(this, problem, Toast.LENGTH_LONG).show();
                    }
                } else if (result != null && result.optBoolean("pendingArchive") && !imports.isShutdown()) {
                    imports.execute(() -> library.cancelArchive(result.optString("id")));
                }
                openPendingFile();
            });
        });
    }

    private static String jsJson(Object value) {
        return "JSON.parse(" + JSONObject.quote(value.toString())
                .replace("\u2028", "\\u2028").replace("\u2029", "\\u2029") + ")";
    }

    private boolean trustedOrigin(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getHost()) && uri.getPort() == -1;
    }

    private WebResourceResponse localResource(Uri uri) {
        if (!trustedOrigin(uri)) return missing();
        List<String> segments = uri.getPathSegments();
        if (segments.size() < 2) return missing();
        try {
            String route = segments.get(0);
            if ("ui".equals(route)) {
                String path = String.join("/", segments.subList(1, segments.size()));
                if (!path.matches("[A-Za-z0-9_.@/-]+") || path.contains("..")) return missing();
                return resource(mime(path), getAssets().open("ui/" + path));
            }
            if ("book".equals(route) && segments.size() == 3) {
                String path = segments.get(2);
                File file = library.file(segments.get(1), path);
                return resource(mime(path), new FileInputStream(file));
            }
            if ("pdf".equals(route) && segments.size() == 3) {
                return pdfResource(library.file(segments.get(1), "content"), segments.get(2));
            }
            if ("bangumi".equals(route) && segments.size() == 2) {
                String action = segments.get(1);
                if ("cover".equals(action)) {
                    String url = uri.getQueryParameter("url");
                    byte[] image = BangumiClient.cover(url);
                    String mime = url.endsWith(".png") ? "image/png" : url.endsWith(".webp") ? "image/webp" : "image/jpeg";
                    return catalogContent(new CopyCatalog.Data(image, mime));
                }
                JSONObject data;
                if ("search".equals(action)) data = BangumiClient.search(uri.getQueryParameter("title"));
                else if ("subject".equals(action)) data = BangumiClient.subject(uri.getQueryParameter("id"));
                else return missing();
                return catalogContent(new CopyCatalog.Data(data.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8), "application/json"));
            }
            if ("catalog".equals(route) && segments.size() == 2) {
                if ("cover".equals(segments.get(1))) return catalogContent(catalog.cover(uri.getQueryParameter("url")));
                return catalogQuery(segments.get(1), uri);
            }
            if ("online".equals(route) && segments.size() == 3) {
                CopyCatalog.Chapter chapter = catalog.session(segments.get(1));
                if (chapter == null) return missing();
                String selector = segments.get(2);
                if (!chapter.manga && "text".equals(selector))
                    return catalogContent(CopyCatalog.text(chapter, () -> catalog.session(segments.get(1)) == null));
                if (chapter.manga && selector.matches("[0-9]{1,4}"))
                    return catalogContent(catalog.page(chapter, Integer.parseInt(selector),
                            () -> catalog.session(segments.get(1)) == null));
            }
        } catch (IOException | org.json.JSONException | RuntimeException ignored) {
            return missing();
        }
        return missing();
    }

    private WebResourceResponse catalogQuery(String action, Uri uri) {
        JSONObject result;
        try {
            result = catalog.query(action, uri);
        } catch (IOException | org.json.JSONException error) {
            try { result = new JSONObject().put("error", fileError(error)); }
            catch (org.json.JSONException impossible) { return missing(); }
        }
        return catalogContent(new CopyCatalog.Data(result.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8), "application/json"));
    }

    private WebResourceResponse catalogContent(CopyCatalog.Data data) {
        boolean text = "text/plain".equals(data.mime) || "application/json".equals(data.mime);
        java.util.Map<String, String> headers = new java.util.HashMap<>();
        headers.put("X-Content-Type-Options", "nosniff");
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse(data.mime, text ? "UTF-8" : null, 200, "OK", headers, new ByteArrayInputStream(data.bytes));
    }

    private WebResourceResponse pdfResource(File file, String selector) throws IOException {
        if ("count".equals(selector)) {
            byte[] bytes = Integer.toString(pdfPages.count(file)).getBytes(java.nio.charset.StandardCharsets.UTF_8);
            return resource("text/plain", new ByteArrayInputStream(bytes));
        }
        if (!selector.matches("[0-9]{1,4}")) return missing();
        return resource("image/jpeg", pdfPages.page(file, Integer.parseInt(selector)));
    }

    private String mime(String path) {
        switch (Library.extension(path)) {
            case "js":
            case "mjs": return "text/javascript";
            case "html": return "text/html";
            case "css": return "text/css";
            case "json": return "application/json";
            case "wasm": return "application/wasm";
            case "jpg":
            case "jpeg": return "image/jpeg";
            case "png": return "image/png";
            case "webp": return "image/webp";
            case "gif": return "image/gif";
            case "avif": return "image/avif";
            default: return "application/octet-stream";
        }
    }

    private WebResourceResponse resource(String mime, InputStream data) {
        boolean text = mime.startsWith("text/") || mime.equals("application/json");
        return new WebResourceResponse(mime, text ? "UTF-8" : null, 200, "OK",
                Collections.singletonMap("X-Content-Type-Options", "nosniff"), data);
    }

    private WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private void choose(boolean folder) {
        if (importBatch != null) return;
        Intent intent = new Intent(folder ? Intent.ACTION_OPEN_DOCUMENT_TREE : Intent.ACTION_OPEN_DOCUMENT);
        if (!folder) {
            intent.setType("*/*");
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivityForResult(intent, folder ? FOLDER : FILES);
        } catch (RuntimeException error) {
            Toast.makeText(this, "系统文件选择器不可用", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent result) {
        super.onActivityResult(requestCode, resultCode, result);
        if ((requestCode != FILES && requestCode != FOLDER) || resultCode != RESULT_OK || result == null) return;
        List<Uri> selected = new ArrayList<>();
        ClipData clip = result.getClipData();
        if (clip != null && requestCode == FILES) {
            for (int i = 0; i < clip.getItemCount(); i++) selected.add(clip.getItemAt(i).getUri());
        } else if (result.getData() != null) {
            selected.add(result.getData());
        }
        if (selected.isEmpty() || web == null || importBatch != null) return;
        ImportBatch batch = new ImportBatch(++nextBatchId, web, selected, requestCode == FOLDER);
        importBatch = batch;
        batch.target.evaluateJavascript("window.paperBatchStarted?.(" + batch.id + ',' + selected.size() + ")", null);
        copyNext(batch);
    }

    private void copyNext(ImportBatch batch) {
        if (batch.cancelled || batch.next >= batch.files.size()) {
            importBatch = null;
            batch.target.evaluateJavascript("window.paperBatchFinished?.(" + batch.id + ',' + batch.cancelled + ")", null);
            return;
        }
        int index = batch.next++;
        Uri uri = batch.files.get(index);
        imports.execute(() -> {
            String name = library.displayName(uri, batch.folder);
            runOnUiThread(() -> {
                if (importBatch == batch && !batch.cancelled) {
                    JSONArray update = new JSONArray().put(batch.id).put(index + 1).put(name);
                    batch.target.evaluateJavascript("window.paperBatchCopying?.(" + jsJson(update) + ")", null);
                }
            });
            JSONObject book = null;
            String problem = null;
            try {
                book = batch.folder ? library.importFolder(uri, () -> batch.cancelled)
                        : library.importFile(uri, () -> batch.cancelled);
            } catch (Exception error) {
                if (!batch.cancelled) problem = fileError(error);
            }
            JSONObject copied = book;
            String failure = problem;
            runOnUiThread(() -> {
                if (importBatch != batch || web != batch.target) {
                    if (copied != null && copied.optBoolean("pendingArchive") && !imports.isShutdown()) {
                        imports.execute(() -> library.cancelArchive(copied.optString("id")));
                    }
                    if (readerReady && web != null) web.evaluateJavascript("window.paperLibraryResumed?.()", null);
                    return;
                }
                if (copied == null && batch.cancelled) {
                    copyNext(batch);
                    return;
                }
                batch.awaitingValidation = true;
                JSONArray update = new JSONArray().put(batch.id).put(index + 1).put(name).put(copied).put(failure);
                batch.target.evaluateJavascript("window.paperBatchItem?.(" + jsJson(update) + ")", null);
            });
        });
    }

    private void abandonImportBatch() {
        if (importBatch != null) importBatch.cancelled = true;
        importBatch = null;
    }

    private static String fileError(Exception error) {
        if (error instanceof SecurityException) return "文件管理器未授予读取权限，请重新选择原文件。";
        String message = error.getLocalizedMessage();
        return error instanceof IOException && message != null && message.matches("(?s).*[\\u3400-\\u9fff].*")
                && !message.contains("/") && !message.contains("\\") ? message : "无法读取所选文件或目录。";
    }

    private void goBack() {
        WebView view = web;
        if (view == null) return;
        view.evaluateJavascript("Boolean(window.paperBack?.())", result -> {
            if (web == view && !"true".equals(result)) finish();
        });
    }

    private boolean handlesVolume(int keyCode) {
        return reading && volumeFlip && readerReady && web != null
                && (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN || keyCode == KeyEvent.KEYCODE_VOLUME_UP);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (!handlesVolume(keyCode)) return super.onKeyDown(keyCode, event);
        if (event.getRepeatCount() == 0) {
            web.evaluateJavascript("window.paperTurn?.(" + (keyCode == KeyEvent.KEYCODE_VOLUME_DOWN ? 1 : -1) + ")", null);
        }
        return true;
    }

    @Override
    public boolean onKeyUp(int keyCode, KeyEvent event) {
        return handlesVolume(keyCode) || super.onKeyUp(keyCode, event);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        goBack();
    }

    @Override
    protected void onStop() {
        super.onStop();
        releaseReaderCaches();
    }

    @Override
    public void onTrimMemory(int level) {
        super.onTrimMemory(level);
        if (level >= android.content.ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) releaseReaderCaches();
    }

    @Override
    public void onLowMemory() {
        super.onLowMemory();
        releaseReaderCaches();
    }

    private void releaseReaderCaches() {
        catalog.releaseCovers();
        pdfPages.release();
        if (web != null) web.evaluateJavascript("window.paperReleaseCaches?.()", null);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        readerReady = false;
        abandonImportBatch();
        library.stopImports();
        imports.execute(library::cancelTransfers);
        imports.shutdown();
        catalog.reset();
        destroyWebView();
        pdfPages.close();
        readingLocations.close();
    }

    final class Bridge {
        private final WebView owner;

        Bridge(WebView owner) { this.owner = owner; }

        @JavascriptInterface public String books() { return library.list(); }
        @JavascriptInterface public boolean saveCover(String id, String base64) { return library.saveCover(id, base64); }
        @JavascriptInterface public boolean beginConversion(String id, int count) { return library.beginConversion(id, count); }
        @JavascriptInterface public boolean conversionPage(String id, int page, String suffix, long size) {
            return library.conversionPage(id, page, suffix, size);
        }
        @JavascriptInterface public boolean conversionChunk(String id, int page, long offset, String chunk) {
            return library.conversionChunk(id, page, offset, chunk);
        }
        @JavascriptInterface public String finishConversion(String id, String direction, boolean accepted) {
            return library.finishConversion(id, direction, accepted);
        }
        @JavascriptInterface public String finishArchive(String id, boolean accepted) {
            JSONObject book = library.finishArchive(id, accepted);
            return book == null ? null : book.toString();
        }
        @JavascriptInterface public boolean deleteBook(String id) { return library.remove(id); }
        @JavascriptInterface public void selectFiles() { runOnUiThread(() -> { if (web == owner) choose(false); }); }
        @JavascriptInterface public boolean queueCatalog(String type, String work, String chapter,
                String title, String name) {
            return web == owner && downloads.enqueue(type, work, chapter, title, name);
        }
        @JavascriptInterface public String catalogTasks() { return downloads.snapshot(); }
        @JavascriptInterface public boolean updateCatalogTask(String id, String action) {
            return web == owner && downloads.change(id, action);
        }
        @JavascriptInterface public void closeCatalog(String session) { if (web == owner) catalog.close(session); }
        @JavascriptInterface public void openBangumi(String id, String section) {
            if (!BangumiClient.validId(id) || !("comments".equals(section) || "reviews".equals(section))) return;
            runOnUiThread(() -> {
                if (web != owner) return;
                Uri url = Uri.parse("https://bgm.tv/subject/" + id + "/" + section);
                WebView comments = new WebView(MainActivity.this);
                comments.getSettings().setAllowFileAccess(false);
                comments.getSettings().setAllowContentAccess(false);
                comments.setWebViewClient(new android.webkit.WebViewClient() {
                    @Override public boolean shouldOverrideUrlLoading(WebView view, android.webkit.WebResourceRequest request) {
                        Uri target = request.getUrl();
                        return !("https".equals(target.getScheme()) && "bgm.tv".equals(target.getHost()));
                    }
                });
                android.app.AlertDialog dialog = new android.app.AlertDialog.Builder(MainActivity.this)
                    .setTitle("Bangumi").setView(comments).setPositiveButton("关闭", null).create();
                dialog.setOnDismissListener(ignored -> { comments.stopLoading(); comments.destroy(); });
                dialog.show();
                comments.loadUrl(url.toString());
            });
        }
        @JavascriptInterface public void selectFolder() { runOnUiThread(() -> { if (web == owner) choose(true); }); }
        @JavascriptInterface public void cancelImport(int id) {
            runOnUiThread(() -> {
                if (web == owner && importBatch != null && importBatch.id == id) importBatch.cancelled = true;
            });
        }

        @JavascriptInterface public void nextImport(int id) {
            runOnUiThread(() -> {
                ImportBatch batch = importBatch;
                if (web != owner || batch == null || batch.id != id || !batch.awaitingValidation) return;
                batch.awaitingValidation = false;
                copyNext(batch);
            });
        }

        @JavascriptInterface public String restoreState(String key) {
            return stateLimit(key) == 0 ? null : readingState.getString(key, null);
        }

        @JavascriptInterface public boolean storeState(String key, String value) {
            if (value == null || value.isEmpty() || value.length() > stateLimit(key)) return false;
            return readingState.edit().putString(key, value).commit();
        }

        @JavascriptInterface public String loadLocations(String legacy) {
            return readingLocations.restore(legacy == null ? "{}" : legacy);
        }

        @JavascriptInterface public boolean saveLocation(String id, String record) {
            return web == owner && readingLocations.save(id, record);
        }

        private int stateLimit(String key) {
            if (key != null && key.startsWith("paper.bangumi.") && key.length() <= 512) return 64;
            if ("paper.following".equals(key)) return 2 * 1024 * 1024;
            if ("paper.locations".equals(key)) return 512 * 1024;
            return "paper.preferences".equals(key) ? 4096 : 0;
        }

        @JavascriptInterface public void setReading(boolean enabled, boolean fullscreen, boolean awake, boolean volume) {
            runOnUiThread(() -> {
                if (web == owner) readerMode(enabled, fullscreen, awake, volume);
            });
        }

        @JavascriptInterface public void setComicInput(boolean enabled) {
            runOnUiThread(() -> { if (web == owner) comicInput = enabled; });
        }

        @JavascriptInterface
        public void readyForFiles() {
            runOnUiThread(() -> {
                if (web != owner) return;
                readerReady = true;
                openPendingFile();
            });
        }

        @JavascriptInterface
        public void applyTheme(String backgroundHex, boolean dark) {
            if (backgroundHex == null || !backgroundHex.matches("#[0-9a-fA-F]{6}")) return;
            int background = Color.parseColor(backgroundHex);
            runOnUiThread(() -> {
                if (web != owner) return;
                surface.setBackgroundColor(background);
                getWindow().setStatusBarColor(background);
                getWindow().setNavigationBarColor(background);
                darkTheme = dark;
                applySystemBars();
            });
        }
    }

}
