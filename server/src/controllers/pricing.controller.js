import * as pricingService from '../services/pricingService.js';
import * as lockerService from '../services/lockerService.js';

// ==============================================================================
// CONTROLLER: Operator Service & Pricing Settings
// ==============================================================================

// GET /api/pricing
export async function handleGetOperatorPricing(req, res, next) {
  try {
    let operatorId = null;
    if (req.user && req.user.role === 'operator') {
      operatorId = Number(req.user.id);
    } else if (req.user && req.user.role === 'rider') {
      // Fail closed & ignore req.query.operatorId for riders: always force their bound operatorId.
      if (!req.user.operatorId) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: Rider is not assigned to an operator.',
        });
      }
      operatorId = Number(req.user.operatorId);
    } else {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Operator scope is required.',
      });
    }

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
    const { services, addons } = req.body || {};
    let operatorId = null;
    if (req.user && req.user.role === 'operator') {
      operatorId = Number(req.user.id);
    }

    if (!operatorId) {
      return res.status(401).json({
        success: false,
        message: 'Authenticated operator is required to save service and pricing settings.',
      });
    }

    const saved = await pricingService.saveOperatorPricing(operatorId, {
      services,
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

    if (req.station) {
      if (String(stationId || '').trim().toUpperCase() !== String(req.station.id || '').trim().toUpperCase()) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: Station token does not match target stationId.',
        });
      }
    } else if (req.user) {
      if (req.user.role === 'operator') {
        await lockerService.assertOperatorOwnsStation(stationId, req.user.id);
      } else if (req.user.role === 'rider') {
        if (!req.user.operatorId) {
          return res.status(403).json({
            success: false,
            message: 'Forbidden: Rider is not assigned to an operator.',
          });
        }
        await lockerService.assertOperatorOwnsStation(stationId, req.user.operatorId);
      } else if (req.user.role !== 'super_admin') {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: Insufficient permissions for this station.',
        });
      }
    }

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
