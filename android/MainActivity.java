/*
    Licensed to the Apache Software Foundation (ASF) under one
    or more contributor license agreements.  See the NOTICE file
    distributed with this work for additional information
    regarding copyright ownership.  The ASF licenses this file
    to you under the Apache License, Version 2.0 (the
    "License"); you may not use this file except in compliance
    with the License.  You may obtain a copy of the License at

        http://www.apache.org/licenses/LICENSE-2.0

    Unless required by applicable law or agreed to in writing,
    software distributed under the License is distributed on an
    "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
    KIND, either express or implied.  See the License for the
    specific language governing permissions and limitations
    under the License.
*/

package com.railway.workhours;

import android.Manifest;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.Locale;
import java.util.UUID;

import org.apache.cordova.*;

public class MainActivity extends CordovaActivity
{
    /** 备份写入的固定子目录（Downloads/铁路工时管家备份） */
    private static final String BACKUP_SUBDIR = Environment.DIRECTORY_DOWNLOADS + "/铁路工时管家备份";
    private static final String LATEST_NAME = "railway-backup-latest.json";
    private OnBackPressedCallback webBackCallback;

    @Override
    public void onCreate(Bundle savedInstanceState)
    {
        super.onCreate(savedInstanceState);

        // enable Cordova apps to be started in the background
        Bundle extras = getIntent().getExtras();
        if (extras != null && extras.getBoolean("cdvStartInBackground", false)) {
            moveTaskToBack(true);
        }

        // 不依赖 cordova.js 是否加载成功：优先让网页关闭最上层弹窗，网页未拦截时再执行系统默认返回。
        webBackCallback = new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                dispatchWebBack();
            }
        };
        getOnBackPressedDispatcher().addCallback(this, webBackCallback);

        // 申请定位权限，用于出勤地点自动定位
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[]{
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            }, 1001);
        }

        // 注入备份桥：网页里调用 window.AndroidBridge.saveBackup(json, fileName)
        // 走 MediaStore 写系统「下载」目录（Android 10+ 免权限，无需 Cordova 插件）
        WebView webView = getAppWebView();
        if (webView != null) {
            webView.addJavascriptInterface(new BackupBridge(this), "AndroidBridge");
        }

        // Set by <content src="index.html" /> in config.xml
        loadUrl(launchUrl);
    }

    private WebView getAppWebView() {
        if (appView != null && appView.getEngine() != null) {
            android.view.View view = appView.getEngine().getView();
            if (view instanceof WebView) return (WebView) view;
        }
        return null;
    }

    private void dispatchWebBack() {
        WebView webView = getAppWebView();
        if (webView == null) {
            performDefaultBack();
            return;
        }
        webView.evaluateJavascript(
            "(function(){try{return !!(window.__handleAndroidBack && window.__handleAndroidBack());}catch(e){return false;}})()",
            value -> {
                if (!"true".equals(value)) {
                    runOnUiThread(this::performDefaultBack);
                }
            }
        );
    }

    private void performDefaultBack() {
        // 放行本次返回分发，避免再次进入自定义回调造成无限拦截；
        // 无其他回调时由 OnBackPressedDispatcher 的系统兜底完成 Activity 返回。
        if (webBackCallback != null) webBackCallback.setEnabled(false);
        try {
            getOnBackPressedDispatcher().onBackPressed();
        } finally {
            if (webBackCallback != null && !isFinishing()) webBackCallback.setEnabled(true);
        }
    }

    /** 备份桥实现：先写临时文件，完整落盘后再替换固定文件名，避免写一半损坏旧备份 */
    public static class BackupBridge
    {
        private static final int MAX_FILE_NAME_LENGTH = 100;

        private final Context context;

        BackupBridge(Context context) {
            this.context = context;
        }

        @JavascriptInterface
        public String saveBackup(String json, String fileName) {
            if (json == null) return "ERR_EMPTY";
            String dated = sanitizeFileName(fileName);
            try {
                String p1 = writeAtomically(dated, json);
                String p2 = writeAtomically(LATEST_NAME, json);
                if (p1 == null && p2 == null) return "ERR_WRITE";
                return "OK:" + (p2 != null ? p2 : p1);
            } catch (Exception e) {
                return "ERR_" + e.getClass().getSimpleName();
            }
        }

        /** 清洗 JS 传入文件名：只允许落在固定备份目录内，并移除路径分隔符/控制字符 */
        static String sanitizeFileName(String raw) {
            String name = raw == null ? "" : raw.trim();
            if (name.isEmpty()) name = "铁路工时管家_备份.json";
            name = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
            name = name.replaceAll("^\\.+", "_");
            if (name.isEmpty()) name = "铁路工时管家_备份.json";

            if (!name.toLowerCase(Locale.ROOT).endsWith(".json")) name += ".json";
            if (name.length() > MAX_FILE_NAME_LENGTH) {
                String suffix = ".json";
                String base = name.substring(0, name.length() - suffix.length());
                int maxBase = MAX_FILE_NAME_LENGTH - suffix.length();
                name = base.substring(0, Math.min(base.length(), maxBase)) + suffix;
            }
            return name;
        }

        private String writeAtomically(String finalName, String json) {
            String stagingName = makeStagingName(finalName);
            Uri uri = writeStagingFile(stagingName, json);
            if (uri == null) return null;
            if (!commitStagingFile(uri, finalName)) return null;
            return BACKUP_SUBDIR + "/" + finalName;
        }

        private String makeStagingName(String finalName) {
            String base = finalName.toLowerCase(Locale.ROOT).endsWith(".json")
                    ? finalName.substring(0, finalName.length() - 5) : finalName;
            String suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 8);
            return "." + base + ".tmp-" + System.currentTimeMillis() + "-" + suffix + ".json";
        }

        /** 写入 pending 临时文件并 fsync；失败时清理本次临时 URI，旧文件不受影响 */
        private Uri writeStagingFile(String stagingName, String json) {
            Uri collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, stagingName);
            values.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, BACKUP_SUBDIR);
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);

            Uri uri = null;
            OutputStream os = null;
            try {
                uri = context.getContentResolver().insert(collection, values);
                if (uri == null) return null;
                os = context.getContentResolver().openOutputStream(uri);
                if (os == null) throw new IllegalStateException("openOutputStream returned null");
                os.write(json.getBytes("UTF-8"));
                os.flush();
                if (os instanceof FileOutputStream) {
                    ((FileOutputStream) os).getFD().sync();
                }
                os.close();
                os = null;

                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                int updated = context.getContentResolver().update(uri, done, null, null);
                if (updated <= 0) throw new IllegalStateException("clear IS_PENDING failed");
                return uri;
            } catch (Exception e) {
                if (uri != null) {
                    try { context.getContentResolver().delete(uri, null, null); } catch (Exception ignored) {}
                }
                return null;
            } finally {
                if (os != null) {
                    try { os.close(); } catch (Exception ignored) {}
                }
            }
        }

        /** 新文件完整落盘后再删除同名旧文件，并把临时文件改名为正式文件名 */
        private boolean commitStagingFile(Uri stagingUri, String finalName) {
            try {
                deleteExisting(finalName);
                ContentValues rename = new ContentValues();
                rename.put(MediaStore.MediaColumns.DISPLAY_NAME, finalName);
                int updated = context.getContentResolver().update(stagingUri, rename, null, null);
                return updated > 0;
            } catch (Exception e) {
                // 保留 staging 文件，避免替换异常时把唯一新备份也删掉。
                return false;
            }
        }

        /** 同名文件已存在则删除；仅在新备份已完整写入后调用 */
        private void deleteExisting(String displayName) {
            Uri collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
            String selection = MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns.RELATIVE_PATH + "=?";
            String[] args = new String[]{ displayName, BACKUP_SUBDIR + "/" };
            Cursor cursor = null;
            try {
                cursor = context.getContentResolver().query(collection, new String[]{ MediaStore.MediaColumns._ID }, selection, args, null);
                while (cursor != null && cursor.moveToNext()) {
                    long id = cursor.getLong(0);
                    Uri target = android.content.ContentUris.withAppendedId(collection, id);
                    context.getContentResolver().delete(target, null, null);
                }
            } catch (Exception ignored) {
            } finally {
                if (cursor != null) {
                    try { cursor.close(); } catch (Exception ignored) {}
                }
            }
        }
    }
}