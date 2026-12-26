import { NativeModules, Platform } from 'react-native';
import { ENV } from '../config/env';
import { LoggerService } from '../services/logger';

// ==============================================================================
// HARDWARE NATIVE BRIDGE HELPER (GEMINI.md Rule 2 & 3)
// In Vanilla JS: Like calling an async fetch('/api/open-box') or Web Worker.
// In React Native: Calls our Android Java module LockerModule.java via NativeModules.
// ==============================================================================

const { LockerModule } = NativeModules;

// Fault simulation is strictly restricted to development builds (__DEV__ === true)
// so production tablets can never accidentally leave a simulated solenoid fault enabled.
const isDevRuntime = typeof __DEV__ !== 'undefined' && __DEV__;

const SIM_FAULT_STORAGE_KEY = 'SMART_LOCKER_SIM_FAULT_DOOR';
let simulatedFaultDoorMem = null;

export function getSimulatedFaultDoor() {
  if (!isDevRuntime) {
    return null;
  }
  if (simulatedFaultDoorMem !== null) {
    return simulatedFaultDoorMem;
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(SIM_FAULT_STORAGE_KEY);
      if (saved === 'ALL') {
        simulatedFaultDoorMem = 'ALL';
        return 'ALL';
      }
      const parsed = parseInt(saved, 10);
      if (!isNaN(parsed) && parsed > 0) {
        simulatedFaultDoorMem = parsed;
        return parsed;
      }
    }
  } catch (err) {
    // Ignore storage read errors
  }
  return null;
}

export function setSimulatedFaultDoor(doorTarget) {
  if (!isDevRuntime) {
    simulatedFaultDoorMem = null;
    return null;
  }
  let cleanVal = null;
  if (doorTarget === 'ALL') {
    cleanVal = 'ALL';
  } else {
    const parsed = parseInt(doorTarget, 10);
    if (!isNaN(parsed) && parsed > 0) {
      cleanVal = parsed;
    }
  }
  simulatedFaultDoorMem = cleanVal;

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (cleanVal === null) {
        window.localStorage.removeItem(SIM_FAULT_STORAGE_KEY);
      } else {
        window.localStorage.setItem(SIM_FAULT_STORAGE_KEY, String(cleanVal));
      }
    }
  } catch (err) {
    // Ignore storage write errors
  }
  return cleanVal;
}

export async function openLockerDoor(boardId, doorNumber, timeoutMs = ENV.serialTimeoutMs) {
  if (isDevRuntime) {
    const activeFault = getSimulatedFaultDoor();
    if (activeFault === 'ALL' || (typeof activeFault === 'number' && activeFault === Number(doorNumber))) {
      const boxTag = String(doorNumber).padStart(2, '0');
      const simErr = new Error(`Simulated RS485 failure: Box #${boxTag} solenoid did not respond.`);
      LoggerService.addLog('ERROR', 'SERIAL_RS485', simErr.message);
      throw simErr;
    }
  }

  // If running inside the compiled Android APK on the physical tablet:
  if (LockerModule && typeof LockerModule.openBox === 'function') {
    try {
      const result = await LockerModule.openBox(boardId, doorNumber, timeoutMs);
      if (result !== 'SUCCESS') {
        const hardwareRejectedError = new Error(
          `Hardware did not confirm door unlock for Board ${boardId}, Door #${doorNumber} (status: ${String(result || 'UNKNOWN')}).`
        );
        LoggerService.addLog('ERROR', 'SERIAL_RS485', hardwareRejectedError.message);
        throw hardwareRejectedError;
      }
      LoggerService.addLog('SUCCESS', 'RELAY', `Hardware openBox: Board ${boardId}, Door #${doorNumber} (${result}).`);
      return result;
    } catch (hardwareError) {
      console.error('Serial hardware error:', hardwareError.message);
      LoggerService.addLog('ERROR', 'SERIAL_RS485', `RS485 openBox error: Board ${boardId}, Door #${doorNumber}: ${hardwareError.message}`);
      throw hardwareError;
    }
  }

  if (Platform.OS === 'android') {
    const missingModuleErr = new Error('Native LockerModule hardware bridge is not available.');
    LoggerService.addLog('ERROR', 'SERIAL_RS485', missingModuleErr.message);
    throw missingModuleErr;
  }

  // Web Browser Preview Simulation fallback:
  console.log(`[WEB PREVIEW] Simulated opening Locker: Board ${boardId}, Door ${doorNumber}`);
  LoggerService.addLog('HARDWARE', 'RELAY', `[SIMULATION] openBox: Board ${boardId}, Door #${doorNumber} (Web preview pulse).`);
  return 'SUCCESS';
}

