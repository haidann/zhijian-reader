package io.github.haidann.zhijian;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Only the public book endpoints and their cover thumbnails. Runs on WebView's resource thread. */
final class BangumiClient {
    private static final String API = "https://api.bgm.tv/v0/";
    private static final String AGENT = "haidann/Zhijian-Reader/0.2.23 (https://github.com/haidann/zhijian-reader)";

    static boolean validId(String id) { return id != null && id.matches("[1-9][0-9]{0,8}"); }

    static JSONObject search(String title) throws IOException, JSONException {
        if (title == null || title.trim().isEmpty() || title.length() > 250) throw new IOException();
        JSONObject body = new JSONObject().put("keyword", title.trim())
                .put("filter", new JSONObject().put("type", new JSONArray().put(1)));
        return new JSONObject(new String(request(API + "search/subjects?limit=10", body, false), StandardCharsets.UTF_8));
    }

    static JSONObject subject(String id) throws IOException, JSONException {
        if (!validId(id)) throw new IOException();
        JSONObject data = new JSONObject(new String(request(API + "subjects/" + id, null, false), StandardCharsets.UTF_8));
        if (data.optInt("type") != 1 || !id.equals(data.optString("id"))) throw new IOException();
        return data;
    }

    static byte[] cover(String url) throws IOException {
        if (url == null || !url.matches("https://lain[.]bgm[.]tv/(r/[0-9]+/)?pic/cover/[a-zA-Z0-9_/]+[.](jpg|jpeg|png|webp)"))
            throw new IOException();
        return request(url, null, true);
    }

    private static byte[] request(String url, JSONObject body, boolean image) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        try {
            connection.setConnectTimeout(4500);
            connection.setReadTimeout(6000);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setRequestProperty("User-Agent", AGENT);
            connection.setRequestProperty("Accept", image ? "image/*" : "application/json");
            if (body != null) {
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                connection.setRequestMethod("POST");
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream stream = connection.getOutputStream()) { stream.write(bytes); }
            }
            if (connection.getResponseCode() != 200) throw new IOException();
            try (InputStream in = connection.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                for (int count; (count = in.read(buffer)) != -1;) {
                    if (out.size() + count > 1024 * 1024) throw new IOException();
                    out.write(buffer, 0, count);
                }
                return out.toByteArray();
            }
        } finally {
            connection.disconnect();
        }
    }
}
