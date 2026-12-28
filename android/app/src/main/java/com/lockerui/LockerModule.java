package com.lockerui;

import java.io.File;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.admin.DevicePolicyManager;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.bridge.Arguments;

import org.json.JSONObject;

import android_serialport_api.SerialServer;
import android_serialport_api.SerialControl;

// ==============================================================================
// REACT NATIVE NATIVE MODULE: LockerModule
// Bridges JavaScript calls from LockerBridge.js to SerialServer/SerialControl
// over RS485 (/dev/ttyS3 or /dev/ttyS2) and persists station config in SharedPreferences.
// ==============================================================================
public class LockerModule extends ReactContextBaseJavaModule {
    private static final String MODULE_NAME = "LockerModule";
    private static final String TAG = "LockerModule";
    private static final String PREFS_NAME = "SmartLockerPrefs";
    private static final String KEY_STATION_CONFIG_JSON = "stationConfigJson";
    private static final String KEY_OFFLINE_PIN_HASH = "offlineMasterPinHash";
    private static final String KEY_OFFLINE_PIN_SALT = "offlineMasterPinSalt";
    private static final String KEY_OFFLINE_PIN_ALGO = "offlineMasterPinAlgo";
    private static final String KEY_OFFLINE_PIN_SAVED_AT = "offlineMasterPinSavedAt";
    private static final String KEY_OFFLINE_PIN_FAIL_COUNT = "offlineMasterPinFailCount";
    private static final String KEY_OFFLINE_PIN_LOCKED_UNTIL = "offlineMasterPinLockedUntil";
    private static final int OFFLINE_PIN_PBKDF2_ITERATIONS = 50000;
    private static final int OFFLINE_PIN_KEY_BITS = 256;
    private static final int OFFLINE_PIN_MAX_ATTEMPTS = 5;
    private static final long OFFLINE_PIN_LOCKOUT_MS = 60_000L;
    private static final int MAX_TIMEOUT_MS = 5000;

    private boolean isInitialized = false;
    private String serialPort = "/dev/ttyS3";
    private SerialControl.LockBoardType boardType = SerialControl.LockBoardType.ATAT;

    public LockerModule(ReactApplicationContext reactContext) {
        super(reactContext);
    }

    @Override
    public String getName() {
        return MODULE_NAME;
    }

    /**
     * Initializes the RS485 serial communication port once.
     * Probes only standard industrial tablet serial ports (/dev/ttyS3 for MT, /dev/ttyS2 for LK).
     */
    private synchronized void ensureInitialized() {
        if (isInitialized) {
            return;
        }

        String[] candidatePorts = new String[] { "/dev/ttyS3", "/dev/ttyS2" };
        for (String port : candidatePorts) {
            File file = new File(port);
            if (!file.exists()) {
                continue;
            }
            try {
                Log.d(TAG, "Trying SerialServer.Init on " + port + " with type ATAT...");
                SerialControl.ResultMsg initResult = SerialServer.getInstance().Init(port, boardType);
                if (initResult != null && initResult.getErrType() == SerialControl.ErrorType.No_Error) {
                    serialPort = port;
                    isInitialized = true;
                    Log.d(TAG, "SerialServer initialized successfully on " + port);
                    break;
                } else {
                    String errDetail = initResult != null
                        ? (initResult.getErrType() + " " + initResult.getErrMsg())
                        : "null ResultMsg";
                    Log.w(TAG, "SerialServer.Init failed on " + port + ": " + errDetail);
                }
            } catch (Throwable e) {
                Log.w(TAG, "Hardware attempt on " + port + " failed: " + e.getMessage());
            }
        }

        if (!isInitialized) {
            Log.w(TAG, "No active physical RS485 port found (/dev/ttyS3 or /dev/ttyS2).");
        }
    }

    /**
     * Reads configured door count from persisted station JSON or legacy totalDoors key.
     */
    private int getConfiguredTotalDoors() {
        SharedPreferences prefs = getReactApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        int configuredDoors = 0;

        String jsonStr = prefs.getString(KEY_STATION_CONFIG_JSON, null);
        if (jsonStr != null && !jsonStr.trim().isEmpty()) {
            try {
                JSONObject obj = new JSONObject(jsonStr);
                configuredDoors = obj.optInt("totalDoors", 0);
            } catch (Exception e) {
                Log.w(TAG, "Failed parsing totalDoors from stationConfigJson: " + e.getMessage());
            }
        }

        if (configuredDoors <= 0) {
            configuredDoors = prefs.getInt("totalDoors", 0);
        }

        if (configuredDoors <= 0) {
            return SerialControl.MAX_DOOR_NUM;
        }

        return Math.min(configuredDoors, SerialControl.MAX_DOOR_NUM);
    }

