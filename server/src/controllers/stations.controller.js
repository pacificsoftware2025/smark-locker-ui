import * as lockerService from '../services/lockerService.js';
import * as mediaAdService from '../services/mediaAdService.js';
import * as adminService from '../services/adminService.js';
import { recordSystemLog } from '../services/systemLogService.js';

// ==============================================================================
// CONTROLLER: Stations & Locker Compartments
// ==============================================================================

// Shared access guard for station endpoints reachable by operator JWT, rider JWT, super admin JWT, or bound station token.
async function assertCanAccessStation(req, stationId) {
  if (req.station) {
    if (String(stationId || '').trim().toUpperCase() !== String(req.station.id || '').trim().toUpperCase()) {
      const err = new Error('Forbidden: Station token does not match target station.');
      err.statusCode = 403;
      throw err;
    }
    return;
  }

  if (req.user) {
    if (req.user.role === 'operator') {
      await lockerService.assertOperatorOwnsStation(stationId, req.user.id);
      return;
    }
    if (req.user.role === 'rider') {
      if (!req.user.operatorId) {
        const err = new Error('Forbidden: Rider is not assigned to an operator.');
        err.statusCode = 403;
        throw err;
      }
      await lockerService.assertOperatorOwnsStation(stationId, req.user.operatorId);
      return;
    }
    if (req.user.role === 'super_admin') {
      return;
    }
    const err = new Error('Forbidden: Insufficient permissions for this station.');
    err.statusCode = 403;
    throw err;
  }
}

// GET /api/stations (Fleet stations list for dashboard)
export async function handleGetAllStations(req, res, next) {
  try {
    let operatorId = null;
    if (req.user && req.user.role === 'operator') {
      operatorId = Number(req.user.id);
    } else if (req.user && req.user.role === 'rider') {
      if (!req.user.operatorId) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: Rider is not assigned to an operator.',
        });
      }
      operatorId = Number(req.user.operatorId);
    } else {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Operator scope is required.',
      });
    }
    const stations = await lockerService.getAllLockerStations(operatorId);
    return res.status(200).json({
      success: true,
      stations: stations,
    });
  } catch (err) {
    next(err);
  }
}

const MACHINE_ID_REGEX = /^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/;

function isValidMachineId(id) {
  if (!id || typeof id !== 'string') return false;
  const clean = id.trim();
  if (clean.includes('@') || clean.includes(' ') || clean.includes('.')) return false;
  return clean.length >= 3 && clean.length <= 30 && MACHINE_ID_REGEX.test(clean);
}

function getClientIp(req) {
  // Rely on Express trust proxy (configured in app.js) so spoofed X-Forwarded-For prefixes are ignored.
  return req.ip || (req.socket && req.socket.remoteAddress) || null;
}

