package com.lockerui;

import android.graphics.Color;
import android.net.Uri;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.VideoView;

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

import java.util.Map;

// ==============================================================================
// ANDROID VIEW MANAGER: AdVideoViewManager
// Hosts a lightweight VideoView inside a centered black FrameLayout for kiosk ads.
// ==============================================================================
public class AdVideoViewManager extends SimpleViewManager<FrameLayout> {
    public static final String REACT_CLASS = "AdVideoView";
    private final ReactApplicationContext reactContext;

    private static class AdVideoHolder {
        final VideoView videoView;
        boolean muted = true;
        boolean loop = false;

        AdVideoHolder(VideoView videoView) {
            this.videoView = videoView;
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

        VideoView videoView = new VideoView(themedContext);
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        );
        params.gravity = Gravity.CENTER;
        videoView.setLayoutParams(params);
        container.addView(videoView);

        container.setTag(new AdVideoHolder(videoView));
        return container;
    }

    @ReactProp(name = "sourceUri")
    public void setSourceUri(FrameLayout container, @Nullable String uriString) {
        Object tag = container.getTag();
        if (!(tag instanceof AdVideoHolder)) return;
        AdVideoHolder holder = (AdVideoHolder) tag;
        VideoView videoView = holder.videoView;

        String trimmedUri = uriString == null ? "" : uriString.trim();
        if (trimmedUri.isEmpty()) {
            videoView.stopPlayback();
            return;
        }

        Uri parsedUri = Uri.parse(trimmedUri);
        String scheme = parsedUri.getScheme();
        String host = parsedUri.getHost();
        if (scheme == null || !"https".equalsIgnoreCase(scheme) || host == null || host.trim().isEmpty()) {
            videoView.stopPlayback();
            WritableMap payload = Arguments.createMap();
            payload.putString("reason", "Only HTTPS video URIs are permitted.");
            emitEvent(container, "topAdVideoError", payload);
            return;
        }

        videoView.setOnPreparedListener(mp -> {
            if (holder.muted) {
                mp.setVolume(0f, 0f);
            } else {
                mp.setVolume(1f, 1f);
            }
            mp.setLooping(holder.loop);
            videoView.start();
        });

        videoView.setOnCompletionListener(mp -> {
            emitEvent(container, "topAdVideoEnd", Arguments.createMap());
        });

        videoView.setOnErrorListener((mp, what, extra) -> {
            WritableMap payload = Arguments.createMap();
            payload.putInt("what", what);
            payload.putInt("extra", extra);
            emitEvent(container, "topAdVideoError", payload);
            return true;
        });

        videoView.setVideoURI(parsedUri);
    }

    @ReactProp(name = "muted", defaultBoolean = true)
    public void setMuted(FrameLayout container, boolean muted) {
        Object tag = container.getTag();
        if (tag instanceof AdVideoHolder) {
            ((AdVideoHolder) tag).muted = muted;
        }
    }

    @ReactProp(name = "loop", defaultBoolean = false)
    public void setLoop(FrameLayout container, boolean loop) {
        Object tag = container.getTag();
        if (tag instanceof AdVideoHolder) {
            ((AdVideoHolder) tag).loop = loop;
        }
    }

    @Override
    public void onDropViewInstance(@NonNull FrameLayout container) {
        Object tag = container.getTag();
        if (tag instanceof AdVideoHolder) {
            ((AdVideoHolder) tag).videoView.stopPlayback();
        }
        super.onDropViewInstance(container);
    }

    @Nullable
    @Override
    public Map<String, Object> getExportedCustomDirectEventTypeConstants() {
        return MapBuilder.of(
            "topAdVideoEnd",
            MapBuilder.of("registrationName", "onVideoEnd"),
            "topAdVideoError",
            MapBuilder.of("registrationName", "onVideoError")
        );
    }

    private void emitEvent(FrameLayout view, String eventName, WritableMap payload) {
        reactContext
            .getJSModule(RCTEventEmitter.class)
            .receiveEvent(view.getId(), eventName, payload);
    }
}
