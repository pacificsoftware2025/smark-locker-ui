package com.lockerui;

import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.SurfaceTexture;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.Surface;
import android.view.TextureView;
import android.view.ViewGroup;
import android.widget.FrameLayout;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.common.MapBuilder;
import com.facebook.react.uimanager.SimpleViewManager;
import com.facebook.react.uimanager.ThemedReactContext;
import com.facebook.react.uimanager.annotations.ReactProp;
import com.facebook.react.uimanager.events.RCTEventEmitter;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

// ==============================================================================
// ANDROID VIEW MANAGER: AdVideoViewManager
// Downloads HTTPS ad videos to a local app cache file via Java HttpURLConnection
// (avoiding legacy Android Stagefright HTTPS streaming failures) and plays them
// smoothly inside a TextureView + MediaPlayer with crisp aspect-ratio scaling.
// ==============================================================================
public class AdVideoViewManager extends SimpleViewManager<FrameLayout> {
    public static final String REACT_CLASS = "AdVideoView";
    private static final String TAG = "AdVideoViewManager";
    private static final int MAX_REDIRECTS = 5;
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 30000;

    private final ReactApplicationContext reactContext;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService downloadExecutor = Executors.newSingleThreadExecutor();

    private static class AdVideoHolder {
        final TextureView textureView;
        MediaPlayer mediaPlayer;
        Surface activeSurface;
        File readyLocalFile;
        String currentUri = "";
        int videoWidth = 0;
        int videoHeight = 0;
        boolean muted = true;
        boolean loop = false;
        volatile boolean destroyed = false;
        volatile int loadGeneration = 0;

        AdVideoHolder(TextureView textureView) {
            this.textureView = textureView;
        }
    }

    public AdVideoViewManager(ReactApplicationContext reactContext) {
        this.reactContext = reactContext;
    }

    @NonNull
    @Override
    public String getName() {
        return REACT_CLASS;
    }

    @NonNull
    @Override
    protected FrameLayout createViewInstance(@NonNull ThemedReactContext themedContext) {
        FrameLayout container = new FrameLayout(themedContext);
        container.setBackgroundColor(Color.BLACK);

        TextureView textureView = new TextureView(themedContext);
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        );
        params.gravity = Gravity.CENTER;
        textureView.setLayoutParams(params);
        container.addView(textureView);

        AdVideoHolder holder = new AdVideoHolder(textureView);
        container.setTag(holder);

        textureView.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override
            public void onSurfaceTextureAvailable(@NonNull SurfaceTexture surface, int width, int height) {
                if (holder.destroyed) return;
                if (holder.activeSurface != null) {
                    try {
                        holder.activeSurface.release();
                    } catch (Exception ignored) {
                    }
                }
                holder.activeSurface = new Surface(surface);
                if (holder.readyLocalFile != null && holder.readyLocalFile.exists()) {
                    startMediaPlayer(container, holder, holder.loadGeneration);
                }
            }

            @Override
            public void onSurfaceTextureSizeChanged(@NonNull SurfaceTexture surface, int width, int height) {
                applyFitCenterTransform(holder, width, height);
            }

            @Override
            public boolean onSurfaceTextureDestroyed(@NonNull SurfaceTexture surface) {
                releaseMediaPlayer(holder);
                if (holder.activeSurface != null) {
                    try {
                        holder.activeSurface.release();
                    } catch (Exception ignored) {
                    }
                    holder.activeSurface = null;
                }
                return true;
            }

