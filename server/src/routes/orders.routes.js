import { Router } from 'express';
import * as ordersController from '../controllers/orders.controller.js';
import { validateDropoffPayload, validatePinPayload } from '../middleware/validate.js';
import { requireAuth, requireKioskAuth } from '../middleware/auth.js';
import { kioskVerifyRateLimiter, publicPaymentInitRateLimiter } from '../middleware/rateLimit.js';

const router = Router();

// List all orders with optional ?status= query (for Operator & Rider)
router.get('/', requireAuth('operator', 'rider'), ordersController.handleListOrders);

// Drop-off order creation (when customer taps Save & Unlock on Kiosk)
router.post('/dropoff', requireKioskAuth, validateDropoffPayload, ordersController.handleDropoff);

// Rollback drop-off & deactivate compartment if physical locker door fails to open on Kiosk
router.post('/:id/hardware-failed', requireKioskAuth, ordersController.handleHardwareFailedRollback);

// Finalize paid pickup ONLY after physical kiosk door unlock succeeds (or log fault without revoking payment)
router.post('/:id/pickup-unlocked', requireKioskAuth, ordersController.handlePickupUnlocked);
router.post('/:id/pickup-hardware-failed', requireKioskAuth, ordersController.handlePickupHardwareFailed);

// Claim PIN or Face Scan verification on Kiosk Pickup screen
router.post('/verify-pin', kioskVerifyRateLimiter, requireKioskAuth, validatePinPayload, ordersController.handleVerifyPin);
router.post('/verify-face', kioskVerifyRateLimiter, requireKioskAuth, ordersController.handleVerifyPickupFace);

// Delete ephemeral face scan record once customer successfully opens pickup compartment
router.delete('/:id/face-scan', requireKioskAuth, ordersController.handleDeleteOrderFaceScan);

// V5Pay Direct QRPH initiation & payment status polling on Kiosk
router.post('/:id/payment/init', requireKioskAuth, ordersController.handleInitOrderPayment);
router.get('/:id/payment/status', requireKioskAuth, ordersController.handleGetOrderPaymentStatus);

// Removed deprecated payment bypass endpoint: always return 410 Gone
router.post('/:id/confirm-payment', ordersController.handleConfirmPayment);

// Operator-only manual payment settlement & optional remote compartment release (V5Pay outage fallback)
router.post('/:id/manual-release', requireAuth('operator'), ordersController.handleManualReleaseOrder);

// Financial analytics & KPIs for Operator Dashboard
router.get('/analytics/payments', requireAuth('operator'), ordersController.handleGetPaymentAnalytics);
router.get('/analytics/overview', requireAuth('operator'), ordersController.handleGetOperatorAnalyticsOverview);
router.get('/analytics/lockers', requireAuth('operator'), ordersController.handleGetOperatorLockerAnalytics);

// Public QR Tracker V5Pay online pre-payment initiation & status polling (gated by tracking_token)
router.post('/:id/public-payment/init', publicPaymentInitRateLimiter, ordersController.handlePublicInitOrderPayment);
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
