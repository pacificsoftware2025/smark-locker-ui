// ==============================================================================
// MIDDLEWARE: Payload Validation
// ==============================================================================

export function validateDropoffPayload(req, res, next) {
  const { customerName, contactNumber, stationId, serviceTier, serviceSize } = req.body;

  if (!customerName || typeof customerName !== 'string' || customerName.trim().length < 2) {
    return res.status(400).json({
      success: false,
      message: 'Invalid customerName. Must be at least 2 characters.',
    });
  }

  if (!contactNumber || typeof contactNumber !== 'string') {
    return res.status(400).json({
      success: false,
      message: 'Invalid contactNumber. Required.',
    });
  }

  // Normalize Philippine mobile number using the exact same rules as V5Pay
  // (normalizePhMobileForV5Pay in paymentGatewayService.js) so invalid numbers
  // are rejected upfront at drop-off instead of failing later at QRPH checkout.
  // Supported formats: 09XXXXXXXXX, +639XXXXXXXXX, 639XXXXXXXXX, or 9XXXXXXXXX.
  let normalizedPhone = contactNumber.trim().replace(/[\s\-()]/g, '');
  if (normalizedPhone.startsWith('+63')) {
    normalizedPhone = '0' + normalizedPhone.slice(3);
  } else if (normalizedPhone.startsWith('63') && normalizedPhone.length === 12) {
    normalizedPhone = '0' + normalizedPhone.slice(2);
  } else if (normalizedPhone.length === 10 && normalizedPhone.startsWith('9')) {
    normalizedPhone = '0' + normalizedPhone;
  }

  if (!/^09\d{9}$/.test(normalizedPhone)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid Philippine mobile number. Please enter a valid 11-digit number like 09XXXXXXXXX or +639XXXXXXXXX.',
    });
  }

  if (!stationId) {
    return res.status(400).json({
      success: false,
      message: 'Missing stationId.',
    });
  }

  if (!serviceTier || !serviceSize) {
    return res.status(400).json({
      success: false,
      message: 'Missing serviceTier or serviceSize.',
    });
  }

  next();
}

export function validatePinPayload(req, res, next) {
  const { pin, stationId } = req.body;

  if (!pin || typeof pin !== 'string' || pin.trim().length < 4) {
    return res.status(400).json({
      success: false,
      message: 'Invalid PIN. Must be 4 to 6 digits.',
    });
  }

  const normStationId = typeof stationId === 'string' ? stationId.trim().toUpperCase() : '';
  if (!normStationId || normStationId === 'SETUP REQUIRED') {
    return res.status(400).json({
      success: false,
      message: 'Station ID is required for PIN verification.',
    });
  }

  next();
}
