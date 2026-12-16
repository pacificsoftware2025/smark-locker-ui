package com.lockerui;

import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.uimanager.ViewManager;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

// ==============================================================================
// REACT NATIVE PACKAGE: LockerPackage
// Registers LockerModule into the React Native runtime.
// ==============================================================================
public class LockerPackage implements ReactPackage {

    @Override
    public List<NativeModule> createNativeModules(ReactApplicationContext reactContext) {
        List<NativeModule> modules = new ArrayList<>();
        modules.add(new LockerModule(reactContext));
        modules.add(new FaceScanModule(reactContext));
        return modules;
    }

    @Override
    public List<ViewManager> createViewManagers(ReactApplicationContext reactContext) {
        List<ViewManager> managers = new ArrayList<>();
        managers.add(new FaceScanViewManager(reactContext));
        managers.add(new AdVideoViewManager(reactContext));
        return managers;
    }
}
