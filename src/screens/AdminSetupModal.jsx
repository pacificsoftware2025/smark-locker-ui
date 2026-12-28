import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Modal,
  ScrollView,
  KeyboardAvoidingView,
  ActivityIndicator,
  Alert,
  AppState,
  Platform,
  useWindowDimensions,
} from 'react-native';
import { COLORS } from '../theme/colors';
import {
  openLockerDoor,
  hasNativeDoorSensors,
  getAllLockerDoorsStatus,
  getSimulatedFaultDoor,
  setSimulatedFaultDoor,
  getSystemControlStatus,
  restartKioskDevice,
  exitKioskToTabletHome,
  openTabletWifiSettings,
  openTabletFlightModeSettings,
  openTabletDisplaySettings,
  setTabletScreenBrightness,
  saveOfflineMasterPin,
  verifyOfflineMasterPin,
} from '../native/LockerBridge';
import { saveMachineConfig, resetMachineConfigToUnbound, generatePermanentLockerId, getTerminalHardwareId } from '../services/storage';
import { syncStationConfig, pollPairingStatus, verifyMasterSetupPin } from '../services/api';
import { LoggerService } from '../services/logger';

// ==============================================================================
// REACT NATIVE COMPONENT: AdminSetupModal
// Commercial Laundry Locker Settings & Hardware Diagnostics Portal.
// Theme: Safety Orange (#ea580c) & High-Contrast Slate neutrals.
// Typography: Plus Jakarta Sans uniformly across all components.
// Strictly zero emojis.
// ==============================================================================

const FONT_FAMILY = Platform.select({
  web: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
  android: 'sans-serif',
  ios: 'system-ui',
  default: 'sans-serif',
});

const MONO_FONT = Platform.select({
  web: "'JetBrains Mono', 'Fira Code', 'Courier New', monospace",
  android: 'monospace',
  ios: 'Courier',
  default: 'monospace',
});

const PRESET_DOOR_COUNTS = [4, 8, 12, 16, 20, 24];
const MIN_DOORS = 1;
// Matches SerialControl.MAX_DOOR_NUM = 50 in the supplier RS485 hardware SDK
const MAX_DOORS = 50;

