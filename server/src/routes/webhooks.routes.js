import { Router } from 'express';
import { handleV5PayWebhook } from '../controllers/payments.controller.js';

// ==============================================================================
// PUBLIC WEBHOOK ROUTES: /api/webhooks
// Verified by cryptographic signature instead of JWT or Kiosk API Key.
// ==============================================================================
const router = Router();

router.post('/v5pay', handleV5PayWebhook);

export default router;
