import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Image,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import { COLORS, FONTS } from '../theme';
import { ENV } from '../config/env';
import { isLockerBoxOpen, hasNativeDoorSensors } from '../native/LockerBridge';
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
  const customerName = props.customerName ? String(props.customerName).trim() : '';
  const flowType = props.flowType || 'dropoff';
  const onFinish = props.onFinish;

  // useState stores the countdown seconds and whether the customer shut the door
  const [secondsRemaining, setSecondsRemaining] = useState(ENV.doorOpenTimeout);
  const [isFinishing, setIsFinishing] = useState(false);
  const [doorClosedGrace, setDoorClosedGrace] = useState(false);
  const showQrOnPage = flowType === 'dropoff' && Boolean(orderId);

  // Detect tall portrait kiosk tablets and size the QR code generously so phones can scan
  // immediately from standing distance without squinting or leaning in.
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const isKioskPortrait = screenWidth >= 540 && screenHeight >= 800;

  let qrSize = 168;
  if (isKioskPortrait) {
    const rawQr = Math.round(Math.min(screenWidth * 0.48, screenHeight * 0.28));
    if (screenHeight < 1050) {
      // Shorter portrait tablets (540x960 or 600x1024 dp): comfortable 210-260 dp QR
      // so the Done button and steps never clip vertically.
      qrSize = Math.max(210, Math.min(260, rawQr));
    } else {
      // Taller portrait kiosks (1280+ dp): generous 275-360 dp QR for easy standing scan.
      qrSize = Math.max(275, Math.min(360, rawQr));
    }
  }

  // Tracks whether the magnetic door sensor observed the door open before closing
  // (Prevents premature auto-advance when running on a phone/emulator without sensors)
  const hasObservedDoorOpenRef = useRef(false);
  const hasTriggeredPostCloseRef = useRef(false);
  // Prevents double-calling onFinish if two close triggers fire at the same moment
  const hasFinishedRef = useRef(false);
  // Prevents overlapping RS485 serial reads if a sensor check takes longer than 1 second
  const sensorPollInFlightRef = useRef(false);

  // Shared close helper used by all 3 exit triggers:
  //   1. Auto-close countdown reaching 0s
  //   2. Customer tapping the Done button
  //   3. Physical door sensor detecting Open -> Closed (!isBoxOpen) during drop-off
  function triggerFinish() {
    if (hasFinishedRef.current) {
      return;
    }
    hasFinishedRef.current = true;
    setIsFinishing(true);
    if (onFinish) {
      onFinish();
    }
  }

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

  // Trigger finish cleanly after countdown reaches 0 (never inside setSecondsRemaining updater)
  useEffect(function () {
    if (secondsRemaining === 0) {
      triggerFinish();
    }
  }, [secondsRemaining]);

  // Poll hardware magnetic door sensor during drop-off (QR tracker screen).
  // Once the door has physically opened and is then pushed shut (!isOpen),
  // automatically close this screen back to Home.
  useEffect(function () {
    if (flowType !== 'dropoff' || !orderId || !hasNativeDoorSensors()) {
      return undefined;
    }

    const boxNumber = parseInt(assignedBox, 10);
    if (isNaN(boxNumber) || boxNumber <= 0) {
      return undefined;
    }

    let isCancelled = false;
    let autoCloseTimeout = null;
    sensorPollInFlightRef.current = false;

    const sensorTimer = setInterval(async function () {
      if (isCancelled || sensorPollInFlightRef.current || hasFinishedRef.current) {
        return;
      }
      sensorPollInFlightRef.current = true;
      try {
        const isOpen = await isLockerBoxOpen(1, boxNumber);
        if (isCancelled) return;
        if (isOpen) {
          hasObservedDoorOpenRef.current = true;
        } else if (hasObservedDoorOpenRef.current && !hasTriggeredPostCloseRef.current) {
          hasTriggeredPostCloseRef.current = true;
          setDoorClosedGrace(true);
          clearInterval(sensorTimer);
          // Brief 600ms confirmation flash ("DOOR CLOSED — FINISHING...") before returning Home
          autoCloseTimeout = setTimeout(function () {
            if (!isCancelled) {
              triggerFinish();
            }
          }, 600);
        }
      } catch (err) {
        // Ignore transient sensor read errors; countdown and Done button remain available
      } finally {
        sensorPollInFlightRef.current = false;
      }
    }, 1000);

    return function () {
      isCancelled = true;
      sensorPollInFlightRef.current = false;
      clearInterval(sensorTimer);
      if (autoCloseTimeout) {
        clearTimeout(autoCloseTimeout);
      }
    };
  }, [flowType, orderId, assignedBox]);

  // Acts like button.addEventListener('click', ...) in Vanilla JS
  function handleDoneClick() {
    triggerFinish();
  }

  let doneButtonText = 'Done';
  if (isFinishing) {
    doneButtonText = 'Closing...';
  }

  return (
    <View style={[styles.container, isKioskPortrait && styles.containerKiosk]}>
      {/* 1. Top Bar: Brand Logo & Auto-Close Countdown Pill */}
      <View style={[styles.topBar, isKioskPortrait && styles.topBarKiosk]}>
        <Image
          source={grabNGoLogo}
          style={[styles.brandLogo, isKioskPortrait && styles.brandLogoKiosk]}
          resizeMode="contain"
        />

        <View style={[styles.timerPill, isKioskPortrait && styles.timerPillKiosk]}>
          <View style={[styles.timerDot, isKioskPortrait && styles.timerDotKiosk]} />
          <Text style={[styles.timerText, isKioskPortrait && styles.timerTextKiosk]}>
            Auto-close in {secondsRemaining}s
          </Text>
        </View>
      </View>

      {/* 2. Main Kiosk Content (Scrollable so shorter 800-1024 dp tablets never clip QR or Done CTA) */}
      <ScrollView
        style={styles.mainScroll}
        contentContainerStyle={[styles.mainContent, isKioskPortrait && styles.mainContentKiosk]}
        showsVerticalScrollIndicator={false}
      >
        {/* Bold Dark-Slate Hero Banner */}
        <View style={[styles.heroBanner, isKioskPortrait && styles.heroBannerKiosk]}>
          <View style={styles.heroTopRow}>
            <View style={[styles.liveStatusPill, isKioskPortrait && styles.liveStatusPillKiosk]}>
              <View style={[styles.liveStatusDot, isKioskPortrait && styles.liveStatusDotKiosk]} />
              <Text style={[styles.liveStatusText, isKioskPortrait && styles.liveStatusTextKiosk]}>
                {doorClosedGrace ? 'DOOR CLOSED — FINISHING...' : 'DOOR UNLOCKED'}
              </Text>
            </View>

            {Boolean(orderId) && (
              <View style={[styles.heroOrderPill, isKioskPortrait && styles.heroOrderPillKiosk]}>
                <Text style={[styles.heroOrderText, isKioskPortrait && styles.heroOrderTextKiosk]}>
                  {orderId}
                </Text>
              </View>
            )}
          </View>

          <View style={[styles.heroBodyRow, isKioskPortrait && styles.heroBodyRowKiosk]}>
            <View style={[styles.doorBadge, isKioskPortrait && styles.doorBadgeKiosk]}>
              <Text style={[styles.doorBadgeLabel, isKioskPortrait && styles.doorBadgeLabelKiosk]}>
                BOX
              </Text>
              <Text style={[styles.doorNumber, isKioskPortrait && styles.doorNumberKiosk]}>
                {assignedBox}
              </Text>
            </View>

            <View style={styles.doorHeroText}>
              <Text style={[styles.title, isKioskPortrait && styles.titleKiosk]}>{heroTitle}</Text>
              <Text style={[styles.subtitle, isKioskPortrait && styles.subtitleKiosk]}>
                {subtitleText}
              </Text>
            </View>
          </View>
        </View>

        {/* Side-by-Side 2-Step Tiles */}
        <View style={[styles.stepsGrid, isKioskPortrait && styles.stepsGridKiosk]}>
          <View style={[styles.stepTile, isKioskPortrait && styles.stepTileKiosk]}>
            <View style={[styles.stepNum, isKioskPortrait && styles.stepNumKiosk]}>
              <Text style={[styles.stepNumText, isKioskPortrait && styles.stepNumTextKiosk]}>1</Text>
            </View>
            <View style={styles.stepTileTextWrap}>
              <Text style={[styles.stepTileTitle, isKioskPortrait && styles.stepTileTitleKiosk]}>
                {stepOneTitle}
              </Text>
              <Text style={[styles.stepTileDesc, isKioskPortrait && styles.stepTileDescKiosk]}>
                {stepOneDesc}
              </Text>
            </View>
          </View>

          <View style={[styles.stepTile, isKioskPortrait && styles.stepTileKiosk]}>
            <View style={[styles.stepNum, isKioskPortrait && styles.stepNumKiosk]}>
              <Text style={[styles.stepNumText, isKioskPortrait && styles.stepNumTextKiosk]}>2</Text>
            </View>
            <View style={styles.stepTileTextWrap}>
              <Text style={[styles.stepTileTitle, isKioskPortrait && styles.stepTileTitleKiosk]}>
                Close Door
              </Text>
              <Text style={[styles.stepTileDesc, isKioskPortrait && styles.stepTileDescKiosk]}>
                Push until it clicks shut
              </Text>
            </View>
          </View>
        </View>

        {/* Ticket-Style QR Pass (Drop-off) or Pickup Confirmation */}
        {showQrOnPage && (
          <View style={[styles.qrTicket, isKioskPortrait && styles.qrTicketKiosk]}>
            <View style={styles.qrHeaderGroup}>
              <Text style={[styles.qrTitle, isKioskPortrait && styles.qrTitleKiosk]}>
                SCAN TO TRACK YOUR LAUNDRY
              </Text>
              <Text style={[styles.qrSubtitle, isKioskPortrait && styles.qrSubtitleKiosk]}>
                Point your phone camera at this QR code to view live wash status and payment.
              </Text>
            </View>

            <View style={[styles.qrWrapper, isKioskPortrait && styles.qrWrapperKiosk]}>
              <QrCodeMatrix value={trackingUrl} size={qrSize} />
            </View>

            <View style={[styles.qrWarningBox, isKioskPortrait && styles.qrWarningBoxKiosk]}>
              <Text style={[styles.qrWarningText, isKioskPortrait && styles.qrWarningTextKiosk]}>
                This QR code may be used to claim your clothes, please do not share with unauthorized persons.
              </Text>
            </View>
          </View>
        )}

        {!showQrOnPage && Boolean(orderId) && (
          <View style={[styles.pickupCard, isKioskPortrait && styles.pickupCardKiosk]}>
            <View style={[styles.pickupCheckRing, isKioskPortrait && styles.pickupCheckRingKiosk]}>
              <View style={[styles.pickupCheckCircle, isKioskPortrait && styles.pickupCheckCircleKiosk]}>
                <Text style={[styles.pickupCheckSymbol, isKioskPortrait && styles.pickupCheckSymbolKiosk]}>
                  ✓
                </Text>
              </View>
            </View>

            <View style={styles.pickupHeaderGroup}>
              <Text style={[styles.pickupTitle, isKioskPortrait && styles.pickupTitleKiosk]}>
                PICKUP COMPLETE
              </Text>
              <Text style={[styles.pickupDesc, isKioskPortrait && styles.pickupDescKiosk]}>
                {customerName && customerName !== 'Customer'
                  ? `Thank you, ${customerName}! Your clean laundry is ready to collect.`
                  : "Thank you for using Grab 'n Go Laundry Locker."}
              </Text>
            </View>

            <View style={[styles.pickupReceiptBox, isKioskPortrait && styles.pickupReceiptBoxKiosk]}>
              <View style={styles.pickupReceiptRow}>
                <Text style={[styles.pickupReceiptLabel, isKioskPortrait && styles.pickupReceiptLabelKiosk]}>
                  ORDER NUMBER
                </Text>
                <Text style={[styles.pickupReceiptValue, isKioskPortrait && styles.pickupReceiptValueKiosk]}>
                  {orderId}
                </Text>
              </View>

              <View style={styles.pickupReceiptDivider} />

              <View style={styles.pickupReceiptRow}>
                <Text style={[styles.pickupReceiptLabel, isKioskPortrait && styles.pickupReceiptLabelKiosk]}>
                  COMPARTMENT
                </Text>
                <Text style={[styles.pickupReceiptValue, isKioskPortrait && styles.pickupReceiptValueKiosk]}>
                  Box #{assignedBox} (Unlocked)
                </Text>
              </View>

              <View style={styles.pickupReceiptDivider} />

              <View style={styles.pickupReceiptRow}>
                <Text style={[styles.pickupReceiptLabel, isKioskPortrait && styles.pickupReceiptLabelKiosk]}>
                  PAYMENT STATUS
                </Text>
                <Text style={[styles.pickupReceiptPaid, isKioskPortrait && styles.pickupReceiptValueKiosk]}>
                  Paid &amp; Verified
                </Text>
              </View>

              <View style={styles.pickupReceiptDivider} />

              <View style={styles.pickupReceiptRow}>
                <Text style={[styles.pickupReceiptLabel, isKioskPortrait && styles.pickupReceiptLabelKiosk]}>
                  PRIVACY
                </Text>
                <Text style={[styles.pickupReceiptValue, isKioskPortrait && styles.pickupReceiptValueKiosk]}>
                  Temporary scan data cleared
                </Text>
              </View>
            </View>

            <View style={[styles.pickupReminderBox, isKioskPortrait && styles.pickupReminderBoxKiosk]}>
              <Text style={[styles.pickupReminderText, isKioskPortrait && styles.pickupReminderTextKiosk]}>
                Please check inside Box #{assignedBox} so nothing is left behind, then push the door shut until it clicks.
              </Text>
            </View>
          </View>
        )}
      </ScrollView>

      {/* 3. Primary Theme CTA Button */}
      <View style={[styles.footer, isKioskPortrait && styles.footerKiosk]}>
        <TouchableOpacity
          activeOpacity={0.85}
          onPress={handleDoneClick}
          disabled={isFinishing}
          style={[
            styles.doneBtn,
            isKioskPortrait && styles.doneBtnKiosk,
            isFinishing && styles.doneBtnDisabled,
          ]}
        >
          <Text style={[styles.doneBtnText, isKioskPortrait && styles.doneBtnTextKiosk]}>
            {doneButtonText}
          </Text>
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
  mainScroll: {
    flex: 1,
    width: '100%',
  },
  mainContent: {
    flexGrow: 1,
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
  qrHeaderGroup: {
    alignItems: 'center',
    gap: 4,
  },
  qrTitle: {
    fontFamily: FONTS.family,
    fontSize: 13,
    fontWeight: '900',
    color: COLORS.slate900,
    letterSpacing: 0.7,
    textAlign: 'center',
  },
  qrSubtitle: {
    fontFamily: FONTS.family,
    fontSize: 12,
    fontWeight: '500',
    color: COLORS.slate600,
    textAlign: 'center',
    lineHeight: 17,
  },
  qrWrapper: {
    alignItems: 'center',
    justifyContent: 'center',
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
    paddingVertical: 20,
    paddingHorizontal: 18,
    alignItems: 'center',
    gap: 14,
  },
  pickupCheckRing: {
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: 'rgba(16, 185, 129, 0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickupCheckCircle: {
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: COLORS.emerald,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickupCheckSymbol: {
    fontFamily: FONTS.family,
    fontSize: 30,
    fontWeight: '900',
    color: COLORS.white,
  },
  pickupHeaderGroup: {
    alignItems: 'center',
    gap: 6,
  },
  pickupTitle: {
    fontFamily: FONTS.family,
    fontSize: 20,
    fontWeight: '900',
    color: COLORS.emeraldDark,
    letterSpacing: 0.8,
    textAlign: 'center',
  },
  pickupDesc: {
    fontFamily: FONTS.family,
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.slate700,
    textAlign: 'center',
    lineHeight: 20,
  },
  pickupReceiptBox: {
    width: '100%',
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#bbf7d0',
    paddingVertical: 14,
    paddingHorizontal: 16,
    gap: 10,
  },
  pickupReceiptRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  pickupReceiptDivider: {
    height: 1,
    backgroundColor: COLORS.slate100,
    width: '100%',
  },
  pickupReceiptLabel: {
    fontFamily: FONTS.family,
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.slate500,
    letterSpacing: 0.6,
  },
  pickupReceiptValue: {
    fontFamily: FONTS.family,
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.slate900,
    textAlign: 'right',
    flexShrink: 1,
  },
  pickupReceiptPaid: {
    fontFamily: FONTS.family,
    fontSize: 13,
    fontWeight: '900',
    color: COLORS.emeraldDark,
    textAlign: 'right',
    flexShrink: 1,
  },
  pickupReminderBox: {
    width: '100%',
    backgroundColor: 'rgba(255, 255, 255, 0.78)',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#a7f3d0',
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  pickupReminderText: {
    fontFamily: FONTS.family,
    fontSize: 12.5,
    fontWeight: '700',
    color: COLORS.slate700,
    textAlign: 'center',
    lineHeight: 18,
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

  // Balanced Portrait Kiosk Tablet Scale (prominent scannable QR + readable text)
  containerKiosk: {
    paddingHorizontal: 30,
    paddingTop: 22,
    paddingBottom: 26,
  },
  topBarKiosk: {
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.slate100,
  },
  brandLogoKiosk: {
    width: 158,
    height: 48,
  },
  timerPillKiosk: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
    gap: 8,
  },
  timerDotKiosk: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  timerTextKiosk: {
    fontSize: 15,
  },
  mainContentKiosk: {
    justifyContent: 'flex-start',
    gap: 18,
    paddingVertical: 16,
  },
  heroBannerKiosk: {
    borderRadius: 14,
    padding: 22,
    gap: 16,
  },
  liveStatusPillKiosk: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    gap: 8,
  },
  liveStatusDotKiosk: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  liveStatusTextKiosk: {
    fontSize: 13,
    letterSpacing: 0.8,
  },
  heroOrderPillKiosk: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
  },
  heroOrderTextKiosk: {
    fontSize: 14,
  },
  heroBodyRowKiosk: {
    gap: 20,
  },
  doorBadgeKiosk: {
    width: 94,
    height: 94,
    borderRadius: 14,
  },
  doorBadgeLabelKiosk: {
    fontSize: 13,
  },
  doorNumberKiosk: {
    fontSize: 40,
    lineHeight: 44,
  },
  titleKiosk: {
    fontSize: 28,
  },
  subtitleKiosk: {
    fontSize: 16,
    lineHeight: 23,
  },
  stepsGridKiosk: {
    gap: 14,
  },
  stepTileKiosk: {
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: 16,
    gap: 14,
  },
  stepNumKiosk: {
    width: 34,
    height: 34,
    borderRadius: 8,
  },
  stepNumTextKiosk: {
    fontSize: 16,
  },
  stepTileTitleKiosk: {
    fontSize: 17,
  },
  stepTileDescKiosk: {
    fontSize: 14,
    marginTop: 2,
  },
  qrTicketKiosk: {
    flex: 1,
    justifyContent: 'center',
    borderRadius: 16,
    paddingVertical: 22,
    paddingHorizontal: 24,
    gap: 18,
  },
  qrTitleKiosk: {
    fontSize: 19,
    letterSpacing: 0.9,
  },
  qrSubtitleKiosk: {
    fontSize: 15,
    lineHeight: 21,
  },
  qrWrapperKiosk: {
    paddingVertical: 4,
  },
  qrWarningBoxKiosk: {
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 18,
  },
  qrWarningTextKiosk: {
    fontSize: 14.5,
    lineHeight: 21,
  },
  pickupCardKiosk: {
    flex: 1,
    justifyContent: 'center',
    borderRadius: 18,
    paddingVertical: 32,
    paddingHorizontal: 28,
    gap: 22,
  },
  pickupCheckRingKiosk: {
    width: 112,
    height: 112,
    borderRadius: 56,
  },
  pickupCheckCircleKiosk: {
    width: 86,
    height: 86,
    borderRadius: 43,
  },
  pickupCheckSymbolKiosk: {
    fontSize: 46,
  },
  pickupTitleKiosk: {
    fontSize: 30,
    letterSpacing: 1.0,
  },
  pickupDescKiosk: {
    fontSize: 19,
    lineHeight: 27,
    paddingHorizontal: 12,
  },
  pickupReceiptBoxKiosk: {
    borderRadius: 14,
    paddingVertical: 20,
    paddingHorizontal: 22,
    gap: 14,
  },
  pickupReceiptLabelKiosk: {
    fontSize: 14,
    letterSpacing: 0.7,
  },
  pickupReceiptValueKiosk: {
    fontSize: 17,
  },
  pickupReminderBoxKiosk: {
    borderRadius: 12,
    paddingVertical: 16,
    paddingHorizontal: 20,
  },
  pickupReminderTextKiosk: {
    fontSize: 16,
    lineHeight: 23,
  },
  footerKiosk: {
    paddingTop: 8,
  },
  doneBtnKiosk: {
    minHeight: 68,
    borderRadius: 12,
  },
  doneBtnTextKiosk: {
    fontSize: 20,
  },
});