    /**
     * Actuates the solenoid relay to pop open a locker compartment door.
     * @param boardId Board address (1 to 15)
     * @param doorNumber Solenoid slot (1 to configured totalDoors)
     * @param timeoutMs Solenoid pulse timeout in ms (1 to 5000)
     * @param promise React Native Promise returned to JavaScript
     */
    @ReactMethod
    public void openBox(int boardId, int doorNumber, int timeoutMs, Promise promise) {
        Log.i(TAG, "openBox called for Board: " + boardId + ", Door: " + doorNumber + ", Timeout: " + timeoutMs);

        if (boardId < 1 || boardId > SerialControl.MAX_BOX_NUM) {
            promise.reject("INVALID_BOARD_ID", "Invalid boardId " + boardId + ". Expected 1.." + SerialControl.MAX_BOX_NUM);
            return;
        }

        int maxDoors = getConfiguredTotalDoors();
        if (doorNumber < 1 || doorNumber > maxDoors) {
            promise.reject("INVALID_DOOR_NUMBER", "Invalid doorNumber " + doorNumber + ". Expected 1.." + maxDoors);
            return;
        }

        if (timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
            promise.reject("INVALID_TIMEOUT", "Invalid timeoutMs " + timeoutMs + ". Expected 1.." + MAX_TIMEOUT_MS + " ms");
            return;
        }

        try {
            ensureInitialized();

            if (!isInitialized) {
                if (!BuildConfig.DEBUG) {
                    Log.e(TAG, "RS485 hardware not connected in release build; rejecting openBox.");
                    promise.reject("HARDWARE_NOT_CONNECTED", "RS485 lock controller is not connected on /dev/ttyS3 or /dev/ttyS2.");
                    return;
                }
                Log.w(TAG, "Debug build without physical RS485 port attached; returning SUCCESS_NO_HARDWARE.");
                promise.resolve("SUCCESS_NO_HARDWARE");
                return;
            }

            SerialControl.ResultMsg result = SerialServer.getInstance().OpenBox(boardId, doorNumber, timeoutMs);

            if (result != null && result.getErrType() == SerialControl.ErrorType.No_Error) {
                Log.i(TAG, "Successfully unlocked Board: " + boardId + ", Door: " + doorNumber);
                promise.resolve("SUCCESS");
            } else {
                String errMsg = result != null ? result.getErrMsg() : "Unknown hardware error";
                if (errMsg == null || errMsg.trim().isEmpty()) {
                    errMsg = result != null && result.getErrType() != null
                        ? result.getErrType().name()
                        : "Lock controller did not respond";
                }
                Log.e(TAG, "Hardware returned error on Door #" + doorNumber + ": " + errMsg);
                promise.reject("DOOR_OPEN_FAILED", errMsg);
            }
        } catch (Throwable e) {
            String errMsg = e.getMessage() != null ? e.getMessage() : "Hardware serial communication failure";
            Log.e(TAG, "Hardware exception opening Door #" + doorNumber + ": " + errMsg);
            promise.reject("DOOR_OPEN_FAILED", errMsg);
        }
    }

    /**
     * Converts SerialControl.LockStatus into real physical door state for this cabinet's
     * ATAT lock board + microswitches.
     * On this hardware, a physically CLOSED/latched door outputs bit 1 / 02 (which the
     * supplier SDK labels LockStatus.Open), while a physically OPEN door outputs bit 0 / 00
     * (which the supplier SDK labels LockStatus.Close — matching SerialControl.java's own
     * protocol comment: "00 开门 02 锁门").
     */
    private boolean isHardwareDoorOpen(Object statusValue) {
        return statusValue == SerialControl.LockStatus.Close;
    }

    /**
     * Queries magnetic door status sensor (whether door is currently open or shut).
     */
    @ReactMethod
    public void isBoxOpen(int boardId, int doorNumber, Promise promise) {
        if (boardId < 1 || boardId > SerialControl.MAX_BOX_NUM) {
            promise.reject("INVALID_BOARD_ID", "Invalid boardId " + boardId);
            return;
        }

        int maxDoors = getConfiguredTotalDoors();
        if (doorNumber < 1 || doorNumber > maxDoors) {
            promise.reject("INVALID_DOOR_NUMBER", "Invalid doorNumber " + doorNumber);
            return;
        }

        try {
            ensureInitialized();
            if (!isInitialized) {
                promise.reject("HARDWARE_NOT_CONNECTED", "RS485 lock controller is not connected.");
                return;
            }

            SerialControl.ResultMsg result = SerialServer.getInstance().IsBoxOpen(boardId, doorNumber, 200);
            if (result != null
                    && result.getErrType() == SerialControl.ErrorType.No_Error
                    && result.getValue() instanceof SerialControl.LockStatus) {
                boolean isOpen = isHardwareDoorOpen(result.getValue());
                promise.resolve(isOpen);
            } else {
                String errName = result != null && result.getErrType() != null
                        ? result.getErrType().name()
                        : "NO_RESPONSE";
                promise.reject("DOOR_STATUS_READ_FAILED", "Serial sensor read failed for Door #" + doorNumber + ": " + errName);
            }
        } catch (Throwable e) {
            String errMsg = e.getMessage() != null ? e.getMessage() : "Door status sensor read error.";
            promise.reject("DOOR_STATUS_READ_FAILED", errMsg);
        }
    }

