import React, { useState, useEffect, useRef } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  ScrollView,
  KeyboardAvoidingView,
  StyleSheet,
  Platform,
  useWindowDimensions,
} from 'react-native';
import {
  FaceScanCameraPreview,
  getFaceCameraStatus,
  captureFaceEmbedding,
  cancelFaceScan,
  subscribeFaceScanStatus,
  isNativeFaceScanSupported,
  isWebFaceScanPreviewMode,
  triggerWebPreviewFaceCapture,
} from '../native/FaceScanBridge';
import { COLORS } from '../theme/colors';
import { ENV } from '../config/env';

const FONT_FAMILY = Platform.select({
  web: "'Plus Jakarta Sans', 'Inter', system-ui, -apple-system, sans-serif",
  default: 'sans-serif',
});

// ==============================================================================
// REACT NATIVE COMPONENT: FaceScanModal (Full-Page Kiosk Face Scan + Post-Scan Contact Modal)
// 1. Renders as a full-screen kiosk page with a large live camera preview.
// 2. Automatically detects a face and prompts "Please blink once" in the center of the camera
//    (no "Scan Face" button press needed).
// 3. After a successful local scan, opens the Contact Number & RA 10173 Privacy Policy modal.
//    The temporary face vector stays only in memory and is NEVER uploaded unless the customer
//    accepts the RA 10173 consent checkbox and submits their mobile number.
// ==============================================================================
export function FaceScanModal(props) {
  const visible = props.visible !== undefined ? props.visible : true;
  const onComplete = props.onComplete; // ({ contactNumber, faceEmbedding, customerName })
  const onSwitchToManual = props.onSwitchToManual;
  const onClose = props.onClose;
  const onUserInteraction = props.onUserInteraction;
  const operatorSupport = props.operatorSupport || {};

  // Resolve the live operator support number from props (like passing config arguments
  // to a function in Vanilla JS), falling back to ENV.supportHotline when unconfigured.
  const liveHotline = String(operatorSupport.hotline || '').trim();
  const liveMobile = String(operatorSupport.mobile || '').trim();
  let activeSupportHotline = ENV.supportHotline;
  if (liveHotline && liveMobile && liveHotline !== liveMobile) {
    activeSupportHotline = liveHotline + ' / ' + liveMobile;
  } else if (liveHotline) {
    activeSupportHotline = liveHotline;
  } else if (liveMobile) {
    activeSupportHotline = liveMobile;
  }

  const faceScanSupported = isNativeFaceScanSupported();
  const isWebDevPreview = isWebFaceScanPreviewMode();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const isKioskPortrait = screenWidth >= 540 && screenHeight >= 800;

  // useState works like regular JS variables that trigger a UI refresh when updated.
  const [step, setStep] = useState('scan'); // 'scan' | 'contact'
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraLabel, setCameraLabel] = useState('Initializing camera...');
  const [scanStatus, setScanStatus] = useState('INITIALIZING');
  const [scanPrompt, setScanPrompt] = useState('Initializing camera...');
  const [scanError, setScanError] = useState('');
  const [scanAttemptKey, setScanAttemptKey] = useState(0);

  const [capturedEmbedding, setCapturedEmbedding] = useState(null);
  const [contactNumber, setContactNumber] = useState('');
  const [contactError, setContactError] = useState('');
  const [biometricConsentAccepted, setBiometricConsentAccepted] = useState(false);
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);

  const isScanningRef = useRef(false);

  function notifyInteraction() {
    if (onUserInteraction) {
      onUserInteraction();
    }
  }

  // Poll Android camera readiness until the preview surface opens.
  // Think of this like setInterval() in Vanilla JS with a clearInterval() cleanup on unmount.
  useEffect(function () {
    if (!visible) return undefined;

    if (!faceScanSupported) {
      setCameraReady(false);
      setCameraLabel('Native camera unavailable');
      setScanStatus('UNAVAILABLE');
      setScanPrompt('Camera unavailable');
      return undefined;
    }

    let isMounted = true;

    async function pollCameraStatus() {
      try {
        const st = await getFaceCameraStatus();
        if (isMounted && st) {
          setCameraReady(Boolean(st.ready));
          setCameraLabel(st.label || 'Camera');
        }
      } catch (err) {
        // Ignore transient bridge polling error while surface mounts
      }
    }

    pollCameraStatus();
    const timer = setInterval(pollCameraStatus, 500);

    return function () {
      isMounted = false;
      clearInterval(timer);
    };
  }, [visible, faceScanSupported]);

  // Listen to real-time native detection prompts ('NO_FACE', 'ALIGN_FACE', 'PLEASE_BLINK', etc.)
  // Works like window.addEventListener('FaceScanStatus', ...) in Vanilla JS.
  useEffect(function () {
    if (!visible || !faceScanSupported || step !== 'scan') {
      return undefined;
    }

    const unsubscribe = subscribeFaceScanStatus(function (event) {
      const nextStatus = event.status || 'NO_FACE';
      const nextMessage = event.message || 'Position your face in the frame';
      setScanStatus(nextStatus);
      setScanPrompt(nextMessage);

      // Keep the kiosk awake whenever a customer is actively interacting with the camera
      if (nextStatus !== 'NO_FACE') {
        notifyInteraction();
      }
    });

    return function () {
      unsubscribe();
    };
  }, [visible, faceScanSupported, step]);

  // Auto-start face recognition as soon as the camera is ready (no tap required).
  useEffect(function () {
    if (!visible || !faceScanSupported || step !== 'scan' || !cameraReady) {
      return undefined;
    }

    let isCancelled = false;

    async function runAutoFaceScan() {
      if (isScanningRef.current) return;
      isScanningRef.current = true;
      setScanError('');
      setScanStatus('NO_FACE');
      setScanPrompt('Position your face in the frame');

      try {
        // Pauses here like an async fetch() until Android detects a live face + blink
        const res = await captureFaceEmbedding();
        if (isCancelled) return;

        // In localhost dev web preview, allow opening the Contact + Privacy modal without fake vectors
        const isWebPreview = Boolean(res && res.isWebPreview === true);
        if (!isWebPreview && (!res || !Array.isArray(res.embedding) || res.embedding.length < 32)) {
          setScanError('Could not capture a clear face. Please tap Try Again.');
          return;
        }

        notifyInteraction();
        setScanStatus('SUCCESS');
        setScanPrompt('Face captured!');
        setCapturedEmbedding(isWebPreview ? null : res.embedding);
        setStep('contact');
      } catch (err) {
        if (isCancelled) return;
        const msg = (err && err.message) ? String(err.message) : '';
        if (msg === 'SCAN_CANCELLED') {
          return;
        }
        setScanError(msg || 'Face scan interrupted. Please tap Try Again.');
      } finally {
        isScanningRef.current = false;
      }
    }

    runAutoFaceScan();

    return function () {
      isCancelled = true;
      isScanningRef.current = false;
      cancelFaceScan();
    };
  }, [visible, faceScanSupported, step, cameraReady, scanAttemptKey]);

  function handleClosePage() {
    cancelFaceScan();
    setCapturedEmbedding(null);
    if (onClose) {
      onClose();
    }
  }

  function handleSwitchManualPress() {
    cancelFaceScan();
    setCapturedEmbedding(null);
    if (onSwitchToManual) {
      onSwitchToManual();
    }
  }

  function handleRetryScan() {
    notifyInteraction();
    setScanError('');
    setScanAttemptKey(function (prev) {
      return prev + 1;
    });
  }

  function handleRescanFromContactModal() {
    notifyInteraction();
    setCapturedEmbedding(null);
    setBiometricConsentAccepted(false);
    setContactError('');
    setScanError('');
    setStep('scan');
    setScanAttemptKey(function (prev) {
      return prev + 1;
    });
  }

  function handlePhoneChange(txt) {
    notifyInteraction();
    const digitsOnly = String(txt || '').replace(/\D/g, '');
    if (digitsOnly.length <= 10) {
      setContactNumber(digitsOnly);
      if (digitsOnly.length > 0 && !digitsOnly.startsWith('9')) {
        setContactError('Enter a valid mobile number (must start with 9).');
      } else {
        setContactError('');
      }
    }
  }

  function handleConfirmContact() {
    notifyInteraction();
    const trimmedPhone = contactNumber.trim();
    if (trimmedPhone.length !== 10 || !trimmedPhone.startsWith('9')) {
      setContactError('Please enter a valid mobile number (10 digits starting with 9).');
      return;
    }
    if (!biometricConsentAccepted) {
      setContactError('Please accept the Data Privacy consent (RA 10173) before continuing.');
      return;
    }

    const formattedE164Phone = '+63' + trimmedPhone;
    const fallbackName = 'Customer ' + trimmedPhone.slice(-4);
    if (onComplete) {
      onComplete({
        customerName: fallbackName,
        contactNumber: formattedE164Phone,
        rawPhone: trimmedPhone,
        faceEmbedding: capturedEmbedding,
      });
    }
  }

  // Decide the centered camera prompt banner styling cleanly without chained ternaries.
  function getPromptBannerMeta() {
    if (!cameraReady) {
      return {
        badgeStyle: styles.centerPromptNeutral,
        title: 'Initializing Camera...',
        helper: 'Please wait a moment',
        guideColor: 'rgba(255, 255, 255, 0.55)',
      };
    }
    if (scanStatus === 'PLEASE_BLINK') {
      return {
        badgeStyle: styles.centerPromptBlink,
        title: 'PLEASE BLINK ONCE',
        helper: 'Look up at the camera and blink naturally',
        guideColor: '#fb923c',
      };
    }
    if (scanStatus === 'BLINK_DETECTED' || scanStatus === 'CAPTURING') {
      return {
        badgeStyle: styles.centerPromptCapturing,
        title: 'HOLD STILL — CAPTURING...',
        helper: 'Almost done',
        guideColor: '#34d399',
      };
    }
    if (scanStatus === 'SUCCESS') {
      return {
        badgeStyle: styles.centerPromptCapturing,
        title: 'FACE CAPTURED',
        helper: 'Opening contact details...',
        guideColor: '#10b981',
      };
    }
    if (scanStatus === 'ALIGN_FACE' || scanStatus === 'OPEN_EYES') {
      return {
        badgeStyle: styles.centerPromptAlign,
        title: scanPrompt.toUpperCase(),
        helper: 'Keep your face centered inside the frame',
        guideColor: '#fbbf24',
      };
    }
    return {
      badgeStyle: styles.centerPromptNeutral,
      title: 'POSITION YOUR FACE IN THE FRAME',
      helper: 'Scanning starts automatically when your face is detected',
      guideColor: 'rgba(255, 255, 255, 0.72)',
    };
  }

  if (!visible) {
    return null;
  }

  const promptMeta = getPromptBannerMeta();
  const isContactReadyToSubmit =
    contactNumber.trim().length === 10 &&
    contactNumber.trim().startsWith('9') &&
    biometricConsentAccepted;

  return (
    <View
      style={[styles.pageContainer, isKioskPortrait && styles.pageContainerKiosk]}
      onTouchStart={notifyInteraction}
    >
      {/* ------------------------------------------------------------- */}
      {/* TOP BAR: Back to Home + Screen Title + Camera Status Pill     */}
      {/* ------------------------------------------------------------- */}
      <View style={[styles.topBar, isKioskPortrait && styles.topBarKiosk]}>
        <TouchableOpacity
          activeOpacity={0.8}
          onPress={handleClosePage}
          style={[styles.backBtn, isKioskPortrait && styles.backBtnKiosk]}
        >
          <Text style={[styles.backBtnArrow, isKioskPortrait && styles.backBtnArrowKiosk]}>←</Text>
          <Text style={[styles.backBtnText, isKioskPortrait && styles.backBtnTextKiosk]}>Home</Text>
        </TouchableOpacity>

        <View style={styles.topTitleGroup}>
          <Text style={[styles.pageTitle, isKioskPortrait && styles.pageTitleKiosk]}>
            Face Scan Check-In
          </Text>
        </View>

        <View style={[styles.statusPill, isKioskPortrait && styles.statusPillKiosk]}>
          <View style={[styles.statusDot, cameraReady && styles.statusDotReady]} />
          <Text style={[styles.statusPillText, isKioskPortrait && styles.statusPillTextKiosk]}>
            {cameraReady ? 'Camera Live' : 'Starting...'}
          </Text>
        </View>
      </View>

      {/* ------------------------------------------------------------- */}
      {/* FULL-PAGE CAMERA VIEWPORT (NO "SCAN FACE" BUTTON NEEDED)      */}
      {/* ------------------------------------------------------------- */}
      {!faceScanSupported ? (
        <View style={styles.unavailableBox}>
          <Text style={[styles.unavailableTitle, isKioskPortrait && styles.unavailableTitleKiosk]}>
            Face Scan Unavailable
          </Text>
          <Text style={[styles.unavailableSub, isKioskPortrait && styles.unavailableSubKiosk]}>
            Biometric Face Scan requires the Android kiosk camera hardware. Please enter your contact details manually instead.
          </Text>
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={handleSwitchManualPress}
            style={[styles.primaryBtn, isKioskPortrait && styles.primaryBtnKiosk]}
          >
            <Text style={[styles.primaryBtnText, isKioskPortrait && styles.primaryBtnTextKiosk]}>
              Enter Contact Details Manually
            </Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={styles.cameraSection}>
          <View style={styles.cameraViewport}>
            <FaceScanCameraPreview />

            {/* Centered Face Guide Oval + Prominent Prompt Banner (does not block eyes) */}
            <View pointerEvents="none" style={styles.guideOverlay}>
              <View
                style={[
                  styles.faceGuideFrame,
                  isKioskPortrait && styles.faceGuideFrameKiosk,
                  { borderColor: promptMeta.guideColor },
                ]}
              />

              {/* HIGH-VISIBILITY CENTERED PROMPT OVERLAY ("PLEASE BLINK ONCE") */}
              <View
                style={[
                  styles.centerPromptCard,
                  promptMeta.badgeStyle,
                  isKioskPortrait && styles.centerPromptCardKiosk,
                ]}
              >
                {(!cameraReady || scanStatus === 'BLINK_DETECTED' || scanStatus === 'CAPTURING') && (
                  <ActivityIndicator color={COLORS.white} size="small" style={styles.promptSpinner} />
                )}
                <Text style={[styles.centerPromptTitle, isKioskPortrait && styles.centerPromptTitleKiosk]}>
                  {promptMeta.title}
                </Text>
                <Text style={[styles.centerPromptHelper, isKioskPortrait && styles.centerPromptHelperKiosk]}>
                  {promptMeta.helper}
                </Text>
              </View>
            </View>
          </View>

          {scanError !== '' && (
            <View style={[styles.errorBanner, isKioskPortrait && styles.errorBannerKiosk]}>
              <Text style={[styles.errorBannerText, isKioskPortrait && styles.errorBannerTextKiosk]}>
                {scanError}
              </Text>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={handleRetryScan}
                style={styles.retryBtn}
              >
                <Text style={styles.retryBtnText}>Try Again</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      )}

      {/* ------------------------------------------------------------- */}
      {/* BOTTOM FOOTER: Manual Entry Fallback                          */}
      {/* ------------------------------------------------------------- */}
      {faceScanSupported && (
        <View style={[styles.footerBar, isKioskPortrait && styles.footerBarKiosk]}>
          <Text style={[styles.footerHint, isKioskPortrait && styles.footerHintKiosk]}>
            Automatic detection active — simply face the camera above and blink once.
          </Text>
          {isWebDevPreview && (
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={triggerWebPreviewFaceCapture}
              style={styles.webDevSimulateBtn}
            >
              <Text style={styles.webDevSimulateBtnText}>
                Simulate Face Scan (Localhost Web Preview Only)
              </Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={handleSwitchManualPress}
            style={[styles.manualFallbackBtn, isKioskPortrait && styles.manualFallbackBtnKiosk]}
          >
            <Text style={[styles.manualFallbackText, isKioskPortrait && styles.manualFallbackTextKiosk]}>
              Prefer Not to Scan? Enter Contact Details Manually
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* ------------------------------------------------------------- */}
      {/* POST-SCAN MODAL: ENTER CONTACT NUMBER + RA 10173 PRIVACY      */}
      {/* Only opens after face scan succeeds locally on the tablet.    */}
      {/* ------------------------------------------------------------- */}
      <Modal
        visible={step === 'contact'}
        transparent={true}
        animationType="fade"
        onRequestClose={handleRescanFromContactModal}
      >
        {/* React Native <Modal> renders in a separate Android Dialog window, so wrap with
            KeyboardAvoidingView to keep the phone input and submit button above the keyboard. */}
        <KeyboardAvoidingView
          behavior={Platform.OS === 'web' ? undefined : 'padding'}
          style={{ flex: 1, width: '100%' }}
        >
          <View style={styles.modalOverlay} onTouchStart={notifyInteraction}>
            <ScrollView
              style={styles.modalScrollWrap}
              contentContainerStyle={styles.modalScrollContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
          <View style={[styles.modalCard, isKioskPortrait && styles.modalCardKiosk]}>
            <View style={styles.modalHeaderRow}>
              <View style={styles.verifiedBadge}>
                <Text style={[styles.verifiedBadgeText, isKioskPortrait && styles.verifiedBadgeTextKiosk]}>
                  Face Scanned Successfully
                </Text>
              </View>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={handleRescanFromContactModal}
                style={styles.modalCloseBtn}
              >
                <Text style={styles.modalCloseText}>✕</Text>
              </TouchableOpacity>
            </View>

            <Text style={[styles.modalTitle, isKioskPortrait && styles.modalTitleKiosk]}>
              Enter Contact Number
            </Text>
            <Text style={[styles.modalSubtitle, isKioskPortrait && styles.modalSubtitleKiosk]}>
              We will send your Claim PIN and laundry updates to this number.
            </Text>

            <Text style={[styles.inputLabel, isKioskPortrait && styles.inputLabelKiosk]}>
              MOBILE NUMBER
            </Text>
            <View
              style={[
                styles.phoneRow,
                isKioskPortrait && styles.phoneRowKiosk,
                contactError !== '' && styles.phoneRowWarning,
              ]}
            >
              <View style={styles.countryPrefixBox}>
                <Text style={[styles.countryPrefix, isKioskPortrait && styles.countryPrefixKiosk]}>
                  PH +63
                </Text>
              </View>
              <TextInput
                value={contactNumber}
                onChangeText={handlePhoneChange}
                placeholder="9171234567"
                placeholderTextColor={COLORS.slate400}
                keyboardType="phone-pad"
                maxLength={10}
                style={[styles.phoneInput, isKioskPortrait && styles.phoneInputKiosk]}
                autoFocus={true}
              />
            </View>

            {contactError === '' ? (
              <Text style={[styles.hintText, isKioskPortrait && styles.hintTextKiosk]}>
                Enter 10 digits starting with 9 (e.g. 917 123 4567).
              </Text>
            ) : (
              <View style={styles.modalErrorBox}>
                <Text style={styles.modalErrorText}>{contactError}</Text>
              </View>
            )}

            {/* RA 10173 Biometric Data Privacy Consent inside the Post-Scan Contact Modal */}
            <View style={[styles.consentBox, isKioskPortrait && styles.consentBoxKiosk]}>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={function () {
                  notifyInteraction();
                  setBiometricConsentAccepted(function (prev) {
                    return !prev;
                  });
                  if (contactError !== '') {
                    setContactError('');
                  }
                }}
                style={styles.consentCheckRow}
              >
                <View
                  style={[
                    styles.checkboxBox,
                    isKioskPortrait && styles.checkboxBoxKiosk,
                    biometricConsentAccepted && styles.checkboxBoxChecked,
                  ]}
                >
                  {biometricConsentAccepted && <Text style={styles.checkboxTick}>✓</Text>}
                </View>
                <Text style={[styles.consentText, isKioskPortrait && styles.consentTextKiosk]}>
                  I explicitly consent to save my temporary facial template solely for verifying my laundry pickup (RA 10173). Deleted automatically once unlocked.
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.7}
                onPress={function () {
                  notifyInteraction();
                  setShowPrivacyModal(true);
                }}
                style={styles.privacyLinkBtn}
              >
                <Text style={[styles.privacyLinkText, isKioskPortrait && styles.privacyLinkTextKiosk]}>
                  Read Full Privacy Policy (RA 10173)
                </Text>
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              activeOpacity={0.85}
              onPress={handleConfirmContact}
              disabled={!isContactReadyToSubmit}
              style={[
                styles.primaryBtn,
                isKioskPortrait && styles.primaryBtnKiosk,
                !isContactReadyToSubmit && styles.primaryBtnDisabled,
              ]}
            >
              <Text style={[styles.primaryBtnText, isKioskPortrait && styles.primaryBtnTextKiosk]}>
                Continue to Laundry Preferences →
              </Text>
            </TouchableOpacity>

            <View style={styles.modalSecondaryRow}>
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={handleRescanFromContactModal}
                style={styles.secondaryLinkBtn}
              >
                <Text style={[styles.secondaryLinkText, isKioskPortrait && styles.secondaryLinkTextKiosk]}>
                  Rescan Face
                </Text>
              </TouchableOpacity>

              <Text style={styles.secondaryDivider}>|</Text>

              <TouchableOpacity
                activeOpacity={0.75}
                onPress={handleSwitchManualPress}
                style={styles.secondaryLinkBtn}
              >
                <Text style={[styles.secondaryLinkText, isKioskPortrait && styles.secondaryLinkTextKiosk]}>
                  Enter Manually Without Face Scan
                </Text>
              </TouchableOpacity>
            </View>
          </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* RA 10173 Full Privacy Policy Modal */}
      <Modal
        visible={showPrivacyModal}
        transparent={true}
        animationType="fade"
        onRequestClose={function () {
          setShowPrivacyModal(false);
        }}
      >
        <View style={styles.modalOverlay} onTouchStart={notifyInteraction}>
          <View style={[styles.privacyModalCard, isKioskPortrait && styles.modalCardKiosk]}>
            <Text style={[styles.privacyModalTitle, isKioskPortrait && styles.modalTitleKiosk]}>
              Data Privacy & Biometric Notice (RA 10173)
            </Text>
            <ScrollView style={styles.privacyScroll} showsVerticalScrollIndicator={false}>
              <Text style={[styles.privacyBodyText, isKioskPortrait && styles.privacyBodyTextKiosk]}>
                1. Personal Information Collected: When you use Face Scan Drop-Off, this kiosk captures a mathematical facial recognition vector (numeric template) together with your Philippine mobile number. No camera video recording or raw photograph is uploaded to the cloud.
              </Text>
              <Text style={[styles.privacyBodyText, isKioskPortrait && styles.privacyBodyTextKiosk]}>
                2. Specific Purpose: Your facial template is used strictly to verify your identity when collecting clean laundry from the compartment and to prevent unauthorized pickup.
              </Text>
              <Text style={[styles.privacyBodyText, isKioskPortrait && styles.privacyBodyTextKiosk]}>
                3. Retention & Automatic Erasure: Biometric vectors are temporary and are permanently erased from the database immediately once your paid pickup locker door unlocks (or upon order rollback).
              </Text>
              <Text style={[styles.privacyBodyText, isKioskPortrait && styles.privacyBodyTextKiosk]}>
                4. Your Rights & Voluntary Choice: Biometric scanning is completely optional. If you decline, your temporary scan is discarded immediately and you may enter contact details manually instead. For data inquiries or deletion requests, contact support at {activeSupportHotline}.
              </Text>
            </ScrollView>
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={function () {
                setBiometricConsentAccepted(true);
                setShowPrivacyModal(false);
                notifyInteraction();
              }}
              style={[styles.primaryBtn, isKioskPortrait && styles.primaryBtnKiosk]}
            >
              <Text style={[styles.primaryBtnText, isKioskPortrait && styles.primaryBtnTextKiosk]}>
                Agree & Continue
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  pageContainer: {
    flex: 1,
    backgroundColor: COLORS.white,
    paddingHorizontal: 20,
    paddingVertical: 16,
    justifyContent: 'space-between',
  },
  pageContainerKiosk: {
    paddingHorizontal: 32,
    paddingVertical: 24,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate200,
    gap: 12,
  },
  topBarKiosk: {
    paddingBottom: 18,
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 46,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: COLORS.slate100,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 8,
  },
  backBtnKiosk: {
    minHeight: 54,
    paddingHorizontal: 20,
  },
  backBtnArrow: {
    fontSize: 17,
    fontWeight: '800',
    color: COLORS.slate800,
    marginRight: 6,
  },
  backBtnArrowKiosk: {
    fontSize: 22,
  },
  backBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.slate800,
  },
  backBtnTextKiosk: {
    fontSize: 18,
  },
  topTitleGroup: {
    flex: 1,
    alignItems: 'center',
  },
  pageTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 22,
    fontWeight: '900',
    color: COLORS.slate900,
    letterSpacing: -0.4,
  },
  pageTitleKiosk: {
    fontSize: 30,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: COLORS.slate100,
    borderWidth: 1,
    borderColor: COLORS.slate200,
  },
  statusPillKiosk: {
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  statusDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: '#f59e0b',
  },
  statusDotReady: {
    backgroundColor: '#10b981',
  },
  statusPillText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  statusPillTextKiosk: {
    fontSize: 15,
  },
  cameraSection: {
    flex: 1,
    marginVertical: 18,
    gap: 14,
  },
  cameraViewport: {
    flex: 1,
    width: '100%',
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: COLORS.slate900,
    position: 'relative',
    borderWidth: 2,
    borderColor: COLORS.slate200,
  },
  guideOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 20,
  },
  faceGuideFrame: {
    width: 230,
    height: 270,
    borderRadius: 120,
    borderWidth: 3,
    borderStyle: 'dashed',
    borderColor: 'rgba(255, 255, 255, 0.72)',
  },
  faceGuideFrameKiosk: {
    width: 330,
    height: 390,
    borderRadius: 170,
    borderWidth: 4,
  },
  centerPromptCard: {
    paddingHorizontal: 24,
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    maxWidth: '92%',
    borderWidth: 2,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 12,
    elevation: 6,
  },
  centerPromptCardKiosk: {
    paddingHorizontal: 34,
    paddingVertical: 22,
    borderRadius: 18,
  },
  centerPromptNeutral: {
    backgroundColor: 'rgba(15, 23, 42, 0.76)',
    borderColor: 'rgba(255, 255, 255, 0.35)',
  },
  centerPromptAlign: {
    backgroundColor: 'rgba(180, 83, 9, 0.88)',
    borderColor: '#fde68a',
  },
  centerPromptBlink: {
    backgroundColor: 'rgba(234, 88, 12, 0.94)',
    borderColor: '#ffffff',
  },
  centerPromptCapturing: {
    backgroundColor: 'rgba(5, 150, 105, 0.92)',
    borderColor: '#d1fae5',
  },
  promptSpinner: {
    marginBottom: 8,
  },
  centerPromptTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 22,
    fontWeight: '900',
    color: COLORS.white,
    textAlign: 'center',
    letterSpacing: 0.4,
  },
  centerPromptTitleKiosk: {
    fontSize: 32,
  },
  centerPromptHelper: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '600',
    color: 'rgba(255, 255, 255, 0.92)',
    textAlign: 'center',
    marginTop: 4,
  },
  centerPromptHelperKiosk: {
    fontSize: 18,
    marginTop: 6,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    backgroundColor: '#fef2f2',
    borderWidth: 1.5,
    borderColor: '#fecaca',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  errorBannerKiosk: {
    paddingHorizontal: 22,
    paddingVertical: 16,
  },
  errorBannerText: {
    flex: 1,
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '700',
    color: '#b91c1c',
  },
  errorBannerTextKiosk: {
    fontSize: 17,
  },
  retryBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: COLORS.orange,
  },
  retryBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.white,
  },
  footerBar: {
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: COLORS.slate200,
    gap: 12,
  },
  footerBarKiosk: {
    paddingTop: 18,
    gap: 14,
  },
  footerHint: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.slate500,
    textAlign: 'center',
  },
  footerHintKiosk: {
    fontSize: 17,
  },
  manualFallbackBtn: {
    minHeight: 54,
    borderRadius: 10,
    backgroundColor: COLORS.slate100,
    borderWidth: 1.5,
    borderColor: COLORS.slate300,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
  },
  manualFallbackBtnKiosk: {
    minHeight: 66,
    borderRadius: 12,
  },
  manualFallbackText: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.slate800,
  },
  manualFallbackTextKiosk: {
    fontSize: 19,
  },
  webDevSimulateBtn: {
    minHeight: 46,
    borderRadius: 8,
    backgroundColor: COLORS.orange,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  webDevSimulateBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.white,
  },
  unavailableBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 14,
  },
  unavailableTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 24,
    fontWeight: '900',
    color: COLORS.slate900,
    textAlign: 'center',
  },
  unavailableTitleKiosk: {
    fontSize: 32,
  },
  unavailableSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    color: COLORS.slate600,
    textAlign: 'center',
    maxWidth: 460,
    lineHeight: 22,
    marginBottom: 8,
  },
  unavailableSubKiosk: {
    fontSize: 19,
    lineHeight: 28,
  },

  // -------------------------------------------------------------
  // POST-SCAN CONTACT NUMBER + RA 10173 PRIVACY MODAL
  // -------------------------------------------------------------
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalScrollWrap: {
    width: '100%',
  },
  modalScrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 12,
  },
  modalCard: {
    width: '100%',
    maxWidth: 520,
    backgroundColor: COLORS.white,
    borderRadius: 14,
    padding: 24,
    borderWidth: 1,
    borderColor: COLORS.slate200,
  },
  modalCardKiosk: {
    maxWidth: 620,
    padding: 32,
    borderRadius: 18,
  },
  modalHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  verifiedBadge: {
    backgroundColor: COLORS.emeraldSubtle,
    borderWidth: 1,
    borderColor: COLORS.emeraldBorder,
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  verifiedBadgeText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.emeraldDark,
  },
  verifiedBadgeTextKiosk: {
    fontSize: 15,
  },
  modalCloseBtn: {
    width: 40,
    height: 40,
    borderRadius: 8,
    backgroundColor: COLORS.slate100,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalCloseText: {
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  modalTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 23,
    fontWeight: '900',
    color: COLORS.slate900,
    marginBottom: 6,
  },
  modalTitleKiosk: {
    fontSize: 30,
  },
  modalSubtitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    color: COLORS.slate500,
    marginBottom: 18,
  },
  modalSubtitleKiosk: {
    fontSize: 18,
    marginBottom: 22,
  },
  inputLabel: {
    fontFamily: FONT_FAMILY,
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.slate600,
    letterSpacing: 0.5,
    marginBottom: 8,
  },
  inputLabelKiosk: {
    fontSize: 14,
  },
  phoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 56,
    borderWidth: 1.5,
    borderColor: COLORS.slate300,
    borderRadius: 8,
    backgroundColor: COLORS.slate50,
    overflow: 'hidden',
    marginBottom: 8,
  },
  phoneRowKiosk: {
    height: 68,
    borderRadius: 10,
  },
  phoneRowWarning: {
    borderColor: '#ef4444',
    backgroundColor: '#fef2f2',
  },
  countryPrefixBox: {
    height: '100%',
    paddingHorizontal: 16,
    backgroundColor: COLORS.slate100,
    borderRightWidth: 1,
    borderRightColor: COLORS.slate200,
    justifyContent: 'center',
    alignItems: 'center',
  },
  countryPrefix: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  countryPrefixKiosk: {
    fontSize: 19,
  },
  phoneInput: {
    flex: 1,
    height: '100%',
    paddingHorizontal: 16,
    fontFamily: FONT_FAMILY,
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.slate900,
  },
  phoneInputKiosk: {
    fontSize: 24,
  },
  hintText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    color: COLORS.slate500,
    marginBottom: 14,
  },
  hintTextKiosk: {
    fontSize: 15,
    marginBottom: 18,
  },
  modalErrorBox: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 8,
    padding: 12,
    marginBottom: 14,
  },
  modalErrorText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '700',
    color: '#b91c1c',
  },
  consentBox: {
    backgroundColor: COLORS.slate50,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 10,
    padding: 12,
    marginBottom: 16,
  },
  consentBoxKiosk: {
    padding: 16,
    marginBottom: 20,
  },
  consentCheckRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  checkboxBox: {
    width: 24,
    height: 24,
    borderRadius: 5,
    borderWidth: 2,
    borderColor: COLORS.slate400,
    backgroundColor: COLORS.white,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  checkboxBoxKiosk: {
    width: 28,
    height: 28,
    borderRadius: 6,
  },
  checkboxBoxChecked: {
    backgroundColor: COLORS.orange,
    borderColor: COLORS.orange,
  },
  checkboxTick: {
    color: COLORS.white,
    fontSize: 15,
    fontWeight: '900',
  },
  consentText: {
    flex: 1,
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    lineHeight: 18,
    color: COLORS.slate700,
  },
  consentTextKiosk: {
    fontSize: 15,
    lineHeight: 22,
  },
  privacyLinkBtn: {
    marginTop: 8,
    alignSelf: 'flex-start',
    paddingLeft: 36,
  },
  privacyLinkText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.orange,
    textDecorationLine: 'underline',
  },
  privacyLinkTextKiosk: {
    fontSize: 16,
  },
  primaryBtn: {
    minHeight: 54,
    borderRadius: 8,
    backgroundColor: COLORS.orange,
    borderWidth: 1,
    borderColor: COLORS.orangeHover,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  primaryBtnKiosk: {
    minHeight: 66,
    borderRadius: 10,
  },
  primaryBtnDisabled: {
    backgroundColor: COLORS.slate400,
    borderColor: COLORS.slate400,
    opacity: 0.75,
  },
  primaryBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '900',
    color: COLORS.white,
  },
  primaryBtnTextKiosk: {
    fontSize: 20,
  },
  modalSecondaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    marginTop: 14,
    flexWrap: 'wrap',
  },
  secondaryDivider: {
    color: COLORS.slate300,
    fontSize: 14,
  },
  secondaryLinkBtn: {
    paddingVertical: 8,
    paddingHorizontal: 6,
  },
  secondaryLinkText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.slate600,
  },
  secondaryLinkTextKiosk: {
    fontSize: 16,
  },
  privacyModalCard: {
    width: '100%',
    maxWidth: 520,
    backgroundColor: COLORS.white,
    borderRadius: 14,
    padding: 24,
    borderWidth: 1,
    borderColor: COLORS.slate200,
  },
  privacyModalTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 19,
    fontWeight: '900',
    color: COLORS.slate900,
    marginBottom: 12,
  },
  privacyScroll: {
    maxHeight: 340,
    marginBottom: 16,
  },
  privacyBodyText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    lineHeight: 20,
    color: COLORS.slate700,
    marginBottom: 12,
  },
  privacyBodyTextKiosk: {
    fontSize: 16,
    lineHeight: 24,
  },
});
