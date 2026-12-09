package com.lockerui;

import androidx.annotation.NonNull;

import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.uimanager.SimpleViewManager;
import com.facebook.react.uimanager.ThemedReactContext;

public class FaceScanViewManager extends SimpleViewManager<FaceScanPreviewView> {
    public static final String REACT_CLASS = "FaceScanPreviewView";
    private final ReactApplicationContext reactContext;

    public FaceScanViewManager(ReactApplicationContext reactContext) {
        this.reactContext = reactContext;
    }

    @NonNull
    @Override
    public String getName() {
        return REACT_CLASS;
    }

    @NonNull
    @Override
    protected FaceScanPreviewView createViewInstance(@NonNull ThemedReactContext themedReactContext) {
        return new FaceScanPreviewView(reactContext);
    }
}
