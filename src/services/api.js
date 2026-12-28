import { ENV } from '../config/env';
import {
  getStoredDeviceToken,
  saveStoredDeviceToken,
  clearStoredDeviceToken,
} from './storage';
import { getNativeKioskPairingKey } from '../native/LockerBridge';

async function resolveUnboundProvisioningKey() {
  if (ENV.kioskApiKey) {
    return ENV.kioskApiKey;
  }
  return await getNativeKioskPairingKey();
}

// Central HTTP helper for all Kiosk -> Express API requests.
// Similar to Express middleware in reverse:
//   - Bound kiosks send ONLY `x-station-token` (their per-station deviceToken).
//   - Unbound kiosks resolve the provisioning key (env or native BuildConfig) for `x-kiosk-key`.
async function kioskFetch(url, options = {}) {
  const headers = {
    ...(options.headers || {}),
  };

  const deviceToken = await getStoredDeviceToken();
  if (deviceToken) {
    headers['x-station-token'] = deviceToken;
  } else {
    const pairingKey = await resolveUnboundProvisioningKey();
    if (pairingKey) {
      headers['x-kiosk-key'] = pairingKey;
    }
  }

  return fetch(url, { ...options, headers });
}

// ==============================================================================
// KIOSK API CLIENT SERVICE
// Handles HTTP communication with the Node.js/Express backend service.
// Features:
//   1. 4-second AbortController timeout for kiosk touch responsiveness
//   2. Automatic graceful offline fallback when network is unavailable
// ==============================================================================

/**
 * Submits customer drop-off order and requests compartment allocation.
 * @param {Object} payload Order data from kiosk form
 */
export async function submitDropoffOrder(payload) {
  const url = `${ENV.apiBaseUrl}/orders/dropoff`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25000); // 25s timeout to allow Render free tier spin-up

    const response = await kioskFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (response.ok) {
      const result = await response.json();
      return {
        success: true,
        orderId: result.data?.orderId,
        trackingToken: result.data?.trackingToken || '',
        compartmentNumber: result.data?.compartmentNumber || '',
        isOfflineMode: false,
      };
    } else {
      const errData = await response.json().catch(() => ({}));
      console.warn('[Kiosk API] Drop-off server returned error:', response.status, errData.message);
      return {
        success: false,
        statusCode: response.status,
        message: errData.message || `Drop-off could not be completed (HTTP ${response.status}).`,
        isOfflineMode: false,
      };
    }
  } catch (err) {
    console.warn('[Kiosk API] Server unreachable:', err.message);
    return {
      success: false,
      message: 'Network connection issue. Please check kiosk internet.',
      isOfflineMode: true,
    };
  }
}

/**
 * Reports that the physical locker door failed to open after order creation,
 * cancelling the uncommitted drop-off order and deactivating ('maintenance') the faulty box.
 */
export async function reportOrderDoorOpenFailure(orderId, deactivateDoor = true) {
  if (!orderId) {
    return { success: false, message: 'Order ID missing.' };
  }

  const url = `${ENV.apiBaseUrl}/orders/${encodeURIComponent(orderId)}/hardware-failed`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(function () {
      controller.abort();
    }, 8000);

    const response = await kioskFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ deactivateDoor: Boolean(deactivateDoor) }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const json = await response.json().catch(function () {
      return {};
    });

    if (response.ok) {
      return {
        success: true,
        data: json.data || null,
        message: json.message || 'Order rolled back.',
      };
    }

    return {
      success: false,
      message: (json && json.message) || 'Failed to roll back order.',
    };
  } catch (err) {
    return {
      success: false,
      message: err.message || 'Network error while rolling back failed door.',
    };
  }
}

/**
 * Fetches current locker availability counts from the station.
 * @param {string} stationId Station ID (e.g. SLL-12901 or SETUP REQUIRED)
 */
