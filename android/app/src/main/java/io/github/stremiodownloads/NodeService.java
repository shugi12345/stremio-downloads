package io.github.stremiodownloads;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.AssetManager;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.json.JSONArray;
import org.json.JSONObject;

/** Runs the download service (Node) and keeps it alive while something is downloading. */
public class NodeService extends Service {
    static final String ORIGIN = "http://127.0.0.1:11471";
    static final String STOP = "stop";
    private static final String CHANNEL = "downloads";
    private static final int CHECK_MS = 5000;
    private static final int IDLE_CHECKS = 24; // two minutes in the background with nothing to do
    /** Screens of ours that are currently visible. */
    static volatile int visible = 0;
    private static boolean started = false;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    static native int runNode(String script, String[] variables);

    @Override
    public void onCreate() {
        super.onCreate();
        getSystemService(NotificationManager.class).createNotificationChannel(
            new NotificationChannel(CHANNEL, "Downloads", NotificationManager.IMPORTANCE_LOW));
        Notification notification = notification("Ready", false);
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(1, notification);
        wakeLock = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "stremio:downloads");
        wifiLock = ((WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE)).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "stremio:downloads");
        wakeLock.setReferenceCounted(false);
        wifiLock.setReferenceCounted(false);
        if (!started) {
            started = true;
            new Thread(this::run, "node").start();
            new Thread(this::watch, "watch").start();
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) quit();
        return START_NOT_STICKY;
    }

    private void run() {
        try {
            File home = new File(getFilesDir(), "node");
            String version = String.valueOf(getPackageManager().getPackageInfo(getPackageName(), 0).lastUpdateTime);
            File stamp = new File(home, "version");
            if (!stamp.exists() || !version.equals(new String(Files.readAllBytes(stamp.toPath()), StandardCharsets.UTF_8))) {
                delete(home);
                copy(getAssets(), "node", home);
                copy(getAssets(), "web", new File(home, "web"));
                Files.write(stamp.toPath(), version.getBytes(StandardCharsets.UTF_8));
            }
            File media = getExternalFilesDir(Environment.DIRECTORY_MOVIES);
            if (media == null) media = getFilesDir(); // no shared storage mounted
            System.loadLibrary("bridge");
            runNode(new File(home, "main.mjs").getPath(), new String[] {
                "EMBEDDED", "1",
                "HOME", home.getPath(),
                "TMPDIR", getCacheDir().getPath(),
                "WEB_DIR", new File(home, "web").getPath(),
                "DOWNLOADS_DIR", new File(media, "Stremio").getPath(),
            });
        } catch (Exception error) {
            Log.e("StremioNode", "could not start", error);
        }
    }

    private static void copy(AssetManager assets, String from, File to) throws IOException {
        String[] names = assets.list(from);
        if (names != null && names.length > 0) {
            to.mkdirs();
            for (String name : names) copy(assets, from + "/" + name, new File(to, name));
            return;
        }
        try (InputStream input = assets.open(from); OutputStream output = new FileOutputStream(to)) {
            byte[] buffer = new byte[65536];
            for (int size; (size = input.read(buffer)) > 0; ) output.write(buffer, 0, size);
        }
    }

    private static void delete(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) delete(child);
        file.delete();
    }

    /** Shows progress, holds the locks only while downloading, and stops when there is nothing left to do. */
    private void watch() {
        int idle = 0;
        String last = "";
        while (true) {
            try {
                Thread.sleep(CHECK_MS);
            } catch (InterruptedException error) {
                return;
            }
            int active = 0;
            long total = 0, done = 0;
            try {
                HttpURLConnection connection = (HttpURLConnection) new URL(ORIGIN + "/api/downloads").openConnection();
                connection.setConnectTimeout(3000);
                connection.setReadTimeout(3000);
                try (InputStream input = connection.getInputStream()) {
                    java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
                    byte[] buffer = new byte[16384];
                    for (int size; (size = input.read(buffer)) > 0; ) bytes.write(buffer, 0, size);
                    JSONArray items = new JSONObject(bytes.toString("UTF-8")).getJSONArray("items");
                    for (int i = 0; i < items.length(); i++) {
                        JSONObject item = items.getJSONObject(i);
                        String status = item.getString("status");
                        if (status.equals("downloading") || status.equals("queued") || status.equals("waiting")) {
                            active++;
                            total += item.getLong("total");
                            done += item.getLong("downloaded");
                        }
                    }
                }
            } catch (Exception error) {
                continue; // still starting
            }
            if (active > 0) {
                wakeLock.acquire(60_000);
                if (!wifiLock.isHeld()) wifiLock.acquire();
            } else {
                if (wakeLock.isHeld()) wakeLock.release();
                if (wifiLock.isHeld()) wifiLock.release();
            }
            String text = active == 0 ? "Ready" : "Downloading " + active + (total > 0 ? " · " + done * 100 / total + "%" : "");
            if (!text.equals(last)) getSystemService(NotificationManager.class).notify(1, notification(text, active > 0));
            last = text;
            idle = active > 0 || visible > 0 ? 0 : idle + 1;
            if (idle >= IDLE_CHECKS) quit();
        }
    }

    private void quit() {
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
        // Node can't be restarted inside a process, so end it. Unfinished downloads continue next time.
        System.exit(0);
    }

    private Notification notification(String text, boolean downloading) {
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, NodeService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Builder(this, CHANNEL)
            // The first icon is animated by Android for as long as it is shown.
            .setSmallIcon(downloading ? android.R.drawable.stat_sys_download : android.R.drawable.stat_sys_download_done)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(new Notification.Action.Builder(null, "Stop", stop).build())
            .build();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
