import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet, Modal } from 'react-native';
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
      <View style={styles.overlay}>
        <View style={styles.card}>
          
          {/* TOP ACCENT HEADER */}
          <View style={styles.header}>
            <View style={styles.topMetaRow}>
              <View style={styles.badgeRow}>
                <View style={styles.pulseDot} />
                <Text style={styles.badgeText}>INCOMING PAIRING REQUEST</Text>
              </View>
              <View style={styles.timerBadge}>
                <Text style={styles.timerBadgeText}>{secondsLeft}s</Text>
              </View>
            </View>
            <Text style={styles.title}>Hardware Station Binding</Text>
            <Text style={styles.subtitle}>
              Verify the operator below and enter the 6-digit pairing code shown in Super Admin.
            </Text>
          </View>

          {/* OPERATOR & STATION PROFILE DETAILS */}
          <View style={styles.detailsBlock}>
            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Requested By (Operator):</Text>
              <Text style={styles.detailValuePrimary}>{operatorName}</Text>
            </View>

            {Boolean(operatorEmail) && (
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Operator Email:</Text>
                <Text style={styles.detailValue}>{operatorEmail}</Text>
              </View>
            )}

            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Assigned Machine ID:</Text>
              <Text style={styles.detailValue}>{stationId}</Text>
            </View>

            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Station Display Name:</Text>
              <Text style={styles.detailValue}>{stationName}</Text>
            </View>

            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Location / Branch:</Text>
              <Text style={styles.detailValue}>{address}</Text>
            </View>

            <View style={styles.detailRow}>
              <Text style={styles.detailLabel}>Capacity Configuration:</Text>
              <Text style={styles.detailValue}>{totalDoors} Compartment Doors</Text>
            </View>

            <View style={styles.codeBox}>
              <Text style={styles.codeLabel}>Enter 6-Digit Super Admin Pairing Code</Text>
              <TextInput
                style={styles.codeInput}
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
            <View style={styles.errorBanner}>
              <Text style={styles.errorBannerText}>{displayedError}</Text>
            </View>
          )}

          {/* ACTION BUTTONS */}
          <View style={styles.actionRow}>
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={onDecline}
              style={styles.declineBtn}
              disabled={isApproving}
            >
              <Text style={styles.declineBtnText}>Decline</Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.85}
              onPress={handleApprovePress}
              style={[styles.approveBtn, isApproveDisabled && styles.approveBtnDisabled]}
              disabled={isApproveDisabled}
            >
              <Text style={styles.approveBtnText}>
                {isApproving ? 'Authorizing...' : 'Approve & Bind Station'}
              </Text>
            </TouchableOpacity>
          </View>

        </View>
      </View>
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
});
