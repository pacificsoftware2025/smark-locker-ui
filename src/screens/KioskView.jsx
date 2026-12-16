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
import { openLockerDoor } from '../native/LockerBridge';
import { isNativeFaceScanSupported } from '../native/FaceScanBridge';
import {
  submitDropoffOrder,
  reportOrderDoorOpenFailure,
  deletePickupFaceScan,
  fetchStationAvailability,
  fetchStationMediaAds,
  pollPairingStatus,
  confirmPairingHandshake,
  declinePairingHandshake,
  pollRemoteCommands,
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
  });

  const stationId = machineConfig.stationId;

  // Admin Fleet Setup Modal state
  const [isAdminModalVisible, setIsAdminModalVisible] = useState(false);

  // Incoming Remote Hardware Pairing Handshake state
  const [incomingPairingRequest, setIncomingPairingRequest] = useState(null);
  const [isApprovingPairing, setIsApprovingPairing] = useState(false);
  const [pairingError, setPairingError] = useState('');
  const declinedPairingRequestRef = useRef(null);

  // Drop-off Method & Face Scan Modal states
  const [isDropoffMethodVisible, setIsDropoffMethodVisible] = useState(false);
  const [isFaceScanVisible, setIsFaceScanVisible] = useState(false);

  // Preventive hardware error modal when openLockerDoor() fails
  const [doorErrorModal, setDoorErrorModal] = useState(null);

  // Load persisted machine profile on boot
  useEffect(function () {
    loadMachineConfig().then(function (cfg) {
      if (cfg && cfg.stationId) {
        setMachineConfig(cfg);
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
      try {
        const res = await pollPairingStatus(activeTerminalId);
        if (isMounted && res && res.success) {
          // 1. Only fully reset local config if the station row no longer exists in the database
          if (res.exists === false) {
            console.log('[KioskView] Station removed from database. Resetting kiosk to setup mode.');
            const resetConfig = await resetMachineConfigToUnbound();
            setMachineConfig(resetConfig);
            setIncomingPairingRequest(null);
            setIsPaymentModalVisible(false);
            setPendingPaymentOrder(null);
            setCurrentStep('HOME');
            return;
          }

          // 2. Synchronize live binding status from PostgreSQL (preserving permanent stationId across unbinds)
          if (res.bindingStatus === 'BOUND_ACTIVE' && machineConfig.bindingStatus !== 'BOUND_ACTIVE') {
            const updated = {
              ...machineConfig,
              bindingStatus: 'BOUND_ACTIVE',
              operatorName: res.operatorName || 'Operator',
              deviceToken: machineConfig.deviceToken || '',
            };
            await saveMachineConfig(updated);
            setMachineConfig(updated);
          } else if (
            (res.bindingStatus === 'UNBOUND' || res.bindingStatus === 'UNREGISTERED') &&
            machineConfig.bindingStatus === 'BOUND_ACTIVE'
          ) {
            await clearStoredDeviceToken();
            const updated = {
              ...machineConfig,
              bindingStatus: 'UNBOUND',
              operatorName: '',
              deviceToken: '',
            };
            await saveMachineConfig(updated);
            setMachineConfig(updated);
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
            machineConfig.bindingStatus !== 'BOUND_ACTIVE' &&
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
        if (machineConfig.bindingStatus === 'BOUND_ACTIVE') {
          const remoteCmds = await pollRemoteCommands(activeTerminalId);
          if (isMounted && Array.isArray(remoteCmds) && remoteCmds.length > 0) {
            for (let i = 0; i < remoteCmds.length; i += 1) {
              const boxNum = parseInt(remoteCmds[i].box_number, 10);
              if (!Number.isNaN(boxNum) && boxNum > 0) {
                try {
                  await openLockerDoor(1, boxNum);
                } catch (openErr) {
                  console.error('[KioskView] Remote openLockerDoor failed:', openErr);
                }
              }
            }
          }
        }
      } catch (err) {
        // Quiet fail on network hiccups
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

      const newConfig = {
        stationId: incomingPairingRequest.stationId,
        hardwareId: machineConfig.hardwareId || incomingPairingRequest.stationId,
        stationName: incomingPairingRequest.stationName,
        totalDoors: Number(incomingPairingRequest.totalDoors) || 4,
        locationTag: incomingPairingRequest.address,
        doorSizes: machineConfig.doorSizes || null,
        bindingStatus: 'BOUND_ACTIVE',
        operatorName: incomingPairingRequest.operatorName || 'Operator',
        deviceToken: res.deviceToken || '',
      };

      await saveMachineConfig(newConfig);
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

  // Cashless QRPH Payment Gate state
  const [isPaymentModalVisible, setIsPaymentModalVisible] = useState(false);
  const [pendingPaymentOrder, setPendingPaymentOrder] = useState(null);

  // Order state accumulated across the customer session
  const [sessionOrder, setSessionOrder] = useState({
    customerName: '',
    contactNumber: '',
    email: '',
    customerEmail: '',
    trackingToken: '',
    assignedBox: '03',
    compartmentNumber: '03',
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
          setIdleAdsList(res.media || []);
        }
      });
    }

    refreshAdsPlaylist();
    const pollAdsTimer = setInterval(refreshAdsPlaylist, 120000);

    return function () {
      clearInterval(pollAdsTimer);
    };
  }, [stationId, machineConfig.bindingStatus]);

  // Live locker station availability state (determines if station is FULL and per-size capacity)
  const [stationAvailability, setStationAvailability] = useState({
    totalAvailable: 16,
    isStationFull: false,
    sizeAvailability: { small: 4, medium: 8, large: 4 },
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
            sizeAvailability: res.sizeAvailability || { small: 4, medium: 8, large: 4 },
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
      isFaceScanVisible ||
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
      isFaceScanVisible ||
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
    isFaceScanVisible,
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
    setIsFaceScanVisible(false);
    setIsPaymentModalVisible(false);
    setIsIdleAdVisible(false);
    setPendingPaymentOrder(null);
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
      assignedBox: '03',
      compartmentNumber: '03',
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
          sizeAvailability: res.sizeAvailability || { small: 4, medium: 8, large: 4 },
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
      setIsFaceScanVisible(false);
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
    setIsFaceScanVisible(true);
  }

  function handleChooseManualContact() {
    setIsDropoffMethodVisible(false);
    setIsFaceScanVisible(false);
    setCurrentStep('DROPOFF_CONTACT');
  }

  function handleFaceScanComplete(faceData) {
    setIsFaceScanVisible(false);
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
        compartmentNumber: orderPreferences.compartmentNumber || prev.compartmentNumber || '03',
        assignedBox: orderPreferences.assignedBox || prev.assignedBox || '03',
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

    console.log('[KioskView] Submitting Drop-off Order to API:', customerOrderPayload);

    try {
      // Call Backend API with automatic dynamic box allocation
      const apiResponse = await submitDropoffOrder(customerOrderPayload);

      // Fail-safe: If server rejected order (e.g. all lockers full), do NOT open door or advance screen
      if (!apiResponse || !apiResponse.success) {
        Alert.alert(
          'Station Full',
          apiResponse?.message || 'All locker compartments are currently occupied. Please try again later.',
          [{ text: 'OK', onPress: handleResetToHome }]
        );
        return;
      }

      const assignedCompartment = apiResponse.compartmentNumber || '01';
      const paddedBox = String(assignedCompartment).padStart(2, '0');
      const boxNumber = parseInt(assignedCompartment, 10);
      const boardId = 1;

      try {
        // Trigger native Java hardware bridge via React Native NativeModules
        // Note: openLockerDoor, 9600 baud, /dev/ttyS3, 200ms pulse remain strictly untouched
        await openLockerDoor(boardId, boxNumber);
      } catch (doorErr) {
        console.error('Failed to actuate locker door:', doorErr);

        let rollbackOk = false;
        if (apiResponse.orderId) {
          const rollbackRes = await reportOrderDoorOpenFailure(apiResponse.orderId, true);
          rollbackOk = Boolean(rollbackRes && rollbackRes.success);
        }

        refreshStationAvailabilityNow();

        setDoorErrorModal({
          mode: 'dropoff',
          boxNumber: paddedBox,
          orderId: apiResponse.orderId || '',
          message: doorErr && doorErr.message ? doorErr.message : 'The locker door did not respond.',
          deactivated: rollbackOk,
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

  // Actuates physical solenoid and completes pickup
  async function executeDoorUnlock(orderData) {
    const boxNumber = parseInt(orderData.assignedBox || '5', 10);
    const paddedBox = String(boxNumber).padStart(2, '0');
    const boardId = 1;

    setIsPaymentModalVisible(false);

    try {
      // Trigger native Java hardware bridge (untouched & identical)
      await openLockerDoor(boardId, boxNumber);

      // Delete stored face biometric row only after locker door unlock succeeds
      if (orderData && orderData.orderId) {
        deletePickupFaceScan(orderData.orderId);
      }
    } catch (err) {
      console.error('Failed to unlock pickup box:', err);
      setDoorErrorModal({
        mode: 'pickup',
        boxNumber: paddedBox,
        orderId: orderData.orderId || '',
        message: err && err.message ? err.message : 'Unable to unlock pickup compartment.',
        deactivated: false,
        orderData: orderData,
      });
      return;
    }

    setSessionOrder(function (prev) {
      return {
        ...prev,
        orderId: orderData.orderId || prev.orderId || '',
        assignedBox: orderData.assignedBox || '05',
        customerName: orderData.customerName || 'Customer',
        flowType: 'pickup',
      };
    });

    setCurrentStep('DOOR_OPENED');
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
            onStartDropoff={handleStartDropoff}
            onStartPickup={handleStartPickup}
            onOpenAdmin={() => setIsAdminModalVisible(true)}
          />
        )}

        {/* STEP 2A: CONTACT DETAILS */}
        {currentStep === 'DROPOFF_CONTACT' && (
          <ContactDetailsScreen
            onCancel={handleResetToHome}
            onNext={handleContactComplete}
            initialData={sessionOrder}
          />
        )}

        {/* STEP 2B: LAUNDRY PREFERENCE MODAL */}
        {currentStep === 'DROPOFF_PREFERENCE' && (
          <View style={styles.fill}>
            <HomeScreen
              stationId={stationId}
              isStationFull={stationAvailability.isStationFull}
              isStationBound={machineConfig.bindingStatus === 'BOUND_ACTIVE'}
              onStartDropoff={handleStartDropoff}
              onStartPickup={handleStartPickup}
              onOpenAdmin={() => setIsAdminModalVisible(true)}
            />
            <ServicePreferenceModal
              visible={true}
              onClose={handleResetToHome}
              stationId={stationId}
              assignedBox={sessionOrder.assignedBox || '03'}
              sizeAvailability={stationAvailability.sizeAvailability}
              initialPreferences={sessionOrder}
              onSaveAndUnlock={handlePreferenceComplete}
            />
          </View>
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
          />
        )}

        {/* STEP 3B: DYNAMIC QRPH / GCASH PAYMENT GATE */}
        <PickupPaymentModal
          visible={isPaymentModalVisible}
          order={pendingPaymentOrder}
          onClose={() => setIsPaymentModalVisible(false)}
          onPaymentSuccess={executeDoorUnlock}
        />

        {/* FLEET MANAGEMENT & TECHNICIAN ADMIN MODAL */}
        <AdminSetupModal
          visible={isAdminModalVisible}
          currentConfig={machineConfig}
          onConfigUpdated={(cfg) => {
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

        {/* FACE SCAN CHECK-IN & CONTACT NUMBER MODAL */}
        <FaceScanModal
          visible={isFaceScanVisible}
          stationId={stationId}
          onComplete={handleFaceScanComplete}
          onSwitchToManual={handleChooseManualContact}
          onClose={() => setIsFaceScanVisible(false)}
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
                {doorErrorModal && doorErrorModal.mode === 'dropoff'
                  ? 'This locker door could not be opened. No order was placed—please tap Try Again to continue with another available compartment.'
                  : 'This locker door could not be opened. Please tap Retry Unlock or contact support for assistance.'}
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
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  errModalCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: COLORS.white,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#fecaca',
    borderTopWidth: 4,
    borderTopColor: '#dc2626',
    padding: 22,
    gap: 12,
  },
  errBadge: {
    alignSelf: 'flex-start',
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 4,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  errBadgeText: {
    fontFamily: FONTS.family,
    fontSize: 10,
    fontWeight: '800',
    color: '#b91c1c',
    letterSpacing: 0.6,
  },
  errTitle: {
    fontFamily: FONTS.family,
    fontSize: 20,
    fontWeight: '800',
    color: '#0f172a',
  },
  errBody: {
    fontFamily: FONTS.family,
    fontSize: 13,
    lineHeight: 20,
    color: '#475569',
  },
  errActionsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
  },
  errSecondaryBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: COLORS.white,
    alignItems: 'center',
  },
  errSecondaryBtnText: {
    fontFamily: FONTS.family,
    fontSize: 14,
    fontWeight: '700',
    color: '#334155',
  },
  errPrimaryBtn: {
    flex: 1.4,
    paddingVertical: 12,
    borderRadius: 5,
    backgroundColor: '#ea580c',
    alignItems: 'center',
  },
  errPrimaryBtnText: {
    fontFamily: FONTS.family,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.white,
  },
});
