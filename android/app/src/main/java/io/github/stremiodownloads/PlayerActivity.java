package io.github.stremiodownloads;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.Tracks;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Plays MKV and MP4 files with the phone's own decoders, and lists every saved subtitle. */
@OptIn(markerClass = UnstableApi.class)
public class PlayerActivity extends Activity {
    private ExoPlayer player;
    private SharedPreferences positions;
    private String id;
    private String url;
    private boolean warned = false;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        positions = getSharedPreferences("positions", MODE_PRIVATE);

        String title;
        List<MediaItem.SubtitleConfiguration> subtitles = new ArrayList<>();
        List<String> languages = new ArrayList<>();
        try {
            JSONObject request = new JSONObject(getIntent().getStringExtra("json"));
            id = request.getString("id");
            url = request.getString("url");
            title = request.getString("title");
            JSONArray langs = request.getJSONArray("langs");
            for (int i = 0; i < langs.length(); i++) languages.add(langs.getString(i));
            JSONArray list = request.getJSONArray("subtitles");
            Map<String, Integer> counts = new HashMap<>();
            for (int i = 0; i < list.length(); i++) {
                JSONObject subtitle = list.getJSONObject(i);
                String lang = subtitle.getString("lang");
                int number = counts.merge(lang, 1, Integer::sum);
                String address = subtitle.getString("url");
                String path = String.valueOf(Uri.parse(address).getPath()).toLowerCase();
                String type = path.endsWith(".vtt") ? MimeTypes.TEXT_VTT : path.endsWith(".ass") || path.endsWith(".ssa") ? MimeTypes.TEXT_SSA : MimeTypes.APPLICATION_SUBRIP;
                subtitles.add(new MediaItem.SubtitleConfiguration.Builder(Uri.parse(address))
                    .setMimeType(type).setLanguage(lang).setLabel(subtitle.getString("label") + " " + number).setId("saved" + i).build());
            }
        } catch (JSONException error) {
            finish();
            return;
        }

        PlayerView view = new PlayerView(this);
        view.setBackgroundColor(Color.BLACK);
        view.setShowSubtitleButton(true);
        view.setShowNextButton(false);
        view.setShowPreviousButton(false);
        view.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);

        TextView name = new TextView(this);
        name.setText(title);
        name.setTextColor(Color.WHITE);
        name.setTextSize(16);
        name.setSingleLine(true);
        ImageButton other = new ImageButton(this);
        other.setImageResource(android.R.drawable.ic_menu_share);
        other.setBackgroundColor(Color.TRANSPARENT);
        other.setContentDescription("Open in another player");
        other.setOnClickListener((button) -> openElsewhere());
        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        int gap = Math.round(16 * getResources().getDisplayMetrics().density);
        bar.setPadding(gap, gap / 2, gap, gap / 2);
        bar.addView(name, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1));
        bar.addView(other);
        view.setControllerVisibilityListener((PlayerView.ControllerVisibilityListener) bar::setVisibility);

        FrameLayout root = new FrameLayout(this);
        root.addView(view);
        root.addView(bar, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP));
        setContentView(root);
        hideBars();

        player = new ExoPlayer.Builder(this, new DefaultRenderersFactory(this).setEnableDecoderFallback(true))
            .setSeekBackIncrementMs(10_000).setSeekForwardIncrementMs(10_000).setHandleAudioBecomingNoisy(true).build();
        player.setAudioAttributes(new androidx.media3.common.AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true);
        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
            .setPreferredTextLanguages(languages.toArray(new String[0])).build());
        player.addListener(new Player.Listener() {
            @Override
            public void onTracksChanged(Tracks tracks) {
                boolean silent = tracks.containsType(C.TRACK_TYPE_AUDIO) && !tracks.isTypeSupported(C.TRACK_TYPE_AUDIO);
                if (silent && !warned) {
                    warned = true;
                    Toast.makeText(PlayerActivity.this, "No sound here. Tap share to use VLC.", Toast.LENGTH_LONG).show();
                }
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                Toast.makeText(PlayerActivity.this, error.errorCode < 3000 ? "Can't reach this video" : "Can't play this. Tap share to use VLC.", Toast.LENGTH_LONG).show();
            }
        });
        view.setPlayer(player);
        player.setMediaItem(new MediaItem.Builder().setUri(url).setSubtitleConfigurations(subtitles).build(), positions.getLong(id, 0));
        player.prepare();
        player.play();
    }

    /** Works while this app is running, because the file is served from it. */
    private void openElsewhere() {
        player.pause();
        try {
            startActivity(Intent.createChooser(new Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse(url), "video/*"), null));
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, "No other video player is installed", Toast.LENGTH_LONG).show();
        }
    }

    private void hideBars() {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(WindowInsets.Type.systemBars());
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION);
        }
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
        if (player == null) return;
        player.pause();
        long duration = player.getDuration();
        long position = player.getCurrentPosition();
        boolean finished = duration > 0 && position > duration * 95 / 100;
        positions.edit().putLong(id, finished ? 0 : position).apply();
    }

    @Override
    protected void onDestroy() {
        if (player != null) player.release();
        super.onDestroy();
    }
}
