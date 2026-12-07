package io.github.haidann.zhijian;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.util.Log;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Iterator;

/** Each book's progress and bookmarks are committed together. */
final class ReadingLocations extends SQLiteOpenHelper {
    private static final String TABLE = "locations";
    private static final String MIGRATION_ID = "";

    ReadingLocations(Context context) {
        super(context.getApplicationContext(), "reading_locations.db", null, 1);
    }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE locations (book_id TEXT PRIMARY KEY NOT NULL, record TEXT NOT NULL)");
    }

    @Override public void onUpgrade(SQLiteDatabase db, int before, int after) {
        throw new IllegalStateException("Unsupported reading locations schema upgrade");
    }

    String restore(String legacy) {
        try {
            SQLiteDatabase db = getWritableDatabase();
            migrate(db, legacy);
            JSONObject records = new JSONObject();
            try (Cursor rows = db.query(TABLE, new String[]{"book_id", "record"}, "book_id <> ?",
                    new String[]{MIGRATION_ID}, null, null, null)) {
                while (rows.moveToNext()) records.put(rows.getString(0), new JSONObject(rows.getString(1)));
            }
            return records.toString();
        } catch (RuntimeException | JSONException error) {
            Log.e("Zhijian", "Could not load reading locations", error);
            return null;
        }
    }

    private void migrate(SQLiteDatabase db, String legacy) throws JSONException {
        db.beginTransaction();
        try {
            try (Cursor marker = db.query(TABLE, new String[]{"book_id"}, "book_id = ?",
                    new String[]{MIGRATION_ID}, null, null, null)) {
                if (marker.moveToFirst()) {
                    db.setTransactionSuccessful();
                    return;
                }
            }
            JSONObject old = new JSONObject(legacy);
            Iterator<String> ids = old.keys();
            while (ids.hasNext()) {
                String id = ids.next();
                JSONObject record = old.optJSONObject(id);
                if (validId(id) && record != null) put(db, id, record.toString());
            }
            put(db, MIGRATION_ID, "{}");
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    boolean save(String id, String record) {
        if (!validId(id)) return false;
        try {
            SQLiteDatabase db = getWritableDatabase();
            if (record == null) db.delete(TABLE, "book_id = ?", new String[]{id});
            else put(db, id, new JSONObject(record).toString());
            return true;
        } catch (RuntimeException | JSONException error) {
            Log.e("Zhijian", "Could not save a reading location", error);
            return false;
        }
    }

    private void put(SQLiteDatabase db, String id, String record) {
        ContentValues values = new ContentValues(2);
        values.put("book_id", id);
        values.put("record", record);
        db.replaceOrThrow(TABLE, null, values);
    }

    private boolean validId(String id) {
        return "sample-mobi".equals(id) || Library.validId(id);
    }
}
