import { Router } from 'express';
import ordersRouter from './orders.routes.js';
import stationsRouter from './stations.routes.js';
import authRouter from './auth.routes.js';
import pricingRouter from './pricing.routes.js';
import faceTestRouter from './faceTest.routes.js';
import adminRouter from './admin.routes.js';
import paymentsRouter from './payments.routes.js';
import webhooksRouter from './webhooks.routes.js';
import mediaRouter from './media.routes.js';
import { ENV } from '../config/env.js';

const apiRouter = Router();

// Health check endpoint
apiRouter.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'smart-locker-api', timestamp: new Date().toISOString() });
});

// Mount modules
apiRouter.use('/auth', authRouter);
apiRouter.use('/orders', ordersRouter);
apiRouter.use('/stations', stationsRouter);
apiRouter.use('/pricing', pricingRouter);
if (ENV.nodeEnv !== 'production') {
  apiRouter.use('/face-test', faceTestRouter);
}
apiRouter.use('/admin', adminRouter);
apiRouter.use('/payments', paymentsRouter);
apiRouter.use('/webhooks', webhooksRouter);
apiRouter.use('/media', mediaRouter);

export default apiRouter;
