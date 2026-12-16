import express from 'express';
import cors from 'cors';
import { ENV } from './config/env.js';
import { MEDIA_UPLOAD_ROOT, ensureMediaUploadDir } from './config/mediaStorage.js';
import apiRouter from './routes/index.js';
import { errorHandler } from './middleware/errorHandler.js';

export const app = express();

// Standard Middlewares
app.use(cors({ origin: ENV.corsOrigin }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Lightweight HTTP request logger (omits headers and request bodies to protect secrets/PINs)
app.use((req, res, next) => {
  const startedAt = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - startedAt;
    console.log(`[HTTP] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${durationMs}ms)`);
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

// Serve uploaded idle media/ads statically with Range support for video streaming
ensureMediaUploadDir();
app.use('/media', express.static(MEDIA_UPLOAD_ROOT, { acceptRanges: true, maxAge: '1h' }));

// API Routes
app.use('/api', apiRouter);

// Global Error Handler
app.use(errorHandler);
