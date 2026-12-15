import { Router } from 'express';
import {
  handleListOperatorMerchants,
  handleCreateOperatorMerchant,
  handleUpdateOperatorMerchant,
  handleDeleteOperatorMerchant,
  handleTestOperatorMerchant,
  handleListOperatorStationPaymentLogs,
  handleListOperatorPaymentRecords,
} from '../controllers/payments.controller.js';
import { requireAuth } from '../middleware/auth.js';

// ==============================================================================
// OPERATOR PAYMENT ROUTES: /api/payments
// ==============================================================================
const router = Router();

router.get('/merchants', requireAuth('operator'), handleListOperatorMerchants);
router.post('/merchants', requireAuth('operator'), handleCreateOperatorMerchant);
router.put('/merchants/:id', requireAuth('operator'), handleUpdateOperatorMerchant);
router.delete('/merchants/:id', requireAuth('operator'), handleDeleteOperatorMerchant);
router.post('/merchants/:id/test', requireAuth('operator'), handleTestOperatorMerchant);
router.get('/stations/:stationId/logs', requireAuth('operator'), handleListOperatorStationPaymentLogs);
router.get('/records', requireAuth('operator'), handleListOperatorPaymentRecords);

export default router;
