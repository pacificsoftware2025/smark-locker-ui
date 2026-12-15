import { getNativeMachineConfig, saveNativeMachineConfig } from '../native/LockerBridge';
import { ENV } from '../config/env';

const STORAGE_KEY = 'SMART_LOCKER_STATION_CONFIG';
const TERMINAL_HARDWARE_ID_KEY = 'SMART_LOCKER_TERMINAL_HARDWARE_ID';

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
  return 'SLL-1290100001';
}

/**
 * Universal Storage Helper for Kiosk Machine Identity:
 * Checks localStorage (web) or Android SharedPreferences (native APK).
 */
export async function loadMachineConfig() {
  // 1. Try Native Android SharedPreferences first (Native APK on Android tablet)
  try {
    const nativeConfig = await getNativeMachineConfig();
    if (nativeConfig && nativeConfig.stationId) {
      let doorSizes = null;
      let locationTag = 'Level 1, Main Entrance';
      return {
        stationId: nativeConfig.stationId,
        stationName: nativeConfig.stationName || ENV.stationName,
        totalDoors: Number(nativeConfig.totalDoors || 16),
        locationTag: locationTag,
        doorSizes: doorSizes,
        bindingStatus: 'UNBOUND',
        operatorName: '',
      };
    }
  } catch (err) {
    // Native lookup fails gracefully on web
  }

  // 2. Try browser localStorage (Web / Vite preview)
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.stationId) {
          return {
            stationId: parsed.stationId,
            hardwareId: parsed.hardwareId || getTerminalHardwareId(),
            stationName: parsed.stationName || ENV.stationName,
            totalDoors: Number(parsed.totalDoors || 16),
            locationTag: parsed.locationTag || 'Level 1, Main Entrance',
            doorSizes: parsed.doorSizes || null,
            bindingStatus: parsed.bindingStatus || 'UNBOUND',
            operatorName: parsed.operatorName || '',
          };
        }
      }
    }
  } catch (err) {
    console.warn('[Storage] localStorage lookup failed:', err);
  }

  // 3. Fallback to .env defaults
  const hardwareId = getTerminalHardwareId();
  return {
    stationId: ENV.stationId || 'SETUP REQUIRED',
    hardwareId: hardwareId,
    stationName: ENV.stationName || 'Unprovisioned Locker Station',
    totalDoors: 16,
    locationTag: 'Level 1, Main Entrance',
    doorSizes: null,
    bindingStatus: 'UNBOUND',
    operatorName: '',
  };
}

/**
 * Persists station configuration to both Native SharedPreferences and localStorage.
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

  // 1. Save to Android Native
  try {
    await saveNativeMachineConfig(stationId, stationName, totalDoors);
  } catch (err) {
    console.warn('[Storage] Could not write to native SharedPreferences:', err);
  }

  // 2. Save to browser localStorage
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          stationId,
          hardwareId,
          stationName,
          totalDoors,
          locationTag,
          doorSizes,
          bindingStatus,
          operatorName,
        })
      );
    }
  } catch (err) {
    console.warn('[Storage] Could not write to localStorage:', err);
  }

  return { stationId, hardwareId, stationName, totalDoors, locationTag, doorSizes, bindingStatus, operatorName };
}

/**
 * Resets the kiosk back to unprovisioned "Generate Locker ID" setup mode
 * whenever an operator unbinds the station from Central Management.
 */
export async function resetMachineConfigToUnbound() {
  const freshHardwareId = generatePermanentLockerId();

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
  };

  return await saveMachineConfig(resetConfig);
}
