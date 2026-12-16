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
  const assignedBox = props.assignedBox ? String(props.assignedBox).padStart(2, '0') : '--';
  const orderId = props.orderId || '';
  const trackingToken = props.trackingToken || '';
  const flowType = props.flowType || 'dropoff';
  const onFinish = props.onFinish;

  // useState stores the countdown seconds and whether the customer shut the door
  const [secondsRemaining, setSecondsRemaining] = useState(ENV.doorOpenTimeout);
  const [isFinishing, setIsFinishing] = useState(false);
  const [doorClosedGrace, setDoorClosedGrace] = useState(false);
  const showQrOnPage = flowType === 'dropoff' && Boolean(orderId);

  // Tracks whether the magnetic door sensor observed the door open before closing
  // (Prevents premature auto-advance when running on a phone/emulator without sensors)
  const hasObservedDoorOpenRef = useRef(false);
  const hasTriggeredPostCloseRef = useRef(false);

  let trackingUrl = ENV.smartLockerWebUrl;
  if (orderId) {
    trackingUrl = `${ENV.smartLockerWebUrl}/?track=${encodeURIComponent(orderId)}`;
    if (trackingToken) {
      trackingUrl = `${trackingUrl}&t=${encodeURIComponent(trackingToken)}`;
    }
  }

  let heroTitle = 'Deposit Your Laundry';
  let subtitleText = 'Place your bag inside, scan the QR below, and push the door shut.';
  let stepOneTitle = 'Load Laundry';
  let stepOneDesc = 'Place your bag neatly inside';
  if (flowType === 'pickup') {
    heroTitle = 'Collect Your Laundry';
    subtitleText = 'Take your clean laundry out, then push the door shut.';
    stepOneTitle = 'Collect Bag';
    stepOneDesc = 'Take your clean laundry out';
  }

  // useEffect starts a 1-second timer when this screen appears and clears it on exit
  useEffect(function () {
    const timerId = setInterval(function () {
      setSecondsRemaining(function (prev) {
        if (prev <= 1) {
          clearInterval(timerId);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return function () {
      clearInterval(timerId);
    };
  }, []);

  // Trigger onFinish cleanly after countdown reaches 0 (never inside setSecondsRemaining updater)
  useEffect(function () {
    if (secondsRemaining === 0 && onFinish) {
      onFinish();
    }
  }, [secondsRemaining, onFinish]);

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
        } else if (hasObservedDoorOpenRef.current && !hasTriggeredPostCloseRef.current) {
          // Keep the Tracking QR code on screen for a 15-second grace period after door close
          // so customers closing the door immediately still have time to scan it.
          hasTriggeredPostCloseRef.current = true;
          setDoorClosedGrace(true);
          setSecondsRemaining(function (prev) {
            return prev > 15 ? 15 : prev;
          });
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

  let doneButtonText = 'Done';
  if (isFinishing) {
    doneButtonText = 'Closing...';
  }

  return (
    <View style={styles.container}>
      {/* 1. Top Bar: Brand Logo & Auto-Close Countdown Pill */}
      <View style={styles.topBar}>
        <Image
          source={grabNGoLogo}
          style={styles.brandLogo}
          resizeMode="contain"
        />

        <View style={styles.timerPill}>
          <View style={styles.timerDot} />
          <Text style={styles.timerText}>Auto-close in {secondsRemaining}s</Text>
        </View>
      </View>

      {/* 2. Main Kiosk Content */}
      <View style={styles.mainContent}>
        {/* Bold Dark-Slate Hero Banner */}
        <View style={styles.heroBanner}>
          <View style={styles.heroTopRow}>
            <View style={styles.liveStatusPill}>
              <View style={styles.liveStatusDot} />
              <Text style={styles.liveStatusText}>
                {doorClosedGrace ? 'DOOR CLOSED — SCAN QR BEFORE LEAVING' : 'DOOR UNLOCKED'}
              </Text>
            </View>

            {Boolean(orderId) && (
              <View style={styles.heroOrderPill}>
                <Text style={styles.heroOrderText}>{orderId}</Text>
              </View>
            )}
          </View>

          <View style={styles.heroBodyRow}>
            <View style={styles.doorBadge}>
              <Text style={styles.doorBadgeLabel}>BOX</Text>
              <Text style={styles.doorNumber}>{assignedBox}</Text>
            </View>

            <View style={styles.doorHeroText}>
              <Text style={styles.title}>{heroTitle}</Text>
              <Text style={styles.subtitle}>{subtitleText}</Text>
            </View>
          </View>
        </View>

        {/* Side-by-Side 2-Step Tiles */}
        <View style={styles.stepsGrid}>
          <View style={styles.stepTile}>
            <View style={styles.stepNum}>
              <Text style={styles.stepNumText}>1</Text>
            </View>
            <View style={styles.stepTileTextWrap}>
              <Text style={styles.stepTileTitle}>{stepOneTitle}</Text>
              <Text style={styles.stepTileDesc}>{stepOneDesc}</Text>
            </View>
          </View>

          <View style={styles.stepTile}>
            <View style={styles.stepNum}>
              <Text style={styles.stepNumText}>2</Text>
            </View>
            <View style={styles.stepTileTextWrap}>
              <Text style={styles.stepTileTitle}>Close Door</Text>
              <Text style={styles.stepTileDesc}>Push until it clicks shut</Text>
            </View>
          </View>
        </View>

        {/* Ticket-Style QR Pass (Drop-off) or Pickup Confirmation */}
        {showQrOnPage && (
          <View style={styles.qrTicket}>
            <Text style={styles.qrTitle}>SCAN TO TRACK YOUR LAUNDRY</Text>

            <View style={styles.qrWrapper}>
              <QrCodeMatrix value={trackingUrl} size={152} />
            </View>

            <View style={styles.qrWarningBox}>
              <Text style={styles.qrWarningText}>
                This QR code may be used to claim your clothes, please do not share with unauthorized persons.
              </Text>
            </View>
          </View>
        )}

        {!showQrOnPage && Boolean(orderId) && (
          <View style={styles.pickupCard}>
            <Text style={styles.pickupTitle}>PICKUP COMPLETE</Text>
            <Text style={styles.pickupDesc}>
              Thank you for using Grab &apos;n Go Laundry Locker.
            </Text>
          </View>
        )}
      </View>

      {/* 3. Primary Theme CTA Button */}
      <View style={styles.footer}>
        <TouchableOpacity
          activeOpacity={0.85}
          onPress={handleDoneClick}
          disabled={isFinishing}
          style={[styles.doneBtn, isFinishing && styles.doneBtnDisabled]}
        >
          <Text style={styles.doneBtnText}>{doneButtonText}</Text>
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
    paddingTop: 18,
    paddingBottom: 22,
    justifyContent: 'space-between',
  },

  // Top Bar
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
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.slate100,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 6,
  },
  timerDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: COLORS.orange,
  },
  timerText: {
    fontFamily: FONTS.family,
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.slate700,
  },

  // Main Content
  mainContent: {
    flex: 1,
    justifyContent: 'center',
    width: '100%',
    gap: 14,
    paddingVertical: 10,
  },

  // Dark Slate Hero Banner
  heroBanner: {
    backgroundColor: COLORS.slate900,
    borderRadius: 12,
    padding: 15,
    gap: 12,
  },
  heroTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  liveStatusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(16, 185, 129, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(16, 185, 129, 0.4)',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 4,
  },
  liveStatusDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: COLORS.emerald,
  },
  liveStatusText: {
    fontFamily: FONTS.family,
    fontSize: 10.5,
    fontWeight: '800',
    color: COLORS.emerald,
    letterSpacing: 0.7,
  },
  heroOrderPill: {
    backgroundColor: COLORS.slate800,
    borderWidth: 1,
    borderColor: COLORS.slate700,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 4,
  },
  heroOrderText: {
    fontFamily: FONTS.family,
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.slate200,
  },
  heroBodyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  doorBadge: {
    width: 74,
    height: 74,
    borderRadius: 10,
    backgroundColor: COLORS.orange,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doorBadgeLabel: {
    fontFamily: FONTS.family,
    fontSize: 10,
    fontWeight: '800',
    color: COLORS.orangeSubtle,
    letterSpacing: 1,
  },
  doorNumber: {
    fontFamily: FONTS.family,
    fontSize: 30,
    fontWeight: '900',
    color: COLORS.white,
    letterSpacing: -0.5,
    lineHeight: 34,
  },
  doorHeroText: {
    flex: 1,
    gap: 4,
  },
  title: {
    fontFamily: FONTS.family,
    fontSize: 22,
    fontWeight: '900',
    color: COLORS.white,
    letterSpacing: -0.3,
  },
  subtitle: {
    fontFamily: FONTS.family,
    fontSize: 12.5,
    fontWeight: '500',
    color: COLORS.slate300,
    lineHeight: 18,
  },

  // Side-by-Side 2-Step Tiles
  stepsGrid: {
    flexDirection: 'row',
    gap: 10,
  },
  stepTile: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: COLORS.slate50,
    borderWidth: 1,
    borderColor: COLORS.slate200,
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  stepNum: {
    width: 26,
    height: 26,
    borderRadius: 6,
    backgroundColor: COLORS.slate900,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepNumText: {
    fontFamily: FONTS.family,
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.white,
  },
  stepTileTextWrap: {
    flex: 1,
  },
  stepTileTitle: {
    fontFamily: FONTS.family,
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.slate900,
  },
  stepTileDesc: {
    fontFamily: FONTS.family,
    fontSize: 11.5,
    fontWeight: '500',
    color: COLORS.slate500,
    marginTop: 1,
  },

  // Ticket-Style QR Pass
  qrTicket: {
    width: '100%',
    backgroundColor: COLORS.slate50,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: COLORS.slate300,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 18,
    alignItems: 'center',
    gap: 10,
  },
  qrTitle: {
    fontFamily: FONTS.family,
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.slate700,
    letterSpacing: 0.8,
  },
  qrWrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.white,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.slate200,
  },
  qrWarningBox: {
    width: '100%',
    backgroundColor: '#fffbeb',
    borderWidth: 1,
    borderColor: '#fde68a',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginTop: 2,
  },
  qrWarningText: {
    fontFamily: FONTS.family,
    fontSize: 11.5,
    fontWeight: '700',
    color: '#92400e',
    textAlign: 'center',
    lineHeight: 16,
  },

  // Pickup Confirmation Card
  pickupCard: {
    width: '100%',
    backgroundColor: COLORS.emeraldSubtle,
    borderWidth: 1,
    borderColor: COLORS.emeraldBorder,
    borderRadius: 12,
    paddingVertical: 18,
    paddingHorizontal: 18,
    alignItems: 'center',
    gap: 4,
  },
  pickupTitle: {
    fontFamily: FONTS.family,
    fontSize: 12,
    fontWeight: '800',
    color: COLORS.emeraldDark,
    letterSpacing: 0.8,
  },
  pickupDesc: {
    fontFamily: FONTS.family,
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.slate700,
    textAlign: 'center',
  },

  // Bottom CTA Button
  footer: {
    paddingTop: 4,
  },
  doneBtn: {
    minHeight: 60,
    borderRadius: 10,
    backgroundColor: COLORS.orange,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: COLORS.orange,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.24,
    shadowRadius: 10,
    elevation: 3,
  },
  doneBtnDisabled: {
    opacity: 0.65,
  },
  doneBtnText: {
    fontFamily: FONTS.family,
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.white,
  },
});
