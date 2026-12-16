import React, { useState, useEffect, useRef } from 'react';
import { View, Text, Image, TouchableOpacity, Modal, StyleSheet } from 'react-native';
import { AdVideoPlayer } from '../components/AdVideoPlayer';
import { resolveKioskMediaUrl } from '../services/api';

// ==============================================================================
// REACT NATIVE COMPONENT: IdleAdOverlay
// Full-screen kiosk screensaver displaying Operator-uploaded images & videos.
//
// In Vanilla JS Analogy:
//   - Works like a slideshow timer (`setTimeout`) + <video onended="nextSlide()">
//     layered over the screen whenever `visible` is true.
//   - Touching anywhere on the screen fires `onDismiss()` (like clicking to wake
//     up a kiosk screensaver) and returns the customer immediately to HomeScreen.
// ==============================================================================
export function IdleAdOverlay(props) {
  const visible = Boolean(props.visible);
  const ads = Array.isArray(props.ads) ? props.ads : [];
  const onDismiss = props.onDismiss;

  // useState tracks which slide index (0, 1, 2...) is currently playing on screen.
  const [activeIndex, setActiveIndex] = useState(0);
  const failedCountRef = useRef(0);

  // Reset back to slide 0 whenever the screensaver opens or playlist updates.
  useEffect(function () {
    if (visible) {
      setActiveIndex(0);
      failedCountRef.current = 0;
    }
  }, [visible, ads.length]);

  const safeIndex = ads.length > 0 ? activeIndex % ads.length : 0;
  const currentAd = ads.length > 0 ? ads[safeIndex] : null;
  const currentMediaUrl = currentAd ? resolveKioskMediaUrl(currentAd.mediaUrl) : '';

  function advanceToNextAd() {
    if (ads.length <= 1) {
      return;
    }
    setActiveIndex(function (prev) {
      return (prev + 1) % ads.length;
    });
  }

  function handleMediaError() {
    failedCountRef.current = failedCountRef.current + 1;
    // If every ad in the playlist fails to load, dismiss back to Home safely.
    if (failedCountRef.current >= ads.length) {
      if (onDismiss) {
        onDismiss();
      }
      return;
    }
    advanceToNextAd();
  }

  // For image ads when there are 2+ slides, schedule a timer for `displayDurationSec`.
  useEffect(function () {
    if (!visible || !currentAd || ads.length <= 1) {
      return;
    }
    if (currentAd.mediaType === 'video') {
      return;
    }

    const seconds = Number(currentAd.displayDurationSec || 8);
    const delayMs = Math.max(3, Math.min(120, seconds)) * 1000;

    const slideTimer = setTimeout(function () {
      advanceToNextAd();
    }, delayMs);

    return function () {
      clearTimeout(slideTimer);
    };
  }, [visible, safeIndex, ads.length]);

  if (!visible || !currentAd || !currentMediaUrl) {
    return null;
  }

  const isVideo = currentAd.mediaType === 'video';
  const isSingleSlide = ads.length === 1;

  return (
    <Modal
      visible={visible}
      animationType="fade"
      transparent={false}
      onRequestClose={onDismiss}
    >
      <TouchableOpacity
        activeOpacity={1}
        onPress={onDismiss}
        style={styles.backdrop}
      >
        <View style={styles.mediaStage}>
          {isVideo && (
            <AdVideoPlayer
              sourceUri={currentMediaUrl}
              loop={isSingleSlide}
              onEnd={advanceToNextAd}
              onError={handleMediaError}
            />
          )}

          {!isVideo && (
            <Image
              source={{ uri: currentMediaUrl }}
              style={styles.imageSlide}
              resizeMode="contain"
              onError={handleMediaError}
            />
          )}
        </View>

        <View style={styles.wakeBannerWrap} pointerEvents="none">
          <View style={styles.wakePill}>
            <Text style={styles.wakeText}>Tap anywhere to start Drop-Off or Pick-Up</Text>
          </View>
        </View>
      </TouchableOpacity>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: '#000000',
    justifyContent: 'center',
    alignItems: 'center',
  },
  mediaStage: {
    flex: 1,
    width: '100%',
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
  imageSlide: {
    width: '100%',
    height: '100%',
  },
  wakeBannerWrap: {
    position: 'absolute',
    bottom: 28,
    left: 20,
    right: 20,
    alignItems: 'center',
  },
  wakePill: {
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.25)',
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 999,
  },
  wakeText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
});
