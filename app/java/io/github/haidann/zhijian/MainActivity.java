package io.github.haidann.zhijian;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.util.LruCache;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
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
import java.io.ByteArrayOutputStream;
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
    private final Object pdfLock = new Object();
    private final LruCache<String, byte[]> pdfPages = new LruCache<String, byte[]>(16 * 1024 * 1024) {
        @Override protected int sizeOf(String key, byte[] value) { return value.length; }
    };
    private WebView web;
    private FrameLayout surface;
    private Library library;
    private SharedPreferences readingState;
    private boolean readerReady;
    private boolean reading;
    private boolean darkTheme;
    private Intent pendingView;
    private Intent activeView;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        library = new Library(this);
        imports.execute(library::cleanInterruptedWrites);
        readingState = getSharedPreferences("reading_state", MODE_PRIVATE);
        surface = new FrameLayout(this);
        surface.setBackgroundColor(Color.rgb(247, 242, 231));
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            surface.setOnApplyWindowInsetsListener((view, insets) -> {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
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
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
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
                reading = false;
                destroyWebView();
                applySystemBars();
                imports.execute(library::cancelTransfers);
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

    private void applySystemBars() {
        if (surface == null) return;
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller == null) return;
            int appearance = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            controller.setSystemBarsAppearance(darkTheme ? 0 : appearance, appearance);
            controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            if (reading) controller.hide(WindowInsets.Type.navigationBars());
            else controller.show(WindowInsets.Type.navigationBars());
        } else {
            int flags = darkTheme ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            if (reading) flags |= View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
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
        } catch (IOException | RuntimeException ignored) {
            return missing();
        }
        return missing();
    }

    private WebResourceResponse pdfResource(File file, String selector) throws IOException {
        synchronized (pdfLock) {
            return renderPdf(file, selector);
        }
    }

    private WebResourceResponse renderPdf(File file, String selector) throws IOException {
        String key = file.getAbsolutePath() + '#' + selector;
        byte[] cached = pdfPages.get(key);
        if (cached != null) return resource("image/jpeg", new ByteArrayInputStream(cached));
        try (ParcelFileDescriptor source = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
                PdfRenderer renderer = new PdfRenderer(source.dup())) {
            if ("count".equals(selector)) {
                byte[] bytes = Integer.toString(renderer.getPageCount()).getBytes(java.nio.charset.StandardCharsets.UTF_8);
                return resource("text/plain", new ByteArrayInputStream(bytes));
            }
            int index = Integer.parseInt(selector);
            if (index < 0 || index >= renderer.getPageCount()) return missing();
            try (PdfRenderer.Page page = renderer.openPage(index)) {
                float scale = Math.min(3f, 1920f / Math.max(page.getWidth(), page.getHeight()));
                int width = Math.max(1, Math.round(page.getWidth() * scale));
                int height = Math.max(1, Math.round(page.getHeight() * scale));
                Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
                try {
                    bitmap.eraseColor(Color.WHITE);
                    page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                    bitmap.compress(Bitmap.CompressFormat.JPEG, 92, buffer);
                    byte[] image = buffer.toByteArray();
                    pdfPages.put(key, image);
                    return resource("image/jpeg", new ByteArrayInputStream(image));
                } finally {
                    bitmap.recycle();
                }
            }
        }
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
        if (selected.isEmpty()) return;
        WebView target = web;
        if (target != null) target.evaluateJavascript("window.paperImportStarted?.()", null);
        imports.execute(() -> {
            JSONArray imported = new JSONArray();
            JSONArray problems = new JSONArray();
            for (Uri uri : selected) {
                try {
                    imported.put(requestCode == FOLDER ? library.importFolder(uri) : library.importFile(uri));
                } catch (Exception error) {
                    problems.put(fileError(error));
                }
            }
            runOnUiThread(() -> {
                if (target != null && web == target) {
                    target.evaluateJavascript("window.paperImportFinished?.("
                            + jsJson(imported) + "," + jsJson(problems) + ")", null);
                } else if (!imports.isShutdown()) {
                    imports.execute(() -> {
                        for (int i = 0; i < imported.length(); i++) {
                            JSONObject item = imported.optJSONObject(i);
                            if (item != null && item.optBoolean("pendingArchive")) library.cancelArchive(item.optString("id"));
                        }
                    });
                    if (readerReady && web != null) web.evaluateJavascript("window.paperLibraryResumed?.()", null);
                }
            });
        });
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

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        goBack();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        readerReady = false;
        library.stopImports();
        imports.execute(library::cancelTransfers);
        imports.shutdown();
        pdfPages.evictAll();
        destroyWebView();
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
        @JavascriptInterface public void selectFolder() { runOnUiThread(() -> { if (web == owner) choose(true); }); }

        @JavascriptInterface public String restoreState(String key) {
            return stateLimit(key) == 0 ? null : readingState.getString(key, null);
        }

        @JavascriptInterface public boolean storeState(String key, String value) {
            if (value == null || value.isEmpty() || value.length() > stateLimit(key)) return false;
            readingState.edit().putString(key, value).apply();
            return true;
        }

        private int stateLimit(String key) {
            if ("paper.locations".equals(key)) return 512 * 1024;
            return "paper.preferences".equals(key) ? 4096 : 0;
        }

        @JavascriptInterface public void setReading(boolean enabled) {
            runOnUiThread(() -> {
                if (web != owner) return;
                reading = enabled;
                applySystemBars();
            });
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
