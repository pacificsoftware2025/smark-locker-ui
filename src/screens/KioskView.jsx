import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, Modal, StyleSheet, SafeAreaView, Alert } from 'react-native';
import { HomeScreen } from './HomeScreen';
import { ContactDetailsScreen } from './ContactDetailsScreen';
import { ServicePreferenceModal } from './ServicePreferenceModal';
import { OrderSummaryScreen } from './OrderSummaryScreen';
import { DoorOpenScreen } from './DoorOpenScreen';
import { PickupScreen } from './PickupScreen';
import { PickupPaymentModal } from './PickupPaymentModal';
import { AdminSetupModal } from './AdminSetupModal';
import { IncomingPairingModal } from './IncomingPairingModal';
import { DropoffMethodModal } from './DropoffMethodModal';
import { FaceScanModal } from './FaceScanModal';
import { IdleAdOverlay } from './IdleAdOverlay';
import {
  openLockerDoor,
  hasNativeDoorSensors,
  getAllLockerDoorsStatus,
} from '../native/LockerBridge';
import { isNativeFaceScanSupported } from '../native/FaceScanBridge';
import {
  submitDropoffOrder,
  reportOrderDoorOpenFailure,
  reportPickupUnlocked,
  reportPickupHardwareFailed,
  deletePickupFaceScan,
  fetchStationAvailability,
  fetchStationMediaAds,
  pollPairingStatus,
  confirmPairingHandshake,
  declinePairingHandshake,
  pollRemoteCommands,
  reportStationDoorSensors,
} from '../services/api';
import {
  loadMachineConfig,
  saveMachineConfig,
  getTerminalHardwareId,
  resetMachineConfigToUnbound,
  clearStoredDeviceToken,
} from '../services/storage';
import { COLORS, FONTS } from '../theme';
import { ENV } from '../config/env';

