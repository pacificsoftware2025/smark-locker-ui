import { getNativeMachineConfig, saveNativeMachineConfig } from '../native/LockerBridge';
import { ENV } from '../config/env';

const STORAGE_KEY = 'SMART_LOCKER_STATION_CONFIG';
const TERMINAL_HARDWARE_ID_KEY = 'SMART_LOCKER_TERMINAL_HARDWARE_ID';

// In-memory cache of the per-station deviceToken (like a module-level session variable in Node.js)
// so every fetch() call in api.js can attach x-station-token without re-reading disk each time.
let cachedDeviceToken = '';
let sessionFallbackHardwareId = '';

/**
 * Generates a 10-digit Locker ID (e.g. SLL-4829104736) using Web Crypto when available.
 */
export function generatePermanentLockerId() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(2);
    globalThis.crypto.getRandomValues(arr);
    const firstDigit = 1 + (arr[0] % 9);
    const remainingNine = String(arr[1] % 1000000000).padStart(9, '0');
    return `SLL-${firstDigit}${remainingNine}`;
  }
  const randomNum = Math.floor(1000000000 + Math.random() * 9000000000);
  return `SLL-${randomNum}`;
}

/**
 * Returns or generates a persistent hardware terminal ID (e.g. SLL-4829104736) for this kiosk.
 */
export function getTerminalHardwareId() {
  if (typeof window !== 'undefined' && window.localStorage) {
    let existing = window.localStorage.getItem(TERMINAL_HARDWARE_ID_KEY);
    if (!existing) {
      existing = generatePermanentLockerId();
      window.localStorage.setItem(TERMINAL_HARDWARE_ID_KEY, existing);
    }
    return existing;
  }
  if (!sessionFallbackHardwareId) {
    sessionFallbackHardwareId = generatePermanentLockerId();
  }
  return sessionFallbackHardwareId;
}

function readBrowserStoredConfig() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        return JSON.parse(raw);
      }
    }
  } catch (err) {
    console.warn('[Storage] localStorage lookup failed:', err);
  }
  return null;
}

/**
 * Reads the persisted per-station deviceToken used in the `x-station-token` HTTP header.
 */
export async function getStoredDeviceToken() {
  if (cachedDeviceToken) {
    return cachedDeviceToken;
  }

  try {
    const nativeConfig = await getNativeMachineConfig();
    if (nativeConfig && nativeConfig.deviceToken) {
      cachedDeviceToken = String(nativeConfig.deviceToken).trim();
      return cachedDeviceToken;
    }
  } catch (err) {
    // Native lookup fails gracefully on web
  }

  const parsed = readBrowserStoredConfig();
  if (parsed && parsed.deviceToken) {
    cachedDeviceToken = String(parsed.deviceToken).trim();
    return cachedDeviceToken;
  }

  return '';
}

/**
 * Saves or updates only the per-station deviceToken inside the persisted machine config.
 */
export async function saveStoredDeviceToken(token) {
  const cleanToken = String(token || '').trim();
  cachedDeviceToken = cleanToken;

  const current = await loadMachineConfig();
  return await saveMachineConfig({
    ...current,
    deviceToken: cleanToken,
  });
}

/**
 * Clears the stored per-station deviceToken (used on unbind, delete, or token revocation).
 */
export async function clearStoredDeviceToken() {
  cachedDeviceToken = '';

  const parsed = readBrowserStoredConfig();
  if (parsed && typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          ...parsed,
          deviceToken: '',
        })
      );
    } catch (err) {
      console.warn('[Storage] Failed clearing browser deviceToken:', err);
    }
  }

  try {
    const nativeConfig = await getNativeMachineConfig();
    if (nativeConfig && nativeConfig.stationId) {
      await saveNativeMachineConfig({
        ...nativeConfig,
        deviceToken: '',
      });
    }
  } catch (err) {
    // Ignore native cleanup errors on web
  }
}

/**
 * Universal Storage Helper for Kiosk Machine Identity:
 * Checks Android SharedPreferences (native APK) first, then localStorage (web).
 */
