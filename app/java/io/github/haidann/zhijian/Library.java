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
        if (!"content".equals(uri.getScheme())) throw new IOException("无法读取这个文件来源");
        String name = nameOf(uri);
        String format = extension(name);
        if (!BOOKS.contains(format)) throw new IOException("暂不支持此格式，或文件名缺少扩展名");
        String id = UUID.randomUUID().toString();
        File staging = newStaging(id);
        try {
            long size = copy(uri, new File(staging, "content"), MAX_BYTES);
            JSONObject book = metadata(id, name, format, size);
            publish(staging, book);
            return book;
        } finally {
            removeTree(staging);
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
