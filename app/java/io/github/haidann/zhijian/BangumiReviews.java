package io.github.haidann.zhijian;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Bitmap;
import android.graphics.Typeface;
import android.net.Uri;
import android.view.View;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** An isolated browser for public Bangumi pages. Never install the reader bridge here. */
final class BangumiReviews extends Dialog {
    private final String base;
    private final LinearLayout panel;
    private final TextView status;
    private final Button comments;
    private final Button reviews;
    private WebView page;

    BangumiReviews(Activity activity, boolean dark, String id, String section) {
        super(activity, dark ? android.R.style.Theme_Material_Dialog_NoActionBar
                : android.R.style.Theme_Material_Light_Dialog_NoActionBar);
        base = "https://bgm.tv/subject/" + id + "/";
        panel = new LinearLayout(getContext());
        panel.setOrientation(LinearLayout.VERTICAL);
        LinearLayout tabs = new LinearLayout(getContext());
        panel.addView(tabs);
        addTab(tabs, "返回", v -> dismiss());
        comments = addTab(tabs, "短评", v -> open("comments"));
        reviews = addTab(tabs, "长评", v -> open("reviews"));
        status = new TextView(getContext());
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        status.setGravity(android.view.Gravity.CENTER);
        panel.addView(status);
        setContentView(panel);
        getWindow().setLayout(-1, -1);
        open(section);
    }

    private Button addTab(LinearLayout tabs, String title, View.OnClickListener click) {
        Button button = new Button(getContext());
        button.setText(title);
        button.setOnClickListener(click);
        tabs.addView(button, new LinearLayout.LayoutParams(0, -2, 1));
        return button;
    }

    private void open(String section) {
        // Each tab owns its callbacks so a late navigation cannot overwrite the next tab.
        closePage();
        boolean shortReviews = "comments".equals(section);
        comments.setTypeface(null, shortReviews ? Typeface.BOLD : Typeface.NORMAL);
        reviews.setTypeface(null, shortReviews ? Typeface.NORMAL : Typeface.BOLD);
        comments.setSelected(shortReviews);
        reviews.setSelected(!shortReviews);
        page = new WebView(getContext());
        page.getSettings().setAllowFileAccess(false);
        page.getSettings().setAllowContentAccess(false);
        page.getSettings().setJavaScriptEnabled(false);
        page.getSettings().setUseWideViewPort(true);
        page.getSettings().setLoadWithOverviewMode(true);
        page.getSettings().setBuiltInZoomControls(true);
        page.getSettings().setDisplayZoomControls(false);
        page.setWebViewClient(new WebViewClient() {
            private final WebView owner = page;
            private final Runnable timeout = () -> {
                if (owner == page) {
                    owner.stopLoading();
                    failed(owner);
                }
            };

            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                return !("https".equals(uri.getScheme()) && "bgm.tv".equals(uri.getHost())
                        && uri.getPort() == -1 && uri.getUserInfo() == null);
            }

            @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
                if (view != page) return;
                status.setText("正在加载 Bangumi 评论…");
                view.removeCallbacks(timeout);
                view.postDelayed(timeout, 15000);
            }

            @Override public void onPageFinished(WebView view, String url) {
                view.removeCallbacks(timeout);
                if (view == page && view.getVisibility() == View.VISIBLE) status.setText("Bangumi");
            }

            private void failed(WebView view) {
                view.removeCallbacks(timeout);
                if (view != page) return;
                view.setVisibility(View.GONE);
                status.setText("Bangumi 评论加载失败，点上方短评或长评重试。");
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) failed(view);
            }

            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame()) failed(view);
            }
        });
        panel.addView(page, new LinearLayout.LayoutParams(-1, 0, 1));
        page.loadUrl(base + section);
    }

    private void closePage() {
        if (page == null) return;
        WebView old = page;
        page = null;
        old.stopLoading();
        panel.removeView(old);
        old.destroy();
    }

    @Override public void dismiss() {
        closePage();
        super.dismiss();
    }
}
