package io.github.haidann.zhijian;

import android.graphics.BitmapFactory;
import android.net.Uri;
import android.util.LruCache;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import javax.net.ssl.HttpsURLConnection;

/** Public CopyManga endpoints, adapted from Copycopy (MIT). */
final class CopyCatalog {
    private static final String[] API = {"api.copy202601.com", "api.copy2000.online", "api.mangacopy.com"};
    private static final String[] COMIC_API = {"mapi.fgjfghkkcenter.club", "mapi.fgjfghkk.club", "api.copy202601.com"};
    private static final int LIMIT = 24;
    private static final int MAX_PAGES = 4000;
    private static final int MAX_IMAGE = 24 * 1024 * 1024;
    private static final int MAX_TEXT = 16 * 1024 * 1024;
    private static final BooleanSupplier CONTINUE = () -> false;
    private final Map<String, Chapter> sessions = new LinkedHashMap<>();
    private File imageCache;
    private final LruCache<String, Data> covers = new LruCache<String, Data>(10 * 1024 * 1024) {
        @Override protected int sizeOf(String key, Data data) { return data.bytes.length; }
    };
    private static volatile int mangaHost;
    private static volatile int novelHost;

    static final class Data {
        final byte[] bytes;
        final String mime;
        Data(byte[] bytes, String mime) { this.bytes = bytes; this.mime = mime; }
        String suffix() { return "image/jpeg".equals(mime) ? "jpg" : mime.substring("image/".length()); }
    }

    static final class Chapter {
        final String id;
        final String name;
        final boolean manga;
        final boolean strip;
        final List<String> pages;
        final String text;
        final String encoding;

        Chapter(String id, String name, boolean manga, boolean strip, List<String> pages, String text, String encoding) {
            this.id = id;
            this.name = name;
            this.manga = manga;
            this.strip = strip;
            this.pages = pages;
            this.text = text;
            this.encoding = encoding;
        }

        String filename() { return name + (manga ? ".cbz" : ".txt"); }
    }

