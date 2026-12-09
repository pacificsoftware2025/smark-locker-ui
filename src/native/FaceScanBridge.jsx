import React from 'react';
import * as ReactNative from 'react-native';
import {
  NativeModules,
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
  return { ready: true, label: 'Web Simulator Mode' };
}

export async function switchFaceCamera() {
  if (FaceScanModule && typeof FaceScanModule.switchCamera === 'function') {
    return await FaceScanModule.switchCamera();
  }
  return true;
}

export async function captureFaceEmbedding() {
  if (FaceScanModule && typeof FaceScanModule.captureFaceEmbedding === 'function') {
    return await FaceScanModule.captureFaceEmbedding();
  }
  // Web / simulator fallback vector (128-dim normalized)
  const sim = new Array(128).fill(0).map(function (_, idx) {
    return Number((Math.sin(idx + 1) * 0.08).toFixed(5));
  });
  return { embedding: sim, cameraMode: 'Web Simulator' };
}

export function FaceScanCameraPreview({ style }) {
  if (NativeFaceScanPreview) {
    return <NativeFaceScanPreview style={[styles.nativePreview, style]} />;
  }

  return (
    <View style={[styles.webFallback, style]}>
      <Text style={styles.webFallbackTitle}>Camera Preview (Web Preview)</Text>
      <Text style={styles.webFallbackSub}>
        On the Android kiosk, live Camera2 / USB UVC feed renders here.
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
