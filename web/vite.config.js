import fs from 'fs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig(({ mode }) => {
  const isDev = mode !== 'production';
  const repoRoot = fs.realpathSync.native(path.resolve(__dirname, '..'));

  // Only read KIOSK_API_KEY from git-ignored .env / .env.local during local `npm run web`.
  // In production builds (`npm run build:web`), this is ALWAYS '' so no secret ever ships in web/dist.
  let devKioskPairingKey = '';
  if (isDev) {
    const localEnv = loadEnv(mode, repoRoot, '');
    devKioskPairingKey = String(localEnv.KIOSK_API_KEY || process.env.KIOSK_API_KEY || '').trim();
  }

  return {
    root: fs.realpathSync.native(path.resolve(__dirname)),
    plugins: [react()],
    resolve: {
      alias: {
        'react-native': 'react-native-web',
      },
      extensions: [
        '.web.mjs',
        '.web.js',
        '.web.jsx',
        '.mjs',
        '.js',
        '.jsx',
        '.json',
      ],
    },
    server: {
      port: 5173,
      host: 'localhost',
    },
    define: {
      global: 'window',
      __DEV__: JSON.stringify(isDev),
      __DEV_KIOSK_PAIRING_KEY__: JSON.stringify(devKioskPairingKey),
    },
  };
});