    JSONObject query(String route, Uri request) throws IOException, JSONException {
        String type = request.getQueryParameter("type");
        boolean manga = "manga".equals(type);
        if (!manga && !"novel".equals(type)) throw new IOException("请选择漫画或轻小说。");
        int offset = readOffset(request.getQueryParameter("offset"));
        if ("search".equals(route)) {
            String keyword = label(request.getQueryParameter("q"), "", 70);
            if (keyword.isEmpty()) throw new IOException("请输入书名或关键词。");
            String path = manga ? "/api/v3/search/comic" : "/api/v3/search/books";
            return list(api(manga, path, "q", keyword, "limit", "" + LIMIT, "offset", "" + offset,
                    "free_type", "1", "_update", "true"), "path_word", true, offset);
        }
        if ("browse".equals(route)) {
            String by = request.getQueryParameter("sort");
            String order = "popular".equals(by) ? "-popular" : "-datetime_updated";
            String theme = request.getQueryParameter("theme");
            String[] params = theme == null || theme.isEmpty()
                    ? new String[]{"ordering", order, "limit", "" + LIMIT, "offset", "" + offset, "free_type", "1"}
                    : new String[]{"ordering", order, "limit", "" + LIMIT, "offset", "" + offset,
                            "free_type", "1", "theme", token(theme)};
            return list(api(manga, manga ? "/api/v3/comics" : "/api/v3/books", params), "path_word", true, offset);
        }
        if ("themes".equals(route)) {
            return list(api(manga, manga ? "/api/v3/theme/comic/count" : "/api/v3/theme/book/count",
                    "free_type", "1", "limit", "200", "offset", "0"), "path_word", false, 0);
        }
        if ("rank".equals(route)) {
            if (!manga) {
                String order = "latest".equals(request.getQueryParameter("period")) ? "-datetime_updated" : "-popular";
                return list(api(false, "/api/v3/books", "ordering", order, "limit", "" + LIMIT, "offset", "" + offset),
                        "path_word", true, offset);
            }
            String period = request.getQueryParameter("period");
            if (period == null || !period.matches("day|week|month|total")) throw new IOException("请选择榜单周期。");
            String audience = "female".equals(request.getQueryParameter("audience")) ? "female" : "male";
            return list(api(true, "/api/v3/ranks", "type", "1", "date_type", period,
                    "audience_type", audience, "limit", "" + LIMIT, "offset", "" + offset), "path_word", true, offset);
        }

        String work = token(request.getQueryParameter("work"));
        if ("detail".equals(route)) {
            JSONObject result = api(manga, (manga ? "/api/v3/comic2/" : "/api/v3/book/") + work);
            JSONObject book = child(result, manga ? "comic" : "book");
            JSONArray groups = new JSONArray();
            JSONObject chapterGroups = result.optJSONObject("groups");
            if (manga && chapterGroups != null) {
                java.util.Iterator<String> keys = chapterGroups.keys();
                while (keys.hasNext() && groups.length() < 40) {
                    String key = keys.next();
                    JSONObject group = chapterGroups.optJSONObject(key);
                    if (group == null) continue;
                    String groupId = group.optString("path_word", key);
                    if (!validToken(groupId)) continue;
                    groups.put(new JSONObject().put("id", groupId).put("name", label(group.optString("name"), key, 80)));
                }
            }
            if (groups.length() == 0) groups.put(new JSONObject().put("id", manga ? "default" : "volumes")
                    .put("name", manga ? "章节" : "分卷"));
            return new JSONObject().put("name", label(book.optString("name"), work, 100))
                    .put("summary", label(book.optString("brief"), "", 1200)).put("groups", groups);
        }
        if ("chapters".equals(route)) {
            String path = manga ? "/api/v3/comic/" + work + "/group/" + token(request.getQueryParameter("group")) + "/chapters"
                    : "/api/v3/book/" + work + "/volumes";
            JSONObject result = list(api(manga, path, "limit", "" + LIMIT, "offset", "" + offset), manga ? "uuid" : "id", false, offset);
            JSONArray items = result.getJSONArray("items");
            for (int i = 0; i < items.length(); i++) {
                JSONObject entry = items.getJSONObject(i);
                entry.put("bookId", bookId(type, work, entry.getString("id")));
            }
            return result;
        }
        if ("preview".equals(route)) {
            String chapterId = token(request.getQueryParameter("chapter"));
            Chapter chapter = chapter(type, work, chapterId, request.getQueryParameter("title"), request.getQueryParameter("name"));
            return new JSONObject().put("id", chapter.id).put("name", chapter.filename()).put("format", chapter.manga ? "cbz" : "txt")
                    .put("count", chapter.pages.size()).put("strip", chapter.strip).put("online", register(chapter));
        }
        throw new IOException("未知书源操作。");
    }

    static String bookId(String type, String work, String chapter) {
        return UUID.nameUUIDFromBytes(("copycopy/" + type + '/' + work + '/' + chapter).getBytes(StandardCharsets.UTF_8)).toString();
    }

