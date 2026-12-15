import { Router } from 'express';
import {
  handleAdminRegister,
  handleAdminLogin,
  handleAdminGetMe,
  handleGetAnalytics,
  handleListOperators,
  handleCreateOperator,
  handleUpdateOperatorStatus,
  handleUpdateOperatorValidity,
  handleGetOperatorLockers,
  handleListStationsFleet,
  handleListOperatorSmsConfigs,
  handleUpdateOperatorSmsConfig,
  handleSendTestSms,
  handleListSmsLogs,
  handleListStationPaymentConfigs,
  handleUpdateStationPaymentConfig,
  handleTestStationPaymentConnection,
  handleListStationPaymentLogs,
  handleListAuditLogs,
  handleListSystemLogs,
  handleGetMasterPinStatus,
  handleUpdateMasterPin,
} from '../controllers/admin.controller.js';
import { requireAuth, requireOperatorRegisterKey } from '../middleware/auth.js';

// ==============================================================================
// SUPER ADMIN ROUTES: /api/admin
// ==============================================================================
const router = Router();

// Super Admin Authentication
router.post('/register', requireOperatorRegisterKey, handleAdminRegister);
router.post('/login', handleAdminLogin);
router.get('/me', requireAuth('super_admin'), handleAdminGetMe);

// Platform Analytics
router.get('/analytics', requireAuth('super_admin'), handleGetAnalytics);

// Operator Management
router.get('/operators', requireAuth('super_admin'), handleListOperators);
router.post('/operators', requireAuth('super_admin'), handleCreateOperator);
router.patch('/operators/:id/status', requireAuth('super_admin'), handleUpdateOperatorStatus);
router.patch('/operators/:id/validity', requireAuth('super_admin'), handleUpdateOperatorValidity);
router.get('/operators/:id/lockers', requireAuth('super_admin'), handleGetOperatorLockers);

// Full Fleet Overview
router.get('/stations', requireAuth('super_admin'), handleListStationsFleet);

// Optional SMS Gateway Binding (Phase 2)
router.get('/sms/operators', requireAuth('super_admin'), handleListOperatorSmsConfigs);
router.put('/sms/operators/:operatorId', requireAuth('super_admin'), handleUpdateOperatorSmsConfig);
router.post('/sms/operators/:operatorId/test', requireAuth('super_admin'), handleSendTestSms);
router.get('/sms/logs', requireAuth('super_admin'), handleListSmsLogs);

// Per-Locker ePayment Gateway Binding (Phase 3)
router.get('/payments/stations', requireAuth('super_admin'), handleListStationPaymentConfigs);
router.put('/payments/stations/:stationId', requireAuth('super_admin'), handleUpdateStationPaymentConfig);
router.post('/payments/stations/:stationId/test', requireAuth('super_admin'), handleTestStationPaymentConnection);
router.get('/payments/stations/:stationId/logs', requireAuth('super_admin'), handleListStationPaymentLogs);

// Audit Logs, System Logs & Platform Settings (Phase 4)
router.get('/audit-logs', requireAuth('super_admin'), handleListAuditLogs);
router.get('/system-logs', requireAuth('super_admin'), handleListSystemLogs);
router.get('/settings/master-pin', requireAuth('super_admin'), handleGetMasterPinStatus);
router.put('/settings/master-pin', requireAuth('super_admin'), handleUpdateMasterPin);

export default router;
