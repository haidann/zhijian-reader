package io.github.haidann.zhijian;

import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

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
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;

final class Library {
    private static final Object PUBLISH_LOCK = new Object();
    private static final long MAX_BYTES = 350L * 1024 * 1024;
    private static final int MAX_IMAGES = 4000;
    private static final Pattern ID = Pattern.compile("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    private static final Set<String> BOOKS = new HashSet<>(Arrays.asList("mobi", "azw3", "epub", "txt", "cbz",
            "zip", "cbr", "rar", "cb7", "7z", "pdf"));
    private static final Set<String> IMAGES = new HashSet<>(Arrays.asList("jpeg", "jpg", "png", "webp", "gif", "avif"));
    private final ContentResolver resolver;
    private final File root;

    Library(Context context) {
        root = new File(context.getFilesDir(), "books");
        root.mkdirs();
        resolver = context.getContentResolver();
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
        if (reuse && format.isEmpty()) {
            format = formatForMime(mime == null ? resolver.getType(uri) : mime);
            if (!format.isEmpty()) name += "." + format;
        }
        if (!BOOKS.contains(format)) throw new IOException("暂不支持此格式，或文件名缺少扩展名");
        String id = UUID.randomUUID().toString();
        File staging = newStaging(id);
        try {
            File content = new File(staging, "content");
            long size = copy(uri, content, MAX_BYTES);
            JSONObject book = metadata(id, name, format, size);
            synchronized (PUBLISH_LOCK) {
                if (reuse) {
                    JSONObject existing = matchingBook(book, content);
                    if (existing != null) return existing;
                }
                publish(staging, book);
            }
            return book;
        } finally {
            removeTree(staging);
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
            case "application/epub+zip": return "epub";
            case "application/x-mobipocket-ebook": return "mobi";
            case "application/vnd.amazon.ebook": return "azw3";
            case "text/plain": return "txt";
            default: return "";
        }
    }

    private JSONObject matchingBook(JSONObject book, File staged) throws JSONException {
        JSONArray items = new JSONArray(list());
        long size = book.getLong("size");
        String name = book.getString("name");
        String format = book.getString("format");
        for (int index = 0; index < items.length(); index++) {
            JSONObject item = items.getJSONObject(index);
            if (size != item.optLong("size") || !name.equals(item.optString("name"))
                    || !format.equals(item.optString("format"))) continue;
            try {
                if (sameFile(staged, file(item.getString("id"), "content"), size)) return item;
            } catch (IOException ignored) {
                // A book removed or damaged while importing is not a match.
            }
        }
        return null;
    }

    private static boolean sameFile(File left, File right, long size) throws IOException {
        if (right.length() != size) return false;
        try (DataInputStream a = new DataInputStream(new FileInputStream(left));
                DataInputStream b = new DataInputStream(new FileInputStream(right))) {
            byte[] first = new byte[65536];
            byte[] second = new byte[65536];
            for (long remaining = size; remaining > 0; remaining -= first.length) {
                int count = (int) Math.min(first.length, remaining);
                a.readFully(first, 0, count);
                b.readFully(second, 0, count);
                if (!Arrays.equals(first, second)) return false;
            }
            return true;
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
                items.put(new JSONObject(new String(bytes, 0, offset, StandardCharsets.UTF_8)));
            } catch (IOException | JSONException ignored) {
                // A damaged item must not prevent the rest of the shelf from opening.
            }
        }
        return items.toString();
    }

    File file(String id, String name) throws IOException {
        if (!ID.matcher(id).matches() || !name.matches("content|[0-9]{1,4}\\.(jpg|jpeg|png|webp|gif|avif)")) {
            throw new IOException("Unknown book resource");
        }
        File file = new File(new File(root, id), name);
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