    Chapter chapter(String type, String work, String id, String title, String label) throws IOException, JSONException {
        boolean manga = "manga".equals(type);
        if (!manga && !"novel".equals(type)) throw new IOException("请选择漫画或轻小说。");
        work = token(work);
        id = token(id);
        String path = manga ? "/api/v3/comic/" + work + "/chapter/" + id : "/api/v3/book/" + work + "/volume/" + id;
        JSONObject result = api(manga, path);
        JSONObject data = child(result, manga ? "chapter" : "volume");
        checkUnlocked(result);
        checkUnlocked(data);
        JSONArray entries = data.optJSONArray("contents");
        if (manga && (entries == null || entries.length() == 0)) {
            result = api(true, "/api/v3/comic/" + work + "/chapter2/" + id);
            data = child(result, "chapter");
            checkUnlocked(result);
            checkUnlocked(data);
            entries = data.optJSONArray("contents");
        }
        List<String> pages = new ArrayList<>();
        String text = "";
        if (manga) {
            if (entries == null || entries.length() == 0 || entries.length() > MAX_PAGES)
                throw new IOException("这一话没有可用图片，或页数超出限制。");
            List<Integer> order = new ArrayList<>();
            for (int i = 0; i < entries.length(); i++) order.add(i);
            JSONArray words = data.optJSONArray("words");
            if (words != null && words.length() == entries.length()) order.sort(Comparator.comparingInt(i -> words.optInt(i, i)));
            for (int i : order) {
                String source = entries.getJSONObject(i).optString("url");
                verifiedCdn(source);
                pages.add(source);
            }
        } else {
            text = data.optString("txt_addr");
            if (text.isEmpty()) throw new IOException("该卷暂未提供可读取的正文。");
            verifiedCdn(text);
        }
        String name = label(title, work, 96) + " · " + label(data.optString("name"), label(label, id, 80), 80);
        return new Chapter(bookId(type, work, id), name, manga, flag(data, "is_long"), pages, text, data.optString("txt_encoding"));
    }

    static Data image(Chapter chapter, int page, BooleanSupplier cancelled) throws IOException {
        if (page < 0 || page >= chapter.pages.size()) throw new IOException("没有这一页。");
        byte[] bytes = request(verifiedCdn(chapter.pages.get(page)), false, MAX_IMAGE, cancelled);
        return imageData(bytes);
    }

    Data cover(String url) throws IOException {
        URL endpoint = verifiedCdn(url);
        Data cached = covers.get(url);
        if (cached != null) return cached;
        Data result = cachedImage(endpoint, 2 * 1024 * 1024, CONTINUE);
        covers.put(url, result);
        return result;
    }

    void releaseCovers() { covers.evictAll(); }

    void setCacheDirectory(File directory) {
        imageCache = new File(directory, "reader-images");
    }

    Data page(Chapter chapter, int index, BooleanSupplier cancelled) throws IOException {
        if (index < 0 || index >= chapter.pages.size()) throw new IOException("没有这一页。");
        return cachedImage(verifiedCdn(chapter.pages.get(index)), MAX_IMAGE, cancelled);
    }

    private Data cachedImage(URL url, int max, BooleanSupplier cancelled) throws IOException {
        checkCancelled(cancelled);
        String key = UUID.nameUUIDFromBytes(url.toExternalForm().getBytes(StandardCharsets.UTF_8)).toString();
        File file = new File(imageCache, key);
        long size = file.length();
        if (size > 0 && size <= max && System.currentTimeMillis() - file.lastModified() < 86400000L) {
            try {
                return imageData(Files.readAllBytes(file.toPath()));
            } catch (IOException ignored) {
                // A missing or damaged cache entry can be fetched again.
            }
        }
        Data result = imageData(request(url, false, max, cancelled));
        if (result.bytes.length <= 4 * 1024 * 1024) saveImage(file, result.bytes);
        return result;
    }

    private synchronized void saveImage(File target, byte[] bytes) {
        if (!imageCache.isDirectory() && !imageCache.mkdirs()) return;
        File temp = null;
        try {
            temp = File.createTempFile("img", ".tmp", imageCache);
            Files.write(temp.toPath(), bytes);
            if (!temp.renameTo(target)) return;
            File[] files = imageCache.listFiles();
            if (files == null) return;
            long total = 0;
            for (File file : files) total += file.length();
            long limit = 96L * 1024 * 1024;
            if (total <= limit && files.length <= 768) return;
            Arrays.sort(files, Comparator.comparingLong(File::lastModified));
            int count = files.length;
            for (File file : files) {
                if (total <= limit && count <= 768) break;
                long length = file.length();
                if (file.delete()) {
                    total -= length;
                    count--;
                }
            }
        } catch (IOException ignored) {
            // Low storage must not prevent display of a successfully fetched image.
        } finally {
            if (temp != null) temp.delete();
        }
    }

