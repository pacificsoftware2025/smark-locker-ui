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
  Platform,
  useWindowDimensions,
} from 'react-native';
import { FONTS } from '../theme';

// ==============================================================================
// REACT NATIVE COMPONENT: IncomingPairingModal
// Industrial Kiosk Terminal Hardware Pairing Handshake Dialog:
// - Displays incoming remote binding request details from Super Admin
// - Requires the on-site technician to manually enter the 6-digit pairing code
//   shown in Super Admin (never displayed or auto-submitted on the kiosk)
// - Strictly zero emojis across all UI elements
// ==============================================================================
export function IncomingPairingModal(props) {
  const visible = Boolean(props.visible);
  const requestData = props.requestData || {};
  const onApprove = props.onApprove;
  const onDecline = props.onDecline;
  const onTimeout = props.onTimeout;
  const isApproving = Boolean(props.isApproving);
  const pairingError = props.pairingError || '';

  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const isKioskPortrait = screenWidth >= 540 && screenHeight >= 800;

  // useState acts like a local component variable that triggers a UI redraw when updated.
  const [secondsLeft, setSecondsLeft] = useState(60);
  const [enteredCode, setEnteredCode] = useState('');
  const [validationError, setValidationError] = useState('');

  // useRef acts like a persistent mutable box that keeps the latest callback without restarting the timer.
  const onTimeoutRef = useRef(onTimeout);
  const timeoutFiredRef = useRef(false);

  useEffect(function () {
    onTimeoutRef.current = onTimeout;
  }, [onTimeout]);

  // useEffect runs like window.addEventListener('load') / setup cleanup whenever visibility changes.
  useEffect(function () {
    if (!visible) {
      timeoutFiredRef.current = false;
      setEnteredCode('');
      setValidationError('');
      return undefined;
    }

    timeoutFiredRef.current = false;
    setEnteredCode('');
    setValidationError('');

    let initialSeconds = 60;
    if (requestData.pairingRequestedAt) {
      const elapsedSec = Math.floor((Date.now() - new Date(requestData.pairingRequestedAt).getTime()) / 1000);
      initialSeconds = Math.max(0, 60 - elapsedSec);
    }
    setSecondsLeft(initialSeconds);

    if (initialSeconds <= 0) {
      if (!timeoutFiredRef.current && onTimeoutRef.current) {
        timeoutFiredRef.current = true;
        onTimeoutRef.current();
      }
      return undefined;
    }

    // Track deadline via Date.now() outside setSecondsLeft so timer completion
    // invokes parent callback only once rather than inside a React state updater.
    const deadlineMs = Date.now() + initialSeconds * 1000;
    const timerId = setInterval(function () {
      const remaining = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining <= 0) {
        clearInterval(timerId);
        if (!timeoutFiredRef.current && onTimeoutRef.current) {
          timeoutFiredRef.current = true;
          onTimeoutRef.current();
        }
      }
    }, 1000);

    return function () {
      clearInterval(timerId);
    };
  }, [visible, requestData.stationId, requestData.pairingRequestedAt]);

  if (!visible) return null;

  const operatorName = requestData.operatorName || 'Operator';
  const operatorEmail = requestData.operatorEmail || '';
  const stationName = requestData.stationName || 'Laundry Depot Station';
  const address = requestData.address || 'Assigned Location';
  const stationId = requestData.stationId || 'SLL-12901';
  const totalDoors = Number(requestData.totalDoors || requestData.total_compartments || 4);

  function handleCodeChange(rawText) {
    const digitsOnly = String(rawText || '').replace(/\D/g, '').slice(0, 6);
    setEnteredCode(digitsOnly);
    if (validationError) {
      setValidationError('');
    }
  }

  function handleApprovePress() {
    if (isApproving) {
      return;
    }
    const cleanCode = enteredCode.trim();
    if (cleanCode.length !== 6) {
      setValidationError('Enter the 6-digit pairing code shown in Super Admin.');
      return;
    }
    setValidationError('');
    if (onApprove) {
      onApprove(cleanCode);
    }
  }

  const displayedError = validationError || pairingError;
  const isApproveDisabled = isApproving || enteredCode.trim().length !== 6;

  return (
    <Modal visible={visible} transparent={true} animationType="fade" onRequestClose={onDecline}>
      {/* Separate Android Dialog window: KeyboardAvoidingView keeps the 6-digit code input
          and Approve/Decline buttons visible above the soft keyboard. */}
      <KeyboardAvoidingView
        behavior={Platform.OS === 'web' ? undefined : 'padding'}
        style={{ flex: 1, width: '100%' }}
      >
        <View style={styles.overlay}>
          <ScrollView
            style={styles.modalScrollWrap}
            contentContainerStyle={styles.modalScrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
          <View style={[styles.card, isKioskPortrait && styles.cardKiosk]}>
            
            {/* TOP ACCENT HEADER */}
            <View style={[styles.header, isKioskPortrait && styles.headerKiosk]}>
              <View style={styles.topMetaRow}>
                <View style={[styles.badgeRow, isKioskPortrait && styles.badgeRowKiosk]}>
                  <View style={[styles.pulseDot, isKioskPortrait && styles.pulseDotKiosk]} />
                  <Text style={[styles.badgeText, isKioskPortrait && styles.badgeTextKiosk]}>
                    INCOMING PAIRING REQUEST
                  </Text>
                </View>
                <View style={[styles.timerBadge, isKioskPortrait && styles.timerBadgeKiosk]}>
                  <Text style={[styles.timerBadgeText, isKioskPortrait && styles.timerBadgeTextKiosk]}>
                    {secondsLeft}s
                  </Text>
                </View>
              </View>
              <Text style={[styles.title, isKioskPortrait && styles.titleKiosk]}>
                Hardware Station Binding
              </Text>
              <Text style={[styles.subtitle, isKioskPortrait && styles.subtitleKiosk]}>
                Verify the operator below and enter the 6-digit pairing code shown in Super Admin.
              </Text>
            </View>

            {/* OPERATOR & STATION PROFILE DETAILS */}
            <View style={[styles.detailsBlock, isKioskPortrait && styles.detailsBlockKiosk]}>
              <View style={styles.detailRow}>
                <Text style={[styles.detailLabel, isKioskPortrait && styles.detailLabelKiosk]}>
                  Requested By (Operator):
                </Text>
                <Text style={[styles.detailValuePrimary, isKioskPortrait && styles.detailValuePrimaryKiosk]}>
                  {operatorName}
                </Text>
              </View>

              {Boolean(operatorEmail) && (
                <View style={styles.detailRow}>
                  <Text style={[styles.detailLabel, isKioskPortrait && styles.detailLabelKiosk]}>
                    Operator Email:
                  </Text>
                  <Text style={[styles.detailValue, isKioskPortrait && styles.detailValueKiosk]}>
                    {operatorEmail}
                  </Text>
                </View>
              )}

              <View style={styles.detailRow}>
                <Text style={[styles.detailLabel, isKioskPortrait && styles.detailLabelKiosk]}>
                  Assigned Machine ID:
                </Text>
                <Text style={[styles.detailValue, isKioskPortrait && styles.detailValueKiosk]}>
                  {stationId}
                </Text>
              </View>

              <View style={styles.detailRow}>
                <Text style={[styles.detailLabel, isKioskPortrait && styles.detailLabelKiosk]}>
                  Station Display Name:
                </Text>
                <Text style={[styles.detailValue, isKioskPortrait && styles.detailValueKiosk]}>
                  {stationName}
                </Text>
              </View>

              <View style={styles.detailRow}>
                <Text style={[styles.detailLabel, isKioskPortrait && styles.detailLabelKiosk]}>
                  Location / Branch:
                </Text>
                <Text style={[styles.detailValue, isKioskPortrait && styles.detailValueKiosk]}>
                  {address}
                </Text>
              </View>

              <View style={styles.detailRow}>
                <Text style={[styles.detailLabel, isKioskPortrait && styles.detailLabelKiosk]}>
                  Capacity Configuration:
                </Text>
                <Text style={[styles.detailValue, isKioskPortrait && styles.detailValueKiosk]}>
                  {totalDoors} Compartment Doors
                </Text>
              </View>

              <View style={[styles.codeBox, isKioskPortrait && styles.codeBoxKiosk]}>
                <Text style={[styles.codeLabel, isKioskPortrait && styles.codeLabelKiosk]}>
                  Enter 6-Digit Super Admin Pairing Code
                </Text>
                <TextInput
                  style={[styles.codeInput, isKioskPortrait && styles.codeInputKiosk]}
                  value={enteredCode}
                  onChangeText={handleCodeChange}
                  placeholder="000000"
                  placeholderTextColor="#94a3b8"
                  keyboardType="number-pad"
                  maxLength={6}
                  editable={!isApproving}
                  autoFocus={true}
                />
              </View>
            </View>

            {displayedError !== '' && (
              <View style={[styles.errorBanner, isKioskPortrait && styles.errorBannerKiosk]}>
                <Text style={[styles.errorBannerText, isKioskPortrait && styles.errorBannerTextKiosk]}>
                  {displayedError}
                </Text>
              </View>
            )}

            {/* ACTION BUTTONS */}
            <View style={[styles.actionRow, isKioskPortrait && styles.actionRowKiosk]}>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={onDecline}
                style={[styles.declineBtn, isKioskPortrait && styles.declineBtnKiosk]}
                disabled={isApproving}
              >
                <Text style={[styles.declineBtnText, isKioskPortrait && styles.declineBtnTextKiosk]}>
                  Decline
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.85}
                onPress={handleApprovePress}
                style={[
                  styles.approveBtn,
                  isKioskPortrait && styles.approveBtnKiosk,
                  isApproveDisabled && styles.approveBtnDisabled,
                ]}
                disabled={isApproveDisabled}
              >
                <Text style={[styles.approveBtnText, isKioskPortrait && styles.approveBtnTextKiosk]}>
                  {isApproving ? 'Authorizing...' : 'Approve & Bind Station'}
                </Text>
              </TouchableOpacity>
            </View>

          </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 520,
    backgroundColor: '#ffffff',
    borderRadius: 8,
    padding: 28,
    gap: 18,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.25,
    shadowRadius: 24,
    elevation: 8,
  },
  header: {
    gap: 6,
  },
  topMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#fff7ed',
    borderWidth: 1,
    borderColor: '#fed7aa',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 4,
  },
  timerBadge: {
    backgroundColor: '#0f172a',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 4,
  },
  timerBadgeText: {
    fontFamily: FONTS.family,
    fontSize: 11,
    fontWeight: '800',
    color: '#ffffff',
  },
  pulseDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#ea580c',
  },
  badgeText: {
    fontFamily: FONTS.family,
    fontSize: 10.5,
    fontWeight: '900',
    color: '#ea580c',
    letterSpacing: 0.6,
  },
  title: {
    fontFamily: FONTS.family,
    fontSize: 22,
    fontWeight: '900',
    color: '#0f172a',
    letterSpacing: -0.4,
  },
  subtitle: {
    fontFamily: FONTS.family,
    fontSize: 13,
    color: '#64748b',
    lineHeight: 18,
  },
  detailsBlock: {
    backgroundColor: '#f8fafc',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 18,
    gap: 12,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  detailLabel: {
    fontFamily: FONTS.family,
    fontSize: 12,
    color: '#64748b',
    fontWeight: '600',
  },
  detailValue: {
    fontFamily: FONTS.family,
    fontSize: 12.5,
    color: '#1e293b',
    fontWeight: '800',
  },
  detailValuePrimary: {
    fontFamily: FONTS.family,
    fontSize: 14,
    color: '#ea580c',
    fontWeight: '900',
  },
  codeBox: {
    marginTop: 6,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    alignItems: 'center',
    gap: 8,
  },
  codeLabel: {
    fontFamily: FONTS.family,
    fontSize: 11,
    color: '#64748b',
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  codeInput: {
    width: '100%',
    maxWidth: 240,
    minHeight: 54,
    backgroundColor: '#ffffff',
    borderWidth: 1.5,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    textAlign: 'center',
    fontFamily: FONTS.family,
    fontSize: 24,
    fontWeight: '900',
    color: '#0f172a',
    letterSpacing: 6,
  },
  errorBanner: {
    backgroundColor: '#fef2f2',
    borderWidth: 1,
    borderColor: '#fecaca',
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  errorBannerText: {
    fontFamily: FONTS.family,
    fontSize: 12.5,
    fontWeight: '700',
    color: '#b91c1c',
    textAlign: 'center',
  },
  actionRow: {
    flexDirection: 'row',
    gap: 12,
  },
  declineBtn: {
    flex: 1,
    minHeight: 52,
    borderWidth: 1.5,
    borderColor: '#cbd5e1',
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ffffff',
  },
  declineBtnText: {
    fontFamily: FONTS.family,
    fontSize: 14,
    fontWeight: '800',
    color: '#475569',
  },
  approveBtn: {
    flex: 2,
    minHeight: 52,
    backgroundColor: '#ea580c',
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#ea580c',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 3,
  },
  approveBtnDisabled: {
    backgroundColor: '#cbd5e1',
    shadowOpacity: 0,
    elevation: 0,
  },
  approveBtnText: {
    fontFamily: FONTS.family,
    fontSize: 14,
    fontWeight: '900',
    color: '#ffffff',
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

  // Balanced Portrait Kiosk Tablet Scale
  cardKiosk: {
    maxWidth: 640,
    borderRadius: 16,
    padding: 34,
    gap: 22,
  },
  headerKiosk: {
    gap: 8,
  },
  badgeRowKiosk: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 6,
  },
  pulseDotKiosk: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  badgeTextKiosk: {
    fontSize: 14,
  },
  timerBadgeKiosk: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 6,
  },
  timerBadgeTextKiosk: {
    fontSize: 15,
  },
  titleKiosk: {
    fontSize: 30,
  },
  subtitleKiosk: {
    fontSize: 17,
    lineHeight: 24,
  },
  detailsBlockKiosk: {
    borderRadius: 10,
    padding: 22,
    gap: 14,
  },
  detailLabelKiosk: {
    fontSize: 15.5,
  },
  detailValueKiosk: {
    fontSize: 16.5,
  },
  detailValuePrimaryKiosk: {
    fontSize: 18,
  },
  codeBoxKiosk: {
    marginTop: 8,
    paddingTop: 16,
    gap: 12,
  },
  codeLabelKiosk: {
    fontSize: 14.5,
  },
  codeInputKiosk: {
    maxWidth: 320,
    minHeight: 68,
    borderRadius: 10,
    fontSize: 32,
    letterSpacing: 8,
  },
  errorBannerKiosk: {
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  errorBannerTextKiosk: {
    fontSize: 15,
  },
  actionRowKiosk: {
    gap: 14,
  },
  declineBtnKiosk: {
    minHeight: 64,
    borderRadius: 10,
  },
  declineBtnTextKiosk: {
    fontSize: 18,
  },
  approveBtnKiosk: {
    minHeight: 64,
    borderRadius: 10,
  },
  approveBtnTextKiosk: {
    fontSize: 18,
  },
});
