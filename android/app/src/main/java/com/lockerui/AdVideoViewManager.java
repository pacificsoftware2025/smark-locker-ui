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
import java.util.Arrays;
import java.util.Comparator;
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
    // Storage safety caps so corrupt or oversized ad videos never fill the kiosk tablet's eMMC.
    private static final long MAX_FILE_BYTES = 50L * 1024 * 1024;   // 50 MB max per ad video
    private static final long MAX_CACHE_BYTES = 150L * 1024 * 1024; // 150 MB max total ad_media cache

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
        volatile HttpURLConnection activeConnection;
        volatile boolean isDownloading = false;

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
        container.setClipChildren(true);
        container.setClipToPadding(true);

        TextureView textureView = new TextureView(themedContext);
        // Disable default opaque optimization so industrial GPU drivers never paint
        // uninitialized green YUV strips outside transformed video bounds.
        textureView.setOpaque(false);
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        );
        params.gravity = Gravity.CENTER;
        textureView.setLayoutParams(params);
        container.addView(textureView);

        AdVideoHolder holder = new AdVideoHolder(textureView);
        container.setTag(holder);

        // React Native Yoga can resize the container after initial mount; keep TextureView
        // synced to exact container dimensions and re-apply responsive centerCrop scaling.
        container.addOnLayoutChangeListener((v, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
            int newW = right - left;
            int newH = bottom - top;
            if (newW > 0 && newH > 0) {
                applyCenterCropTransform(holder, newW, newH);
            }
        });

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
                applyCenterCropTransform(holder, width, height);
                if (holder.readyLocalFile != null && holder.readyLocalFile.exists()) {
                    startMediaPlayer(container, holder, holder.loadGeneration);
                }
            }

            @Override
            public void onSurfaceTextureSizeChanged(@NonNull SurfaceTexture surface, int width, int height) {
                applyCenterCropTransform(holder, width, height);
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
        if (trimmedUri.equals(holder.currentUri) && (holder.mediaPlayer != null || holder.isDownloading)) {
            return;
        }

        holder.currentUri = trimmedUri;
        holder.loadGeneration += 1;
        final int gen = holder.loadGeneration;
        holder.readyLocalFile = null;
        holder.isDownloading = false;
        // Abort any in-flight HTTP download immediately so it stops blocking downloadExecutor.
        cancelActiveDownload(holder);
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

        holder.isDownloading = true;
        downloadExecutor.execute(() -> {
            if (holder.destroyed || holder.loadGeneration != gen) {
                if (holder.loadGeneration == gen) {
                    holder.isDownloading = false;
                }
                return;
            }
            try {
                File cachedFile = downloadOrGetCachedVideo(trimmedUri, holder, gen);
                if (cachedFile == null || holder.destroyed || holder.loadGeneration != gen) {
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
                if (holder.destroyed || holder.loadGeneration != gen) {
                    return;
                }
                final String reason = ex.getMessage() != null ? ex.getMessage() : "Video download failed";
                Log.w(TAG, "Ad video fetch failed for " + trimmedUri + ": " + reason);
                mainHandler.post(() -> {
                    if (!holder.destroyed && holder.loadGeneration == gen) {
                        emitError(container, reason);
                    }
                });
            } finally {
                if (holder.loadGeneration == gen) {
                    holder.isDownloading = false;
                }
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
            holder.isDownloading = false;
            // Immediately disconnect any active HTTP stream so dismissing an ad never stalls downloads.
            cancelActiveDownload(holder);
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

    /**
     * Safely aborts an in-flight HttpURLConnection off the UI thread so socket teardown
     * unblocks downloadExecutor immediately without risking NetworkOnMainThreadException.
     */
    private void cancelActiveDownload(AdVideoHolder holder) {
        final HttpURLConnection conn = holder.activeConnection;
        holder.activeConnection = null;
        if (conn != null) {
            new Thread(() -> {
                try {
                    conn.disconnect();
                } catch (Exception ignored) {
                }
            }, "AdVideoCancel").start();
        }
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
                    applyCenterCropTransform(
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
                    applyCenterCropTransform(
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
                // Release Android's hardware video decoder immediately on playback error.
                releaseMediaPlayer(holder);
                // Delete possibly corrupt cached file so next attempt can re-fetch cleanly
                if (holder.readyLocalFile != null && holder.readyLocalFile.exists()) {
                    holder.readyLocalFile.delete();
                }
                holder.readyLocalFile = null;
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
     * Scales the video responsively to fill 100% of the kiosk viewport width and height
     * (CSS `object-fit: cover` / Android `centerCrop`) while preserving true aspect ratio.
     * Because both scaleX and scaleY are always >= 1.0, the video meets max width cleanly
     * with zero black letterbox bars and zero green GPU stride strips on the edges.
     */
    private void applyCenterCropTransform(AdVideoHolder holder, int viewW, int viewH) {
        if (viewW <= 0 || viewH <= 0 || holder.videoWidth <= 0 || holder.videoHeight <= 0) {
            return;
        }
        float videoAspect = (float) holder.videoWidth / (float) holder.videoHeight;
        float viewAspect = (float) viewW / (float) viewH;

        float scaleX = 1.0f;
        float scaleY = 1.0f;
        if (videoAspect > viewAspect) {
            // Wider video inside portrait screen: keep 100% height, scale width up proportionally
            scaleX = videoAspect / viewAspect;
        } else {
            // Taller video (e.g. 9:16 phone video on 10:16 tablet): keep 100% width, scale height up proportionally
            scaleY = viewAspect / videoAspect;
        }

        // Tiny 2% overscan hides any hardware MediaCodec 16px YUV stride padding at the frame edge.
        float overscan = 1.02f;
        Matrix matrix = new Matrix();
        matrix.setScale(scaleX * overscan, scaleY * overscan, viewW / 2.0f, viewH / 2.0f);
        mainHandler.post(() -> {
            if (!holder.destroyed) {
                holder.textureView.setTransform(matrix);
            }
        });
    }

    /**
     * Downloads the video over HTTPS once and stores it in Android's internal cache dir.
     * Enforces cancellation checks, a 50 MB per-file cap, and a 150 MB LRU cache cap.
     * Returns null cleanly if this view was unmounted or switched to a newer URI mid-download.
     */
    private File downloadOrGetCachedVideo(String urlString, AdVideoHolder holder, int gen) throws Exception {
        File cacheDir = new File(reactContext.getCacheDir(), "ad_media");
        if (!cacheDir.exists() && !cacheDir.mkdirs()) {
            throw new Exception("Unable to create local ad cache directory.");
        }

        String ext = urlString.toLowerCase().contains(".webm") ? ".webm" : ".mp4";
        String cacheKey = sha256Prefix(urlString);
        File targetFile = new File(cacheDir, cacheKey + ext);
        if (targetFile.exists() && targetFile.length() > 1024) {
            // Touch timestamp on cache hit so LRU pruning keeps active ads and deletes oldest ones first.
            targetFile.setLastModified(System.currentTimeMillis());
            return targetFile;
        }

        File tempFile = new File(cacheDir, cacheKey + ext + ".tmp");
        String currentUrl = urlString;
        HttpURLConnection conn = null;

        try {
            int redirects = 0;
            while (redirects < MAX_REDIRECTS) {
                if (holder.destroyed || holder.loadGeneration != gen) {
                    if (tempFile.exists()) {
                        tempFile.delete();
                    }
                    return null;
                }

                URL url = new URL(currentUrl);
                conn = (HttpURLConnection) url.openConnection();
                holder.activeConnection = conn;
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
                conn.setReadTimeout(READ_TIMEOUT_MS);
                conn.setRequestProperty("User-Agent", "SmartLockerKiosk/1.0");
                conn.connect();

                if (holder.destroyed || holder.loadGeneration != gen) {
                    if (tempFile.exists()) {
                        tempFile.delete();
                    }
                    return null;
                }

                int code = conn.getResponseCode();
                if (code == HttpURLConnection.HTTP_MOVED_PERM
                        || code == HttpURLConnection.HTTP_MOVED_TEMP
                        || code == HttpURLConnection.HTTP_SEE_OTHER
                        || code == 307
                        || code == 308) {
                    String location = conn.getHeaderField("Location");
                    if (holder.activeConnection == conn) {
                        holder.activeConnection = null;
                    }
                    conn.disconnect();
                    conn = null;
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

                long declaredLength = conn.getContentLengthLong();
                if (declaredLength > MAX_FILE_BYTES) {
                    throw new Exception("Ad video exceeds 50 MB maximum allowed file size.");
                }

                boolean cancelled = false;
                long totalBytesRead = 0L;
                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     FileOutputStream out = new FileOutputStream(tempFile)) {
                    byte[] buffer = new byte[16384];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        if (holder.destroyed || holder.loadGeneration != gen) {
                            cancelled = true;
                            break;
                        }
                        totalBytesRead += read;
                        if (totalBytesRead > MAX_FILE_BYTES) {
                            throw new Exception("Ad video exceeded 50 MB maximum allowed file size.");
                        }
                        out.write(buffer, 0, read);
                    }
                    if (!cancelled) {
                        out.flush();
                    }
                }

                if (cancelled || holder.destroyed || holder.loadGeneration != gen) {
                    if (tempFile.exists()) {
                        tempFile.delete();
                    }
                    return null;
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
                targetFile.setLastModified(System.currentTimeMillis());
                pruneAdCacheIfNeeded(cacheDir, targetFile);
                return targetFile;
            }
            throw new Exception("Too many HTTP redirects while downloading ad video.");
        } catch (Exception ex) {
            if (tempFile.exists()) {
                tempFile.delete();
            }
            if (holder.destroyed || holder.loadGeneration != gen) {
                return null;
            }
            throw ex;
        } finally {
            if (holder.activeConnection == conn) {
                holder.activeConnection = null;
            }
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Exception ignored) {
                }
            }
        }
    }

    /**
     * Simple LRU cache pruner for cacheDir/ad_media/: if total cached bytes exceed
     * MAX_CACHE_BYTES (150 MB), deletes oldest files first while skipping .tmp files
     * and the freshly downloaded target file.
     */
    private void pruneAdCacheIfNeeded(File cacheDir, File keepFile) {
        try {
            File[] files = cacheDir.listFiles();
            if (files == null || files.length == 0) {
                return;
            }

            long totalBytes = 0L;
            for (File f : files) {
                if (f.isFile() && !f.getName().endsWith(".tmp")) {
                    totalBytes += f.length();
                }
            }

            if (totalBytes <= MAX_CACHE_BYTES) {
                return;
            }

            Arrays.sort(files, new Comparator<File>() {
                @Override
                public int compare(File a, File b) {
                    return Long.compare(a.lastModified(), b.lastModified());
                }
            });

            for (File f : files) {
                if (totalBytes <= MAX_CACHE_BYTES) {
                    break;
                }
                if (!f.isFile() || f.getName().endsWith(".tmp")) {
                    continue;
                }
                if (keepFile != null && f.equals(keepFile)) {
                    continue;
                }
                long fileSize = f.length();
                if (f.delete()) {
                    totalBytes -= fileSize;
                }
            }
        } catch (Exception ex) {
            Log.w(TAG, "Ad cache pruning skipped: " + ex.getMessage());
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
