import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Alert,
  Modal,
  Platform,
  Image,
  ScrollView,
  SafeAreaView,
  Animated,
  Easing,
  useWindowDimensions,
} from 'react-native';
import { COLORS } from '../theme/colors';
import { ENV } from '../config/env';

// Official Brand Logo
import grabNGoLogo from '../assets/images/grabngo_logo.png';

// Step Illustrations (Clean transparent corners)
import step1DropoffImg from '../assets/images/step1_dropoff.png';
import step2WashDryImg from '../assets/images/step2_washdry.png';
import step3PickupImg from '../assets/images/step3_pickup.png';

// ==============================================================================
// REACT NATIVE COMPONENT: HomeScreen
// Commercial Self-Service Touchscreen Kiosk Interface:
//   - Top Bar: Official Grab 'n Go Bar Logo (with secret 5-tap Admin trigger), Live Clock, Station Badge, (i) Info Trigger
//   - Hero Header: Bold Welcome Title & Subtitle (24/7 badge removed as requested)
//   - Dual Wide Hero Action Cards: Drop Off (Safety Orange) & Pick Up (Emerald Green)
//   - "How Does This Work?" 3 Cards:
//       1. Drop Off Photo (Transparent corners, edge-to-edge fit) + "Drop Off"
//       2. Wash & Dry Care Photo (Transparent corners, edge-to-edge fit) + "Wash & Dry Care"
//       3. Pick Up Photo (Transparent corners, edge-to-edge fit) + "Pick Up"
//   - Footer: Positioned at bottom (page indicator bar removed as requested)
//   - Typography: Uniform Plus Jakarta Sans matching AdminSetupModal
//   - Fully responsive across phone, tablet, and commercial kiosk resolutions
//   - Strictly zero emojis across all UI elements and feedback messages
// ==============================================================================

const FONT_FAMILY = Platform.select({
  web: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
  android: 'sans-serif',
  ios: 'system-ui',
  default: 'sans-serif',
});

// Floating soap-bubble layout for the laundry kiosk backdrop.
// Defined once outside the component so React never recreates the array on re-renders.
// `phase` (0 or 0.16..0.84) spreads bubbles across the full screen height immediately on load.
const LAUNDRY_BUBBLES = [
  { id: 'b1', leftPct: '2%', size: 84, driver: 0, phase: 0.22, swayPx: 18, tone: 'bright' },
  { id: 'b2', leftPct: '6%', size: 34, driver: 1, phase: 0.82, swayPx: 12, tone: 'bright' },
  { id: 'b3', leftPct: '9%', size: 28, driver: 2, phase: 0.50, swayPx: -12, tone: 'soft' },
  { id: 'b4', leftPct: '11%', size: 52, driver: 3, phase: 0.0, swayPx: 14, tone: 'warm' },
  { id: 'b5', leftPct: '14%', size: 22, driver: 0, phase: 0.36, swayPx: -10, tone: 'bright' },
  { id: 'b6', leftPct: '16%', size: 38, driver: 1, phase: 0.68, swayPx: -14, tone: 'soft' },
  { id: 'b7', leftPct: '19%', size: 64, driver: 2, phase: 0.18, swayPx: 16, tone: 'warm' },
  { id: 'b8', leftPct: '21%', size: 24, driver: 3, phase: 0.58, swayPx: 10, tone: 'bright' },
  { id: 'b9', leftPct: '25%', size: 58, driver: 2, phase: 0.42, swayPx: 16, tone: 'warm' },
  { id: 'b10', leftPct: '28%', size: 30, driver: 1, phase: 0.84, swayPx: -12, tone: 'soft' },
  { id: 'b11', leftPct: '32%', size: 32, driver: 0, phase: 0.76, swayPx: -12, tone: 'warm' },
  { id: 'b12', leftPct: '34%', size: 68, driver: 2, phase: 0.62, swayPx: -16, tone: 'bright' },
  { id: 'b13', leftPct: '37%', size: 24, driver: 1, phase: 0.28, swayPx: 12, tone: 'soft' },
  { id: 'b14', leftPct: '39%', size: 28, driver: 3, phase: 0.80, swayPx: -12, tone: 'bright' },
  { id: 'b15', leftPct: '42%', size: 54, driver: 0, phase: 0.46, swayPx: 15, tone: 'warm' },
  { id: 'b16', leftPct: '44%', size: 42, driver: 2, phase: 0.26, swayPx: 14, tone: 'bright' },
  { id: 'b17', leftPct: '47%', size: 96, driver: 1, phase: 0.18, swayPx: 22, tone: 'soft' },
  { id: 'b18', leftPct: '50%', size: 26, driver: 3, phase: 0.72, swayPx: -10, tone: 'bright' },
  { id: 'b19', leftPct: '53%', size: 30, driver: 3, phase: 0.64, swayPx: 12, tone: 'warm' },
  { id: 'b20', leftPct: '56%', size: 62, driver: 1, phase: 0.38, swayPx: 16, tone: 'soft' },
  { id: 'b21', leftPct: '59%', size: 48, driver: 0, phase: 0.56, swayPx: -18, tone: 'warm' },
  { id: 'b22', leftPct: '62%', size: 22, driver: 2, phase: 0.20, swayPx: 11, tone: 'bright' },
  { id: 'b23', leftPct: '64%', size: 30, driver: 1, phase: 0.84, swayPx: 12, tone: 'soft' },
  { id: 'b24', leftPct: '67%', size: 56, driver: 0, phase: 0.70, swayPx: -15, tone: 'warm' },
  { id: 'b25', leftPct: '70%', size: 74, driver: 3, phase: 0.32, swayPx: 20, tone: 'bright' },
  { id: 'b26', leftPct: '73%', size: 34, driver: 1, phase: 0.16, swayPx: -12, tone: 'soft' },
  { id: 'b27', leftPct: '75%', size: 26, driver: 2, phase: 0.54, swayPx: -10, tone: 'soft' },
  { id: 'b28', leftPct: '77%', size: 60, driver: 0, phase: 0.0, swayPx: -16, tone: 'warm' },
  { id: 'b29', leftPct: '80%', size: 28, driver: 3, phase: 0.44, swayPx: 12, tone: 'bright' },
  { id: 'b30', leftPct: '82%', size: 42, driver: 2, phase: 0.74, swayPx: -14, tone: 'warm' },
  { id: 'b31', leftPct: '85%', size: 50, driver: 1, phase: 0.60, swayPx: 14, tone: 'bright' },
  { id: 'b32', leftPct: '88%', size: 92, driver: 0, phase: 0.48, swayPx: -20, tone: 'soft' },
  { id: 'b33', leftPct: '91%', size: 26, driver: 2, phase: 0.24, swayPx: -11, tone: 'warm' },
  { id: 'b34', leftPct: '93%', size: 34, driver: 1, phase: 0.30, swayPx: -12, tone: 'bright' },
  { id: 'b35', leftPct: '13%', size: 46, driver: 2, phase: 0.78, swayPx: 15, tone: 'soft' },
  { id: 'b36', leftPct: '52%', size: 78, driver: 0, phase: 0.0, swayPx: -18, tone: 'soft' },
];

