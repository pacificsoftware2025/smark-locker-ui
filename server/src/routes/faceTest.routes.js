import { Router } from 'express';
import * as faceTestController from '../controllers/faceTest.controller.js';
import { safeEqual } from '../utils/safeEqual.js';

const router = Router();

function requireFaceTestKey(req, res, next) {
  const configuredKey = process.env.FACE_TEST_API_KEY;
  if (!configuredKey) {
    return res.status(503).json({ success: false, message: 'Face test endpoint is disabled.' });
  }
  const provided = req.get('x-face-test-key');
  if (!safeEqual(String(provided || ''), String(configuredKey))) {
    return res.status(401).json({ success: false, message: 'Unauthorized face-test request.' });
  }
  return next();
}

router.use(requireFaceTestKey);

router.post('/enroll', faceTestController.handleEnrollFaceTest);
router.post('/verify', faceTestController.handleVerifyFaceTest);

export default router;