export async function fetchStationAvailability(stationId = ENV.stationId) {
  // If station is unprovisioned, return 0 available without falsely flagging as station full
  if (!stationId || stationId === 'SETUP REQUIRED') {
    return {
      success: true,
      totalAvailable: 0,
      isStationFull: false,
      sizeAvailability: { small: 0, medium: 0, large: 0 },
    };
  }

  const url = `${ENV.apiBaseUrl}/stations/${stationId}/availability`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);

    const response = await kioskFetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (response.ok) {
      const result = await response.json();
      const availabilityList = result.availability || [];
      const totalAvailable = availabilityList.reduce(function (sum, item) {
        return sum + parseInt(item.available || '0', 10);
      }, 0);

      const sizeAvailability = {
        small: 0,
        medium: 0,
        large: 0,
      };
      availabilityList.forEach(function (item) {
        if (item.size) {
          sizeAvailability[item.size.toLowerCase()] = parseInt(item.available || '0', 10);
        }
      });

      return {
        success: true,
        isNetworkError: false,
        totalAvailable: totalAvailable,
        isStationFull: totalAvailable === 0,
        sizeAvailability: sizeAvailability,
      };
    }

    const errJson = await response.json().catch(function () {
      return {};
    });
    return {
      success: false,
      isNetworkError: false,
      errorMessage: errJson.message || `Server returned HTTP ${response.status} checking availability.`,
      totalAvailable: 0,
      isStationFull: false,
      sizeAvailability: { small: 0, medium: 0, large: 0 },
    };
  } catch (err) {
    console.warn('[Kiosk API] Failed to fetch station availability:', err.message);
    return {
      success: false,
      isNetworkError: true,
      errorMessage: 'Network error contacting server. Please check kiosk internet connection.',
      totalAvailable: 0,
      isStationFull: false,
      sizeAvailability: { small: 0, medium: 0, large: 0 },
    };
  }
}

function mapPickupVerificationData(raw = {}) {
  let weightKg = null;
  if (raw.weightKg !== undefined && raw.weightKg !== null) {
    weightKg = Number(raw.weightKg);
  }

  let amount = null;
  if (raw.amount !== undefined && raw.amount !== null) {
    amount = Number(raw.amount);
  }

  return {
    orderId: raw.orderId || '',
    assignedBox: raw.assignedBox || '',
    customerName: raw.customerName || 'Customer',
    serviceTier: raw.serviceTier || '',
    weightKg,
    amount,
    serviceUnitPrice:
      raw.serviceUnitPrice !== undefined && raw.serviceUnitPrice !== null ? Number(raw.serviceUnitPrice) : null,
    serviceMaxKg:
      raw.serviceMaxKg !== undefined && raw.serviceMaxKg !== null ? Number(raw.serviceMaxKg) : null,
    billableLoads:
      raw.billableLoads !== undefined && raw.billableLoads !== null ? Number(raw.billableLoads) : null,
    serviceCharge:
      raw.serviceCharge !== undefined && raw.serviceCharge !== null ? Number(raw.serviceCharge) : null,
    isPaid: Boolean(raw.isPaid),
    epaymentEnabled: Boolean(raw.epaymentEnabled),
    paymentProvider: raw.paymentProvider || null,
    gatewayMode: raw.gatewayMode || null,
    merchantOrderNo: raw.merchantOrderNo || null,
    qrCode: raw.qrCode || '',
    qrCodeUrl: raw.qrCodeUrl || '',
    deepLink: raw.deepLink || '',
    expiresAt: raw.expiresAt || null,
    expiresInSeconds:
      typeof raw.expiresInSeconds === 'number' && !Number.isNaN(raw.expiresInSeconds)
        ? raw.expiresInSeconds
        : null,
    paymentError: raw.paymentError || '',
  };
}

/**
 * Verifies a 6-digit claim PIN code for laundry pickup at a specific station.
 * @param {string} pin Customer PIN
 * @param {string} stationId Requesting locker station ID
 */
export async function verifyPickupPin(pin, stationId) {
  const url = `${ENV.apiBaseUrl}/orders/verify-pin`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25000); // 25s timeout to allow Render free tier spin-up

    const response = await kioskFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ pin: pin, stationId: stationId }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const result = await response.json();

    if (response.ok && result.success) {
      return {
        success: true,
        ...mapPickupVerificationData(result.data),
        isOfflineMode: false,
      };
    } else {
      return {
        success: false,
        message: result.message || 'Invalid PIN code. Please check and try again.',
      };
    }
  } catch (err) {
    console.warn('[Kiosk API] PIN verification server unreachable:', err.message);

    return {
      success: false,
      message: 'Unable to verify PIN code right now. Please check your connection and try again.',
    };
  }
}

/**
 * Matches a live pickup face embedding against ready_for_pickup orders at the station.
 * @param {string} stationId Current locker station ID
 * @param {number[]} embedding 128-dim face vector captured from FaceScanBridge
 */
