import { Router } from 'express';
import * as pricingController from '../controllers/pricing.controller.js';
import { requireAuth, requireOperatorOrKiosk } from '../middleware/auth.js';

const router = Router();

// Fetch or update an operator's service rates, soap & add-on pricing
router.get('/', requireAuth('operator', 'rider'), pricingController.handleGetOperatorPricing);
router.put('/', requireAuth('operator'), pricingController.handleSaveOperatorPricing);

// Fetch live operator pricing for a bound kiosk station
router.get('/station/:stationId', requireOperatorOrKiosk, pricingController.handleGetStationPricing);

export default router;
