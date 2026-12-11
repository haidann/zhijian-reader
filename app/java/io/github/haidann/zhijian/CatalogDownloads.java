package io.github.haidann.zhijian;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/** One process-wide queue. Library publishes a chapter only after all content is written. */
final class CatalogDownloads {
    private static final int MAX_TASKS = 384;
    private static CatalogDownloads instance;
    private final SharedPreferences preferences;
    private final Library library;
    private final CopyCatalog source = new CopyCatalog();
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Map<String, Task> tasks = new LinkedHashMap<>();
    private boolean draining;

    private static final class Task {
        final String id;
        final String type;
        final String work;
        final String chapter;
        final String title;
        final String name;
        final AtomicBoolean stop = new AtomicBoolean();
        String state = "queued";
        String error = "";
        int done;
        int total;
        long size;

        Task(String type, String work, String chapter, String title, String name) {
            id = CopyCatalog.bookId(type, work, chapter);
            this.type = type;
            this.work = work;
            this.chapter = chapter;
            this.title = title;
            this.name = name;
        }

        JSONObject json() throws JSONException {
            return new JSONObject().put("id", id).put("type", type).put("work", work).put("chapter", chapter)
                    .put("title", title).put("name", name).put("state", state).put("error", error)
                    .put("done", done).put("total", total).put("size", size);
        }

        boolean pending() { return "queued".equals(state) || "running".equals(state) || "cancelling".equals(state); }
    }

    static synchronized CatalogDownloads get(Context context) {
        if (instance == null) instance = new CatalogDownloads(context.getApplicationContext());
        return instance;
    }

    private CatalogDownloads(Context context) {
        preferences = context.getSharedPreferences("catalog_downloads", Context.MODE_PRIVATE);
        library = new Library(context);
        try {
            JSONArray stored = new JSONArray(preferences.getString("tasks", "[]"));
            for (int i = 0; i < stored.length() && i < MAX_TASKS; i++) {
                JSONObject value = stored.optJSONObject(i);
                if (value == null) continue;
                Task task = new Task(value.optString("type"), value.optString("work"), value.optString("chapter"),
                        value.optString("title"), value.optString("name"));
                String state = value.optString("state");
                task.state = "running".equals(state) ? "queued" : "cancelling".equals(state) ? "cancelled" : state;
                task.error = value.optString("error");
                task.size = value.optLong("size");
                if ("completed".equals(task.state) && library.downloaded(task.id) == null) {
                    task.state = "failed";
                    task.error = "下载文件已移除，可重新下载。";
                }
                tasks.put(task.id, task);
            }
        } catch (JSONException error) {
            Log.w("Zhijian", "Could not restore download tasks", error);
        }
        schedule();
    }

    synchronized String snapshot() {
        JSONArray list = new JSONArray();
        try {
            for (Task task : tasks.values()) list.put(task.json());
        } catch (JSONException impossible) {
            throw new AssertionError(impossible);
        }
        return list.toString();
    }

    synchronized boolean enqueue(String type, String work, String chapter, String title, String name) {
        if (!("novel".equals(type) || "manga".equals(type)) || !CopyCatalog.validToken(work)
                || !CopyCatalog.validToken(chapter) || title == null || title.length() > 160 || name == null || name.length() > 160)
            return false;
        Task task = new Task(type, work, chapter, title, name);
        Task previous = tasks.get(task.id);
        if (previous != null && (previous.pending() || "completed".equals(previous.state))) return true;
        if (previous == null && tasks.size() >= MAX_TASKS) {
            String oldest = null;
            for (Task entry : tasks.values()) {
                if ("completed".equals(entry.state)) { oldest = entry.id; break; }
            }
            if (oldest == null) return false;
            tasks.remove(oldest);
        }
        tasks.put(task.id, task);
        if (!persist()) {
            if (previous == null) tasks.remove(task.id);
            else tasks.put(task.id, previous);
            return false;
        }
        schedule();
        return true;
    }

    synchronized boolean change(String id, String action) {
        Task task = tasks.get(id);
        if (task == null) return "forget".equals(action);
        switch (action) {
            case "cancel":
                if ("queued".equals(task.state)) task.state = "cancelled";
                else if ("running".equals(task.state)) {
                    task.stop.set(true);
                    task.state = "cancelling";
                } else return false;
                return persist();
            case "retry":
                if (!("failed".equals(task.state) || "cancelled".equals(task.state))) return false;
                String previous = task.state;
                String previousError = task.error;
                int previousDone = task.done;
                int previousTotal = task.total;
                task.state = "queued";
                task.error = "";
                task.done = task.total = 0;
                if (!persist()) {
                    task.state = previous;
                    task.error = previousError;
                    task.done = previousDone;
                    task.total = previousTotal;
                    return false;
                }
                task.stop.set(false);
                schedule();
                return true;
            case "forget":
                if (task.pending()) return false;
                tasks.remove(id);
                if (persist()) return true;
                tasks.put(id, task);
                return false;
            default: return false;
        }
    }

    private boolean persist() {
        boolean saved = preferences.edit().putString("tasks", snapshot()).commit();
        if (!saved) Log.w("Zhijian", "Could not persist the download queue");
        return saved;
    }

    private synchronized void schedule() {
        if (draining) return;
        draining = true;
        worker.execute(this::run);
    }

    private synchronized Task next() {
        for (Task task : tasks.values()) {
            if (!"queued".equals(task.state)) continue;
            task.state = "running";
            persist();
            return task;
        }
        draining = false;
        return null;
    }

    private void run() {
        // Recover a partial file from an interrupted process before trying its deterministic ID.
        library.cleanInterruptedWrites();
        Task task;
        while ((task = next()) != null) download(task);
    }

    private void download(Task task) {
        JSONObject book = null;
        String error = "";
        try {
            CopyCatalog.checkCancelled(task.stop::get);
            book = library.downloaded(task.id);
            if (book == null) {
                CopyCatalog.Chapter chapter = source.chapter(task.type, task.work, task.chapter, task.title, task.name);
                book = library.saveOnline(chapter, task.stop::get, (done, total) -> progress(task, done, total));
            }
        } catch (Exception failure) {
            String message = failure.getMessage();
            error = message != null && message.matches("(?s).*[\\u3400-\\u9fff].*")
                    ? message : "下载失败，请检查网络或设备存储后重试。";
        }
        synchronized (this) {
            task.state = book != null ? "completed" : task.stop.get() ? "cancelled" : "failed";
            task.error = "failed".equals(task.state) ? error : "";
            if (book != null) {
                task.size = book.optLong("size");
                task.done = task.total;
            }
            persist();
        }
    }

    private synchronized void progress(Task task, int done, int total) {
        task.done = done;
        task.total = total;
    }
}