// ==============================================================================
// REACT NATIVE COMPONENT: KioskView
// The main orchestrator managing the state machine for the physical locker kiosk.
// Follows workflow.md strictly:
//   HOME -> DROPOFF_CONTACT -> DROPOFF_PREFERENCES -> DOOR_OPENED -> HOME
//   HOME -> PICKUP_PIN -> DOOR_OPENED -> HOME
// ==============================================================================
export function KioskView() {
  // Dynamic Station Profile (persisted across reboots via SharedPreferences/localStorage)
  const [machineConfig, setMachineConfig] = useState({
    stationId: ENV.stationId || 'SETUP REQUIRED',
    stationName: ENV.stationName || 'Unprovisioned Locker Station',
    totalDoors: 16,
    hardwareId: getTerminalHardwareId(),
    bindingStatus: 'UNBOUND',
    operatorHotline: '',
    operatorPhone: '',
    operatorSupportHours: '',
    operatorBusinessAddress: '',
  });

  // Keep a mutable ref pointing to the latest machineConfig (like a shared module-level
  // variable in Express/Node.js) so our 3-second background setInterval poller always reads
  // fresh technician edits (totalDoors, doorSizes, stationName, locationTag) instead of a
  // stale closure snapshot from when the effect first started.
  const machineConfigRef = useRef(machineConfig);
  useEffect(function () {
    machineConfigRef.current = machineConfig;
  }, [machineConfig]);

  const stationId = machineConfig.stationId;

  // Admin Fleet Setup Modal state
  const [isAdminModalVisible, setIsAdminModalVisible] = useState(false);

  // Incoming Remote Hardware Pairing Handshake state
  const [incomingPairingRequest, setIncomingPairingRequest] = useState(null);
  const [isApprovingPairing, setIsApprovingPairing] = useState(false);
  const [pairingError, setPairingError] = useState('');
  const declinedPairingRequestRef = useRef(null);
  // Prevents overlapping 3-second polling requests if the network/Render cold-start takes > 3s.
  const pairingPollInFlightRef = useRef(false);
  const lastSyncedSupportKeyRef = useRef('');
  // Stores the last door-sensor snapshot pushed to the backend (e.g. "01:0,02:1") so we only
  // send POST /door-sensors when a physical door actually opens or closes (zero DB spam).
  const lastReportedDoorSigRef = useRef('');
  const doorSensorSyncInFlightRef = useRef(false);

  // Live operator support info (hotline, mobile, hours, address) synced from Operator Settings
  const [operatorSupport, setOperatorSupport] = useState({
    operatorName: '',
    hotline: '',
    mobile: '',
    supportHours: '',
    businessAddress: '',
    stationName: '',
  });

  // Resolve the active customer-facing support number from live Operator Settings first,
  // falling back to the static .env hotline only when the operator has not saved one yet.
  const liveHotlineText = String(operatorSupport.hotline || '').trim();
  const liveMobileText = String(operatorSupport.mobile || '').trim();
  let activeSupportHotline = ENV.supportHotline;
  if (liveHotlineText && liveMobileText && liveHotlineText !== liveMobileText) {
    activeSupportHotline = `${liveHotlineText} / ${liveMobileText}`;
  } else if (liveHotlineText) {
    activeSupportHotline = liveHotlineText;
  } else if (liveMobileText) {
    activeSupportHotline = liveMobileText;
  }

  // Drop-off Method Choice Modal state (Face Scan itself is now a full-page step: DROPOFF_FACE_SCAN)
  const [isDropoffMethodVisible, setIsDropoffMethodVisible] = useState(false);

  // Preventive hardware error modal when openLockerDoor() fails
  const [doorErrorModal, setDoorErrorModal] = useState(null);

  // Load persisted machine profile on boot
  useEffect(function () {
    loadMachineConfig().then(function (cfg) {
      if (cfg && cfg.stationId) {
        machineConfigRef.current = cfg;
        setMachineConfig(cfg);
        const initialSupport = {
          operatorName: cfg.operatorName || '',
          hotline: cfg.operatorHotline || '',
          mobile: cfg.operatorPhone || '',
          supportHours: cfg.operatorSupportHours || '',
          businessAddress: cfg.operatorBusinessAddress || '',
          stationName: cfg.stationName || '',
        };
        lastSyncedSupportKeyRef.current = JSON.stringify(initialSupport);
        setOperatorSupport(initialSupport);
      }
    });
  }, []);

  // Background polling for remote pairing handshake & remote unbind detection
  useEffect(function () {
    const activeTerminalId = machineConfig.stationId;

    // Only poll when this kiosk has a saved Locker ID (after Generate Locker ID + Save Settings)
    if (!activeTerminalId || activeTerminalId === 'SETUP REQUIRED') {
      return;
    }

    let isMounted = true;

    async function checkIncomingPairing() {
      // Skip this interval tick if a previous poll HTTP request is still waiting for a response.
      if (pairingPollInFlightRef.current) {
        return;
      }
      pairingPollInFlightRef.current = true;
      try {
        const res = await pollPairingStatus(activeTerminalId);
        // Always read the latest machineConfig from the ref right after the async fetch
        // so background sync NEVER overwrites technician edits made in AdminSetupModal.
        const latestConfig = machineConfigRef.current;

        if (isMounted && res && res.success) {
          // 1. Only fully reset local config if the station row no longer exists in the database
          if (res.exists === false) {
            console.log('[KioskView] Station removed from database. Resetting kiosk to setup mode.');
            const resetConfig = await resetMachineConfigToUnbound();
            if (!isMounted) {
              return;
            }
            const emptySupport = {
              operatorName: '',
              hotline: '',
              mobile: '',
              supportHours: '',
              businessAddress: '',
              stationName: '',
            };
            lastSyncedSupportKeyRef.current = JSON.stringify(emptySupport);
            setOperatorSupport(emptySupport);
            machineConfigRef.current = resetConfig;
            setMachineConfig(resetConfig);
            setIncomingPairingRequest(null);
            setIsPaymentModalVisible(false);
            setPendingPaymentOrder(null);
            setCurrentStep('HOME');
            return;
          }

          // 2. Synchronize live binding status & dynamic operator support contact info from PostgreSQL
          if (res.bindingStatus === 'BOUND_ACTIVE') {
            const nextSupport = {
              operatorName: res.operatorName || '',
              hotline: res.operatorHotline || '',
              mobile: res.operatorPhone || '',
              supportHours: res.operatorSupportHours || '',
              businessAddress: res.operatorBusinessAddress || '',
              stationName: res.stationName || latestConfig.stationName || '',
            };
            const nextSupportKey = JSON.stringify(nextSupport);
            const bindingJustActivated = latestConfig.bindingStatus !== 'BOUND_ACTIVE';
            const supportChanged = nextSupportKey !== lastSyncedSupportKeyRef.current;

            if (bindingJustActivated || supportChanged) {
              lastSyncedSupportKeyRef.current = nextSupportKey;
              setOperatorSupport(nextSupport);
              // Merge ONLY the server-owned binding & support fields onto latestConfig so
              // technician-configured fields (totalDoors, doorSizes, stationName, locationTag)
              // stay intact both on disk and in React state.
              const supportPatch = {
                bindingStatus: 'BOUND_ACTIVE',
                operatorName: nextSupport.operatorName || 'Operator',
                operatorHotline: nextSupport.hotline,
                operatorPhone: nextSupport.mobile,
                operatorSupportHours: nextSupport.supportHours,
                operatorBusinessAddress: nextSupport.businessAddress,
              };
              const updatedForDisk = {
                ...machineConfigRef.current,
                ...supportPatch,
                deviceToken: machineConfigRef.current.deviceToken || '',
              };
              await saveMachineConfig(updatedForDisk);
              if (!isMounted) {
                return;
              }
              // Functional updater guarantees React merges against the freshest state even if
              // AdminSetupModal saved while saveMachineConfig() was awaiting disk I/O.
              setMachineConfig(function (prev) {
                const merged = {
                  ...prev,
                  ...supportPatch,
                  deviceToken: prev.deviceToken || '',
                };
                machineConfigRef.current = merged;
                return merged;
              });
            }
          } else if (
            (res.bindingStatus === 'UNBOUND' || res.bindingStatus === 'UNREGISTERED') &&
            latestConfig.bindingStatus === 'BOUND_ACTIVE'
          ) {
            await clearStoredDeviceToken();
            if (!isMounted) {
              return;
            }
            const emptySupport = {
              operatorName: '',
              hotline: '',
              mobile: '',
              supportHours: '',
              businessAddress: '',
              stationName: '',
            };
            lastSyncedSupportKeyRef.current = JSON.stringify(emptySupport);
            setOperatorSupport(emptySupport);
            const unboundPatch = {
              bindingStatus: 'UNBOUND',
              operatorName: '',
              operatorHotline: '',
              operatorPhone: '',
              operatorSupportHours: '',
              operatorBusinessAddress: '',
              deviceToken: '',
            };
            const updatedForDisk = {
              ...machineConfigRef.current,
              ...unboundPatch,
            };
            await saveMachineConfig(updatedForDisk);
            if (!isMounted) {
              return;
            }
            setMachineConfig(function (prev) {
              const merged = {
                ...prev,
                ...unboundPatch,
              };
              machineConfigRef.current = merged;
              return merged;
            });
            setIncomingPairingRequest(null);
            setPairingError('');
            setIsPaymentModalVisible(false);
            setPendingPaymentOrder(null);
            setCurrentStep('HOME');
          }

          // 3. Incoming pairing request from operator (ignore if kiosk is already bound and active)
          const requestKey = res.pairingRequestedAt || `${activeTerminalId}:PENDING`;
          if (
            res.bindingStatus === 'PENDING_CONFIRMATION' &&
            machineConfigRef.current.bindingStatus !== 'BOUND_ACTIVE' &&
            requestKey !== declinedPairingRequestRef.current
          ) {
            setIncomingPairingRequest({
              stationId: activeTerminalId,
              stationName: res.stationName || 'Station ' + activeTerminalId,
              address: res.address || 'Assigned Branch Location',
              pairingRequestedAt: res.pairingRequestedAt || null,
              totalDoors: res.totalDoors || res.total_compartments || 4,
              operatorName: res.operatorName || 'Operator',
              operatorEmail: res.operatorEmail || '',
            });
          } else if (res.bindingStatus !== 'PENDING_CONFIRMATION') {
            declinedPairingRequestRef.current = null;
            setIncomingPairingRequest(null);
            setPairingError('');
          }
        }

        // 3. Poll and execute remote door-open commands only once this station is BOUND_ACTIVE
        const currentBoundConfig = machineConfigRef.current;
        if (currentBoundConfig.bindingStatus === 'BOUND_ACTIVE') {
          const maxDoors = Number(currentBoundConfig.totalDoors) || 0;
          const remoteCmds = await pollRemoteCommands(activeTerminalId);
          let openedAnyRemoteDoor = false;
          if (isMounted && Array.isArray(remoteCmds) && remoteCmds.length > 0) {
            for (let i = 0; i < remoteCmds.length; i += 1) {
              const boxNum = parseInt(remoteCmds[i].box_number, 10);
              if (!Number.isNaN(boxNum) && boxNum >= 1 && (maxDoors <= 0 || boxNum <= maxDoors)) {
                try {
                  await openLockerDoor(1, boxNum);
                  openedAnyRemoteDoor = true;
                } catch (openErr) {
                  console.error('[KioskView] Remote openLockerDoor failed:', openErr);
                }
              } else {
                console.warn('[KioskView] Ignored invalid remote open door number:', remoteCmds[i].box_number);
              }
            }
          }

          // 4. Sync physical RS485 door latch sensors (OPEN vs CLOSED) to backend so
          //    Operation Dashboard -> Locker Monitoring updates automatically when doors
          //    are opened remotely or pushed shut (!isBoxOpen).
          if (
            isMounted &&
            hasNativeDoorSensors() &&
            !isUnlockingDoorRef.current &&
            !doorSensorSyncInFlightRef.current
          ) {
            doorSensorSyncInFlightRef.current = true;
            try {
              if (openedAnyRemoteDoor) {
                // Brief pause after solenoid pulse so the spring latch kicks the door open
                // before reading the magnetic/microswitch sensor.
                await new Promise(function (resolve) {
                  setTimeout(resolve, 350);
                });
              }

              const sensorResult = await getAllLockerDoorsStatus(1, maxDoors);
              if (isMounted && sensorResult && sensorResult.doors) {
                const doorKeys = Object.keys(sensorResult.doors).sort();
                const sigParts = [];
                for (let k = 0; k < doorKeys.length; k += 1) {
                  const key = doorKeys[k];
                  const flag = sensorResult.doors[key] ? '1' : '0';
                  sigParts.push(key + ':' + flag);
                }
                const nextSig = sigParts.join(',');

                const shouldPost =
                  openedAnyRemoteDoor ||
                  lastReportedDoorSigRef.current === '' ||
                  nextSig !== lastReportedDoorSigRef.current;

                if (shouldPost && nextSig !== '') {
                  const syncRes = await reportStationDoorSensors(activeTerminalId, sensorResult.doors);
                  if (syncRes && syncRes.success) {
                    lastReportedDoorSigRef.current = nextSig;
                  }
                }
              }
            } catch (sensorErr) {
              // Quietly skip on transient RS485/network errors; next 3s tick will retry
            } finally {
              doorSensorSyncInFlightRef.current = false;
            }
          }
        }
      } catch (err) {
        // Quiet fail on network hiccups
      } finally {
        pairingPollInFlightRef.current = false;
      }
    }

    checkIncomingPairing();
    const interval = setInterval(checkIncomingPairing, 3000);

    return function () {
      isMounted = false;
      clearInterval(interval);
    };
  }, [machineConfig.stationId, machineConfig.bindingStatus]);

  async function handleApprovePairing(enteredPairingCode) {
    if (!incomingPairingRequest || isApprovingPairing) return;

    const cleanPairingCode = String(enteredPairingCode || '').trim();
    if (cleanPairingCode.length !== 6) {
      setPairingError('Please enter the 6-digit pairing code shown in Super Admin.');
      return;
    }

    setIsApprovingPairing(true);
    setPairingError('');

    try {
      const res = await confirmPairingHandshake(
        incomingPairingRequest.stationId,
        cleanPairingCode
      );

      // Only transition to BOUND_ACTIVE when the backend confirms success and issues a token.
      if (!res || !res.success) {
        const errMessage = (res && res.message) || 'Pairing confirmation rejected by server.';
        setPairingError(errMessage);
        Alert.alert('Pairing Error', errMessage);
        return;
      }

      const latestBeforePair = machineConfigRef.current;
      const newConfig = {
        stationId: incomingPairingRequest.stationId,
        hardwareId: latestBeforePair.hardwareId || incomingPairingRequest.stationId,
        stationName: incomingPairingRequest.stationName,
        totalDoors: Number(incomingPairingRequest.totalDoors) || 4,
        locationTag: incomingPairingRequest.address,
        doorSizes: latestBeforePair.doorSizes || null,
        bindingStatus: 'BOUND_ACTIVE',
        operatorName: incomingPairingRequest.operatorName || 'Operator',
        operatorHotline: '',
        operatorPhone: '',
        operatorSupportHours: '',
        operatorBusinessAddress: '',
        deviceToken: res.deviceToken || '',
      };

      await saveMachineConfig(newConfig);
      machineConfigRef.current = newConfig;
      setMachineConfig(newConfig);
      setIncomingPairingRequest(null);
      setPairingError('');
      Alert.alert(
        'Station Provisioned Successfully',
        `This locker kiosk is now paired and active as ${newConfig.stationId} (${newConfig.stationName}). Customer drop-off is now unlocked.`,
        [{ text: 'OK' }]
      );
    } catch (err) {
      const errMessage = (err && err.message) || 'Could not confirm pairing handshake.';
      setPairingError(errMessage);
      Alert.alert('Pairing Error', errMessage);
    } finally {
      setIsApprovingPairing(false);
    }
  }

  async function handleDeclinePairing() {
    const requestToDecline = incomingPairingRequest;
    if (requestToDecline) {
      declinedPairingRequestRef.current =
        requestToDecline.pairingRequestedAt || `${requestToDecline.stationId}:PENDING`;
    }
    setIncomingPairingRequest(null);
    setPairingError('');

    if (requestToDecline && requestToDecline.stationId) {
      await declinePairingHandshake(requestToDecline.stationId);
    }
  }

  function handlePairingTimeout() {
    const timedOutRequest = incomingPairingRequest;
    if (timedOutRequest) {
      declinedPairingRequestRef.current =
        timedOutRequest.pairingRequestedAt || `${timedOutRequest.stationId}:PENDING`;
    }
    setIncomingPairingRequest(null);
    setPairingError('');
    Alert.alert(
      'Pairing Timed Out',
      'The pairing request expired after 60 seconds. Please send a new request from the Operator Dashboard.'
    );
  }

  // Current screen state
  // In Vanilla JS: let currentStep = 'HOME';
  const [currentStep, setCurrentStep] = useState('HOME');
  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);

  // Double-tap lock preventing duplicate solenoid unlock pulses on rapid touches
  const isUnlockingDoorRef = useRef(false);

  // Cashless QRPH Payment Gate state
  const [isPaymentModalVisible, setIsPaymentModalVisible] = useState(false);
  const [pendingPaymentOrder, setPendingPaymentOrder] = useState(null);
  // Incremented each time the customer closes/cancels PickupPaymentModal so PickupScreen
  // resets its Face Scan matching state instead of staying frozen on "Verifying your order...".
  const [paymentCancelKey, setPaymentCancelKey] = useState(0);

  // Order state accumulated across the customer session
  const [sessionOrder, setSessionOrder] = useState({
    customerName: '',
    contactNumber: '',
    email: '',
    customerEmail: '',
    trackingToken: '',
    assignedBox: '',
    compartmentNumber: '',
  });

  // Global 60-second inactivity timer reference
  // In Vanilla JS: let idleTimer = null;
  const idleTimerRef = useRef(null);

  // Idle Advertisement / Screensaver state (starts after 30s inactivity on HOME screen)
  const HOME_IDLE_AD_DELAY_SECONDS = 30;
  const [idleAdsList, setIdleAdsList] = useState([]);
  const [isIdleAdVisible, setIsIdleAdVisible] = useState(false);
  const homeAdTimerRef = useRef(null);

  // Fetch active idle ads for this bound station on load and every 2 minutes on HOME
  useEffect(function () {
    if (
      !stationId ||
      stationId === 'SETUP REQUIRED' ||
      machineConfig.bindingStatus !== 'BOUND_ACTIVE'
    ) {
      setIdleAdsList([]);
      setIsIdleAdVisible(false);
      return;
    }

    function refreshAdsPlaylist() {
      fetchStationMediaAds(stationId).then(function (res) {
        if (res && res.success) {
          const nextMedia = res.media || [];
          setIdleAdsList(function (prev) {
            // Only replace state if the playlist actually changed so playing videos never restart
            const prevKey = prev.map(function (m) {
              return `${m.id}:${m.mediaUrl}:${m.displayDurationSec}:${m.sortOrder}`;
            }).join('|');
            const nextKey = nextMedia.map(function (m) {
              return `${m.id}:${m.mediaUrl}:${m.displayDurationSec}:${m.sortOrder}`;
            }).join('|');
            if (prevKey === nextKey) {
              return prev;
            }
            return nextMedia;
          });
        }
      });
    }

    refreshAdsPlaylist();
    const pollAdsTimer = setInterval(refreshAdsPlaylist, 30000);

    return function () {
      clearInterval(pollAdsTimer);
    };
  }, [stationId, machineConfig.bindingStatus]);

  // Live locker station availability state (starts empty until server confirms real counts)
  const [stationAvailability, setStationAvailability] = useState({
    totalAvailable: 0,
    isStationFull: false,
    hasError: false,
    errorMessage: '',
    sizeAvailability: { small: 0, medium: 0, large: 0 },
  });

  // Query live box availability whenever customer is on HOME or DROPOFF_PREFERENCE screen
  useEffect(function () {
    if (!stationId || stationId === 'SETUP REQUIRED') {
      return;
    }
    if (currentStep === 'HOME' || currentStep === 'DROPOFF_PREFERENCE') {
      fetchStationAvailability(stationId).then(function (res) {
        if (res && res.success) {
          setStationAvailability({
            totalAvailable: res.totalAvailable,
            isStationFull: res.isStationFull,
            hasError: false,
            errorMessage: '',
            sizeAvailability: res.sizeAvailability || { small: 0, medium: 0, large: 0 },
          });
        } else {
          setStationAvailability({
            totalAvailable: 0,
            isStationFull: false,
            hasError: true,
            errorMessage: (res && res.errorMessage) || 'Unable to verify locker availability.',
            sizeAvailability: { small: 0, medium: 0, large: 0 },
          });
        }
      });
    }
  }, [currentStep, stationId]);

  // Resets the 60-second idle timer
  function resetIdleTimer() {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
    }

    // Pause idle countdown while payment modal is active so QRPH scan cannot time out mid-checkout
    if (currentStep !== 'HOME' && currentStep !== 'DOOR_OPENED' && !isPaymentModalVisible) {
      idleTimerRef.current = setTimeout(function () {
        console.log(`Kiosk idle timeout reached (${ENV.sessionIdleTimeout}s). Returning to HOME.`);
        handleResetToHome();
      }, ENV.sessionIdleTimeout * 1000);
    }
  }

  // Set up timer trigger on step change or payment modal open/close
  useEffect(function () {
    resetIdleTimer();

    return function () {
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
      }
    };
  }, [currentStep, isPaymentModalVisible]);

  // Starts/resets the 30-second countdown to launch the Idle Advertisement screensaver
  function resetHomeAdTimer() {
    if (homeAdTimerRef.current) {
      clearTimeout(homeAdTimerRef.current);
    }

    const isAnyModalOpen =
      isAdminModalVisible ||
      Boolean(incomingPairingRequest) ||
      isDropoffMethodVisible ||
      isPaymentModalVisible ||
      Boolean(doorErrorModal);

    if (
      currentStep === 'HOME' &&
      machineConfig.bindingStatus === 'BOUND_ACTIVE' &&
      !isAnyModalOpen &&
      !isIdleAdVisible &&
      idleAdsList.length > 0
    ) {
      homeAdTimerRef.current = setTimeout(function () {
        setIsIdleAdVisible(true);
      }, HOME_IDLE_AD_DELAY_SECONDS * 1000);
    }
  }

  // Watch Home state & modal flags so ads appear only when truly idle on HOME for 30s
  useEffect(function () {
    const isAnyModalOpen =
      isAdminModalVisible ||
      Boolean(incomingPairingRequest) ||
      isDropoffMethodVisible ||
      isPaymentModalVisible ||
      Boolean(doorErrorModal);

    if (currentStep !== 'HOME' || isAnyModalOpen || idleAdsList.length === 0) {
      setIsIdleAdVisible(false);
    }

    resetHomeAdTimer();

    return function () {
      if (homeAdTimerRef.current) {
        clearTimeout(homeAdTimerRef.current);
      }
    };
  }, [
    currentStep,
    machineConfig.bindingStatus,
    isAdminModalVisible,
    incomingPairingRequest,
    isDropoffMethodVisible,
    isPaymentModalVisible,
    doorErrorModal,
    isIdleAdVisible,
    idleAdsList.length,
  ]);

  function handleUserScreenInteraction() {
    resetIdleTimer();
    resetHomeAdTimer();
  }

  // Handler to clear state and return to Home Screen
  function handleResetToHome() {
    setIsDropoffMethodVisible(false);
    setIsPaymentModalVisible(false);
    setIsIdleAdVisible(false);
    setPendingPaymentOrder(null);
    setPaymentCancelKey(0);
    setDoorErrorModal(null);
    setCurrentStep('HOME');
    setIsSubmittingOrder(false);
    setSessionOrder({
      customerName: '',
      contactNumber: '',
      email: '',
      customerEmail: '',
      trackingToken: '',
      faceEmbedding: null,
      assignedBox: '',
      compartmentNumber: '',
    });
  }

  function refreshStationAvailabilityNow() {
    if (!stationId || stationId === 'SETUP REQUIRED') {
      return;
    }
    fetchStationAvailability(stationId).then(function (res) {
      if (res && res.success) {
        setStationAvailability({
          totalAvailable: res.totalAvailable,
          isStationFull: res.isStationFull,
          hasError: false,
          errorMessage: '',
          sizeAvailability: res.sizeAvailability || { small: 0, medium: 0, large: 0 },
        });
      } else {
        setStationAvailability({
          totalAvailable: 0,
          isStationFull: false,
          hasError: true,
          errorMessage: (res && res.errorMessage) || 'Unable to verify locker availability.',
          sizeAvailability: { small: 0, medium: 0, large: 0 },
        });
      }
    });
  }

  function handleDoorErrorTryAgain() {
    const currentError = doorErrorModal;
    setDoorErrorModal(null);
    if (!currentError) {
      return;
    }
    if (currentError.mode === 'pickup' && currentError.orderData) {
      executeDoorUnlock(currentError.orderData);
      return;
    }
    // Return to Laundry Preferences with past customer preferences preserved in sessionOrder
    refreshStationAvailabilityNow();
    setCurrentStep('DROPOFF_PREFERENCE');
  }

  // 1. Customer taps "DROP OFF LAUNDRY" -> Show Face Scan vs Manual choice (or go straight to manual if unsupported)
  function handleStartDropoff() {
    if (!isNativeFaceScanSupported()) {
      setIsDropoffMethodVisible(false);
      setCurrentStep('DROPOFF_CONTACT');
      return;
    }
    setIsDropoffMethodVisible(true);
  }

  function handleChooseFaceScan() {
    if (!isNativeFaceScanSupported()) {
      handleChooseManualContact();
      return;
    }
    setIsDropoffMethodVisible(false);
    setCurrentStep('DROPOFF_FACE_SCAN');
  }

  function handleChooseManualContact() {
    setIsDropoffMethodVisible(false);
    setCurrentStep('DROPOFF_CONTACT');
  }

  function handleFaceScanComplete(faceData) {
    setSessionOrder(function (prev) {
      return {
        ...prev,
        customerName: faceData.customerName,
        contactNumber: faceData.contactNumber,
        faceEmbedding: faceData.faceEmbedding || null,
      };
    });
    setCurrentStep('DROPOFF_PREFERENCE');
  }

  // 2. Customer completes contact form, advances to Laundry Preferences
  function handleContactComplete(contactData) {
    setSessionOrder(function (prev) {
      return {
        ...prev,
        customerName: contactData.customerName,
        contactNumber: contactData.contactNumber,
        rawPhone: contactData.rawPhone || '',
        email: contactData.email || '',
        customerEmail: contactData.customerEmail || contactData.email || '',
        privacyAccepted: Boolean(contactData.privacyAccepted),
      };
    });
    setCurrentStep('DROPOFF_PREFERENCE');
  }

  // 3. Customer confirms laundry preferences -> Advance to Order Summary Screen
  function handlePreferenceComplete(orderPreferences) {
    setSessionOrder(function (prev) {
      return {
        ...prev,
        serviceTier: orderPreferences.serviceTier,
        serviceSize: orderPreferences.serviceSize,
        temperature: orderPreferences.temperature,
        addonQuantities: orderPreferences.addonQuantities || {},
        selectedAddons: orderPreferences.selectedAddons || [],
        specialInstructions: orderPreferences.specialInstructions,
        compartmentNumber: orderPreferences.compartmentNumber || prev.compartmentNumber || '',
        assignedBox: orderPreferences.assignedBox || prev.assignedBox || '',
      };
    });
    setCurrentStep('DROPOFF_SUMMARY');
  }

  // 3B. Customer navigates back to preferences from summary screen
  function handleBackToPreferences() {
    setCurrentStep('DROPOFF_PREFERENCE');
  }

  // 3C. Customer confirms order summary -> Submit order, actuate physical solenoid door, and show DoorOpenScreen
  async function handleConfirmAndOpenLocker() {
    if (isSubmittingOrder) return;
    setIsSubmittingOrder(true);

    const customerOrderPayload = {
      customerName: sessionOrder.customerName,
      contactNumber: sessionOrder.contactNumber,
      email: sessionOrder.email || '',
      customerEmail: sessionOrder.customerEmail || sessionOrder.email || '',
      stationId: stationId,
      serviceTier: sessionOrder.serviceTier,
      serviceSize: sessionOrder.serviceSize,
      temperature: sessionOrder.temperature,
      selectedAddons: sessionOrder.selectedAddons || [],
      specialInstructions: sessionOrder.specialInstructions,
      faceEmbedding: sessionOrder.faceEmbedding || null,
      createdAt: new Date().toISOString(),
    };

    try {
      // Call Backend API with automatic dynamic box allocation
      const apiResponse = await submitDropoffOrder(customerOrderPayload);

      // Separate network/offline failures from station-full or operator-suspended responses
      if (!apiResponse || !apiResponse.success) {
        let alertTitle = 'Drop-Off Unavailable';
        let alertMessage =
          (apiResponse && apiResponse.message) ||
          'Unable to create your drop-off order right now.';

        if (apiResponse && apiResponse.isOfflineMode) {
          alertTitle = 'Connection Issue';
          alertMessage =
            apiResponse.message ||
            'Cannot connect to the server. Please check kiosk internet and try again.';
        } else if (apiResponse && apiResponse.statusCode === 409) {
          alertTitle = 'Station Full';
          alertMessage =
            apiResponse.message ||
            'All locker compartments for this size are currently occupied.';
        } else if (apiResponse && apiResponse.statusCode === 403) {
          alertTitle = 'Station Temporarily Unavailable';
        }

        Alert.alert(alertTitle, alertMessage, [{ text: 'OK', onPress: handleResetToHome }]);
        return;
      }

      const assignedCompartment = apiResponse.compartmentNumber;
      const boxNumber = parseInt(assignedCompartment, 10);
      if (!assignedCompartment || Number.isNaN(boxNumber) || boxNumber < 1) {
        Alert.alert(
          'Assignment Error',
          `Order ${apiResponse.orderId || ''} did not return a valid compartment number. Please contact support (${activeSupportHotline}).`,
          [{ text: 'OK', onPress: handleResetToHome }]
        );
        return;
      }
      const paddedBox = String(boxNumber).padStart(2, '0');
      const boardId = 1;

      try {
        // Trigger native Java hardware bridge via React Native NativeModules
        // Note: openLockerDoor, 9600 baud, /dev/ttyS3, 200ms pulse remain strictly untouched
        await openLockerDoor(boardId, boxNumber);
      } catch (doorErr) {
        console.error('Failed to actuate locker door:', doorErr);

        let rollbackOk = false;
        let rollbackMessage = '';
        if (apiResponse.orderId) {
          const rollbackRes = await reportOrderDoorOpenFailure(apiResponse.orderId, true);
          rollbackOk = Boolean(rollbackRes && rollbackRes.success);
          if (!rollbackOk && rollbackRes && rollbackRes.message) {
            rollbackMessage = rollbackRes.message;
          }
        }

        refreshStationAvailabilityNow();

        setDoorErrorModal({
          mode: 'dropoff',
          boxNumber: paddedBox,
          orderId: apiResponse.orderId || '',
          message: doorErr && doorErr.message ? doorErr.message : 'The locker door did not respond.',
          deactivated: rollbackOk,
          rollbackOk: rollbackOk,
          rollbackMessage: rollbackMessage,
        });
        return;
      }

      setSessionOrder(function (prev) {
        return {
          ...prev,
          orderId: apiResponse?.orderId || 'ORD-NEW',
          trackingToken: apiResponse?.trackingToken || '',
          assignedBox: assignedCompartment,
          compartmentNumber: assignedCompartment,
          flowType: 'dropoff',
        };
      });

      setCurrentStep('DOOR_OPENED');
    } catch (err) {
      console.error('[KioskView] Error submitting drop-off order:', err);
      Alert.alert(
        'Submission Error',
        err.message || 'Unable to submit your laundry order. Please check network connection and try again.',
        [{ text: 'OK' }]
      );
    } finally {
      setIsSubmittingOrder(false);
    }
  }

  // 4. Customer taps "PICKUP LAUNDRY"
  function handleStartPickup() {
    setCurrentStep('PICKUP_PIN');
  }

  // 5. Customer enters valid PIN code -> Checks if payment is required
  function handlePickupUnlocked(pickupData) {
    // If order has an unpaid balance, present the Dynamic QRPH Payment Gate
    if (!pickupData.isPaid) {
      setPendingPaymentOrder(pickupData);
      setIsPaymentModalVisible(true);
      return;
    }

    // If already paid, release compartment immediately
    executeDoorUnlock(pickupData);
  }

  // Actuates physical solenoid first, then confirms pickup completion on the server
  async function executeDoorUnlock(orderData) {
    if (isUnlockingDoorRef.current) {
      return;
    }

    const rawBox = orderData && orderData.assignedBox;
    const boxNumber = parseInt(rawBox, 10);
    if (!rawBox || Number.isNaN(boxNumber) || boxNumber < 1) {
      setIsPaymentModalVisible(false);
      setPendingPaymentOrder(null);
      const invalidReason = 'Invalid compartment assignment returned for this order.';
      if (orderData && orderData.orderId) {
        reportPickupHardwareFailed(orderData.orderId, '', invalidReason);
      }
      setDoorErrorModal({
        mode: 'pickup',
        boxNumber: '--',
        orderId: (orderData && orderData.orderId) || '',
        message: invalidReason,
        deactivated: false,
        orderData: orderData,
      });
      return;
    }

    const paddedBox = String(boxNumber).padStart(2, '0');
    const boardId = 1;

    isUnlockingDoorRef.current = true;
    // Keep the green "Payment Received! Unlocking Locker..." modal visible while the RS485
    // door relay actuates and the backend records pickup completion, then dismiss it in
    // `finally` in the exact same React render batch as setCurrentStep('DOOR_OPENED') (or
    // setDoorErrorModal) so PickupScreen's Face Scanner never flashes briefly underneath.
    try {
      try {
        // Trigger native Java hardware bridge first; payment alone never marks pickup completed
        await openLockerDoor(boardId, boxNumber);
      } catch (err) {
        console.error('Failed to unlock pickup box:', err);
        const failReason = err && err.message ? err.message : 'Unable to unlock pickup compartment.';
        if (orderData && orderData.orderId) {
          reportPickupHardwareFailed(orderData.orderId, paddedBox, failReason);
        }
        setDoorErrorModal({
          mode: 'pickup',
          boxNumber: paddedBox,
          orderId: (orderData && orderData.orderId) || '',
          message: failReason,
          deactivated: false,
          orderData: orderData,
        });
        return;
      }

      // Only once physical LockerModule.openBox() succeeds do we finalize order & purge biometrics
      if (orderData && orderData.orderId) {
        const unlockRes = await reportPickupUnlocked(orderData.orderId);
        if (!unlockRes || !unlockRes.success) {
          // Best-effort cleanup of face biometric even if pickup-unlocked encountered transient issue
          deletePickupFaceScan(orderData.orderId);
        }
      }

      setSessionOrder(function (prev) {
        return {
          ...prev,
          orderId: (orderData && orderData.orderId) || prev.orderId || '',
          assignedBox: paddedBox,
          compartmentNumber: paddedBox,
          customerName: (orderData && orderData.customerName) || 'Customer',
          flowType: 'pickup',
        };
      });

      setCurrentStep('DOOR_OPENED');
    } finally {
      setIsPaymentModalVisible(false);
      setPendingPaymentOrder(null);
      isUnlockingDoorRef.current = false;
    }
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <View
        style={styles.container}
        onTouchStart={handleUserScreenInteraction}
        onMouseDown={handleUserScreenInteraction}
      >
        
        {/* STEP 1: HOME SCREEN */}
        {currentStep === 'HOME' && (
          <HomeScreen
            stationId={stationId}
            hardwareId={machineConfig.hardwareId || getTerminalHardwareId()}
            isStationFull={stationAvailability.isStationFull}
            isStationBound={machineConfig.bindingStatus === 'BOUND_ACTIVE'}
            operatorSupport={operatorSupport}
            onUserInteraction={handleUserScreenInteraction}
            onStartDropoff={handleStartDropoff}
            onStartPickup={handleStartPickup}
            onOpenAdmin={() => setIsAdminModalVisible(true)}
          />
        )}

        {/* STEP 2A: FULL-PAGE FACE SCAN CHECK-IN */}
        {currentStep === 'DROPOFF_FACE_SCAN' && (
          <FaceScanModal
            visible={true}
            stationId={stationId}
            operatorSupport={operatorSupport}
            onComplete={handleFaceScanComplete}
            onSwitchToManual={handleChooseManualContact}
            onClose={handleResetToHome}
            onUserInteraction={handleUserScreenInteraction}
          />
        )}

        {/* STEP 2A-ALT: MANUAL CONTACT DETAILS */}
        {currentStep === 'DROPOFF_CONTACT' && (
          <ContactDetailsScreen
            operatorSupport={operatorSupport}
            onCancel={handleResetToHome}
            onNext={handleContactComplete}
            onUserInteraction={handleUserScreenInteraction}
            initialData={sessionOrder}
          />
        )}

        {/* STEP 2B: FULL-PAGE LAUNDRY PREFERENCES SCREEN */}
        {currentStep === 'DROPOFF_PREFERENCE' && (
          <ServicePreferenceModal
            visible={true}
            onClose={handleResetToHome}
            onUserInteraction={handleUserScreenInteraction}
            stationId={stationId}
            assignedBox={sessionOrder.assignedBox || ''}
            sizeAvailability={stationAvailability.sizeAvailability}
            initialPreferences={sessionOrder}
            onSaveAndUnlock={handlePreferenceComplete}
          />
        )}

        {/* STEP 2C: PRE-UNLOCK ORDER SUMMARY SCREEN */}
        {currentStep === 'DROPOFF_SUMMARY' && (
          <OrderSummaryScreen
            stationId={stationId}
            orderData={sessionOrder}
            isSubmitting={isSubmittingOrder}
            onConfirmAndUnlock={handleConfirmAndOpenLocker}
            onEditPreferences={handleBackToPreferences}
            onCancel={handleResetToHome}
          />
        )}

        {/* STEP 2D / 3B: DOOR OPENED & DEPOSIT INSTRUCTIONS */}
        {currentStep === 'DOOR_OPENED' && (
          <DoorOpenScreen
            stationId={stationId}
            assignedBox={sessionOrder.assignedBox}
            orderId={sessionOrder.orderId}
            trackingToken={sessionOrder.trackingToken}
            customerName={sessionOrder.customerName}
            flowType={sessionOrder.flowType || 'dropoff'}
            onFinish={handleResetToHome}
          />
        )}

        {/* STEP 3A: PICKUP PIN ENTRY */}
        {currentStep === 'PICKUP_PIN' && (
          <PickupScreen
            stationId={stationId}
            onCancel={handleResetToHome}
            onUnlockSuccess={handlePickupUnlocked}
            onUserInteraction={handleUserScreenInteraction}
            paymentCancelKey={paymentCancelKey}
          />
        )}

        {/* STEP 3B: DYNAMIC QRPH / GCASH PAYMENT GATE */}
        {/* Mount fresh per order (keyed by orderId) so a prior order's PAID state can never flash */}
        {isPaymentModalVisible && pendingPaymentOrder && (
          <PickupPaymentModal
            key={pendingPaymentOrder.orderId || 'pickup_payment'}
            visible={true}
            order={pendingPaymentOrder}
            onClose={function () {
              setIsPaymentModalVisible(false);
              setPendingPaymentOrder(null);
              setPaymentCancelKey(function (prev) {
                return prev + 1;
              });
            }}
            onPaymentSuccess={executeDoorUnlock}
          />
        )}

        {/* FLEET MANAGEMENT & TECHNICIAN ADMIN MODAL */}
        <AdminSetupModal
          visible={isAdminModalVisible}
          currentConfig={machineConfig}
          onConfigUpdated={(cfg) => {
            machineConfigRef.current = cfg;
            setMachineConfig(cfg);
            handleResetToHome();
          }}
          onClose={() => setIsAdminModalVisible(false)}
        />

        {/* INCOMING REMOTE BINDING MODAL */}
        <IncomingPairingModal
          visible={Boolean(incomingPairingRequest)}
          requestData={incomingPairingRequest}
          isApproving={isApprovingPairing}
          pairingError={pairingError}
          onApprove={handleApprovePairing}
          onDecline={handleDeclinePairing}
          onTimeout={handlePairingTimeout}
        />

        {/* DROP-OFF METHOD CHOICE (FACE SCAN VS MANUAL) */}
        <DropoffMethodModal
          visible={isDropoffMethodVisible}
          stationId={stationId}
          onSelectFaceScan={handleChooseFaceScan}
          onSelectManual={handleChooseManualContact}
          onClose={() => setIsDropoffMethodVisible(false)}
        />

        {/* PREVENTIVE HARDWARE ERROR MODAL WHEN LOCKER DOOR FAILS TO OPEN */}
        <Modal
          visible={Boolean(doorErrorModal)}
          transparent={true}
          animationType="fade"
          onRequestClose={handleResetToHome}
        >
          <View style={styles.errModalBackdrop}>
            <View style={styles.errModalCard}>
              <View style={styles.errBadge}>
                <Text style={styles.errBadgeText}>LOCKER UNAVAILABLE</Text>
              </View>

              <Text style={styles.errTitle}>
                Unable to Open Box #{doorErrorModal ? doorErrorModal.boxNumber : '00'}
              </Text>

              <Text style={styles.errBody}>
                {(function () {
                  const failedOrderId = (doorErrorModal && doorErrorModal.orderId) || 'N/A';
                  if (doorErrorModal && doorErrorModal.mode === 'dropoff') {
                    if (doorErrorModal.rollbackOk === false) {
                      return `This locker door could not be opened and automatic order cancellation failed. Please note Order ID ${failedOrderId} and contact support at ${activeSupportHotline}.`;
                    }
                    return 'This locker door could not be opened. No order was placed—please tap Try Again to continue with another available compartment.';
                  }
                  return `This locker door could not be opened (Order ID: ${failedOrderId}). Your payment remains recorded—please tap Retry Unlock or call support at ${activeSupportHotline}.`;
                })()}
              </Text>

              <View style={styles.errActionsRow}>
                <TouchableOpacity
                  style={styles.errSecondaryBtn}
                  onPress={handleResetToHome}
                  activeOpacity={0.8}
                >
                  <Text style={styles.errSecondaryBtnText}>Cancel</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.errPrimaryBtn}
                  onPress={handleDoorErrorTryAgain}
                  activeOpacity={0.85}
                >
                  <Text style={styles.errPrimaryBtnText}>
                    {doorErrorModal && doorErrorModal.mode === 'pickup' ? 'Retry Unlock' : 'Try Again'}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {/* IDLE ADVERTISEMENT SCREENSAVER (30s HOME INACTIVITY) */}
        <IdleAdOverlay
          visible={isIdleAdVisible}
          ads={idleAdsList}
          onDismiss={function () {
            setIsIdleAdVisible(false);
            resetHomeAdTimer();
          }}
        />

      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.white,
  },
  container: {
    flex: 1,
    backgroundColor: COLORS.white,
  },
  fill: {
    flex: 1,
  },
  errModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  errModalCard: {
    width: '100%',
    maxWidth: 580,
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#fecaca',
    borderTopWidth: 5,
    borderTopColor: '#dc2626',
    padding: 30,
    gap: 16,
  },
  errBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 6,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  errBadgeText: {
    fontFamily: FONTS.family,
    fontSize: 13,
    fontWeight: '800',
    color: '#b91c1c',
    letterSpacing: 0.7,
  },
  errTitle: {
    fontFamily: FONTS.family,
    fontSize: 27,
    fontWeight: '900',
    color: '#0f172a',
  },
  errBody: {
    fontFamily: FONTS.family,
    fontSize: 17,
    lineHeight: 26,
    color: '#475569',
  },
  errActionsRow: {
    flexDirection: 'row',
    gap: 14,
    marginTop: 10,
  },
  errSecondaryBtn: {
    flex: 1,
    minHeight: 60,
    paddingVertical: 14,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: '#cbd5e1',
    backgroundColor: COLORS.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errSecondaryBtnText: {
    fontFamily: FONTS.family,
    fontSize: 18,
    fontWeight: '700',
    color: '#334155',
  },
  errPrimaryBtn: {
    flex: 1.4,
    minHeight: 60,
    paddingVertical: 14,
    borderRadius: 10,
    backgroundColor: '#ea580c',
    alignItems: 'center',
    justifyContent: 'center',
  },
  errPrimaryBtnText: {
    fontFamily: FONTS.family,
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.white,
  },
});
