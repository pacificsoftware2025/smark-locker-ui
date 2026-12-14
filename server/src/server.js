import { app } from './app.js';
import { ENV } from './config/env.js';
import { syncExpiredOperators } from './services/authService.js';

const PORT = ENV.port;

app.listen(PORT, () => {
  console.log(`==============================================`);
  console.log(`Smart Locker API server running on port ${PORT}`);
  console.log(`Environment: ${ENV.nodeEnv}`);
  console.log(`Health check: http://localhost:${PORT}/api/health`);
  console.log(`==============================================`);

  // Periodically auto-suspend any operators whose subscription has elapsed
  syncExpiredOperators().catch(() => {});
  setInterval(() => {
    syncExpiredOperators().catch(() => {});
  }, 30000);
});
