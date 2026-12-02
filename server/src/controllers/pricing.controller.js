import * as pricingService from '../services/pricingService.js';

// ==============================================================================
// CONTROLLER: Operator Service & Pricing Settings
// ==============================================================================

// GET /api/pricing?operatorId=123
export async function handleGetOperatorPricing(req, res, next) {
  try {
    const { operatorId } = req.query;
    const pricing = await pricingService.getOperatorPricing(operatorId);
    return res.status(200).json({
      success: true,
      pricing: pricing,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// PUT /api/pricing
export async function handleSaveOperatorPricing(req, res, next) {
  try {
    const { operatorId, services, weightRules, addons } = req.body || {};

    if (!operatorId) {
      return res.status(400).json({
        success: false,
        message: 'operatorId is required to save service and pricing settings.',
      });
    }

    const saved = await pricingService.saveOperatorPricing(operatorId, {
      services,
      weightRules,
      addons,
    });

    return res.status(200).json({
      success: true,
      message: 'Service and pricing settings saved to database.',
      pricing: saved,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// GET /api/pricing/station/:stationId
export async function handleGetStationPricing(req, res, next) {
  try {
    const { stationId } = req.params;
    const pricing = await pricingService.getStationPricing(stationId);
    return res.status(200).json({
      success: true,
      pricing: pricing,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}
