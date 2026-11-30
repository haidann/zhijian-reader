package io.github.haidann.zhijian;

import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

final class Library {
    private static final Object PUBLISH_LOCK = new Object();
    private static boolean cleanedStaging;
    private static final long MAX_BYTES = 350L * 1024 * 1024;
    private static final int MAX_COVER_BASE64 = 220000;
    private static final int MAX_IMAGES = 4000;
    private static final Pattern ID = Pattern.compile("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    private static final Set<String> BOOKS = new HashSet<>(Arrays.asList("mobi", "azw3", "epub", "txt", "cbz",
            "zip", "cbr", "rar", "cb7", "7z", "pdf"));
    private static final Set<String> IMAGES = new HashSet<>(Arrays.asList("jpeg", "jpg", "png", "webp", "gif", "avif"));
    private static final Set<String> ARCHIVES = new HashSet<>(Arrays.asList("cbz", "zip", "cbr", "rar", "cb7", "7z"));
    private final ContentResolver resolver;
    private final File root;
    private final Map<String, PendingArchive> pendingArchives = new HashMap<>();
    private boolean closed;
    private final Map<String, ZipOutputStream> conversions = new HashMap<>();

    boolean beginConversion(String id) {
        synchronized (PUBLISH_LOCK) {
            if (closed || !ID.matcher(id).matches() || conversions.containsKey(id)) return false;
            File dir = new File(root, id);
            try {
                if (!new File(dir, "content").isFile()) return false;
                conversions.put(id, new ZipOutputStream(new FileOutputStream(new File(dir, "converted.tmp"))));
                return true;
            } catch (IOException error) {
                return false;
            }
        }
    }

    boolean conversionPage(String id, String name) {
        synchronized (PUBLISH_LOCK) {
            ZipOutputStream zip = conversions.get(id);
            if (zip == null || !name.matches("[0-9]{4}\\.(jpg|png|gif|webp|avif)")) return false;
            try {
                zip.putNextEntry(new ZipEntry(name));
                return true;
            } catch (IOException error) { return false; }
        }
    }

    boolean conversionChunk(String id, String chunk) {
        synchronized (PUBLISH_LOCK) {
            ZipOutputStream zip = conversions.get(id);
            if (zip == null || chunk == null || chunk.length() > 200000) return false;
            try {
                zip.write(Base64.decode(chunk, Base64.DEFAULT));
                return true;
            } catch (IOException | IllegalArgumentException error) { return false; }
        }
    }

    String finishConversion(String id, String direction, boolean accepted) {
        synchronized (PUBLISH_LOCK) {
            ZipOutputStream zip = conversions.remove(id);
            if (zip == null) return null;
            File dir = new File(root, id);
            File temp = new File(dir, "converted.tmp");
            File converted = new File(dir, "converted");
            File metadata = new File(dir, "book.json");
            File newMetadata = new File(dir, "book.json.tmp");
            boolean published = false;
            try {
                zip.close();
                if (!accepted || closed) return null;
                JSONObject book = new JSONObject(new String(Files.readAllBytes(metadata.toPath()), StandardCharsets.UTF_8));
                if (!"mobi".equals(book.optString("format")) && !"azw3".equals(book.optString("format"))) return null;
                File original = new File(dir, "content");
                try (InputStream input = new FileInputStream(original)) {
                    book.put("sourceSha256", sha256(input));
                }
                book.put("sourceName", book.getString("name"));
                book.put("sourceFormat", book.getString("format"));
                book.put("sourceSize", original.length());
                Files.move(temp.toPath(), converted.toPath(), StandardCopyOption.REPLACE_EXISTING);
                book.put("name", book.getString("name").replaceFirst("\\.[^.]+$", "") + ".cbz");
                book.put("format", "cbz");
                book.put("size", converted.length());
                book.put("contentFile", "converted");
                if ("rtl".equals(direction) || "ltr".equals(direction)) book.put("direction", direction);
                Files.write(newMetadata.toPath(), book.toString().getBytes(StandardCharsets.UTF_8));
                Files.move(newMetadata.toPath(), metadata.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
                published = true;
                new File(dir, "content").delete();
                return book.toString();
            } catch (Exception error) {
                return null;
            } finally {
                temp.delete();
                newMetadata.delete();
                if (!published) converted.delete();
            }
        }
    }

    private static final class PendingArchive {
        final JSONObject book;
        final boolean reuse;

        PendingArchive(JSONObject book, boolean reuse) {
            this.book = book;
            this.reuse = reuse;
        }
    }

    Library(Context context) {
        root = new File(context.getFilesDir(), "books");
        root.mkdirs();
        resolver = context.getContentResolver();
        synchronized (PUBLISH_LOCK) {
            if (!cleanedStaging) {
                File[] abandoned = root.listFiles(file -> file.getName().startsWith(".")
                        && ID.matcher(file.getName().substring(1)).matches());
                if (abandoned != null) for (File file : abandoned) removeTree(file);
                cleanedStaging = true;
            }
        }
    }

    static String extension(String name) {
        int dot = name.lastIndexOf('.');
        return dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    private JSONObject metadata(String id, String name, String format, long size) throws JSONException {
        JSONObject book = new JSONObject();
        book.put("id", id);
        book.put("name", name);
        book.put("format", format);
        book.put("size", size);
        book.put("added", System.currentTimeMillis());
        return book;
    }

    private String nameOf(Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && cursor.getString(0) != null) {
                return cursor.getString(0);
            }
        }
        String path = uri.getLastPathSegment();
        return path == null ? "未命名" : path.substring(path.lastIndexOf('/') + 1);
    }

    JSONObject importFile(Uri uri) throws Exception {
        return importFile(uri, null, false);
    }

    JSONObject openFile(Uri uri, String mime) throws Exception {
        return importFile(uri, mime, true);
    }

    private JSONObject importFile(Uri uri, String mime, boolean reuse) throws Exception {
        if (!"content".equals(uri.getScheme())) throw new IOException("无法读取这个文件来源");
        String name = nameOf(uri);
        String format = extension(name);
        if ("equb".equals(format)) format = "epub";
        if (!BOOKS.contains(format)) {
            String detected = formatForMime(mime == null ? resolver.getType(uri) : mime);
            if ("epub".equals(detected) || (reuse && format.isEmpty() && !detected.isEmpty())) {
                format = detected;
                if (extension(name).isEmpty()) name += "." + format;
            }
        }
        if (!BOOKS.contains(format)) throw new IOException("暂不支持此格式，或文件名缺少扩展名");
        // A repeat open must succeed even when there is no space for another copy.
        if (reuse) {
            JSONObject existing = matchingBook(name, format, uri);
            if (existing != null) return existing;
        }
        String id = UUID.randomUUID().toString();
        File staging = newStaging(id);
        boolean pending = false;
        try {
            File content = new File(staging, "content");
            long size = copy(uri, content, MAX_BYTES);
            JSONObject book = metadata(id, name, format, size);
            synchronized (PUBLISH_LOCK) {
                if (closed) throw new IOException("导入已中断");
                if (reuse) {
                    JSONObject existing = matchingBook(name, format, size, () -> new FileInputStream(content));
                    if (existing != null) return existing;
                }
                if (ARCHIVES.contains(format)) {
                    // The reader validates the same archive index it uses to open the comic.
                    book.put("pendingArchive", true);
                    pendingArchives.put(id, new PendingArchive(book, reuse));
                    pending = true;
                    return book;
                }
                publish(staging, book);
            }
            return book;
        } finally {
            if (!pending) removeTree(staging);
        }
    }

    JSONObject finishArchive(String id, boolean accepted) {
        synchronized (PUBLISH_LOCK) {
            PendingArchive pending = pendingArchives.remove(id);
            if (pending == null) return null;
            File staging = new File(root, "." + id);
            try {
                if (!accepted || closed) return null;
                JSONObject book = pending.book;
                if (pending.reuse) {
                    File content = new File(staging, "content");
                    JSONObject existing = matchingBook(book.getString("name"), book.getString("format"),
                            book.getLong("size"), () -> new FileInputStream(content));
                    if (existing != null) return existing;
                }
                book.remove("pendingArchive");
                publish(staging, book);
                return book;
            } catch (Exception ignored) {
                return null;
            } finally {
                removeTree(staging);
            }
        }
    }

    void close() {
        synchronized (PUBLISH_LOCK) {
            closed = true;
            for (ZipOutputStream zip : conversions.values()) {
                try { zip.close(); } catch (IOException ignored) {}
            }
            conversions.clear();
            for (String id : pendingArchives.keySet()) removeTree(new File(root, "." + id));
            pendingArchives.clear();
        }
    }

    private static String formatForMime(String mime) {
        switch (mime == null ? "" : mime) {
            case "application/vnd.comicbook+zip":
            case "application/x-cbz": return "cbz";
            case "application/vnd.comicbook-rar":
            case "application/vnd.comicbook+rar":
            case "application/x-cbr": return "cbr";
            case "application/vnd.comicbook+7z":
            case "application/x-cb7": return "cb7";
            case "application/zip":
            case "application/x-zip-compressed": return "zip";
            case "application/vnd.rar":
            case "application/rar":
            case "application/x-rar":
            case "application/x-rar-compressed": return "rar";
            case "application/x-7z-compressed": return "7z";
            case "application/pdf": return "pdf";
            case "application/epub+zip":
            case "application/x-epub+zip": return "epub";
            case "application/x-mobipocket-ebook": return "mobi";
            case "application/vnd.amazon.ebook": return "azw3";
            case "text/plain": return "txt";
            default: return "";
        }
    }

    @FunctionalInterface
    private interface FileStream { InputStream open() throws IOException; }

    private JSONObject matchingBook(String name, String format, Uri uri) throws JSONException {
        long size = -1;
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) size = cursor.getLong(0);
        } catch (RuntimeException ignored) {
            // Some providers expose a stream but do not expose its size.
        }
        return matchingBook(name, format, size, () -> resolver.openInputStream(uri));
    }

    private JSONObject matchingBook(String name, String format, long size, FileStream source) throws JSONException {
        JSONArray items = new JSONArray(list());
        for (int index = 0; index < items.length(); index++) {
            JSONObject item = items.getJSONObject(index);
            if (name.equals(item.optString("sourceName")) && format.equals(item.optString("sourceFormat"))
                    && (size < 0 || size == item.optLong("sourceSize"))) {
                try (InputStream input = source.open()) {
                    if (input != null && item.optString("sourceSha256").equals(sha256(input))) return item;
                } catch (IOException ignored) {}
            }
            if ((size >= 0 && size != item.optLong("size")) || !name.equals(item.optString("name"))
                    || !format.equals(item.optString("format"))) continue;
            try {
                if (sameFile(source, file(item.getString("id"), "content"))) return item;
            } catch (IOException ignored) {
                // A book removed or damaged while importing is not a match.
            }
        }
        return null;
    }

    private static String sha256(InputStream input) throws IOException {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[65536];
            int count;
            while ((count = input.read(buffer)) != -1) digest.update(buffer, 0, count);
            StringBuilder result = new StringBuilder();
            for (byte value : digest.digest()) result.append(String.format(Locale.ROOT, "%02x", value & 255));
            return result.toString();
        } catch (NoSuchAlgorithmException error) {
            throw new IOException(error);
        }
    }

    private static boolean sameFile(FileStream left, File right) throws IOException {
        long size = right.length();
        try (InputStream source = left.open();
                DataInputStream b = new DataInputStream(new FileInputStream(right))) {
            if (source == null) return false;
            DataInputStream a = new DataInputStream(source);
            byte[] first = new byte[65536];
            byte[] second = new byte[65536];
            for (long remaining = size; remaining > 0; remaining -= first.length) {
                int count = (int) Math.min(first.length, remaining);
                a.readFully(first, 0, count);
                b.readFully(second, 0, count);
                if (!Arrays.equals(first, second)) return false;
            }
            return a.read() == -1;
        }
    }

    JSONObject importFolder(Uri tree) throws Exception {
        String treeId = DocumentsContract.getTreeDocumentId(tree);
        Uri document = DocumentsContract.buildDocumentUriUsingTree(tree, treeId);
        String id = UUID.randomUUID().toString();
        File staging = newStaging(id);
        try {
            JSONArray images = new JSONArray();
            long size = collectImages(tree, treeId, "", staging, images, 0, MAX_BYTES);
            if (images.length() == 0) throw new IOException("目录里没有可读取的漫画图片");
            JSONObject book = metadata(id, nameOf(document), "folder", size);
            book.put("pages", images);
            publish(staging, book);
            return book;
        } finally {
            removeTree(staging);
        }
    }

    private long collectImages(Uri tree, String parent, String prefix, File target,
            JSONArray images, int depth, long remaining) throws Exception {
        if (depth > 16) throw new IOException("目录层级过深");
        String[] columns = {DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE};
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent);
        long copied = 0;
        try (Cursor cursor = resolver.query(children, columns, null, null, null)) {
            if (cursor == null) throw new IOException("无法访问这个目录");
            while (cursor.moveToNext()) {
                String child = cursor.getString(0);
                String name = cursor.getString(1);
                if (name == null || name.startsWith(".")) continue;
                String mime = cursor.getString(2);
                String format = extension(name);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    copied += collectImages(tree, child, prefix + name + "/", target, images,
                            depth + 1, remaining - copied);
                } else if (IMAGES.contains(format)) {
                    if (images.length() >= MAX_IMAGES) throw new IOException("图片数量超过 4000 张");
                    String stored = images.length() + "." + format;
                    Uri source = DocumentsContract.buildDocumentUriUsingTree(tree, child);
                    copied += copy(source, new File(target, stored), remaining - copied);
                    images.put(new JSONObject().put("file", stored).put("path", prefix + name));
                }
            }
        }
        return copied;
    }

    private File newStaging(String id) throws IOException {
        File staging = new File(root, "." + id);
        if (!staging.mkdir()) throw new IOException("无法在设备上创建书籍数据");
        return staging;
    }

    private void publish(File staging, JSONObject book) throws Exception {
        Files.write(new File(staging, "book.json").toPath(), book.toString().getBytes(StandardCharsets.UTF_8));
        if (!staging.renameTo(new File(root, book.getString("id")))) throw new IOException("无法保存书籍");
    }

    private long copy(Uri uri, File target, long limit) throws IOException {
        long size = 0;
        try (InputStream in = resolver.openInputStream(uri); FileOutputStream out = new FileOutputStream(target)) {
            if (in == null) throw new IOException("文件已移动或无法读取");
            byte[] buffer = new byte[65536];
            int count;
            while ((count = in.read(buffer)) != -1) {
                size += count;
                if (size > limit) throw new IOException("超过单项 350 MB 测试版导入上限");
                out.write(buffer, 0, count);
            }
        }
        if (size == 0) throw new IOException("文件为空");
        return size;
    }

    String list() {
        JSONArray items = new JSONArray();
        File[] dirs = root.listFiles(file -> file.isDirectory() && ID.matcher(file.getName()).matches());
        if (dirs == null) return items.toString();
        for (File dir : dirs) {
            try (FileInputStream in = new FileInputStream(new File(dir, "book.json"))) {
                byte[] bytes = new byte[(int) in.getChannel().size()];
                int offset = 0;
                while (offset < bytes.length) {
                    int count = in.read(bytes, offset, bytes.length - offset);
                    if (count == -1) break;
                    offset += count;
                }
                JSONObject book = new JSONObject(new String(bytes, 0, offset, StandardCharsets.UTF_8));
                if (new File(dir, "cover.jpg").isFile()) book.put("cover", "image");
                else if (new File(dir, "cover.none").isFile()) book.put("cover", "none");
                items.put(book);
            } catch (IOException | JSONException ignored) {
                // A damaged item must not prevent the rest of the shelf from opening.
            }
        }
        return items.toString();
    }

    boolean saveCover(String id, String base64) {
        if (id == null || !ID.matcher(id).matches()
                || (base64 != null && base64.length() > MAX_COVER_BASE64)) return false;
        File dir = new File(root, id);
        synchronized (PUBLISH_LOCK) {
            if (closed || !new File(dir, "book.json").isFile()) return false;
            File cover = new File(dir, "cover.jpg");
            if (cover.isFile()) return true;
            File temp = new File(dir, "cover.tmp");
            try {
                if (base64 == null) {
                    new File(dir, "cover.none").createNewFile();
                } else {
                    byte[] jpeg = Base64.decode(base64, Base64.NO_WRAP);
                    if (jpeg.length < 4 || (jpeg[0] & 255) != 255 || (jpeg[1] & 255) != 216) return false;
                    Files.write(temp.toPath(), jpeg);
                    Files.move(temp.toPath(), cover.toPath(), StandardCopyOption.ATOMIC_MOVE);
                }
                return true;
            } catch (IOException | IllegalArgumentException error) {
                return false;
            } finally {
                temp.delete();
            }
        }
    }

    File file(String id, String name) throws IOException {
        if (!ID.matcher(id).matches() || !name.matches("content|cover\\.jpg|[0-9]{1,4}\\.(jpg|jpeg|png|webp|gif|avif)")) {
            throw new IOException("Unknown book resource");
        }
        File file = new File(new File(root, id), name);
        if ("content".equals(name) && file.isFile()) {
            File metadata = new File(new File(root, id), "book.json");
            try {
                JSONObject book = new JSONObject(new String(Files.readAllBytes(metadata.toPath()), StandardCharsets.UTF_8));
                if ("converted".equals(book.optString("contentFile"))) file = new File(new File(root, id), "converted");
            } catch (IOException | JSONException ignored) {}
        } else if ("content".equals(name)) {
            File converted = new File(new File(root, id), "converted");
            if (converted.isFile()) file = converted;
        }
        if ("content".equals(name) && !file.isFile()) {
            synchronized (PUBLISH_LOCK) {
                file = pendingArchives.containsKey(id) ? new File(new File(root, "." + id), name)
                        : new File(new File(root, id), name);
            }
        }
        if (!file.isFile()) throw new IOException("Book resource is missing");
        return file;
    }

    boolean remove(String id) {
        if (!ID.matcher(id).matches()) return false;
        File dir = new File(root, id);
        File tombstone = new File(root, "." + id + ".deleted");
        if (!dir.renameTo(tombstone)) return false;
        removeTree(tombstone);
        return true;
    }

    private void removeTree(File path) {
        File[] children = path.listFiles();
        if (children != null) for (File child : children) removeTree(child);
        path.delete();
    }
}
