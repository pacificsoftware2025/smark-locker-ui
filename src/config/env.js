// ==============================================================================
// APP CONFIGURATION & ENVIRONMENT LOADER (GEMINI.md Rule 1, 2 & 3)
// Centralizes all confidential, environment, and hardware configurations.
//
// In Vanilla JS / Express analogy:
//   const config = {
//     apiBaseUrl: process.env.API_BASE_URL || 'http://localhost:5000/api',
//     stationId: process.env.LOCKER_STATION_ID || 'SETUP REQUIRED'
//   };
// ==============================================================================

// Dev-only Vite preview key (like reading an env var only when running Express locally).
// Always '' in production web/dist builds and in Android APKs (which read BuildConfig via LockerBridge).
let devWebKioskKey = '';
if (typeof __DEV_KIOSK_PAIRING_KEY__ !== 'undefined' && __DEV_KIOSK_PAIRING_KEY__) {
  devWebKioskKey = __DEV_KIOSK_PAIRING_KEY__;
}

export const ENV = {
  // 1. Backend Express API Endpoint (Hosted live on Back4App Containers)
  apiBaseUrl: (typeof process !== 'undefined' && process.env && process.env.API_BASE_URL) || 'https://smarklockerui-gtmsna2u.back4.app/api',
  // Never hardcode fallback kiosk secrets in source code or web/dist bundles.
  // Bound kiosks authenticate with their per-station deviceToken (x-station-token).
  kioskApiKey: (typeof process !== 'undefined' && process.env && process.env.KIOSK_API_KEY) || devWebKioskKey,

  // 2. Kiosk Station Identity
  stationId: (typeof process !== 'undefined' && process.env && process.env.LOCKER_STATION_ID) || 'SETUP REQUIRED',
  stationName: (typeof process !== 'undefined' && process.env && process.env.LOCKER_STATION_NAME) || 'Unprovisioned Station',

  // 3. Android RS485 Serial Port Hardware Settings
  serialPort: (typeof process !== 'undefined' && process.env && process.env.SERIAL_PORT) || '/dev/ttyS3',
  serialBaudRate: Number((typeof process !== 'undefined' && process.env && process.env.SERIAL_BAUD_RATE) || 9600),
  serialTimeoutMs: Number((typeof process !== 'undefined' && process.env && process.env.SERIAL_TIMEOUT_MS) || 3000),

  // 4. Kiosk Safety Timers (in seconds)
  sessionIdleTimeout: Number((typeof process !== 'undefined' && process.env && process.env.SESSION_IDLE_TIMEOUT) || 60),
  doorOpenTimeout: Number((typeof process !== 'undefined' && process.env && process.env.DOOR_OPEN_TIMEOUT) || 30),

  // 5. Customer Service & Support Hotline
  supportHotline: (typeof process !== 'undefined' && process.env && process.env.SUPPORT_HOTLINE) || '(02) 8923-4567',

  // 6. Customer Web Tracker URL (Netlify)
  smartLockerWebUrl: (typeof process !== 'undefined' && process.env && process.env.SMART_LOCKER_WEB_URL) || 'https://smart-locker-test.netlify.app',
};
