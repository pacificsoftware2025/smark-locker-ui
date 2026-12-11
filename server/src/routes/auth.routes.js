import { Router } from 'express';
import {
  handleRegister,
  handleLogin,
  handleGetMe,
  handleListOperators,
  handleRegisterRider,
  handleLoginRider,
  handleGetRiderMe,
  handleListRiders,
} from '../controllers/auth.controller.js';

import {
  requireAuth,
  requireOperatorRegisterKey,
  requireAdminRegisterAccess,
} from '../middleware/auth.js';

// ==============================================================================
// AUTHENTICATION ROUTES: /api/auth
// ==============================================================================
const router = Router();

// Operator Authentication & Directory
router.post('/register', requireOperatorRegisterKey, handleRegister);
router.post('/login', handleLogin);
router.get('/me', requireAuth('operator'), handleGetMe);
router.get('/operators', requireAuth('super_admin'), handleListOperators);

// Rider / Delivery Driver Authentication & Directory
router.post('/rider/register', requireAdminRegisterAccess, handleRegisterRider);
router.post('/rider/login', handleLoginRider);
router.get('/rider/me', requireAuth('rider'), handleGetRiderMe);
router.get('/riders', requireAuth('operator'), handleListRiders);

export default router;
