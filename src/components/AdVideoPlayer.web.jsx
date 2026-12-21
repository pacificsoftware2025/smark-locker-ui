import React from 'react';

// ==============================================================================
// WEB VIDEO PLAYER: AdVideoPlayer.web.jsx
// Used automatically when running or bundling for Web (vite.config.js prioritizes .web.jsx).
// Renders a standard HTML5 <video> element inside our kiosk overlay.
// ==============================================================================
export function AdVideoPlayer(props) {
  const sourceUri = props.sourceUri || '';
  const loop = Boolean(props.loop);
  const onReady = props.onReady;
  const onEnd = props.onEnd;
  const onError = props.onError;

  if (!sourceUri) {
    return null;
  }

  return (
    <video
      key={sourceUri}
      src={sourceUri}
      autoPlay
      muted
      playsInline
      loop={loop}
      onCanPlay={() => {
        if (onReady) {
          onReady();
        }
      }}
      onEnded={() => {
        if (!loop && onEnd) {
          onEnd();
        }
      }}
      onError={() => {
        if (onError) {
          onError('HTML5 video failed to load (file may be missing or unsupported codec).');
        }
      }}
      style={{
        width: '100%',
        height: '100%',
        objectFit: 'contain',
        backgroundColor: '#000000',
        display: 'block',
        pointerEvents: 'none',
      }}
    />
  );
}
