package io.github.haidann.zhijian;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class WenkuSource {
    private static final String ORIGIN = "https://www.wenku8.net";
    private static final String SEARCH = "/modules/article/search.php";
    private static final int MAX_PAGE_BYTES = 512 * 1024;
    private static final Pattern BOOK = Pattern.compile("[1-9][0-9]{0,8}");
    private static final Pattern NOVEL = Pattern.compile("/novel/[0-9]{1,6}/[1-9][0-9]{0,8}/(?:index|[1-9][0-9]{0,9})\\.htm");
    private static final Pattern CHARSET = Pattern.compile("charset\\s*=\\s*[\"']?([a-zA-Z0-9_-]+)", Pattern.CASE_INSENSITIVE);

    private WenkuSource() {}

    static String website(String bookId) {
        return ORIGIN + (BOOK.matcher(bookId).matches() ? "/book/" + bookId + ".htm" : "/index.php");
    }

    static String load(String action, String input) throws IOException {
        String path;
        switch (action) {
            case "recent":
                path = "/index.php";
                break;
            case "search":
                if (input.isEmpty() || input.length() > 80) throw new SourceError("请输入 1 到 80 个字的书名。");
                path = SEARCH + "?searchtype=articlename&searchkey=" + URLEncoder.encode(input, "GBK");
                break;
            case "detail":
                if (!BOOK.matcher(input).matches()) throw new SourceError("文库8书号无效。");
                path = "/book/" + input + ".htm";
                break;
            case "catalog":
            case "chapter":
                boolean catalogue = "catalog".equals(action);
                if (!NOVEL.matcher(input).matches() || catalogue != input.endsWith("/index.htm")) {
                    throw new SourceError("文库8目录或章节链接无效。");
                }
                path = input;
                break;
            default:
                throw new SourceError("未识别的在线书库操作。");
        }
        try {
            return fetch(new URL(ORIGIN + path));
        } catch (SocketTimeoutException error) {
            throw new SourceError("文库8响应超时，请稍后重试。");
        }
    }

    private static String fetch(URL initial) throws IOException {
        URL address = initial;
        for (int redirect = 0; redirect <= 2; redirect++) {
            HttpURLConnection connection = (HttpURLConnection) address.openConnection();
            connection.setConnectTimeout(9000);
            connection.setReadTimeout(10000);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setRequestProperty("Accept", "text/html,application/xhtml+xml");
            connection.setRequestProperty("User-Agent", "ZhijianReader/0.2.0");
            try {
                int status = connection.getResponseCode();
                if (status >= 300 && status < 400) {
                    String location = connection.getHeaderField("Location");
                    if (location == null) throw new SourceError("文库8返回了无效跳转。");
                    address = new URL(address, location);
                    verifyRedirect(address);
                    continue;
                }
                if (status == 401) throw loginRequired();
                if (status == 403) throw new SourceError("文库8拒绝了本次访问（403）。可在浏览器打开原站。");
                if (status == 404) throw new SourceError("文库8没有找到这个页面。");
                if (status == 429) throw new SourceError("文库8暂时限制了访问，请稍后重试。");
                if (status != 200) throw new SourceError("文库8暂时没有返回页面（" + status + "）。");
                String contentType = connection.getContentType();
                if (contentType != null && !(contentType.contains("text/") || contentType.contains("xhtml"))) {
                    throw new SourceError("文库8返回了无法读取的页面格式。");
                }
                try (InputStream stream = connection.getInputStream()) {
                    return decode(readPage(stream), contentType);
                }
            } finally {
                connection.disconnect();
            }
        }
        throw new SourceError("文库8页面跳转过多，可在浏览器打开原站。");
    }

    private static void verifyRedirect(URL address) throws SourceError {
        String path = address.getPath();
        if (!"https".equals(address.getProtocol()) || !"www.wenku8.net".equalsIgnoreCase(address.getHost())
                || (address.getPort() != -1 && address.getPort() != 443) || address.getUserInfo() != null) {
            throw new SourceError("文库8跳转到了其他地址，可在浏览器打开原站。");
        }
        if ("/login.php".equals(path)) throw loginRequired();
        if (!(SEARCH.equals(path) || "/index.php".equals(path) || "/".equals(path)
                || path.matches("/book/[1-9][0-9]{0,8}\\.htm") || NOVEL.matcher(path).matches())) {
            throw new SourceError("文库8要求在原站继续操作。");
        }
    }

    private static SourceError loginRequired() {
        return new SourceError("文库8要求登录。请在网站搜索，再把书页链接贴到纸间。");
    }

    private static byte[] readPage(InputStream stream) throws IOException {
        ByteArrayOutputStream buffer = new ByteArrayOutputStream();
        byte[] block = new byte[8192];
        int length;
        while ((length = stream.read(block)) != -1) {
            if (buffer.size() + length > MAX_PAGE_BYTES) throw new SourceError("网页超过单次读取上限。");
            buffer.write(block, 0, length);
        }
        return buffer.toByteArray();
    }

    private static String decode(byte[] raw, String contentType) {
        String head = new String(raw, 0, Math.min(raw.length, 4096), StandardCharsets.ISO_8859_1);
        Matcher declared = CHARSET.matcher(head);
        if (!declared.find()) {
            declared = CHARSET.matcher(contentType == null ? "" : contentType);
            if (!declared.find()) declared = null;
        }
        if (declared != null) {
            try {
                return new String(raw, Charset.forName(declared.group(1)));
            } catch (IllegalArgumentException ignored) {
                // Older pages sometimes declare an encoding alias unavailable on Android.
            }
        }
        try {
            return StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(raw)).toString();
        } catch (CharacterCodingException error) {
            return new String(raw, Charset.forName("GB18030"));
        }
    }

    static final class SourceError extends IOException {
        SourceError(String message) { super(message); }
    }
}
