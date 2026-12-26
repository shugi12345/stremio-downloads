package io.github.stremiodownloads;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInstaller;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.util.Log;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;

public class MainActivity extends Activity {
    private static final String INSTALL_RESULT = "io.github.stremiodownloads.INSTALL_RESULT";
    private WebView web;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 0);

        if (Build.VERSION.SDK_INT >= 33) registerReceiver(installResult, new IntentFilter(INSTALL_RESULT), Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(installResult, new IntentFilter(INSTALL_RESULT));

        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setAllowFileAccess(false);
        web.addJavascriptInterface(this, "StremioAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame() || request.getUrl().toString().startsWith(NodeService.ORIGIN + "/")) return false;
                openExternally(request.getUrl());
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            // Links that open a new tab go to the browser. The temporary view only finds out the address.
            @Override
            public boolean onCreateWindow(WebView view, boolean dialog, boolean gesture, Message result) {
                WebView popup = new WebView(MainActivity.this);
                popup.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        openExternally(request.getUrl());
                        view.post(view::destroy);
                        return true;
                    }
                });
                ((WebView.WebViewTransport) result.obj).setWebView(popup);
                result.sendToTarget();
                return true;
            }
        });

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        root.addView(web);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            } else {
                view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            }
            return insets;
        });
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        load();
    }

    /** Opens the page as soon as the service answers. The first start unpacks files and takes a few seconds. */
    private void load() {
        startForegroundService(new Intent(this, NodeService.class));
        new Thread(() -> {
            while (!isDestroyed()) {
                try (Socket socket = new Socket()) {
                    socket.connect(new InetSocketAddress("127.0.0.1", 11471), 500);
                    // Torrents are handled by this app's own service instead of Stremio's.
                    runOnUiThread(() -> web.loadUrl(NodeService.ORIGIN + "/#/?streamingServerUrl=" + Uri.encode(NodeService.ORIGIN + "/")));
                    return;
                } catch (Exception error) {
                    try {
                        Thread.sleep(200);
                    } catch (InterruptedException interrupted) {
                        return;
                    }
                }
            }
        }).start();
    }

    private void openExternally(Uri uri) {
        String scheme = uri.getScheme();
        if (!"http".equals(scheme) && !"https".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException error) {
            // no browser installed
        }
    }

    /** Called by the page: {id, title, url, subtitles: [{lang, label, url}], langs}. */
    @JavascriptInterface
    public void play(String json) {
        startActivity(new Intent(this, PlayerActivity.class).putExtra("json", json));
    }

    /** Called by the page after the service has downloaded and checked a new version. */
    @JavascriptInterface
    public void installUpdate() {
        File apk = new File(getFilesDir(), "node/update/stremio-downloads-android.apk");
        PackageInstaller installer = getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(getPackageName());
        // Android still asks the first time, and whenever it wants to.
        if (Build.VERSION.SDK_INT >= 31) params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        try (PackageInstaller.Session session = installer.openSession(installer.createSession(params))) {
            try (InputStream input = new FileInputStream(apk); OutputStream output = session.openWrite("app", 0, apk.length())) {
                byte[] buffer = new byte[65536];
                for (int size; (size = input.read(buffer)) > 0; ) output.write(buffer, 0, size);
                session.fsync(output);
            }
            Intent result = new Intent(INSTALL_RESULT).setPackage(getPackageName());
            int mutable = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0; // Android adds the result to it
            session.commit(PendingIntent.getBroadcast(this, 2, result, PendingIntent.FLAG_UPDATE_CURRENT | mutable).getIntentSender());
        } catch (IOException | RuntimeException error) {
            Log.e("StremioUpdate", "could not install", error);
            runOnUiThread(() -> Toast.makeText(this, "The update could not be installed", Toast.LENGTH_LONG).show());
        }
    }

    private final BroadcastReceiver installResult = new BroadcastReceiver() {
        @Override
        @SuppressWarnings("deprecation")
        public void onReceive(Context context, Intent intent) {
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                startActivity((Intent) intent.getParcelableExtra(Intent.EXTRA_INTENT));
            } else if (status != PackageInstaller.STATUS_SUCCESS && status != PackageInstaller.STATUS_FAILURE_ABORTED) {
                Log.e("StremioUpdate", status + " " + intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
                Toast.makeText(MainActivity.this, "The update could not be installed", Toast.LENGTH_LONG).show();
            }
        }
    };

    private void back() {
        if (web.canGoBack()) web.goBack();
        else moveTaskToBack(true);
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        back();
    }

    @Override
    protected void onStart() {
        super.onStart();
        NodeService.visible++;
    }

    @Override
    protected void onStop() {
        super.onStop();
        NodeService.visible--;
    }

    @Override
    protected void onDestroy() {
        unregisterReceiver(installResult);
        web.destroy();
        super.onDestroy();
    }
}