export async function loadMachineConfig() {
  // 1. Try Native Android SharedPreferences first (Native APK on Android tablet)
  try {
    const nativeConfig = await getNativeMachineConfig();
    if (nativeConfig && nativeConfig.stationId) {
      // Normalize persisted fields (including operator support contacts) so the kiosk
      // shows live hotline/hours immediately after a tablet reboot, even before the first poll.
      const normalized = {
        stationId: nativeConfig.stationId,
        hardwareId: nativeConfig.hardwareId || getTerminalHardwareId(),
        stationName: nativeConfig.stationName || ENV.stationName,
        totalDoors: Number(nativeConfig.totalDoors || 16),
        locationTag: nativeConfig.locationTag || 'Level 1, Main Entrance',
        doorSizes: nativeConfig.doorSizes || null,
        bindingStatus: nativeConfig.bindingStatus || 'UNBOUND',
        operatorName: nativeConfig.operatorName || '',
        operatorHotline: nativeConfig.operatorHotline || '',
        operatorPhone: nativeConfig.operatorPhone || '',
        operatorSupportHours: nativeConfig.operatorSupportHours || '',
        operatorBusinessAddress: nativeConfig.operatorBusinessAddress || '',
        deviceToken: nativeConfig.deviceToken || '',
      };
      cachedDeviceToken = normalized.deviceToken;
      return normalized;
    }
  } catch (err) {
    // Native lookup fails gracefully on web
  }

  // 2. Try browser localStorage (Web / Vite preview)
  const parsed = readBrowserStoredConfig();
  if (parsed && parsed.stationId) {
    const normalized = {
      stationId: parsed.stationId,
      hardwareId: parsed.hardwareId || getTerminalHardwareId(),
      stationName: parsed.stationName || ENV.stationName,
      totalDoors: Number(parsed.totalDoors || 16),
      locationTag: parsed.locationTag || 'Level 1, Main Entrance',
      doorSizes: parsed.doorSizes || null,
      bindingStatus: parsed.bindingStatus || 'UNBOUND',
      operatorName: parsed.operatorName || '',
      operatorHotline: parsed.operatorHotline || '',
      operatorPhone: parsed.operatorPhone || '',
      operatorSupportHours: parsed.operatorSupportHours || '',
      operatorBusinessAddress: parsed.operatorBusinessAddress || '',
      deviceToken: parsed.deviceToken || '',
    };
    cachedDeviceToken = normalized.deviceToken;
    return normalized;
  }

  // 3. Fallback to .env defaults
  const hardwareId = getTerminalHardwareId();
  cachedDeviceToken = '';
  return {
    stationId: ENV.stationId || 'SETUP REQUIRED',
    hardwareId: hardwareId,
    stationName: ENV.stationName || 'Unprovisioned Locker Station',
    totalDoors: 16,
    locationTag: 'Level 1, Main Entrance',
    doorSizes: null,
    bindingStatus: 'UNBOUND',
    operatorName: '',
    operatorHotline: '',
    operatorPhone: '',
    operatorSupportHours: '',
    operatorBusinessAddress: '',
    deviceToken: '',
  };
}

/**
 * Persists full station configuration to both Native SharedPreferences and localStorage.
 */
export async function saveMachineConfig(config) {
  const stationId = config.stationId || 'SETUP REQUIRED';
  const hardwareId = config.hardwareId || getTerminalHardwareId();
  const stationName = config.stationName || 'Unprovisioned Locker Station';
  const totalDoors = Number(config.totalDoors || 16);
  const locationTag = config.locationTag || 'Level 1, Main Entrance';
  const doorSizes = config.doorSizes || null;
  const bindingStatus = config.bindingStatus || 'UNBOUND';
  const operatorName = config.operatorName || '';
  const operatorHotline = String(config.operatorHotline || '').trim();
  const operatorPhone = String(config.operatorPhone || '').trim();
  const operatorSupportHours = String(config.operatorSupportHours || '').trim();
  const operatorBusinessAddress = String(config.operatorBusinessAddress || '').trim();

  let deviceToken = '';
  if (Object.prototype.hasOwnProperty.call(config, 'deviceToken')) {
    deviceToken = String(config.deviceToken || '').trim();
  } else if (bindingStatus === 'BOUND_ACTIVE') {
    deviceToken = cachedDeviceToken;
  }

  cachedDeviceToken = deviceToken;

  const fullConfig = {
    stationId,
    hardwareId,
    stationName,
    totalDoors,
    locationTag,
    doorSizes,
    bindingStatus,
    operatorName,
    operatorHotline,
    operatorPhone,
    operatorSupportHours,
    operatorBusinessAddress,
    deviceToken,
  };

  // 1. Save full JSON config to Android SharedPreferences
  try {
    await saveNativeMachineConfig(fullConfig);
  } catch (err) {
    console.warn('[Storage] Could not write to native SharedPreferences:', err);
  }

  // 2. Save full JSON config to browser localStorage
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fullConfig));
    }
  } catch (err) {
    console.warn('[Storage] Could not write to localStorage:', err);
  }

  return fullConfig;
}

/**
 * Resets the kiosk back to unprovisioned "Generate Locker ID" setup mode
 * whenever an operator unbinds or deletes the station from Central Management.
 */
export async function resetMachineConfigToUnbound() {
  const freshHardwareId = generatePermanentLockerId();
  sessionFallbackHardwareId = freshHardwareId;
  cachedDeviceToken = '';

  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(TERMINAL_HARDWARE_ID_KEY, freshHardwareId);
    }
  } catch (err) {
    // Ignore storage write errors on native
  }

  const resetConfig = {
    stationId: 'SETUP REQUIRED',
    hardwareId: freshHardwareId,
    stationName: 'Unprovisioned Station',
    totalDoors: 16,
    locationTag: 'Level 1, Main Entrance',
    doorSizes: null,
    bindingStatus: 'UNBOUND',
    operatorName: '',
    operatorHotline: '',
    operatorPhone: '',
    operatorSupportHours: '',
    operatorBusinessAddress: '',
    deviceToken: '',
  };

  return await saveMachineConfig(resetConfig);
}
