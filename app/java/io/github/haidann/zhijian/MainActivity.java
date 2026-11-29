package io.github.haidann.zhijian;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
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
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

public final class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/ui/index.html";
    private static final int FILES = 11;
    private static final int FOLDER = 12;
    private final ExecutorService imports = Executors.newSingleThreadExecutor();
    private final ExecutorService online = new ThreadPoolExecutor(2, 2, 0, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(4));
    private WebView web;
    private FrameLayout surface;
    private Library library;

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        library = new Library(this);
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
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !HOME.equals(request.getUrl().toString());
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return localResource(request.getUrl());
            }
        });
        web.addJavascriptInterface(new Bridge(), "PaperAndroid");
        surface.addView(web, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(surface);
        web.loadUrl(HOME);
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::goBack);
        }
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
                    return resource("image/jpeg", new ByteArrayInputStream(buffer.toByteArray()));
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
        web.evaluateJavascript("window.paperImportStarted?.()", null);
        imports.execute(() -> {
            JSONArray imported = new JSONArray();
            JSONArray problems = new JSONArray();
            for (Uri uri : selected) {
                try {
                    imported.put(requestCode == FOLDER ? library.importFolder(uri) : library.importFile(uri));
                } catch (Exception error) {
                    String message = error.getLocalizedMessage();
                    problems.put(error instanceof IOException && message != null
                            && !message.contains("/") ? message : "无法导入所选文件或目录");
                }
            }
            runOnUiThread(() -> {
                if (web != null) web.evaluateJavascript("window.paperImportFinished?.("
                        + imported + "," + problems + ")", null);
            });
        });
    }

    private void goBack() {
        if (web == null) return;
        web.evaluateJavascript("Boolean(window.paperBack?.())", result -> {
            if (!"true".equals(result)) finish();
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
        imports.shutdown();
        online.shutdownNow();
        if (web != null) {
            surface.removeView(web);
            web.destroy();
            web = null;
        }
    }

    final class Bridge {
        @JavascriptInterface public String books() { return library.list(); }
        @JavascriptInterface public boolean deleteBook(String id) { return library.remove(id); }
        @JavascriptInterface public void selectFiles() { runOnUiThread(() -> choose(false)); }
        @JavascriptInterface public void selectFolder() { runOnUiThread(() -> choose(true)); }

        @JavascriptInterface
        public void fetchWenku(int request, String action, String value) {
            if (action == null || value == null || action.length() > 12 || value.length() > 180) {
                wenkuReply(request, false, "在线书库请求无效。");
                return;
            }
            try {
                online.execute(() -> {
                    try {
                        wenkuReply(request, true, WenkuSource.load(action, value));
                    } catch (WenkuSource.SourceError error) {
                        wenkuReply(request, false, error.getMessage());
                    } catch (IOException error) {
                        wenkuReply(request, false, "无法连接文库8。请检查网络后重试。");
                    }
                });
            } catch (RejectedExecutionException error) {
                wenkuReply(request, false, "在线书库正在处理其他请求，请稍后重试。");
            }
        }

        @JavascriptInterface
        public void openWenkuSite(String bookId) {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(WenkuSource.website(bookId == null ? "" : bookId))));
                } catch (RuntimeException error) {
                    Toast.makeText(MainActivity.this, "手机上没有可打开网页的应用", Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface
        public void applyTheme(String backgroundHex, boolean dark) {
            if (backgroundHex == null || !backgroundHex.matches("#[0-9a-fA-F]{6}")) return;
            int background = Color.parseColor(backgroundHex);
            runOnUiThread(() -> {
                surface.setBackgroundColor(background);
                getWindow().setStatusBarColor(background);
                getWindow().setNavigationBarColor(background);
                surface.setSystemUiVisibility(dark ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                        | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            });
        }
    }

    private void wenkuReply(int request, boolean ok, String text) {
        runOnUiThread(() -> {
            if (web == null) return;
            web.evaluateJavascript("window.paperWenkuReply?.(" + request + "," + ok + "," + JSONObject.quote(text) + ")", null);
        });
    }
}