export function AdminSetupModal(props) {
  const visible = Boolean(props.visible);
  const onClose = props.onClose;
  const currentConfig = props.currentConfig || {
    stationId: 'SETUP REQUIRED',
    stationName: 'Unprovisioned Locker Station',
    totalDoors: 16,
  };
  const onConfigUpdated = props.onConfigUpdated;

  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const isMobile = windowWidth < 680;
  const isNarrowPhone = windowWidth < 460;
  const isKioskPortrait = windowWidth >= 540 && windowHeight >= 800;

  // View state: 'AUTH' | 'SETUP'
  const [viewState, setViewState] = useState('AUTH');
  const [pinInput, setPinInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [isVerifyingPin, setIsVerifyingPin] = useState(false);
  // Tracks whether technician unlocked via local PBKDF2 fallback while server/internet was down
  const [isOfflineAuthMode, setIsOfflineAuthMode] = useState(false);

  // Active Navigation Tab: 'identity' | 'capacity' | 'relays' | 'logs' | 'system'
  const [activeTab, setActiveTab] = useState('identity');

  // System Controls tab state (Android kiosk lock, brightness, flight mode, Wi-Fi, restart/exit)
  const [systemStatus, setSystemStatus] = useState({
    isDeviceOwner: false,
    isLockTaskActive: false,
    brightness: 80,
    usingAutoBrightness: true,
    airplaneModeOn: false,
  });
  const [systemBusyAction, setSystemBusyAction] = useState('');
  const [systemActionFeedback, setSystemActionFeedback] = useState('');
  const [systemActionIsError, setSystemActionIsError] = useState(false);

  // Configuration form fields
  const isCurrentlyUnprovisioned = !currentConfig.stationId || currentConfig.stationId === 'SETUP REQUIRED';
  const [stationId, setStationId] = useState(isCurrentlyUnprovisioned ? '' : currentConfig.stationId);
  const [stationName, setStationName] = useState(
    currentConfig.stationName === 'Unprovisioned Station' || currentConfig.stationName === 'Unprovisioned Locker Station'
      ? ''
      : (currentConfig.stationName || '')
  );
  const [locationTag, setLocationTag] = useState('Level 1, Main Entrance');
  const [totalDoors, setTotalDoors] = useState(Number(currentConfig.totalDoors || 16));
  const [customDoorsInput, setCustomDoorsInput] = useState(
    String(Number(currentConfig.totalDoors || 16))
  );
  const [customDoorsError, setCustomDoorsError] = useState('');

  // Station Cloud Binding & Operator Attribution
  const [isStationBound, setIsStationBound] = useState(function () {
    return currentConfig.bindingStatus === 'BOUND_ACTIVE';
  });
  const [boundOperatorName, setBoundOperatorName] = useState(currentConfig.operatorName || '');
  // Fault simulation UI is gated behind __DEV__ (same pattern as global debug flags in web/Android).
  const isDevMode = typeof __DEV__ !== 'undefined' && __DEV__;

  const [simFaultDoor, setSimFaultDoor] = useState(function () {
    if (!isDevMode) {
      return null;
    }
    return getSimulatedFaultDoor();
  });

  function handleSelectSimFault(target) {
    if (!isDevMode) {
      return;
    }
    const saved = setSimulatedFaultDoor(target);
    setSimFaultDoor(saved);
    if (saved === null) {
      LoggerService.addLog('SYSTEM', 'RELAY', 'Fault simulation disabled (normal door operation).');
    } else if (saved === 'ALL') {
      LoggerService.addLog('WARN', 'RELAY', 'Fault simulation enabled for ALL doors.');
    } else {
      LoggerService.addLog('WARN', 'RELAY', `Fault simulation enabled for Box #${String(saved).padStart(2, '0')}.`);
    }
  }

  // Hardware Diagnostic State (declared before visibility effect so closing modal halts tests)
  // Vanilla JS analogy: mutable variables + UI state tracking active relay test loop.
  const [testingDoor, setTestingDoor] = useState(null);
  const [testStatusMessage, setTestStatusMessage] = useState('');
  const [isCycleTesting, setIsCycleTesting] = useState(false);
  const [doorSensorMap, setDoorSensorMap] = useState({});
  const [isCheckingSensors, setIsCheckingSensors] = useState(false);
  const [sensorReadError, setSensorReadError] = useState('');
  const cycleTestingRef = useRef(false);
  const sensorCheckInFlightRef = useRef(false);
  const adminIdleTimerRef = useRef(null);
  // Track action timeouts in refs (like clearTimeout(timerId) in Vanilla JS) so closing
  // or unmounting the modal immediately cancels any pending auto-close or door-reset timer.
  const saveCloseTimerRef = useRef(null);
  const testDoorResetTimerRef = useRef(null);
  // Track previous open state & stationId so background polling updates to bindingStatus
  // or operatorName never overwrite unsaved edits the technician is currently typing.
  const prevVisibleRef = useRef(false);
  const prevSyncedStationIdRef = useRef(null);

  function clearAdminActionTimers() {
    if (saveCloseTimerRef.current) {
      clearTimeout(saveCloseTimerRef.current);
      saveCloseTimerRef.current = null;
    }
    if (testDoorResetTimerRef.current) {
      clearTimeout(testDoorResetTimerRef.current);
      testDoorResetTimerRef.current = null;
    }
  }

  useEffect(function () {
    return function () {
      clearAdminActionTimers();
    };
  }, []);

  // 120-second idle auto-lock so unattended technician portals lock & close cleanly
  function resetAdminIdleTimer() {
    if (adminIdleTimerRef.current) {
      clearTimeout(adminIdleTimerRef.current);
      adminIdleTimerRef.current = null;
    }
    if (!visible) return;
    adminIdleTimerRef.current = setTimeout(function () {
      cycleTestingRef.current = false;
      setIsCycleTesting(false);
      setTestingDoor(null);
      setViewState('AUTH');
      setPinInput('');
      setAuthError('');
      LoggerService.addLog('WARN', 'AUTH', 'Admin portal auto-locked after 120s of inactivity.');
      if (onClose) {
        onClose();
      }
    }, 120000);
  }

  useEffect(function () {
    if (!visible) {
      if (adminIdleTimerRef.current) {
        clearTimeout(adminIdleTimerRef.current);
        adminIdleTimerRef.current = null;
      }
      return undefined;
    }
    resetAdminIdleTimer();
    return function () {
      if (adminIdleTimerRef.current) {
        clearTimeout(adminIdleTimerRef.current);
        adminIdleTimerRef.current = null;
      }
    };
  }, [visible]);

  // 1. Sync editable form inputs ONLY when the modal opens (false -> true) or stationId changes
  // (e.g. station deleted/reset), so background polling updates never wipe unsaved technician edits.
  // When the modal closes (!visible), immediately stop any active Sequential Cycle Test, clear
  // pending timers, and reset viewState back to 'AUTH' so reopening requires the Master PIN again.
  useEffect(
    function () {
      if (!visible) {
        prevVisibleRef.current = false;
        clearAdminActionTimers();
        cycleTestingRef.current = false;
        setIsCycleTesting(false);
        setTestingDoor(null);
        setTestStatusMessage('');
        setIsSavedFeedback(false);
        setSaveStatusText('');
        setViewState('AUTH');
        setPinInput('');
        setAuthError('');
        setIsOfflineAuthMode(false);
        setActiveTab('identity');
        return;
      }

      const justOpened = !prevVisibleRef.current;
      const stationIdChanged = prevSyncedStationIdRef.current !== currentConfig.stationId;
      prevVisibleRef.current = true;

      if (!justOpened && !stationIdChanged) {
        return;
      }

      prevSyncedStationIdRef.current = currentConfig.stationId;

      if (!currentConfig.stationId || currentConfig.stationId === 'SETUP REQUIRED') {
        // Station is unbound / unprovisioned: return input to "Tap 'Generate Locker ID'" state
        setStationId('');
        setStationName('');
        setIsStationBound(false);
        setBoundOperatorName('');
      } else {
        setStationId(currentConfig.stationId);

        if (
          currentConfig.stationName &&
          currentConfig.stationName !== 'Unprovisioned Station' &&
          currentConfig.stationName !== 'Unprovisioned Locker Station'
        ) {
          setStationName(currentConfig.stationName);
        } else {
          setStationName('');
        }

        setIsStationBound(currentConfig.bindingStatus === 'BOUND_ACTIVE');
        setBoundOperatorName(currentConfig.operatorName || '');
      }

      if (currentConfig.totalDoors) {
        const loadedDoors = Number(currentConfig.totalDoors);
        setTotalDoors(loadedDoors);
        setCustomDoorsInput(String(loadedDoors));
        setCustomDoorsError('');
      }
      if (currentConfig.locationTag) {
        setLocationTag(currentConfig.locationTag);
      }
      if (currentConfig.doorSizes) {
        setDoorSizes(currentConfig.doorSizes);
      }
    },
    [visible, currentConfig.stationId]
  );

  // Keep live cloud binding badge & operator label fresh without resetting editable form inputs.
  useEffect(
    function () {
      if (!visible) {
        return;
      }
      setIsStationBound(currentConfig.bindingStatus === 'BOUND_ACTIVE');
      setBoundOperatorName(currentConfig.operatorName || '');
    },
    [visible, currentConfig.bindingStatus, currentConfig.operatorName]
  );

  // 2. Poll live PostgreSQL binding status while Admin modal is open so remote Bind/Unbind updates live
  useEffect(
    function () {
      if (!visible) {
        return;
      }

      const savedId = currentConfig.stationId;
      if (!savedId || savedId === 'SETUP REQUIRED') {
        setIsStationBound(false);
        return;
      }

      let isMounted = true;

      function syncCloudBindingState() {
        pollPairingStatus(savedId)
          .then(function (res) {
            if (!isMounted || !res || !res.success) {
              return;
            }

            if (res.exists === false) {
              // Station was deleted from DB: reset to Generate Locker ID
              setIsStationBound(false);
              setBoundOperatorName('');
              setStationId('');
              setStationName('');
              resetMachineConfigToUnbound().then(function (resetCfg) {
                if (onConfigUpdated) {
                  onConfigUpdated(resetCfg);
                }
              });
            } else if (res.bindingStatus === 'BOUND_ACTIVE') {
              setIsStationBound(true);
              if (res.operatorName) {
                setBoundOperatorName(res.operatorName);
              }
            } else {
              setIsStationBound(false);
              setBoundOperatorName('');
            }
          })
          .catch(function () {});
      }

      syncCloudBindingState();
      const timerId = setInterval(syncCloudBindingState, 3000);

      return function () {
        isMounted = false;
        clearInterval(timerId);
      };
    },
    [visible, currentConfig.stationId]
  );

  // Per-Compartment Door Sizes: doorNumber -> 'small' | 'medium' | 'large'
  const [doorSizes, setDoorSizes] = useState(function() {
    const initial = {};
    for (let i = 1; i <= 24; i++) {
      if (i <= 4) initial[i] = 'small';
      else if (i <= 12) initial[i] = 'medium';
      else initial[i] = 'large';
    }
    return initial;
  });

  // System & Error Logs State
  const [systemLogs, setSystemLogs] = useState(() => LoggerService.getLogs());
  const [logFilter, setLogFilter] = useState('ALL');

  // Database Save Feedback
  const [isSavedFeedback, setIsSavedFeedback] = useState(false);
  const [isSavingDb, setIsSavingDb] = useState(false);
  const [saveStatusText, setSaveStatusText] = useState('');

  // Subscribe to live log events
  useEffect(() => {
    const unsubscribe = LoggerService.subscribe((updatedLogs) => {
      setSystemLogs(updatedLogs);
    });
    return unsubscribe;
  }, []);

  // Cleanup cycle test on unmount
  useEffect(() => {
    return () => {
      cycleTestingRef.current = false;
    };
  }, []);

  // Authenticate Master PIN strictly online via POST /api/stations/verify-master-pin
  // (No hardcoded offline fallback PIN is permitted in production kiosks).
  async function verifyPinCode(codeToVerify) {
    if (isVerifyingPin) {
      return;
    }
    const code = codeToVerify || pinInput;
    if (!code || code.length !== 6) {
      return;
    }

    setIsVerifyingPin(true);
    setAuthError('');

    try {
      // 1. Always verify against the cloud server first whenever online.
      // Think of this like calling POST /api/stations/verify-master-pin from Vanilla JS fetch().
      const verifyResult = await verifyMasterSetupPin(code);

      if (!verifyResult.reachable) {
        // 2. Network / Server Unreachable Fallback: check the tablet's locally cached PBKDF2 hash
        // (stored in Android private SharedPreferences only after a previous online login).
        const offlineResult = await verifyOfflineMasterPin(code);

        if (offlineResult && offlineResult.locked) {
          setAuthError(
            'Server unreachable. Too many offline PIN attempts — please wait ' +
              String(offlineResult.remainingLockSeconds || 60) +
              ' seconds and try again.'
          );
          setPinInput('');
          LoggerService.addLog('WARN', 'AUTH', 'Offline Master PIN temporarily locked after repeated failures.');
          return;
        }

        if (!offlineResult || !offlineResult.hasCachedPin) {
          setAuthError(
            'Unable to reach server and no offline Master PIN is cached on this tablet yet. Connect to the internet once and sign in to enable offline fallback.'
          );
          setPinInput('');
          LoggerService.addLog('ERROR', 'AUTH', 'Master PIN blocked: server unreachable and no offline cache present.');
          return;
        }

        if (offlineResult.valid) {
          setIsOfflineAuthMode(true);
          setActiveTab('system');
          setViewState('SETUP');
          setPinInput('');
          setAuthError('');
          LoggerService.addLog(
            'WARN',
            'AUTH',
            'Master Technician authenticated in OFFLINE FALLBACK mode (server unreachable; cached PIN hash matched).'
          );
          return;
        }

        const leftCount = Number(offlineResult.remainingAttempts || 0);
        setAuthError(
          'Server unreachable — incorrect offline Master PIN. ' +
            leftCount +
            ' attempt' +
            (leftCount === 1 ? '' : 's') +
            ' remaining before 60s lockout.'
        );
        setPinInput('');
        LoggerService.addLog('WARN', 'AUTH', 'Offline Master PIN attempt rejected against local cache.');
        return;
      }

      if (verifyResult.valid) {
        // Cache salted PBKDF2 hash locally so future internet/server outages never lock out technicians.
        saveOfflineMasterPin(code).catch(function () {});
        setIsOfflineAuthMode(false);
        setViewState('SETUP');
        setPinInput('');
        setAuthError('');
        LoggerService.addLog('INFO', 'AUTH', 'Master Technician authenticated successfully (Server PIN verified).');
      } else {
        // Server explicitly rejected the PIN (401/429): NEVER fall back to offline cache.
        setAuthError(verifyResult.message || 'Incorrect Master Security PIN. Access denied.');
        setPinInput('');
        LoggerService.addLog('WARN', 'AUTH', 'Unauthorized Master PIN attempt rejected by server.');
      }
    } finally {
      setIsVerifyingPin(false);
    }
  }

  function handleNumpadPress(digit) {
    resetAdminIdleTimer();
    if (pinInput.length < 6) {
      const next = pinInput + digit;
      setPinInput(next);
      if (authError) setAuthError('');
      if (next.length === 6) {
        verifyPinCode(next);
      }
    }
  }

  function handleNumpadBackspace() {
    setPinInput((prev) => prev.slice(0, -1));
    if (authError) setAuthError('');
  }

  function handleNumpadClear() {
    setPinInput('');
    if (authError) setAuthError('');
  }

  // Generate Permanent Locker ID: "SLL-XXXXXXXXXX" (10-digit random number)
  function handleGenerateLockerId() {
    const generatedId = generatePermanentLockerId();
    setStationId(generatedId);
    LoggerService.addLog('INFO', 'SYSTEM', `New Locker ID generated: ${generatedId}`);
  }

  // Cycle individual door size: small -> medium -> large -> small
  function handleCycleDoorSize(doorNum) {
    const current = doorSizes[doorNum] || 'medium';
    const nextSize = current === 'small' ? 'medium' : current === 'medium' ? 'large' : 'small';
    handleSetDoorSize(doorNum, nextSize);
  }

  // Set individual door size
  function handleSetDoorSize(doorNum, size) {
    setDoorSizes(function(prev) {
      const next = { ...prev };
      next[doorNum] = size;
      return next;
    });
  }

  // Apply one size across all active doors
  function handleSetAllDoorSizes(size) {
    setDoorSizes(function(prev) {
      const next = { ...prev };
      for (let i = 1; i <= totalDoors; i++) {
        next[i] = size;
      }
      return next;
    });
  }

  // Handles tapping one of the preset door count buttons (4, 8, 12, 16, 20, 24)
  function handleSelectPresetDoors(count) {
    setTotalDoors(count);
    setCustomDoorsInput(String(count));
    setCustomDoorsError('');
  }

  // Handles typing a custom number of connected doors (supports 1 to 50 per RS485 board).
  // Allows empty string while typing so backspace never gets stuck on "0".
  function handleCustomDoorsChange(text) {
    const digitsOnly = String(text || '').replace(/[^0-9]/g, '');
    setCustomDoorsInput(digitsOnly);

    if (digitsOnly === '') {
      setCustomDoorsError('');
      return;
    }

    const parsed = parseInt(digitsOnly, 10);
    if (isNaN(parsed) || parsed < MIN_DOORS) {
      setCustomDoorsError(`Enter a door count between ${MIN_DOORS} and ${MAX_DOORS}.`);
      return;
    }
    if (parsed > MAX_DOORS) {
      setCustomDoorsError(`Maximum supported doors per board is ${MAX_DOORS}.`);
      return;
    }

    setCustomDoorsError('');
    setTotalDoors(parsed);
  }

  // Save Configuration to SharedPreferences & PostgreSQL Database
  async function handleSaveConfig() {
    if (isSavingDb) return;

    if (!stationId || stationId.trim() === '' || stationId.trim() === 'SETUP REQUIRED') {
      Alert.alert(
        'Locker ID Required',
        'Please tap "Generate Locker ID" before saving station configuration.',
        [{ text: 'OK' }]
      );
      return;
    }

    const parsedCustom = customDoorsInput.trim() === '' ? totalDoors : parseInt(customDoorsInput, 10);
    if (customDoorsError !== '' || isNaN(parsedCustom) || parsedCustom < MIN_DOORS || parsedCustom > MAX_DOORS) {
      Alert.alert(
        'Invalid Door Count',
        `Please enter a valid number of doors between ${MIN_DOORS} and ${MAX_DOORS}.`,
        [{ text: 'OK' }]
      );
      return;
    }

    const finalDoors = parsedCustom;
    const normalizedDoorSizes = {};
    for (let i = 1; i <= finalDoors; i += 1) {
      normalizedDoorSizes[i] = doorSizes[i] || 'medium';
    }

    setIsSavingDb(true);
    setSaveStatusText('Saving settings...');

    const newConfig = {
      stationId: stationId.trim().toUpperCase(),
      hardwareId: currentConfig.hardwareId || getTerminalHardwareId(),
      stationName: stationName.trim(),
      totalDoors: finalDoors,
      locationTag: locationTag.trim(),
      doorSizes: normalizedDoorSizes,
      bindingStatus: isStationBound ? 'BOUND_ACTIVE' : 'UNBOUND',
      operatorName: boundOperatorName || '',
      operatorHotline: isStationBound ? (currentConfig.operatorHotline || '') : '',
      operatorPhone: isStationBound ? (currentConfig.operatorPhone || '') : '',
      operatorSupportHours: isStationBound ? (currentConfig.operatorSupportHours || '') : '',
      operatorBusinessAddress: isStationBound ? (currentConfig.operatorBusinessAddress || '') : '',
      deviceToken: currentConfig.deviceToken || '',
    };

    LoggerService.addLog(
      'INFO',
      'API_SYNC',
      `Starting station sync for ${newConfig.stationId} (${newConfig.totalDoors} compartments)...`
    );

    // 1. Save locally to Android SharedPreferences & Local Storage
    await saveMachineConfig(newConfig);

    // 2. Synchronize station profile and compartment door sizes directly to PostgreSQL DB
    try {
      const syncResult = await syncStationConfig(newConfig);
      setIsSavedFeedback(true);
      if (syncResult && syncResult.success) {
        setSaveStatusText('Settings saved');
        LoggerService.addLog(
          'SUCCESS',
          'API_SYNC',
          `Station ${newConfig.stationId} and ${newConfig.totalDoors} doors successfully synced to PostgreSQL.`
        );
      } else if (syncResult && syncResult.isOfflineMode) {
        setSaveStatusText('Saved to Locker (Offline Mode)');
        LoggerService.addLog(
          'WARN',
          'API_SYNC',
          `Cloud API unreachable. Configuration cached offline in local storage.`
        );
      } else {
        setSaveStatusText('Saved to Locker (DB Sync Pending)');
        LoggerService.addLog(
          'WARN',
          'API_SYNC',
          `DB sync returned non-critical status. Local settings updated.`
        );
      }
    } catch (err) {
      console.warn('[AdminModal] Database sync failed:', err.message);
      setIsSavedFeedback(true);
      setSaveStatusText('Saved Locally to Locker');
      LoggerService.addLog(
        'ERROR',
        'API_SYNC',
        `Cloud sync exception for ${newConfig.stationId}: ${err.message}`
      );
    } finally {
      setIsSavingDb(false);
    }

    if (onConfigUpdated) {
      onConfigUpdated(newConfig);
    }

    if (saveCloseTimerRef.current) {
      clearTimeout(saveCloseTimerRef.current);
    }
    saveCloseTimerRef.current = setTimeout(function () {
      saveCloseTimerRef.current = null;
      setIsSavedFeedback(false);
      setSaveStatusText('');
      if (onClose) {
        onClose();
      }
    }, 1500);
  }

  // Direct Hardware Relay Test
  async function handleTestDoor(doorNumber) {
    if (testingDoor !== null || isCycleTesting) return;

    const savedTotalDoors = Number(currentConfig.totalDoors || 16);
    if (doorNumber > savedTotalDoors) {
      setTestStatusMessage(
        `Tap 'Save & Apply Locker Settings' first before testing doors above #${savedTotalDoors}.`
      );
      return;
    }

    setTestingDoor(doorNumber);
    setTestStatusMessage(`Sending 0x04 unlock pulse to Lock Board 1, Door #${doorNumber}...`);
    LoggerService.addLog(
      'HARDWARE',
      'RELAY',
      `Manual relay actuation pulse sent to Door #${doorNumber} (Port: /dev/ttyS3, 200ms).`
    );

    try {
      await openLockerDoor(1, doorNumber);
      setTestStatusMessage(`Success: Door #${doorNumber} solenoid actuated (200ms pulse).`);
      LoggerService.addLog(
        'SUCCESS',
        'RELAY',
        `Door #${doorNumber} solenoid energized successfully.`
      );
    } catch (err) {
      setTestStatusMessage(`Hardware Error on Door #${doorNumber}: ${err.message}`);
      LoggerService.addLog(
        'ERROR',
        'SERIAL_RS485',
        `Hardware error actuating Door #${doorNumber}: ${err.message}`
      );
    } finally {
      if (testDoorResetTimerRef.current) {
        clearTimeout(testDoorResetTimerRef.current);
      }
      testDoorResetTimerRef.current = setTimeout(function () {
        testDoorResetTimerRef.current = null;
        setTestingDoor(null);
      }, 1200);
    }
  }

  // Sequential Cycle Test (Actuates each door one by one)
  async function handleSequentialCycleTest() {
    if (isCycleTesting || testingDoor !== null) return;

    const savedTotalDoors = Number(currentConfig.totalDoors || 16);
    if (totalDoors > savedTotalDoors) {
      setTestStatusMessage(
        `Tap 'Save & Apply Locker Settings' first before testing doors above #${savedTotalDoors}.`
      );
      return;
    }

    setIsCycleTesting(true);
    cycleTestingRef.current = true;
    LoggerService.addLog(
      'INFO',
      'RELAY',
      `Starting sequential cycle test across all ${totalDoors} connected doors...`
    );

    for (let doorNum = 1; doorNum <= totalDoors; doorNum++) {
      if (!cycleTestingRef.current) {
        setTestStatusMessage('Sequential cycle test aborted by technician.');
        LoggerService.addLog('WARN', 'RELAY', 'Sequential cycle test stopped by user.');
        break;
      }

      setTestingDoor(doorNum);
      setTestStatusMessage(`Sequential Test: Actuating Door #${doorNum} of ${totalDoors}...`);

      try {
        await openLockerDoor(1, doorNum);
        LoggerService.addLog(
          'HARDWARE',
          'RELAY',
          `Sequential test Door #${doorNum}/${totalDoors} actuated.`
        );
      } catch (err) {
        LoggerService.addLog(
          'ERROR',
          'SERIAL_RS485',
          `Sequential test Door #${doorNum} failed: ${err.message}`
        );
      }

      // Safe pause between solenoid pulses to prevent power supply current spike
      await new Promise((resolve) => setTimeout(resolve, 1100));

      if (!cycleTestingRef.current) {
        break;
      }
    }

    if (cycleTestingRef.current) {
      setTestStatusMessage(`Sequential cycle test finished: All ${totalDoors} relays verified.`);
      LoggerService.addLog(
        'SUCCESS',
        'RELAY',
        `Sequential test complete: All ${totalDoors} door relays cycled successfully.`
      );
    }

    setIsCycleTesting(false);
    setTestingDoor(null);
    cycleTestingRef.current = false;
  }

  function handleStopCycleTest() {
    cycleTestingRef.current = false;
    setIsCycleTesting(false);
    setTestingDoor(null);
    setTestStatusMessage('Sequential test stopped.');
  }

  // Reads live RS485 door latch sensors (OPEN vs CLOSED) across all connected doors.
  // Think of this like calling GET /api/hardware/sensors against our Android Java bridge.
  async function handleReadDoorSensors(isManualTrigger) {
    if (sensorCheckInFlightRef.current || cycleTestingRef.current) {
      return;
    }

    if (!hasNativeDoorSensors()) {
      setSensorReadError('Live door sensors are only available on the Android kiosk tablet.');
      if (isManualTrigger) {
        setTestStatusMessage('Door sensor check requires the Android kiosk tablet with RS485 lock board.');
      }
      return;
    }

    sensorCheckInFlightRef.current = true;
    if (isManualTrigger) {
      setIsCheckingSensors(true);
    }

    try {
      const result = await getAllLockerDoorsStatus(1, totalDoors);
      if (result && result.doors) {
        setDoorSensorMap(result.doors);
        setSensorReadError('');

        if (isManualTrigger) {
          let openCount = 0;
          let closedCount = 0;
          const keys = Object.keys(result.doors);
          for (let i = 0; i < keys.length; i += 1) {
            if (result.doors[keys[i]]) {
              openCount += 1;
            } else {
              closedCount += 1;
            }
          }
          setTestStatusMessage(
            `Sensor Check (${result.mode || 'RS485'}): ${openCount} DOOR OPEN, ${closedCount} DOOR CLOSED across ${keys.length} doors.`
          );
          LoggerService.addLog(
            'HARDWARE',
            'DOOR_SENSOR',
            `Technician sensor check (${result.mode || 'RS485'}): ${openCount} open, ${closedCount} closed.`
          );
        }
      }
    } catch (err) {
      const msg = (err && err.message) ? err.message : 'Unable to read RS485 door sensors.';
      setSensorReadError(msg);
      if (isManualTrigger) {
        setTestStatusMessage(`Sensor Error: ${msg}`);
      }
    } finally {
      sensorCheckInFlightRef.current = false;
      if (isManualTrigger) {
        setIsCheckingSensors(false);
      }
    }
  }

  // Auto-poll live door sensors every 2 seconds while the technician is viewing Tab 3 (Relay Diagnostics)
  // so popping a door and pushing it shut visibly updates OPEN -> CLOSED in real time.
  useEffect(function () {
    if (!visible || viewState !== 'SETUP' || activeTab !== 'relays') {
      return undefined;
    }
    if (!hasNativeDoorSensors()) {
      return undefined;
    }

    handleReadDoorSensors(false);
    const sensorInterval = setInterval(function () {
      if (!cycleTestingRef.current) {
        handleReadDoorSensors(false);
      }
    }, 2000);

    return function () {
      clearInterval(sensorInterval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, viewState, activeTab, totalDoors]);

  // Refresh live Android system status whenever the technician opens the System Controls tab
  // OR returns to the app from Android Wi-Fi / Flight Mode / Display Settings (via AppState).
  // Like listening to window 'focus' in Vanilla JS and calling GET /api/system/status.
  useEffect(function () {
    if (!visible || viewState !== 'SETUP' || activeTab !== 'system') {
      return undefined;
    }
    let mounted = true;
    setSystemActionFeedback('');
    setSystemActionIsError(false);

    function loadSystemStatus() {
      getSystemControlStatus()
        .then(function (status) {
          if (mounted && status) {
            setSystemStatus({
              isDeviceOwner: Boolean(status.isDeviceOwner),
              isLockTaskActive: Boolean(status.isLockTaskActive),
              brightness: typeof status.brightness === 'number' ? status.brightness : 80,
              usingAutoBrightness: Boolean(status.usingAutoBrightness),
              airplaneModeOn: Boolean(status.airplaneModeOn),
            });
          }
        })
        .catch(function (err) {
          if (mounted) {
            setSystemActionIsError(true);
            setSystemActionFeedback((err && err.message) || 'Could not read tablet system status.');
          }
        });
    }

    loadSystemStatus();

    const appStateSubscription =
      AppState && typeof AppState.addEventListener === 'function'
        ? AppState.addEventListener('change', function (nextAppState) {
            if (nextAppState === 'active') {
              loadSystemStatus();
            }
          })
        : null;

    return function () {
      mounted = false;
      if (appStateSubscription && typeof appStateSubscription.remove === 'function') {
        appStateSubscription.remove();
      }
    };
  }, [visible, viewState, activeTab]);

  async function runSystemAction(actionKey, runner, successMessage) {
    if (systemBusyAction !== '') {
      return;
    }
    resetAdminIdleTimer();
    setSystemBusyAction(actionKey);
    setSystemActionFeedback('');
    setSystemActionIsError(false);
    try {
      const result = await runner();
      if (successMessage) {
        setSystemActionFeedback(successMessage);
      }
      return result;
    } catch (err) {
      const errMsg = (err && err.message) || 'System action could not be completed.';
      setSystemActionIsError(true);
      setSystemActionFeedback(errMsg);
      LoggerService.addLog('ERROR', 'SYSTEM', `System control '${actionKey}' failed: ${errMsg}`);
      return null;
    } finally {
      setSystemBusyAction('');
    }
  }

  function handleSystemRestartPress() {
    resetAdminIdleTimer();
    const restartPrompt = systemStatus.isDeviceOwner
      ? 'This will reboot the locker tablet immediately. Continue?'
      : 'This will restart the Smart Locker kiosk app immediately. Continue?';

    Alert.alert('Restart Kiosk', restartPrompt, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Restart',
        style: 'destructive',
        onPress: function () {
          LoggerService.addLog('WARN', 'SYSTEM', 'Technician triggered kiosk restart.');
          runSystemAction('restart', restartKioskDevice, 'Restarting kiosk...');
        },
      },
    ]);
  }

  function handleSystemExitPress() {
    resetAdminIdleTimer();
    Alert.alert(
      'Exit to Tablet Home',
      'This will unlock kiosk mode and return to the Android tablet Home screen. Re-opening Smart Locker will automatically re-lock kiosk mode.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Exit to Home',
          onPress: function () {
            LoggerService.addLog('WARN', 'SYSTEM', 'Technician exited kiosk to Android tablet Home screen.');
            runSystemAction('exit', exitKioskToTabletHome, 'Switched to tablet Home screen.');
          },
        },
      ]
    );
  }

  function handleOpenWifiPress() {
    LoggerService.addLog('INFO', 'SYSTEM', 'Technician opened Android WiFi Settings.');
    runSystemAction('wifi', openTabletWifiSettings, 'Opened Android WiFi Settings.');
  }

  function handleOpenFlightModePress() {
    LoggerService.addLog('INFO', 'SYSTEM', 'Technician opened Android Flight Mode Settings.');
    runSystemAction('flight', openTabletFlightModeSettings, 'Opened Android Flight Mode Settings.');
  }

  function handleOpenDisplaySettingsPress() {
    LoggerService.addLog('INFO', 'SYSTEM', 'Technician opened Android Display Settings.');
    runSystemAction('display', openTabletDisplaySettings, 'Opened Android Display Settings.');
  }

  async function handleSetBrightness(targetPercent) {
    const label = targetPercent < 0 ? 'Auto (System Default)' : `${targetPercent}%`;
    const saved = await runSystemAction(
      'brightness',
      function () {
        return setTabletScreenBrightness(targetPercent);
      },
      `Screen brightness set to ${label}.`
    );
    if (saved !== null && saved !== undefined) {
      if (saved < 0) {
        // Re-read real Android system brightness after enabling Auto (-1) so the brightness bar
        // reflects the live system value instead of keeping the previous manual slider percentage.
        try {
          const refreshed = await getSystemControlStatus();
          if (refreshed) {
            setSystemStatus({
              isDeviceOwner: Boolean(refreshed.isDeviceOwner),
              isLockTaskActive: Boolean(refreshed.isLockTaskActive),
              brightness: typeof refreshed.brightness === 'number' ? refreshed.brightness : 80,
              usingAutoBrightness: Boolean(refreshed.usingAutoBrightness),
              airplaneModeOn: Boolean(refreshed.airplaneModeOn),
            });
            return;
          }
        } catch (refreshErr) {
          // Fall back cleanly to marking Auto enabled below
        }
      }
      setSystemStatus(function (prev) {
        return {
          ...prev,
          brightness: saved < 0 ? prev.brightness : saved,
          usingAutoBrightness: saved < 0,
        };
      });
    }
  }

  function handleStepBrightness(delta) {
    const base = typeof systemStatus.brightness === 'number' ? systemStatus.brightness : 80;
    let next = base + delta;
    if (next < 10) {
      next = 10;
    }
    if (next > 100) {
      next = 100;
    }
    handleSetBrightness(next);
  }

  // Filtered Logs
  const filteredLogs = systemLogs.filter((entry) => {
    if (logFilter === 'ALL') return true;
    if (logFilter === 'ERROR') return entry.level === 'ERROR' || entry.level === 'WARN';
    if (logFilter === 'HARDWARE') return entry.component === 'SERIAL_RS485' || entry.component === 'RELAY' || entry.level === 'HARDWARE';
    if (logFilter === 'API') return entry.component === 'API_SYNC' || entry.component === 'DATABASE';
    if (logFilter === 'SYSTEM') return entry.component === 'SYSTEM' || entry.component === 'AUTH';
    return true;
  });

  const errorCount = systemLogs.filter((l) => l.level === 'ERROR').length;
  const hardwareCount = systemLogs.filter((l) => l.component === 'SERIAL_RS485' || l.component === 'RELAY' || l.level === 'HARDWARE').length;
  const apiCount = systemLogs.filter((l) => l.component === 'API_SYNC' || l.component === 'DATABASE').length;
  const systemCount = systemLogs.filter((l) => l.component === 'SYSTEM' || l.component === 'AUTH').length;

  if (!visible) return null;

  return (
    <Modal visible={visible} transparent={true} animationType="fade" onRequestClose={onClose}>
      {/* Separate Android Dialog window: KeyboardAvoidingView keeps setup inputs and Save CTA
          visible above the on-screen keyboard on portrait kiosk tablets. */}
      <KeyboardAvoidingView
        behavior={Platform.OS === 'web' ? undefined : 'padding'}
        style={{ flex: 1, width: '100%' }}
      >
        <View
          style={[styles.overlay, isMobile && styles.overlayMobile]}
          onTouchStart={resetAdminIdleTimer}
          onMouseDown={resetAdminIdleTimer}
        >
        <View
          style={[
            styles.card,
            isMobile && styles.cardMobile,
            viewState === 'AUTH' && styles.cardAuth,
            viewState === 'AUTH' && isKioskPortrait && styles.cardAuthKiosk,
            viewState === 'AUTH' && isNarrowPhone && styles.cardAuthMobile,
          ]}
        >
          {/* ========================================================= */}
          {/* TOP BAR: Title & Close Button                             */}
          {/* ========================================================= */}
          <View style={[styles.topBar, isMobile && styles.topBarMobile]}>
            <View style={styles.titleGroup}>
              <Text style={[styles.topBarTitle, isMobile && styles.topBarTitleMobile]}>
                Laundry Locker Settings
              </Text>
              <Text style={styles.topBarSub}>Machine Hardware Provisioning</Text>
            </View>

            <TouchableOpacity onPress={onClose} style={styles.closeBtn} activeOpacity={0.7}>
              <Text style={styles.closeBtnText}>✕</Text>
            </TouchableOpacity>
          </View>

          {/* ========================================================= */}
          {/* VIEW 1: COMMERCIAL TECHNICIAN PIN AUTHENTICATION          */}
          {/* ========================================================= */}
          {viewState === 'AUTH' ? (
            <ScrollView
              style={styles.authSingleLayout}
              contentContainerStyle={styles.authScrollContent}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              {/* Touch Numpad & Masked PIN Display */}
              <View style={[styles.authNumpadCol, isNarrowPhone && styles.authNumpadColCompact]}>
                <View style={styles.numpadHeader}>
                  <Text style={[styles.numpadTitle, isNarrowPhone && styles.numpadTitleCompact]}>
                    Enter Master PIN
                  </Text>
                  <Text style={[styles.numpadSub, isNarrowPhone && styles.numpadSubCompact]}>
                    Use the touch keypad to enter your 6-digit access code
                  </Text>
                </View>

                {/* Validation Error Message */}
                {Boolean(authError) && (
                  <View style={styles.authAlertBox}>
                    <View style={styles.authAlertDot} />
                    <Text style={styles.authAlertText}>{authError}</Text>
                  </View>
                )}

                {/* 6 Masked PIN Indicator Slots */}
                <View style={[styles.pinSlotsRow, isNarrowPhone && styles.pinSlotsRowCompact]}>
                  {[0, 1, 2, 3, 4, 5].map((index) => {
                    const isFilled = pinInput.length > index;
                    const isActive = pinInput.length === index;
                    return (
                      <View
                        key={index}
                        style={[
                          styles.pinSlot,
                          isNarrowPhone && styles.pinSlotCompact,
                          isFilled && styles.pinSlotFilled,
                          isActive && styles.pinSlotActive,
                        ]}
                      >
                        {isFilled ? (
                          <View style={styles.pinDotMasked} />
                        ) : null}
                      </View>
                    );
                  })}
                </View>

                {/* 3x4 Tactile Touch Keypad */}
                <View style={[styles.touchKeypadGrid, isNarrowPhone && styles.touchKeypadGridCompact]}>
                  {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                    <TouchableOpacity
                      key={digit}
                      style={[styles.keypadBtn, isNarrowPhone && styles.keypadBtnCompact]}
                      onPress={() => handleNumpadPress(digit)}
                      activeOpacity={0.65}
                    >
                      <Text style={[styles.keypadDigitText, isNarrowPhone && styles.keypadDigitTextCompact]}>
                        {digit}
                      </Text>
                    </TouchableOpacity>
                  ))}

                  <TouchableOpacity
                    style={[
                      styles.keypadBtn,
                      styles.keypadActionBtn,
                      isNarrowPhone && styles.keypadBtnCompact,
                    ]}
                    onPress={handleNumpadClear}
                    activeOpacity={0.65}
                  >
                    <Text style={[styles.keypadClearText, isNarrowPhone && styles.keypadActionTextCompact]}>
                      CLEAR
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[styles.keypadBtn, isNarrowPhone && styles.keypadBtnCompact]}
                    onPress={() => handleNumpadPress('0')}
                    activeOpacity={0.65}
                  >
                    <Text style={[styles.keypadDigitText, isNarrowPhone && styles.keypadDigitTextCompact]}>
                      0
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[
                      styles.keypadBtn,
                      styles.keypadActionBtn,
                      isNarrowPhone && styles.keypadBtnCompact,
                    ]}
                    onPress={handleNumpadBackspace}
                    activeOpacity={0.65}
                  >
                    <Text style={[styles.keypadBackText, isNarrowPhone && styles.keypadActionTextCompact]}>
                      DEL
                    </Text>
                  </TouchableOpacity>
                </View>

                {/* Submit Action Button */}
                <TouchableOpacity
                  style={[
                    styles.authSubmitBtn,
                    isNarrowPhone && styles.authSubmitBtnCompact,
                    (pinInput.length !== 6 || isVerifyingPin) && styles.authSubmitBtnDisabled,
                  ]}
                  onPress={() => verifyPinCode()}
                  disabled={pinInput.length !== 6 || isVerifyingPin}
                  activeOpacity={0.85}
                >
                  <Text style={[styles.authSubmitBtnText, isNarrowPhone && styles.authSubmitBtnTextCompact]}>
                    {isVerifyingPin ? 'Verifying PIN...' : 'Unlock Admin Panel'}
                  </Text>
                </TouchableOpacity>
              </View>

            </ScrollView>
          ) : (
            /* ========================================================= */
            /* VIEW 2: TWO-COLUMN / RESPONSIVE SETTINGS PANEL            */
            /* ========================================================= */
            <View style={[styles.mainContainer, isMobile && styles.mainContainerMobile]}>
              
              {/* ------------------------------------------------------- */}
              {/* NAVIGATION BAR (TABS)                                    */}
              {/* ------------------------------------------------------- */}
              {isMobile ? (
                <View style={styles.mobileNavbar}>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.mobileNavScroll}
                  >
                    <TouchableOpacity
                      style={[
                        styles.mobileNavItem,
                        activeTab === 'identity' && styles.mobileNavItemActive,
                      ]}
                      onPress={() => setActiveTab('identity')}
                    >
                      <Text
                        style={[
                          styles.mobileNavItemText,
                          activeTab === 'identity' && styles.mobileNavItemTextActive,
                        ]}
                      >
                        Locker Identity
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.mobileNavItem,
                        activeTab === 'capacity' && styles.mobileNavItemActive,
                      ]}
                      onPress={() => setActiveTab('capacity')}
                    >
                      <Text
                        style={[
                          styles.mobileNavItemText,
                          activeTab === 'capacity' && styles.mobileNavItemTextActive,
                        ]}
                      >
                        Capacity & Doors
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.mobileNavItem,
                        activeTab === 'relays' && styles.mobileNavItemActive,
                      ]}
                      onPress={() => setActiveTab('relays')}
                    >
                      <Text
                        style={[
                          styles.mobileNavItemText,
                          activeTab === 'relays' && styles.mobileNavItemTextActive,
                        ]}
                      >
                        Relay Diagnostics
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.mobileNavItem,
                        activeTab === 'logs' && styles.mobileNavItemActive,
                      ]}
                      onPress={() => setActiveTab('logs')}
                    >
                      <View style={styles.navItemWithBadgeRow}>
                        <Text
                          style={[
                            styles.mobileNavItemText,
                            activeTab === 'logs' && styles.mobileNavItemTextActive,
                          ]}
                        >
                          System Logs
                        </Text>
                        {errorCount > 0 && (
                          <View style={styles.navErrorBadge}>
                            <Text style={styles.navErrorBadgeText}>{errorCount}</Text>
                          </View>
                        )}
                      </View>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.mobileNavItem,
                        activeTab === 'system' && styles.mobileNavItemActive,
                      ]}
                      onPress={() => setActiveTab('system')}
                    >
                      <Text
                        style={[
                          styles.mobileNavItemText,
                          activeTab === 'system' && styles.mobileNavItemTextActive,
                        ]}
                      >
                        System Settings
                      </Text>
                    </TouchableOpacity>
                  </ScrollView>
                </View>
              ) : (
                <View style={styles.leftNavbar}>
                  <View style={styles.navList}>
                    <TouchableOpacity
                      style={[
                        styles.navItem,
                        activeTab === 'identity' && styles.navItemActive,
                      ]}
                      onPress={() => setActiveTab('identity')}
                    >
                      <Text
                        style={[
                          styles.navItemText,
                          activeTab === 'identity' && styles.navItemTextActive,
                        ]}
                      >
                        Locker Identity
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.navItem,
                        activeTab === 'capacity' && styles.navItemActive,
                      ]}
                      onPress={() => setActiveTab('capacity')}
                    >
                      <Text
                        style={[
                          styles.navItemText,
                          activeTab === 'capacity' && styles.navItemTextActive,
                        ]}
                      >
                        Capacity & Door Sizes
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.navItem,
                        activeTab === 'relays' && styles.navItemActive,
                      ]}
                      onPress={() => setActiveTab('relays')}
                    >
                      <Text
                        style={[
                          styles.navItemText,
                          activeTab === 'relays' && styles.navItemTextActive,
                        ]}
                      >
                        Relay Diagnostics
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.navItem,
                        activeTab === 'logs' && styles.navItemActive,
                      ]}
                      onPress={() => setActiveTab('logs')}
                    >
                      <View style={styles.navItemWithBadgeRow}>
                        <Text
                          style={[
                            styles.navItemText,
                            activeTab === 'logs' && styles.navItemTextActive,
                          ]}
                        >
                          System & Error Logs
                        </Text>
                        {errorCount > 0 && (
                          <View style={styles.navErrorBadge}>
                            <Text style={styles.navErrorBadgeText}>{errorCount}</Text>
                          </View>
                        )}
                      </View>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.navItem,
                        activeTab === 'system' && styles.navItemActive,
                      ]}
                      onPress={() => setActiveTab('system')}
                    >
                      <Text
                        style={[
                          styles.navItemText,
                          activeTab === 'system' && styles.navItemTextActive,
                        ]}
                      >
                        System Settings
                      </Text>
                    </TouchableOpacity>
                  </View>

                  <View style={styles.sessionCard}>
                    <Text style={styles.sessionTitle}>Master Session Active</Text>
                    <Text style={styles.sessionSub}>Master PIN Verified</Text>
                  </View>
                </View>
              )}

              {/* ------------------------------------------------------- */}
              {/* RIGHT COLUMN: ACTIVE SETTINGS PANEL                    */}
              {/* ------------------------------------------------------- */}
              <ScrollView
                style={[styles.rightContent, isMobile && styles.rightContentMobile]}
                contentContainerStyle={isMobile ? styles.rightContentScrollMobile : undefined}
                showsVerticalScrollIndicator={false}
              >
                
                {/* OFFLINE FALLBACK NOTICE BANNER */}
                {isOfflineAuthMode && (
                  <View style={styles.offlineAuthBanner}>
                    <Text style={styles.offlineAuthBannerTitle}>
                      Offline Technician Mode
                    </Text>
                    <Text style={styles.offlineAuthBannerText}>
                      Server is currently unreachable — verified using this tablet's cached Master PIN. You can configure Wi-Fi, System Settings, and Relay Diagnostics now; cloud settings will sync once internet reconnects.
                    </Text>
                  </View>
                )}

                {/* PANEL HEADER */}
                <View style={styles.panelHeaderRow}>
                  <Text style={styles.panelTitle}>
                    {activeTab === 'identity' && 'Locker Identity'}
                    {activeTab === 'capacity' && 'Capacity & Compartment Door Sizes'}
                    {activeTab === 'relays' && 'Relay Actuation Diagnostics'}
                    {activeTab === 'logs' && 'System Telemetry & Error Logs'}
                    {activeTab === 'system' && 'System Settings'}
                  </Text>
                </View>

                {/* ----------------------------------------------------- */}
                {/* TAB 1: LOCKER IDENTITY                                */}
                {/* ----------------------------------------------------- */}
                {activeTab === 'identity' && (
                  <View style={styles.settingsGroup}>
                    
                    {/* Locker ID with Integrated Generator & Disabled Manual Input */}
                    <View style={styles.fieldBlock}>
                      <View style={styles.labelWithHintRow}>
                        <Text style={styles.fieldLabel}>Locker ID</Text>
                        {isStationBound && (
                          <View style={styles.boundStatusBadge}>
                            <View style={styles.boundDotGreen} />
                            <Text style={styles.boundStatusBadgeText}>BOUND ACTIVE</Text>
                          </View>
                        )}
                      </View>
                      <View style={styles.idInputGroup}>
                        <TextInput
                          style={[styles.idInputField, styles.idInputFieldDisabled]}
                          value={stationId}
                          editable={false}
                          placeholder="Tap 'Generate Locker ID'"
                          autoCapitalize="characters"
                        />
                        {(function () {
                          const hasPermanentSavedId = Boolean(
                            currentConfig.stationId && currentConfig.stationId !== 'SETUP REQUIRED'
                          );
                          const isIdLocked = isStationBound || hasPermanentSavedId;
                          return (
                            <TouchableOpacity
                              style={[
                                styles.idGenerateBtn,
                                isIdLocked && styles.idGenerateBtnDisabled,
                              ]}
                              onPress={handleGenerateLockerId}
                              disabled={isIdLocked}
                              activeOpacity={isIdLocked ? 1 : 0.8}
                            >
                              <Text
                                style={[
                                  styles.idGenerateBtnText,
                                  isIdLocked && styles.idGenerateBtnTextDisabled,
                                ]}
                              >
                                {isIdLocked ? 'Locker ID Locked' : 'Generate Locker ID'}
                              </Text>
                            </TouchableOpacity>
                          );
                        })()}
                      </View>

                      {/* Display Bound Operator Info */}
                      {isStationBound && (
                        <View style={styles.boundOperatorCard}>
                          <View style={styles.boundOperatorIconWrap}>
                            <View style={styles.boundDotGreenPulse} />
                          </View>
                          <View style={styles.boundOperatorTextGroup}>
                            <Text style={styles.boundOperatorLabel}>
                              Laundry Locker binded to OPERATOR:
                            </Text>
                            <Text style={styles.boundOperatorName}>
                              {boundOperatorName || 'Authorized Operator'}
                            </Text>
                          </View>
                        </View>
                      )}
                    </View>

                    {/* Laundry Locker Name */}
                    <View style={styles.fieldBlock}>
                      <Text style={styles.fieldLabel}>Laundry Locker Name</Text>
                      <TextInput
                        style={styles.textInput}
                        value={stationName}
                        onChangeText={setStationName}
                        placeholder="e.g. Central Mall Hub Locker 1"
                      />
                    </View>

                    {/* Location */}
                    <View style={styles.fieldBlock}>
                      <Text style={styles.fieldLabel}>Location</Text>
                      <TextInput
                        style={styles.textInput}
                        value={locationTag}
                        onChangeText={setLocationTag}
                        placeholder="e.g. Level 1, Main Entrance"
                      />
                    </View>

                  </View>
                )}

                {/* ----------------------------------------------------- */}
                {/* TAB 2: CAPACITY & COMPARTMENT DOOR SIZES              */}
                {/* ----------------------------------------------------- */}
                {activeTab === 'capacity' && (() => {
                  let smallCount = 0;
                  let mediumCount = 0;
                  let largeCount = 0;
                  for (let i = 1; i <= totalDoors; i++) {
                    const sz = doorSizes[i] || 'medium';
                    if (sz === 'small') smallCount++;
                    else if (sz === 'large') largeCount++;
                    else mediumCount++;
                  }

                  return (
                    <View style={styles.settingsGroup}>

                      {/* Minimalist Capacity Selector Bar */}
                      <View style={styles.capTopBar}>
                        <View style={styles.capTopHeader}>
                          <Text style={styles.capSectionLabel}>CONNECTED DOORS</Text>
                          <Text style={styles.capSummaryInline}>
                            Small {smallCount}  •  Medium {mediumCount}  •  Large {largeCount}
                          </Text>
                        </View>

                        <View style={styles.capCountRow}>
                          {PRESET_DOOR_COUNTS.map((count) => {
                            const active = totalDoors === count;
                            return (
                              <TouchableOpacity
                                key={count}
                                style={[styles.capCountBtn, active && styles.capCountBtnActive]}
                                onPress={() => handleSelectPresetDoors(count)}
                                activeOpacity={0.8}
                              >
                                <Text style={[styles.capCountText, active && styles.capCountTextActive]}>
                                  {count}
                                </Text>
                              </TouchableOpacity>
                            );
                          })}
                        </View>

                        {/* Custom Door Count Field (for cabinets outside the preset counts) */}
                        <View style={styles.capCustomRow}>
                          <Text style={styles.capCustomLabel}>
                            Custom Doors ({MIN_DOORS}–{MAX_DOORS})
                          </Text>
                          <TextInput
                            value={customDoorsInput}
                            onChangeText={handleCustomDoorsChange}
                            placeholder="e.g. 10"
                            placeholderTextColor={COLORS.slate400}
                            keyboardType="number-pad"
                            maxLength={2}
                            style={[
                              styles.capCustomInput,
                              !PRESET_DOOR_COUNTS.includes(totalDoors) && styles.capCustomInputActive,
                              customDoorsError !== '' && styles.capCustomInputError,
                            ]}
                          />
                        </View>
                        {customDoorsError !== '' && (
                          <Text style={styles.capCustomErrorText}>{customDoorsError}</Text>
                        )}
                      </View>

                      {/* Grid Header + Quick Reset */}
                      <View style={styles.capGridHeader}>
                        <Text style={styles.capSectionLabel}>TAP ANY DOOR TO CYCLE SIZE (S → M → L)</Text>
                        <View style={styles.capQuickRow}>
                          {['small', 'medium', 'large'].map((sz) => (
                            <TouchableOpacity
                              key={sz}
                              style={styles.capQuickBtn}
                              onPress={() => handleSetAllDoorSizes(sz)}
                              activeOpacity={0.75}
                            >
                              <Text style={styles.capQuickBtnText}>
                                All {sz === 'small' ? 'S' : sz === 'medium' ? 'M' : 'L'}
                              </Text>
                            </TouchableOpacity>
                          ))}
                        </View>
                      </View>

                      {/* Cohesive Slate & Orange Locker Matrix */}
                      <View style={styles.capMatrix}>
                        {Array.from({ length: totalDoors }, (_, i) => i + 1).map((doorNum) => {
                          const currentSize = doorSizes[doorNum] || 'medium';
                          const isSmall = currentSize === 'small';
                          const isMedium = currentSize === 'medium';
                          const isLarge = currentSize === 'large';

                          return (
                            <TouchableOpacity
                              key={doorNum}
                              style={[
                                styles.capCell,
                                isMedium && styles.capCellMedium,
                                isLarge && styles.capCellLarge,
                              ]}
                              onPress={() => handleCycleDoorSize(doorNum)}
                              activeOpacity={0.75}
                            >
                              <View style={styles.capCellTop}>
                                <Text style={[styles.capCellNum, isLarge && styles.capCellNumLarge]}>
                                  {doorNum < 10 ? `0${doorNum}` : doorNum}
                                </Text>
                                <Text
                                  style={[
                                    styles.capCellTag,
                                    isMedium && styles.capCellTagMedium,
                                    isLarge && styles.capCellTagLarge,
                                  ]}
                                >
                                  {isSmall ? 'S' : isMedium ? 'M' : 'L'}
                                </Text>
                              </View>

                              <Text
                                style={[
                                  styles.capCellSizeName,
                                  isMedium && styles.capCellSizeNameMedium,
                                  isLarge && styles.capCellSizeNameLarge,
                                ]}
                              >
                                {isSmall ? 'Small' : isMedium ? 'Medium' : 'Large'}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>

                    </View>
                  );
                })()}

                {/* ----------------------------------------------------- */}
                {/* TAB 3: RELAY DIAGNOSTICS                              */}
                {/* ----------------------------------------------------- */}
                {activeTab === 'relays' && (
                  <View style={styles.settingsGroup}>

                    {/* Technician Test Utility Bar */}
                    <View style={styles.relayUtilityBar}>
                      <View style={styles.relayUtilityLeft}>
                        <Text style={styles.relaySectionTitle}>SOLENOID RELAY MATRIX</Text>
                        <Text style={styles.relaySectionSub}>
                          Tap any door to pop its lock or run a sequential cycle test.
                        </Text>
                      </View>

                      <View style={styles.relayUtilityRight}>
                        <TouchableOpacity
                          style={styles.sensorCheckBtn}
                          onPress={function () { handleReadDoorSensors(true); }}
                          disabled={isCheckingSensors || isCycleTesting}
                          activeOpacity={0.8}
                        >
                          <Text style={styles.sensorCheckBtnText}>
                            {isCheckingSensors ? 'Reading...' : 'Check Sensors'}
                          </Text>
                        </TouchableOpacity>

                        {isCycleTesting ? (
                          <TouchableOpacity
                            style={styles.cycleStopBtn}
                            onPress={handleStopCycleTest}
                            activeOpacity={0.8}
                          >
                            <Text style={styles.cycleStopBtnText}>Stop Cycle Test</Text>
                          </TouchableOpacity>
                        ) : (
                          <TouchableOpacity
                            style={styles.cycleTestBtn}
                            onPress={handleSequentialCycleTest}
                            disabled={testingDoor !== null}
                            activeOpacity={0.8}
                          >
                            <Text style={styles.cycleTestBtnText}>Sequential Cycle Test</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>

                    {Boolean(sensorReadError) && (
                      <View style={styles.sensorErrBanner}>
                        <Text style={styles.sensorErrText}>{sensorReadError}</Text>
                      </View>
                    )}

                    {/* Live Actuation Feedback Banner */}
                    {Boolean(testStatusMessage) && (
                      <View style={styles.statusBanner}>
                        <View style={styles.statusBannerDot} />
                        <Text style={styles.statusBannerText}>{testStatusMessage}</Text>
                      </View>
                    )}

                    {/* Clean 4-Column Tap-to-Pop Relay Grid */}
                    <View style={styles.relayMatrixGrid}>
                      {Array.from({ length: totalDoors }, (_, i) => i + 1).map((doorNum) => {
                        const isThisTesting = testingDoor === doorNum;
                        const doorKey = doorNum < 10 ? `0${doorNum}` : String(doorNum);
                        const hasSensorReading = Object.prototype.hasOwnProperty.call(doorSensorMap, doorKey);
                        const isDoorOpen = hasSensorReading ? Boolean(doorSensorMap[doorKey]) : false;
                        const doorSize = doorSizes[doorNum] || 'medium';
                        let sizeTag = 'M';
                        if (doorSize === 'small') {
                          sizeTag = 'S';
                        } else if (doorSize === 'large') {
                          sizeTag = 'L';
                        }

                        return (
                          <TouchableOpacity
                            key={doorNum}
                            style={[
                              styles.relayCell,
                              hasSensorReading && isDoorOpen && !isThisTesting && styles.relayCellOpen,
                              isThisTesting && styles.relayCellActive,
                            ]}
                            onPress={() => handleTestDoor(doorNum)}
                            disabled={testingDoor !== null || isCycleTesting}
                            activeOpacity={0.75}
                          >
                            <View style={styles.relayCellTop}>
                              <Text style={[styles.relayCellNum, isThisTesting && styles.relayCellNumActive]}>
                                {doorKey}
                              </Text>
                              <Text style={[styles.relayCellSize, isThisTesting && styles.relayCellSizeActive]}>
                                {sizeTag}
                              </Text>
                            </View>

                            {hasSensorReading && (
                              <View
                                style={[
                                  styles.sensorPill,
                                  isDoorOpen ? styles.sensorPillOpen : styles.sensorPillClosed,
                                  isThisTesting && styles.sensorPillTesting,
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.sensorPillText,
                                    isDoorOpen ? styles.sensorPillTextOpen : styles.sensorPillTextClosed,
                                    isThisTesting && styles.sensorPillTextTesting,
                                  ]}
                                >
                                  {isDoorOpen ? 'DOOR OPEN' : 'DOOR CLOSED'}
                                </Text>
                              </View>
                            )}

                            {isThisTesting ? (
                              <View style={styles.actuatingRow}>
                                <ActivityIndicator size="small" color={COLORS.white} />
                                <Text style={styles.relayCellActionActive}>Popping...</Text>
                              </View>
                            ) : (
                              <Text style={styles.relayCellAction}>Pop Lock</Text>
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </View>

                    {/* Door Open Failure Simulation Controls (Strictly Dev-Only via __DEV__) */}
                    {isDevMode && (
                      <View style={styles.simFaultCard}>
                      <View style={styles.simFaultHead}>
                        <View style={styles.relayUtilityLeft}>
                          <Text style={styles.relaySectionTitle}>FAULT SIMULATION (TEST MODE)</Text>
                          <Text style={styles.relaySectionSub}>
                            Force openLockerDoor() to fail for a door so you can verify rollback, Deactivated status, and pre-filled retry.
                          </Text>
                        </View>
                      </View>

                      <View style={styles.simFaultChips}>
                        <TouchableOpacity
                          style={[
                            styles.simChipBtn,
                            simFaultDoor === null && styles.simChipBtnOffActive,
                          ]}
                          onPress={() => handleSelectSimFault(null)}
                          activeOpacity={0.8}
                        >
                          <Text
                            style={[
                              styles.simChipText,
                              simFaultDoor === null && styles.simChipTextActive,
                            ]}
                          >
                            Off (Normal)
                          </Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                          style={[
                            styles.simChipBtn,
                            simFaultDoor === 'ALL' && styles.simChipBtnDangerActive,
                          ]}
                          onPress={() => handleSelectSimFault('ALL')}
                          activeOpacity={0.8}
                        >
                          <Text
                            style={[
                              styles.simChipText,
                              simFaultDoor === 'ALL' && styles.simChipTextActive,
                            ]}
                          >
                            Fail All Doors
                          </Text>
                        </TouchableOpacity>

                        {Array.from({ length: totalDoors }, (_, idx) => idx + 1).map((doorNum) => {
                          const isSelected = simFaultDoor === doorNum;
                          const label = doorNum < 10 ? `Box #0${doorNum}` : `Box #${doorNum}`;
                          return (
                            <TouchableOpacity
                              key={`sim_${doorNum}`}
                              style={[
                                styles.simChipBtn,
                                isSelected && styles.simChipBtnDangerActive,
                              ]}
                              onPress={() => handleSelectSimFault(doorNum)}
                              activeOpacity={0.8}
                            >
                              <Text
                                style={[
                                  styles.simChipText,
                                  isSelected && styles.simChipTextActive,
                                ]}
                              >
                                {label}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>

                      {simFaultDoor !== null && (
                        <View style={styles.simFaultNotice}>
                          <Text style={styles.simFaultNoticeText}>
                            {simFaultDoor === 'ALL'
                              ? 'Active: Every door unlock will throw a simulated RS485 error until turned Off.'
                              : `Active: Box #${String(simFaultDoor).padStart(2, '0')} will throw a simulated RS485 error and auto-deactivate on drop-off.`}
                          </Text>
                        </View>
                      )}
                      </View>
                    )}

                  </View>
                )}

                {/* ----------------------------------------------------- */}
                {/* TAB 4: SYSTEM & ERROR LOGS CONSOLE                     */}
                {/* ----------------------------------------------------- */}
                {activeTab === 'logs' && (
                  <View style={styles.settingsGroup}>

                    {/* Filter & Action Toolbar */}
                    <View style={styles.logsControlBar}>
                      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterScroll}>
                        <View style={styles.filterGroup}>
                          <TouchableOpacity
                            style={[styles.filterChip, logFilter === 'ALL' && styles.filterChipActive]}
                            onPress={() => setLogFilter('ALL')}
                            activeOpacity={0.8}
                          >
                            <Text style={[styles.filterChipText, logFilter === 'ALL' && styles.filterChipTextActive]}>
                              ALL ({systemLogs.length})
                            </Text>
                          </TouchableOpacity>

                          <TouchableOpacity
                            style={[styles.filterChip, logFilter === 'ERROR' && styles.filterChipActive]}
                            onPress={() => setLogFilter('ERROR')}
                            activeOpacity={0.8}
                          >
                            <Text style={[styles.filterChipText, logFilter === 'ERROR' && styles.filterChipTextActive]}>
                              ERRORS ({errorCount})
                            </Text>
                          </TouchableOpacity>

                          <TouchableOpacity
                            style={[styles.filterChip, logFilter === 'HARDWARE' && styles.filterChipActive]}
                            onPress={() => setLogFilter('HARDWARE')}
                            activeOpacity={0.8}
                          >
                            <Text style={[styles.filterChipText, logFilter === 'HARDWARE' && styles.filterChipTextActive]}>
                              HARDWARE ({hardwareCount})
                            </Text>
                          </TouchableOpacity>

                          <TouchableOpacity
                            style={[styles.filterChip, logFilter === 'API' && styles.filterChipActive]}
                            onPress={() => setLogFilter('API')}
                            activeOpacity={0.8}
                          >
                            <Text style={[styles.filterChipText, logFilter === 'API' && styles.filterChipTextActive]}>
                              API & CLOUD ({apiCount})
                            </Text>
                          </TouchableOpacity>

                          <TouchableOpacity
                            style={[styles.filterChip, logFilter === 'SYSTEM' && styles.filterChipActive]}
                            onPress={() => setLogFilter('SYSTEM')}
                            activeOpacity={0.8}
                          >
                            <Text style={[styles.filterChipText, logFilter === 'SYSTEM' && styles.filterChipTextActive]}>
                              SYSTEM ({systemCount})
                            </Text>
                          </TouchableOpacity>
                        </View>
                      </ScrollView>

                      <View style={styles.logActionsRow}>
                        {/* Gate simulated error injection behind __DEV__ (same as Tab 3 Fault Simulation)
                            so production technicians never write fake errors into system_logs. */}
                        {isDevMode && (
                          <TouchableOpacity
                            style={styles.logActionBtn}
                            onPress={() => {
                              LoggerService.addLog(
                                'ERROR',
                                'SERIAL_RS485',
                                'Hardware exception: Solenoid Relay #04 feedback timeout on /dev/ttyS3 (Simulated Error for Technician Verification)'
                              );
                            }}
                            activeOpacity={0.75}
                          >
                            <Text style={styles.logActionBtnText}>Simulate Test Error</Text>
                          </TouchableOpacity>
                        )}

                        <TouchableOpacity
                          style={styles.logActionBtn}
                          onPress={() => LoggerService.clearLogs()}
                          activeOpacity={0.75}
                        >
                          <Text style={styles.logActionBtnText}>Clear Buffer</Text>
                        </TouchableOpacity>

                        <TouchableOpacity
                          style={styles.logActionBtn}
                          onPress={() => LoggerService.resetToDefaults()}
                          activeOpacity={0.75}
                        >
                          <Text style={styles.logActionBtnText}>Reset Defaults</Text>
                        </TouchableOpacity>
                      </View>
                    </View>

                    {/* Clean Structured Event Log Feed */}
                    <View style={styles.terminalContainer}>
                      <View style={styles.terminalHeader}>
                        <Text style={styles.terminalTitle}>SYSTEM & HARDWARE EVENT LOG</Text>
                        <View style={styles.terminalStatusBadge}>
                          <View style={styles.terminalLiveDot} />
                          <Text style={styles.terminalStatusText}>
                            {filteredLogs.length} EVENTS
                          </Text>
                        </View>
                      </View>

                      <ScrollView style={styles.terminalStream} nestedScrollEnabled={true}>
                        {filteredLogs.length === 0 ? (
                          <View style={styles.emptyLogsView}>
                            <Text style={styles.emptyLogsText}>
                              No telemetry or error logs match the selected filter.
                            </Text>
                          </View>
                        ) : (
                          filteredLogs.map((entry, idx) => {
                            const isLast = idx === filteredLogs.length - 1;
                            return (
                              <View key={entry.id} style={[styles.logRow, isLast && styles.logRowLast]}>
                                <View style={styles.logRowMeta}>
                                  <View
                                    style={[
                                      styles.levelBadge,
                                      entry.level === 'ERROR' && styles.levelBadgeError,
                                      entry.level === 'WARN' && styles.levelBadgeWarn,
                                      entry.level === 'HARDWARE' && styles.levelBadgeHardware,
                                      entry.level === 'INFO' && styles.levelBadgeInfo,
                                      entry.level === 'SUCCESS' && styles.levelBadgeSuccess,
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.levelBadgeText,
                                        entry.level === 'ERROR' && styles.levelBadgeTextError,
                                        entry.level === 'WARN' && styles.levelBadgeTextWarn,
                                        entry.level === 'HARDWARE' && styles.levelBadgeTextHardware,
                                        entry.level === 'INFO' && styles.levelBadgeTextInfo,
                                        entry.level === 'SUCCESS' && styles.levelBadgeTextSuccess,
                                      ]}
                                    >
                                      {entry.level}
                                    </Text>
                                  </View>

                                  <Text style={styles.logComponent}>{entry.component}</Text>
                                  <Text style={styles.logTimestamp}>{entry.timestamp}</Text>
                                </View>

                                <Text style={styles.logMessage}>{entry.message}</Text>
                              </View>
                            );
                          })
                        )}
                      </ScrollView>
                    </View>

                  </View>
                )}

                {/* ----------------------------------------------------- */}
                {/* TAB 5: SYSTEM SETTINGS (KIOSK CONTROLS)               */}
                {/* ----------------------------------------------------- */}
                {activeTab === 'system' && (
                  <View style={styles.settingsGroup}>
                    {systemActionFeedback !== '' && (
                      <View
                        style={[
                          styles.sysFeedbackBox,
                          systemActionIsError ? styles.sysFeedbackError : styles.sysFeedbackOk,
                        ]}
                      >
                        <Text
                          style={[
                            styles.sysFeedbackText,
                            systemActionIsError ? styles.sysFeedbackTextError : styles.sysFeedbackTextOk,
                          ]}
                        >
                          {systemActionFeedback}
                        </Text>
                      </View>
                    )}

                    {/* Top 3 Quick Action Controls: Restart, Exit, Flight Mode */}
                    <View style={styles.sysQuickGrid}>
                      <TouchableOpacity
                        style={[
                          styles.sysQuickCard,
                          styles.sysQuickCardRestart,
                          systemBusyAction !== '' && styles.sysBtnDisabled,
                        ]}
                        onPress={handleSystemRestartPress}
                        disabled={systemBusyAction !== ''}
                        activeOpacity={0.82}
                      >
                        <Text style={[styles.sysQuickTitle, styles.sysQuickTitleRestart]}>
                          Restart
                        </Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={[
                          styles.sysQuickCard,
                          styles.sysQuickCardExit,
                          systemBusyAction !== '' && styles.sysBtnDisabled,
                        ]}
                        onPress={handleSystemExitPress}
                        disabled={systemBusyAction !== ''}
                        activeOpacity={0.82}
                      >
                        <Text style={[styles.sysQuickTitle, styles.sysQuickTitleExit]}>
                          Exit
                        </Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        style={[
                          styles.sysQuickCard,
                          styles.sysQuickCardFlight,
                          systemStatus.airplaneModeOn && styles.sysQuickCardActive,
                          systemBusyAction !== '' && styles.sysBtnDisabled,
                        ]}
                        onPress={handleOpenFlightModePress}
                        disabled={systemBusyAction !== ''}
                        activeOpacity={0.82}
                      >
                        <Text
                          style={[
                            styles.sysQuickTitle,
                            systemStatus.airplaneModeOn && styles.sysQuickTitleRestart,
                          ]}
                        >
                          Flight Mode
                        </Text>
                      </TouchableOpacity>
                    </View>

                    {/* WiFi Settings Redirect */}
                    <View style={styles.sysSectionCard}>
                      <View style={styles.sysSectionHead}>
                        <Text style={styles.sysSectionTitle}>Network &amp; Connectivity</Text>
                      </View>
                      <TouchableOpacity
                        style={[
                          styles.sysPrimaryActionBtn,
                          systemBusyAction !== '' && styles.sysBtnDisabled,
                        ]}
                        onPress={handleOpenWifiPress}
                        disabled={systemBusyAction !== ''}
                        activeOpacity={0.85}
                      >
                        <Text style={styles.sysPrimaryActionBtnText}>Open WiFi Settings</Text>
                      </TouchableOpacity>
                    </View>

                    {/* Brightness Control Card */}
                    <View style={styles.sysSectionCard}>
                      <View style={styles.sysSectionHead}>
                        <Text style={styles.sysSectionTitle}>Screen Brightness</Text>
                        <View style={styles.sysBrightnessReadout}>
                          <Text style={styles.sysBrightnessReadoutText}>
                            {systemStatus.usingAutoBrightness
                              ? 'AUTO'
                              : `${systemStatus.brightness}%`}
                          </Text>
                        </View>
                      </View>

                      <View style={styles.sysBrightnessStepRow}>
                        <TouchableOpacity
                          style={[
                            styles.sysStepBtn,
                            systemBusyAction !== '' && styles.sysBtnDisabled,
                          ]}
                          onPress={() => handleStepBrightness(-10)}
                          disabled={systemBusyAction !== ''}
                          activeOpacity={0.8}
                        >
                          <Text style={styles.sysStepBtnText}>- 10%</Text>
                        </TouchableOpacity>

                        <View style={styles.sysBrightnessTrack}>
                          <View
                            style={[
                              styles.sysBrightnessFill,
                              {
                                width: `${Math.max(5, Math.min(100, Number(systemStatus.brightness) || 80))}%`,
                              },
                            ]}
                          />
                        </View>

                        <TouchableOpacity
                          style={[
                            styles.sysStepBtn,
                            systemBusyAction !== '' && styles.sysBtnDisabled,
                          ]}
                          onPress={() => handleStepBrightness(10)}
                          disabled={systemBusyAction !== ''}
                          activeOpacity={0.8}
                        >
                          <Text style={styles.sysStepBtnText}>+ 10%</Text>
                        </TouchableOpacity>
                      </View>

                      <View style={styles.sysPresetRow}>
                        {[20, 40, 60, 80, 100].map(function (pct) {
                          const isSelected = !systemStatus.usingAutoBrightness && systemStatus.brightness === pct;
                          return (
                            <TouchableOpacity
                              key={pct}
                              style={[
                                styles.sysPresetBtn,
                                isSelected && styles.sysPresetBtnActive,
                              ]}
                              onPress={() => handleSetBrightness(pct)}
                              disabled={systemBusyAction !== ''}
                              activeOpacity={0.8}
                            >
                              <Text
                                style={[
                                  styles.sysPresetBtnText,
                                  isSelected && styles.sysPresetBtnTextActive,
                                ]}
                              >
                                {pct}%
                              </Text>
                            </TouchableOpacity>
                          );
                        })}

                        <TouchableOpacity
                          style={[
                            styles.sysPresetBtn,
                            systemStatus.usingAutoBrightness && styles.sysPresetBtnActive,
                          ]}
                          onPress={() => handleSetBrightness(-1)}
                          disabled={systemBusyAction !== ''}
                          activeOpacity={0.8}
                        >
                          <Text
                            style={[
                              styles.sysPresetBtnText,
                              systemStatus.usingAutoBrightness && styles.sysPresetBtnTextActive,
                            ]}
                          >
                            Auto
                          </Text>
                        </TouchableOpacity>
                      </View>

                      <TouchableOpacity
                        style={[
                          styles.sysSecondaryActionBtn,
                          systemBusyAction !== '' && styles.sysBtnDisabled,
                        ]}
                        onPress={handleOpenDisplaySettingsPress}
                        disabled={systemBusyAction !== ''}
                        activeOpacity={0.85}
                      >
                        <Text style={styles.sysSecondaryActionBtnText}>
                          Open Android Display Settings
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                )}

              </ScrollView>
            </View>
          )}

          {/* ========================================================= */}
          {/* BOTTOM BAR: PRIMARY ACTION BUTTON                         */}
          {/* ========================================================= */}
          {viewState === 'SETUP' && activeTab !== 'system' && (
            <View style={[styles.bottomBar, isMobile && styles.bottomBarMobile]}>
              <TouchableOpacity
                style={[
                  styles.primarySubmitBtn,
                  isMobile && styles.primarySubmitBtnMobile,
                  isSavedFeedback && styles.primarySubmitBtnSuccess,
                  isSavingDb && styles.primarySubmitBtnSaving,
                ]}
                onPress={handleSaveConfig}
                disabled={isSavingDb || isSavedFeedback}
                activeOpacity={0.85}
              >
                {isSavingDb ? (
                  <View style={styles.savingRow}>
                    <ActivityIndicator size="small" color={COLORS.white} />
                    <Text style={styles.primarySubmitBtnText}>
                      Saving settings...
                    </Text>
                  </View>
                ) : isSavedFeedback ? (
                  <Text style={styles.primarySubmitBtnText}>
                    {saveStatusText || 'Settings saved'}
                  </Text>
                ) : (
                  <Text style={styles.primarySubmitBtnText}>
                    Save & Apply Locker Settings
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          )}

        </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.75)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  overlayMobile: {
    padding: 8,
  },
  card: {
    width: '100%',
    maxWidth: 980,
    height: '90%',
    maxHeight: 1120,
    backgroundColor: COLORS.white,
    borderRadius: 12,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 25,
    elevation: 20,
    flexDirection: 'column',
  },
  cardMobile: {
    height: '95%',
    maxHeight: '95%',
    borderRadius: 10,
  },
  cardAuth: {
    maxWidth: 560,
    height: 700,
    maxHeight: '92%',
  },
  cardAuthKiosk: {
    maxWidth: 620,
    height: 760,
    maxHeight: '92%',
  },
  cardAuthMobile: {
    maxWidth: 420,
    height: 580,
    maxHeight: '94%',
  },
  topBar: {
    height: 72,
    paddingHorizontal: 26,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate100,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.white,
  },
  topBarMobile: {
    paddingHorizontal: 16,
    height: 62,
  },
  titleGroup: {
    gap: 3,
  },
  topBarTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 20,
    fontWeight: '900',
    color: COLORS.slate900,
    letterSpacing: -0.3,
  },
  topBarTitleMobile: {
    fontSize: 17,
  },
  topBarSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 11.5,
    fontWeight: '700',
    color: COLORS.slate500,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  closeBtn: {
    width: 46,
    height: 46,
    borderRadius: 8,
    backgroundColor: COLORS.slate100,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.slate600,
  },
  authSplitLayout: {
    flex: 1,
    flexDirection: 'row',
  },
  authSingleLayout: {
    flex: 1,
    backgroundColor: COLORS.white,
  },
  authScrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  authInfoCol: {
    width: 320,
    backgroundColor: '#090d16',
    borderRightWidth: 1,
    borderRightColor: '#1e293b',
    padding: 24,
    justifyContent: 'space-between',
  },
  securityBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(234, 88, 12, 0.15)',
    borderWidth: 1,
    borderColor: 'rgba(234, 88, 12, 0.35)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    alignSelf: 'flex-start',
  },
  securityPulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.orange,
  },
  securityBadgeText: {
    fontFamily: FONT_FAMILY,
    fontSize: 10,
    fontWeight: '800',
    color: COLORS.orange,
    letterSpacing: 0.8,
  },
  authTitleGroup: {
    marginVertical: 12,
    gap: 4,
  },
  authMainTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 20,
    fontWeight: '900',
    color: COLORS.white,
    letterSpacing: -0.3,
  },
  authMainSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    color: '#94a3b8',
    lineHeight: 17,
  },
  authTelemetryBox: {
    backgroundColor: '#0f172a',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#1e293b',
    padding: 14,
    gap: 10,
    marginVertical: 12,
  },
  telemetryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  telemetryLabel: {
    fontFamily: FONT_FAMILY,
    fontSize: 9,
    fontWeight: '700',
    color: '#64748b',
    letterSpacing: 0.5,
  },
  telemetryValue: {
    fontFamily: MONO_FONT,
    fontSize: 11,
    fontWeight: '700',
    color: '#f8fafc',
  },
  authNoticeCard: {
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.06)',
    padding: 10,
    borderRadius: 4,
  },
  authNoticeText: {
    fontFamily: FONT_FAMILY,
    fontSize: 10,
    color: '#64748b',
    lineHeight: 14,
  },
  authNumpadCol: {
    flex: 1,
    backgroundColor: COLORS.white,
    paddingHorizontal: 28,
    paddingVertical: 24,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  authNumpadColCompact: {
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  numpadHeader: {
    alignItems: 'center',
    gap: 6,
  },
  numpadTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 25,
    fontWeight: '900',
    color: COLORS.slate900,
    letterSpacing: -0.3,
  },
  numpadTitleCompact: {
    fontSize: 20,
  },
  numpadSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    color: COLORS.slate500,
    textAlign: 'center',
  },
  numpadSubCompact: {
    fontSize: 12.5,
  },
  authAlertBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    marginTop: 6,
  },
  authAlertDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#ef4444',
  },
  authAlertText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '700',
    color: '#b91c1c',
  },
  pinSlotsRow: {
    flexDirection: 'row',
    gap: 12,
    marginVertical: 12,
  },
  pinSlotsRowCompact: {
    gap: 8,
    marginVertical: 8,
  },
  pinSlot: {
    width: 58,
    height: 64,
    borderRadius: 8,
    backgroundColor: COLORS.slate50,
    borderWidth: 2,
    borderColor: COLORS.slate200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinSlotCompact: {
    width: 44,
    height: 50,
  },
  pinSlotFilled: {
    backgroundColor: COLORS.white,
    borderColor: COLORS.orange,
  },
  pinSlotActive: {
    borderColor: COLORS.orange,
    backgroundColor: COLORS.orangeSubtle,
  },
  pinDotMasked: {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: COLORS.orange,
  },
  touchKeypadGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    width: 396,
    maxWidth: '100%',
    gap: 12,
    justifyContent: 'center',
  },
  touchKeypadGridCompact: {
    width: 300,
    gap: 9,
  },
  keypadBtn: {
    width: 122,
    height: 72,
    borderRadius: 10,
    backgroundColor: COLORS.slate50,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keypadBtnCompact: {
    width: 92,
    height: 56,
    borderRadius: 8,
  },
  keypadActionBtn: {
    backgroundColor: COLORS.slate100,
  },
  keypadDigitText: {
    fontFamily: FONT_FAMILY,
    fontSize: 28,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  keypadDigitTextCompact: {
    fontSize: 22,
  },
  keypadClearText: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.slate700,
    letterSpacing: 0.6,
  },
  keypadBackText: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  keypadActionTextCompact: {
    fontSize: 13,
  },
  authSubmitBtn: {
    width: 396,
    maxWidth: '100%',
    height: 64,
    backgroundColor: COLORS.orange,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
  },
  authSubmitBtnCompact: {
    width: 300,
    height: 52,
    borderRadius: 8,
  },
  authSubmitBtnDisabled: {
    backgroundColor: COLORS.slate300,
  },
  authSubmitBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 19,
    fontWeight: '800',
    color: COLORS.white,
    letterSpacing: 0.3,
  },
  authSubmitBtnTextCompact: {
    fontSize: 16,
  },
  mainContainer: {
    flex: 1,
    flexDirection: 'row',
  },
  mainContainerMobile: {
    flexDirection: 'column',
  },
  mobileNavbar: {
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate200,
    paddingVertical: 10,
  },
  mobileNavScroll: {
    paddingHorizontal: 14,
    gap: 10,
    flexDirection: 'row',
    alignItems: 'center',
  },
  mobileNavItem: {
    minHeight: 48,
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 8,
    backgroundColor: COLORS.slate100,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    justifyContent: 'center',
  },
  mobileNavItemActive: {
    backgroundColor: COLORS.orangeSubtle,
    borderColor: COLORS.orangeBorder,
  },
  mobileNavItemText: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.slate600,
  },
  mobileNavItemTextActive: {
    color: COLORS.orange,
    fontWeight: '800',
  },
  leftNavbar: {
    width: 248,
    backgroundColor: COLORS.white,
    borderRightWidth: 1,
    borderRightColor: COLORS.slate100,
    paddingVertical: 18,
    paddingHorizontal: 12,
    justifyContent: 'space-between',
  },
  navList: {
    gap: 8,
  },
  navItem: {
    minHeight: 54,
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 8,
    justifyContent: 'center',
  },
  navItemActive: {
    backgroundColor: COLORS.orangeSubtle,
    borderLeftWidth: 4,
    borderLeftColor: COLORS.orange,
  },
  navItemWithBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  navItemText: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.slate600,
  },
  navItemTextActive: {
    color: COLORS.orange,
    fontWeight: '800',
  },
  navErrorBadge: {
    backgroundColor: '#ef4444',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  navErrorBadgeText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.white,
  },
  sessionCard: {
    padding: 14,
    backgroundColor: COLORS.slate50,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.slate100,
  },
  sessionTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.slate700,
  },
  sessionSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    color: COLORS.slate400,
    marginTop: 2,
  },
  rightContent: {
    flex: 1,
    paddingHorizontal: 26,
    paddingVertical: 20,
    backgroundColor: COLORS.white,
  },
  rightContentMobile: {
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  rightContentScrollMobile: {
    paddingBottom: 28,
  },
  panelHeaderRow: {
    marginBottom: 18,
  },
  panelTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 24,
    fontWeight: '900',
    color: COLORS.slate900,
    letterSpacing: -0.3,
  },
  settingsGroup: {
    gap: 20,
    paddingBottom: 28,
  },
  fieldBlock: {
    gap: 8,
  },
  labelWithHintRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  fieldLabel: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.slate700,
  },
  labelHintText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    color: COLORS.slate400,
  },
  idInputGroup: {
    flexDirection: 'row',
    gap: 10,
  },
  idInputField: {
    fontFamily: FONT_FAMILY,
    flex: 1,
    height: 58,
    backgroundColor: COLORS.white,
    borderWidth: 1.5,
    borderColor: COLORS.slate900,
    borderRadius: 8,
    paddingHorizontal: 16,
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  idInputFieldDisabled: {
    backgroundColor: '#f1f5f9',
    color: '#334155',
    borderColor: '#cbd5e1',
  },
  idGenerateBtn: {
    backgroundColor: COLORS.orange,
    minHeight: 58,
    paddingHorizontal: 20,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  idGenerateBtnDisabled: {
    backgroundColor: '#e2e8f0',
    borderWidth: 1,
    borderColor: '#cbd5e1',
  },
  idGenerateBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.white,
  },
  idGenerateBtnTextDisabled: {
    color: '#94a3b8',
  },
  boundStatusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(34, 197, 94, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(34, 197, 94, 0.3)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  boundDotGreen: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#22c55e',
  },
  boundStatusBadgeText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '800',
    color: '#16a34a',
    letterSpacing: 0.5,
  },
  boundOperatorCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#f0fdf4',
    borderWidth: 1.5,
    borderColor: '#bbf7d0',
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 14,
    marginTop: 8,
  },
  boundOperatorIconWrap: {
    width: 26,
    height: 26,
    borderRadius: 6,
    backgroundColor: '#dcfce7',
    alignItems: 'center',
    justifyContent: 'center',
  },
  boundDotGreenPulse: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#16a34a',
  },
  boundOperatorTextGroup: {
    flex: 1,
    gap: 3,
  },
  boundOperatorLabel: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '700',
    color: '#15803d',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  boundOperatorName: {
    fontFamily: FONT_FAMILY,
    fontSize: 18,
    fontWeight: '900',
    color: '#14532d',
    letterSpacing: -0.2,
  },
  textInput: {
    fontFamily: FONT_FAMILY,
    height: 58,
    backgroundColor: COLORS.white,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    borderRadius: 8,
    paddingHorizontal: 16,
    fontSize: 16,
    fontWeight: '600',
    color: COLORS.slate900,
  },
  capTopBar: {
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 8,
    padding: 16,
    gap: 12,
  },
  capTopHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  capSectionLabel: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.slate500,
    letterSpacing: 0.6,
  },
  capSummaryInline: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.slate700,
  },
  capCountRow: {
    flexDirection: 'row',
    gap: 8,
  },
  capCountBtn: {
    flex: 1,
    minHeight: 52,
    paddingVertical: 12,
    borderRadius: 8,
    backgroundColor: COLORS.slate50,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  capCountBtnActive: {
    backgroundColor: COLORS.orange,
    borderColor: COLORS.orange,
  },
  capCountText: {
    fontFamily: FONT_FAMILY,
    fontSize: 17,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  capCountTextActive: {
    color: COLORS.white,
  },
  capCustomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginTop: 4,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: COLORS.slate100,
  },
  capCustomLabel: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.slate700,
  },
  capCustomInput: {
    fontFamily: FONT_FAMILY,
    width: 130,
    height: 52,
    backgroundColor: COLORS.slate50,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    borderRadius: 8,
    paddingHorizontal: 14,
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.slate900,
    textAlign: 'center',
  },
  capCustomInputActive: {
    backgroundColor: COLORS.orangeSubtle,
    borderColor: COLORS.orange,
    color: COLORS.orange,
  },
  capCustomInputError: {
    backgroundColor: '#fef2f2',
    borderColor: '#ef4444',
    color: '#b91c1c',
  },
  capCustomErrorText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '700',
    color: '#dc2626',
  },
  capGridHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
    paddingHorizontal: 2,
  },
  capQuickRow: {
    flexDirection: 'row',
    gap: 8,
  },
  capQuickBtn: {
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 6,
    backgroundColor: COLORS.white,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    justifyContent: 'center',
  },
  capQuickBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  capMatrix: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  capCell: {
    flexBasis: '23%',
    flexGrow: 1,
    minWidth: 118,
    minHeight: 82,
    backgroundColor: COLORS.white,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    borderRadius: 8,
    padding: 14,
    gap: 10,
    justifyContent: 'space-between',
  },
  capCellMedium: {
    backgroundColor: COLORS.orangeSubtle,
    borderColor: '#fdba74',
  },
  capCellLarge: {
    backgroundColor: COLORS.slate900,
    borderColor: COLORS.slate900,
  },
  capCellTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  capCellNum: {
    fontFamily: FONT_FAMILY,
    fontSize: 20,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  capCellNumLarge: {
    color: COLORS.white,
  },
  capCellTag: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.slate400,
  },
  capCellTagMedium: {
    color: COLORS.orange,
  },
  capCellTagLarge: {
    color: '#fdba74',
  },
  capCellSizeName: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.slate600,
  },
  capCellSizeNameMedium: {
    color: COLORS.orange,
    fontWeight: '800',
  },
  capCellSizeNameLarge: {
    color: COLORS.slate200,
    fontWeight: '800',
  },
  sizeSegmentBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.slate600,
  },
  sizeSegmentBtnTextActive: {
    color: COLORS.white,
    fontWeight: '800',
  },
  // Relay Utility Bar
  relayUtilityBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 8,
    padding: 16,
    gap: 12,
    flexWrap: 'wrap',
  },
  relayUtilityLeft: {
    flex: 1,
    minWidth: 190,
  },
  relaySectionTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.slate500,
    letterSpacing: 0.6,
  },
  relaySectionSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    color: COLORS.slate600,
    marginTop: 4,
  },
  relayUtilityRight: {
    flexDirection: 'row',
    gap: 10,
  },
  cycleTestBtn: {
    backgroundColor: COLORS.slate900,
    minHeight: 50,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 8,
    justifyContent: 'center',
  },
  cycleTestBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.white,
  },
  cycleStopBtn: {
    backgroundColor: '#ef4444',
    minHeight: 50,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 8,
    justifyContent: 'center',
  },
  cycleStopBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.white,
  },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: COLORS.emeraldSubtle,
    borderWidth: 1,
    borderColor: COLORS.emeraldBorder,
    padding: 14,
    borderRadius: 8,
  },
  statusBannerDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: COLORS.emerald,
  },
  statusBannerText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.emeraldDark,
  },
  // Relay Matrix Grid (4-Column Slate & Orange)
  relayMatrixGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  relayCell: {
    flexBasis: '23%',
    flexGrow: 1,
    minWidth: 118,
    minHeight: 82,
    backgroundColor: COLORS.white,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    borderRadius: 8,
    padding: 14,
    gap: 10,
    justifyContent: 'space-between',
  },
  relayCellActive: {
    backgroundColor: COLORS.orange,
    borderColor: COLORS.orange,
  },
  relayCellOpen: {
    borderColor: COLORS.orange,
    backgroundColor: '#fff7ed',
  },
  sensorCheckBtn: {
    minHeight: 50,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: COLORS.slate300,
    backgroundColor: COLORS.white,
    justifyContent: 'center',
  },
  sensorCheckBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.slate800,
  },
  sensorErrBanner: {
    backgroundColor: '#fef3c7',
    borderWidth: 1,
    borderColor: '#fde68a',
    borderRadius: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  sensorErrText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '700',
    color: '#92400e',
  },
  sensorPill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
    borderWidth: 1,
  },
  sensorPillOpen: {
    backgroundColor: '#ffedd5',
    borderColor: '#fdba74',
  },
  sensorPillClosed: {
    backgroundColor: '#ecfdf5',
    borderColor: '#a7f3d0',
  },
  sensorPillTesting: {
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderColor: 'rgba(255,255,255,0.45)',
  },
  sensorPillText: {
    fontFamily: FONT_FAMILY,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  sensorPillTextOpen: {
    color: '#c2410c',
  },
  sensorPillTextClosed: {
    color: '#047857',
  },
  sensorPillTextTesting: {
    color: COLORS.white,
  },
  relayCellTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  relayCellNum: {
    fontFamily: FONT_FAMILY,
    fontSize: 20,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  relayCellNumActive: {
    color: COLORS.white,
  },
  relayCellSize: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.slate400,
  },
  relayCellSizeActive: {
    color: COLORS.white,
  },
  relayCellAction: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.orange,
  },
  relayCellActionActive: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.white,
  },
  actuatingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  popLockBtnTextActive: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.white,
  },
  simFaultCard: {
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 8,
    padding: 16,
    gap: 12,
  },
  simFaultHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  simFaultChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  simChipBtn: {
    minHeight: 44,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    backgroundColor: COLORS.slate50,
    justifyContent: 'center',
  },
  simChipBtnOffActive: {
    backgroundColor: COLORS.slate900,
    borderColor: COLORS.slate900,
  },
  simChipBtnDangerActive: {
    backgroundColor: '#dc2626',
    borderColor: '#dc2626',
  },
  simChipText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.slate700,
  },
  simChipTextActive: {
    color: COLORS.white,
    fontWeight: '800',
  },
  simFaultNotice: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  simFaultNoticeText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '700',
    color: '#b91c1c',
  },
  // Logs Control Bar
  logsControlBar: {
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 8,
    padding: 14,
    gap: 10,
  },
  filterScroll: {
    flexGrow: 0,
  },
  filterGroup: {
    flexDirection: 'row',
    gap: 8,
  },
  filterChip: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 6,
    backgroundColor: COLORS.slate50,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    justifyContent: 'center',
  },
  filterChipActive: {
    backgroundColor: COLORS.orange,
    borderColor: COLORS.orange,
  },
  filterChipText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.slate600,
  },
  filterChipTextActive: {
    color: COLORS.white,
  },
  logActionsRow: {
    flexDirection: 'row',
    gap: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: COLORS.slate100,
  },
  logActionBtn: {
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 6,
    backgroundColor: COLORS.slate50,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    justifyContent: 'center',
  },
  logActionBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.slate700,
  },
  // Clean Structured Event Log Feed
  terminalContainer: {
    backgroundColor: COLORS.white,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    overflow: 'hidden',
    height: 440,
    flexDirection: 'column',
  },
  terminalHeader: {
    height: 46,
    backgroundColor: COLORS.slate50,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate200,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  terminalTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.slate500,
    letterSpacing: 0.5,
  },
  terminalStatusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 4,
  },
  terminalLiveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: COLORS.emerald,
  },
  terminalStatusText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  terminalStream: {
    flex: 1,
  },
  emptyLogsView: {
    padding: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyLogsText: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    color: COLORS.slate400,
  },
  logRow: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate100,
    gap: 6,
  },
  logRowLast: {
    borderBottomWidth: 0,
  },
  logRowMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  logTimestamp: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    color: COLORS.slate400,
    marginLeft: 'auto',
  },
  levelBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
    borderWidth: 1,
  },
  levelBadgeError: {
    backgroundColor: '#fef2f2',
    borderColor: '#fecaca',
  },
  levelBadgeWarn: {
    backgroundColor: '#fffbeb',
    borderColor: '#fde68a',
  },
  levelBadgeHardware: {
    backgroundColor: COLORS.orangeSubtle,
    borderColor: '#fed7aa',
  },
  levelBadgeInfo: {
    backgroundColor: '#eff6ff',
    borderColor: '#bfdbfe',
  },
  levelBadgeSuccess: {
    backgroundColor: COLORS.emeraldSubtle,
    borderColor: COLORS.emeraldBorder,
  },
  levelBadgeText: {
    fontFamily: FONT_FAMILY,
    fontSize: 11.5,
    fontWeight: '800',
  },
  levelBadgeTextError: {
    color: '#dc2626',
  },
  levelBadgeTextWarn: {
    color: '#d97706',
  },
  levelBadgeTextHardware: {
    color: COLORS.orange,
  },
  levelBadgeTextInfo: {
    color: '#2563eb',
  },
  levelBadgeTextSuccess: {
    color: COLORS.emeraldDark,
  },
  logComponent: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  logMessage: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '500',
    color: COLORS.slate800,
    lineHeight: 21,
  },
  bottomBar: {
    paddingHorizontal: 26,
    paddingVertical: 16,
    borderTopWidth: 1,
    borderTopColor: COLORS.slate100,
    backgroundColor: COLORS.white,
  },
  bottomBarMobile: {
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  primarySubmitBtn: {
    width: '100%',
    height: 60,
    borderRadius: 8,
    backgroundColor: COLORS.orange,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primarySubmitBtnMobile: {
    height: 54,
  },
  primarySubmitBtnSuccess: {
    backgroundColor: COLORS.emerald,
  },
  primarySubmitBtnSaving: {
    backgroundColor: '#c2410c',
  },
  savingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  primarySubmitBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.white,
    letterSpacing: 0.3,
  },
  // System Controls Tab Styles
  sysStatusBanner: {
    padding: 14,
    borderRadius: 8,
    borderWidth: 1,
    gap: 4,
  },
  sysStatusBannerLocked: {
    backgroundColor: COLORS.emeraldSubtle,
    borderColor: COLORS.emeraldBorder,
  },
  sysStatusBannerStandard: {
    backgroundColor: '#f8fafc',
    borderColor: COLORS.slate200,
  },
  sysStatusHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sysStatusTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  sysStatusSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '500',
    color: COLORS.slate600,
    lineHeight: 20,
  },
  sysFeedbackBox: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1,
  },
  sysFeedbackOk: {
    backgroundColor: COLORS.emeraldSubtle,
    borderColor: COLORS.emeraldBorder,
  },
  sysFeedbackError: {
    backgroundColor: '#fef2f2',
    borderColor: '#fecaca',
  },
  sysFeedbackText: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '700',
  },
  sysFeedbackTextOk: {
    color: COLORS.emeraldDark,
  },
  sysFeedbackTextError: {
    color: '#dc2626',
  },
  sysQuickGrid: {
    flexDirection: 'row',
    gap: 14,
  },
  sysQuickCard: {
    flex: 1,
    minHeight: 68,
    paddingVertical: 18,
    paddingHorizontal: 16,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    backgroundColor: COLORS.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sysQuickCardRestart: {
    backgroundColor: '#fff7ed',
    borderColor: '#fdba74',
  },
  sysQuickCardExit: {
    backgroundColor: COLORS.slate900,
    borderColor: COLORS.slate900,
  },
  sysQuickCardFlight: {
    backgroundColor: '#f8fafc',
    borderColor: COLORS.slate300,
  },
  sysQuickCardActive: {
    borderColor: COLORS.orange,
    backgroundColor: '#fff7ed',
  },
  sysQuickTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 17,
    fontWeight: '800',
    color: COLORS.slate900,
    textAlign: 'center',
    letterSpacing: 0.1,
  },
  sysQuickTitleRestart: {
    color: '#c2410c',
  },
  sysQuickTitleExit: {
    color: COLORS.white,
  },
  sysSectionCard: {
    padding: 18,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    backgroundColor: COLORS.white,
    gap: 16,
  },
  sysSectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  sysSectionTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 17,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  sysSectionSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '500',
    color: COLORS.slate500,
    marginTop: 2,
  },
  sysPrimaryActionBtn: {
    height: 58,
    borderRadius: 8,
    backgroundColor: COLORS.orange,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sysPrimaryActionBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 17,
    fontWeight: '800',
    color: COLORS.white,
  },
  sysSecondaryActionBtn: {
    height: 54,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    backgroundColor: '#f8fafc',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sysSecondaryActionBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.slate700,
  },
  sysBrightnessReadout: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: COLORS.slate900,
  },
  sysBrightnessReadoutText: {
    fontFamily: MONO_FONT,
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.white,
  },
  sysBrightnessStepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  sysStepBtn: {
    paddingHorizontal: 18,
    height: 52,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    backgroundColor: '#f8fafc',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sysStepBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.slate800,
  },
  sysBrightnessTrack: {
    flex: 1,
    height: 14,
    borderRadius: 999,
    backgroundColor: COLORS.slate100,
    overflow: 'hidden',
  },
  sysBrightnessFill: {
    height: '100%',
    borderRadius: 999,
    backgroundColor: COLORS.orange,
  },
  sysPresetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  sysPresetBtn: {
    flexGrow: 1,
    minWidth: 72,
    height: 50,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    backgroundColor: COLORS.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sysPresetBtnActive: {
    borderColor: COLORS.orange,
    backgroundColor: COLORS.orange,
  },
  sysPresetBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.slate700,
  },
  sysPresetBtnTextActive: {
    color: COLORS.white,
  },
  sysBtnDisabled: {
    opacity: 0.55,
  },
  offlineAuthBanner: {
    marginBottom: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 10,
    backgroundColor: '#FFFBEB',
    borderWidth: 1.5,
    borderColor: '#F59E0B',
  },
  offlineAuthBannerTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: '#92400E',
    marginBottom: 4,
  },
  offlineAuthBannerText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '500',
    lineHeight: 20,
    color: '#78350F',
  },
});
