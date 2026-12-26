import { Router } from 'express';
import * as stationsController from '../controllers/stations.controller.js';
import {
  requireAuth,
  requireKioskAuth,
  requireKioskPairingAuth,
  requireOperatorOrKiosk,
  requireOperatorOrKioskPairing,
} from '../middleware/auth.js';
import { kioskVerifyRateLimiter } from '../middleware/rateLimit.js';

const router = Router();

// Fleet locker stations list for operator dashboard & rider
router.get('/', requireAuth('operator', 'rider'), stationsController.handleGetAllStations);

// Pairing & binding lifecycle routes (provisioned by Super Admin; confirmed/polled by physical kiosk)
router.post('/pair-request', requireAuth('super_admin'), stationsController.handlePairRequest);
router.get('/:stationId/pairing-status', requireOperatorOrKioskPairing, stationsController.handleGetPairingStatus);
router.post('/pair-confirm', requireKioskPairingAuth, stationsController.handlePairConfirm);
router.post('/pair-decline', requireKioskPairingAuth, stationsController.handlePairDecline);
router.post('/:stationId/unbind', requireAuth('super_admin'), stationsController.handleUnbindStation);

// Save and synchronize locker station settings and door sizes to database
router.post('/sync', requireKioskPairingAuth, stationsController.handleSyncSettings);

// Live compartment availability for kiosk display
router.get('/:id/availability', requireOperatorOrKiosk, stationsController.handleGetAvailability);

// Idle kiosk advertisement/media playlist for kiosk screen saver
router.get('/:id/media', requireOperatorOrKiosk, stationsController.handleGetStationMediaAds);

// Live full compartment telemetry for Operator Dashboard, Rider & Super Admin
router.get('/:id/compartments', requireAuth('operator', 'rider', 'super_admin'), stationsController.handleGetCompartments);

// Activate or deactivate a specific compartment door (maintenance toggle)
router.patch('/:stationId/compartments/:boxNumber/status', requireAuth('operator'), stationsController.handleUpdateCompartmentStatus);
router.post('/:stationId/compartments/:boxNumber/status', requireAuth('operator'), stationsController.handleUpdateCompartmentStatus);

// Operator Level 2 Machine ePayment Configuration (link V5Pay account & toggle ON/OFF)
router.patch('/:stationId/payment', requireAuth('operator'), stationsController.handleUpdateStationPayment);

// Remote door open command queue (Rider / Operator -> Kiosk SDK)
router.post('/:stationId/remote-open', requireAuth('operator', 'rider'), stationsController.handleRemoteOpenDoor);
router.get('/:stationId/remote-commands', requireKioskAuth, stationsController.handlePollRemoteCommands);

// Live physical door latch sensor sync (Kiosk RS485 IsBoxsOpen/IsBoxOpen -> PostgreSQL)
router.post('/:stationId/door-sensors', requireKioskAuth, stationsController.handleReportDoorSensors);

// Kiosk technician Master Setup PIN verification
router.post('/verify-master-pin', kioskVerifyRateLimiter, requireKioskPairingAuth, stationsController.handleVerifyMasterPin);

export default router;
