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

import java.io.OutputStream;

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
        if (appView != null && appView.getEngine() != null) {
            WebView webView = (WebView) appView.getEngine().getView();
            if (webView != null) {
                webView.addJavascriptInterface(new BackupBridge(this), "AndroidBridge");
            }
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
        // 放行本次系统返回，避免 OnBackPressedDispatcher 再次回调自身造成无限拦截。
        if (webBackCallback != null) webBackCallback.setEnabled(false);
        try {
            super.onBackPressed();
        } finally {
            if (webBackCallback != null && !isFinishing()) webBackCallback.setEnabled(true);
        }
    }

    /** 备份桥实现：固定文件名覆盖写，避免生成 backup(1).json 之类的副本 */
    public static class BackupBridge
    {
        private final Context context;

        BackupBridge(Context context) {
            this.context = context;
        }

        @JavascriptInterface
        public String saveBackup(String json, String fileName) {
            if (json == null) return "ERR_EMPTY";
            String dated = (fileName == null || fileName.trim().isEmpty()) ? "铁路工时管家_备份.json" : fileName.trim();
            try {
                String p1 = writeFile(dated, json);
                String p2 = writeFile(LATEST_NAME, json);
                if (p1 == null && p2 == null) return "ERR_WRITE";
                return "OK:" + (p2 != null ? p2 : p1);
            } catch (Exception e) {
                return "ERR_" + e.getClass().getSimpleName();
            }
        }

        /** 写（覆盖）一个文件，返回相对路径；失败返回 null */
        private String writeFile(String displayName, String json) {
            Uri collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
            deleteIfExists(displayName);

            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, displayName);
            values.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, BACKUP_SUBDIR);
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);

            Uri uri = null;
            OutputStream os = null;
            try {
                uri = context.getContentResolver().insert(collection, values);
                if (uri == null) return null;
                os = context.getContentResolver().openOutputStream(uri);
                if (os == null) return null;
                os.write(json.getBytes("UTF-8"));
                os.flush();

                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                context.getContentResolver().update(uri, done, null, null);
                return BACKUP_SUBDIR + "/" + displayName;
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

        /** 同名文件已存在则先删除，保证永远是同一份 */
        private void deleteIfExists(String displayName) {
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