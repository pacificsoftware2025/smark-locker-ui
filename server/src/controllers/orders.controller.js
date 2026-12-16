import crypto from 'crypto';
import * as orderService from '../services/orderService.js';
import * as lockerService from '../services/lockerService.js';
import { isOperatorSmsGatewayActive } from '../services/smsService.js';
import {
  initV5PayDirectQrForOrder,
  getOrderPaymentStatus,
  getActiveStationV5PayAccount,
} from '../services/paymentGatewayService.js';
import {
  extractBearerToken,
  verifyJwt,
  verifyActiveAccountStatus,
} from '../middleware/auth.js';

async function assertBoundStationOwnsOrder(req, orderId) {
  if (req.station && req.station.id) {
    await orderService.assertStationOwnsOrder(orderId, req.station.id);
  }
}

export function isValidTrackingToken(storedToken, providedToken) {
  if (typeof storedToken !== 'string' || typeof providedToken !== 'string') {
    return false;
  }
  const cleanStored = storedToken.trim();
  const cleanProvided = providedToken.trim();
  if (!cleanStored || !cleanProvided) {
    return false;
  }
  const bufStored = Buffer.from(cleanStored, 'utf8');
  const bufProvided = Buffer.from(cleanProvided, 'utf8');
  if (bufStored.length !== bufProvided.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufStored, bufProvided);
}

// ==============================================================================
// CONTROLLER: Orders
// ==============================================================================

// POST /api/orders/dropoff
export async function handleDropoff(req, res, next) {
  try {
    const order = await orderService.createDropoffOrder(req.body);

    return res.status(201).json({
      success: true,
      message: 'Drop-off order created successfully.',
      data: {
        orderId: order.id,
        compartmentNumber: order.compartment_number,
        boxNumber: order.dropoff_box_number,
        stationId: order.station_id,
        customerName: order.customer_name,
        status: order.status,
        trackingToken: order.tracking_token || null,
      },
    });
  } catch (err) {
    next(err);
  }
}

// Shared helper: formats pickup order payload & live V5Pay QRPH checkout info after PIN or Face verification
async function buildPickupVerifyPayload(order) {
  const billedAmount = order.amount ? parseFloat(order.amount) : 180.00;
  const weightKg = order.weight_kg ? parseFloat(order.weight_kg) : 4.5;
  const isPaid = Boolean(order.is_paid);

  let paymentInit = {
    epaymentEnabled: false,
    isPaid,
    paymentProvider: null,
    gatewayMode: null,
    merchantOrderNo: null,
    qrCode: null,
    qrCodeUrl: null,
    deepLink: null,
    expiresAt: null,
    error: null,
  };

  if (!isPaid) {
    try {
      const result = await initV5PayDirectQrForOrder(order.id);
      if (result) {
        paymentInit = { ...paymentInit, ...result };
      }
    } catch (gatewayErr) {
      console.warn('[OrdersController] Non-blocking gateway checkout fallback:', gatewayErr.message);
      paymentInit.error = gatewayErr.message || 'Unable to initialize ePayment QR.';
    }
  } else {
    paymentInit.epaymentEnabled = true;
  }

  return {
    orderId: order.id,
    assignedBox: order.pickup_box_number || order.compartment_number,
    customerName: order.customer_name,
    serviceTier: order.service_tier,
    weightKg,
    amount: billedAmount,
    isPaid: Boolean(isPaid || paymentInit.isPaid),
    epaymentEnabled: Boolean(paymentInit.epaymentEnabled),
    paymentProvider: paymentInit.paymentProvider || null,
    gatewayMode: paymentInit.gatewayMode || null,
    merchantOrderNo: paymentInit.merchantOrderNo || null,
    qrCode: paymentInit.qrCode || null,
    qrCodeUrl: paymentInit.qrCodeUrl || null,
    deepLink: paymentInit.deepLink || null,
    expiresAt: paymentInit.expiresAt || null,
    paymentError: paymentInit.error || null,
  };
}