export async function verifyPickupFace(stationId, embedding) {
  const url = `${ENV.apiBaseUrl}/orders/verify-face`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25000);

    const response = await kioskFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ stationId: stationId, embedding: embedding }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const result = await response.json();

    if (response.ok && result.success) {
      return {
        success: true,
        ...mapPickupVerificationData(result.data),
        similarity: result.data?.similarity || 0,
        isOfflineMode: false,
      };
    } else {
      return {
        success: false,
        message: result.message || 'Face did not match any order ready for pickup at this locker.',
      };
    }
  } catch (err) {
    console.warn('[Kiosk API] Pickup face verification server unreachable:', err.message);

    return {
      success: false,
      message: 'Unable to verify face right now. Please try again or use your Claim PIN.',
    };
  }
}

/**
 * Deletes stored face scan vector(s) for an order after pickup door unlock succeeds.
 * @param {string} orderId Order ID
 */
export async function deletePickupFaceScan(orderId) {
  if (!orderId) return { success: false };
  const url = `${ENV.apiBaseUrl}/orders/${encodeURIComponent(orderId)}/face-scan`;

  try {
    const response = await kioskFetch(url, {
      method: 'DELETE',
    });
    const result = await response.json().catch(() => ({}));
    return {
      success: Boolean(response.ok && result.success),
      deleted: result.deleted || 0,
    };
  } catch (err) {
    console.warn('[Kiosk API] Failed to cleanup pickup face scan row:', err.message);
    return { success: false };
  }
}

/**
 * Initiates or refreshes a live V5Pay Direct QRPH code via Express backend.
 * Never fabricates fallback QR codes or approves payment on error.
 * @param {string} orderId Order ID
 * @param {boolean} forceRefresh Whether to force-generate a new V5Pay orderNo
 */
export async function initOrderPaymentQr(orderId, forceRefresh = false) {
  if (!orderId) {
    return {
      success: false,
      message: 'Missing order ID for QRPH checkout.',
    };
  }

  const url = `${ENV.apiBaseUrl}/orders/${encodeURIComponent(orderId)}/payment/init`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    const response = await kioskFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ forceRefresh: Boolean(forceRefresh) }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const result = await response.json().catch(() => ({}));
    const isAlreadyCompleted = Boolean(
      result.alreadyCompleted || (result.data && result.data.alreadyCompleted)
    );

    if (response.ok && result.success) {
      return {
        success: true,
        alreadyCompleted: isAlreadyCompleted,
        data: result.data || {},
      };
    }

    return {
      success: false,
      alreadyCompleted: isAlreadyCompleted,
      message: result.message || 'Unable to generate V5Pay QRPH code right now.',
    };
  } catch (err) {
    console.warn('[Kiosk API] initOrderPaymentQr failed:', err.message);
    return {
      success: false,
      alreadyCompleted: false,
      message: 'Network error while generating payment QR code. Please try again.',
    };
  }
}

/**
 * Polls the Express backend for verified V5Pay payment settlement status.
 * Never returns isPaid: true on HTTP or network error.
 * @param {string} orderId Order ID
 */
export async function pollOrderPaymentStatus(orderId) {
  if (!orderId) {
    return { success: false, isPaid: false, alreadyCompleted: false, networkError: true };
  }

  const url = `${ENV.apiBaseUrl}/orders/${encodeURIComponent(orderId)}/payment/status`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    const response = await kioskFetch(url, {
      method: 'GET',
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const result = await response.json().catch(() => ({}));
    if (response.ok && result.success) {
      const data = result.data || {};
      return {
        success: true,
        isPaid: Boolean(data.isPaid),
        alreadyCompleted: Boolean(data.alreadyCompleted),
        status: data.status || 'waiting',
        message: data.message || '',
        expiresAt: data.expiresAt || null,
        expiresInSeconds:
          typeof data.expiresInSeconds === 'number' && !Number.isNaN(data.expiresInSeconds)
            ? data.expiresInSeconds
            : null,
      };
    }

    return {
      success: false,
      isPaid: false,
      alreadyCompleted: false,
      networkError: true,
    };
  } catch (err) {
    return {
      success: false,
      isPaid: false,
      alreadyCompleted: false,
      networkError: true,
    };
  }
}

/**
 * Saves and synchronizes locker station configuration and per-door sizes to PostgreSQL database.
 * @param {Object} config Station configuration object
 */
export async function syncStationConfig(config) {
  const url = `${ENV.apiBaseUrl}/stations/sync`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 25000); // 25s timeout for Render free tier spin-up

    const response = await kioskFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        stationId: config.stationId,
        stationName: config.stationName,
        locationTag: config.locationTag,
        totalDoors: config.totalDoors,
        doorSizes: config.doorSizes,
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (response.ok) {
      const result = await response.json();
      console.log('[Kiosk API] Station settings synced to database successfully:', result);
      return {
        success: true,
        message: result.message || 'Locker settings saved to database.',
        data: result.data,
        isOfflineMode: false,
      };
    } else {
      const errData = await response.json().catch(() => ({}));
      console.warn('[Kiosk API] Server returned error syncing station settings:', errData.message);
      return {
        success: false,
        message: errData.message || 'Database could not save station settings.',
        isOfflineMode: false,
      };
    }
  } catch (err) {
    console.warn('[Kiosk API] Database sync network issue (offline mode):', err.message);
    return {
      success: false,
      message: 'Network issue connecting to cloud database. Settings saved locally.',
      isOfflineMode: true,
    };
  }
}

