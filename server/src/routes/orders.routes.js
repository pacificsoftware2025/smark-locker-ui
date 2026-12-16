import { Router } from 'express';
import * as ordersController from '../controllers/orders.controller.js';
import { validateDropoffPayload, validatePinPayload } from '../middleware/validate.js';
import { requireAuth, requireKioskAuth } from '../middleware/auth.js';

const router = Router();

// List all orders with optional ?status= query (for Operator & Rider)
router.get('/', requireAuth('operator', 'rider'), ordersController.handleListOrders);

// Drop-off order creation (when customer taps Save & Unlock on Kiosk)
router.post('/dropoff', requireKioskAuth, validateDropoffPayload, ordersController.handleDropoff);

// Rollback drop-off & deactivate compartment if physical locker door fails to open on Kiosk
router.post('/:id/hardware-failed', requireKioskAuth, ordersController.handleHardwareFailedRollback);

// Claim PIN or Face Scan verification on Kiosk Pickup screen
router.post('/verify-pin', requireKioskAuth, validatePinPayload, ordersController.handleVerifyPin);
router.post('/verify-face', requireKioskAuth, ordersController.handleVerifyPickupFace);

// Delete ephemeral face scan record once customer successfully opens pickup compartment
router.delete('/:id/face-scan', requireKioskAuth, ordersController.handleDeleteOrderFaceScan);

// V5Pay Direct QRPH initiation & payment status polling on Kiosk
router.post('/:id/payment/init', requireKioskAuth, ordersController.handleInitOrderPayment);
router.get('/:id/payment/status', requireKioskAuth, ordersController.handleGetOrderPaymentStatus);

// DEPRECATED: removed from kiosk in Phase 5
// Cashless payment confirmation (QRPH / GCash) on Kiosk to unlock compartment
router.post('/:id/confirm-payment', requireKioskAuth, ordersController.handleConfirmPayment);

// Financial analytics & KPIs for Operator Dashboard
router.get('/analytics/payments', requireAuth('operator'), ordersController.handleGetPaymentAnalytics);
router.get('/analytics/overview', requireAuth('operator'), ordersController.handleGetOperatorAnalyticsOverview);

// Public QR Tracker V5Pay online pre-payment initiation & status polling (gated by tracking_token)
router.post('/:id/public-payment/init', ordersController.handlePublicInitOrderPayment);
router.get('/:id/public-payment/status', ordersController.handlePublicGetOrderPaymentStatus);

// Check order status (public QR tracker returns sanitized status only; never exposes tracking_token)
router.get('/:id', ordersController.handleGetOrder);

// Rider collects dirty laundry from locker compartment
router.post('/:id/collect', requireAuth('rider'), ordersController.handleDriverCollect);

// Facility operator updates laundry price, marks in_wash
router.post('/:id/intake', requireAuth('operator'), ordersController.handleOrderIntake);

// Facility operator marks washed laundry ready for rider delivery
router.post('/:id/ready-for-delivery', requireAuth('operator'), ordersController.handleMarkReadyForDelivery);

// Rider delivers clean laundry back to locker compartment
router.post('/:id/deliver', requireAuth('rider'), ordersController.handleDriverDeliver);

export default router;
