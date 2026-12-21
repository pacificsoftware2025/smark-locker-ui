import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  Image,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
} from 'react-native';
import { AdVideoPlayer } from '../components/AdVideoPlayer';
import { resolveKioskMediaUrl } from '../services/api';
import { LoggerService } from '../services/logger';

// ==============================================================================
// REACT NATIVE COMPONENT: IdleAdOverlay
// Full-screen kiosk screensaver displaying Operator-uploaded images & videos.
//
// In Vanilla JS Analogy:
//   - Works like a fixed full-screen overlay (`position: fixed; inset: 0; z-index: 9999`)
//     with a slideshow timer (`setTimeout`) + <video onended="nextSlide()">.
//   - Rendering as an inline full-screen overlay (instead of an Android Dialog Modal)
//     keeps Kiosk Lock Task Mode intact without flashing the status/nav bars and lets
//     TextureView hardware-accelerated video play smoothly.
// ==============================================================================
export function IdleAdOverlay(props) {
  const visible = Boolean(props.visible);
  const ads = Array.isArray(props.ads) ? props.ads : [];
  const onDismiss = props.onDismiss;

  // useState tracks which slide index (0, 1, 2...) is currently playing on screen.
  const [activeIndex, setActiveIndex] = useState(0);
  const [isLoadingMedia, setIsLoadingMedia] = useState(true);
  const failedCountRef = useRef(0);

  // Reset back to slide 0 whenever the screensaver opens or playlist updates.
  useEffect(function () {
    if (visible) {
      setActiveIndex(0);
      setIsLoadingMedia(true);
      failedCountRef.current = 0;
    }
  }, [visible, ads.length]);

  const safeIndex = ads.length > 0 ? activeIndex % ads.length : 0;
  const currentAd = ads.length > 0 ? ads[safeIndex] : null;
  const currentMediaUrl = currentAd ? resolveKioskMediaUrl(currentAd.mediaUrl) : '';

  useEffect(function () {
    if (visible && currentMediaUrl) {
      setIsLoadingMedia(true);
    }
  }, [visible, currentMediaUrl]);

  function advanceToNextAd() {
    if (ads.length <= 1) {
      return;
    }
    setActiveIndex(function (prev) {
      return (prev + 1) % ads.length;
    });
  }

  function handleMediaReady() {
    setIsLoadingMedia(false);
    failedCountRef.current = 0;
  }

  function handleMediaError(reason) {
    const detail = typeof reason === 'string' && reason.trim() ? reason.trim() : 'Failed to load media file';
    const adLabel = currentAd && currentAd.title ? currentAd.title : 'Ad #' + (safeIndex + 1);
    LoggerService.addLog(
      'WARN',
      'MEDIA_ADS',
      `Skipped idle ad "${adLabel}" (${currentMediaUrl}): ${detail}`
    );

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
      return undefined;
    }
    if (currentAd.mediaType === 'video') {
      return undefined;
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
    <View style={styles.fullScreenOverlay}>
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
              onReady={handleMediaReady}
              onEnd={advanceToNextAd}
              onError={handleMediaError}
            />
          )}

          {!isVideo && (
            <Image
              source={{ uri: currentMediaUrl }}
              style={styles.imageSlide}
              resizeMode="contain"
              onLoad={handleMediaReady}
              onError={function () {
                handleMediaError('Image could not be loaded from server (check if file exists).');
              }}
            />
          )}

          {isLoadingMedia && (
            <View pointerEvents="none" style={styles.loadingOverlay}>
              <ActivityIndicator size="large" color="#ffffff" />
              <Text style={styles.loadingText}>Loading advertisement...</Text>
            </View>
          )}
        </View>

        <View style={styles.wakeBannerWrap} pointerEvents="none">
          <View style={styles.wakePill}>
            <Text style={styles.wakeText}>Tap anywhere to start Drop-Off or Pick-Up</Text>
          </View>
        </View>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  fullScreenOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 9999,
    elevation: 9999,
    backgroundColor: '#000000',
  },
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
    position: 'relative',
  },
  imageSlide: {
    width: '100%',
    height: '100%',
  },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  loadingText: {
    color: '#e2e8f0',
    fontSize: 16,
    fontWeight: '700',
  },
  wakeBannerWrap: {
    position: 'absolute',
    bottom: 34,
    left: 20,
    right: 20,
    alignItems: 'center',
  },
  wakePill: {
    backgroundColor: 'rgba(15, 23, 42, 0.82)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.28)',
    paddingHorizontal: 26,
    paddingVertical: 14,
    borderRadius: 999,
  },
  wakeText: {
    color: '#ffffff',
    fontSize: 18,
    fontWeight: '800',
    textAlign: 'center',
  },
});