/**
 * Polls for incoming remote pairing request for this hardware kiosk terminal.
 * @param {string} stationId Machine / Terminal ID (e.g. SLL-12901)
 */
export async function pollPairingStatus(stationId) {
  if (!stationId || stationId === 'SETUP REQUIRED') {
    return { success: false, bindingStatus: 'UNBOUND' };
  }

  const url = `${ENV.apiBaseUrl}/stations/${encodeURIComponent(stationId)}/pairing-status`;

  try {
    const hadStationToken = Boolean(await getStoredDeviceToken());
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    let response = await kioskFetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    // If the station was unbound on the server, its old deviceToken is revoked (HTTP 401).
    // Clear the stale token immediately so the kiosk drops back to UNBOUND cleanly.
    if (response.status === 401 && hadStationToken) {
      await clearStoredDeviceToken();
      const retryPairingKey = await resolveUnboundProvisioningKey();
      if (retryPairingKey) {
        const retryController = new AbortController();
        const retryTimer = setTimeout(() => retryController.abort(), 8000);
        response = await fetch(url, {
          headers: { 'x-kiosk-key': retryPairingKey },
          signal: retryController.signal,
        });
        clearTimeout(retryTimer);
      } else {
        return {
          success: true,
          stationId: stationId,
          bindingStatus: 'UNBOUND',
          exists: true,
          operatorName: null,
          operatorEmail: '',
          pairingCode: null,
          pairingRequestedAt: null,
        };
      }
    }

    if (response.ok) {
      const result = await response.json();
      const realDoors = Number(result.totalDoors || result.total_compartments) || 4;
      return {
        success: true,
        stationId: result.stationId,
        bindingStatus: result.bindingStatus || 'UNBOUND',
        pairingCode: result.pairingCode || null,
        pairingRequestedAt: result.pairingRequestedAt || null,
        stationName: result.stationName,
        address: result.address,
        totalDoors: realDoors,
        total_compartments: realDoors,
        exists: result.exists !== false,
        operatorName: result.operatorName || result.operator_name || null,
        operatorEmail: result.operatorEmail || result.operator_email || '',
        operatorPhone: result.operatorPhone || result.operator_phone || '',
        operatorHotline: result.operatorHotline || result.operator_hotline || '',
        operatorSupportHours: result.operatorSupportHours || result.operator_support_hours || '',
        operatorBusinessAddress: result.operatorBusinessAddress || result.operator_business_address || '',
      };
    }
  } catch (err) {
    // Quiet fail on network hiccups during polling
  }

  return { success: false, bindingStatus: 'UNBOUND' };
}

/**
 * Polls pending remote door-open commands queued by Rider/Operator apps.
 * @param {string} stationId Machine ID
 */
export async function pollRemoteCommands(stationId) {
  if (!stationId || stationId === 'SETUP REQUIRED') {
    return [];
  }

  const url = `${ENV.apiBaseUrl}/stations/${encodeURIComponent(stationId)}/remote-commands`;
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);
    const response = await kioskFetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (response.ok) {
      const result = await response.json();
      if (result && result.success && Array.isArray(result.commands)) {
        return result.commands;
      }
    }
  } catch (err) {
    // Quiet fail on network hiccups during polling
  }
  return [];
}

/**
 * Confirms pairing handshake when technician approves on-screen dialog.
 * @param {string} stationId Machine ID
 * @param {string} pairingCode 6-digit verification code
 */