            @Override
            public void onSurfaceTextureUpdated(@NonNull SurfaceTexture surface) {
            }
        });

        return container;
    }

    @ReactProp(name = "sourceUri")
    public void setSourceUri(FrameLayout container, @Nullable String uriString) {
        Object tag = container.getTag();
        if (!(tag instanceof AdVideoHolder)) return;
        AdVideoHolder holder = (AdVideoHolder) tag;

        String trimmedUri = uriString == null ? "" : uriString.trim();
        if (trimmedUri.equals(holder.currentUri) && holder.mediaPlayer != null) {
            return;
        }

        holder.currentUri = trimmedUri;
        holder.loadGeneration += 1;
        final int gen = holder.loadGeneration;
        holder.readyLocalFile = null;
        releaseMediaPlayer(holder);

        if (trimmedUri.isEmpty()) {
            return;
        }

        Uri parsedUri = Uri.parse(trimmedUri);
        String scheme = parsedUri.getScheme();
        String host = parsedUri.getHost();
        if (scheme == null || !"https".equalsIgnoreCase(scheme) || host == null || host.trim().isEmpty()) {
            emitError(container, "Only HTTPS video URIs are permitted.");
            return;
        }

        downloadExecutor.execute(() -> {
            if (holder.destroyed || holder.loadGeneration != gen) {
                return;
            }
            try {
                File cachedFile = downloadOrGetCachedVideo(trimmedUri);
                if (holder.destroyed || holder.loadGeneration != gen) {
                    return;
                }
                mainHandler.post(() -> {
                    if (holder.destroyed || holder.loadGeneration != gen) {
                        return;
                    }
                    holder.readyLocalFile = cachedFile;
                    if (holder.activeSurface != null) {
                        startMediaPlayer(container, holder, gen);
                    }
                });
            } catch (Exception ex) {
                final String reason = ex.getMessage() != null ? ex.getMessage() : "Video download failed";
                Log.w(TAG, "Ad video fetch failed for " + trimmedUri + ": " + reason);
                mainHandler.post(() -> {
                    if (!holder.destroyed && holder.loadGeneration == gen) {
                        emitError(container, reason);
                    }
                });
            }
        });
    }

    @ReactProp(name = "muted", defaultBoolean = true)
    public void setMuted(FrameLayout container, boolean muted) {
        Object tag = container.getTag();
        if (tag instanceof AdVideoHolder) {
            AdVideoHolder holder = (AdVideoHolder) tag;
            holder.muted = muted;
            if (holder.mediaPlayer != null) {
                try {
                    float vol = muted ? 0f : 1f;
                    holder.mediaPlayer.setVolume(vol, vol);
                } catch (Exception ignored) {
                }
            }
        }
    }

    @ReactProp(name = "loop", defaultBoolean = false)
    public void setLoop(FrameLayout container, boolean loop) {
        Object tag = container.getTag();
        if (tag instanceof AdVideoHolder) {
            AdVideoHolder holder = (AdVideoHolder) tag;
            holder.loop = loop;
            if (holder.mediaPlayer != null) {
                try {
                    holder.mediaPlayer.setLooping(loop);
                } catch (Exception ignored) {
                }
            }
        }
    }

    @Override
    public void onDropViewInstance(@NonNull FrameLayout container) {
        Object tag = container.getTag();
        if (tag instanceof AdVideoHolder) {
            AdVideoHolder holder = (AdVideoHolder) tag;
            holder.destroyed = true;
            holder.loadGeneration += 1;
            releaseMediaPlayer(holder);
            if (holder.activeSurface != null) {
                try {
                    holder.activeSurface.release();
                } catch (Exception ignored) {
                }
                holder.activeSurface = null;
            }
        }
        super.onDropViewInstance(container);
    }

    private void startMediaPlayer(FrameLayout container, AdVideoHolder holder, int gen) {
        if (holder.destroyed || holder.loadGeneration != gen) return;
        if (holder.readyLocalFile == null || !holder.readyLocalFile.exists() || holder.activeSurface == null) {
            return;
        }

        releaseMediaPlayer(holder);

        try {
            MediaPlayer mp = new MediaPlayer();
            mp.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE)
                    .build()
            );
            mp.setSurface(holder.activeSurface);
            mp.setDataSource(holder.readyLocalFile.getAbsolutePath());
            mp.setLooping(holder.loop);

            mp.setOnVideoSizeChangedListener((player, width, height) -> {
                if (width > 0 && height > 0) {
                    holder.videoWidth = width;
                    holder.videoHeight = height;
                    applyFitCenterTransform(
                        holder,
                        holder.textureView.getWidth(),
                        holder.textureView.getHeight()
                    );
                }
            });

            mp.setOnPreparedListener(player -> {
                if (holder.destroyed || holder.loadGeneration != gen) {
                    try {
                        player.release();
                    } catch (Exception ignored) {
                    }
                    return;
                }
                float vol = holder.muted ? 0f : 1f;
                player.setVolume(vol, vol);
                player.setLooping(holder.loop);
                int vw = player.getVideoWidth();
                int vh = player.getVideoHeight();
                if (vw > 0 && vh > 0) {
                    holder.videoWidth = vw;
                    holder.videoHeight = vh;
                    applyFitCenterTransform(
                        holder,
                        holder.textureView.getWidth(),
                        holder.textureView.getHeight()
                    );
                }
                player.start();
                emitEvent(container, "topAdVideoReady", Arguments.createMap());
            });

            mp.setOnCompletionListener(player -> {
                if (!holder.destroyed && holder.loadGeneration == gen) {
                    emitEvent(container, "topAdVideoEnd", Arguments.createMap());
                }
            });

            mp.setOnErrorListener((player, what, extra) -> {
                Log.e(TAG, "MediaPlayer error what=" + what + " extra=" + extra);
                // Delete possibly corrupt cached file so next attempt can re-fetch cleanly
                if (holder.readyLocalFile != null && holder.readyLocalFile.exists()) {
                    holder.readyLocalFile.delete();
                }
                if (!holder.destroyed && holder.loadGeneration == gen) {
                    WritableMap payload = Arguments.createMap();
                    payload.putInt("what", what);
                    payload.putInt("extra", extra);
                    payload.putString("reason", "MediaPlayer error (what=" + what + ", extra=" + extra + ")");
                    emitEvent(container, "topAdVideoError", payload);
                }
                return true;
            });

            holder.mediaPlayer = mp;
            mp.prepareAsync();
        } catch (Exception ex) {
            Log.e(TAG, "Failed to start MediaPlayer", ex);
            emitError(container, "Video playback init failed: " + ex.getMessage());
        }
    }

    private void releaseMediaPlayer(AdVideoHolder holder) {
        if (holder.mediaPlayer != null) {
            try {
                holder.mediaPlayer.setSurface(null);
            } catch (Exception ignored) {
            }
            try {
                if (holder.mediaPlayer.isPlaying()) {
                    holder.mediaPlayer.stop();
                }
            } catch (Exception ignored) {
            }
            try {
                holder.mediaPlayer.release();
            } catch (Exception ignored) {
            }
            holder.mediaPlayer = null;
        }
    }

    /**
     * Scales the video cleanly inside the portrait kiosk viewport while preserving its
     * true aspect ratio (fitCenter, zero stretching).
     */
    private void applyFitCenterTransform(AdVideoHolder holder, int viewW, int viewH) {
        if (viewW <= 0 || viewH <= 0 || holder.videoWidth <= 0 || holder.videoHeight <= 0) {
            return;
        }
        float videoAspect = (float) holder.videoWidth / (float) holder.videoHeight;
        float viewAspect = (float) viewW / (float) viewH;

        float scaleX = 1.0f;
        float scaleY = 1.0f;
        if (videoAspect > viewAspect) {
            // Landscape video inside portrait screen: keep full width, scale Y down proportionally
            scaleY = viewAspect / videoAspect;
        } else {
            // Tall video: keep full height, scale X down proportionally
            scaleX = videoAspect / viewAspect;
        }

        Matrix matrix = new Matrix();
        matrix.setScale(scaleX, scaleY, viewW / 2.0f, viewH / 2.0f);
        mainHandler.post(() -> holder.textureView.setTransform(matrix));
    }

    /**
     * Downloads the video over HTTPS once and stores it in Android's internal cache dir.
     * Reuses the cached file immediately on future loops/idle cycles for instant playback.
     */
    private File downloadOrGetCachedVideo(String urlString) throws Exception {
        File cacheDir = new File(reactContext.getCacheDir(), "ad_media");
        if (!cacheDir.exists() && !cacheDir.mkdirs()) {
            throw new Exception("Unable to create local ad cache directory.");
        }

        String ext = urlString.toLowerCase().contains(".webm") ? ".webm" : ".mp4";
        String cacheKey = sha256Prefix(urlString);
        File targetFile = new File(cacheDir, cacheKey + ext);
        if (targetFile.exists() && targetFile.length() > 1024) {
            return targetFile;
        }

        File tempFile = new File(cacheDir, cacheKey + ext + ".tmp");
        String currentUrl = urlString;
        HttpURLConnection conn = null;

        try {
            int redirects = 0;
            while (redirects < MAX_REDIRECTS) {
                URL url = new URL(currentUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                conn.setReadTimeout(READ_TIMEOUT_MS);
                conn.setRequestProperty("User-Agent", "SmartLockerKiosk/1.0");
                conn.connect();

                int code = conn.getResponseCode();
                if (code == HttpURLConnection.HTTP_MOVED_PERM
                        || code == HttpURLConnection.HTTP_MOVED_TEMP
                        || code == HttpURLConnection.HTTP_SEE_OTHER
                        || code == 307
                        || code == 308) {
                    String location = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (location == null || location.trim().isEmpty()) {
                        throw new Exception("Redirect missing Location header (HTTP " + code + ")");
                    }
                    URL resolved = new URL(url, location);
                    if (!"https".equalsIgnoreCase(resolved.getProtocol())) {
                        throw new Exception("Blocked non-HTTPS video redirect.");
                    }
                    currentUrl = resolved.toString();
                    redirects += 1;
                    continue;
                }

                if (code != HttpURLConnection.HTTP_OK) {
                    throw new Exception("Server returned HTTP " + code + " for video file.");
                }

                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(tempFile)) {
                    byte[] buffer = new byte[16384];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                    }
                    out.flush();
                }

                if (!tempFile.exists() || tempFile.length() < 1024) {
                    tempFile.delete();
                    throw new Exception("Downloaded video file was empty or incomplete.");
                }

                if (targetFile.exists()) {
                    targetFile.delete();
                }
                if (!tempFile.renameTo(targetFile)) {
                    throw new Exception("Failed to finalize cached video file.");
                }
                return targetFile;
            }
            throw new Exception("Too many HTTP redirects while downloading ad video.");
        } catch (Exception ex) {
            if (tempFile.exists()) {
                tempFile.delete();
            }
            throw ex;
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private String sha256Prefix(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] hash = md.digest(input.getBytes("UTF-8"));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < Math.min(12, hash.length); i++) {
                sb.append(String.format("%02x", hash[i]));
            }
            return sb.toString();
        } catch (Exception e) {
            return String.valueOf(Math.abs(input.hashCode()));
        }
    }

    @Nullable
    @Override
    public Map<String, Object> getExportedCustomDirectEventTypeConstants() {
        return MapBuilder.of(
            "topAdVideoReady",
            MapBuilder.of("registrationName", "onVideoReady"),
            "topAdVideoEnd",
            MapBuilder.of("registrationName", "onVideoEnd"),
            "topAdVideoError",
            MapBuilder.of("registrationName", "onVideoError")
        );
    }

    private void emitError(FrameLayout view, String reason) {
        WritableMap payload = Arguments.createMap();
        payload.putString("reason", reason != null ? reason : "Unknown video error");
        emitEvent(view, "topAdVideoError", payload);
    }

    private void emitEvent(FrameLayout view, String eventName, WritableMap payload) {
        try {
            if (reactContext != null && reactContext.hasActiveReactInstance()) {
                reactContext
                    .getJSModule(RCTEventEmitter.class)
                    .receiveEvent(view.getId(), eventName, payload);
            }
        } catch (Exception ignored) {
        }
    }
}
