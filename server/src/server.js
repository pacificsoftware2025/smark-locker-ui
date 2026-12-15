import { app } from './app.js';
import { ENV } from './config/env.js';
import { syncExpiredOperators } from './services/authService.js';
import { syncOfflineStations } from './services/systemLogService.js';

const PORT = ENV.port;

app.listen(PORT, () => {
  console.log(`==============================================`);
  console.log(`Smart Locker API server running on port ${PORT}`);
  console.log(`Environment: ${ENV.nodeEnv}`);
  console.log(`Health check: http://localhost:${PORT}/api/health`);
  console.log(`==============================================`);

  // Periodically auto-suspend expired operators & detect silent offline stations
  syncExpiredOperators().catch(() => {});
  syncOfflineStations().catch(() => {});
  setInterval(() => {
    syncExpiredOperators().catch(() => {});
    syncOfflineStations().catch(() => {});
  }, 30000);
});