    private static Data imageData(byte[] bytes) throws IOException {
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        String mime = options.outMimeType;
        if (options.outWidth < 1 || options.outHeight < 1 || mime == null
                || !mime.matches("image/(jpeg|png|gif|webp|avif)")) throw new IOException("书源返回了无法读取的图片。");
        return new Data(bytes, mime);
    }

    static Data text(Chapter chapter, BooleanSupplier cancelled) throws IOException {
        byte[] bytes = request(verifiedCdn(chapter.text), false, MAX_TEXT, cancelled);
        String decoded;
        try {
            Charset charset = chapter.encoding.isEmpty() ? StandardCharsets.UTF_8 : Charset.forName(chapter.encoding);
            decoded = charset.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
        } catch (CharacterCodingException | IllegalArgumentException error) {
            decoded = new String(bytes, Charset.forName("GB18030"));
        }
        decoded = decoded.replaceFirst("^\uFEFF", "");
        if (decoded.trim().isEmpty() || decoded.matches("(?is)^\\s*<(?:!doctype|html|head|body|script)\\b.*"))
            throw new IOException("书源没有返回有效正文。");
        byte[] utf8 = decoded.getBytes(StandardCharsets.UTF_8);
        if (utf8.length > 32 * 1024 * 1024) throw new IOException("转换后的正文超过 32 MB。");
        return new Data(utf8, "text/plain");
    }

    synchronized String register(Chapter chapter) {
        if (sessions.size() >= 4) sessions.remove(sessions.keySet().iterator().next());
        String session = UUID.randomUUID().toString();
        sessions.put(session, chapter);
        return session;
    }

    synchronized Chapter session(String token) { return sessions.get(token); }
    synchronized void close(String token) { sessions.remove(token); }
    synchronized void reset() { sessions.clear(); }

    private static JSONObject list(JSONObject result, String key, boolean works, int offset) throws JSONException {
        JSONArray data = result.optJSONArray("list");
        if (data == null) throw new JSONException("Missing catalog list");
        JSONArray items = new JSONArray();
        for (int i = 0; i < data.length() && i < 300; i++) {
            JSONObject item = data.optJSONObject(i);
            if (item == null) continue;
            int rank = item.optInt("sort", -1);
            if (works && item.optJSONObject("comic") != null) item = item.getJSONObject("comic");
            String id = item.optString(key);
            if (!validToken(id)) continue;
            JSONObject entry = new JSONObject().put("id", id).put("name", label(item.optString("name"), id, 120));
            if (works) {
                if (rank > 0) entry.put("rank", rank);
                String cover = item.optString("cover");
                try { entry.put("cover", verifiedCdn(cover).toExternalForm()); }
                catch (IOException ignored) {}
                JSONArray authors = item.optJSONArray("author");
                if (authors != null && authors.optJSONObject(0) != null)
                    entry.put("author", label(authors.optJSONObject(0).optString("name"), "", 80));
            } else entry.put("locked", flag(item, "is_lock") || flag(item, "is_locked"));
            items.put(entry);
        }
        int returned = Math.min(300, data.length());
        int next = returned > 0 && offset + returned < result.optInt("total", offset + returned) ? offset + returned : -1;
        return new JSONObject().put("items", items).put("next", next);
    }

    private static JSONObject api(boolean manga, String path, String... params) throws IOException, JSONException {
        Uri.Builder builder = Uri.parse(path).buildUpon().appendQueryParameter("platform", "3");
        for (int i = 0; i < params.length; i += 2) builder.appendQueryParameter(params[i], params[i + 1]);
        IOException failure = null;
        String[] hosts = manga ? COMIC_API : API;
        int preferred = manga ? mangaHost : novelHost;
        for (int attempt = 0; attempt < hosts.length; attempt++) {
            int index = (preferred + attempt) % hosts.length;
            String host = hosts[index];
            try {
                byte[] bytes = request(new URL("https://" + host + builder.build()), true, 4 * 1024 * 1024, CONTINUE);
                JSONObject data = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
                int code = data.optInt("code");
                if (code == 401 || code == 403) throw new Locked();
                if (code != 200 || data.optJSONObject("results") == null) throw new IOException("书源暂时未返回内容。");
                if (manga) mangaHost = index;
                else novelHost = index;
                return data.getJSONObject("results");
            } catch (Locked error) {
                throw error;
            } catch (IOException | JSONException error) {
                failure = new IOException("拷贝书源暂不可用，请稍后重试。", error);
            }
        }
        throw failure;
    }

