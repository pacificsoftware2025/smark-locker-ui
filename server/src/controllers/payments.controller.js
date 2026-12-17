import * as paymentGatewayService from '../services/paymentGatewayService.js';

// ==============================================================================
// CONTROLLER: Operator ePayment Merchant Management & Station Payment Logs
// ==============================================================================

/**
 * GET /api/payments/merchants
 * Lists all V5Pay merchant accounts owned by the authenticated operator.
 */
export async function handleListOperatorMerchants(req, res, next) {
  try {
    const merchants = await paymentGatewayService.listOperatorPaymentAccounts(req.user.id);
    return res.status(200).json({
      success: true,
      merchants,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * POST /api/payments/merchants
 * Creates a new V5Pay merchant account bound to the authenticated operator.
 */
export async function handleCreateOperatorMerchant(req, res, next) {
  try {
    const {
      provider = 'v5pay',
      mode = 'sandbox',
      merchantName,
      merchantNo,
      appKey,
      secretKey,
      signType = 'HMAC-SHA256',
      isEnabled = true,
    } = req.body || {};

    const merchant = await paymentGatewayService.createOperatorPaymentAccount({
      operatorId: req.user.id,
      provider,
      mode,
      merchantName,
      merchantNo,
      appKey,
      secretKey,
      signType,
      isEnabled,
    });

    return res.status(201).json({
      success: true,
      message: 'V5Pay merchant account saved.',
      merchant,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * PUT /api/payments/merchants/:id
 * Updates an existing V5Pay merchant account owned by the authenticated operator.
 */
export async function handleUpdateOperatorMerchant(req, res, next) {
  try {
    const {
      mode,
      merchantName,
      merchantNo,
      appKey,
      secretKey,
      signType,
      isEnabled,
    } = req.body || {};

    const merchant = await paymentGatewayService.updateOperatorPaymentAccount({
      accountId: req.params.id,
      operatorId: req.user.id,
      mode,
      merchantName,
      merchantNo,
      appKey,
      secretKey,
      signType,
      isEnabled,
    });

    return res.status(200).json({
      success: true,
      message: 'V5Pay merchant account updated.',
      merchant,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * DELETE /api/payments/merchants/:id
 * Deletes an operator's V5Pay merchant account and detaches any linked stations.
 */
export async function handleDeleteOperatorMerchant(req, res, next) {
  try {
    const result = await paymentGatewayService.deleteOperatorPaymentAccount({
      accountId: req.params.id,
      operatorId: req.user.id,
    });

    return res.status(200).json({
      success: true,
      message: 'V5Pay merchant account deleted.',
      ...result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * POST /api/payments/merchants/:id/test
 * Live-tests a bound V5Pay merchant account against V5Pay's productTypes API.
 */
export async function handleTestOperatorMerchant(req, res, next) {
  try {
    const result = await paymentGatewayService.testOperatorPaymentAccountConnection({
      accountId: req.params.id,
      operatorId: req.user.id,
    });

    return res.status(200).json({
      success: true,
      ...result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * GET /api/payments/stations/:stationId/logs
 * Lists recent ePayment logs strictly for a locker station owned by the operator.
 */
export async function handleListOperatorStationPaymentLogs(req, res, next) {
  try {
    const { stationId } = req.params;
    const { status, limit } = req.query || {};

    const result = await paymentGatewayService.listStationPaymentLogs(stationId, {
      status,
      limit,
      operatorId: req.user.id,
    });

    return res.status(200).json({
      success: true,
      ...result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * POST /api/webhooks/v5pay
 * Public V5Pay async payment notification endpoint verified by signature.
 * Responds with plain text 'success' when accepted or already settled.
 */
export async function handleV5PayWebhook(req, res, next) {
  try {
    await paymentGatewayService.handleV5PayWebhookNotification(req.body);
    return res.status(200).type('text/plain').send('success');
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * GET /api/payments/records
 * Lists operator-scoped payment records, V5Pay checkout attempts, and finalized KPIs.
 */
export async function handleListOperatorPaymentRecords(req, res, next) {
  try {
    const {
      stationId = '',
      status = '',
      search = '',
      startDate = '',
      endDate = '',
      page = 1,
      limit = 25,
    } = req.query || {};

    const result = await paymentGatewayService.listOperatorPaymentRecords(req.user.id, {
      stationId,
      status,
      search,
      startDate,
      endDate,
      page,
      limit,
    });

    return res.status(200).json({
      success: true,
      ...result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}
