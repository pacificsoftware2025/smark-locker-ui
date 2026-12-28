import React, { useEffect, useRef, useState } from 'react';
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

// Look up `requireNativeComponent` dynamically on the react-native module object so
// Vite/Rollup does not warn about a missing named export on `react-native-web` during
// `npm run build:web`, while React Native Android still loads `FaceScanPreviewView` identically.
// In Vanilla JS: like accessing `moduleObj[methodName]` instead of `moduleObj.methodName`.
let NativeFaceScanPreview = null;
if (Platform.OS === 'android') {
  try {
    const nativeComponentLoaderKey = ['require', 'NativeComponent'].join('');
    const loadNativeComponent = ReactNative[nativeComponentLoaderKey];
    if (typeof loadNativeComponent === 'function') {
      NativeFaceScanPreview = loadNativeComponent('FaceScanPreviewView');
    }
  } catch (err) {
    NativeFaceScanPreview = null;
  }
}

// Dev-only web preview flag: TRUE only during `npm run web` on localhost.
// Strictly FALSE in production web builds (`npm run build:web`) and Android APKs.
export function isWebFaceScanPreviewMode() {
  const isDevBuild = typeof __DEV__ !== 'undefined' && __DEV__ === true;
  const isLocalHost =
    typeof window !== 'undefined' &&
    window.location &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
  return Boolean(Platform.OS === 'web' && isDevBuild && isLocalHost);
}

// In-memory listener & timer state used ONLY during local Chrome UI preview
const webPreviewListeners = new Set();
let webPreviewTimers = [];
let webPreviewResolveActive = null;
let webPreviewRejectActive = null;

function emitWebPreviewStatus(status, message) {
  webPreviewListeners.forEach(function (listener) {
    try {
      listener({ status: status, message: message });
    } catch (err) {
      // ignore listener errors in dev preview
    }
  });
}

function clearWebPreviewSession(shouldRejectCancelled) {
  for (let i = 0; i < webPreviewTimers.length; i += 1) {
    clearTimeout(webPreviewTimers[i]);
  }
  webPreviewTimers = [];
  webPreviewResolveActive = null;

  if (shouldRejectCancelled && webPreviewRejectActive) {
    const rejectFn = webPreviewRejectActive;
    webPreviewRejectActive = null;
    rejectFn(new Error('SCAN_CANCELLED'));
  } else {
    webPreviewRejectActive = null;
  }
}

// Dev-only localhost helper: manually triggers the preview blink -> captured flow
// so Chrome never falsely says "Face captured" when no face is in front of the webcam.
export function triggerWebPreviewFaceCapture() {
  if (!isWebFaceScanPreviewMode() || !webPreviewResolveActive) {
    return;
  }
  const resolveFn = webPreviewResolveActive;
  for (let i = 0; i < webPreviewTimers.length; i += 1) {
    clearTimeout(webPreviewTimers[i]);
  }
  webPreviewTimers = [];

  emitWebPreviewStatus('PLEASE_BLINK', 'Please blink once');
  webPreviewTimers.push(
    setTimeout(function () {
      emitWebPreviewStatus('CAPTURING', 'Hold still — capturing...');
    }, 900)
  );
  webPreviewTimers.push(
    setTimeout(function () {
      emitWebPreviewStatus('SUCCESS', 'Face captured!');
      clearWebPreviewSession(false);
      resolveFn({
        embedding: null,
        isWebPreview: true,
        cameraMode: 'Web Dev Preview',
      });
    }, 1700)
  );
}

export function isNativeFaceScanSupported() {
  if (isWebFaceScanPreviewMode()) {
    return true;
  }
  return Boolean(
    Platform.OS === 'android' &&
      NativeFaceScanPreview &&
      FaceScanModule &&
      typeof FaceScanModule.captureFaceEmbedding === 'function'
  );
}

export async function getFaceCameraStatus() {
  if (isWebFaceScanPreviewMode()) {
    return { ready: true, label: 'Web Dev Preview' };
  }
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
  if (isWebFaceScanPreviewMode()) {
    clearWebPreviewSession(true);
    return true;
  }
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
  if (typeof onStatusChange !== 'function') {
    return function () {};
  }

  if (isWebFaceScanPreviewMode()) {
    webPreviewListeners.add(onStatusChange);
    return function () {
      webPreviewListeners.delete(onStatusChange);
    };
  }

  if (
    Platform.OS !== 'android' ||
    !DeviceEventEmitter ||
    typeof DeviceEventEmitter.addListener !== 'function'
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
// On localhost dev web preview only, steps through the live prompt states so you can inspect
// the full-page UI and post-scan Contact/Privacy modal without generating fake biometrics.
export async function captureFaceEmbedding() {
  if (FaceScanModule && typeof FaceScanModule.captureFaceEmbedding === 'function') {
    return await FaceScanModule.captureFaceEmbedding();
  }

  if (isWebFaceScanPreviewMode()) {
    clearWebPreviewSession(true);
    return await new Promise(function (resolve, reject) {
      webPreviewResolveActive = resolve;
      webPreviewRejectActive = reject;
      // Stay cleanly in waiting state until the developer explicitly clicks "Simulate Scan (Web Dev)"
      // so localhost preview NEVER falsely claims a face was captured with an empty camera.
      emitWebPreviewStatus('NO_FACE', 'Position your face in the frame');
    });
  }

  throw new Error('Face scan biometric capture is unavailable without native kiosk hardware.');
}

// Dev-only live webcam preview element for Chrome (`localhost:5173`)
function WebDevCameraPreview({ style }) {
  const videoRef = useRef(null);
  const [cameraError, setCameraError] = useState('');

  useEffect(function () {
    let activeStream = null;
    let isMounted = true;

    async function startWebcam() {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        if (isMounted) {
          setCameraError('No PC webcam available (UI Preview Mode)');
        }
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user' },
          audio: false,
        });
        if (!isMounted) {
          stream.getTracks().forEach(function (track) {
            track.stop();
          });
          return;
        }
        activeStream = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
      } catch (err) {
        if (isMounted) {
          setCameraError('PC webcam permission denied or unavailable (UI Preview Mode)');
        }
      }
    }

    startWebcam();

    return function () {
      isMounted = false;
      if (activeStream) {
        activeStream.getTracks().forEach(function (track) {
          track.stop();
        });
      }
    };
  }, []);

  if (cameraError !== '') {
    return (
      <View style={[styles.webFallback, style]}>
        <Text style={styles.webFallbackTitle}>Web Dev Camera Preview</Text>
        <Text style={styles.webFallbackSub}>{cameraError}</Text>
      </View>
    );
  }

  return (
    <View style={[styles.webVideoWrap, style]}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          transform: 'scaleX(-1)',
        }}
      />
    </View>
  );
}

export function FaceScanCameraPreview({ style }) {
  if (NativeFaceScanPreview) {
    return <NativeFaceScanPreview style={[styles.nativePreview, style]} />;
  }

  if (isWebFaceScanPreviewMode()) {
    return <WebDevCameraPreview style={style} />;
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
  webVideoWrap: {
    width: '100%',
    height: '100%',
    backgroundColor: COLORS.slate900,
    overflow: 'hidden',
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
