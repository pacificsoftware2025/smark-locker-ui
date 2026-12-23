import { Router } from 'express';
import {
  handleRegister,
  handleLogin,
  handleGetMe,
  handleUpdateMe,
  handleListOperators,
  handleRegisterRider,
  handleLoginRider,
  handleGetRiderMe,
  handleListRiders,
  handleUpdateRiderPassword,
  handleDeleteRider,
  handleLogout,
} from '../controllers/auth.controller.js';

import {
  requireAuth,
  requireOperatorRegisterKey,
  requireAdminRegisterAccess,
} from '../middleware/auth.js';
import { loginRateLimiter } from '../middleware/rateLimit.js';

// ==============================================================================
// AUTHENTICATION ROUTES: /api/auth
// ==============================================================================
const router = Router();

// Operator Authentication & Directory
router.post('/register', requireOperatorRegisterKey, handleRegister);
router.post('/login', loginRateLimiter, handleLogin);
router.post('/logout', requireAuth('operator', 'rider'), handleLogout);
router.get('/me', requireAuth('operator'), handleGetMe);
router.patch('/me', requireAuth('operator'), handleUpdateMe);
router.get('/operators', requireAuth('super_admin'), handleListOperators);

// Rider / Delivery Driver Authentication & Directory
router.post('/rider/register', requireAdminRegisterAccess, handleRegisterRider);
router.post('/rider/login', loginRateLimiter, handleLoginRider);
router.get('/rider/me', requireAuth('rider'), handleGetRiderMe);
router.get('/riders', requireAuth('operator'), handleListRiders);
router.patch('/riders/:id/password', requireAuth('operator'), handleUpdateRiderPassword);
router.delete('/riders/:id', requireAuth('operator'), handleDeleteRider);

export default router;
