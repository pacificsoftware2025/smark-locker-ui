import { Router } from 'express';
import * as pricingController from '../controllers/pricing.controller.js';

const router = Router();

// Fetch or update an operator's service rates, weight rules, soap & add-on pricing
router.get('/', pricingController.handleGetOperatorPricing);
router.put('/', pricingController.handleSaveOperatorPricing);

// Fetch live operator pricing for a bound kiosk station
router.get('/station/:stationId', pricingController.handleGetStationPricing);

export default router;
