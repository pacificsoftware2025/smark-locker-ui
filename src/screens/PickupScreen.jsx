import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import { COLORS, FONTS } from '../theme';
import { verifyPickupPin, verifyPickupFace } from '../services/api';
import {
  FaceScanCameraPreview,
  getFaceCameraStatus,
  captureFaceEmbedding,
  cancelFaceScan,
  subscribeFaceScanStatus,
  isNativeFaceScanSupported,
} from '../native/FaceScanBridge';

// ==============================================================================
// REACT NATIVE COMPONENT: PickupScreen
// Step 3A: Defaults to full-page automatic Face Scan recognition when native
// hardware is supported (no tap needed — detects a face and prompts "Please blink once").
// Falls back cleanly to 6-digit SMS Claim PIN if customer taps "Use PIN Instead".
// ==============================================================================
export function PickupScreen(props) {
  const onCancel = props.onCancel;
  const onUnlockSuccess = props.onUnlockSuccess;
  const onUserInteraction = props.onUserInteraction;
  const paymentCancelKey = props.paymentCancelKey || 0;
  const stationId = props.stationId || '';

  const faceScanSupported = isNativeFaceScanSupported();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const isKioskPortrait = screenWidth >= 540 && screenHeight >= 800;

  const [pickupMode, setPickupMode] = useState(faceScanSupported ? 'face' : 'pin'); // 'face' | 'pin'

  // 6-digit claim PIN code state
  const [pin, setPin] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  // Full-page auto face scan state
  const [cameraReady, setCameraReady] = useState(false);
  const [scanStatus, setScanStatus] = useState('INITIALIZING');
  const [scanPrompt, setScanPrompt] = useState('Initializing camera...');
  const [isMatchingServer, setIsMatchingServer] = useState(false);
  const [scanError, setScanError] = useState('');
  const [scanAttemptKey, setScanAttemptKey] = useState(0);

  const isAutoScanningRef = useRef(false);
  // Keep latest onUserInteraction callback in a ref (like a mutable pointer in Vanilla JS)
  // so subscribeFaceScanStatus does not unsubscribe/resubscribe every time KioskView re-renders.
  const onUserInteractionRef = useRef(onUserInteraction);
  onUserInteractionRef.current = onUserInteraction;
  // Track the last paymentCancelKey handled by this mounted PickupScreen instance so a non-zero
  // value left over from a previous customer never forces future pickups into PIN mode on mount.
  const lastHandledCancelKeyRef = useRef(paymentCancelKey);

  // Poll camera readiness whenever Face Scan mode is active
  useEffect(function () {
    if (!faceScanSupported || pickupMode !== 'face') {
      setCameraReady(false);
      return undefined;
    }

    let mounted = true;
    async function pollCam() {
      try {
        const st = await getFaceCameraStatus();
        if (mounted && st) {
          setCameraReady(Boolean(st.ready));
        }
      } catch (err) {
        // Ignore transient bridge errors while TextureView opens
      }
    }
    pollCam();
    const timer = setInterval(pollCam, 500);
    return function () {
      mounted = false;
      clearInterval(timer);
    };
  }, [faceScanSupported, pickupMode]);

  // Listen to live native detection prompts ('NO_FACE', 'ALIGN_FACE', 'PLEASE_BLINK', etc.)
  useEffect(function () {
    if (!faceScanSupported || pickupMode !== 'face') {
      return undefined;
    }

    const unsubscribe = subscribeFaceScanStatus(function (event) {
      if (isMatchingServer) return;
      const nextStatus = (event && event.status) || 'NO_FACE';
      // Keep the 60s kiosk idle timer alive whenever a customer's face is actively in view
      // (similar to calling resetIdleTimer() on mousemove/input in Vanilla JS).
      if (nextStatus !== 'NO_FACE' && onUserInteractionRef.current) {
        onUserInteractionRef.current();
      }
      setScanStatus(nextStatus);
      setScanPrompt((event && event.message) || 'Position your face in the frame');
    });

    return function () {
      unsubscribe();
    };
  }, [faceScanSupported, pickupMode, isMatchingServer]);

  // When the customer taps "Cancel / Enter Different PIN" (or the QR payment modal auto-closes),
  // KioskView increments paymentCancelKey. Only react when paymentCancelKey actually changes
  // while this screen is mounted, then reset Face Scan state and switch cleanly to PIN mode.
  useEffect(function () {
    if (paymentCancelKey === lastHandledCancelKeyRef.current) {
      return;
    }
    lastHandledCancelKeyRef.current = paymentCancelKey;
    cancelFaceScan();
    isAutoScanningRef.current = false;
    setIsMatchingServer(false);
    setScanStatus('NO_FACE');
    setScanPrompt('Position your face in the frame');
    setScanError('');
    setPin('');
    setErrorMessage('');
    setPickupMode('pin');
  }, [paymentCancelKey]);

  // Automatically start face recognition as soon as the camera opens (no Scan button required).
  // Pauses if the server returns "no matching order" so it does not spam API requests in a loop.
  useEffect(function () {
    if (!faceScanSupported || pickupMode !== 'face' || !cameraReady || scanError !== '') {
      return undefined;
    }

    let isCancelled = false;

    async function runAutoPickupScan() {
      if (isAutoScanningRef.current) return;
      isAutoScanningRef.current = true;
      setScanStatus('NO_FACE');
      setScanPrompt('Position your face in the frame');

      try {
        const res = await captureFaceEmbedding();
        if (isCancelled) return;

        if (res && res.isWebPreview === true) {
          setScanError(
            'Web Dev Preview: Face Scan UI verified. Real face matching runs only on the Android kiosk APK — tap Use Claim PIN Instead to test pickup on web.'
          );
          return;
        }

        if (!res || !Array.isArray(res.embedding) || res.embedding.length < 32) {
          setScanError('Could not capture a clear face. Please tap Scan Again.');
          return;
        }

        setIsMatchingServer(true);
        setScanStatus('MATCHING');
        setScanPrompt('Verifying your order...');
        if (onUserInteractionRef.current) {
          onUserInteractionRef.current();
        }

        const response = await verifyPickupFace(stationId, res.embedding);
        if (isCancelled) return;

        if (response && response.success) {
          onUnlockSuccess(buildPickupSuccessPayload(response));
        } else {
          setScanError(
            (response && response.message) ||
              'Face did not match any order ready for pickup. Tap Scan Again or use your Claim PIN.'
          );
        }
      } catch (err) {
        if (isCancelled) return;
        const msg = (err && err.message) ? String(err.message) : '';
        if (msg === 'SCAN_CANCELLED') {
          return;
        }
        setScanError(msg || 'Face scan failed. Please tap Scan Again or use your Claim PIN.');
      } finally {
        isAutoScanningRef.current = false;
        setIsMatchingServer(false);
      }
    }

    runAutoPickupScan();

    return function () {
      isCancelled = true;
      isAutoScanningRef.current = false;
      cancelFaceScan();
    };
  }, [faceScanSupported, pickupMode, cameraReady, scanError, scanAttemptKey, stationId]);

  function handleRetryFaceScan() {
    setScanError('');
    setScanAttemptKey(function (prev) {
      return prev + 1;
    });
  }

  function handleCancelPress() {
    cancelFaceScan();
    if (onCancel) {
      onCancel();
    }
  }

  function handleSwitchToPin() {
    cancelFaceScan();
    setErrorMessage('');
    setScanError('');
    setPickupMode('pin');
  }

  function handleSwitchToFace() {
    if (!faceScanSupported) {
      return;
    }
    setErrorMessage('');
    setScanError('');
    setPickupMode('face');
    setScanAttemptKey(function (prev) {
      return prev + 1;
    });
  }

  // Numpad key tap handler
  function handleKeyPress(digit) {
    if (pin.length < 6) {
      setPin(function (prev) {
        return prev + digit;
      });
      if (errorMessage) {
        setErrorMessage('');
      }
    }
  }

  function handleBackspace() {
    setPin(function (prev) {
      return prev.slice(0, -1);
    });
    if (errorMessage) {
      setErrorMessage('');
    }
  }

  function handleClear() {
    setPin('');
    if (errorMessage) {
      setErrorMessage('');
    }
  }

  function buildPickupSuccessPayload(response) {
    return {
      orderId: response.orderId,
      assignedBox: response.assignedBox,
      customerName: response.customerName,
      serviceTier: response.serviceTier,
      weightKg: response.weightKg,
      amount: response.amount,
      serviceUnitPrice: response.serviceUnitPrice,
      serviceMaxKg: response.serviceMaxKg,
      billableLoads: response.billableLoads,
      serviceCharge: response.serviceCharge,
      isPaid: response.isPaid,
      epaymentEnabled: response.epaymentEnabled,
      paymentProvider: response.paymentProvider,
      gatewayMode: response.gatewayMode,
      merchantOrderNo: response.merchantOrderNo,
      qrCode: response.qrCode,
      qrCodeUrl: response.qrCodeUrl,
      deepLink: response.deepLink,
      expiresAt: response.expiresAt,
      expiresInSeconds: response.expiresInSeconds,
      paymentError: response.paymentError,
    };
  }

  // Verifies the entered PIN with the backend API
  async function handleVerifyAndUnlock() {
    if (pin.length < 4) {
      setErrorMessage('Please enter your complete claim PIN code.');
      return;
    }

    setIsVerifying(true);
    setErrorMessage('');

    try {
      const response = await verifyPickupPin(pin, stationId);
      setIsVerifying(false);

      if (response.success) {
        onUnlockSuccess(buildPickupSuccessPayload(response));
      } else {
        setErrorMessage(response.message || 'Invalid claim PIN. Please verify and try again.');
      }
    } catch (err) {
      setIsVerifying(false);
      setErrorMessage('Communication error. Please try again.');
    }
  }

  function getPickupPromptMeta() {
    if (!cameraReady) {
      return {
        badgeStyle: styles.centerPromptNeutral,
        title: 'INITIALIZING CAMERA...',
        helper: 'Please wait a moment',
        guideColor: 'rgba(255, 255, 255, 0.55)',
      };
    }
    if (isMatchingServer || scanStatus === 'MATCHING') {
      return {
        badgeStyle: styles.centerPromptCapturing,
        title: 'VERIFYING YOUR ORDER...',
        helper: 'Checking ready compartments',
        guideColor: '#10b981',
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
    if (scanStatus === 'BLINK_DETECTED' || scanStatus === 'CAPTURING' || scanStatus === 'SUCCESS') {
      return {
        badgeStyle: styles.centerPromptCapturing,
        title: 'HOLD STILL — CAPTURING...',
        helper: 'Matching your face now',
        guideColor: '#34d399',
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

  const promptMeta = getPickupPromptMeta();
  const isFaceMode = faceScanSupported && pickupMode === 'face';

  return (
    <View style={[styles.container, isKioskPortrait && styles.containerKiosk]}>
      {/* ------------------------------------------------------------- */}
      {/* HEADER: Back Button + Screen Title + Camera Status Pill       */}
      {/* ------------------------------------------------------------- */}
      <View style={[styles.header, isKioskPortrait && styles.headerKiosk]}>
        <TouchableOpacity
          activeOpacity={0.8}
          onPress={handleCancelPress}
          disabled={isVerifying || isMatchingServer}
          style={[styles.backBtn, isKioskPortrait && styles.backBtnKiosk]}
        >
          <Text style={[styles.backBtnArrow, isKioskPortrait && styles.backBtnArrowKiosk]}>←</Text>
          <Text style={[styles.backBtnText, isKioskPortrait && styles.backBtnTextKiosk]}>Home</Text>
        </TouchableOpacity>

        {isFaceMode && (
          <>
            <Text style={[styles.headerTitle, isKioskPortrait && styles.headerTitleKiosk]}>
              Face Scan Pickup
            </Text>
            <View style={[styles.statusPill, isKioskPortrait && styles.statusPillKiosk]}>
              <View style={[styles.statusDot, cameraReady && styles.statusDotReady]} />
              <Text style={[styles.statusPillText, isKioskPortrait && styles.statusPillTextKiosk]}>
                {cameraReady ? 'Camera Live' : 'Starting...'}
              </Text>
            </View>
          </>
        )}
      </View>

      {/* ------------------------------------------------------------- */}
      {/* FULL-PAGE FACE SCAN PICKUP OR PIN ENTRY & TOUCH NUMPAD        */}
      {/* ------------------------------------------------------------- */}
      {isFaceMode ? (
        <View style={styles.faceBody}>
          <View style={styles.cameraViewport}>
            <FaceScanCameraPreview />

            <View pointerEvents="none" style={styles.guideOverlay}>
              <View
                style={[
                  styles.faceGuideFrame,
                  isKioskPortrait && styles.faceGuideFrameKiosk,
                  { borderColor: promptMeta.guideColor },
                ]}
              />

              {scanError === '' && (
                <View style={[styles.centerPromptCard, promptMeta.badgeStyle, isKioskPortrait && styles.centerPromptCardKiosk]}>
                  {(!cameraReady || isMatchingServer || scanStatus === 'BLINK_DETECTED' || scanStatus === 'CAPTURING') && (
                    <ActivityIndicator color={COLORS.white} size="small" style={styles.promptSpinner} />
                  )}
                  <Text style={[styles.centerPromptTitle, isKioskPortrait && styles.centerPromptTitleKiosk]}>
                    {promptMeta.title}
                  </Text>
                  <Text style={[styles.centerPromptHelper, isKioskPortrait && styles.centerPromptHelperKiosk]}>
                    {promptMeta.helper}
                  </Text>
                </View>
              )}
            </View>
          </View>

          {scanError !== '' && (
            <View style={[styles.faceErrorBanner, isKioskPortrait && styles.faceErrorBannerKiosk]}>
              <Text style={[styles.faceErrorText, isKioskPortrait && styles.faceErrorTextKiosk]}>
                {scanError}
              </Text>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={handleRetryFaceScan}
                style={[styles.retryBtn, isKioskPortrait && styles.retryBtnKiosk]}
              >
                <Text style={[styles.retryBtnText, isKioskPortrait && styles.retryBtnTextKiosk]}>
                  Scan Again
                </Text>
              </TouchableOpacity>
            </View>
          )}
        </View>
      ) : (
        <ScrollView
          style={styles.bodyScroll}
          contentContainerStyle={styles.body}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.titleGroup}>
            <Text style={[styles.mainTitle, isKioskPortrait && styles.mainTitleKiosk]}>
              Enter Claim PIN
            </Text>
            <Text style={[styles.subTitle, isKioskPortrait && styles.subTitleKiosk]}>
              Enter the 4 to 6-digit security PIN sent to your phone via SMS.
            </Text>
          </View>

          {/* Validation Error Banner */}
          {errorMessage !== '' && (
            <View style={styles.alertBox}>
              <View style={styles.alertDot} />
              <Text style={styles.alertText}>{errorMessage}</Text>
            </View>
          )}

          {/* 6 Digit Display Boxes (masked to prevent shoulder-surfing at the kiosk) */}
          <View style={styles.pinBoxesRow}>
            {[0, 1, 2, 3, 4, 5].map(function (index) {
              const digit = pin[index];
              const isFilled = digit !== undefined;
              return (
                <View
                  key={index}
                  style={[
                    styles.pinDigitBox,
                    isKioskPortrait && styles.pinDigitBoxKiosk,
                    isFilled && styles.pinDigitBoxFilled,
                  ]}
                >
                  <Text style={[styles.pinDigitText, isKioskPortrait && styles.pinDigitTextKiosk]}>
                    {isFilled ? '●' : ''}
                  </Text>
                </View>
              );
            })}
          </View>

          {/* Tactile Onscreen Kiosk Numpad (3x4 Grid) */}
          <View style={[styles.numpadGrid, isKioskPortrait && styles.numpadGridKiosk]}>
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(function (digit) {
              return (
                <TouchableOpacity
                  key={digit}
                  activeOpacity={0.7}
                  onPress={function () { handleKeyPress(digit); }}
                  disabled={isVerifying}
                  style={[styles.numpadKey, isKioskPortrait && styles.numpadKeyKiosk]}
                >
                  <Text style={[styles.numpadDigit, isKioskPortrait && styles.numpadDigitKiosk]}>
                    {digit}
                  </Text>
                </TouchableOpacity>
              );
            })}

            <TouchableOpacity
              activeOpacity={0.7}
              onPress={handleClear}
              disabled={isVerifying}
              style={[styles.numpadKey, isKioskPortrait && styles.numpadKeyKiosk, styles.numpadKeyAction]}
            >
              <Text style={[styles.actionClearText, isKioskPortrait && styles.actionClearTextKiosk]}>
                CLEAR
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.7}
              onPress={function () { handleKeyPress('0'); }}
              disabled={isVerifying}
              style={[styles.numpadKey, isKioskPortrait && styles.numpadKeyKiosk]}
            >
              <Text style={[styles.numpadDigit, isKioskPortrait && styles.numpadDigitKiosk]}>0</Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.7}
              onPress={handleBackspace}
              disabled={isVerifying}
              style={[styles.numpadKey, isKioskPortrait && styles.numpadKeyKiosk, styles.numpadKeyAction]}
            >
              <Text style={[styles.actionBackspaceText, isKioskPortrait && styles.actionBackspaceTextKiosk]}>
                ⌫
              </Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      )}

      {/* ------------------------------------------------------------- */}
      {/* FOOTER CONTROLS                                               */}
      {/* ------------------------------------------------------------- */}
      <View style={[styles.footer, isKioskPortrait && styles.footerKiosk]}>
        {isFaceMode ? (
          <>
            <Text style={[styles.faceFooterHint, isKioskPortrait && styles.faceFooterHintKiosk]}>
              Automatic detection active — face the camera above and blink once to claim.
            </Text>
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={handleSwitchToPin}
              disabled={isMatchingServer}
              style={[styles.altModeBtn, isKioskPortrait && styles.altModeBtnKiosk]}
            >
              <Text style={[styles.altModeBtnText, isKioskPortrait && styles.altModeBtnTextKiosk]}>
                Use Claim PIN Instead
              </Text>
            </TouchableOpacity>
          </>
        ) : (
          <>
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={handleVerifyAndUnlock}
              disabled={pin.length < 4 || isVerifying}
              style={[
                styles.claimBtn,
                isKioskPortrait && styles.claimBtnKiosk,
                (pin.length < 4 || isVerifying) && styles.claimBtnDisabled,
              ]}
            >
              {isVerifying ? (
                <View style={styles.verifyingRow}>
                  <ActivityIndicator color={COLORS.white} size="small" />
                  <Text style={[styles.claimBtnText, isKioskPortrait && styles.claimBtnTextKiosk]}>
                    Verifying with Locker...
                  </Text>
                </View>
              ) : (
                <View style={styles.verifyingRow}>
                  <Text style={[styles.claimBtnText, isKioskPortrait && styles.claimBtnTextKiosk]}>
                    Unlock Locker Box
                  </Text>
                  <Text style={styles.claimBtnArrow}>→</Text>
                </View>
              )}
            </TouchableOpacity>

            {faceScanSupported && (
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={handleSwitchToFace}
                disabled={isVerifying}
                style={[styles.altModeBtn, isKioskPortrait && styles.altModeBtnKiosk]}
              >
                <Text style={[styles.altModeBtnText, isKioskPortrait && styles.altModeBtnTextKiosk]}>
                  Use Face Scan Instead
                </Text>
              </TouchableOpacity>
            )}
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.white,
    paddingHorizontal: 20,
    paddingVertical: 18,
    justifyContent: 'space-between',
  },
  containerKiosk: {
    paddingHorizontal: 32,
    paddingVertical: 24,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate200,
    gap: 12,
  },
  headerKiosk: {
    paddingBottom: 18,
  },
  headerTitle: {
    flex: 1,
    fontFamily: FONTS.family,
    fontSize: 22,
    fontWeight: '900',
    color: COLORS.slate900,
    textAlign: 'center',
    letterSpacing: -0.4,
  },
  headerTitleKiosk: {
    fontSize: 30,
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
    fontFamily: FONTS.family,
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.slate800,
  },
  backBtnTextKiosk: {
    fontSize: 18,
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
    fontFamily: FONTS.family,
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  statusPillTextKiosk: {
    fontSize: 15,
  },
  faceBody: {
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
    fontFamily: FONTS.family,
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
    fontFamily: FONTS.family,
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
  faceErrorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    backgroundColor: COLORS.orangeSubtle,
    borderWidth: 1.5,
    borderColor: COLORS.orangeBorder,
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  faceErrorBannerKiosk: {
    paddingHorizontal: 22,
    paddingVertical: 16,
  },
  faceErrorText: {
    flex: 1,
    fontFamily: FONTS.family,
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.orangeHover,
  },
  faceErrorTextKiosk: {
    fontSize: 17,
  },
  retryBtn: {
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 8,
    backgroundColor: COLORS.orange,
  },
  retryBtnKiosk: {
    paddingHorizontal: 24,
    paddingVertical: 14,
  },
  retryBtnText: {
    fontFamily: FONTS.family,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.white,
  },
  retryBtnTextKiosk: {
    fontSize: 17,
  },
  faceFooterHint: {
    fontFamily: FONTS.family,
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.slate500,
    textAlign: 'center',
  },
  faceFooterHintKiosk: {
    fontSize: 17,
  },
  bodyScroll: {
    flex: 1,
    width: '100%',
  },
  body: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 12,
    gap: 18,
  },
  titleGroup: {
    alignItems: 'center',
    gap: 6,
  },
  mainTitle: {
    fontFamily: FONTS.family,
    fontSize: 26,
    fontWeight: '900',
    color: COLORS.slate900,
    letterSpacing: -0.5,
  },
  mainTitleKiosk: {
    fontSize: 34,
  },
  subTitle: {
    fontFamily: FONTS.family,
    fontSize: 14,
    color: COLORS.slate600,
    textAlign: 'center',
    maxWidth: 420,
    lineHeight: 20,
  },
  subTitleKiosk: {
    fontSize: 18,
    lineHeight: 26,
  },
  alertBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.orangeSubtle,
    borderWidth: 1.5,
    borderColor: COLORS.orangeBorder,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    gap: 8,
    width: '100%',
    maxWidth: 420,
  },
  alertDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.orange,
  },
  alertText: {
    fontFamily: FONTS.family,
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.orangeHover,
  },
  pinBoxesRow: {
    flexDirection: 'row',
    gap: 10,
    marginVertical: 4,
  },
  pinDigitBox: {
    width: 48,
    height: 58,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: COLORS.slate200,
    backgroundColor: COLORS.slate50,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinDigitBoxKiosk: {
    width: 66,
    height: 78,
    borderRadius: 10,
  },
  pinDigitBoxFilled: {
    borderColor: COLORS.slate900,
    backgroundColor: COLORS.white,
  },
  pinDigitText: {
    fontFamily: FONTS.family,
    fontSize: 22,
    fontWeight: '900',
    color: COLORS.slate900,
  },
  pinDigitTextKiosk: {
    fontSize: 30,
  },
  numpadGrid: {
    width: '100%',
    maxWidth: 340,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    justifyContent: 'center',
  },
  numpadGridKiosk: {
    maxWidth: 460,
    gap: 14,
  },
  numpadKey: {
    width: '30%',
    minHeight: 60,
    borderRadius: 8,
    backgroundColor: COLORS.white,
    borderWidth: 1.5,
    borderColor: COLORS.slate200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  numpadKeyKiosk: {
    minHeight: 82,
    borderRadius: 12,
  },
  numpadDigit: {
    fontFamily: FONTS.family,
    fontSize: 24,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  numpadDigitKiosk: {
    fontSize: 32,
  },
  numpadKeyAction: {
    backgroundColor: COLORS.slate50,
  },
  actionClearText: {
    fontFamily: FONTS.family,
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.slate600,
    letterSpacing: 0.5,
  },
  actionClearTextKiosk: {
    fontSize: 17,
  },
  actionBackspaceText: {
    fontFamily: FONTS.family,
    fontSize: 22,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  actionBackspaceTextKiosk: {
    fontSize: 28,
  },
  footer: {
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: COLORS.slate200,
    gap: 12,
  },
  footerKiosk: {
    paddingTop: 18,
    gap: 14,
  },
  altModeBtn: {
    minHeight: 52,
    borderRadius: 10,
    backgroundColor: COLORS.slate100,
    borderWidth: 1.5,
    borderColor: COLORS.slate300,
    alignItems: 'center',
    justifyContent: 'center',
  },
  altModeBtnKiosk: {
    minHeight: 64,
    borderRadius: 12,
  },
  altModeBtnText: {
    fontFamily: FONTS.family,
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.slate800,
  },
  altModeBtnTextKiosk: {
    fontSize: 19,
  },
  claimBtn: {
    minHeight: 58,
    borderRadius: 10,
    backgroundColor: COLORS.orange,
    borderWidth: 1,
    borderColor: COLORS.orangeHover,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: COLORS.orange,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 3,
  },
  claimBtnKiosk: {
    minHeight: 70,
    borderRadius: 12,
  },
  claimBtnDisabled: {
    opacity: 0.45,
  },
  verifyingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  claimBtnArrow: {
    fontFamily: FONTS.family,
    fontSize: 20,
    fontWeight: '900',
    color: COLORS.white,
  },
  claimBtnText: {
    fontFamily: FONTS.family,
    fontSize: 16,
    fontWeight: '900',
    color: COLORS.white,
    letterSpacing: 0.3,
  },
  claimBtnTextKiosk: {
    fontSize: 21,
  },
});
