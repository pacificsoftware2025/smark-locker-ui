import * as authService from '../services/authService.js';

// ==============================================================================
// AUTHENTICATION CONTROLLER: auth.controller.js
// Handles HTTP request validation and delegates all business logic to authService.
// Zero raw SQL queries in this file.
// ==============================================================================

/**
 * POST /api/auth/register
 * Handles operator registration HTTP request.
 */
export async function handleRegister(req, res, next) {
  try {
    const { name, email, phone, password } = req.body;

    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Name is required' });
    }
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return res.status(400).json({ success: false, message: 'Valid email address is required' });
    }
    if (!password || typeof password !== 'string' || password.length < 10) {
      return res.status(400).json({ success: false, message: 'Password must be at least 10 characters long' });
    }

    const result = await authService.registerOperator({
      name,
      email,
      phone,
      password,
    });

    return res.status(201).json({
      success: true,
      message: 'Operator registered successfully',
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
 * POST /api/auth/login
 * Handles operator login HTTP request.
 */
export async function handleLogin(req, res, next) {
  try {
    const body = req.body || {};
    const usernameInput = String(body.username || '').trim();
    const password = body.password;

    if (!usernameInput || !password) {
      return res.status(400).json({
        success: false,
        message: 'Username and password are required',
      });
    }

    const result = await authService.authenticateOperator(usernameInput, password);

    return res.status(200).json({
      success: true,
      message: 'Login successful',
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
 * GET /api/auth/me
 * Retrieves current operator profile from session token.
 */
export async function handleGetMe(req, res, next) {
  try {
    let operatorId = null;
    if (req.user && req.user.role === 'operator') {
      operatorId = Number(req.user.id);
    }

    if (!operatorId || isNaN(operatorId)) {
      return res.status(401).json({ success: false, message: 'Unauthorized session' });
    }

    const operator = await authService.getOperatorById(operatorId);

    if (!operator) {
      return res.status(404).json({ success: false, message: 'Operator not found' });
    }

    if (operator.status !== 'active') {
      return res.status(403).json({
        success: false,
        code: 'ACCOUNT_DISABLED',
        message: `Account is ${operator.status}. Please contact system administrator.`,
      });
    }

    return res.status(200).json({
      success: true,
      operator,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/auth/me
 * Updates editable Operator Settings (shop name, email, mobile phone, hotline, support hours, address).
 */
export async function handleUpdateMe(req, res, next) {
  try {
    let operatorId = null;
    if (req.user && req.user.role === 'operator') {
      operatorId = Number(req.user.id);
    }

    if (!operatorId || isNaN(operatorId)) {
      return res.status(401).json({ success: false, message: 'Unauthorized session' });
    }

    const body = req.body || {};
    const operator = await authService.updateOperatorProfile(operatorId, {
      name: body.name,
      email: body.email,
      phone: body.phone,
      hotlineNumber: body.hotlineNumber,
      supportHours: body.supportHours,
      businessAddress: body.businessAddress,
    });

    return res.status(200).json({
      success: true,
      message: 'Operator settings saved successfully.',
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
 * GET /api/auth/operators
 * Lists all registered operators for central management.
 */
export async function handleListOperators(req, res, next) {
  try {
    const operators = await authService.getAllOperators();

    return res.status(200).json({
      success: true,
      operators,
    });
  } catch (err) {
    next(err);
  }
}

// ==============================================================================
// RIDER / DRIVER AUTHENTICATION HANDLERS
// ==============================================================================

/**
 * POST /api/auth/rider/register
 * Registers a new Rider / Delivery Driver account.
 */
export async function handleRegisterRider(req, res, next) {
  try {
    const { name, email, phone, password, vehiclePlate, assignedRoute } = req.body;

    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Name is required' });
    }
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return res.status(400).json({ success: false, message: 'Valid email address is required' });
    }
    if (!password || typeof password !== 'string' || password.length < 10) {
      return res.status(400).json({ success: false, message: 'Password must be at least 10 characters long' });
    }

    let ownerOperatorId = null;
    if (req.user && req.user.role === 'operator') {
      ownerOperatorId = Number(req.user.id);
    } else if (req.body && req.body.operatorId) {
      ownerOperatorId = Number(req.body.operatorId);
    }

    if (!Number.isInteger(ownerOperatorId) || ownerOperatorId <= 0) {
      return res.status(400).json({
        success: false,
        message: 'A valid operatorId is required to register a rider.',
      });
    }

    const result = await authService.registerRider({
      name,
      email,
      phone,
      password,
      vehiclePlate,
      assignedRoute,
      operatorId: ownerOperatorId,
    });

    return res.status(201).json({
      success: true,
      message: 'Rider registered successfully',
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
 * POST /api/auth/rider/login
 * Authenticates a Rider / Delivery Driver by email and password.
 */
export async function handleLoginRider(req, res, next) {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email and password are required',
      });
    }

    const result = await authService.authenticateRider(email, password);

    return res.status(200).json({
      success: true,
      message: 'Rider login successful',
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
 * GET /api/auth/rider/me
 * Retrieves current Rider profile from `Bearer sll_rd_<id>_...` session token.
 */
export async function handleGetRiderMe(req, res, next) {
  try {
    let riderId = null;
    if (req.user && req.user.role === 'rider') {
      riderId = Number(req.user.id);
    }

    if (!riderId || isNaN(riderId)) {
      return res.status(401).json({ success: false, message: 'Unauthorized rider session' });
    }

    const rider = await authService.getRiderById(riderId);

    if (!rider) {
      return res.status(404).json({ success: false, message: 'Rider not found' });
    }

    return res.status(200).json({
      success: true,
      rider,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/auth/riders
 * Lists all registered riders for fleet management.
 */
export async function handleListRiders(req, res, next) {
  try {
    let ownerOperatorId = null;
    if (req.user && req.user.role === 'operator') {
      ownerOperatorId = Number(req.user.id);
    }
    const riders = await authService.getAllRiders(ownerOperatorId);

    return res.status(200).json({
      success: true,
      riders,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * PATCH /api/auth/riders/:id/password
 * Updates a rider's password (scoped to the authenticated Operator's riders).
 */
export async function handleUpdateRiderPassword(req, res, next) {
  try {
    const { id } = req.params;
    const { password } = req.body;
    const operatorId = req.user ? req.user.id : null;

    if (!password || typeof password !== 'string' || password.length < 10) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 10 characters long',
      });
    }

    const rider = await authService.updateRiderPasswordByOperator(id, operatorId, password);

    return res.status(200).json({
      success: true,
      message: 'Rider password updated successfully',
      rider,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * DELETE /api/auth/riders/:id
 * Deletes a rider account (scoped to the authenticated Operator's riders).
 */
export async function handleDeleteRider(req, res, next) {
  try {
    const { id } = req.params;
    const operatorId = req.user ? req.user.id : null;

    const removed = await authService.deleteRiderByOperator(id, operatorId);

    return res.status(200).json({
      success: true,
      message: 'Rider removed successfully',
      rider: removed,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

/**
 * POST /api/auth/logout
 * Revokes existing JWT sessions for the logged-in operator or rider by incrementing token_version.
 */
export async function handleLogout(req, res, next) {
  try {
    if (req.user && req.user.id && req.user.role) {
      await authService.invalidateAccountSessionToken(req.user.role, req.user.id);
    }
    return res.status(200).json({
      success: true,
      message: 'Session revoked successfully.',
    });
  } catch (err) {
    next(err);
  }
}