/**
 * Reads sensor status of an individual door.
 * Propagates hardware/serial errors so callers never mistake a sensor failure for a shut door.
 */
export async function isLockerBoxOpen(boardId, doorNumber) {
  if (LockerModule && typeof LockerModule.isBoxOpen === 'function') {
    try {
      return await LockerModule.isBoxOpen(boardId, doorNumber);
    } catch (err) {
      LoggerService.addLog('ERROR', 'DOOR_SENSOR', `Door #${doorNumber} sensor read failed: ${err.message}`);
      throw err;
    }
  }
  return false;
}

/**
 * Returns true only when running inside the real Android kiosk APK with the native
 * RS485 sensor bridge available (returns false in Vite web preview).
 */
export function hasNativeDoorSensors() {
  return Boolean(
    LockerModule &&
      (typeof LockerModule.getAllDoorsStatus === 'function' ||
        typeof LockerModule.isBoxOpen === 'function')
  );
}

/**
 * Reads physical open/closed latch sensor status for all doors on a lock board.
 * Think of this like calling fetch('/api/hardware/doors') — it queries our Android
 * Java bridge (IsBoxsOpen 0x07, with 0x06 fallback) and resolves a map like:
 *   { doors: { '01': false, '02': true, ... }, mode: 'batch_0x07' }
 * Returns null in web preview so browser tests never overwrite real kiosk sensor telemetry.
 */
export async function getAllLockerDoorsStatus(boardId = 1, totalDoorsHint = 0) {
  if (LockerModule && typeof LockerModule.getAllDoorsStatus === 'function') {
    const res = await LockerModule.getAllDoorsStatus(boardId, Number(totalDoorsHint) || 0);
    if (res && res.doors && typeof res.doors === 'object') {
      return {
        doors: res.doors,
        mode: res.mode || 'batch_0x07',
      };
    }
    throw new Error('Invalid door sensor response from native bridge.');
  }
  return null;
}

/**
 * Saves full station JSON configuration to Android SharedPreferences.
 */
export async function saveNativeMachineConfig(config) {
  if (LockerModule && typeof LockerModule.saveMachineConfig === 'function') {
    try {
      const payload = typeof config === 'string' ? config : JSON.stringify(config || {});
      return await LockerModule.saveMachineConfig(payload);
    } catch (err) {
      console.warn('Failed to save native config:', err.message);
    }
  }
  return false;
}

/**
 * Reads full station JSON configuration from Android SharedPreferences.
 */
export async function getNativeMachineConfig() {
  if (LockerModule && typeof LockerModule.getMachineConfig === 'function') {
    try {
      const config = await LockerModule.getMachineConfig();
      if (config && config.configJson) {
        try {
          const parsed = JSON.parse(config.configJson);
          if (parsed && parsed.stationId) {
            return parsed;
          }
        } catch (parseErr) {
          console.warn('Failed to parse native stationConfigJson:', parseErr.message);
        }
      }
      if (config && config.stationId) {
        return config;
      }
    } catch (err) {
      console.warn('Failed to read native config:', err.message);
    }
  }
  return null;
}

let cachedNativePairingKey = null;

/**
 * Reads the build-time Android kiosk provisioning key from LockerModule.getKioskPairingKey().
 * Like reading an environment secret on Express startup, except scoped strictly to the APK;
 * returns '' on web preview so secrets are never shipped in web/dist.
 */
export async function getNativeKioskPairingKey() {
  if (cachedNativePairingKey !== null) {
    return cachedNativePairingKey;
  }
  if (LockerModule && typeof LockerModule.getKioskPairingKey === 'function') {
    try {
      const key = await LockerModule.getKioskPairingKey();
      cachedNativePairingKey = typeof key === 'string' ? key.trim() : '';
      return cachedNativePairingKey;
    } catch (err) {
      console.warn('Failed to read native kiosk pairing key:', err.message);
    }
  }
  cachedNativePairingKey = '';
  return '';
}

/**
 * Reads live Android kiosk system control status (Device Owner lock state, brightness, flight mode).
 * Think of this like calling a GET /api/system/status route, except against our Android Java bridge.
 */