export async function confirmPairingHandshake(stationId, pairingCode) {
  const url = `${ENV.apiBaseUrl}/stations/pair-confirm`;

  try {
    const response = await kioskFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stationId, pairingCode }),
    });

    if (response.ok) {
      const result = await response.json();
      if (!result || !result.success) {
        return {
          success: false,
          message: (result && result.message) || 'Pairing confirmation rejected by server.',
        };
      }

      // Store the per-station deviceToken returned once from pair-confirm so future
      // station-scoped requests include it in the `x-station-token` header.
      const deviceToken =
        (result && result.deviceToken) ||
        (result && result.data && result.data.deviceToken) ||
        '';
      if (deviceToken) {
        await saveStoredDeviceToken(deviceToken);
      }

      return {
        success: true,
        message: result.message || 'Kiosk paired successfully.',
        deviceToken: deviceToken,
        data: result.data,
      };
    } else {
      const errData = await response.json().catch(() => ({}));
      return {
        success: false,
        message: errData.message || 'Pairing confirmation rejected by server.',
      };
    }
  } catch (err) {
    return {
      success: false,
      message: 'Network connection issue confirming pairing.',
    };
  }
}

/**
 * Declines an incoming pairing handshake when technician taps Decline on-screen.
 * @param {string} stationId Machine ID
 */
export async function declinePairingHandshake(stationId) {
  const url = `${ENV.apiBaseUrl}/stations/pair-decline`;

  try {
    const response = await kioskFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stationId }),
    });

    if (response.ok) {
      const result = await response.json();
      return {
        success: true,
        message: result.message || 'Pairing request declined.',
        data: result.data,
      };
    }

    const errData = await response.json().catch(() => ({}));
    return {
      success: false,
      message: errData.message || 'Failed to decline pairing request.',
    };
  } catch (err) {
    return {
      success: false,
      message: 'Network connection issue declining pairing.',
    };
  }
}

/**
 * Fetches live operator service rates, compartment kg limits, and soap/softener prices
 * for a bound kiosk station (`GET /api/pricing/station/:stationId`).
 */
export async function fetchStationPricing(stationId) {
  if (!stationId || stationId === 'SETUP REQUIRED') {
    return null;
  }

  const url = `${ENV.apiBaseUrl}/pricing/station/${encodeURIComponent(stationId)}`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(function () {
      controller.abort();
    }, 6000);

    const response = await kioskFetch(url, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (response.ok) {
      const json = await response.json();
      if (json && json.pricing) {
        return json.pricing;
      }
    }
  } catch (err) {
    // Gracefully fall back to built-in default service rates if offline
  }

  return null;
}

/**
 * Verifies the 6-digit Kiosk Master Setup PIN against the PostgreSQL platform_settings table.
 * Returns { reachable: true, valid, message } when server responds (including HTTP 400/401/403/429),
 * or { reachable: false } when offline/unreachable.
 */
export async function verifyMasterSetupPin(pin) {
  const url = `${ENV.apiBaseUrl}/stations/verify-master-pin`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(function () {
      controller.abort();
    }, 8000);

    const response = await kioskFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: String(pin || '').trim() }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    let json = {};
    try {
      json = await response.json();
    } catch (parseErr) {
      json = {};
    }

    if (response.ok) {
      return {
        reachable: true,
        valid: Boolean(json && json.success),
        message: (json && json.message) || '',
      };
    }

    if (
      response.status === 400 ||
      response.status === 401 ||
      response.status === 403 ||
      response.status === 429
    ) {
      let defaultMessage = 'Incorrect Master Security PIN. Access denied.';
      if (response.status === 429) {
        defaultMessage = 'Too many Master PIN attempts. Please wait a moment and try again.';
      }
      return {
        reachable: true,
        valid: false,
        message: (json && json.message) || defaultMessage,
      };
    }

    return { reachable: false };
  } catch (err) {
    return { reachable: false };
  }
}

/**
 * Resolves a relative server media path (e.g. '/media/img-123.jpg') into a full URL.
 */
export function resolveKioskMediaUrl(mediaUrl) {
  const raw = String(mediaUrl || '').trim();
  if (!raw) return '';
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    return raw;
  }
  const serverOrigin = String(ENV.apiBaseUrl || '').replace(/\/api\/?$/, '');
  if (raw.startsWith('/')) {
    return `${serverOrigin}${raw}`;
  }
  return `${serverOrigin}/${raw}`;
}

