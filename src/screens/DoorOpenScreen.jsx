import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Image,
} from 'react-native';
import { COLORS, FONTS } from '../theme';
import { ENV } from '../config/env';
import { isLockerBoxOpen } from '../native/LockerBridge';
import { QrCodeMatrix } from '../components/QrCodeMatrix';
import grabNGoLogo from '../assets/images/grabngo_logo.png';

// ==============================================================================
// REACT NATIVE COMPONENT: DoorOpenScreen (GEMINI.md Rules 1, 2, 3 & 4)
// Minimalist, user-friendly confirmation screen shown once the locker opens.
// For drop-off orders, once the door closes (via hardware sensor or button),
// transitions to the local "SCAN TO TRACK YOUR LAUNDRY" QR code screen.
// ==============================================================================

export function DoorOpenScreen(props) {
  const assignedBox = String(props.assignedBox || '03').padStart(2, '0');
  const orderId = props.orderId || '';
  const flowType = props.flowType || 'dropoff';
  const onFinish = props.onFinish;

  // useState stores the countdown seconds
  const [secondsRemaining, setSecondsRemaining] = useState(ENV.doorOpenTimeout);
  const [isFinishing, setIsFinishing] = useState(false);
  const showQrOnPage = flowType === 'dropoff' && Boolean(orderId);

  // Tracks whether the magnetic door sensor observed the door open before closing
  // (Prevents premature auto-advance when running on a phone/emulator without sensors)
  const hasObservedDoorOpenRef = useRef(false);

  const trackingUrl = orderId
    ? `${ENV.smartLockerWebUrl}/?track=${encodeURIComponent(orderId)}`
    : ENV.smartLockerWebUrl;

  // useEffect starts a 1-second timer when this screen appears and clears it on exit
  useEffect(function () {
    const timerId = setInterval(function () {
      setSecondsRemaining(function (prev) {
        if (prev <= 1) {
          clearInterval(timerId);
          if (onFinish) {
            onFinish();
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return function () {
      clearInterval(timerId);
    };
  }, [onFinish]);

  // Poll hardware magnetic door sensor during drop-off while waiting for door close
  useEffect(function () {
    if (flowType !== 'dropoff' || !orderId) {
      return undefined;
    }

    const boxNumber = parseInt(assignedBox, 10);
    if (isNaN(boxNumber) || boxNumber <= 0) {
      return undefined;
    }

    let isCancelled = false;
    const sensorTimer = setInterval(async function () {
      try {
        const isOpen = await isLockerBoxOpen(1, boxNumber);
        if (isCancelled) return;
        if (isOpen) {
          hasObservedDoorOpenRef.current = true;
        } else if (hasObservedDoorOpenRef.current) {
          if (onFinish) {
            onFinish();
          }
        }
      } catch (err) {
        // Ignore transient sensor read errors; manual CTA remains available
      }
    }, 1000);

    return function () {
      isCancelled = true;
      clearInterval(sensorTimer);
    };
  }, [flowType, orderId, assignedBox, onFinish]);

  // Acts like button.addEventListener('click', ...) in Vanilla JS
  function handleDoneClick() {
    if (isFinishing) {
      return;
    }
    setIsFinishing(true);
    if (onFinish) {
      onFinish();
    }
  }

  return (
    <View style={styles.container}>
      {/* 1. Minimal Header: Brand Logo & Calm Countdown Pill */}
      <View style={styles.topBar}>
        <Image
          source={grabNGoLogo}
          style={styles.brandLogo}
          resizeMode="contain"
        />

        <View style={styles.timerPill}>
          <Text style={styles.timerText}>Auto-close in {secondsRemaining}s</Text>
        </View>
      </View>

      {/* 2. Combined 1-Page Content: Door Open + Steps + Tracking QR */}
      <View style={styles.centerContent}>
        <View style={styles.doorHeroRow}>
          <View style={styles.doorBadge}>
            <Text style={styles.doorNumber}>{assignedBox}</Text>
          </View>
          <View style={styles.doorHeroText}>
            <Text style={styles.title}>Door #{assignedBox} is Open</Text>
            <Text style={styles.subtitle}>
              {flowType === 'pickup'
                ? 'Collect your laundry inside, then push the door shut.'
                : 'Place your laundry inside, scan the QR to track, and close the door.'}
            </Text>
          </View>
        </View>

        {/* Compact 2-Step Guide */}
        <View style={styles.stepsBox}>
          <View style={styles.stepRow}>
            <View style={styles.stepNum}>
              <Text style={styles.stepNumText}>1</Text>
            </View>
            <Text style={styles.stepText}>
              {flowType === 'pickup'
                ? 'Take your clean laundry bag from the compartment'
                : 'Place your laundry bag neatly inside'}
            </Text>
          </View>

          <View style={styles.divider} />

          <View style={styles.stepRow}>
            <View style={styles.stepNum}>
              <Text style={styles.stepNumText}>2</Text>
            </View>
            <Text style={styles.stepText}>Push the door firmly until it clicks shut</Text>
          </View>
        </View>

        {/* Combined Tracking QR Card for Drop-off */}
        {showQrOnPage ? (
          <View style={styles.qrCard}>
            <View style={styles.qrCardHeader}>
              <Text style={styles.qrTitle}>SCAN TO TRACK ORDER</Text>
              <Text style={styles.qrOrderTag}>{orderId}</Text>
            </View>

            <View style={styles.qrWrapper}>
              <QrCodeMatrix value={trackingUrl} size={150} />
            </View>

            <Text style={styles.qrSubtitle}>
              Scan with your phone camera to view live laundry updates.
            </Text>
          </View>
        ) : (
          Boolean(orderId) && (
            <Text style={styles.helperNote}>Order {orderId}</Text>
          )
        )}
      </View>

      {/* 3. Primary Theme CTA Button */}
      <View style={styles.footer}>
        <TouchableOpacity
          activeOpacity={0.85}
          onPress={handleDoneClick}
          disabled={isFinishing}
          style={styles.doneBtn}
        >
          <Text style={styles.doneBtnText}>Done • I've Closed the Door</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.white,
    paddingHorizontal: 24,
    paddingTop: 20,
    paddingBottom: 24,
    justifyContent: 'space-between',
  },

  // Minimal Top Bar
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brandLogo: {
    width: 118,
    height: 36,
  },
  timerPill: {
    backgroundColor: COLORS.slate100,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 4,
  },
  timerText: {
    fontFamily: FONTS.family,
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.slate600,
  },

  // Centered Hero & Minimal Steps + QR
  centerContent: {
    width: '100%',
    gap: 12,
  },
  doorHeroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    backgroundColor: COLORS.slate50,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 6,
    padding: 12,
  },
  doorBadge: {
    width: 60,
    height: 60,
    borderRadius: 6,
    backgroundColor: COLORS.orangeSubtle,
    borderWidth: 1.5,
    borderColor: COLORS.orange,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doorNumber: {
    fontFamily: FONTS.family,
    fontSize: 24,
    fontWeight: '900',
    color: COLORS.orange,
    letterSpacing: -0.5,
  },
  doorHeroText: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontFamily: FONTS.family,
    fontSize: 20,
    fontWeight: '800',
    color: COLORS.emerald,
    letterSpacing: -0.3,
  },
  subtitle: {
    fontFamily: FONTS.family,
    fontSize: 12.5,
    fontWeight: '500',
    color: COLORS.slate500,
    lineHeight: 17,
  },

  // Minimal 2-Step Card
  stepsBox: {
    width: '100%',
    backgroundColor: COLORS.white,
    borderRadius: 6,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: COLORS.slate200,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stepNum: {
    width: 22,
    height: 22,
    borderRadius: 4,
    backgroundColor: COLORS.orange,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepNumText: {
    fontFamily: FONTS.family,
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.white,
  },
  stepText: {
    fontFamily: FONTS.family,
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.slate800,
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.slate100,
    marginVertical: 9,
  },
  helperNote: {
    fontFamily: FONTS.family,
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.slate400,
    textAlign: 'center',
  },
  qrCard: {
    width: '100%',
    backgroundColor: COLORS.slate50,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 6,
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: 'center',
    gap: 10,
  },
  qrCardHeader: {
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  qrTitle: {
    fontFamily: FONTS.family,
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.slate700,
    letterSpacing: 0.5,
  },
  qrOrderTag: {
    fontFamily: FONTS.family,
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.orange,
    backgroundColor: COLORS.orangeSubtle,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 4,
  },
  qrSubtitle: {
    fontFamily: FONTS.family,
    fontSize: 12,
    fontWeight: '500',
    color: COLORS.slate500,
    textAlign: 'center',
  },
  qrWrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.white,
    padding: 8,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: COLORS.slate200,
  },

  // Bottom CTA Button
  footer: {
    paddingTop: 8,
  },
  doneBtn: {
    minHeight: 56,
    borderRadius: 6,
    backgroundColor: COLORS.orange,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    shadowColor: COLORS.orange,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.24,
    shadowRadius: 10,
    elevation: 3,
  },
  doneBtnText: {
    fontFamily: FONTS.family,
    fontSize: 15.5,
    fontWeight: '800',
    color: COLORS.white,
  },
  arrowCircle: {
    width: 26,
    height: 26,
    borderRadius: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.24)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  arrowText: {
    fontFamily: FONTS.family,
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.white,
    marginLeft: 1,
    marginTop: -1,
  },
});