    /**
     * Reads physical open/closed latch sensor status for all doors on a lock board.
     * Uses fast single-packet IsBoxsOpen (0x07) for boards with <= 24 doors, and
     * automatically falls back to per-door IsBoxOpen (0x06) if needed.
     */
    @ReactMethod
    public void getAllDoorsStatus(int boardId, int totalDoorsHint, Promise promise) {
        if (boardId < 1 || boardId > SerialControl.MAX_BOX_NUM) {
            promise.reject("INVALID_BOARD_ID", "Invalid boardId " + boardId);
            return;
        }

        int doorCount = getConfiguredTotalDoors();
        if (totalDoorsHint >= 1 && totalDoorsHint <= SerialControl.MAX_DOOR_NUM) {
            doorCount = totalDoorsHint;
        }

        try {
            ensureInitialized();
            if (!isInitialized) {
                promise.reject("HARDWARE_NOT_CONNECTED", "RS485 lock controller is not connected.");
                return;
            }

            // Fast path: 1 RS485 packet (0x07) covers doors 1..24 on ATAT boards
            if (doorCount <= 24) {
                SerialControl.ResultMsg batchResult = SerialServer.getInstance().IsBoxsOpen(boardId, 300);
                if (batchResult != null
                        && batchResult.getErrType() == SerialControl.ErrorType.No_Error
                        && batchResult.getValue() instanceof SerialControl.LockStatus[]) {
                    SerialControl.LockStatus[] statuses = (SerialControl.LockStatus[]) batchResult.getValue();
                    if (doorCount > statuses.length) {
                        Log.w(
                            TAG,
                            "Configured totalDoors (" + doorCount + ") exceeds lock board 0x07 frame capacity ("
                                + statuses.length + "); ignoring unbacked slots above Door #" + statuses.length
                        );
                    }
                    WritableMap doorsMap = Arguments.createMap();
                    int limit = Math.min(doorCount, statuses.length);
                    int populatedCount = 0;
                    for (int i = 0; i < limit; i++) {
                        // Guard against any unpopulated/null slots so misconfigured door counts
                        // above the board's actual frame size never falsely report DOOR OPEN.
                        if (statuses[i] == null) {
                            continue;
                        }
                        int doorNum = i + 1;
                        String key = doorNum < 10 ? ("0" + doorNum) : String.valueOf(doorNum);
                        boolean isOpen = isHardwareDoorOpen(statuses[i]);
                        doorsMap.putBoolean(key, isOpen);
                        populatedCount++;
                    }

                    if (populatedCount > 0) {
                        WritableMap response = Arguments.createMap();
                        response.putMap("doors", doorsMap);
                        response.putString("mode", "batch_0x07");
                        promise.resolve(response);
                        return;
                    }
                }
            }

            // Fallback path: query doors individually via IsBoxOpen (0x06)
            WritableMap doorsMap = Arguments.createMap();
            int readCount = 0;
            String lastErrName = "NO_RESPONSE";

            for (int doorNum = 1; doorNum <= doorCount; doorNum++) {
                SerialControl.ResultMsg singleRes = SerialServer.getInstance().IsBoxOpen(boardId, doorNum, 150);
                if (singleRes != null
                        && singleRes.getErrType() == SerialControl.ErrorType.No_Error
                        && singleRes.getValue() instanceof SerialControl.LockStatus) {
                    String key = doorNum < 10 ? ("0" + doorNum) : String.valueOf(doorNum);
                    boolean isOpen = isHardwareDoorOpen(singleRes.getValue());
                    doorsMap.putBoolean(key, isOpen);
                    readCount++;
                } else {
                    lastErrName = (singleRes != null && singleRes.getErrType() != null)
                            ? singleRes.getErrType().name()
                            : "NO_RESPONSE";
                    // Fail fast if Door #1 cannot communicate with the board at all
                    if (doorNum == 1 && (singleRes == null
                            || singleRes.getErrType() == SerialControl.ErrorType.No_Init
                            || singleRes.getErrType() == SerialControl.ErrorType.Communication_Timeout
                            || singleRes.getErrType() == SerialControl.ErrorType.Invalid_Lock_Board_Type)) {
                        promise.reject("DOOR_STATUS_READ_FAILED", "RS485 sensor read failed: " + lastErrName);
                        return;
                    }
                }
            }

            if (readCount == 0) {
                promise.reject("DOOR_STATUS_READ_FAILED", "RS485 sensor read failed: " + lastErrName);
                return;
            }

            WritableMap response = Arguments.createMap();
            response.putMap("doors", doorsMap);
            response.putString("mode", "single_0x06");
            promise.resolve(response);
        } catch (Throwable e) {
            String errMsg = e.getMessage() != null ? e.getMessage() : "Door status sensor read error.";
            promise.reject("DOOR_STATUS_READ_FAILED", errMsg);
        }
    }

