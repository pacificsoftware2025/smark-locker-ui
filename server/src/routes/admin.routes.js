import { Router } from 'express';
import {
  handleAdminRegister,
  handleAdminLogin,
  handleAdminLogout,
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
  handleListAuditLogs,
  handleListSystemLogs,
  handleGetMasterPinStatus,
  handleUpdateMasterPin,
} from '../controllers/admin.controller.js';
import { requireAuth, requireSuperAdminBootstrapKey } from '../middleware/auth.js';
import {
  loginRateLimiter,
  adminRegisterRateLimiter,
  testSmsRateLimiter,
} from '../middleware/rateLimit.js';

// ==============================================================================
// SUPER ADMIN ROUTES: /api/admin
// ==============================================================================
const router = Router();

// Super Admin Authentication
router.post('/register', adminRegisterRateLimiter, requireSuperAdminBootstrapKey, handleAdminRegister);
router.post('/login', loginRateLimiter, handleAdminLogin);
router.post('/logout', requireAuth('super_admin'), handleAdminLogout);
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
router.post('/sms/operators/:operatorId/test', testSmsRateLimiter, requireAuth('super_admin'), handleSendTestSms);
router.get('/sms/logs', requireAuth('super_admin'), handleListSmsLogs);

// Audit Logs, System Logs & Platform Settings (Phase 4)
router.get('/audit-logs', requireAuth('super_admin'), handleListAuditLogs);
router.get('/system-logs', requireAuth('super_admin'), handleListSystemLogs);
router.get('/settings/master-pin', requireAuth('super_admin'), handleGetMasterPinStatus);
router.put('/settings/master-pin', requireAuth('super_admin'), handleUpdateMasterPin);

export default router;
