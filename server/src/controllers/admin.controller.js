import * as adminAuthService from '../services/adminAuthService.js';
import * as adminService from '../services/adminService.js';
import * as smsService from '../services/smsService.js';
import * as paymentGatewayService from '../services/paymentGatewayService.js';
import * as systemLogService from '../services/systemLogService.js';

// ==============================================================================
// SUPER ADMIN CONTROLLER: admin.controller.js
// Validates HTTP inputs and delegates to adminAuthService & adminService.
// ==============================================================================

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim() !== '') {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || null;
}

/**
 * POST /api/admin/register
 * Registers a Super Admin (protected by x-admin-register-key).
 */
export async function handleAdminRegister(req, res, next) {
  try {
    const { name, email, password } = req.body || {};

    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Name is required' });
    }
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return res.status(400).json({ success: false, message: 'Valid email address is required' });
    }
    if (!password || typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 8 characters long',
      });
    }

    const result = await adminAuthService.registerSuperAdmin({ name, email, password });

    await adminService.recordAdminAuditLog({
      superAdminId: result.admin.id,
      action: 'REGISTER_SUPER_ADMIN',
      targetType: 'super_admin',
      targetId: String(result.admin.id),
      details: { email: result.admin.email, name: result.admin.name },
      ipAddress: getClientIp(req),
    });

    return res.status(201).json({
      success: true,
      message: 'Super Admin registered successfully',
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
 * POST /api/admin/login
 * Authenticates a Super Admin and returns a super_admin JWT.
 */
export async function handleAdminLogin(req, res, next) {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email and password are required',
      });
    }

    const result = await adminAuthService.authenticateSuperAdmin(email, password);

    await adminService.recordAdminAuditLog({
      superAdminId: result.admin.id,
      action: 'SUPER_ADMIN_LOGIN',
      targetType: 'super_admin',
      targetId: String(result.admin.id),
      details: { email: result.admin.email },
      ipAddress: getClientIp(req),
    });

    return res.status(200).json({
      success: true,
      message: 'Super Admin login successful',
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
 * GET /api/admin/me
 * Verifies current Super Admin JWT and returns profile.
 */
export async function handleAdminGetMe(req, res, next) {
  try {
    let adminId = null;
    if (req.user && req.user.role === 'super_admin') {
      adminId = Number(req.user.id);
    }

    if (!adminId || Number.isNaN(adminId)) {
      return res.status(401).json({ success: false, message: 'Unauthorized super admin session' });
    }

    const admin = await adminAuthService.getSuperAdminById(adminId);
    if (!admin) {
      return res.status(404).json({ success: false, message: 'Super Admin not found' });
    }
    if (admin.status !== 'active') {
      return res.status(403).json({
        success: false,
        message: `Super admin account is ${admin.status}. Access denied.`,
      });
    }

    return res.status(200).json({
      success: true,
      admin,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/admin/analytics
 * Platform KPI summary and daily sales/order volume for Super Admin dashboard.
 */
export async function handleGetAnalytics(req, res, next) {
  try {
    const days = req.query ? req.query.days : undefined;
    const month = req.query ? req.query.month : undefined;
    const analytics = await adminService.getPlatformAnalytics({ days: days, month: month });
    return res.status(200).json({
      success: true,
      analytics,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/admin/operators
 * Lists all operators with locker count, order count, revenue, status, and feature settings.
 */
export async function handleListOperators(req, res, next) {
  try {
    const operators = await adminService.listOperatorsWithMetrics();
    return res.status(200).json({
      success: true,
      operators,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/admin/operators
 * Creates a new operator account + default feature settings + audit log.
 */
export async function handleCreateOperator(req, res, next) {
  try {
    const { name, email, phone, password, validUntil, durationSeconds } = req.body || {};

    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Operator name is required' });
    }
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return res.status(400).json({ success: false, message: 'Valid operator email is required' });
    }
    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters long',
      });
    }

    const operator = await adminService.createOperatorAccount({
      name,
      email,
      phone,
      password,
      validUntil,
      durationSeconds,
      adminId: req.user ? req.user.id : null,
      ipAddress: getClientIp(req),
    });

    return res.status(201).json({
      success: true,
      message: 'Operator account created successfully',
      operator,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * PATCH /api/admin/operators/:id/status
 * Activates or suspends an operator account.
 */
export async function handleUpdateOperatorStatus(req, res, next) {
  try {
    const { id } = req.params;
    const { status } = req.body || {};

    const operator = await adminService.updateOperatorStatus({
      operatorId: id,
      status,
      adminId: req.user ? req.user.id : null,
      ipAddress: getClientIp(req),
    });

    return res.status(200).json({
      success: true,
      message: `Operator status updated to ${operator.status}`,
      operator,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * PATCH /api/admin/operators/:id/validity
 * Sets or extends an operator's validity expiration (`validUntil`).
 */
export async function handleUpdateOperatorValidity(req, res, next) {
  try {
    const { id } = req.params;
    const { validUntil, durationSeconds, activateIfSuspended } = req.body || {};

    const operator = await adminService.updateOperatorValidity({
      operatorId: id,
      validUntil,
      durationSeconds,
      activateIfSuspended: Boolean(activateIfSuspended),
      adminId: req.user ? req.user.id : null,
      ipAddress: getClientIp(req),
    });

    return res.status(200).json({
      success: true,
      message: operator.validUntil
        ? 'Operator subscription updated successfully'
        : 'Operator subscription set to No Expiration',
      operator,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * GET /api/admin/operators/:id/lockers
 * Lists all locker stations owned by a specific operator.
 */
export async function handleGetOperatorLockers(req, res, next) {
  try {
    const { id } = req.params;
    const result = await adminService.getOperatorLockers(id);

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
 * GET /api/admin/stations
 * Lists the full fleet of locker stations across all operators.
 */
export async function handleListStationsFleet(req, res, next) {
  try {
    const stations = await adminService.listAllStationsFleet();
    return res.status(200).json({
      success: true,
      stations,
    });
  } catch (err) {
    next(err);
  }
}

// ==============================================================================
// OPTIONAL SMS GATEWAY BINDING HANDLERS (Phase 2)
// ==============================================================================

/**
 * GET /api/admin/sms/operators
 * Lists all operators with their sms_enabled toggle, masked gateway config, and SMS counts.
 */
export async function handleListOperatorSmsConfigs(req, res, next) {
  try {
    const operators = await smsService.listOperatorSmsConfigs();
    return res.status(200).json({
      success: true,
      operators,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/admin/sms/operators/:operatorId
 * Updates sms_enabled and upserts encrypted SMS gateway credentials for an operator.
 */
export async function handleUpdateOperatorSmsConfig(req, res, next) {
  try {
    const { operatorId } = req.params;
    const { smsEnabled, provider, senderName, apiKey } = req.body || {};

    const config = await smsService.upsertOperatorSmsConfig({
      operatorId,
      smsEnabled,
      provider,
      senderName,
      apiKey,
      adminId: req.user ? req.user.id : null,
      ipAddress: getClientIp(req),
    });

    return res.status(200).json({
      success: true,
      message: 'Operator SMS gateway configuration saved.',
      operator: config,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * POST /api/admin/sms/operators/:operatorId/test
 * Sends a test SMS using the operator's saved gateway configuration.
 */
export async function handleSendTestSms(req, res, next) {
  try {
    const { operatorId } = req.params;
    const { recipientPhone } = req.body || {};

    const result = await smsService.sendTestSms({
      operatorId,
      recipientPhone,
      adminId: req.user ? req.user.id : null,
      ipAddress: getClientIp(req),
    });

    let messageText = 'Test SMS failed.';
    if (result.sent) {
      messageText = 'Test SMS dispatched.';
    }

    return res.status(200).json({
      success: true,
      message: messageText,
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
 * GET /api/admin/sms/logs
 * Returns recent SMS delivery logs (optionally filtered by operatorId).
 */
export async function handleListSmsLogs(req, res, next) {
  try {
    const { operatorId, limit } = req.query || {};
    const logs = await smsService.listSmsLogs({ operatorId, limit });
    return res.status(200).json({
      success: true,
      logs,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// ==============================================================================
// PER-LOCKER EPAYMENT GATEWAY BINDING HANDLERS (Phase 3)
// ==============================================================================

/**
 * GET /api/admin/payments/stations
 * Lists all locker stations with masked ePayment gateway config and paid revenue.
 */
export async function handleListStationPaymentConfigs(req, res, next) {
  try {
    const stations = await paymentGatewayService.listStationPaymentConfigs();
    return res.status(200).json({
      success: true,
      stations,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/admin/payments/stations/:stationId
 * Binds or updates encrypted ePayment credentials for a specific locker station.
 */
export async function handleUpdateStationPaymentConfig(req, res, next) {
  try {
    const { stationId } = req.params;
    const { provider, mode, publicKey, secretKey, webhookSecret, isEnabled } = req.body || {};

    const station = await paymentGatewayService.upsertStationPaymentConfig({
      stationId,
      provider,
      mode,
      publicKey,
      secretKey,
      webhookSecret,
      isEnabled,
      adminId: req.user ? req.user.id : null,
      ipAddress: getClientIp(req),
    });

    return res.status(200).json({
      success: true,
      message: 'Locker ePayment gateway configuration saved.',
      station,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * POST /api/admin/payments/stations/:stationId/test
 * Tests the saved payment gateway connection for a locker station.
 */
export async function handleTestStationPaymentConnection(req, res, next) {
  try {
    const { stationId } = req.params;
    const result = await paymentGatewayService.testStationPaymentConnection({
      stationId,
      adminId: req.user ? req.user.id : null,
      ipAddress: getClientIp(req),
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
 * GET /api/admin/payments/stations/:stationId/logs
 * Lists recent ePayment gateway logs strictly for one locker station.
 */
export async function handleListStationPaymentLogs(req, res, next) {
  try {
    const { stationId } = req.params;
    const { status, limit } = req.query || {};
    const result = await paymentGatewayService.listStationPaymentLogs(stationId, {
      status,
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

// ==============================================================================
// AUDIT LOGS & PLATFORM SETTINGS HANDLERS (Phase 4)
// ==============================================================================

/**
 * GET /api/admin/audit-logs
 * Lists recent Super Admin audit log entries (optional ?action= and ?limit=).
 */
export async function handleListAuditLogs(req, res, next) {
  try {
    const { action, limit } = req.query || {};
    const logs = await adminService.listAdminAuditLogs({ action, limit });
    return res.status(200).json({
      success: true,
      logs,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/admin/system-logs
 * Lists live operational System Messages (?category=system) or Error Messages (?category=error).
 */
export async function handleListSystemLogs(req, res, next) {
  try {
    const { category, search, tag, limit } = req.query || {};
    const logs = await systemLogService.listSystemLogs({ category, search, tag, limit });
    return res.status(200).json({
      success: true,
      logs,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/admin/settings/master-pin
 * Returns whether a custom Kiosk Master Setup PIN is configured and last update metadata.
 */
export async function handleGetMasterPinStatus(req, res, next) {
  try {
    const status = await adminService.getKioskMasterPinStatus();
    return res.status(200).json({
      success: true,
      settings: status,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PUT /api/admin/settings/master-pin
 * Updates the hashed 6-digit Kiosk Master Setup PIN in platform_settings.
 */
export async function handleUpdateMasterPin(req, res, next) {
  try {
    const { pin } = req.body || {};
    const settings = await adminService.updateKioskMasterPin({
      pin,
      adminId: req.user ? req.user.id : null,
      ipAddress: getClientIp(req),
    });

    return res.status(200).json({
      success: true,
      message: 'Kiosk Master Setup PIN updated successfully.',
      settings,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}
