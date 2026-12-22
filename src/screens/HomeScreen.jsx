import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Alert,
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

export function HomeScreen(props) {
  const onStartDropoff = props.onStartDropoff;
  const onStartPickup = props.onStartPickup;
  const onOpenAdmin = props.onOpenAdmin;
  const onNeedHelp = props.onNeedHelp;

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

    const rawStep = Math.round(screenHeight * 0.16);
    stepImageHeight = Math.max(145, Math.min(280, rawStep));
  }

  const [currentTime, setCurrentTime] = useState('');
  const [adminTapCount, setAdminTapCount] = useState(0);
  const lastTapRef = useRef(0);

  // Animated.Value works like a smooth CSS @keyframes driver in Vanilla JS,
  // running on Android's native GPU thread (60fps) without re-rendering React state.
  const wavePrimaryAnim = useRef(new Animated.Value(0)).current;
  const waveSecondaryAnim = useRef(new Animated.Value(0)).current;
  const onlinePulseAnim = useRef(new Animated.Value(0)).current;

  useEffect(function () {
    const useNative = Platform.OS !== 'web';

    const waveOneLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(wavePrimaryAnim, {
          toValue: 1,
          duration: 3600,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: useNative,
        }),
        Animated.timing(wavePrimaryAnim, {
          toValue: 0,
          duration: 3600,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: useNative,
        }),
      ])
    );

    const waveTwoLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(waveSecondaryAnim, {
          toValue: 1,
          duration: 4600,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: useNative,
        }),
        Animated.timing(waveSecondaryAnim, {
          toValue: 0,
          duration: 4600,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: useNative,
        }),
      ])
    );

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

    waveOneLoop.start();
    waveTwoLoop.start();
    pulseLoop.start();

    return function () {
      waveOneLoop.stop();
      waveTwoLoop.stop();
      pulseLoop.stop();
    };
  }, [wavePrimaryAnim, waveSecondaryAnim, onlinePulseAnim]);

  // Responsive wave dome geometry scaled to current screen dimensions so the wave motion
  // is unmistakably visible across the top, middle, and bottom of bright kiosk tablets.
  const topWaveWidth = Math.max(640, Math.round(screenWidth * 1.95));
  const topWaveHeight = Math.max(460, Math.round(screenWidth * 1.25));
  const topWaveDrop = Math.round(screenHeight * 0.22);
  const midRibbonWidth = Math.max(580, Math.round(screenWidth * 1.7));
  const midRibbonHeight = Math.max(240, Math.round(screenHeight * 0.24));
  const bottomWaveWidth = Math.max(760, Math.round(screenWidth * 2.25));
  const bottomWaveHeight = Math.max(600, Math.round(screenWidth * 1.6));
  const bottomWaveRise = Math.round(screenHeight * 0.34);

  const topWaveTransform = {
    transform: [
      {
        translateX: wavePrimaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [-65, 65],
        }),
      },
      {
        translateY: wavePrimaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [-14, 18],
        }),
      },
      {
        rotate: wavePrimaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: ['-5deg', '5deg'],
        }),
      },
    ],
  };

  const midWaveTransform = {
    transform: [
      {
        translateX: waveSecondaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [70, -70],
        }),
      },
      {
        translateY: waveSecondaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [20, -20],
        }),
      },
      {
        rotate: waveSecondaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: ['-7deg', '5deg'],
        }),
      },
    ],
  };

  const bottomBackWaveTransform = {
    transform: [
      {
        translateX: wavePrimaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [-78, 78],
        }),
      },
      {
        translateY: wavePrimaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [14, -22],
        }),
      },
      {
        rotate: wavePrimaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: ['-6deg', '6deg'],
        }),
      },
    ],
  };

  const bottomFrontWaveTransform = {
    transform: [
      {
        translateX: waveSecondaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [82, -82],
        }),
      },
      {
        translateY: waveSecondaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [-16, 18],
        }),
      },
      {
        rotate: waveSecondaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: ['6deg', '-6deg'],
        }),
      },
    ],
  };

  const bottomCrestWaveTransform = {
    transform: [
      {
        translateX: wavePrimaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [54, -54],
        }),
      },
      {
        translateY: wavePrimaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [-10, 14],
        }),
      },
      {
        rotate: wavePrimaryAnim.interpolate({
          inputRange: [0, 1],
          outputRange: ['4deg', '-4deg'],
        }),
      },
    ],
  };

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

  function promptSetupRequired() {
    if (!isStationBound && isConfigured) {
      Alert.alert(
        'Remote Pairing Required',
        `Station ${stationId} is set up locally but has not been paired yet. Please assign and bind this locker in the Super Admin Portal.`,
        [{ text: 'OK' }]
      );
      return;
    }
    Alert.alert(
      'Machine Setup Required',
      'This locker station has not been provisioned yet. Please contact a technician or tap "Open Setup" to configure.',
      [
        { text: 'Open Setup', onPress: () => { if (onOpenAdmin) onOpenAdmin(); } },
        { text: 'Cancel', style: 'cancel' },
      ]
    );
  }

  // Drop-off validation handler
  function handleDropoffPress() {
    if (isUnprovisioned) {
      promptSetupRequired();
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
      promptSetupRequired();
      return;
    }
    if (onStartPickup) {
      onStartPickup();
    }
  }

  // Need help / info modal trigger
  function handleHelpPress() {
    if (onNeedHelp) {
      onNeedHelp();
      return;
    }
    Alert.alert(
      'Kiosk Information & Help',
      `Welcome to Grab n Go Bar Smart Laundry Locker.\n\n` +
      `How to use:\n` +
      `1. Drop Off: Deposit dirty clothes, choose wash preferences, and close the locker door.\n` +
      `2. Processing: Your clothes are washed, dried, and folded at our central facility.\n` +
      `3. Pick Up: Tap 'Pick Up' and enter the 6-digit claim PIN received via SMS.\n\n` +
      `Station ID: ${stationId}\n` +
      `Need immediate assistance? Call customer support: 0917-888-LOCK.`,
      [{ text: 'Close', style: 'cancel' }]
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      {/* Living Ambient Wave Backdrop (GPU-animated, clearly visible and non-interactive) */}
      <View pointerEvents="none" style={styles.ambientLayer}>
        {/* Upper sweeping warm orange wave */}
        <Animated.View
          style={[
            styles.ambientOrbOrange,
            {
              width: topWaveWidth,
              height: topWaveHeight,
              borderRadius: Math.round(topWaveWidth * 0.45),
              top: -(topWaveHeight - topWaveDrop),
              left: -Math.round((topWaveWidth - screenWidth) * 0.45),
            },
            topWaveTransform,
          ]}
        />

        {/* Mid flowing emerald ribbon peeking cleanly across the middle canvas */}
        <Animated.View
          style={[
            styles.ambientOrbEmerald,
            {
              width: midRibbonWidth,
              height: midRibbonHeight,
              borderRadius: Math.round(midRibbonHeight * 0.9),
              top: Math.round(screenHeight * 0.46),
              left: -Math.round((midRibbonWidth - screenWidth) * 0.5),
            },
            midWaveTransform,
          ]}
        />

        {/* Bottom rolling orange wave crest */}
        <Animated.View
          style={[
            styles.ambientWaveBack,
            {
              width: bottomWaveWidth,
              height: bottomWaveHeight,
              borderRadius: Math.round(bottomWaveWidth * 0.42),
              bottom: -(bottomWaveHeight - bottomWaveRise),
              left: -Math.round((bottomWaveWidth - screenWidth) * 0.52),
            },
            bottomBackWaveTransform,
          ]}
        />

        {/* Bottom rolling emerald counter-wave crest */}
        <Animated.View
          style={[
            styles.ambientWaveFront,
            {
              width: bottomWaveWidth,
              height: bottomWaveHeight,
              borderRadius: Math.round(bottomWaveWidth * 0.40),
              bottom: -(bottomWaveHeight - Math.round(bottomWaveRise * 0.80)),
              right: -Math.round((bottomWaveWidth - screenWidth) * 0.48),
            },
            bottomFrontWaveTransform,
          ]}
        />

        {/* Lower foreground amber swell */}
        <Animated.View
          style={[
            styles.ambientWaveCrest,
            {
              width: bottomWaveWidth,
              height: bottomWaveHeight,
              borderRadius: Math.round(bottomWaveWidth * 0.44),
              bottom: -(bottomWaveHeight - Math.round(bottomWaveRise * 0.52)),
              left: -Math.round((bottomWaveWidth - screenWidth) * 0.46),
            },
            bottomCrestWaveTransform,
          ]}
        />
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
            activeOpacity={isStationFull || isUnprovisioned ? 0.7 : 0.88}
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
            activeOpacity={isUnprovisioned ? 0.7 : 0.88}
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
                      ? { height: stepImageHeight, padding: 6 }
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
                      ? { height: stepImageHeight, padding: 6 }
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
                      ? { height: stepImageHeight, padding: 6 }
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
            <Text style={[styles.footerText, isKioskPortrait && styles.footerTextKiosk]}>
              Powered by <Text style={{ fontWeight: '800', color: COLORS.slate700 }}>Grab n Go Bar</Text>
            </Text>
          </View>
        </View>

      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#fff9f5',
    position: 'relative',
    overflow: 'hidden',
  },
  ambientLayer: {
    ...StyleSheet.absoluteFillObject,
    overflow: 'hidden',
    zIndex: 0,
  },
  ambientOrbOrange: {
    position: 'absolute',
    backgroundColor: 'rgba(251, 146, 60, 0.22)',
    borderBottomWidth: 2,
    borderColor: 'rgba(234, 88, 12, 0.24)',
  },
  ambientOrbEmerald: {
    position: 'absolute',
    backgroundColor: 'rgba(16, 185, 129, 0.16)',
    borderTopWidth: 2,
    borderBottomWidth: 2,
    borderColor: 'rgba(5, 150, 105, 0.22)',
  },
  ambientWaveBack: {
    position: 'absolute',
    backgroundColor: 'rgba(234, 88, 12, 0.18)',
    borderTopWidth: 2.5,
    borderColor: 'rgba(234, 88, 12, 0.34)',
  },
  ambientWaveFront: {
    position: 'absolute',
    backgroundColor: 'rgba(5, 150, 105, 0.17)',
    borderTopWidth: 2.5,
    borderColor: 'rgba(16, 185, 129, 0.34)',
  },
  ambientWaveCrest: {
    position: 'absolute',
    backgroundColor: 'rgba(251, 146, 60, 0.20)',
    borderTopWidth: 2,
    borderColor: 'rgba(255, 255, 255, 0.55)',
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
    fontWeight: '700',
    color: '#334155',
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
    color: '#475569',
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
    color: '#64748b',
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
    fontWeight: '500',
    color: '#64748b',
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
    fontSize: 19,
    fontWeight: '900',
    color: '#0f172a',
    letterSpacing: -0.4,
  },
  guideSubtitle: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '500',
    color: '#64748b',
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
    fontSize: 13,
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
    paddingTop: 28,
  },
  footerBar: {
    alignItems: 'center',
    paddingTop: 18,
    paddingBottom: 6,
  },
  footerBarKiosk: {
    paddingTop: 22,
    paddingBottom: 8,
  },
  footerText: {
    fontFamily: FONT_FAMILY,
    fontSize: 12,
    fontWeight: '600',
    color: '#94a3b8',
    letterSpacing: 0.3,
    textAlign: 'center',
  },
  footerTextKiosk: {
    fontSize: 14,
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
    fontSize: 22,
  },
  guideTitleLargeKiosk: {
    fontSize: 28,
  },
  guideSubtitleKiosk: {
    fontSize: 14,
  },
  guideSubtitleLargeKiosk: {
    fontSize: 18,
  },
  stepsRowKiosk: {
    gap: 18,
  },
  stepCardFooterKiosk: {
    paddingVertical: 12,
  },
  stepCardTitleKiosk: {
    fontSize: 15,
  },
  stepCardTitleLargeKiosk: {
    fontSize: 19,
  },
});
