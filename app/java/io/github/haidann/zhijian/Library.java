package io.github.haidann.zhijian;

import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.DataInputStream;
import java.io.File;
import java.io.FileDescriptor;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiConsumer;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import java.util.zip.Deflater;

final class Library {
    private static final Object PUBLISH_LOCK = new Object();
    private static final Set<File> ACTIVE_WRITES = new HashSet<>();
    private static final long MAX_BYTES = 350L * 1024 * 1024;
    private static final long MAX_IMAGE_BYTES = 36L * 1024 * 1024;
    private static final long MAX_METADATA_BYTES = 4L * 1024 * 1024;
    private static final BooleanSupplier NEVER_CANCELLED = () -> false;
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
    private volatile boolean closed;
    private final Map<String, Conversion> conversions = new HashMap<>();

    private static final class Conversion implements AutoCloseable {
        final File temp;
        final FileOutputStream file;
        final ZipOutputStream zip;
        final int pages;
        int page;
        long remaining;
        long pageOffset;
        long bytes;
        boolean failed;
        boolean finished;

        Conversion(File temp, int pages) throws IOException {
            this.temp = temp;
            this.pages = pages;
            file = new FileOutputStream(temp);
            zip = new ZipOutputStream(file);
            zip.setLevel(Deflater.NO_COMPRESSION);
        }

        boolean fail() { failed = true; return false; }

        @Override public void close() {
            try { zip.close(); } catch (IOException ignored) {}
            temp.delete();
        }
    }

    static boolean validId(String id) { return id != null && ID.matcher(id).matches(); }

    boolean beginConversion(String id, int count) {
        if (!validId(id) || count < 1 || count > MAX_IMAGES) return false;
        synchronized (PUBLISH_LOCK) {
            File dir = new File(root, id);
            if (closed || ACTIVE_WRITES.contains(dir)) return false;
            try {
                String format = readMetadata(dir).optString("format");
                if (!("mobi".equals(format) || "azw3".equals(format)) || !new File(dir, "content").isFile()) return false;
                conversions.put(id, new Conversion(new File(dir, "converted.tmp"), count));
                ACTIVE_WRITES.add(dir);
                return true;
            } catch (IOException | JSONException error) {
                return false;
            }
        }
    }

    private Conversion conversion(String id) {
        synchronized (PUBLISH_LOCK) { return validId(id) ? conversions.get(id) : null; }
    }

    boolean conversionPage(String id, int page, String suffix, long size) {
        Conversion state = conversion(id);
        if (state == null) return false;
        synchronized (state) {
            if (state.failed || page != state.page + 1 || page > state.pages || state.remaining != 0
                    || suffix == null || !suffix.matches("jpg|png|gif|webp|avif")
                    || size < 1 || size > MAX_IMAGE_BYTES || state.bytes + size > MAX_BYTES) return state.fail();
            try {
                state.zip.putNextEntry(new ZipEntry(String.format(Locale.ROOT, "%04d.%s", page, suffix)));
                state.page = page;
                state.remaining = size;
                state.pageOffset = 0;
                return true;
            } catch (IOException error) { return state.fail(); }
        }
    }

    boolean conversionChunk(String id, int page, long offset, String chunk) {
        Conversion state = conversion(id);
        if (state == null) return false;
        synchronized (state) {
            if (state.failed || page != state.page || offset != state.pageOffset || state.remaining < 1
                    || chunk == null || chunk.isEmpty() || chunk.length() > 131072) return state.fail();
            try {
                byte[] bytes = Base64.decode(chunk, Base64.DEFAULT);
                if (bytes.length < 1 || bytes.length > state.remaining) return state.fail();
                state.zip.write(bytes);
                state.remaining -= bytes.length;
                state.pageOffset += bytes.length;
                state.bytes += bytes.length;
                if (state.remaining == 0) state.zip.closeEntry();
                return true;
            } catch (IOException | IllegalArgumentException error) { return state.fail(); }
        }
    }