    private static byte[] request(URL url, boolean api, int max, BooleanSupplier cancelled) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) url.openConnection();
        connection.setConnectTimeout(4500);
        connection.setReadTimeout(10000);
        connection.setInstanceFollowRedirects(false);
        connection.setRequestProperty("Accept", api ? "application/json" : "*/*");
        connection.setRequestProperty("User-Agent", api ? "COPY/3.1.1" : "ZhijianReader/0.2");
        if (api) {
            connection.setRequestProperty("source", "copyApp");
            connection.setRequestProperty("platform", "3");
            connection.setRequestProperty("version", "3.1.1");
            connection.setRequestProperty("versioncode", "85");
            connection.setRequestProperty("region", "0");
            connection.setRequestProperty("webp", "1");
            connection.setRequestProperty("Referer", "com.copymanga.app-3.1.1");
        }
        try {
            checkCancelled(cancelled);
            int status = connection.getResponseCode();
            if (status == 401 || status == 403) throw new Locked();
            if (status != 200) throw new IOException("书源请求失败（HTTP " + status + "）。");
            if (connection.getContentLengthLong() > max) throw new IOException("书源文件超过下载大小限制。");
            try (InputStream stream = connection.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[32 * 1024];
                int read;
                while ((read = stream.read(buffer)) != -1) {
                    checkCancelled(cancelled);
                    if (out.size() + read > max) throw new IOException("书源文件超过下载大小限制。");
                    out.write(buffer, 0, read);
                }
                checkCancelled(cancelled);
                return out.toByteArray();
            }
        } finally {
            connection.disconnect();
        }
    }

    private static URL verifiedCdn(String input) throws IOException {
        URL url = new URL(input);
        String host = url.getHost().toLowerCase(Locale.ROOT);
        if (!"https".equals(url.getProtocol()) || url.getUserInfo() != null || (url.getPort() != -1 && url.getPort() != 443)
                || !host.matches("[a-z0-9.-]+\\.(manga(funa|funb|func|fun|copy)\\.(fun|xyz|com|net)|copy-manga\\.com)"))
            throw new IOException("书源返回了未支持的图片或正文域名。");
        return url;
    }

    private static JSONObject child(JSONObject parent, String key) {
        JSONObject child = parent.optJSONObject(key);
        return child != null ? child : parent;
    }

    private static boolean flag(JSONObject value, String key) {
        return value.optBoolean(key) || value.optInt(key) == 1;
    }

    private static void checkUnlocked(JSONObject value) throws Locked {
        if (flag(value, "is_lock") || flag(value, "is_locked")) throw new Locked();
    }

    private static final class Locked extends IOException {
        Locked() { super("这一章节需要书源授权，暂时无法在纸间打开。"); }
    }

    static void checkCancelled(BooleanSupplier cancelled) throws IOException {
        if (cancelled.getAsBoolean()) throw new IOException("已取消下载。");
    }

    static boolean validToken(String value) { return value != null && value.matches("[A-Za-z0-9_-]{1,128}"); }
    private static String token(String value) throws IOException {
        if (!validToken(value)) throw new IOException("书源条目无效。");
        return value;
    }
    private static int readOffset(String value) throws IOException {
        if (value == null) return 0;
        if (!value.matches("[0-9]{1,5}")) throw new IOException("书源页码无效。");
        return Integer.parseInt(value);
    }
    private static String label(String value, String fallback, int max) {
        if (value == null) return fallback;
        String clean = value.replaceAll("[\\p{Cntrl}\\s]+", " ").trim();
        return clean.isEmpty() || "null".equals(clean) ? fallback : clean.substring(0, Math.min(max, clean.length()));
    }
}
