package com.lockerui;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;

public class FaceScanModule extends ReactContextBaseJavaModule {
    private static final String MODULE_NAME = "FaceScanModule";
    // Marked volatile so changes on the Android UI thread (mount/detach) are immediately visible
    // to React Native's native-module background thread without stale reads.
    private static volatile FaceScanPreviewView activePreviewView;

    public FaceScanModule(ReactApplicationContext reactContext) {
        super(reactContext);
    }

    public static void setActivePreviewView(FaceScanPreviewView view) {
        activePreviewView = view;
    }

    public static void clearActivePreviewView(FaceScanPreviewView view) {
        if (activePreviewView == view) {
            activePreviewView = null;
        }
    }

    @Override
    public String getName() {
        return MODULE_NAME;
    }

    @ReactMethod
    public void getCameraStatus(Promise promise) {
        // Snapshot the volatile field into a local variable so detaching mid-call cannot cause an NPE.
        final FaceScanPreviewView view = activePreviewView;
        WritableMap map = Arguments.createMap();
        if (view == null) {
            map.putBoolean("ready", false);
            map.putString("label", "Preview not mounted");
        } else {
            map.putBoolean("ready", view.isReady());
            map.putString("label", view.getActiveCameraLabel());
        }
        promise.resolve(map);
    }

    @ReactMethod
    public void switchCamera(Promise promise) {
        final FaceScanPreviewView view = activePreviewView;
        if (view == null) {
            promise.reject("NO_PREVIEW", "Face scan camera view is not active.");
            return;
        }
        view.post(() -> {
            view.switchCameraMode();
            promise.resolve(true);
        });
    }

    @ReactMethod
    public void cancelFaceScan(Promise promise) {
        final FaceScanPreviewView view = activePreviewView;
        if (view != null) {
            view.cancelCapture();
        }
        promise.resolve(true);
    }

    @ReactMethod
    public void captureFaceEmbedding(Promise promise) {
        final FaceScanPreviewView view = activePreviewView;
        if (view == null) {
            promise.reject("NO_PREVIEW", "Face scan camera view is not active.");
            return;
        }

        view.captureAveragedEmbedding(new FaceScanPreviewView.EmbeddingResultCallback() {
            @Override
            public void onSuccess(float[] embedding, String cameraMode) {
                WritableArray vec = Arguments.createArray();
                for (float v : embedding) {
                    vec.pushDouble(v);
                }
                WritableMap result = Arguments.createMap();
                result.putArray("embedding", vec);
                result.putString("cameraMode", cameraMode);
                promise.resolve(result);
            }

            @Override
            public void onError(String message) {
                promise.reject("FACE_SCAN_FAILED", message);
            }
        });
    }
}
