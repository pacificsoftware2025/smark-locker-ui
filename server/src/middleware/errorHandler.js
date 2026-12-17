import { ENV } from '../config/env.js';
import { recordSystemLog } from '../services/systemLogService.js';

// ==============================================================================
// MIDDLEWARE: Global Error Handler
// ==============================================================================

export function errorHandler(err, req, res, next) {
  const cleanUrl = String(req.originalUrl || req.url || '/').split('?')[0];
  console.error('[Server Error]', {
    message: err.message,
    stack: err.stack,
    url: cleanUrl,
    method: req.method,
  });

  const statusCode = err.statusCode || 500;
  if (statusCode >= 500) {
    const cleanPath = String(req.path || (req.originalUrl || '').split('?')[0] || '/').slice(0, 200);
    const cleanErrMsg = String(err.message || 'Internal Server Error').slice(0, 500);
    recordSystemLog({
      category: 'error',
      sourceId: 'SERVER',
      tag: 'Server Error',
      severity: 'error',
      message: `${req.method} ${cleanPath} failed (${statusCode}): ${cleanErrMsg}`.slice(0, 500),
      details: { method: req.method, path: cleanPath, statusCode },
    }).catch(function () {});
  }

  let clientMessage = err.message || 'Internal Server Error';
  if (statusCode >= 500 && ENV.nodeEnv === 'production') {
    clientMessage = 'Internal Server Error';
  }

  res.status(statusCode).json({
    success: false,
    message: clientMessage,
  });
}
