import React from 'react';
import * as ReactNative from 'react-native';
import {
  NativeModules,
  DeviceEventEmitter,
  Platform,
  View,
  Text,
  StyleSheet,
} from 'react-native';
import { COLORS } from '../theme/colors';

const { FaceScanModule } = NativeModules || {};

let NativeFaceScanPreview = null;
if (
  Platform.OS === 'android' &&
  typeof ReactNative.requireNativeComponent === 'function'
) {
  try {
    NativeFaceScanPreview = ReactNative.requireNativeComponent('FaceScanPreviewView');
  } catch (err) {
    NativeFaceScanPreview = null;
  }
}

export function isNativeFaceScanSupported() {
  return Boolean(
    Platform.OS === 'android' &&
      NativeFaceScanPreview &&
      FaceScanModule &&
      typeof FaceScanModule.captureFaceEmbedding === 'function'
  );
}

export async function getFaceCameraStatus() {
  if (FaceScanModule && typeof FaceScanModule.getCameraStatus === 'function') {
    return await FaceScanModule.getCameraStatus();
  }
  return { ready: false, label: 'Native camera unavailable' };
}

export async function switchFaceCamera() {
  if (FaceScanModule && typeof FaceScanModule.switchCamera === 'function') {
    return await FaceScanModule.switchCamera();
  }
  return false;
}

// Cancels an active auto-scan session cleanly when leaving the screen or switching to PIN/Manual.
// Think of this like calling AbortController.abort() on a pending fetch() in Vanilla JS.
export async function cancelFaceScan() {
  if (FaceScanModule && typeof FaceScanModule.cancelFaceScan === 'function') {
    try {
      return await FaceScanModule.cancelFaceScan();
    } catch (err) {
      return false;
    }
  }
  return false;
}

// Subscribes to live native face detection updates ('NO_FACE', 'ALIGN_FACE', 'PLEASE_BLINK', etc.).
// Works like window.addEventListener('FaceScanStatus', handler) and returns a cleanup function.
export function subscribeFaceScanStatus(onStatusChange) {
  if (
    Platform.OS !== 'android' ||
    !DeviceEventEmitter ||
    typeof DeviceEventEmitter.addListener !== 'function' ||
    typeof onStatusChange !== 'function'
  ) {
    return function () {};
  }

  const subscription = DeviceEventEmitter.addListener('FaceScanStatus', function (event) {
    if (event && typeof event === 'object') {
      onStatusChange(event);
    }
  });

  return function () {
    if (subscription && typeof subscription.remove === 'function') {
      subscription.remove();
    }
  };
}

// Calls the Android native Camera2/UVC + ML Kit + MobileFaceNet bridge.
// Never fabricates deterministic fallback biometric vectors.
export async function captureFaceEmbedding() {
  if (FaceScanModule && typeof FaceScanModule.captureFaceEmbedding === 'function') {
    return await FaceScanModule.captureFaceEmbedding();
  }
  const isDevMode = typeof __DEV__ !== 'undefined' && __DEV__;
  if (!isDevMode) {
    throw new Error('Face scan biometric capture is unavailable without native kiosk hardware.');
  }
  throw new Error('Face scan requires the Android kiosk native camera module.');
}

export function FaceScanCameraPreview({ style }) {
  if (NativeFaceScanPreview) {
    return <NativeFaceScanPreview style={[styles.nativePreview, style]} />;
  }

  return (
    <View style={[styles.webFallback, style]}>
      <Text style={styles.webFallbackTitle}>Camera Preview Unavailable</Text>
      <Text style={styles.webFallbackSub}>
        Face Scan is only available on the Android kiosk hardware.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  nativePreview: {
    width: '100%',
    height: '100%',
  },
  webFallback: {
    width: '100%',
    height: '100%',
    backgroundColor: COLORS.slate900,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  webFallbackTitle: {
    color: COLORS.white,
    fontSize: 15,
    fontWeight: '800',
    marginBottom: 6,
  },
  webFallbackSub: {
    color: COLORS.slate400,
    fontSize: 12,
    textAlign: 'center',
  },
});