// Computes seamless upward floating + gentle horizontal sway for a single soap bubble.
// In Vanilla JS analogy: like a CSS @keyframes floatUp animation that wraps invisibly at opacity 0.
function buildBubbleAnimatedStyle(driverAnim, screenHeight, phase, size, swayPx) {
  const topY = -(size + 32);
  const bottomY = screenHeight + 32;
  const span = bottomY - topY;

  const translateX = driverAnim.interpolate({
    inputRange: [0, 0.25, 0.5, 0.75, 1],
    outputRange: [0, swayPx, 0, -swayPx, 0],
  });

  if (phase === 0) {
    return {
      opacity: driverAnim.interpolate({
        inputRange: [0, 0.1, 0.86, 1],
        outputRange: [0, 1, 1, 0],
      }),
      transform: [
        {
          translateY: driverAnim.interpolate({
            inputRange: [0, 1],
            outputRange: [bottomY, topY],
          }),
        },
        { translateX },
      ],
    };
  }

  const startY = bottomY - phase * span;
  const wrapT = 1 - phase;
  const fadeOutStart = wrapT - 0.08;
  const wrapBefore = wrapT - 0.005;
  const wrapAfter = wrapT + 0.005;
  const fadeInEnd = wrapT + 0.08;

  return {
    opacity: driverAnim.interpolate({
      inputRange: [0, fadeOutStart, wrapBefore, wrapAfter, fadeInEnd, 1],
      outputRange: [1, 1, 0, 0, 1, 1],
    }),
    transform: [
      {
        translateY: driverAnim.interpolate({
          inputRange: [0, wrapBefore, wrapAfter, 1],
          outputRange: [startY, topY, bottomY, startY],
        }),
      },
      { translateX },
    ],
  };
}

