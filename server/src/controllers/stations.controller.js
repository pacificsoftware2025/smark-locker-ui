import * as lockerService from '../services/lockerService.js';
import * as adminService from '../services/adminService.js';

// ==============================================================================
// CONTROLLER: Stations & Locker Compartments
// ==============================================================================

// GET /api/stations (Fleet stations list for dashboard)
export async function handleGetAllStations(req, res, next) {
  try {
    let operatorId = null;
    if (req.user && req.user.role === 'operator') {
      operatorId = Number(req.user.id);
    } else if (req.user && req.user.role === 'rider' && req.user.operatorId) {
      operatorId = Number(req.user.operatorId);
    } else if (req.query.operatorId) {
      operatorId = req.query.operatorId;
    } else if (req.query.operator_id) {
      operatorId = req.query.operator_id;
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

// POST /api/stations/pair-request (Operator initiates remote pairing)
export async function handlePairRequest(req, res, next) {
  try {
    const { stationId, stationName, address, branchTag, totalDoors, operatorName } = req.body;
    let authOperatorId = null;
    if (req.user && req.user.role === 'operator') {
      authOperatorId = Number(req.user.id);
    }
    if (!authOperatorId) {
      return res.status(403).json({ success: false, message: 'Operator authentication required to pair a station.' });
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
      operatorId: authOperatorId,
      operatorName,
    });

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

    const statusData = await lockerService.getStationPairingStatus(stationId);
    const comps = await lockerService.getStationCompartments(stationId);
    const realDoorCount = (Array.isArray(comps) && comps.length > 0)
      ? comps.length
      : (Number(statusData.total_compartments) || 16);

    return res.status(200).json({
      success: true,
      stationId: stationId,
      bindingStatus: statusData.binding_status || 'UNBOUND',
      pairingCode: statusData.pairing_code || null,
      pairingRequestedAt: statusData.pairing_requested_at || null,
      stationName: statusData.name || null,
      address: statusData.address || null,
      total_compartments: realDoorCount,
      totalDoors: realDoorCount,
      exists: statusData.exists !== false,
      operatorName: statusData.operator_name || statusData.operatorName || null,
      operatorEmail: statusData.operator_email || statusData.operatorEmail || null,
    });
  } catch (err) {
    next(err);
  }
}

// POST /api/stations/pair-confirm (Kiosk technician taps Approve)
export async function handlePairConfirm(req, res, next) {
  try {
    const { stationId, pairingCode } = req.body;

    if (!stationId) {
      return res.status(400).json({
        success: false,
        message: 'stationId is required to confirm pairing',
      });
    }

    const result = await lockerService.confirmStationPairing(stationId, pairingCode);

    return res.status(200).json({
      success: true,
      message: 'Hardware kiosk successfully paired and provisioned',
      data: result,
    });
  } catch (err) {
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

// POST /api/stations/:stationId/unbind (Operator detaches a bound locker station)
export async function handleUnbindStation(req, res, next) {
  try {
    const { stationId } = req.params;
    const { operatorId } = req.body || {};

    if (!stationId || !isValidMachineId(stationId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid stationId is required to unbind locker.',
      });
    }

    let authOperatorId = null;
    if (req.user && req.user.role === 'operator') {
      authOperatorId = Number(req.user.id);
    }
    if (!authOperatorId) {
      return res.status(403).json({ success: false, message: 'Operator authentication required to unbind a station.' });
    }

    const result = await lockerService.unbindLockerStation(stationId, authOperatorId);

    return res.status(200).json({
      success: true,
      message: `Locker station ${stationId} has been unbound. The kiosk terminal will reset to Generate Locker ID mode.`,
      data: result,
    });
  } catch (err) {
    if (err.statusCode) {
      return res.status(err.statusCode).json({ success: false, message: err.message });
    }
    next(err);
  }
}

// GET /api/stations/:id/availability
export async function handleGetAvailability(req, res, next) {
  try {
    const { id } = req.params;
    const availability = await lockerService.getStationAvailability(id);

    return res.status(200).json({
      success: true,
      stationId: id,
      availability: availability,
    });
  } catch (err) {
    next(err);
  }
}

// GET /api/stations/:id/compartments
export async function handleGetCompartments(req, res, next) {
  try {
    const { id } = req.params;
    if (req.user && req.user.role === 'operator') {
      await lockerService.assertOperatorOwnsStation(id, req.user.id);
    } else if (req.user && req.user.role === 'rider' && req.user.operatorId) {
      await lockerService.assertOperatorOwnsStation(id, req.user.operatorId);
    }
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
      if (req.user.operatorId) {
        await lockerService.assertOperatorOwnsStation(stationId, req.user.operatorId);
      }
      await lockerService.assertRiderCanOpenDoor(stationId, boxNumber, orderId);
    }

    const command = await lockerService.enqueueRemoteOpenDoor(stationId, boxNumber, orderId);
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
    next(err);
  }
}