// POST /api/orders/verify-pin
export async function handleVerifyPin(req, res, next) {
  try {
    const { pin, stationId } = req.body;
    const order = await orderService.verifyClaimPin(pin, stationId);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Invalid claim PIN or order is not ready for pickup at this locker.',
      });
    }

    const payload = await buildPickupVerifyPayload(order);

    return res.status(200).json({
      success: true,
      message: 'Claim PIN verified successfully.',
      data: payload,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// POST /api/orders/verify-face
export async function handleVerifyPickupFace(req, res, next) {
  try {
    const { stationId, embedding } = req.body;
    const matchResult = await orderService.verifyPickupFace(stationId, embedding);

    if (!matchResult || !matchResult.matched || !matchResult.order) {
      return res.status(404).json({
        success: false,
        message: 'Face did not match any order ready for pickup at this locker. Please try again or use your Claim PIN.',
        similarity: matchResult ? matchResult.similarity : 0,
      });
    }

    const payload = await buildPickupVerifyPayload(matchResult.order);
    payload.similarity = matchResult.similarity;

    return res.status(200).json({
      success: true,
      message: 'Face recognized successfully.',
      data: payload,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// DELETE /api/orders/:id/face-scan (Deletes ephemeral face embedding after pickup unlock)
export async function handleDeleteOrderFaceScan(req, res, next) {
  try {
    const { id } = req.params;
    await assertBoundStationOwnsOrder(req, id);
    const result = await orderService.deleteOrderFaceScan(id);
    return res.status(200).json({
      success: true,
      deleted: result.deleted,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// POST /api/orders/:id/payment/init (Initiates or reuses a V5Pay Direct QRPH code for pickup checkout)
export async function handleInitOrderPayment(req, res, next) {
  try {
    const { id } = req.params;
    await assertBoundStationOwnsOrder(req, id);
    const forceRefresh = Boolean(req.body && req.body.forceRefresh);
    const data = await initV5PayDirectQrForOrder(id, { forceRefresh });

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// GET /api/orders/:id/payment/status (Checks order payment state & throttled V5Pay query fallback)
export async function handleGetOrderPaymentStatus(req, res, next) {
  try {
    const { id } = req.params;
    await assertBoundStationOwnsOrder(req, id);
    const data = await getOrderPaymentStatus(id);

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// Removed deprecated payment bypass endpoint: always responds 410 Gone.
// POST /api/orders/:id/confirm-payment
export async function handleConfirmPayment(req, res) {
  return res.status(410).json({
    success: false,
    message: 'This deprecated payment confirmation endpoint has been removed. Use V5Pay QRPH verification.',
  });
}

// GET /api/orders/analytics/payments (KPIs & Financial charts for Operator Dashboard)
export async function handleGetPaymentAnalytics(req, res, next) {
  try {
    const { stationId } = req.query;
    const analytics = await orderService.getPaymentAnalytics(stationId, req.user.id);

    return res.status(200).json({
      success: true,
      data: analytics,
    });
  } catch (err) {
    next(err);
  }
}

// GET /api/orders/analytics/overview (Operator-scoped 3-Tier Analytics Overview)
export async function handleGetOperatorAnalyticsOverview(req, res, next) {
  try {
    const q = req.query || {};
    const data = await orderService.getOperatorAnalyticsOverview(req.user.id, {
      days: q.days,
      month: q.month,
      stationId: q.stationId,
    });

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// GET /api/orders/:id
export async function handleGetOrder(req, res, next) {
  try {
    const { id } = req.params;
    const order = await orderService.getOrderById(id);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found.',
      });
    }

    const token = extractBearerToken(req);
    const authUser = verifyJwt(token);

    if (authUser) {
      // Check live account status in PostgreSQL before trusting any operator/rider/admin JWT
      // (so suspended or subscription-expired accounts are blocked immediately).
      const statusCheck = await verifyActiveAccountStatus(authUser);
      if (!statusCheck.ok) {
        return res.status(statusCheck.statusCode).json({
          success: false,
          message: statusCheck.message,
        });
      }
      authUser.operatorId = statusCheck.operatorId;

      if (authUser.role === 'operator') {
        await orderService.assertOperatorOwnsOrder(id, authUser.id);
      } else if (authUser.role === 'rider') {
        if (!authUser.operatorId) {
          return res.status(403).json({
            success: false,
            message: 'Forbidden: Rider is not assigned to an operator.',
          });
        }
        await orderService.assertOperatorOwnsOrder(id, authUser.operatorId);
      } else if (authUser.role !== 'super_admin') {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: Insufficient permissions for this order.',
        });
      }

      const { tracking_token, ...safeOrder } = order;
      return res.status(200).json({
        success: true,
        data: safeOrder,
      });
    }

    // Public QR order tracking view: strictly gate claim_pin and online prepay behind tracking_token
    const providedToken = String((req.query && req.query.t) || '').trim();
    const tokenValid = isValidTrackingToken(order.tracking_token, providedToken);
    const gwState = await getActiveStationV5PayAccount(order.station_id);
    const epaymentReady = Boolean(gwState && gwState.epaymentEnabled && gwState.account);
    const prepayStatuses = ['in_wash', 'ready_for_delivery', 'ready_for_pickup'];
    const canPrepay = Boolean(
      tokenValid &&
        !order.is_paid &&
        Number(order.amount) > 0 &&
        epaymentReady &&
        prepayStatuses.includes(String(order.status || '').toLowerCase())
    );
    const revealedClaimPin =
      tokenValid && Boolean(order.is_paid) && order.status === 'ready_for_pickup'
        ? order.claim_pin || null
        : null;

    const publicOrder = {
      id: order.id,
      station_id: order.station_id,
      station_name: order.station_name,
      customer_name: order.customer_name,
      compartment_number: order.compartment_number,
      dropoff_box_number: order.dropoff_box_number,
      pickup_box_number: order.pickup_box_number,
      status: order.status,
      service_tier: order.service_tier,
      service_size: order.service_size,
      temperature: order.temperature,
      special_instructions: order.special_instructions,
      weight_kg: order.weight_kg,
      amount: order.amount,
      is_paid: order.is_paid,
      epayment_enabled: epaymentReady,
      can_prepay: canPrepay,
      has_face_scan: Boolean(order.has_face_scan),
      has_valid_token: tokenValid,
      claim_pin: revealedClaimPin,
      selected_addons: order.selected_addons || [],
      created_at: order.created_at,
      updated_at: order.updated_at,
    };
    return res.status(200).json({
      success: true,
      data: publicOrder,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// POST /api/orders/:id/public-payment/init (Public QR Tracker V5Pay QRPH creation)
export async function handlePublicInitOrderPayment(req, res, next) {
  try {
    const { id } = req.params;
    const trackingToken =
      (req.body && req.body.trackingToken) || (req.query && req.query.t) || '';

    const order = await orderService.getOrderById(id);
    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found.',
      });
    }

    if (!isValidTrackingToken(order.tracking_token, trackingToken)) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Invalid or missing QR tracking token.',
      });
    }

    const forceRefresh = Boolean(req.body && req.body.forceRefresh);
    const productType = (req.body && req.body.productType) || 'QRPH_GCASH';
    const redirectUrl = (req.body && req.body.redirectUrl) || '';
    const data = await initV5PayDirectQrForOrder(id, {
      forceRefresh,
      channel: 'online_tracker',
      productType,
      redirectUrl,
    });

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// GET /api/orders/:id/public-payment/status (Public QR Tracker V5Pay status polling)
export async function handlePublicGetOrderPaymentStatus(req, res, next) {
  try {
    const { id } = req.params;
    const trackingToken = (req.query && req.query.t) || '';

    const order = await orderService.getOrderById(id);
    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found.',
      });
    }

    if (!isValidTrackingToken(order.tracking_token, trackingToken)) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Invalid or missing QR tracking token.',
      });
    }

    const statusData = await getOrderPaymentStatus(id);
    let latestOrder = order;
    let claimPin = null;

    if (statusData && statusData.isPaid) {
      latestOrder = (await orderService.getOrderById(id)) || order;
      if (Boolean(latestOrder.is_paid) && latestOrder.status === 'ready_for_pickup') {
        claimPin = latestOrder.claim_pin || null;
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        ...statusData,
        orderStatus: latestOrder.status,
        claimPin,
      },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// GET /api/orders
export async function handleListOrders(req, res, next) {
  try {
    const { status } = req.query;
    let opId = null;
    if (req.user && req.user.role === 'operator') {
      opId = Number(req.user.id);
    } else if (req.user && req.user.role === 'rider') {
      if (!req.user.operatorId) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: Rider is not assigned to an operator.',
        });
      }
      opId = Number(req.user.operatorId);
    } else {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Operator scope is required.',
      });
    }
    const isOperator = Boolean(req.user && req.user.role === 'operator');
    const orders = await orderService.listOrders(status, opId, {
      includeClaimPin: isOperator,
    });

    let smsGatewayEnabled = false;
    if (isOperator && opId) {
      try {
        smsGatewayEnabled = await isOperatorSmsGatewayActive(opId);
      } catch (smsErr) {
        smsGatewayEnabled = false;
      }
    }

    return res.status(200).json({
      success: true,
      count: orders.length,
      smsGatewayEnabled,
      data: orders,
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/orders/:id/collect (Rider collects dirty laundry from locker)
export async function handleDriverCollect(req, res, next) {
  try {
    const { id } = req.params;
    if (!req.user || req.user.role !== 'rider' || !req.user.operatorId) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Rider must be assigned to an operator.',
      });
    }
    await orderService.assertOperatorOwnsOrder(id, req.user.operatorId);
    const order = await orderService.collectOrderByDriver(id);

    return res.status(200).json({
      success: true,
      message: `Order ${id} collected by driver. Compartment is now available.`,
      data: order,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// POST /api/orders/:id/intake (Facility operator updates weight & price)
export async function handleOrderIntake(req, res, next) {
  try {
    const { id } = req.params;
    const { weightKg, amount, selectedAddons } = req.body;
    await orderService.assertOperatorOwnsOrder(id, req.user.id);
    const order = await orderService.updateOrderIntake(id, weightKg, amount, selectedAddons);

    return res.status(200).json({
      success: true,
      message: `Order ${id} intake completed. Moved to In Wash.`,
      data: order,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// POST /api/orders/:id/ready-for-delivery (Facility marks order ready for rider delivery)
export async function handleMarkReadyForDelivery(req, res, next) {
  try {
    const { id } = req.params;
    await orderService.assertOperatorOwnsOrder(id, req.user.id);
    const order = await orderService.markOrderReadyForDelivery(id);

    return res.status(200).json({
      success: true,
      message: `Order ${id} is now ready for delivery.`,
      data: order,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// POST /api/orders/:id/deliver (Driver delivers clean laundry back to locker)
export async function handleDriverDeliver(req, res, next) {
  try {
    const { id } = req.params;
    const { stationId, boxNumber } = req.body || {};
    if (!req.user || req.user.role !== 'rider' || !req.user.operatorId) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Rider must be assigned to an operator.',
      });
    }
    const targetStationId = typeof stationId === 'string' ? stationId.trim() : '';
    if (!targetStationId) {
      return res.status(400).json({
        success: false,
        message: 'stationId is required to deliver an order.',
      });
    }
    await orderService.assertOperatorOwnsOrder(id, req.user.operatorId);
    await lockerService.assertOperatorOwnsStation(targetStationId, req.user.operatorId);
    const order = await orderService.deliverCleanOrder(id, targetStationId, boxNumber);

    return res.status(200).json({
      success: true,
      message: `Order ${id} placed in Box ${boxNumber}. Ready for customer pickup.`,
      data: {
        orderId: order.id,
        pickupBoxNumber: order.pickup_box_number,
        status: order.status,
      },
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// POST /api/orders/:id/hardware-failed (Kiosk rolls back uncommitted drop-off & deactivates faulty door)
export async function handleHardwareFailedRollback(req, res, next) {
  try {
    const { id } = req.params;
    await assertBoundStationOwnsOrder(req, id);
    const deactivateDoor = req.body && req.body.deactivateDoor !== undefined
      ? Boolean(req.body.deactivateDoor)
      : true;

    const result = await orderService.rollbackFailedDropoffOrder(id, deactivateDoor);

    return res.status(200).json({
      success: true,
      message: `Order ${id} cancelled due to locker door error. Box #${result.boxNumber} marked ${result.compartmentStatus}.`,
      data: result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}
