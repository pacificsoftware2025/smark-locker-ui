import express from 'express';
import cors from 'cors';
import { ENV } from './config/env.js';
import { MEDIA_UPLOAD_ROOT, ensureMediaUploadDir } from './config/mediaStorage.js';
import apiRouter from './routes/index.js';
import { errorHandler } from './middleware/errorHandler.js';

export const app = express();
// Respect X-Forwarded-For behind Render/reverse proxies so IP rate limits track real client IPs
app.set('trust proxy', 1);

// Standard Middlewares
app.use(cors({ origin: ENV.corsOrigin }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Lightweight HTTP request logger (strips query strings, headers, and bodies to protect tracking tokens/PINs)
app.use((req, res, next) => {
  const startedAt = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - startedAt;
    const rawUrl = req.originalUrl || req.url || '/';
    const cleanPath = String(rawUrl).split('?')[0];
    console.log(`[HTTP] ${req.method} ${cleanPath} -> ${res.statusCode} (${durationMs}ms)`);
  });
  next();
});

// Root welcome
app.get('/', (req, res) => {
  res.json({
    message: 'Smart Locker Kiosk API is running',
    version: '1.0.0',
    endpoints: {
      health: '/api/health',
      dropoff: 'POST /api/orders/dropoff',
      verifyPin: 'POST /api/orders/verify-pin',
      availability: 'GET /api/stations/:id/availability',
    },
  });
});

// Serve uploaded idle media/ads statically with Range support and anti-sniffing security headers
ensureMediaUploadDir();
app.use('/media', (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; media-src 'self'; img-src 'self'; sandbox");
  next();
});
app.use('/media', express.static(MEDIA_UPLOAD_ROOT, { acceptRanges: true, maxAge: '1h' }));

// API Routes
app.use('/api', apiRouter);

// Global Error Handler
app.use(errorHandler);
