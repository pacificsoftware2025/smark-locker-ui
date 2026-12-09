import React, { useState, useEffect } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  Platform,
} from 'react-native';
import {
  FaceScanCameraPreview,
  getFaceCameraStatus,
  switchFaceCamera,
  captureFaceEmbedding,
} from '../native/FaceScanBridge';
import { COLORS } from '../theme/colors';

const FONT_FAMILY = Platform.select({
  web: "'Plus Jakarta Sans', 'Inter', system-ui, -apple-system, sans-serif",
  default: 'sans-serif',
});

export function FaceScanModal(props) {
  const visible = props.visible;
  const stationId = props.stationId || 'STATION';
  const onComplete = props.onComplete; // ({ contactNumber, faceEmbedding, customerName })
  const onSwitchToManual = props.onSwitchToManual;
  const onClose = props.onClose;

  const [step, setStep] = useState('scan'); // 'scan' | 'contact'
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraLabel, setCameraLabel] = useState('Initializing camera...');
  const [isScanning, setIsScanning] = useState(false);
  const [scanError, setScanError] = useState('');
  const [capturedEmbedding, setCapturedEmbedding] = useState(null);
  const [contactNumber, setContactNumber] = useState('');
  const [contactError, setContactError] = useState('');

  useEffect(function () {
    if (!visible) return;
    setStep('scan');
    setIsScanning(false);
    setScanError('');
    setCapturedEmbedding(null);
    setContactNumber('');
    setContactError('');

    let mounted = true;
    async function pollCam() {
      try {
        const st = await getFaceCameraStatus();
        if (mounted && st) {
          setCameraReady(Boolean(st.ready));
          setCameraLabel(st.label || 'Camera');
        }
      } catch (err) {
        // ignore
      }
    }
    pollCam();
    const timer = setInterval(pollCam, 800);
    return function () {
      mounted = false;
      clearInterval(timer);
    };
  }, [visible]);

  async function handleScanFace() {
    if (isScanning) return;
    setScanError('');
    setIsScanning(true);

    try {
      const res = await captureFaceEmbedding();
      if (!res || !Array.isArray(res.embedding) || res.embedding.length < 32) {
        setScanError('Could not capture a clear face. Please look straight at the camera.');
        return;
      }
      setCapturedEmbedding(res.embedding);
      setStep('contact');
    } catch (err) {
      setScanError((err && err.message) || 'No face detected. Please center your face and try again.');
    } finally {
      setIsScanning(false);
    }
  }

  async function handleSwitchCam() {
    try {
      await switchFaceCamera();
      const st = await getFaceCameraStatus();
      if (st) {
        setCameraReady(Boolean(st.ready));
        setCameraLabel(st.label || 'Camera');
      }
    } catch (err) {
      // ignore
    }
  }

  function handlePhoneChange(txt) {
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
    const trimmedPhone = contactNumber.trim();
    if (trimmedPhone.length !== 10 || !trimmedPhone.startsWith('9')) {
      setContactError('Please enter a valid mobile number (10 digits starting with 9).');
      return;
    }

    const formattedE164Phone = '+63' + trimmedPhone;
    const fallbackName = 'Customer •' + trimmedPhone.slice(-4);
    if (onComplete) {
      onComplete({
        customerName: fallbackName,
        contactNumber: formattedE164Phone,
        rawPhone: trimmedPhone,
        faceEmbedding: capturedEmbedding,
      });
    }
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.overlay}>
        <View style={styles.card}>
          {/* Header */}
          <View style={styles.headerRow}>
            <View style={styles.stationPill}>
              <View style={styles.stationDot} />
              <Text style={styles.stationText}>{stationId}</Text>
            </View>
            <View style={styles.headerActions}>
              {step === 'scan' && (
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={handleSwitchCam}
                  style={styles.switchCamBtn}
                >
                  <Text style={styles.switchCamText}>Switch Cam</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={onClose}
                style={styles.closeBtn}
              >
                <Text style={styles.closeText}>✕</Text>
              </TouchableOpacity>
            </View>
          </View>

          {step === 'scan' ? (
            <>
              <Text style={styles.title}>Face Scan Check-In</Text>
              <Text style={styles.subtitle}>
                Center your face in the camera frame and tap Scan Face.
              </Text>

              <View style={styles.cameraBox}>
                <FaceScanCameraPreview />
                <View style={styles.cameraOverlayBadge}>
                  <Text style={styles.cameraOverlayText}>
                    {cameraReady ? 'Camera Ready' : cameraLabel}
                  </Text>
                </View>
              </View>

              {scanError !== '' && (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{scanError}</Text>
                </View>
              )}

              <TouchableOpacity
                activeOpacity={0.85}
                onPress={handleScanFace}
                disabled={isScanning || !cameraReady}
                style={[
                  styles.primaryBtn,
                  (isScanning || !cameraReady) && styles.primaryBtnDisabled,
                ]}
              >
                {isScanning ? (
                  <View style={styles.loadingRow}>
                    <ActivityIndicator color={COLORS.white} size="small" />
                    <Text style={styles.primaryBtnText}>Scanning Face...</Text>
                  </View>
                ) : (
                  <Text style={styles.primaryBtnText}>Scan Face</Text>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.75}
                onPress={onSwitchToManual}
                style={styles.secondaryLinkBtn}
              >
                <Text style={styles.secondaryLinkText}>
                  Prefer not to scan? Enter Contact Details Manually
                </Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <View style={styles.verifiedBadge}>
                <Text style={styles.verifiedBadgeText}>Face Scanned Successfully</Text>
              </View>

              <Text style={styles.title}>Enter Contact Number</Text>
              <Text style={styles.subtitle}>
                We will send your Claim PIN and updates to this number.
              </Text>

              <Text style={styles.inputLabel}>MOBILE NUMBER</Text>
              <View style={[styles.phoneRow, contactError !== '' && styles.phoneRowWarning]}>
                <View style={styles.countryPrefixBox}>
                  <Text style={styles.countryPrefix}>PH +63</Text>
                </View>
                <TextInput
                  value={contactNumber}
                  onChangeText={handlePhoneChange}
                  placeholder="9171234567"
                  placeholderTextColor={COLORS.slate400}
                  keyboardType="phone-pad"
                  maxLength={10}
                  style={styles.phoneInput}
                  autoFocus
                />
              </View>
              {contactError === '' && (
                <Text style={styles.hintText}>
                  Enter 10 digits starting with 9 (e.g. 917 123 4567).
                </Text>
              )}

              {contactError !== '' && (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{contactError}</Text>
                </View>
              )}

              <TouchableOpacity
                activeOpacity={0.85}
                onPress={handleConfirmContact}
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryBtnText}>Continue to Laundry Preferences →</Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.75}
                onPress={function () {
                  setStep('scan');
                  setCapturedEmbedding(null);
                  setScanError('');
                }}
                style={styles.secondaryLinkBtn}
              >
                <Text style={styles.secondaryLinkText}>Rescan Face</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.76)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  card: {
    width: '100%',
    maxWidth: 480,
    backgroundColor: COLORS.white,
    borderRadius: 10,
    padding: 22,
    borderWidth: 1,
    borderColor: COLORS.slate200,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stationPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.emeraldSubtle,
    borderWidth: 1,
    borderColor: COLORS.emeraldBorder,
    borderRadius: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  stationDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: COLORS.emerald,
  },
  stationText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.emeraldDark,
  },
  switchCamBtn: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 6,
    backgroundColor: COLORS.slate100,
    borderWidth: 1,
    borderColor: COLORS.slate200,
  },
  switchCamText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.slate700,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 6,
    backgroundColor: COLORS.slate100,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: {
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  title: {
    fontFamily: FONT_FAMILY,
    fontSize: 21,
    fontWeight: '900',
    color: COLORS.slate900,
    marginBottom: 4,
  },
  subtitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    color: COLORS.slate500,
    marginBottom: 14,
  },
  cameraBox: {
    width: '100%',
    height: 280,
    borderRadius: 8,
    overflow: 'hidden',
    backgroundColor: COLORS.slate900,
    marginBottom: 14,
    position: 'relative',
  },
  cameraOverlayBadge: {
    position: 'absolute',
    bottom: 10,
    alignSelf: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 4,
  },
  cameraOverlayText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.white,
  },
  verifiedBadge: {
    alignSelf: 'flex-start',
    backgroundColor: COLORS.emeraldSubtle,
    borderWidth: 1,
    borderColor: COLORS.emeraldBorder,
    borderRadius: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginBottom: 10,
  },
  verifiedBadgeText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.emeraldDark,
  },
  inputLabel: {
    fontFamily: FONT_FAMILY,
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.slate600,
    letterSpacing: 0.4,
    marginBottom: 6,
  },
  phoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 52,
    borderWidth: 1,
    borderColor: COLORS.slate300,
    borderRadius: 6,
    backgroundColor: COLORS.slate50,
    overflow: 'hidden',
    marginBottom: 8,
  },
  phoneRowWarning: {
    borderColor: '#ef4444',
    backgroundColor: '#fef2f2',
  },
  countryPrefixBox: {
    height: '100%',
    paddingHorizontal: 14,
    backgroundColor: COLORS.slate100,
    borderRightWidth: 1,
    borderRightColor: COLORS.slate200,
    justifyContent: 'center',
    alignItems: 'center',
  },
  countryPrefix: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  phoneInput: {
    flex: 1,
    height: '100%',
    paddingHorizontal: 14,
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.slate900,
  },
  hintText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    color: COLORS.slate500,
    marginBottom: 14,
  },
  errorBox: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 6,
    padding: 10,
    marginBottom: 12,
  },
  errorText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '700',
    color: '#b91c1c',
  },
  primaryBtn: {
    minHeight: 52,
    borderRadius: 6,
    backgroundColor: COLORS.orange,
    borderWidth: 1,
    borderColor: COLORS.orangeHover,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnDisabled: {
    backgroundColor: COLORS.slate400,
    borderColor: COLORS.slate400,
    opacity: 0.85,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  primaryBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '900',
    color: COLORS.white,
  },
  secondaryLinkBtn: {
    marginTop: 12,
    paddingVertical: 8,
    alignItems: 'center',
  },
  secondaryLinkText: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.slate600,
  },
});
