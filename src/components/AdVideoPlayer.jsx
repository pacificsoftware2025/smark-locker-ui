import React, { useEffect } from 'react';
import * as ReactNative from 'react-native';
import { Platform, UIManager, View, StyleSheet } from 'react-native';

// ==============================================================================
// ANDROID NATIVE VIDEO PLAYER: AdVideoPlayer.jsx
// Bridges to our custom Java ViewManager (`AdVideoViewManager.java`) on Android tablets
// using Android's built-in VideoView + MediaPlayer (zero third-party Gradle libraries).
// ==============================================================================
let NativeAdVideoView = null;
if (
  Platform.OS === 'android' &&
  typeof ReactNative.requireNativeComponent === 'function' &&
  UIManager &&
  typeof UIManager.getViewManagerConfig === 'function' &&
  UIManager.getViewManagerConfig('AdVideoView')
) {
  NativeAdVideoView = ReactNative.requireNativeComponent('AdVideoView');
}

export function AdVideoPlayer(props) {
  const sourceUri = props.sourceUri || '';
  const loop = Boolean(props.loop);
  const onEnd = props.onEnd;
  const onError = props.onError;

  // If running on an older APK binary before rebuild, report error gently so the
  // slideshow skips to the next image ad instead of stalling on a black screen.
  useEffect(function () {
    if (!NativeAdVideoView && onError) {
      const timer = setTimeout(function () {
        onError();
      }, 250);
      return function () {
        clearTimeout(timer);
      };
    }
  }, [sourceUri, onError]);

  if (!sourceUri || !NativeAdVideoView) {
    return <View style={styles.fallbackBox} />;
  }

  return (
    <NativeAdVideoView
      key={sourceUri}
      style={styles.videoBox}
      sourceUri={sourceUri}
      muted={true}
      loop={loop}
      onVideoEnd={function () {
        if (!loop && onEnd) {
          onEnd();
        }
      }}
      onVideoError={function () {
        if (onError) {
          onError();
        }
      }}
    />
  );
}

const styles = StyleSheet.create({
  videoBox: {
    flex: 1,
    width: '100%',
    height: '100%',
    backgroundColor: '#000000',
  },
  fallbackBox: {
    flex: 1,
    width: '100%',
    height: '100%',
    backgroundColor: '#0f172a',
  },
});