export function HomeScreen(props) {
  const onStartDropoff = props.onStartDropoff;
  const onStartPickup = props.onStartPickup;
  const onOpenAdmin = props.onOpenAdmin;
  const onNeedHelp = props.onNeedHelp;
  const onUserInteraction = props.onUserInteraction;
  const operatorSupport = props.operatorSupport || {};

  const stationId = props.stationId || ENV.stationId;
  const hardwareId = props.hardwareId || 'SLL-12901';
  const isStationFull = Boolean(props.isStationFull);
  const isStationBound = Boolean(props.isStationBound);
  const isConfigured = Boolean(stationId && stationId !== 'SETUP REQUIRED');
  const isReady = isConfigured && isStationBound;
  const isUnprovisioned = !isReady;

  // useWindowDimensions works like window.innerWidth / window.innerHeight in Vanilla JS,
  // and automatically refreshes this screen if the tablet resolution or orientation changes.
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const isCompact = screenWidth < 540;
  const isKioskPortrait = !isCompact && screenHeight >= 800;
  const isNarrowPortraitTablet = isKioskPortrait && screenWidth < 680;
  const isLargeKiosk = !isCompact && screenWidth >= 900 && screenHeight >= 1400;

  // Dynamic portrait kiosk proportions so the 2 main action buttons always dominate the screen
  // and "How Does This Work?" stays noticeably smaller and anchored cleanly near the bottom.
  let heroCardMinHeight = 185;
  let stepImageHeight = null;
  if (isKioskPortrait) {
    const rawHero = Math.round(screenHeight * 0.38);
    heroCardMinHeight = Math.max(330, Math.min(760, rawHero));

    // Enlarged step illustration height (~21% of screen) so artwork & labels are crisp
    // and readable while remaining clearly smaller than the 38% Drop Off / Pick Up hero cards.
    const rawStep = Math.round(screenHeight * 0.21);
    stepImageHeight = Math.max(185, Math.min(340, rawStep));
  }

  const [currentTime, setCurrentTime] = useState('');
  const [adminTapCount, setAdminTapCount] = useState(0);
  const [isInfoModalVisible, setIsInfoModalVisible] = useState(false);
  const lastTapRef = useRef(0);

  // Animated.Value works like a smooth CSS @keyframes driver in Vanilla JS,
  // running on Android's native GPU thread (60fps) without re-rendering React state.
  const bubbleLoopA = useRef(new Animated.Value(0)).current;
  const bubbleLoopB = useRef(new Animated.Value(0)).current;
  const bubbleLoopC = useRef(new Animated.Value(0)).current;
  const bubbleLoopD = useRef(new Animated.Value(0)).current;
  const onlinePulseAnim = useRef(new Animated.Value(0)).current;

  useEffect(function () {
    const useNative = Platform.OS !== 'web';

    function startFloatLoop(animValue, durationMs) {
      const loop = Animated.loop(
        Animated.timing(animValue, {
          toValue: 1,
          duration: durationMs,
          easing: Easing.linear,
          useNativeDriver: useNative,
        })
      );
      loop.start();
      return loop;
    }

    const loopA = startFloatLoop(bubbleLoopA, 9500);
    const loopB = startFloatLoop(bubbleLoopB, 12000);
    const loopC = startFloatLoop(bubbleLoopC, 14500);
    const loopD = startFloatLoop(bubbleLoopD, 17000);

    const pulseLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(onlinePulseAnim, {
          toValue: 1,
          duration: 1200,
          easing: Easing.out(Easing.quad),
          useNativeDriver: useNative,
        }),
        Animated.timing(onlinePulseAnim, {
          toValue: 0,
          duration: 1200,
          easing: Easing.in(Easing.quad),
          useNativeDriver: useNative,
        }),
      ])
    );

    pulseLoop.start();

    return function () {
      loopA.stop();
      loopB.stop();
      loopC.stop();
      loopD.stop();
      pulseLoop.stop();
    };
  }, [bubbleLoopA, bubbleLoopB, bubbleLoopC, bubbleLoopD, onlinePulseAnim]);

  const bubbleDrivers = [bubbleLoopA, bubbleLoopB, bubbleLoopC, bubbleLoopD];
  const bubbleScale = isKioskPortrait ? 1.18 : 1.0;

  const onlinePulseStyle = {
    opacity: onlinePulseAnim.interpolate({
      inputRange: [0, 1],
      outputRange: [0.55, 0],
    }),
    transform: [
      {
        scale: onlinePulseAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [1, 2.2],
        }),
      },
    ],
  };

  // Live 24/7 Clock Updater
  useEffect(function () {
    function updateClock() {
      const now = new Date();
      const timeString = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setCurrentTime(timeString);
    }

    updateClock();
    const timerId = setInterval(updateClock, 1000);
    return function () {
      clearInterval(timerId);
    };
  }, []);

  // Technician Secret Gesture: 1 tap if unprovisioned, 5 taps if active
  function handleSecretAdminTap() {
    if (isUnprovisioned) {
      if (onOpenAdmin) onOpenAdmin();
      return;
    }
    const now = Date.now();
    if (now - lastTapRef.current < 2500) {
      const nextTaps = adminTapCount + 1;
      setAdminTapCount(nextTaps);
      if (nextTaps >= 5) {
        setAdminTapCount(0);
        if (onOpenAdmin) {
          onOpenAdmin();
        }
      }
    } else {
      setAdminTapCount(1);
    }
    lastTapRef.current = now;
  }

  // Drop-off validation handler
  // When the locker is not yet assigned/bound to an operator, both cards are disabled
  // so customers never trigger a raw system Alert popup (technicians tap the logo or top badge).
  function handleDropoffPress() {
    if (isUnprovisioned) {
      return;
    }
    if (isStationFull) {
      Alert.alert(
        'Station Full',
        'All locker compartments are currently occupied. Please check back later once customer laundry has been picked up.',
        [{ text: 'OK' }]
      );
      return;
    }
    if (onStartDropoff) {
      onStartDropoff();
    }
  }

  // Pick-up validation handler
  function handlePickupPress() {
    if (isUnprovisioned) {
      return;
    }
    if (onStartPickup) {
      onStartPickup();
    }
  }

  // Need help / info modal trigger (opens dynamic operator hotline & mobile popup)
  function handleHelpPress() {
    if (onUserInteraction) {
      onUserInteraction();
    }
    if (onNeedHelp) {
      onNeedHelp();
      return;
    }
    setIsInfoModalVisible(true);
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      {/* Living Laundry Soap-Bubble Backdrop (GPU-animated, warm light orange, non-interactive) */}
      <View pointerEvents="none" style={styles.ambientLayer}>
        {/* Soft warm orange top & bottom ambient glow so the canvas stays bright and branded */}
        <View style={styles.ambientGlowTop} />
        <View style={styles.ambientGlowBottom} />

        {/* Rising glossy soap bubbles representing fresh laundry wash & rinse */}
        {LAUNDRY_BUBBLES.map(function (bubble) {
          const diameter = Math.round(bubble.size * bubbleScale);
          const driverAnim = bubbleDrivers[bubble.driver];
          const animStyle = buildBubbleAnimatedStyle(
            driverAnim,
            screenHeight,
            bubble.phase,
            diameter,
            bubble.swayPx
          );

          let toneStyle = styles.bubbleToneWarm;
          if (bubble.tone === 'bright') {
            toneStyle = styles.bubbleToneBright;
          } else if (bubble.tone === 'soft') {
            toneStyle = styles.bubbleToneSoft;
          }

          return (
            <Animated.View
              key={bubble.id}
              style={[
                styles.soapBubble,
                toneStyle,
                {
                  left: bubble.leftPct,
                  width: diameter,
                  height: diameter,
                  borderRadius: Math.round(diameter / 2),
                },
                animStyle,
              ]}
            >
              {/* Glossy top-left specular shine that makes each circle read as a real soap bubble */}
              <View
                style={[
                  styles.bubbleShineMain,
                  {
                    width: Math.max(6, Math.round(diameter * 0.30)),
                    height: Math.max(4, Math.round(diameter * 0.17)),
                    borderRadius: Math.round(diameter * 0.15),
                    top: Math.round(diameter * 0.15),
                    left: Math.round(diameter * 0.18),
                  },
                ]}
              />
              {/* Tiny secondary sparkle dot */}
              <View
                style={[
                  styles.bubbleShineDot,
                  {
                    width: Math.max(3, Math.round(diameter * 0.11)),
                    height: Math.max(3, Math.round(diameter * 0.11)),
                    borderRadius: Math.round(diameter * 0.06),
                    top: Math.round(diameter * 0.37),
                    left: Math.round(diameter * 0.14),
                  },
                ]}
              />
            </Animated.View>
          );
        })}
      </View>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={[
          styles.scrollContent,
          isCompact && styles.scrollContentCompact,
          isKioskPortrait && styles.scrollContentKiosk,
          isLargeKiosk && styles.scrollContentLargeKiosk,
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* ------------------------------------------------------------- */}
        {/* 1. TOP BAR: Official Logo, Clock, Station ID, Info Button     */}
        {/* ------------------------------------------------------------- */}
        <View style={[styles.topBar, isKioskPortrait && styles.topBarKiosk]}>
          
          {/* Brand Header with Official Logo (Secret 5-Tap Admin Trigger) */}
          <TouchableOpacity
            activeOpacity={0.8}
            onPress={handleSecretAdminTap}
            style={styles.brandContainer}
            accessibilityLabel="Grab n Go Bar"
          >
            <Image
              source={grabNGoLogo}
              style={[
                styles.brandLogoImage,
                isCompact && styles.brandLogoImageCompact,
                isKioskPortrait && styles.brandLogoImageKiosk,
                isLargeKiosk && styles.brandLogoImageLargeKiosk,
              ]}
              resizeMode="contain"
            />
          </TouchableOpacity>

          {/* Top Right Controls: Clock, Station ID, Info Button */}
          <View style={[styles.topRightControls, isKioskPortrait && styles.topRightControlsKiosk]}>
            <Text
              style={[
                styles.clockText,
                isKioskPortrait && styles.clockTextKiosk,
                isLargeKiosk && styles.clockTextLargeKiosk,
              ]}
            >
              {currentTime || '12:35 PM'}
            </Text>

            <TouchableOpacity
              activeOpacity={0.7}
              onPress={handleSecretAdminTap}
              style={[styles.stationBadge, isKioskPortrait && styles.stationBadgeKiosk]}
            >
              <View style={styles.liveDotWrap}>
                {isReady && (
                  <Animated.View
                    style={[
                      styles.liveDotPulseRing,
                      isKioskPortrait && styles.liveDotKiosk,
                      onlinePulseStyle,
                    ]}
                  />
                )}
                <View
                  style={[
                    styles.liveDot,
                    isKioskPortrait && styles.liveDotKiosk,
                    isUnprovisioned && styles.liveDotWarning,
                  ]}
                />
              </View>
              <Text
                style={[
                  styles.stationBadgeText,
                  isKioskPortrait && styles.stationBadgeTextKiosk,
                  isLargeKiosk && styles.stationBadgeTextLargeKiosk,
                ]}
              >
                {!isConfigured ? 'SETUP' : !isStationBound ? 'UNBOUND' : 'Online'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.7}
              onPress={handleHelpPress}
              style={[
                styles.infoBtn,
                isKioskPortrait && styles.infoBtnKiosk,
                isLargeKiosk && styles.infoBtnLargeKiosk,
              ]}
              accessibilityLabel="Help and information"
            >
              <Text
                style={[
                  styles.infoBtnText,
                  isKioskPortrait && styles.infoBtnTextKiosk,
                  isLargeKiosk && styles.infoBtnTextLargeKiosk,
                ]}
              >
                i
              </Text>
            </TouchableOpacity>
          </View>

        </View>

        {/* ------------------------------------------------------------- */}
        {/* 2. HERO SECTION: Main Headline & Sub-headline                 */}
        {/* ------------------------------------------------------------- */}
        <View style={[styles.heroSection, isKioskPortrait && styles.heroSectionKiosk]}>
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit={true}
            style={[
              styles.headline,
              isCompact && styles.headlineCompact,
              isKioskPortrait && styles.headlineKiosk,
              isLargeKiosk && styles.headlineLargeKiosk,
            ]}
          >
            Welcome! How Can We Help You?
          </Text>

          <Text
            style={[
              styles.subHeadline,
              isKioskPortrait && styles.subHeadlineKiosk,
              isLargeKiosk && styles.subHeadlineLargeKiosk,
            ]}
          >
            Select An Option Below To Get Started
          </Text>
        </View>

        {/* ------------------------------------------------------------- */}
        {/* 3. PRIMARY ACTION CARDS (DROP OFF & PICK UP)                  */}
        {/* ------------------------------------------------------------- */}
        <View
          style={[
            styles.cardsRow,
            isCompact && styles.cardsRowCompact,
            isKioskPortrait && styles.cardsRowKiosk,
          ]}
        >
          
          {/* CARD 1: DROP OFF LAUNDRY (Safety Orange Theme) */}
          <TouchableOpacity
            activeOpacity={isStationFull ? 0.7 : 0.88}
            disabled={isUnprovisioned}
            onPress={handleDropoffPress}
            style={[
              styles.actionCard,
              styles.dropoffCard,
              isCompact && styles.actionCardCompact,
              isKioskPortrait && styles.actionCardKiosk,
              isLargeKiosk && styles.actionCardLargeKiosk,
              isKioskPortrait && { minHeight: heroCardMinHeight },
              (isStationFull || isUnprovisioned) && styles.cardDisabled,
            ]}
          >
            {/* Background subtle geometric accents */}
            <View style={[styles.cardAccentCircle, isKioskPortrait && styles.cardAccentCircleKiosk]} />

            {/* Top Icon Box */}
            <View style={styles.cardHeaderRow}>
              <View
                style={[
                  styles.cardIconBox,
                  isKioskPortrait && styles.cardIconBoxKiosk,
                  isLargeKiosk && styles.cardIconBoxLargeKiosk,
                ]}
              >
                <View style={styles.cardIconBasket}>
                  <View style={[styles.cardIconLine, isKioskPortrait && styles.cardIconLineKiosk]} />
                  <View style={styles.cardIconArrowDown}>
                    <Text
                      style={[
                        styles.cardIconSymbol,
                        isKioskPortrait && styles.cardIconSymbolKiosk,
                        isLargeKiosk && styles.cardIconSymbolLargeKiosk,
                      ]}
                    >
                      ↓
                    </Text>
                  </View>
                </View>
              </View>

              {!isConfigured ? (
                <View style={[styles.badgeSetup, isKioskPortrait && styles.badgeKiosk]}>
                  <Text style={[styles.badgeSetupText, isKioskPortrait && styles.badgeTextKiosk]}>SETUP REQUIRED</Text>
                </View>
              ) : !isStationBound ? (
                <View style={[styles.badgeUnbound, isKioskPortrait && styles.badgeKiosk]}>
                  <Text style={[styles.badgeUnboundText, isKioskPortrait && styles.badgeTextKiosk]}>UNBOUND</Text>
                </View>
              ) : isStationFull ? (
                <View style={[styles.badgeFull, isKioskPortrait && styles.badgeKiosk]}>
                  <Text style={[styles.badgeFullText, isKioskPortrait && styles.badgeTextKiosk]}>STATION FULL</Text>
                </View>
              ) : null}
            </View>

            {/* Middle Title & Description */}
            <View style={[styles.cardBody, isKioskPortrait && styles.cardBodyKiosk]}>
              <Text
                style={[
                  styles.cardTitle,
                  isCompact && styles.cardTitleCompact,
                  isKioskPortrait && styles.cardTitleKiosk,
                  isNarrowPortraitTablet && styles.cardTitleNarrowKiosk,
                  isLargeKiosk && styles.cardTitleLargeKiosk,
                ]}
              >
                Drop Off Laundry
              </Text>
              <Text
                style={[
                  styles.cardSubtitle,
                  isKioskPortrait && styles.cardSubtitleKiosk,
                  isLargeKiosk && styles.cardSubtitleLargeKiosk,
                ]}
              >
                {!isReady
                  ? 'Technician machine setup required before accepting drop-offs.'
                  : isStationFull
                  ? 'All compartments currently occupied. Please check back later.'
                  : 'Deposit dirty clothes & set wash preferences today'}
              </Text>
            </View>

            {/* Bottom Floating Arrow Button */}
            <View style={styles.cardFooter}>
              <View
                style={[
                  styles.circleArrowBtn,
                  isKioskPortrait && styles.circleArrowBtnKiosk,
                  isLargeKiosk && styles.circleArrowBtnLargeKiosk,
                ]}
              >
                <Text
                  style={[
                    styles.circleArrowSymbol,
                    isKioskPortrait && styles.circleArrowSymbolKiosk,
                    isLargeKiosk && styles.circleArrowSymbolLargeKiosk,
                  ]}
                >
                  ›
                </Text>
              </View>
            </View>
          </TouchableOpacity>

          {/* CARD 2: PICK UP LAUNDRY (Emerald Green Theme) */}
          <TouchableOpacity
            activeOpacity={0.88}
            disabled={isUnprovisioned}
            onPress={handlePickupPress}
            style={[
              styles.actionCard,
              styles.pickupCard,
              isCompact && styles.actionCardCompact,
              isKioskPortrait && styles.actionCardKiosk,
              isLargeKiosk && styles.actionCardLargeKiosk,
              isKioskPortrait && { minHeight: heroCardMinHeight },
              isUnprovisioned && styles.cardDisabled,
            ]}
          >
            {/* Background subtle geometric accents */}
            <View
              style={[
                styles.cardAccentCircle,
                styles.pickupAccentCircle,
                isKioskPortrait && styles.cardAccentCircleKiosk,
              ]}
            />

            {/* Top Icon Box */}
            <View style={styles.cardHeaderRow}>
              <View
                style={[
                  styles.cardIconBox,
                  styles.pickupIconBox,
                  isKioskPortrait && styles.cardIconBoxKiosk,
                  isLargeKiosk && styles.cardIconBoxLargeKiosk,
                ]}
              >
                <View style={styles.cardIconBasket}>
                  <View style={[styles.cardIconLine, isKioskPortrait && styles.cardIconLineKiosk]} />
                  <View style={styles.cardIconArrowDown}>
                    <Text
                      style={[
                        styles.cardIconSymbol,
                        styles.pickupIconSymbol,
                        isKioskPortrait && styles.cardIconSymbolKiosk,
                        isLargeKiosk && styles.cardIconSymbolLargeKiosk,
                      ]}
                    >
                      ↑
                    </Text>
                  </View>
                </View>
              </View>

              {!isConfigured ? (
                <View style={[styles.badgeSetup, isKioskPortrait && styles.badgeKiosk]}>
                  <Text style={[styles.badgeSetupText, isKioskPortrait && styles.badgeTextKiosk]}>SETUP REQUIRED</Text>
                </View>
              ) : !isStationBound ? (
                <View style={[styles.badgeUnbound, isKioskPortrait && styles.badgeKiosk]}>
                  <Text style={[styles.badgeUnboundText, isKioskPortrait && styles.badgeTextKiosk]}>UNBOUND</Text>
                </View>
              ) : null}
            </View>

            {/* Middle Title & Description */}
            <View style={[styles.cardBody, isKioskPortrait && styles.cardBodyKiosk]}>
              <Text
                style={[
                  styles.cardTitle,
                  isCompact && styles.cardTitleCompact,
                  isKioskPortrait && styles.cardTitleKiosk,
                  isNarrowPortraitTablet && styles.cardTitleNarrowKiosk,
                  isLargeKiosk && styles.cardTitleLargeKiosk,
                ]}
              >
                Pick Up Laundry
              </Text>
              <Text
                style={[
                  styles.cardSubtitle,
                  isKioskPortrait && styles.cardSubtitleKiosk,
                  isLargeKiosk && styles.cardSubtitleLargeKiosk,
                ]}
              >
                {!isReady
                  ? 'Technician machine setup required before accepting pickups.'
                  : 'Claim clean laundry with Face Scan or 6-digit PIN'}
              </Text>
            </View>

            {/* Bottom Floating Arrow Button */}
            <View style={styles.cardFooter}>
              <View
                style={[
                  styles.circleArrowBtn,
                  styles.pickupCircleArrow,
                  isKioskPortrait && styles.circleArrowBtnKiosk,
                  isLargeKiosk && styles.circleArrowBtnLargeKiosk,
                ]}
              >
                <Text
                  style={[
                    styles.circleArrowSymbol,
                    styles.pickupCircleArrowSymbol,
                    isKioskPortrait && styles.circleArrowSymbolKiosk,
                    isLargeKiosk && styles.circleArrowSymbolLargeKiosk,
                  ]}
                >
                  ›
                </Text>
              </View>
            </View>
          </TouchableOpacity>

        </View>

        {/* ------------------------------------------------------------- */}
        {/* 4 & 5. BOTTOM SECTION: "HOW DOES THIS WORK?" + FOOTER         */}
        {/* Anchored to the lower screen so there is no dead bottom gap   */}
        {/* ------------------------------------------------------------- */}
        <View style={[styles.bottomSection, isKioskPortrait && styles.bottomSectionKiosk]}>
          <View style={[styles.guideSection, isKioskPortrait && styles.guideSectionKiosk]}>
            
            <View style={styles.guideHeader}>
              <Text
                style={[
                  styles.guideTitle,
                  isKioskPortrait && styles.guideTitleKiosk,
                  isLargeKiosk && styles.guideTitleLargeKiosk,
                ]}
              >
                How Does This Work?
              </Text>
              <Text
                style={[
                  styles.guideSubtitle,
                  isKioskPortrait && styles.guideSubtitleKiosk,
                  isLargeKiosk && styles.guideSubtitleLargeKiosk,
                ]}
              >
                3 Simple Steps To Get Started
              </Text>
            </View>

            <View
              style={[
                styles.stepsRow,
                isCompact && styles.stepsRowCompact,
                isKioskPortrait && styles.stepsRowKiosk,
              ]}
            >
              
              {/* STEP 1: DROP OFF */}
              <View style={styles.stepCard}>
                <View
                  style={[
                    styles.stepImageFrame,
                    stepImageHeight !== null
                      ? { height: stepImageHeight, padding: 2 }
                      : styles.stepImageFrameSquare,
                  ]}
                >
                  <Image
                    source={step1DropoffImg}
                    style={styles.stepImage}
                    resizeMode={stepImageHeight !== null ? 'contain' : 'cover'}
                  />
                </View>
                <View style={[styles.stepCardFooter, isKioskPortrait && styles.stepCardFooterKiosk]}>
                  <Text
                    style={[
                      styles.stepCardTitle,
                      isKioskPortrait && styles.stepCardTitleKiosk,
                      isLargeKiosk && styles.stepCardTitleLargeKiosk,
                    ]}
                  >
                    Drop Off
                  </Text>
                </View>
              </View>

              {/* STEP 2: WASH & DRY CARE */}
              <View style={styles.stepCard}>
                <View
                  style={[
                    styles.stepImageFrame,
                    stepImageHeight !== null
                      ? { height: stepImageHeight, padding: 2 }
                      : styles.stepImageFrameSquare,
                  ]}
                >
                  <Image
                    source={step2WashDryImg}
                    style={styles.stepImage}
                    resizeMode={stepImageHeight !== null ? 'contain' : 'cover'}
                  />
                </View>
                <View style={[styles.stepCardFooter, isKioskPortrait && styles.stepCardFooterKiosk]}>
                  <Text
                    style={[
                      styles.stepCardTitle,
                      isKioskPortrait && styles.stepCardTitleKiosk,
                      isLargeKiosk && styles.stepCardTitleLargeKiosk,
                    ]}
                  >
                    Wash & Dry Care
                  </Text>
                </View>
              </View>

              {/* STEP 3: PICK UP */}
              <View style={styles.stepCard}>
                <View
                  style={[
                    styles.stepImageFrame,
                    stepImageHeight !== null
                      ? { height: stepImageHeight, padding: 2 }
                      : styles.stepImageFrameSquare,
                  ]}
                >
                  <Image
                    source={step3PickupImg}
                    style={styles.stepImage}
                    resizeMode={stepImageHeight !== null ? 'contain' : 'cover'}
                  />
                </View>
                <View style={[styles.stepCardFooter, isKioskPortrait && styles.stepCardFooterKiosk]}>
                  <Text
                    style={[
                      styles.stepCardTitle,
                      isKioskPortrait && styles.stepCardTitleKiosk,
                      isLargeKiosk && styles.stepCardTitleLargeKiosk,
                    ]}
                  >
                    Pick Up
                  </Text>
                </View>
              </View>

            </View>

          </View>

          {/* 5. FOOTER / QUIET STATUS BAR */}
          <View style={[styles.footerBar, isKioskPortrait && styles.footerBarKiosk]}>
            <Text
              style={[
                styles.footerText,
                isKioskPortrait && styles.footerTextKiosk,
                isLargeKiosk && styles.footerTextLargeKiosk,
              ]}
            >
              Powered by <Text style={styles.footerBrandText}>Grab n Go Bar</Text>
            </Text>
          </View>
        </View>

      </ScrollView>

      {/* ===================================================================== */}
      {/* DYNAMIC CUSTOMER SUPPORT & HOTLINE MODAL (Triggered by top-right "i") */}
      {/* ===================================================================== */}
      <Modal
        visible={isInfoModalVisible}
        transparent={true}
        animationType="fade"
        onRequestClose={function () { setIsInfoModalVisible(false); }}
      >
        <View
          style={styles.infoModalBackdrop}
          onTouchStart={onUserInteraction}
        >
          <View
            style={[
              styles.infoModalCard,
              isKioskPortrait && styles.infoModalCardKiosk,
            ]}
          >
            <View style={styles.infoModalAccentBar} />

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.infoModalScrollContent}
            >
              <View style={styles.infoModalHeader}>
                <View style={styles.infoModalHeaderTextWrap}>
                  <Text style={styles.infoModalEyebrow}>CUSTOMER SUPPORT &amp; HELP</Text>
                  <Text
                    style={[
                      styles.infoModalTitle,
                      isKioskPortrait && styles.infoModalTitleKiosk,
                    ]}
                  >
                    Need Assistance?
                  </Text>
                  <Text style={styles.infoModalSub}>
                    {operatorSupport.operatorName
                      ? operatorSupport.operatorName
                      : 'Grab n Go Bar Smart Laundry Locker'}
                  </Text>
                </View>

                <TouchableOpacity
                  style={styles.infoModalCloseX}
                  onPress={function () { setIsInfoModalVisible(false); }}
                  activeOpacity={0.75}
                >
                  <Text style={styles.infoModalCloseXText}>X</Text>
                </TouchableOpacity>
              </View>

              {/* Dynamic Operator Hotline & Mobile Contact Cards */}
              {(function () {
                const liveHotline = String(operatorSupport.hotline || '').trim();
                const liveMobile = String(operatorSupport.mobile || '').trim();
                const liveHours = String(operatorSupport.supportHours || '').trim();
                const liveAddress = String(operatorSupport.businessAddress || '').trim();
                const hasAnyLiveContact = Boolean(liveHotline || liveMobile);

                return (
                  <View style={styles.infoContactsStack}>
                    {Boolean(liveHotline) && (
                      <View style={styles.infoContactBoxPrimary}>
                        <Text style={styles.infoContactLabelPrimary}>SUPPORT HOTLINE</Text>
                        <Text
                          style={[
                            styles.infoContactNumberPrimary,
                            isKioskPortrait && styles.infoContactNumberKiosk,
                          ]}
                        >
                          {liveHotline}
                        </Text>
                      </View>
                    )}

                    {Boolean(liveMobile) && (
                      <View style={styles.infoContactBox}>
                        <Text style={styles.infoContactLabel}>MOBILE / SMS / VIBER</Text>
                        <Text
                          style={[
                            styles.infoContactNumber,
                            isKioskPortrait && styles.infoContactNumberKiosk,
                          ]}
                        >
                          {liveMobile}
                        </Text>
                      </View>
                    )}

                    {!hasAnyLiveContact && (
                      <View style={styles.infoContactBoxPrimary}>
                        <Text style={styles.infoContactLabelPrimary}>SUPPORT HOTLINE</Text>
                        <Text
                          style={[
                            styles.infoContactNumberPrimary,
                            isKioskPortrait && styles.infoContactNumberKiosk,
                          ]}
                        >
                          {ENV.supportHotline}
                        </Text>
                      </View>
                    )}

                    {(Boolean(liveHours) || Boolean(liveAddress)) && (
                      <View style={styles.infoMetaCard}>
                        {Boolean(liveHours) && (
                          <View style={styles.infoMetaRow}>
                            <Text style={styles.infoMetaLabel}>Support Hours</Text>
                            <Text style={styles.infoMetaValue}>{liveHours}</Text>
                          </View>
                        )}
                        {Boolean(liveAddress) && (
                          <View style={styles.infoMetaRow}>
                            <Text style={styles.infoMetaLabel}>Branch Location</Text>
                            <Text style={styles.infoMetaValue}>{liveAddress}</Text>
                          </View>
                        )}
                      </View>
                    )}
                  </View>
                );
              })()}

              {/* Quick Kiosk Guide */}
              <View style={styles.infoGuideCard}>
                <Text style={styles.infoGuideTitle}>Quick Guide</Text>
                <Text style={styles.infoGuideLine}>
                  1. Tap Drop Off Laundry, scan face or enter your mobile number, choose wash care, and close the locker door.
                </Text>
                <Text style={styles.infoGuideLine}>
                  2. Track your laundry anytime using the QR code shown after drop-off.
                </Text>
                <Text style={styles.infoGuideLine}>
                  3. Tap Pick Up Laundry when ready, verify via Face Scan or 6-digit PIN, pay via QR, and claim your clothes.
                </Text>
              </View>

              <Text style={styles.infoStationFoot}>
                Station: {operatorSupport.stationName ? operatorSupport.stationName + ' (' + stationId + ')' : stationId}
              </Text>
            </ScrollView>

            <View style={styles.infoModalFooter}>
              <TouchableOpacity
                style={[
                  styles.infoModalDoneBtn,
                  isKioskPortrait && styles.infoModalDoneBtnKiosk,
                ]}
                onPress={function () { setIsInfoModalVisible(false); }}
                activeOpacity={0.85}
              >
                <Text
                  style={[
                    styles.infoModalDoneBtnText,
                    isKioskPortrait && styles.infoModalDoneBtnTextKiosk,
                  ]}
                >
                  Close
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#fffaf5',
    position: 'relative',
    overflow: 'hidden',
  },
  ambientLayer: {
    ...StyleSheet.absoluteFillObject,
    overflow: 'hidden',
    zIndex: 0,
  },
  ambientGlowTop: {
    position: 'absolute',
    top: -180,
    right: -120,
    width: 460,
    height: 460,
    borderRadius: 230,
    backgroundColor: 'rgba(253, 186, 116, 0.22)',
  },
  ambientGlowBottom: {
    position: 'absolute',
    bottom: -200,
    left: -130,
    width: 520,
    height: 520,
    borderRadius: 260,
    backgroundColor: 'rgba(251, 146, 60, 0.16)',
  },
  soapBubble: {
    position: 'absolute',
    top: 0,
    overflow: 'hidden',
  },
  bubbleToneBright: {
    backgroundColor: 'rgba(251, 146, 60, 0.22)',
    borderWidth: 1.5,
    borderColor: 'rgba(249, 115, 22, 0.38)',
  },
  bubbleToneWarm: {
    backgroundColor: 'rgba(253, 186, 116, 0.24)',
    borderWidth: 1.5,
    borderColor: 'rgba(251, 146, 60, 0.34)',
  },
  bubbleToneSoft: {
    backgroundColor: 'rgba(254, 215, 170, 0.28)',
    borderWidth: 1.5,
    borderColor: 'rgba(251, 146, 60, 0.28)',
  },
  bubbleShineMain: {
    position: 'absolute',
    backgroundColor: 'rgba(255, 255, 255, 0.86)',
    transform: [{ rotate: '-32deg' }],
  },
  bubbleShineDot: {
    position: 'absolute',
    backgroundColor: 'rgba(255, 255, 255, 0.72)',
  },
  scrollView: {
    flex: 1,
    backgroundColor: 'transparent',
    zIndex: 1,
  },
  scrollContent: {
    paddingHorizontal: 28,
    paddingTop: 14,
    paddingBottom: 24,
    flexGrow: 1,
    justifyContent: 'space-between',
  },
  scrollContentCompact: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 20,
  },

  // -------------------------------------------------------------
  // 1. TOP BAR
  // -------------------------------------------------------------
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
  },
  brandContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 2,
  },
  brandLogoImage: {
    width: 155,
    height: 52,
  },
  brandLogoImageCompact: {
    width: 118,
    height: 40,
  },
  topRightControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  clockText: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '800',
    color: '#0f172a',
  },
  stationBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(255, 255, 255, 0.9)',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  liveDotWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  liveDotPulseRing: {
    position: 'absolute',
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#10b981',
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#10b981',
  },
  liveDotWarning: {
    backgroundColor: '#f59e0b',
  },
  stationBadgeText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '800',
    color: '#1e293b',
    letterSpacing: 0.3,
  },
  infoBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: '#1e293b',
  },

  // -------------------------------------------------------------
  // 2. HERO SECTION
  // -------------------------------------------------------------
  heroSection: {
    gap: 4,
    paddingTop: 6,
    paddingBottom: 0,
  },
  headline: {
    fontFamily: FONT_FAMILY,
    fontSize: 23,
    fontWeight: '900',
    color: '#0f172a',
    letterSpacing: -0.6,
  },
  headlineCompact: {
    fontSize: 19,
    letterSpacing: -0.4,
  },
  subHeadline: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '600',
    color: '#1e293b',
    textShadowColor: 'rgba(255, 250, 245, 0.92)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 6,
  },

  // -------------------------------------------------------------
  // 3. PRIMARY ACTION CARDS (EQUAL TOP & BOTTOM MARGINS)
  // -------------------------------------------------------------
  cardsRow: {
    flexDirection: 'row',
    gap: 16,
    marginTop: 20,
    marginBottom: 20,
  },
  cardsRowCompact: {
    gap: 10,
    marginTop: 14,
    marginBottom: 14,
  },
  actionCard: {
    flex: 1,
    minHeight: 180,
    borderRadius: 8,
    padding: 20,
    justifyContent: 'space-between',
    position: 'relative',
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.12,
    shadowRadius: 16,
    elevation: 4,
  },
  actionCardCompact: {
    padding: 14,
    minHeight: 160,
    borderRadius: 6,
  },
  dropoffCard: {
    backgroundColor: '#ea580c', // Solid 100% opaque Safety Orange
    opacity: 1,
  },
  pickupCard: {
    backgroundColor: '#059669', // Solid 100% opaque Emerald Green
    opacity: 1,
  },
  cardDisabled: {
    // Keep 100% opacity so animated background waves never bleed through the action buttons;
    // the UNBOUND / SETUP REQUIRED / STATION FULL badge and description communicate status clearly.
    opacity: 1,
  },
  cardAccentCircle: {
    position: 'absolute',
    top: -40,
    right: -40,
    width: 140,
    height: 140,
    borderRadius: 70,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
  },
  pickupAccentCircle: {
    backgroundColor: 'rgba(255, 255, 255, 0.1)',
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  cardIconBox: {
    width: 40,
    height: 40,
    borderRadius: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickupIconBox: {
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
  },
  cardIconBasket: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardIconLine: {
    width: 14,
    height: 2,
    backgroundColor: '#ffffff',
    borderRadius: 1,
    marginBottom: 2,
  },
  cardIconArrowDown: {
    alignItems: 'center',
  },
  cardIconSymbol: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '900',
    color: '#ffffff',
  },
  pickupIconSymbol: {
    color: '#ffffff',
  },
  badgeFull: {
    backgroundColor: '#b91c1c',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
  },
  badgeFullText: {
    fontFamily: FONT_FAMILY,
    fontSize: 10,
    fontWeight: '900',
    color: '#ffffff',
    letterSpacing: 0.5,
  },
  badgeSetup: {
    backgroundColor: '#b45309',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 5,
  },
  badgeSetupText: {
    fontFamily: FONT_FAMILY,
    fontSize: 10,
    fontWeight: '900',
    color: '#ffffff',
    letterSpacing: 0.5,
  },
  badgeUnbound: {
    backgroundColor: '#fef3c7',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 5,
  },
  badgeUnboundText: {
    fontFamily: FONT_FAMILY,
    fontSize: 10,
    fontWeight: '900',
    color: '#b45309',
    letterSpacing: 0.5,
  },
  badgeKiosk: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
  },
  badgeTextKiosk: {
    fontSize: 12,
  },
  cardBody: {
    gap: 6,
    marginVertical: 10,
  },
  cardTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 26,
    fontWeight: '900',
    color: '#ffffff',
    letterSpacing: -0.4,
  },
  cardTitleCompact: {
    fontSize: 20,
  },
  cardSubtitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '600',
    color: '#ffffff',
    lineHeight: 20,
  },
  cardFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  circleArrowBtn: {
    width: 32,
    height: 32,
    borderRadius: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  circleArrowSymbol: {
    fontFamily: FONT_FAMILY,
    fontSize: 20,
    fontWeight: '700',
    color: '#ffffff',
    marginTop: -2,
    marginLeft: 1,
  },
  pickupCircleArrow: {
    backgroundColor: 'rgba(255, 255, 255, 0.28)',
  },
  pickupCircleArrowSymbol: {
    color: '#ffffff',
  },

  // -------------------------------------------------------------
  // 4. "HOW DOES THIS WORK?" SECTION
  // -------------------------------------------------------------
  guideSection: {
    gap: 12,
    marginTop: 0,
    paddingTop: 0,
  },
  guideHeader: {
    gap: 2,
  },
  guideTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 22,
    fontWeight: '900',
    color: '#0f172a',
    letterSpacing: -0.4,
  },
  guideSubtitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '600',
    color: '#1e293b',
    textShadowColor: 'rgba(255, 250, 245, 0.92)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 6,
  },
  stepsRow: {
    flexDirection: 'row',
    gap: 14,
  },
  stepsRowCompact: {
    gap: 8,
  },
  stepCard: {
    flex: 1,
    backgroundColor: '#ffffff',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
    alignItems: 'center',
  },
  stepImageFrame: {
    width: '100%',
    backgroundColor: '#ffffff',
    overflow: 'hidden',
    borderTopLeftRadius: 6,
    borderTopRightRadius: 6,
    padding: 0,
  },
  stepImageFrameSquare: {
    aspectRatio: 1,
  },
  stepImage: {
    width: '100%',
    height: '100%',
  },
  stepCardFooter: {
    paddingVertical: 10,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ffffff',
    width: '100%',
    borderTopWidth: 1,
    borderTopColor: '#f8fafc',
  },
  stepCardTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    fontWeight: '800',
    color: '#0f172a',
    textAlign: 'center',
    letterSpacing: -0.2,
  },

  // -------------------------------------------------------------
  // 5. FOOTER & BOTTOM ANCHOR SECTION
  // -------------------------------------------------------------
  bottomSection: {
    marginTop: 'auto',
    paddingTop: 12,
  },
  bottomSectionKiosk: {
    paddingTop: 16,
  },
  footerBar: {
    alignItems: 'center',
    paddingTop: 16,
    paddingBottom: 6,
  },
  footerBarKiosk: {
    paddingTop: 18,
    paddingBottom: 8,
  },
  footerText: {
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '500',
    color: '#475569',
    letterSpacing: 0.3,
    textAlign: 'center',
    textShadowColor: 'rgba(255, 250, 245, 0.92)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 6,
  },
  footerBrandText: {
    fontFamily: FONT_FAMILY,
    fontWeight: '900',
    color: '#0f172a',
  },
  footerTextKiosk: {
    fontSize: 19,
  },
  footerTextLargeKiosk: {
    fontSize: 22,
  },

  // -------------------------------------------------------------
  // 6. TALL PORTRAIT KIOSK TABLET RESPONSIVE SCALES
  // -------------------------------------------------------------
  scrollContentKiosk: {
    paddingHorizontal: 36,
    paddingTop: 22,
    paddingBottom: 24,
    justifyContent: 'flex-start',
  },
  scrollContentLargeKiosk: {
    paddingHorizontal: 48,
    paddingTop: 32,
    paddingBottom: 32,
  },
  topBarKiosk: {
    paddingBottom: 16,
  },
  brandLogoImageKiosk: {
    width: 220,
    height: 72,
  },
  brandLogoImageLargeKiosk: {
    width: 280,
    height: 92,
  },
  topRightControlsKiosk: {
    gap: 14,
  },
  clockTextKiosk: {
    fontSize: 23,
  },
  clockTextLargeKiosk: {
    fontSize: 28,
  },
  stationBadgeKiosk: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 10,
    gap: 8,
  },
  liveDotKiosk: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  stationBadgeTextKiosk: {
    fontSize: 17,
  },
  stationBadgeTextLargeKiosk: {
    fontSize: 20,
  },
  infoBtnKiosk: {
    width: 44,
    height: 44,
    borderRadius: 10,
  },
  infoBtnLargeKiosk: {
    width: 52,
    height: 52,
  },
  infoBtnTextKiosk: {
    fontSize: 20,
  },
  infoBtnTextLargeKiosk: {
    fontSize: 24,
  },
  heroSectionKiosk: {
    gap: 8,
    paddingTop: 22,
    paddingBottom: 4,
  },
  headlineKiosk: {
    fontSize: 34,
    letterSpacing: -0.8,
  },
  headlineLargeKiosk: {
    fontSize: 44,
    letterSpacing: -1.0,
  },
  subHeadlineKiosk: {
    fontSize: 17,
  },
  subHeadlineLargeKiosk: {
    fontSize: 22,
  },
  cardsRowKiosk: {
    gap: 22,
    marginTop: 26,
    marginBottom: 24,
  },
  actionCardKiosk: {
    padding: 28,
    borderRadius: 14,
  },
  actionCardLargeKiosk: {
    padding: 36,
    borderRadius: 18,
  },
  cardAccentCircleKiosk: {
    width: 220,
    height: 220,
    borderRadius: 110,
    top: -65,
    right: -65,
  },
  cardIconBoxKiosk: {
    width: 60,
    height: 60,
    borderRadius: 12,
  },
  cardIconBoxLargeKiosk: {
    width: 76,
    height: 76,
    borderRadius: 14,
  },
  cardIconLineKiosk: {
    width: 22,
    height: 3,
    marginBottom: 4,
  },
  cardIconSymbolKiosk: {
    fontSize: 28,
  },
  cardIconSymbolLargeKiosk: {
    fontSize: 36,
  },
  cardBodyKiosk: {
    gap: 12,
    marginVertical: 18,
  },
  cardTitleKiosk: {
    fontSize: 38,
    lineHeight: 44,
    letterSpacing: -0.6,
  },
  cardTitleNarrowKiosk: {
    fontSize: 30,
    lineHeight: 36,
    letterSpacing: -0.5,
  },
  cardTitleLargeKiosk: {
    fontSize: 48,
    lineHeight: 54,
    letterSpacing: -0.8,
  },
  cardSubtitleKiosk: {
    fontSize: 20,
    lineHeight: 28,
  },
  cardSubtitleLargeKiosk: {
    fontSize: 25,
    lineHeight: 34,
  },
  circleArrowBtnKiosk: {
    width: 54,
    height: 54,
    borderRadius: 10,
  },
  circleArrowBtnLargeKiosk: {
    width: 68,
    height: 68,
    borderRadius: 12,
  },
  circleArrowSymbolKiosk: {
    fontSize: 36,
  },
  circleArrowSymbolLargeKiosk: {
    fontSize: 44,
  },
  guideSectionKiosk: {
    gap: 14,
  },
  guideTitleKiosk: {
    fontSize: 28,
  },
  guideTitleLargeKiosk: {
    fontSize: 34,
  },
  guideSubtitleKiosk: {
    fontSize: 18,
  },
  guideSubtitleLargeKiosk: {
    fontSize: 22,
  },
  stepsRowKiosk: {
    gap: 18,
  },
  stepCardFooterKiosk: {
    paddingVertical: 14,
  },
  stepCardTitleKiosk: {
    fontSize: 20,
  },
  stepCardTitleLargeKiosk: {
    fontSize: 24,
  },
  // Dynamic Customer Support & Hotline Modal Styles
  infoModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  infoModalCard: {
    width: '100%',
    maxWidth: 540,
    maxHeight: '88%',
    backgroundColor: COLORS.white,
    borderRadius: 18,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    elevation: 16,
  },
  infoModalCardKiosk: {
    maxWidth: 640,
    borderRadius: 22,
  },
  infoModalAccentBar: {
    height: 6,
    backgroundColor: COLORS.orange,
    width: '100%',
  },
  infoModalScrollContent: {
    padding: 24,
    gap: 16,
  },
  infoModalHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  infoModalHeaderTextWrap: {
    flex: 1,
  },
  infoModalEyebrow: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 1,
    color: COLORS.orange,
    marginBottom: 4,
  },
  infoModalTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 26,
    fontWeight: '900',
    color: COLORS.slate900,
  },
  infoModalTitleKiosk: {
    fontSize: 32,
  },
  infoModalSub: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '600',
    color: COLORS.slate600,
    marginTop: 4,
  },
  infoModalCloseX: {
    width: 44,
    height: 44,
    borderRadius: 10,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoModalCloseXText: {
    fontFamily: FONT_FAMILY,
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.slate700,
  },
  infoContactsStack: {
    gap: 12,
  },
  infoContactBoxPrimary: {
    backgroundColor: '#FFF7ED',
    borderWidth: 2,
    borderColor: '#FDBA74',
    borderRadius: 14,
    paddingVertical: 16,
    paddingHorizontal: 18,
  },
  infoContactLabelPrimary: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.8,
    color: '#C2410C',
    marginBottom: 4,
  },
  infoContactNumberPrimary: {
    fontFamily: FONT_FAMILY,
    fontSize: 28,
    fontWeight: '900',
    color: COLORS.slate900,
    letterSpacing: 0.4,
  },
  infoContactBox: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 14,
    paddingVertical: 14,
    paddingHorizontal: 18,
  },
  infoContactLabel: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.8,
    color: COLORS.slate600,
    marginBottom: 4,
  },
  infoContactNumber: {
    fontFamily: FONT_FAMILY,
    fontSize: 26,
    fontWeight: '900',
    color: COLORS.slate900,
    letterSpacing: 0.4,
  },
  infoContactNumberKiosk: {
    fontSize: 34,
  },
  infoMetaCard: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 14,
    gap: 10,
  },
  infoMetaRow: {
    gap: 2,
  },
  infoMetaLabel: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.slate500,
  },
  infoMetaValue: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.slate900,
  },
  infoGuideCard: {
    backgroundColor: '#F8FAFC',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 16,
    gap: 8,
  },
  infoGuideTitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.slate900,
    marginBottom: 2,
  },
  infoGuideLine: {
    fontFamily: FONT_FAMILY,
    fontSize: 15,
    lineHeight: 22,
    color: COLORS.slate700,
    fontWeight: '500',
  },
  infoStationFoot: {
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.slate500,
    textAlign: 'center',
  },
  infoModalFooter: {
    paddingHorizontal: 24,
    paddingBottom: 22,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  infoModalDoneBtn: {
    backgroundColor: COLORS.orange,
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoModalDoneBtnKiosk: {
    paddingVertical: 18,
  },
  infoModalDoneBtnText: {
    fontFamily: FONT_FAMILY,
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.white,
  },
  infoModalDoneBtnTextKiosk: {
    fontSize: 22,
  },
});