/**
 * Fetches active idle advertisement media items for a locker station.
 * Route: GET /api/stations/:stationId/media
 */
export async function fetchStationMediaAds(stationId) {
  const cleanId = String(stationId || '').trim().toUpperCase();
  if (!cleanId || cleanId === 'SETUP REQUIRED') {
    return { success: false, media: [] };
  }

  const url = `${ENV.apiBaseUrl}/stations/${encodeURIComponent(cleanId)}/media`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(function () {
      controller.abort();
    }, 10000);

    const response = await kioskFetch(url, {
      method: 'GET',
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      return { success: false, media: [] };
    }

    const json = await response.json();
    const items = json && Array.isArray(json.media) ? json.media : [];
    return {
      success: true,
      media: items,
    };
  } catch (err) {
    return { success: false, media: [] };
  }
}

/**
 * Confirms to the backend that LockerModule.openBox() physically opened the paid pickup door.
 * Only then does the server complete the order, release the box, and purge biometric data.
 */
export async function reportPickupUnlocked(orderId) {
  if (!orderId) {
    return { success: false, message: 'Order ID missing.' };
  }

  const url = `${ENV.apiBaseUrl}/orders/${encodeURIComponent(orderId)}/pickup-unlocked`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(function () {
      controller.abort();
    }, 10000);

    const response = await kioskFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const json = await response.json().catch(function () {
      return {};
    });

    if (response.ok && json.success) {
      return {
        success: true,
        data: json.data || null,
        message: json.message || 'Pickup finalized.',
      };
    }

    return {
      success: false,
      message: (json && json.message) || 'Failed to finalize pickup completion on server.',
    };
  } catch (err) {
    return {
      success: false,
      isNetworkError: true,
      message: err.message || 'Network error while reporting pickup unlock.',
    };
  }
}

/**
 * Reports a stuck pickup door after payment succeeded so support can manually assist
 * without revoking customer payment status.
 */
export async function reportPickupHardwareFailed(orderId, boxNumber, reason) {
  if (!orderId) {
    return { success: false, message: 'Order ID missing.' };
  }

  const url = `${ENV.apiBaseUrl}/orders/${encodeURIComponent(orderId)}/pickup-hardware-failed`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(function () {
      controller.abort();
    }, 8000);

    const response = await kioskFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        boxNumber: boxNumber || null,
        reason: reason || 'Door solenoid failed to open after payment.',
      }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const json = await response.json().catch(function () {
      return {};
    });

    if (response.ok && json.success) {
      return {
        success: true,
        data: json.data || null,
        message: json.message || 'Hardware incident recorded.',
      };
    }

    return {
      success: false,
      message: (json && json.message) || 'Failed to log pickup hardware error.',
    };
  } catch (err) {
    return {
      success: false,
      isNetworkError: true,
      message: err.message || 'Network error while logging pickup hardware fault.',
    };
  }
}

/**
 * Sends live physical RS485 door latch sensor readings (OPEN vs CLOSED) from the kiosk
 * tablet to the Express backend so Operation Dashboard -> Locker Monitoring stays live.
 * Think of this like a regular fetch() POST request authenticated via x-station-token.
 *
 * @param {string} stationId  Bound station ID (e.g. 'SLL-6086886565')
 * @param {Object} doorsMap   Map of boxNumber -> boolean, e.g. { '01': false, '02': true }
 */
export async function reportStationDoorSensors(stationId, doorsMap) {
  if (!stationId || stationId === 'SETUP REQUIRED' || !doorsMap || typeof doorsMap !== 'object') {
    return { success: false, message: 'Missing stationId or doors sensor map.' };
  }

  const url = `${ENV.apiBaseUrl}/stations/${encodeURIComponent(stationId)}/door-sensors`;

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(function () {
      controller.abort();
    }, 6000);

    const response = await kioskFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ doors: doorsMap }),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    const json = await response.json().catch(function () {
      return {};
    });

    if (response.ok && json.success) {
      return {
        success: true,
        updatedCount: Number(json.updatedCount) || 0,
      };
    }

    return {
      success: false,
      message: (json && json.message) || `Door sensor sync failed (HTTP ${response.status}).`,
    };
  } catch (err) {
    return {
      success: false,
      isNetworkError: true,
      message: err.message || 'Network error syncing door sensors.',
    };
  }
}