// POST /api/stations/pair-request (Super Admin initiates remote pairing and assigns to an Operator)
export async function handlePairRequest(req, res, next) {
  try {
    const { stationId, stationName, address, branchTag, totalDoors, operatorId, operatorName } = req.body || {};
    if (!req.user || req.user.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Super Admin authorization is required to pair and assign a locker station.',
      });
    }

    const targetOperatorId = Number(operatorId);
    if (!Number.isInteger(targetOperatorId) || targetOperatorId <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Please select a valid target Operator account for this locker station.',
      });
    }

    if (!stationId || !isValidMachineId(stationId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid stationId format. Must be an alphanumeric hardware code (e.g. SLL-12901 or CMH-01), not an email address.',
      });
    }

    const result = await lockerService.requestStationPairing({
      stationId,
      stationName,
      address,
      branchTag,
      totalDoors,
      operatorId: targetOperatorId,
      operatorName,
    });

    try {
      await adminService.recordAdminAuditLog({
        superAdminId: req.user.id,
        action: 'REQUEST_STATION_PAIRING',
        targetType: 'station',
        targetId: String(stationId).trim().toUpperCase(),
        details: {
          operatorId: targetOperatorId,
          stationName: result.name || stationName || null,
          bindingStatus: result.binding_status || 'PENDING_CONFIRMATION',
        },
        ipAddress: getClientIp(req),
      });
    } catch (auditErr) {
      console.warn('[StationsController] Non-blocking audit log warning:', auditErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Pairing request broadcasted to hardware terminal',
      data: result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// GET /api/stations/:stationId/pairing-status (Polled by kiosk & dashboard)
export async function handleGetPairingStatus(req, res, next) {
  try {
    const { stationId } = req.params;

    if (!stationId || !isValidMachineId(stationId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid stationId format. Must be an alphanumeric hardware code (e.g. SLL-12901 or CMH-01).',
      });
    }

    await assertCanAccessStation(req, stationId);

    const statusData = await lockerService.getStationPairingStatus(stationId);
    const comps = await lockerService.getStationCompartments(stationId);
    const realDoorCount = (Array.isArray(comps) && comps.length > 0)
      ? comps.length
      : (Number(statusData.total_compartments) || 16);

    let visiblePairingCode = null;
    if (req.user && req.user.role === 'super_admin') {
      visiblePairingCode = statusData.pairing_code || null;
    }

    return res.status(200).json({
      success: true,
      stationId: stationId,
      bindingStatus: statusData.binding_status || 'UNBOUND',
      pairingCode: visiblePairingCode,
      pairingRequestedAt: statusData.pairing_requested_at || null,
      stationName: statusData.name || null,
      address: statusData.address || null,
      total_compartments: realDoorCount,
      totalDoors: realDoorCount,
      exists: statusData.exists !== false,
      operatorName: statusData.operator_name || statusData.operatorName || null,
      operatorEmail: statusData.operator_email || statusData.operatorEmail || null,
      operatorPhone: statusData.operator_phone || statusData.operatorPhone || '',
      operatorHotline: statusData.operator_hotline || statusData.operatorHotline || '',
      operatorSupportHours: statusData.operator_support_hours || statusData.operatorSupportHours || '',
      operatorBusinessAddress: statusData.operator_business_address || statusData.operatorBusinessAddress || '',
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// POST /api/stations/pair-confirm (Kiosk technician taps Approve)
export async function handlePairConfirm(req, res, next) {
  try {
    const { stationId, pairingCode } = req.body || {};

    if (!stationId || !pairingCode) {
      return res.status(400).json({
        success: false,
        message: 'stationId and pairingCode are required to confirm pairing',
      });
    }

    const result = await lockerService.confirmStationPairing(stationId, pairingCode);

    return res.status(200).json({
      success: true,
      message: 'Hardware kiosk successfully paired and provisioned',
      deviceToken: result.deviceToken,
      data: result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// POST /api/stations/pair-decline (Kiosk technician taps Decline)
export async function handlePairDecline(req, res, next) {
  try {
    const { stationId } = req.body || {};

    if (!stationId) {
      return res.status(400).json({
        success: false,
        message: 'stationId is required to decline pairing',
      });
    }

    const result = await lockerService.declineStationPairing(stationId);

    return res.status(200).json({
      success: true,
      message: 'Pairing request declined by hardware kiosk',
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/stations/:stationId/unbind (Super Admin detaches a bound locker station)
export async function handleUnbindStation(req, res, next) {
  try {
    const { stationId } = req.params;

    if (!req.user || req.user.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Super Admin authorization is required to unbind a locker station.',
      });
    }

    if (!stationId || !isValidMachineId(stationId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid stationId is required to unbind locker.',
      });
    }

    const force = Boolean(req.body && req.body.force === true);
    const result = await lockerService.unbindLockerStation(stationId, null, { force });

    try {
      await adminService.recordAdminAuditLog({
        superAdminId: req.user.id,
        action: 'UNBIND_STATION',
        targetType: 'station',
        targetId: String(stationId).trim().toUpperCase(),
        details: {
          stationName: result.name || null,
          bindingStatus: result.binding_status || 'UNBOUND',
          forced: force,
        },
        ipAddress: getClientIp(req),
      });
    } catch (auditErr) {
      console.warn('[StationsController] Non-blocking audit log warning:', auditErr.message);
    }

    return res.status(200).json({
      success: true,
      message: `Locker station ${stationId} is now UNBOUND. The kiosk terminal will reset to Unassigned pairing mode.`,
      data: result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({
        success: false,
        message: err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(typeof err.occupiedCount === 'number' ? { occupiedCount: err.occupiedCount } : {}),
      });
    }
    next(err);
  }
}

// GET /api/stations/:id/availability
export async function handleGetAvailability(req, res, next) {
  try {
    const { id } = req.params;
    await assertCanAccessStation(req, id);
    const availability = await lockerService.getStationAvailability(id);

    return res.status(200).json({
      success: true,
      stationId: id,
      availability: availability,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// GET /api/stations/:id/compartments
export async function handleGetCompartments(req, res, next) {
  try {
    const { id } = req.params;
    await assertCanAccessStation(req, id);
    const compartments = await lockerService.getStationCompartments(id);

    return res.status(200).json({
      success: true,
      stationId: id,
      compartments: compartments,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// PATCH / POST /api/stations/:stationId/compartments/:boxNumber/status
export async function handleUpdateCompartmentStatus(req, res, next) {
  try {
    const { stationId, boxNumber } = req.params;
    const { isActive, status } = req.body || {};

    if (!stationId || !boxNumber) {
      return res.status(400).json({
        success: false,
        message: 'stationId and boxNumber are required.',
      });
    }

    await lockerService.assertOperatorOwnsStation(stationId, req.user.id);

    let targetActive = null;
    if (typeof isActive === 'boolean') {
      targetActive = isActive;
    } else if (status === 'available') {
      targetActive = true;
    } else if (status === 'maintenance' || status === 'deactivated') {
      targetActive = false;
    }

    if (targetActive === null) {
      return res.status(400).json({
        success: false,
        message: 'Provide isActive (boolean) or status ("available" | "maintenance").',
      });
    }

    const updated = await lockerService.setCompartmentActiveStatus(stationId, boxNumber, targetActive);
    const label = targetActive ? 'activated' : 'deactivated (maintenance)';

    return res.status(200).json({
      success: true,
      message: `Box #${updated.box_number} ${label}.`,
      compartment: updated,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// POST /api/stations/sync
export async function handleSyncSettings(req, res, next) {
  try {
    const { stationId, stationName, locationTag, totalDoors, doorSizes } = req.body;

    if (!stationId) {
      return res.status(400).json({
        success: false,
        message: 'stationId is required to save locker settings',
      });
    }

    const result = await lockerService.syncStationSettings({
      stationId,
      stationName,
      locationTag,
      totalDoors,
      doorSizes,
    });

    return res.status(200).json({
      success: true,
      message: `Station ${stationId} and ${result.compartments.length} compartment door sizes saved to database.`,
      data: result,
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/stations/:stationId/remote-open
export async function handleRemoteOpenDoor(req, res, next) {
  try {
    const { stationId } = req.params;
    const { boxNumber, orderId } = req.body || {};

    if (!stationId || !boxNumber) {
      return res.status(400).json({
        success: false,
        message: 'stationId and boxNumber are required.',
      });
    }

    if (req.user && req.user.role === 'operator') {
      await lockerService.assertOperatorOwnsStation(stationId, req.user.id);
    } else if (req.user && req.user.role === 'rider') {
      if (!req.user.operatorId) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: Rider is not assigned to an operator.',
        });
      }
      await lockerService.assertOperatorOwnsStation(stationId, req.user.operatorId);
      await lockerService.assertRiderCanOpenDoor(stationId, boxNumber, orderId);
    }

    const command = await lockerService.enqueueRemoteOpenDoor(stationId, boxNumber, orderId);
    await recordSystemLog({
      category: 'system',
      sourceId: command.station_id || String(stationId).trim().toUpperCase(),
      tag: 'Remote Door Open',
      severity: 'info',
      message: `${req.user ? req.user.role : 'user'} #${req.user ? req.user.id : '?'} queued remote unlock for Box #${command.box_number}${orderId ? ` (Order ${orderId})` : ''}.`,
      details: {
        actorRole: req.user ? req.user.role : null,
        actorId: req.user ? req.user.id : null,
        stationId: command.station_id,
        boxNumber: command.box_number,
        orderId: orderId || null,
        commandId: command.id,
      },
    });
    return res.status(201).json({
      success: true,
      message: `Unlock command queued for Box #${command.box_number}.`,
      command,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// GET /api/stations/:stationId/remote-commands
export async function handlePollRemoteCommands(req, res, next) {
  try {
    const { stationId } = req.params;
    const commands = await lockerService.consumePendingOpenDoors(stationId);
    return res.status(200).json({
      success: true,
      commands,
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/stations/:stationId/door-sensors (Kiosk reports live RS485 door open/closed states)
export async function handleReportDoorSensors(req, res, next) {
  try {
    const { stationId } = req.params;
    if (!stationId || !isValidMachineId(stationId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid stationId is required.',
      });
    }

    await assertCanAccessStation(req, stationId);

    const body = req.body || {};
    const doors = body.doors;
    const updatedRows = await lockerService.updateStationDoorSensors(stationId, doors);

    return res.status(200).json({
      success: true,
      updatedCount: updatedRows.length,
      doors: updatedRows,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// POST /api/stations/verify-master-pin (Kiosk technician unlocks Admin Setup Panel)
export async function handleVerifyMasterPin(req, res, next) {
  try {
    const { pin } = req.body || {};
    if (!pin || typeof pin !== 'string' || !pin.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Master PIN is required.',
      });
    }

    const isValid = await adminService.verifyKioskMasterPin(pin);
    if (!isValid) {
      return res.status(200).json({
        success: false,
        message: 'Incorrect Master Security PIN. Access denied.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Master PIN verified.',
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// PATCH /api/stations/:stationId/payment (Operator toggles ePayment & links V5Pay account)
export async function handleUpdateStationPayment(req, res, next) {
  try {
    const { stationId } = req.params;
    if (!stationId || !isValidMachineId(stationId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid stationId is required.',
      });
    }

    const body = req.body || {};
    const epaymentEnabled =
      body.epaymentEnabled !== undefined ? body.epaymentEnabled : body.epayment_enabled;
    const paymentAccountId =
      body.paymentAccountId !== undefined ? body.paymentAccountId : body.payment_account_id;

    const station = await lockerService.updateStationPaymentConfig({
      stationId,
      operatorId: req.user.id,
      epaymentEnabled,
      paymentAccountId,
    });

    return res.status(200).json({
      success: true,
      message: 'Locker ePayment configuration updated.',
      station,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// GET /api/stations/:id/media (Kiosk polls active idle advertisements/media)
export async function handleGetStationMediaAds(req, res, next) {
  try {
    const { id } = req.params;
    await assertCanAccessStation(req, id);
    const items = await mediaAdService.listKioskStationMediaAds(id);
    return res.status(200).json({
      success: true,
      stationId: id,
      media: items,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}
