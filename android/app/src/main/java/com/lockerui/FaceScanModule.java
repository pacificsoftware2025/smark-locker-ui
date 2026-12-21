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
    private static FaceScanPreviewView activePreviewView;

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
        WritableMap map = Arguments.createMap();
        if (activePreviewView == null) {
            map.putBoolean("ready", false);
            map.putString("label", "Preview not mounted");
        } else {
            map.putBoolean("ready", activePreviewView.isReady());
            map.putString("label", activePreviewView.getActiveCameraLabel());
        }
        promise.resolve(map);
    }

    @ReactMethod
    public void switchCamera(Promise promise) {
        if (activePreviewView == null) {
            promise.reject("NO_PREVIEW", "Face scan camera view is not active.");
            return;
        }
        activePreviewView.post(() -> {
            activePreviewView.switchCameraMode();
            promise.resolve(true);
        });
    }

    @ReactMethod
    public void cancelFaceScan(Promise promise) {
        if (activePreviewView != null) {
            activePreviewView.cancelCapture();
        }
        promise.resolve(true);
    }

    @ReactMethod
    public void captureFaceEmbedding(Promise promise) {
        if (activePreviewView == null) {
            promise.reject("NO_PREVIEW", "Face scan camera view is not active.");
            return;
        }

        activePreviewView.captureAveragedEmbedding(new FaceScanPreviewView.EmbeddingResultCallback() {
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