    String finishConversion(String id, String direction, boolean accepted) {
        Conversion state = conversion(id);
        if (state == null) return null;
        synchronized (state) {
            if (state.finished) return null;
            state.finished = true;
            File dir = new File(root, id);
            File converted = new File(dir, "converted");
            File metadata = new File(dir, "book.json");
            File newMetadata = new File(dir, "book.json.tmp");
            boolean published = false;
            boolean moved = false;
            try {
                if (!accepted || state.failed || state.page != state.pages || state.remaining != 0) return null;
                state.zip.finish();
                state.file.getFD().sync();
                state.zip.close();
                JSONObject book = readMetadata(dir);
                if (!"mobi".equals(book.optString("format")) && !"azw3".equals(book.optString("format"))) return null;
                File original = new File(dir, "content");
                String hash = book.optString("contentSha256");
                if (hash.isEmpty()) {
                    try (InputStream input = new FileInputStream(original)) { hash = sha256(input); }
                }
                book.put("sourceSha256", hash);
                book.remove("contentSha256");
                book.put("sourceName", book.getString("name"));
                book.put("sourceFormat", book.getString("format"));
                book.put("sourceSize", original.length());
                book.put("name", book.getString("name").replaceFirst("\\.[^.]+$", "") + ".cbz");
                book.put("format", "cbz");
                book.put("size", state.temp.length());
                book.put("contentFile", "converted");
                if ("rtl".equals(direction) || "ltr".equals(direction)) book.put("direction", direction);
                writeSynced(newMetadata, book.toString());
                synchronized (PUBLISH_LOCK) {
                    if (closed || conversions.get(id) != state) return null;
                    Files.move(state.temp.toPath(), converted.toPath(), StandardCopyOption.ATOMIC_MOVE);
                    moved = true;
                    syncDirectory(dir);
                    Files.move(newMetadata.toPath(), metadata.toPath(), StandardCopyOption.ATOMIC_MOVE);
                    published = true;
                    if (syncPublishedDirectory(dir)) original.delete();
                }
                return book.toString();
            } catch (Exception error) {
                Log.w("Zhijian", "Could not publish converted book", error);
                return null;
            } finally {
                state.fail();
                state.close();
                newMetadata.delete();
                if (moved && !published) converted.delete();
                synchronized (PUBLISH_LOCK) {
                    conversions.remove(id, state);
                    ACTIVE_WRITES.remove(dir);
                }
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
    }

    void cleanInterruptedWrites() {
        File[] dirs = root.listFiles(File::isDirectory);
        if (dirs == null) return;
        for (File dir : dirs) {
            String name = dir.getName();
            synchronized (PUBLISH_LOCK) {
                if (ACTIVE_WRITES.contains(dir)) continue;
                if (validId(name)) {
                    cleanBookDirectory(dir);
                    continue;
                }
            }
            if (name.startsWith(".") && validId(name.substring(1).replaceFirst("\\.deleted$", ""))) removeTree(dir);
        }
    }

    private void cleanBookDirectory(File dir) {
        new File(dir, "converted.tmp").delete();
        new File(dir, "book.json.tmp").delete();
        new File(dir, "cover.tmp").delete();
        File original = new File(dir, "content");
        File converted = new File(dir, "converted");
        if (!original.isFile() || !converted.isFile()) return;
        try {
            JSONObject book = readMetadata(dir);
            if ("converted".equals(book.optString("contentFile"))) {
                if (converted.length() == book.optLong("size") && syncPublishedDirectory(dir)) original.delete();
            } else if (original.length() == book.optLong("size")) converted.delete();
        } catch (IOException | JSONException ignored) {
            // Keep both copies when the index cannot identify the published one.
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

    String displayName(Uri uri, boolean folder) {
        try {
            return nameOf(folder ? DocumentsContract.buildDocumentUriUsingTree(uri, DocumentsContract.getTreeDocumentId(uri)) : uri);
        } catch (RuntimeException error) {
            return folder ? "所选目录" : "所选文件";
        }
    }

    JSONObject importFile(Uri uri) throws Exception {
        return importFile(uri, NEVER_CANCELLED);
    }

    JSONObject importFile(Uri uri, BooleanSupplier cancelled) throws Exception {
        return importFile(uri, null, false, cancelled);
    }

    JSONObject openFile(Uri uri, String mime) throws Exception {
        return importFile(uri, mime, true, NEVER_CANCELLED);
    }

    JSONObject saveOnline(CopyCatalog.Chapter chapter, BooleanSupplier cancelled,
            BiConsumer<Integer, Integer> progress) throws Exception {
        File dir = new File(root, chapter.id);
        if (dir.isDirectory()) return existingOnline(chapter.id);
        File staging = newStaging(chapter.id);
        try {
            File content = new File(staging, "content");
            try (FileOutputStream file = new FileOutputStream(content)) {
                if (chapter.manga) {
                    long size = 0;
                    progress.accept(0, chapter.pages.size());
                    try (ZipOutputStream archive = new ZipOutputStream(file)) {
                        archive.setLevel(Deflater.NO_COMPRESSION);
                        for (int i = 0; i < chapter.pages.size(); i++) {
                            checkCancelled(cancelled);
                            CopyCatalog.Data image = CopyCatalog.image(chapter, i, cancelled);
                            size += image.bytes.length;
                            if (size > MAX_BYTES) throw new IOException("漫画超过 350 MB，请选择较短的章节。");
                            archive.putNextEntry(new ZipEntry(String.format(Locale.ROOT, "%04d.%s", i + 1, image.suffix())));
                            archive.write(image.bytes);
                            archive.closeEntry();
                            progress.accept(i + 1, chapter.pages.size());
                        }
                        archive.finish();
                        file.getFD().sync();
                    }
                } else {
                    progress.accept(0, 1);
                    file.write(CopyCatalog.text(chapter, cancelled).bytes);
                    file.getFD().sync();
                    progress.accept(1, 1);
                }
            }
            if (content.length() > MAX_BYTES) throw new IOException("漫画超过 350 MB。");
            JSONObject book = metadata(chapter.id, chapter.filename(), chapter.manga ? "cbz" : "txt", content.length())
                    .put("source", "copycopy");
            if (chapter.strip) book.put("strip", true);
            synchronized (PUBLISH_LOCK) {
                checkCancelled(cancelled);
                if (dir.isDirectory()) return existingOnline(chapter.id);
                publish(staging, book);
            }
            return book;
        } finally {
            discardStaging(staging);
        }
    }

    private JSONObject existingOnline(String id) throws IOException {
        JSONObject book = downloaded(id);
        if (book == null) throw new IOException("书架中的旧下载已损坏，请移除该书后重试。");
        return book;
    }

    JSONObject downloaded(String id) {
        if (!validId(id)) return null;
        try {
            File dir = new File(root, id);
            JSONObject book = readMetadata(dir);
            File content = bookContent(dir, book);
            return "copycopy".equals(book.optString("source")) && content.isFile()
                    && content.length() == book.optLong("size") ? book : null;
        } catch (IOException | JSONException missing) {
            return null;
        }
    }

    private JSONObject importFile(Uri uri, String mime, boolean reuse, BooleanSupplier cancelled) throws Exception {
        checkCancelled(cancelled);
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
            MessageDigest digest = newDigest();
            long size = copy(uri, content, MAX_BYTES, "txt".equals(format), digest, cancelled);
            JSONObject book = metadata(id, name, format, size);
            book.put("contentSha256", digestHex(digest));
            synchronized (PUBLISH_LOCK) {
                checkCancelled(cancelled);
                if (closed) throw new IOException("导入已中断");
                if (reuse) {
                    JSONObject existing = matchingDigest(book);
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
            if (!pending) discardStaging(staging);
        }
    }

    JSONObject finishArchive(String id, boolean accepted) {
        if (!accepted) {
            cancelArchive(id);
            return null;
        }
        if (!validId(id)) return null;
        File staging = new File(root, "." + id);
        PendingArchive pending = null;
        try {
            synchronized (PUBLISH_LOCK) {
                pending = pendingArchives.remove(id);
                if (pending == null) return null;
                if (closed) return null;
                JSONObject book = pending.book;
                if (pending.reuse) {
                    JSONObject existing = matchingDigest(book);
                    if (existing != null) return existing;
                }
                book.remove("pendingArchive");
                publish(staging, book);
                return book;
            }
        } catch (Exception error) {
            Log.w("Zhijian", "Could not publish comic import", error);
            return null;
        } finally {
            if (pending != null) discardStaging(staging);
        }
    }

    void cancelArchive(String id) {
        if (!validId(id)) return;
        PendingArchive pending;
        synchronized (PUBLISH_LOCK) { pending = pendingArchives.remove(id); }
        if (pending != null) discardStaging(new File(root, "." + id));
    }

    void cancelTransfers() {
        List<String> archives;
        List<String> converting;
        synchronized (PUBLISH_LOCK) {
            archives = new ArrayList<>(pendingArchives.keySet());
            converting = new ArrayList<>(conversions.keySet());
        }
        for (String id : archives) cancelArchive(id);
        for (String id : converting) finishConversion(id, "", false);
    }

    void stopImports() { closed = true; }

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
        String hash = null;
        for (int index = 0; index < items.length(); index++) {
            JSONObject item = items.getJSONObject(index);
            if (item.optBoolean("damaged")) continue;
            boolean converted = matchesSource(item, name, format, size);
            boolean sameTitle = matchesBook(item, name, format, size);
            if (!converted && !sameTitle) continue;
            String stored = item.optString(converted ? "sourceSha256" : "contentSha256");
            if (!stored.isEmpty()) {
                if (hash == null) {
                    try (InputStream input = source.open()) { hash = input == null ? "" : sha256(input); }
                    catch (IOException ignored) { hash = ""; }
                }
                if (stored.equals(hash)) return item;
                continue;
            }
            try {
                if (sameTitle && sameFile(source, file(item.getString("id"), "content"))) return item;
            } catch (IOException ignored) {
                // A book removed or damaged while importing is not a match.
            }
        }
        return null;
    }

    private JSONObject matchingDigest(JSONObject book) throws JSONException {
        String name = book.getString("name");
        String format = book.getString("format");
        long size = book.getLong("size");
        String hash = book.getString("contentSha256");
        JSONArray items = new JSONArray(list());
        for (int index = 0; index < items.length(); index++) {
            JSONObject item = items.getJSONObject(index);
            if (item.optBoolean("damaged")) continue;
            if ((matchesSource(item, name, format, size) && hash.equals(item.optString("sourceSha256")))
                    || (matchesBook(item, name, format, size) && hash.equals(item.optString("contentSha256")))) return item;
        }
        return null;
    }

    private static boolean matchesSource(JSONObject item, String name, String format, long size) {
        return name.equals(item.optString("sourceName")) && format.equals(item.optString("sourceFormat"))
                && (size < 0 || size == item.optLong("sourceSize", -1));
    }

    private static boolean matchesBook(JSONObject item, String name, String format, long size) {
        return name.equals(item.optString("name")) && format.equals(item.optString("format"))
                && (size < 0 || size == item.optLong("size", -1));
    }

    private static String sha256(InputStream input) throws IOException {
        MessageDigest digest = newDigest();
        byte[] buffer = new byte[65536];
        long size = 0;
        int count;
        while ((count = input.read(buffer)) != -1) {
            size += count;
            if (size > MAX_BYTES) throw new IOException("File is too large to compare");
            digest.update(buffer, 0, count);
        }
        return digestHex(digest);
    }

    private static MessageDigest newDigest() throws IOException {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException error) {
            throw new IOException(error);
        }
    }

    private static String digestHex(MessageDigest digest) {
        StringBuilder result = new StringBuilder();
        for (byte value : digest.digest()) result.append(String.format(Locale.ROOT, "%02x", value & 255));
        return result.toString();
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

    JSONObject importFolder(Uri tree, BooleanSupplier cancelled) throws Exception {
        checkCancelled(cancelled);
        String treeId = DocumentsContract.getTreeDocumentId(tree);
        Uri document = DocumentsContract.buildDocumentUriUsingTree(tree, treeId);
        String id = UUID.randomUUID().toString();
        File staging = newStaging(id);
        try {
            JSONArray images = new JSONArray();
            long size = collectImages(tree, treeId, "", staging, images, 0, MAX_BYTES, cancelled);
            if (images.length() == 0) throw new IOException("目录里没有可读取的漫画图片");
            JSONObject book = metadata(id, nameOf(document), "folder", size);
            book.put("pages", images);
            synchronized (PUBLISH_LOCK) {
                checkCancelled(cancelled);
                if (closed) throw new IOException("导入已中断");
                publish(staging, book);
            }
            return book;
        } finally {
            discardStaging(staging);
        }
    }

    private long collectImages(Uri tree, String parent, String prefix, File target,
            JSONArray images, int depth, long remaining, BooleanSupplier cancelled) throws Exception {
        if (depth > 16) throw new IOException("目录层级过深");
        String[] columns = {DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE};
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent);
        long copied = 0;
        try (Cursor cursor = resolver.query(children, columns, null, null, null)) {
            if (cursor == null) throw new IOException("无法访问这个目录");
            while (cursor.moveToNext()) {
                checkCancelled(cancelled);
                String child = cursor.getString(0);
                String name = cursor.getString(1);
                if (name == null || name.startsWith(".")) continue;
                String mime = cursor.getString(2);
                String format = extension(name);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                    copied += collectImages(tree, child, prefix + name + "/", target, images,
                            depth + 1, remaining - copied, cancelled);
                } else if (IMAGES.contains(format)) {
                    if (images.length() >= MAX_IMAGES) throw new IOException("图片数量超过 4000 张");
                    String stored = images.length() + "." + format;
                    Uri source = DocumentsContract.buildDocumentUriUsingTree(tree, child);
                    copied += copy(source, new File(target, stored), Math.min(MAX_IMAGE_BYTES, remaining - copied), false, null, cancelled);
                    images.put(new JSONObject().put("file", stored).put("path", prefix + name));
                }
            }
        }
        return copied;
    }

    private File newStaging(String id) throws IOException {
        File staging = new File(root, "." + id);
        synchronized (PUBLISH_LOCK) {
            if (closed || !staging.mkdir()) throw new IOException("无法在设备上创建书籍数据");
            ACTIVE_WRITES.add(staging);
        }
        return staging;
    }

    private void discardStaging(File staging) {
        try {
            removeTree(staging);
        } finally {
            synchronized (PUBLISH_LOCK) { ACTIVE_WRITES.remove(staging); }
        }
    }

    private void publish(File staging, JSONObject book) throws Exception {
        writeSynced(new File(staging, "book.json"), book.toString());
        syncDirectory(staging);
        Files.move(staging.toPath(), new File(root, book.getString("id")).toPath(), StandardCopyOption.ATOMIC_MOVE);
        syncPublishedDirectory(root);
    }

    private static void writeSynced(File file, String text) throws IOException {
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        }
    }

    private static void syncDirectory(File dir) throws IOException {
        try {
            FileDescriptor fd = Os.open(dir.getPath(), OsConstants.O_RDONLY, 0);
            try { Os.fsync(fd); }
            finally { Os.close(fd); }
        } catch (ErrnoException error) {
            throw new IOException("无法同步书库数据", error);
        }
    }

    private static boolean syncPublishedDirectory(File dir) {
        try {
            syncDirectory(dir);
            return true;
        } catch (IOException error) {
            Log.w("ZhijianLibrary", "Could not synchronize the published library directory", error);
            return false;
        }
    }

    private static void checkCancelled(BooleanSupplier cancelled) throws InterruptedIOException {
        if (cancelled.getAsBoolean()) throw new InterruptedIOException("已取消导入");
    }

    private long copy(Uri uri, File target, long limit, boolean allowEmpty, MessageDigest digest,
            BooleanSupplier cancelled) throws IOException {
        long size = 0;
        try (InputStream in = resolver.openInputStream(uri); FileOutputStream out = new FileOutputStream(target)) {
            if (in == null) throw new IOException("文件已移动或无法读取");
            byte[] buffer = new byte[65536];
            int count;
            while ((count = in.read(buffer)) != -1) {
                checkCancelled(cancelled);
                size += count;
                if (size > limit) throw new IOException("文件超出当前可导入容量（"
                        + String.format(Locale.ROOT, "%.1f", Math.max(0, limit) / 1048576.0) + " MB）");
                out.write(buffer, 0, count);
                if (digest != null) digest.update(buffer, 0, count);
            }
            checkCancelled(cancelled);
            if (!allowEmpty && size == 0) throw new IOException("文件为空");
            out.getFD().sync();
        }
        return size;
    }

    private static JSONObject readMetadata(File dir) throws IOException, JSONException {
        File file = new File(dir, "book.json");
        if (!file.isFile() || file.length() > MAX_METADATA_BYTES) throw new IOException("Invalid book index");
        JSONObject book = new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
        String format = book.getString("format");
        if (!dir.getName().equals(book.getString("id")) || (!BOOKS.contains(format) && !"folder".equals(format))
                || book.getString("name").isEmpty() || book.getLong("size") < 0) throw new IOException("Invalid book index");
        return book;
    }

    private static File bookContent(File dir, JSONObject book) {
        return new File(dir, "converted".equals(book.optString("contentFile")) ? "converted" : "content");
    }

    String list() {
        JSONArray items = new JSONArray();
        File[] dirs = root.listFiles(file -> file.isDirectory() && ID.matcher(file.getName()).matches());
        if (dirs == null) return items.toString();
        for (File dir : dirs) {
            try {
                JSONObject book = readMetadata(dir);
                if ("folder".equals(book.optString("format"))) {
                    JSONArray pages = book.optJSONArray("pages");
                    if (pages == null || pages.length() == 0) book.put("damaged", true);
                } else {
                    File content = bookContent(dir, book);
                    if (!content.isFile() || content.length() != book.optLong("size")) book.put("damaged", true);
                }
                if (new File(dir, "cover.jpg").isFile()) book.put("cover", "image");
                else if (new File(dir, "cover.none").isFile()) book.put("cover", "none");
                items.put(book);
            } catch (IOException | JSONException ignored) {
                try {
                    items.put(metadata(dir.getName(), "索引损坏的书籍 " + dir.getName().substring(0, 8), "unknown", 0)
                            .put("added", dir.lastModified()).put("cover", "none").put("damaged", true));
                } catch (JSONException impossible) { throw new AssertionError(impossible); }
            }
        }
        return items.toString();
    }

    boolean saveCover(String id, String base64) {
        if (!validId(id)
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
                    android.graphics.BitmapFactory.Options size = new android.graphics.BitmapFactory.Options();
                    size.inJustDecodeBounds = true;
                    android.graphics.BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, size);
                    if (size.outWidth < 1 || size.outWidth > 240 || size.outHeight < 1 || size.outHeight > 360) return false;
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
        if (!validId(id) || name == null || !name.matches("content|cover\\.jpg|[0-9]{1,4}\\.(jpg|jpeg|png|webp|gif|avif)")) {
            throw new IOException("Unknown book resource");
        }
        File dir = new File(root, id);
        File file = new File(dir, name);
        if ("content".equals(name)) {
            try {
                file = bookContent(dir, readMetadata(dir));
            } catch (IOException | JSONException error) {
                synchronized (PUBLISH_LOCK) {
                    if (!pendingArchives.containsKey(id)) throw new IOException("Book index unavailable", error);
                    file = new File(new File(root, "." + id), name);
                }
            }
        }
        if (!file.isFile()) throw new IOException("Book resource is missing");
        return file;
    }

    boolean remove(String id) {
        if (!validId(id)) return false;
        File dir = new File(root, id);
        File tombstone = new File(root, "." + id + ".deleted");
        synchronized (PUBLISH_LOCK) {
            if (closed || ACTIVE_WRITES.contains(dir) || !dir.renameTo(tombstone)) return false;
        }
        removeTree(tombstone);
        return true;
    }

    private void removeTree(File path) {
        File[] children = path.listFiles();
        if (children != null) for (File child : children) removeTree(child);
        path.delete();
    }
}