export async function getSystemControlStatus() {
  if (LockerModule && typeof LockerModule.getSystemControlStatus === 'function') {
    return await LockerModule.getSystemControlStatus();
  }
  return {
    isNativeAndroid: false,
    isDeviceOwner: false,
    isLockTaskActive: false,
    brightness: 80,
    usingAutoBrightness: true,
    airplaneModeOn: false,
  };
}

/**
 * Reboots the tablet (when Device Owner) or restarts the Smart Locker kiosk app cleanly.
 */
export async function restartKioskDevice() {
  if (LockerModule && typeof LockerModule.restartKiosk === 'function') {
    return await LockerModule.restartKiosk();
  }
  throw new Error('Restart is only available on the Android kiosk tablet.');
}

/**
 * Unlocks Kiosk Lock Task Mode and exits to the Android tablet Home screen.
 */
export async function exitKioskToTabletHome() {
  if (LockerModule && typeof LockerModule.exitToTabletHome === 'function') {
    return await LockerModule.exitToTabletHome();
  }
  throw new Error('Exit to tablet Home is only available on the Android kiosk tablet.');
}

/**
 * Redirects to Android Wi-Fi Settings (temporarily lifting kiosk lock while in Settings).
 */
export async function openTabletWifiSettings() {
  if (LockerModule && typeof LockerModule.openWifiSettings === 'function') {
    return await LockerModule.openWifiSettings();
  }
  throw new Error('WiFi Settings is only available on the Android kiosk tablet.');
}

/**
 * Redirects to Android Flight / Airplane Mode Settings.
 */
export async function openTabletFlightModeSettings() {
  if (LockerModule && typeof LockerModule.openFlightModeSettings === 'function') {
    return await LockerModule.openFlightModeSettings();
  }
  throw new Error('Flight Mode Settings is only available on the Android kiosk tablet.');
}

/**
 * Redirects to Android Display / Brightness Settings.
 */
export async function openTabletDisplaySettings() {
  if (LockerModule && typeof LockerModule.openDisplaySettings === 'function') {
    return await LockerModule.openDisplaySettings();
  }
  throw new Error('Display Settings is only available on the Android kiosk tablet.');
}

/**
 * Sets kiosk screen brightness (5..100, or -1 for system Auto) and persists across reboots.
 */
export async function setTabletScreenBrightness(percent) {
  if (LockerModule && typeof LockerModule.setScreenBrightness === 'function') {
    return await LockerModule.setScreenBrightness(percent);
  }
  throw new Error('Brightness control is only available on the Android kiosk tablet.');
}

/**
 * Caches a salted PBKDF2 hash of the last online-verified Master Setup PIN in Android
 * private SharedPreferences (never plaintext). Think of this like bcrypt.hash() in Express,
 * saved locally on the tablet so technicians are never locked out during an internet outage.
 */
export async function saveOfflineMasterPin(pin) {
  if (LockerModule && typeof LockerModule.saveOfflineMasterPinHash === 'function') {
    try {
      return await LockerModule.saveOfflineMasterPinHash(String(pin || '').trim());
    } catch (err) {
      console.warn('Failed to cache offline Master PIN hash:', err.message);
    }
  }
  return false;
}

/**
 * Verifies a 6-digit PIN against the tablet's cached salted PBKDF2 hash when offline.
 * Returns { valid, hasCachedPin, locked, remainingLockSeconds, remainingAttempts }.
 */
export async function verifyOfflineMasterPin(pin) {
  if (LockerModule && typeof LockerModule.verifyOfflineMasterPin === 'function') {
    try {
      return await LockerModule.verifyOfflineMasterPin(String(pin || '').trim());
    } catch (err) {
      console.warn('Failed to verify offline Master PIN:', err.message);
    }
  }
  return {
    valid: false,
    hasCachedPin: false,
    locked: false,
    remainingLockSeconds: 0,
    remainingAttempts: 0,
  };
}

/**
 * Checks whether an offline Master PIN fallback hash has already been cached on this tablet.
 */
export async function hasOfflineMasterPin() {
  if (LockerModule && typeof LockerModule.hasOfflineMasterPin === 'function') {
    try {
      return Boolean(await LockerModule.hasOfflineMasterPin());
    } catch (err) {
      return false;
    }
  }
  return false;
}
