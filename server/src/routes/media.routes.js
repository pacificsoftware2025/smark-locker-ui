import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { handleSingleMediaUpload } from '../config/mediaStorage.js';
import * as mediaController from '../controllers/media.controller.js';

const router = Router();

router.get('/', requireAuth('operator'), mediaController.handleListOperatorMediaAds);
router.post(
  '/',
  requireAuth('operator'),
  handleSingleMediaUpload,
  mediaController.handleCreateOperatorMediaAd
);
router.patch('/:id', requireAuth('operator'), mediaController.handleUpdateOperatorMediaAd);
router.delete('/:id', requireAuth('operator'), mediaController.handleDeleteOperatorMediaAd);

export default router;