    /**
     * Persists the full station JSON config (stationId, hardwareId, stationName, totalDoors,
     * locationTag, doorSizes, bindingStatus, operatorName, deviceToken) into Android SharedPreferences
     * so machine identity, binding status, and deviceToken survive tablet reboots.
     */
    @ReactMethod
    public void saveMachineConfig(String configJson, Promise promise) {
        try {
            if (configJson == null || configJson.trim().isEmpty()) {
                promise.reject("CONFIG_SAVE_ERROR", "Station configuration JSON cannot be empty.");
                return;
            }

            JSONObject obj = new JSONObject(configJson);
            String stationId = obj.optString("stationId", "SETUP REQUIRED");
            String stationName = obj.optString("stationName", "Unprovisioned Station");
            int totalDoors = obj.optInt("totalDoors", 16);

            SharedPreferences prefs = getReactApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                .putString(KEY_STATION_CONFIG_JSON, obj.toString())
                .putString("stationId", stationId)
                .putString("stationName", stationName)
                .putInt("totalDoors", totalDoors)
                .apply();

            Log.i(TAG, "Saved full station JSON config: Station=" + stationId + ", Doors=" + totalDoors);
            promise.resolve(true);
        } catch (Exception e) {
            Log.e(TAG, "Failed to save machine config: " + e.getMessage());
            promise.reject("CONFIG_SAVE_ERROR", e.getMessage());
        }
    }

    /**
     * Reads saved full station JSON config from Android SharedPreferences.
     */
    @ReactMethod
    public void getMachineConfig(Promise promise) {
        try {
            SharedPreferences prefs = getReactApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            WritableMap map = Arguments.createMap();

            String jsonStr = prefs.getString(KEY_STATION_CONFIG_JSON, null);
            if (jsonStr != null && !jsonStr.trim().isEmpty()) {
                map.putString("configJson", jsonStr);
                try {
                    JSONObject obj = new JSONObject(jsonStr);
                    map.putString("stationId", obj.optString("stationId", null));
                    map.putString("stationName", obj.optString("stationName", null));
                    map.putInt("totalDoors", obj.optInt("totalDoors", 0));
                } catch (Exception parseErr) {
                    map.putString("stationId", prefs.getString("stationId", null));
                    map.putString("stationName", prefs.getString("stationName", null));
                    map.putInt("totalDoors", prefs.getInt("totalDoors", 0));
                }
            } else {
                map.putString("stationId", prefs.getString("stationId", null));
                map.putString("stationName", prefs.getString("stationName", null));
                map.putInt("totalDoors", prefs.getInt("totalDoors", 0));
            }

            promise.resolve(map);
        } catch (Exception e) {
            Log.e(TAG, "Failed to get machine config: " + e.getMessage());
            promise.reject("CONFIG_READ_ERROR", e.getMessage());
        }
    }

    /**
     * Exposes the build-time Android provisioning key (injected via Gradle BuildConfig)
     * so unbound tablets can authenticate initial pairing without shipping secrets in web/dist.
     */
    @ReactMethod
    public void getKioskPairingKey(Promise promise) {
        String key = BuildConfig.KIOSK_PAIRING_KEY != null ? BuildConfig.KIOSK_PAIRING_KEY : "";
        promise.resolve(key);
    }

    /**
     * Reports current kiosk lock status (Device Owner / Lock Task Mode),
     * saved screen brightness %, and current Airplane Mode state for Admin -> System tab.
     */
    @ReactMethod
    public void getSystemControlStatus(Promise promise) {
        try {
            ReactApplicationContext ctx = getReactApplicationContext();
            DevicePolicyManager dpm = (DevicePolicyManager) ctx.getSystemService(Context.DEVICE_POLICY_SERVICE);
            ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);

            boolean isDeviceOwner = dpm != null && dpm.isDeviceOwnerApp(ctx.getPackageName());
            boolean isLockTaskActive = false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && am != null) {
                isLockTaskActive = am.getLockTaskModeState() != ActivityManager.LOCK_TASK_MODE_NONE;
            }

            SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            int savedBrightness = prefs.getInt(MainActivity.KEY_SCREEN_BRIGHTNESS, -1);
            int displayBrightness = savedBrightness;
            if (displayBrightness < 0) {
                try {
                    int sysBrightness = Settings.System.getInt(ctx.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, 180);
                    displayBrightness = Math.max(5, Math.min(100, Math.round((sysBrightness / 255.0f) * 100.0f)));
                } catch (Exception ignored) {
                    displayBrightness = 80;
                }
            }

            boolean airplaneModeOn = Settings.Global.getInt(
                ctx.getContentResolver(),
                Settings.Global.AIRPLANE_MODE_ON,
                0
            ) != 0;

            WritableMap map = Arguments.createMap();
            map.putBoolean("isDeviceOwner", isDeviceOwner);
            map.putBoolean("isLockTaskActive", isLockTaskActive);
            map.putInt("brightness", displayBrightness);
            map.putBoolean("usingAutoBrightness", savedBrightness < 0);
            map.putBoolean("airplaneModeOn", airplaneModeOn);
            promise.resolve(map);
        } catch (Exception e) {
            Log.e(TAG, "getSystemControlStatus failed: " + e.getMessage());
            promise.reject("SYSTEM_STATUS_ERROR", e.getMessage());
        }
    }

    /**
     * Reboots the Android tablet cleanly via DevicePolicyManager.reboot() when Device Owner,
     * or restarts the Smart Locker kiosk app process cleanly otherwise.
     */
    @ReactMethod
    public void restartKiosk(Promise promise) {
        // Track whether the React Native Promise was already settled so catch() NEVER calls
        // promise.reject() after promise.resolve() (which would crash React Native on Android).
        boolean promiseSettled = false;
        try {
            ReactApplicationContext ctx = getReactApplicationContext();
            DevicePolicyManager dpm = (DevicePolicyManager) ctx.getSystemService(Context.DEVICE_POLICY_SERVICE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && dpm != null && dpm.isDeviceOwnerApp(ctx.getPackageName())) {
                ComponentName admin = KioskDeviceAdminReceiver.getComponentName(ctx);
                WritableMap result = Arguments.createMap();
                result.putString("mode", "device_reboot");
                promiseSettled = true;
                promise.resolve(result);
                dpm.reboot(admin);
                return;
            }

            // Standard mode fallback: restart the kiosk app cleanly
            final Activity activity = getCurrentActivity();
            Intent launchIntent = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
            if (launchIntent == null) {
                promiseSettled = true;
                promise.reject("RESTART_ERROR", "Unable to resolve kiosk launch intent.");
                return;
            }
            final Intent restartIntent = Intent.makeRestartActivityTask(launchIntent.getComponent());
            restartIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);

            WritableMap result = Arguments.createMap();
            result.putString("mode", "app_restart");
            promiseSettled = true;
            promise.resolve(result);

            if (activity != null) {
                // Lift kiosk lock and launch the fresh restart task on the Android UI thread because
                // suspendKioskLockForAdmin() updates WindowInsets / system UI flags.
                // Do NOT kill myPid() afterwards: makeRestartActivityTask launches the new MainActivity
                // inside the same process, so killing myPid() would terminate the newly booted activity.
                activity.runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            if (activity instanceof MainActivity) {
                                ((MainActivity) activity).suspendKioskLockForAdmin();
                            }
                            try {
                                activity.startActivity(restartIntent);
                            } catch (Exception startErr) {
                                ctx.startActivity(restartIntent);
                            }
                            activity.finish();
                        } catch (Exception uiErr) {
                            Log.e(TAG, "restartKiosk UI launch failed: " + uiErr.getMessage());
                        }
                    }
                });
            } else {
                ctx.startActivity(restartIntent);
            }
        } catch (Exception e) {
            Log.e(TAG, "restartKiosk failed: " + e.getMessage());
            if (!promiseSettled) {
                promise.reject("RESTART_ERROR", e.getMessage());
            }
        }
    }

    /**
     * Unlocks Kiosk Lock Task Mode and opens the Android tablet Home launcher screen.
     * Re-opening the Smart Locker app automatically re-locks kiosk mode.
     */
    @ReactMethod
    public void exitToTabletHome(Promise promise) {
        Activity activity = getCurrentActivity();
        if (activity == null) {
            promise.reject("NO_ACTIVITY", "Kiosk activity is not active.");
            return;
        }
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (activity instanceof MainActivity) {
                        ((MainActivity) activity).suspendKioskLockForAdmin();
                    }
                    Intent homeIntent = new Intent(Intent.ACTION_MAIN);
                    homeIntent.addCategory(Intent.CATEGORY_HOME);
                    homeIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    activity.startActivity(homeIntent);
                    promise.resolve(true);
                } catch (Exception e) {
                    Log.e(TAG, "exitToTabletHome failed: " + e.getMessage());
                    promise.reject("EXIT_HOME_ERROR", e.getMessage());
                }
            }
        });
    }

    /**
     * Suspends kiosk lock temporarily and redirects to Android Wi-Fi Settings.
     */
    @ReactMethod
    public void openWifiSettings(Promise promise) {
        launchAndroidSettings(Settings.ACTION_WIFI_SETTINGS, Settings.ACTION_SETTINGS, promise);
    }

    /**
     * Suspends kiosk lock temporarily and redirects to Android Flight / Airplane Mode Settings.
     */
    @ReactMethod
    public void openFlightModeSettings(Promise promise) {
        launchAndroidSettings(Settings.ACTION_AIRPLANE_MODE_SETTINGS, Settings.ACTION_WIRELESS_SETTINGS, promise);
    }

    /**
     * Suspends kiosk lock temporarily and redirects to Android Display / Brightness Settings.
     */
    @ReactMethod
    public void openDisplaySettings(Promise promise) {
        launchAndroidSettings(Settings.ACTION_DISPLAY_SETTINGS, Settings.ACTION_SETTINGS, promise);
    }

    /**
     * Adjusts the kiosk screen brightness immediately (5..100, or -1 for system Auto)
     * and persists it in SharedPreferences so it stays set across app restarts.
     *
     * When Device Owner or WRITE_SETTINGS permission is available, updates Android's real
     * system brightness (Settings.System) first so brightness changes take effect immediately
     * even while a React Native <Modal> Dialog (such as AdminSetupModal) is focused on top.
     */
    @ReactMethod
    public void setScreenBrightness(int percent, Promise promise) {
        Activity activity = getCurrentActivity();
        if (activity == null) {
            promise.reject("NO_ACTIVITY", "Kiosk activity is not active.");
            return;
        }
        final int cleanPercent = percent < 0 ? -1 : Math.max(5, Math.min(100, percent));
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    ReactApplicationContext ctx = getReactApplicationContext();
                    DevicePolicyManager dpm = (DevicePolicyManager) ctx.getSystemService(Context.DEVICE_POLICY_SERVICE);
                    boolean isDeviceOwner = dpm != null && dpm.isDeviceOwnerApp(ctx.getPackageName());
                    boolean canWriteSettings = Build.VERSION.SDK_INT < Build.VERSION_CODES.M
                        || Settings.System.canWrite(ctx);

                    if (isDeviceOwner || canWriteSettings) {
                        try {
                            applySystemBrightnessSetting(ctx, dpm, isDeviceOwner, canWriteSettings, cleanPercent);
                        } catch (Exception sysErr) {
                            Log.w(TAG, "System brightness write skipped (falling back to window brightness): " + sysErr.getMessage());
                        }
                    }

                    SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                    prefs.edit().putInt(MainActivity.KEY_SCREEN_BRIGHTNESS, cleanPercent).apply();
                    if (activity instanceof MainActivity) {
                        ((MainActivity) activity).applyWindowBrightnessPercent(cleanPercent);
                    }
                    // Resolve cleanPercent directly to stay 100% compatible with LockerBridge.js callers.
                    promise.resolve(cleanPercent);
                } catch (Exception e) {
                    Log.e(TAG, "setScreenBrightness failed: " + e.getMessage());
                    promise.reject("BRIGHTNESS_ERROR", e.getMessage());
                }
            }
        });
    }

    /**
     * Writes Android system brightness mode & level (0..255). Uses DevicePolicyManager on
     * Android 9+ Device Owner kiosks, falling back cleanly to Settings.System.putInt when permitted.
     */
    private void applySystemBrightnessSetting(
        ReactApplicationContext ctx,
        DevicePolicyManager dpm,
        boolean isDeviceOwner,
        boolean canWriteSettings,
        int cleanPercent
    ) {
        int brightness255 = Math.max(13, Math.min(255, Math.round((cleanPercent / 100.0f) * 255.0f)));
        if (isDeviceOwner && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && dpm != null) {
            try {
                ComponentName admin = KioskDeviceAdminReceiver.getComponentName(ctx);
                if (cleanPercent < 0) {
                    dpm.setSystemSetting(
                        admin,
                        Settings.System.SCREEN_BRIGHTNESS_MODE,
                        String.valueOf(Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC)
                    );
                } else {
                    dpm.setSystemSetting(
                        admin,
                        Settings.System.SCREEN_BRIGHTNESS_MODE,
                        String.valueOf(Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL)
                    );
                    dpm.setSystemSetting(
                        admin,
                        Settings.System.SCREEN_BRIGHTNESS,
                        String.valueOf(brightness255)
                    );
                }
                return;
            } catch (Exception dpmErr) {
                if (!canWriteSettings) {
                    throw dpmErr;
                }
            }
        }

        if (canWriteSettings || isDeviceOwner) {
            if (cleanPercent < 0) {
                Settings.System.putInt(
                    ctx.getContentResolver(),
                    Settings.System.SCREEN_BRIGHTNESS_MODE,
                    Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC
                );
            } else {
                Settings.System.putInt(
                    ctx.getContentResolver(),
                    Settings.System.SCREEN_BRIGHTNESS_MODE,
                    Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL
                );
                Settings.System.putInt(
                    ctx.getContentResolver(),
                    Settings.System.SCREEN_BRIGHTNESS,
                    brightness255
                );
            }
        }
    }

    private void launchAndroidSettings(final String primaryAction, final String fallbackAction, final Promise promise) {
        Activity activity = getCurrentActivity();
        if (activity == null) {
            promise.reject("NO_ACTIVITY", "Kiosk activity is not active.");
            return;
        }
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    if (activity instanceof MainActivity) {
                        ((MainActivity) activity).suspendKioskLockForAdmin();
                    }
                    Intent intent = new Intent(primaryAction);
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    try {
                        activity.startActivity(intent);
                    } catch (ActivityNotFoundException notFound) {
                        if (fallbackAction != null) {
                            Intent fallback = new Intent(fallbackAction);
                            fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            activity.startActivity(fallback);
                        } else {
                            throw notFound;
                        }
                    }
                    promise.resolve(true);
                } catch (Exception e) {
                    Log.e(TAG, "launchAndroidSettings failed for " + primaryAction + ": " + e.getMessage());
                    promise.reject("SETTINGS_LAUNCH_ERROR", e.getMessage());
                }
            }
        });
    }

    /**
     * Derives a salted PBKDF2 key for the Offline Master PIN fallback.
     * Think of this like Node.js crypto.pbkdf2Sync(pin, salt, 50000, 32, 'sha256'):
     * the plaintext PIN is never stored on disk, only its random salt and derived hash.
     */
    private byte[] deriveOfflinePinBytes(String pin, byte[] salt, String algorithm) throws Exception {
        PBEKeySpec spec = new PBEKeySpec(
            pin.toCharArray(),
            salt,
            OFFLINE_PIN_PBKDF2_ITERATIONS,
            OFFLINE_PIN_KEY_BITS
        );
        try {
            SecretKeyFactory skf = SecretKeyFactory.getInstance(algorithm);
            return skf.generateSecret(spec).getEncoded();
        } finally {
            spec.clearPassword();
        }
    }

    /**
     * Caches a salted PBKDF2 hash of the Master Setup PIN after a successful online
     * server verification so technicians can still open Wi-Fi / System Settings if
     * the internet or backend server is temporarily down.
     */
    @ReactMethod
    public void saveOfflineMasterPinHash(String pin, Promise promise) {
        try {
            String cleanPin = pin != null ? pin.trim() : "";
            if (!cleanPin.matches("\\d{6}")) {
                promise.reject("INVALID_PIN", "Master PIN must be exactly 6 digits.");
                return;
            }

            byte[] salt = new byte[16];
            new SecureRandom().nextBytes(salt);

            String algorithm = "PBKDF2WithHmacSHA256";
            byte[] hashBytes;
            try {
                hashBytes = deriveOfflinePinBytes(cleanPin, salt, algorithm);
            } catch (NoSuchAlgorithmException fallbackEx) {
                algorithm = "PBKDF2WithHmacSHA1";
                hashBytes = deriveOfflinePinBytes(cleanPin, salt, algorithm);
            }

            String saltB64 = Base64.encodeToString(salt, Base64.NO_WRAP);
            String hashB64 = Base64.encodeToString(hashBytes, Base64.NO_WRAP);

            SharedPreferences prefs = getReactApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                .putString(KEY_OFFLINE_PIN_SALT, saltB64)
                .putString(KEY_OFFLINE_PIN_HASH, hashB64)
                .putString(KEY_OFFLINE_PIN_ALGO, algorithm)
                .putLong(KEY_OFFLINE_PIN_SAVED_AT, System.currentTimeMillis())
                .putInt(KEY_OFFLINE_PIN_FAIL_COUNT, 0)
                .putLong(KEY_OFFLINE_PIN_LOCKED_UNTIL, 0L)
                .apply();

            promise.resolve(true);
        } catch (Exception e) {
            Log.e(TAG, "saveOfflineMasterPinHash failed: " + e.getMessage());
            promise.reject("OFFLINE_PIN_SAVE_ERROR", e.getMessage());
        }
    }

    /**
     * Verifies a 6-digit PIN strictly against the tablet's locally cached salted hash
     * when the cloud API is unreachable. Enforces 5 max attempts before a 60s lockout.
     */
    @ReactMethod
    public void verifyOfflineMasterPin(String pin, Promise promise) {
        try {
            SharedPreferences prefs = getReactApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String saltB64 = prefs.getString(KEY_OFFLINE_PIN_SALT, null);
            String hashB64 = prefs.getString(KEY_OFFLINE_PIN_HASH, null);
            String algorithm = prefs.getString(KEY_OFFLINE_PIN_ALGO, "PBKDF2WithHmacSHA256");

            WritableMap result = Arguments.createMap();
            if (saltB64 == null || hashB64 == null || saltB64.isEmpty() || hashB64.isEmpty()) {
                result.putBoolean("valid", false);
                result.putBoolean("hasCachedPin", false);
                result.putBoolean("locked", false);
                result.putInt("remainingLockSeconds", 0);
                result.putInt("remainingAttempts", 0);
                promise.resolve(result);
                return;
            }

            long now = System.currentTimeMillis();
            long lockedUntil = prefs.getLong(KEY_OFFLINE_PIN_LOCKED_UNTIL, 0L);
            if (lockedUntil > now) {
                int remainingSec = (int) Math.ceil((lockedUntil - now) / 1000.0);
                result.putBoolean("valid", false);
                result.putBoolean("hasCachedPin", true);
                result.putBoolean("locked", true);
                result.putInt("remainingLockSeconds", Math.max(1, remainingSec));
                result.putInt("remainingAttempts", 0);
                promise.resolve(result);
                return;
            }

            String cleanPin = pin != null ? pin.trim() : "";
            byte[] salt = Base64.decode(saltB64, Base64.NO_WRAP);
            byte[] expectedHash = Base64.decode(hashB64, Base64.NO_WRAP);
            byte[] actualHash = deriveOfflinePinBytes(cleanPin, salt, algorithm);

            boolean matches = MessageDigest.isEqual(expectedHash, actualHash);
            if (matches) {
                prefs.edit()
                    .putInt(KEY_OFFLINE_PIN_FAIL_COUNT, 0)
                    .putLong(KEY_OFFLINE_PIN_LOCKED_UNTIL, 0L)
                    .apply();

                result.putBoolean("valid", true);
                result.putBoolean("hasCachedPin", true);
                result.putBoolean("locked", false);
                result.putInt("remainingLockSeconds", 0);
                result.putInt("remainingAttempts", OFFLINE_PIN_MAX_ATTEMPTS);
                promise.resolve(result);
                return;
            }

            int nextFailCount = prefs.getInt(KEY_OFFLINE_PIN_FAIL_COUNT, 0) + 1;
            if (nextFailCount >= OFFLINE_PIN_MAX_ATTEMPTS) {
                prefs.edit()
                    .putInt(KEY_OFFLINE_PIN_FAIL_COUNT, 0)
                    .putLong(KEY_OFFLINE_PIN_LOCKED_UNTIL, now + OFFLINE_PIN_LOCKOUT_MS)
                    .apply();

                result.putBoolean("valid", false);
                result.putBoolean("hasCachedPin", true);
                result.putBoolean("locked", true);
                result.putInt("remainingLockSeconds", (int) (OFFLINE_PIN_LOCKOUT_MS / 1000L));
                result.putInt("remainingAttempts", 0);
            } else {
                prefs.edit()
                    .putInt(KEY_OFFLINE_PIN_FAIL_COUNT, nextFailCount)
                    .apply();

                result.putBoolean("valid", false);
                result.putBoolean("hasCachedPin", true);
                result.putBoolean("locked", false);
                result.putInt("remainingLockSeconds", 0);
                result.putInt("remainingAttempts", OFFLINE_PIN_MAX_ATTEMPTS - nextFailCount);
            }

            promise.resolve(result);
        } catch (Exception e) {
            Log.e(TAG, "verifyOfflineMasterPin failed: " + e.getMessage());
            promise.reject("OFFLINE_PIN_VERIFY_ERROR", e.getMessage());
        }
    }

    /**
     * Checks whether this tablet already has an offline Master PIN hash cached from a prior online login.
     */
    @ReactMethod
    public void hasOfflineMasterPin(Promise promise) {
        try {
            SharedPreferences prefs = getReactApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String saltB64 = prefs.getString(KEY_OFFLINE_PIN_SALT, null);
            String hashB64 = prefs.getString(KEY_OFFLINE_PIN_HASH, null);
            promise.resolve(saltB64 != null && hashB64 != null && !saltB64.isEmpty() && !hashB64.isEmpty());
        } catch (Exception e) {
            promise.resolve(false);
        }
    }
}
