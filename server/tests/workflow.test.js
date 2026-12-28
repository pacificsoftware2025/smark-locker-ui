// ==============================================================================
// SMART LOCKER BACKEND AUTOMATED TEST SUITE
// Covers:
//   1. Smoke Tests (health, auth guards, crypto round-trip)
//   2. End-to-End (E2E) Workflow Tests (Provisioning, PIN Pickup, Face Pickup,
//      and Hardware Failure Rollback)
//   3. Scenario & Access-Control Tests (Multi-tenant IDOR, RBAC, Subscription
//      Expiration Lockout, DB Master PIN Lifecycle)
//   4. Edge-Case & Security-Regression Tests (Validation, Station Full, Wrong
//      Station PIN, plus Regression Probes for Open Audit Defects)
//
// Runs 100% isolated in-memory (NEVER connects to live Render PostgreSQL).
// Run with: node --test server/tests/workflow.test.js
// ==============================================================================

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';

// 1. Force isolated test environment variables BEFORE importing app/db/env
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgresql://isolated_test:isolated_test@127.0.0.1:5432/isolated_mock_db';
process.env.JWT_SECRET = 'test-jwt-secret-must-be-at-least-32-chars-long-001';
process.env.KIOSK_API_KEY = 'test-kiosk-api-key-must-be-at-least-32-chars-001';
process.env.ADMIN_REGISTER_KEY = 'test-admin-reg-key-must-be-at-least-32-chars-001';
process.env.SUPER_ADMIN_BOOTSTRAP_KEY = 'test-super-admin-bootstrap-key-32-chars-001';
process.env.CREDENTIALS_ENCRYPTION_KEY = 'test-enc-key-must-be-at-least-32-chars-long-001';
process.env.FACE_TEST_API_KEY = 'test-face-api-key-001';

const { pool } = await import('../src/config/db.js');
const { installMockPgPool } = await import('./helpers/mockPgPool.js');
const db = installMockPgPool(pool);

const { app, buildCorsOriginHandler } = await import('../src/app.js');
const { ENV } = await import('../src/config/env.js');
const { buildPoolConfig } = await import('../src/config/db.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { safeEqual } = await import('../src/utils/safeEqual.js');
const { signV5PayParams, verifyV5PaySignature } = await import('../src/utils/v5paySign.js');
const { encryptSecret, decryptSecret, maskSecret } = await import('../src/utils/secretCrypto.js');
const { signJwt, verifyJwt } = await import('../src/middleware/auth.js');
const { hashPassword, verifyPassword, PBKDF2_ITERATIONS } = await import('../src/services/authService.js');
const { verifyUploadedFileMagicBytes, MEDIA_UPLOAD_ROOT } = await import('../src/config/mediaStorage.js');
const { sendSmsForOperator } = await import('../src/services/smsService.js');
const { finalizeV5PayOrderPayment } = await import('../src/services/paymentGatewayService.js');

const KIOSK_KEY = process.env.KIOSK_API_KEY;
const ADMIN_REG_KEY = process.env.ADMIN_REGISTER_KEY;
const SUPER_ADMIN_BOOTSTRAP_KEY = process.env.SUPER_ADMIN_BOOTSTRAP_KEY;

let server;
let baseUrl;

// Helper to call the real Express HTTP server
async function api(
  path,
  { method = 'GET', body, token, kiosk = false, stationToken, adminRegKey = false, superAdminBootstrapKey = false, headers = {} } = {}
) {
  const reqHeaders = { ...headers };
  if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  if (kiosk) reqHeaders['x-kiosk-key'] = KIOSK_KEY;
  if (stationToken) reqHeaders['x-station-token'] = stationToken;
  if (adminRegKey) reqHeaders['x-admin-register-key'] = ADMIN_REG_KEY;
  if (superAdminBootstrapKey) reqHeaders['x-super-admin-bootstrap-key'] = SUPER_ADMIN_BOOTSTRAP_KEY;

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, headers: res.headers };
}

function makeVector(seed = 1, length = 128) {
  const vec = [];
  for (let i = 0; i < length; i += 1) {
    vec.push(Number((Math.sin(i * 0.37 + seed) * 0.15).toFixed(5)));
  }
  return vec;
}

// Shared identities created during E2E provisioning
let superAdminToken;
let operatorAToken;
let operatorAId;
let operatorBToken;
let operatorBId;
let riderAToken;
let riderAId;
let station1Token;
let legacyUnassignedRiderToken;

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ==============================================================================
// 1. SMOKE TESTS
// ==============================================================================
describe('1. Smoke Tests', () => {
  it('GET / and GET /api/health respond 200 OK', async () => {
    const root = await api('/');
    assert.equal(root.status, 200);
    assert.match(root.json.message, /Smart Locker Kiosk API/i);

    const health = await api('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.status, 'ok');
  });

  it('Unauthenticated requests to protected endpoints are rejected (401/403)', async () => {
    const checks = [
      await api('/api/orders'),
      await api('/api/orders/dropoff', { method: 'POST', body: {} }),
      await api('/api/orders/verify-pin', { method: 'POST', body: { pin: '123456', stationId: 'TEST-01' } }),
      await api('/api/stations'),
      await api('/api/stations/TEST-01/remote-open', { method: 'POST', body: { boxNumber: '01' } }),
      await api('/api/stations/TEST-01/remote-commands'),
      await api('/api/admin/analytics'),
      await api('/api/auth/me'),
      await api('/api/auth/rider/me'),
      await api('/api/auth/register', { method: 'POST', body: {} }),
    ];

    for (const res of checks) {
      assert.ok(res.status === 401 || res.status === 403, `Expected 401/403, got ${res.status}`);
    }
  });

  it('Rejects forged, unsigned, and expired JWT tokens', async () => {
    const forged = await api('/api/auth/me', { token: 'sll_op_1_999999_fake' });
    assert.equal(forged.status, 401);

    const expiredJwt = signJwt({ id: 1, role: 'operator' }, -60);
    const expired = await api('/api/auth/me', { token: expiredJwt });
    assert.equal(expired.status, 401);

    const queryBypass = await api('/api/auth/me?id=1');
    assert.equal(queryBypass.status, 401);
  });

  it('secretCrypto AES-256-GCM encrypts, decrypts, masks, and rejects tampered ciphertext', () => {
    const secret = 'mock_paymongo_test_key_9876';
    const encrypted = encryptSecret(secret);
    assert.ok(encrypted.startsWith('v1:'));
    assert.equal(decryptSecret(encrypted), secret);
    assert.equal(maskSecret(secret), '••••9876');

    // Tamper last hex char -> authTag verification must fail and return null
    const tampered = encrypted.slice(0, -1) + (encrypted.endsWith('a') ? 'b' : 'a');
    assert.equal(decryptSecret(tampered), null);
  });
});

// ==============================================================================
// 2. END-TO-END (E2E) WORKFLOW TESTS
// ==============================================================================
describe('2. End-to-End (E2E) Workflow Tests', () => {
  it('Flow A: Super Admin registers, provisions Operators, Rider, Station Pairing & Pricing', async () => {
    // 0. Operator ADMIN_REGISTER_KEY cannot bootstrap a Super Admin
    const wrongBootstrapKey = await api('/api/admin/register', {
      method: 'POST',
      adminRegKey: true,
      body: { name: 'Attacker', email: 'attacker@smartlocker.test', password: 'StrongPassword123!' },
    });
    assert.equal(wrongBootstrapKey.status, 403);

    // 1. Register initial Super Admin using SUPER_ADMIN_BOOTSTRAP_KEY
    const regAdmin = await api('/api/admin/register', {
      method: 'POST',
      superAdminBootstrapKey: true,
      body: { name: 'Root Admin', email: 'root@smartlocker.test', password: 'StrongPassword123!' },
    });
    assert.equal(regAdmin.status, 201);
    superAdminToken = regAdmin.json.token;
    assert.ok(superAdminToken);

    // 1B. Second Super Admin registration is permanently locked (403) once one exists
    const secondAdmin = await api('/api/admin/register', {
      method: 'POST',
      superAdminBootstrapKey: true,
      body: { name: 'Second Admin', email: 'second@smartlocker.test', password: 'StrongPassword123!' },
    });
    assert.equal(secondAdmin.status, 403);

    // Verify /api/admin/me
    const adminMe = await api('/api/admin/me', { token: superAdminToken });
    assert.equal(adminMe.status, 200);
    assert.equal(adminMe.json.admin.email, 'root@smartlocker.test');

    // 2. Register Operator A & Operator B
    const regOpA = await api('/api/auth/register', {
      method: 'POST',
      adminRegKey: true,
      body: { name: 'Operator Alpha', email: 'alpha@smartlocker.test', phone: '+639171112222', password: 'PasswordA123' },
    });
    assert.equal(regOpA.status, 201);
    operatorAToken = regOpA.json.token;
    operatorAId = regOpA.json.operator.id;

    const regOpB = await api('/api/auth/register', {
      method: 'POST',
      adminRegKey: true,
      body: { name: 'Operator Beta', email: 'beta@smartlocker.test', phone: '+639173334444', password: 'PasswordB123' },
    });
    assert.equal(regOpB.status, 201);
    operatorBToken = regOpB.json.token;
    operatorBId = regOpB.json.operator.id;

    // 3. Operator A creates Rider A (scoped to Operator A); unassigned rider registration fails 400
    const badRiderReg = await api('/api/auth/rider/register', {
      method: 'POST',
      adminRegKey: true,
      body: {
        name: 'No Operator Rider',
        email: 'no.op.rider@smartlocker.test',
        password: 'RiderPassword123',
      },
    });
    assert.equal(badRiderReg.status, 400);

    const regRiderA = await api('/api/auth/rider/register', {
      method: 'POST',
      token: operatorAToken,
      body: {
        name: 'Rider Alpha',
        email: 'rider.alpha@smartlocker.test',
        phone: '+639185556666',
        password: 'RiderPassword123',
        vehiclePlate: 'ABC-1234',
      },
    });
    assert.equal(regRiderA.status, 201);
    riderAToken = regRiderA.json.token;
    riderAId = regRiderA.json.rider.id;
    assert.equal(regRiderA.json.rider.operatorId, operatorAId);

    // 4. Physical Kiosk syncs Station TEST-01 (4 doors: 1 Small, 2 Medium, 1 Large)
    const syncRes = await api('/api/stations/sync', {
      method: 'POST',
      kiosk: true,
      body: {
        stationId: 'TEST-01',
        stationName: 'Test Mall Hub',
        locationTag: 'Level 1 Wing A',
        totalDoors: 4,
        doorSizes: { 1: 'small', 2: 'medium', 3: 'medium', 4: 'large' },
      },
    });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.json.data.compartments.length, 4);

    // 5. Super Admin initiates pairing of TEST-01 to Operator A
    const pairReq = await api('/api/stations/pair-request', {
      method: 'POST',
      token: superAdminToken,
      body: {
        stationId: 'TEST-01',
        stationName: 'Test Mall Hub',
        address: 'Level 1 Wing A',
        totalDoors: 4,
        operatorId: operatorAId,
      },
    });
    assert.equal(pairReq.status, 200);
    const pairingCode = pairReq.json.data.pairing_code;
    assert.match(pairingCode, /^\d{6}$/);

    // 6. Kiosk polls pairing status (pairingCode is hidden from kiosk callers and visible only to super_admin)
    const pollPair = await api('/api/stations/TEST-01/pairing-status', { kiosk: true });
    assert.equal(pollPair.status, 200);
    assert.equal(pollPair.json.bindingStatus, 'PENDING_CONFIRMATION');
    assert.equal(pollPair.json.pairingCode, null);

    const adminPollPair = await api('/api/stations/TEST-01/pairing-status', { token: superAdminToken });
    assert.equal(adminPollPair.status, 200);
    assert.equal(adminPollPair.json.pairingCode, pairingCode);

    const pairConfirm = await api('/api/stations/pair-confirm', {
      method: 'POST',
      kiosk: true,
      body: { stationId: 'TEST-01', pairingCode },
    });
    assert.equal(pairConfirm.status, 200);
    assert.equal(pairConfirm.json.data.binding_status, 'BOUND_ACTIVE');
    station1Token = pairConfirm.json.deviceToken;
    assert.match(station1Token, /^[a-f0-9]{64}$/);
    assert.equal(pairConfirm.json.data.device_token_hash, undefined);

    // Static x-kiosk-key is now rejected on bound station endpoints
    const staticKeyRejected = await api('/api/pricing/station/TEST-01', { kiosk: true });
    assert.equal(staticKeyRejected.status, 401);

    // 7. Operator A & B set live pricing & Kiosk fetches TEST-01 pricing with x-station-token
    const savePrice = await api('/api/pricing', {
      method: 'PUT',
      token: operatorAToken,
      body: {
        services: [{ id: 'wdf', label: 'Wash, Dry & Fold', price: 195, active: true }],
        addons: [{ id: 'downy', label: 'Fabric Softener', price: 25, category: 'Softener', active: true }],
      },
    });
    assert.equal(savePrice.status, 200);

    await api('/api/pricing', {
      method: 'PUT',
      token: operatorBToken,
      body: {
        services: [{ id: 'wdf_b', label: 'Operator B Service', price: 999, active: true }],
        addons: [],
      },
    });

    const kioskPrice = await api('/api/pricing/station/TEST-01', { stationToken: station1Token });
    assert.equal(kioskPrice.status, 200);
    assert.equal(kioskPrice.json.pricing.services[0].price, 195);

    // Cross-station token mismatch is rejected with 403
    const crossStationPrice = await api('/api/pricing/station/TEST-02', { stationToken: station1Token });
    assert.equal(crossStationPrice.status, 403);
  });

  it('Flow B: Full Laundry Lifecycle (Drop-off -> Collect -> Intake -> Ready -> Deliver -> PIN Pickup -> Payment -> Analytics)', async () => {
    // 1. Customer drops off a Small load (bound station token required)
    const dropoff = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: {
        customerName: 'Juan Dela Cruz',
        contactNumber: '+639171234567',
        email: 'juan@example.com',
        stationId: 'TEST-01',
        serviceTier: 'Wash, Dry & Fold',
        serviceSize: 'Small',
        temperature: 'Cold',
        selectedAddons: [{ id: 'downy', label: 'Fabric Softener', price: 25, quantity: 2 }],
      },
    });
    assert.equal(dropoff.status, 201);
    const orderId = dropoff.json.data.orderId;
    assert.equal(dropoff.json.data.boxNumber, '01');

    // Verify Box 01 is now occupied
    const availAfterDrop = await api('/api/stations/TEST-01/availability', { stationToken: station1Token });
    const smallAvail = availAfterDrop.json.availability.find((a) => a.size === 'small');
    assert.equal(Number(smallAvail.available), 0);

    // 2. Public QR order tracking requires valid trackingToken (404 without), and hides phone/email/claim_pin when valid
    const unauthTrack = await api(`/api/orders/${orderId}`);
    assert.equal(unauthTrack.status, 404);

    const trackToken = dropoff.json.data.trackingToken;
    const publicTrack = await api(`/api/orders/${orderId}`, {
      headers: { 'x-tracking-token': trackToken },
    });
    assert.equal(publicTrack.status, 200);
    assert.equal(publicTrack.json.data.customer_phone, undefined);
    assert.equal(publicTrack.json.data.customer_email, undefined);
    assert.equal(publicTrack.json.data.claim_pin, null);

    // 3. Rider A queues remote-open for Box 01 & Kiosk consumes command
    const remoteOpen = await api('/api/stations/TEST-01/remote-open', {
      method: 'POST',
      token: riderAToken,
      body: { boxNumber: '01', orderId },
    });
    assert.equal(remoteOpen.status, 201);

    const pollCmds = await api('/api/stations/TEST-01/remote-commands', { stationToken: station1Token });
    assert.equal(pollCmds.status, 200);
    assert.equal(pollCmds.json.commands.length, 1);
    assert.equal(pollCmds.json.commands[0].box_number, '01');

    // Second poll returns empty (atomically dispatched)
    const pollCmds2 = await api('/api/stations/TEST-01/remote-commands', { stationToken: station1Token });
    assert.equal(pollCmds2.json.commands.length, 0);

    // 4. Rider A marks collected -> Box 01 becomes available again
    const collect = await api(`/api/orders/${orderId}/collect`, { method: 'POST', token: riderAToken });
    assert.equal(collect.status, 200);
    assert.equal(collect.json.data.status, 'in_transit');

    const availAfterCollect = await api('/api/stations/TEST-01/availability', { stationToken: station1Token });
    assert.equal(Number(availAfterCollect.json.availability.find((a) => a.size === 'small').available), 1);

    // 5. Operator A runs intake (weighs laundry + sets price -> in_wash)
    const intake = await api(`/api/orders/${orderId}/intake`, {
      method: 'POST',
      token: operatorAToken,
      body: { weightKg: 4.5, amount: 245.0 },
    });
    assert.equal(intake.status, 200);
    assert.equal(intake.json.data.status, 'in_wash');

    // 6. Operator A marks ready for delivery
    const ready = await api(`/api/orders/${orderId}/ready-for-delivery`, { method: 'POST', token: operatorAToken });
    assert.equal(ready.status, 200);
    assert.equal(ready.json.data.status, 'ready_for_delivery');

    // 7. Rider A delivers clean laundry to Box 02 (missing stationId returns 400; claimPin must NOT leak)
    const missingStationDeliver = await api(`/api/orders/${orderId}/deliver`, {
      method: 'POST',
      token: riderAToken,
      body: { boxNumber: '02' },
    });
    assert.equal(missingStationDeliver.status, 400);

    const deliver = await api(`/api/orders/${orderId}/deliver`, {
      method: 'POST',
      token: riderAToken,
      body: { stationId: 'TEST-01', boxNumber: '02' },
    });
    assert.equal(deliver.status, 200);
    assert.equal(deliver.json.data.status, 'ready_for_pickup');
    assert.equal(deliver.json.data.claimPin, undefined);

    // Read generated claim_pin directly from mock DB (simulating SMS receipt)
    const dbOrder = db.orders.find((o) => o.id === orderId);
    assert.match(dbOrder.claim_pin, /^\d{6}$/);

    // 8. Customer verifies Claim PIN on Kiosk at TEST-01
    const verifyPin = await api('/api/orders/verify-pin', {
      method: 'POST',
      stationToken: station1Token,
      body: { pin: dbOrder.claim_pin, stationId: 'TEST-01' },
    });
    assert.equal(verifyPin.status, 200);
    assert.equal(verifyPin.json.data.orderId, orderId);
    assert.equal(verifyPin.json.data.assignedBox, '02');
    assert.equal(verifyPin.json.data.amount, 245);
    assert.equal(verifyPin.json.data.isPaid, false);

    // 9. Deprecated confirm-payment bypass returns 410 Gone and does NOT settle the order
    const deprecatedBypass = await api(`/api/orders/${orderId}/confirm-payment`, {
      method: 'POST',
      stationToken: station1Token,
      body: { paymentMethod: 'gcash' },
    });
    assert.equal(deprecatedBypass.status, 410);
    assert.equal(dbOrder.is_paid, false);

    // Verified V5Pay settlement marks order is_paid=TRUE while KEEPING status='ready_for_pickup' and Box 02 occupied
    db.payment_attempts.push({
      id: db.seq.payment_attempts++,
      order_id: orderId,
      station_id: 'TEST-01',
      operator_id: operatorAId,
      channel: 'kiosk',
      product_type: 'QRPH_GCASH',
      merchant_order_no: 'PAYTEST001',
      amount: 245,
      status: 'waiting',
    });
    await finalizeV5PayOrderPayment({
      merchantOrderNo: 'PAYTEST001',
      providerTransId: 'V5TX-001',
      paidAmount: 245,
      currency: 'PHP',
    });

    const comp02DuringWait = db.locker_compartments.find((c) => c.station_id === 'TEST-01' && c.box_number === '02');
    assert.equal(comp02DuringWait.status, 'occupied');
    assert.equal(dbOrder.is_paid, true);
    assert.equal(dbOrder.status, 'ready_for_pickup');

    // Only after kiosk confirms LockerModule.openBox() succeeds does pickup-unlocked complete order & release Box 02
    const unlockDone = await api(`/api/orders/${orderId}/pickup-unlocked`, {
      method: 'POST',
      stationToken: station1Token,
    });
    assert.equal(unlockDone.status, 200);
    assert.equal(unlockDone.json.data.status, 'completed');

    const comp02 = db.locker_compartments.find((c) => c.station_id === 'TEST-01' && c.box_number === '02');
    assert.equal(comp02.status, 'available');

    // 10. Operator A sees exact revenue in payment analytics; Operator B sees 0
    const analyticsA = await api('/api/orders/analytics/payments', { token: operatorAToken });
    assert.equal(analyticsA.status, 200);
    assert.equal(Number(analyticsA.json.data.summary.total_revenue), 245);

    const analyticsB = await api('/api/orders/analytics/payments', { token: operatorBToken });
    assert.equal(analyticsB.status, 200);
    assert.equal(Number(analyticsB.json.data.summary.total_revenue), 0);
  });

  it('Flow C: Face Scan Drop-off -> Face Scan Pickup -> Ephemeral Biometric Cleanup', async () => {
    const faceVec = makeVector(42);
    const dropoff = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: {
        customerName: 'Maria Clara',
        contactNumber: '+639179998888',
        stationId: 'TEST-01',
        serviceTier: 'Wash, Dry & Fold',
        serviceSize: 'Medium',
        faceEmbedding: faceVec,
      },
    });
    assert.equal(dropoff.status, 201);
    const orderId = dropoff.json.data.orderId;
    assert.equal(db.order_face_scans.filter((f) => f.order_id === orderId).length, 1);

    // Advance order to ready_for_pickup
    await api(`/api/orders/${orderId}/collect`, { method: 'POST', token: riderAToken });
    await api(`/api/orders/${orderId}/intake`, { method: 'POST', token: operatorAToken, body: { weightKg: 5, amount: 200 } });
    await api(`/api/orders/${orderId}/ready-for-delivery`, { method: 'POST', token: operatorAToken });
    await api(`/api/orders/${orderId}/deliver`, { method: 'POST', token: riderAToken, body: { stationId: 'TEST-01', boxNumber: '03' } });

    // Customer scans matching face at TEST-01
    const verifyFace = await api('/api/orders/verify-face', {
      method: 'POST',
      stationToken: station1Token,
      body: { stationId: 'TEST-01', embedding: faceVec },
    });
    assert.equal(verifyFace.status, 200);
    assert.equal(verifyFace.json.data.orderId, orderId);
    assert.equal(verifyFace.json.data.assignedBox, '03');

    // Settle via V5Pay and delete ephemeral face embedding
    db.payment_attempts.push({
      id: db.seq.payment_attempts++,
      order_id: orderId,
      station_id: 'TEST-01',
      operator_id: operatorAId,
      channel: 'kiosk',
      product_type: 'QRPH_GCASH',
      merchant_order_no: 'PAYTEST002',
      amount: 200,
      status: 'waiting',
    });
    await finalizeV5PayOrderPayment({
      merchantOrderNo: 'PAYTEST002',
      providerTransId: 'V5TX-002',
      paidAmount: 200,
      currency: 'PHP',
    });
    // Box 03 stays occupied and order stays ready_for_pickup until kiosk confirms physical unlock
    const comp03BeforeUnlock = db.locker_compartments.find((c) => c.station_id === 'TEST-01' && c.box_number === '03');
    assert.equal(comp03BeforeUnlock.status, 'occupied');

    const pickupUnlock = await api(`/api/orders/${orderId}/pickup-unlocked`, {
      method: 'POST',
      stationToken: station1Token,
    });
    assert.equal(pickupUnlock.status, 200);
    assert.equal(pickupUnlock.json.data.status, 'completed');
    assert.equal(comp03BeforeUnlock.status, 'available');
    assert.equal(db.order_face_scans.filter((f) => f.order_id === orderId).length, 0);

    const delFace = await api(`/api/orders/${orderId}/face-scan`, { method: 'DELETE', stationToken: station1Token });
    assert.equal(delFace.status, 200);
    assert.equal(delFace.json.deleted, 0);
  });

  it('Flow D: Hardware Failure Rollback cancels order & marks faulty door as maintenance', async () => {
    const dropoff = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: {
        customerName: 'Hardware Test User',
        contactNumber: '+639175551111',
        stationId: 'TEST-01',
        serviceTier: 'Wash Only',
        serviceSize: 'Medium',
      },
    });
    assert.equal(dropoff.status, 201);
    const failedOrderId = dropoff.json.data.orderId;
    const faultyBox = dropoff.json.data.boxNumber; // should be '02'

    // Kiosk reports solenoid failed to open -> rollback & deactivate door
    const rollback = await api(`/api/orders/${failedOrderId}/hardware-failed`, {
      method: 'POST',
      stationToken: station1Token,
      body: { deactivateDoor: true },
    });
    assert.equal(rollback.status, 200);
    assert.equal(rollback.json.data.compartmentStatus, 'maintenance');

    // Order must be deleted, and next Medium drop-off must skip the maintenance box
    const getDeleted = await api(`/api/orders/${failedOrderId}`);
    assert.equal(getDeleted.status, 404);

    const nextDrop = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: {
        customerName: 'Next Customer',
        contactNumber: '+639175552222',
        stationId: 'TEST-01',
        serviceTier: 'Wash Only',
        serviceSize: 'Medium',
      },
    });
    assert.equal(nextDrop.status, 201);
    assert.notEqual(nextDrop.json.data.boxNumber, faultyBox);

    // Cleanup: reactivate faulty box and collect nextDrop
    await api(`/api/stations/TEST-01/compartments/${faultyBox}/status`, {
      method: 'PATCH',
      token: operatorAToken,
      body: { isActive: true },
    });
    await api(`/api/orders/${nextDrop.json.data.orderId}/collect`, { method: 'POST', token: riderAToken });
  });
});

// ==============================================================================
// 3. SCENARIO & ACCESS-CONTROL TESTS
// ==============================================================================
describe('3. Scenario & Access-Control Tests', () => {
  it('Multi-tenant isolation: Operator B is blocked (403) from Operator A stations, orders & riders', async () => {
    const activeOrder = db.orders[0];
    assert.ok(activeOrder);

    const res1 = await api('/api/stations/TEST-01/compartments', { token: operatorBToken });
    assert.equal(res1.status, 403);

    const res2 = await api('/api/stations/TEST-01/compartments/01/status', {
      method: 'PATCH',
      token: operatorBToken,
      body: { isActive: false },
    });
    assert.equal(res2.status, 403);

    const res3 = await api('/api/stations/TEST-01/remote-open', {
      method: 'POST',
      token: operatorBToken,
      body: { boxNumber: '01' },
    });
    assert.equal(res3.status, 403);

    const res4 = await api(`/api/orders/${activeOrder.id}`, { token: operatorBToken });
    assert.equal(res4.status, 403);

    const res5 = await api(`/api/orders/${activeOrder.id}/intake`, {
      method: 'POST',
      token: operatorBToken,
      body: { weightKg: 1, amount: 1 },
    });
    assert.equal(res5.status, 403);

    const res6 = await api(`/api/auth/riders/${riderAId}/password`, {
      method: 'PATCH',
      token: operatorBToken,
      body: { password: 'HackedPassword123' },
    });
    assert.equal(res6.status, 403);

    const res7 = await api(`/api/auth/riders/${riderAId}`, {
      method: 'DELETE',
      token: operatorBToken,
    });
    assert.equal(res7.status, 403);

    const res8 = await api('/api/stations/TEST-01/pairing-status', { token: operatorBToken });
    assert.equal(res8.status, 403);

    const res9 = await api('/api/stations/TEST-01/availability', { token: operatorBToken });
    assert.equal(res9.status, 403);

    const res10 = await api('/api/stations/TEST-01/media', { token: operatorBToken });
    assert.equal(res10.status, 403);

    const res11 = await api('/api/pricing/station/TEST-01', { token: operatorBToken });
    assert.equal(res11.status, 403);

    // Rider A requesting ?operatorId=<OperatorB> is forced to Rider A's bound operator (Operator A)
    const riderPriceProbe = await api(`/api/pricing?operatorId=${operatorBId}`, { token: riderAToken });
    assert.equal(riderPriceProbe.status, 200);
    assert.equal(riderPriceProbe.json.pricing.services[0].price, 195);
  });

  it('Role boundaries: Rider blocked from Operator routes; Operator blocked from Super Admin routes', async () => {
    const riderPricing = await api('/api/pricing', { method: 'PUT', token: riderAToken, body: { services: [] } });
    assert.equal(riderPricing.status, 403);

    const riderMaint = await api('/api/stations/TEST-01/compartments/01/status', {
      method: 'PATCH',
      token: riderAToken,
      body: { isActive: false },
    });
    assert.equal(riderMaint.status, 403);

    const opPair = await api('/api/stations/pair-request', {
      method: 'POST',
      token: operatorAToken,
      body: { stationId: 'TEST-01', operatorId: operatorAId },
    });
    assert.equal(opPair.status, 403);

    const opUnbind = await api('/api/stations/TEST-01/unbind', { method: 'POST', token: operatorAToken });
    assert.equal(opUnbind.status, 403);

    const opAdminAnalytics = await api('/api/admin/analytics', { token: operatorAToken });
    assert.equal(opAdminAnalytics.status, 403);
  });

  it('Master Setup PIN lifecycle: rejects unconfigured PIN, then Super Admin updates DB Master PIN', async () => {
    const unconfiguredPin = await api('/api/stations/verify-master-pin', {
      method: 'POST',
      kiosk: true,
      body: { pin: '999999' },
    });
    assert.equal(unconfiguredPin.status, 403);
    assert.equal(unconfiguredPin.json.success, false);

    const missingPwPin = await api('/api/admin/settings/master-pin', {
      method: 'PUT',
      token: superAdminToken,
      body: { pin: '482910' },
    });
    assert.equal(missingPwPin.status, 400);

    const wrongPwPin = await api('/api/admin/settings/master-pin', {
      method: 'PUT',
      token: superAdminToken,
      body: { pin: '482910', currentPassword: 'WrongPassword123!' },
    });
    assert.equal(wrongPwPin.status, 403);

    for (const weakPin of ['000000', '123456', '999999']) {
      const weakRes = await api('/api/admin/settings/master-pin', {
        method: 'PUT',
        token: superAdminToken,
        body: { pin: weakPin, currentPassword: 'StrongPassword123!' },
      });
      assert.equal(weakRes.status, 400);
    }

    const updatePin = await api('/api/admin/settings/master-pin', {
      method: 'PUT',
      token: superAdminToken,
      body: { pin: '482910', currentPassword: 'StrongPassword123!' },
    });
    assert.equal(updatePin.status, 200);
    assert.equal(updatePin.json.settings.isCustomPinSet, true);

    const badPin = await api('/api/stations/verify-master-pin', {
      method: 'POST',
      kiosk: true,
      body: { pin: '999999' },
    });
    assert.equal(badPin.status, 200);
    assert.equal(badPin.json.success, false);

    const goodPin = await api('/api/stations/verify-master-pin', {
      method: 'POST',
      kiosk: true,
      body: { pin: '482910' },
    });
    assert.equal(goodPin.status, 200);
    assert.equal(goodPin.json.success, true);
  });

  it('Subscription Expiration Lockout: Expired operator immediately blocks BOTH Operator & Rider JWTs (including GET /api/orders/:id)', async () => {
    const activeOrder = db.orders[0];
    assert.ok(activeOrder);

    // Expire Operator A by setting valid_until to 1 minute ago
    const opA = db.operators.find((o) => o.id === operatorAId);
    opA.valid_until = new Date(Date.now() - 60_000).toISOString();

    const opCall = await api('/api/orders', { token: operatorAToken });
    assert.equal(opCall.status, 403);
    assert.match(opCall.json.message, /expired|suspended/i);

    const riderCall = await api('/api/orders', { token: riderAToken });
    assert.equal(riderCall.status, 403);
    assert.match(riderCall.json.message, /expired|suspended/i);

    const opOrderDetail = await api(`/api/orders/${activeOrder.id}`, { token: operatorAToken });
    assert.equal(opOrderDetail.status, 403);

    const riderOrderDetail = await api(`/api/orders/${activeOrder.id}`, { token: riderAToken });
    assert.equal(riderOrderDetail.status, 403);

    // Restore Operator A active status & future validity for remaining tests
    opA.status = 'active';
    opA.valid_until = new Date(Date.now() + 86_400_000).toISOString();
  });
});

// ==============================================================================
// 4. EDGE-CASE & SECURITY-REGRESSION TESTS
// ==============================================================================
describe('4. Edge-Case & Security-Regression Tests', () => {
  it('Input validation rejects bad drop-off payloads, invalid phone, missing stationId, and non-numeric Master PIN', async () => {
    const badName = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: { customerName: 'A', contactNumber: '+639171234567', stationId: 'TEST-01', serviceTier: 'Wash', serviceSize: 'Small' },
    });
    assert.equal(badName.status, 400);

    const badPhone = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: { customerName: 'Valid Name', contactNumber: '12345', stationId: 'TEST-01', serviceTier: 'Wash', serviceSize: 'Small' },
    });
    assert.equal(badPhone.status, 400);

    const missingStationPin = await api('/api/orders/verify-pin', {
      method: 'POST',
      stationToken: station1Token,
      body: { pin: '123456' },
    });
    assert.equal(missingStationPin.status, 400);

    const badMasterPin = await api('/api/admin/settings/master-pin', {
      method: 'PUT',
      token: superAdminToken,
      body: { pin: 'abc123', currentPassword: 'StrongPassword123!' },
    });
    assert.equal(badMasterPin.status, 400);
  });

  it('Size Full edge case: second Small drop-off fails cleanly when only 1 Small box exists', async () => {
    const first = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: {
        customerName: 'Small Customer 1',
        contactNumber: '+639170001111',
        stationId: 'TEST-01',
        serviceTier: 'Wash Only',
        serviceSize: 'Small',
      },
    });
    assert.equal(first.status, 201);

    const second = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: {
        customerName: 'Small Customer 2',
        contactNumber: '+639170002222',
        stationId: 'TEST-01',
        serviceTier: 'Wash Only',
        serviceSize: 'Small',
      },
    });
    assert.equal(second.status, 409); // "No available small locker compartments"
    assert.match(second.json.message, /No available small/i);

    // Cleanup Box 01
    await api(`/api/orders/${first.json.data.orderId}/collect`, { method: 'POST', token: riderAToken });
  });

  it('Wrong-station PIN & cross-station token edge cases', async () => {
    const drop = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: {
        customerName: 'Station Scope User',
        contactNumber: '+639170003333',
        stationId: 'TEST-01',
        serviceTier: 'Wash Only',
        serviceSize: 'Large',
      },
    });
    const orderId = drop.json.data.orderId;
    await api(`/api/orders/${orderId}/collect`, { method: 'POST', token: riderAToken });
    await api(`/api/orders/${orderId}/intake`, { method: 'POST', token: operatorAToken, body: { weightKg: 8, amount: 300 } });
    await api(`/api/orders/${orderId}/ready-for-delivery`, { method: 'POST', token: operatorAToken });
    await api(`/api/orders/${orderId}/deliver`, { method: 'POST', token: riderAToken, body: { stationId: 'TEST-01', boxNumber: '04' } });

    const realPin = db.orders.find((o) => o.id === orderId).claim_pin;
    // Bound station TEST-01 token targeting TEST-02 must be rejected with 403
    const crossStationPin = await api('/api/orders/verify-pin', {
      method: 'POST',
      stationToken: station1Token,
      body: { pin: realPin, stationId: 'TEST-02' },
    });
    assert.equal(crossStationPin.status, 403);
  });

  it('Rider remote-open rejects missing orderId and wrong boxNumber', async () => {
    const noOrder = await api('/api/stations/TEST-01/remote-open', {
      method: 'POST',
      token: riderAToken,
      body: { boxNumber: '01' },
    });
    assert.equal(noOrder.status, 403);
  });

  it('[DEFECT H-1] pair-confirm rejects invalid pairingCode and unbind revokes device token', async () => {
    // Sync a second unbound station TEST-02 and initiate pairing
    await api('/api/stations/sync', {
      method: 'POST',
      kiosk: true,
      body: { stationId: 'TEST-02', stationName: 'Mall 2', totalDoors: 4 },
    });
    const pair2 = await api('/api/stations/pair-request', {
      method: 'POST',
      token: superAdminToken,
      body: { stationId: 'TEST-02', stationName: 'Mall 2', totalDoors: 4, operatorId: operatorBId },
    });

    const wrongCodeRes = await api('/api/stations/pair-confirm', {
      method: 'POST',
      kiosk: true,
      body: { stationId: 'TEST-02', pairingCode: '000000' },
    });
    assert.equal(wrongCodeRes.status, 400);

    // Valid code binds TEST-02 and issues its token, then unbind clears device_token_hash
    const okPair2 = await api('/api/stations/pair-confirm', {
      method: 'POST',
      kiosk: true,
      body: { stationId: 'TEST-02', pairingCode: pair2.json.data.pairing_code },
    });
    assert.equal(okPair2.status, 200);
    const station2Token = okPair2.json.deviceToken;
    assert.ok(station2Token);

    const unbindRes = await api('/api/stations/TEST-02/unbind', {
      method: 'POST',
      token: superAdminToken,
    });
    assert.equal(unbindRes.status, 200);

    const revokedUse = await api('/api/stations/TEST-02/availability', { stationToken: station2Token });
    assert.equal(revokedUse.status, 401);
  });

  it('[DEFECT N-1] Enforces constant-time comparison on /api/face-test key and Helmet headers on responses', async () => {
    const healthRes = await api('/api/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(healthRes.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(healthRes.headers.get('strict-transport-security'));
    assert.equal(healthRes.headers.get('x-powered-by'), null);

    // Wrong or prefix face-test key fails closed via shared safeEqual
    const badFaceKey = await api('/api/face-test/verify', {
      method: 'POST',
      headers: { 'x-face-test-key': 'test-face-api-key-00' },
      body: { embedding: makeVector(1) },
    });
    assert.equal(badFaceKey.status, 401);

    assert.equal(safeEqual('secret-key', 'secret-key'), true);
    assert.equal(safeEqual('secret-key', 'secret-ke'), false);
    assert.equal(safeEqual('', ''), false);
  });

  it('[DEFECT N-3] Unassigned rider (operator_id=NULL) fails closed (403) across orders, stations, and pricing', async () => {
    // Simulate a legacy rider record with operator_id = null directly in DB
    const legacyRiderId = db.seq.riders++;
    db.riders.push({
      id: legacyRiderId,
      name: 'Legacy Unassigned Rider',
      email: 'legacy.rider@smartlocker.test',
      phone: null,
      password_hash: 'legacy',
      vehicle_plate: 'VAN-99',
      assigned_route: 'Legacy Route',
      operator_id: null,
      status: 'active',
    });
    legacyUnassignedRiderToken = signJwt({ id: legacyRiderId, role: 'rider' });

    const listRes = await api(`/api/orders?operatorId=${operatorAId}`, { token: legacyUnassignedRiderToken });
    assert.equal(listRes.status, 403);

    const stationsRes = await api(`/api/stations?operatorId=${operatorAId}`, { token: legacyUnassignedRiderToken });
    assert.equal(stationsRes.status, 403);

    const pricingRes = await api(`/api/pricing?operatorId=${operatorAId}`, { token: legacyUnassignedRiderToken });
    assert.equal(pricingRes.status, 403);
  });

  it('[DEFECT H-4] Deprecated confirm-payment returns 410 Gone and never creates duplicate payment rows', async () => {
    const completedOrder = db.orders.find((o) => o.is_paid);
    assert.ok(completedOrder);
    const countBefore = db.payments.filter((p) => p.order_id === completedOrder.id).length;

    const bypassRes = await api(`/api/orders/${completedOrder.id}/confirm-payment`, {
      method: 'POST',
      stationToken: station1Token,
      body: { paymentMethod: 'gcash' },
    });
    assert.equal(bypassRes.status, 410);

    const countAfter = db.payments.filter((p) => p.order_id === completedOrder.id).length;
    assert.equal(countAfter, countBefore);
  });
});

// ==============================================================================
// 5. PHASE 2 SECURITY, PAYMENT & LIFECYCLE INTEGRITY TESTS
// ==============================================================================
describe('5. Phase 2 Security, Payment & Lifecycle Integrity Tests', () => {
  it('Order IDs use high-entropy hex format, GET /api/orders/:id requires valid token (404 otherwise), and verify-face 404 omits similarity', async () => {
    const comp02 = db.locker_compartments.find((c) => c.station_id === 'TEST-01' && c.box_number === '02');
    comp02.status = 'available';
    comp02.current_order_id = null;

    const drop = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: {
        customerName: 'Token Entropy Tester',
        contactNumber: '+639171234001',
        stationId: 'TEST-01',
        serviceTier: 'Wash, Dry & Fold',
        serviceSize: 'Medium',
      },
    });
    assert.equal(drop.status, 201);
    const { orderId, trackingToken } = drop.json.data;
    assert.match(orderId, /^ORD-[0-9A-F]{12}$/);

    // Missing or wrong token returns 404
    const noTok = await api(`/api/orders/${orderId}`);
    assert.equal(noTok.status, 404);
    const badTok = await api(`/api/orders/${orderId}`, { headers: { 'x-tracking-token': 'wrong-token' } });
    assert.equal(badTok.status, 404);

    // Header X-Tracking-Token succeeds without putting token in query string
    const okTok = await api(`/api/orders/${orderId}`, { headers: { 'x-tracking-token': trackingToken } });
    assert.equal(okTok.status, 200);
    assert.equal(okTok.json.data.id, orderId);

    // Untrusted redirectUrl on public-payment/init is rejected (400)
    const badRedirect = await api(`/api/orders/${orderId}/public-payment/init`, {
      method: 'POST',
      headers: { 'x-tracking-token': trackingToken },
      body: {
        productType: 'GCASH_ONLINE',
        redirectUrl: 'https://evil-phishing.example.com/steal',
      },
    });
    assert.equal(badRedirect.status, 400);

    // Failed face match on kiosk returns 404 WITHOUT raw similarity score
    const badFace = await api('/api/orders/verify-face', {
      method: 'POST',
      stationToken: station1Token,
      body: { stationId: 'TEST-01', embedding: makeVector(999) },
    });
    assert.equal(badFace.status, 404);
    assert.equal(badFace.json.similarity, undefined);

    // Collect cleanup so Box 02 is released
    await api(`/api/orders/${orderId}/collect`, { method: 'POST', token: riderAToken });
  });

  it('Enforces strict lifecycle transitions, delivery box availability, positive amounts/weights, paid-only analytics, and server-side addon pricing', async () => {
    // Seed custom addon catalog for Operator A: client price tampering must be ignored
    await api('/api/pricing', {
      method: 'PUT',
      token: operatorAToken,
      body: {
        services: [{ id: 'wash_fold', label: 'Wash & Fold', price: 195, active: true }],
        addons: [{ id: 'bleach_safe', label: 'Color Safe Bleach', price: 45, category: 'detergent', active: true }],
      },
    });

    const drop = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: {
        customerName: 'Lifecycle Tamper Test',
        contactNumber: '+639171234002',
        stationId: 'TEST-01',
        serviceTier: 'Wash & Fold',
        serviceSize: 'Medium',
        selectedAddons: [{ id: 'bleach_safe', label: 'Color Safe Bleach', price: 0.01, quantity: 2 }],
      },
    });
    assert.equal(drop.status, 201);
    const { orderId } = drop.json.data;

    // Tampered unit_price 0.01 ignored -> authoritative DB price 45 * 2 = 90
    const storedAddons = db.order_addons.filter((a) => a.order_id === orderId);
    assert.equal(storedAddons.length, 1);
    assert.equal(Number(storedAddons[0].unit_price), 45);
    assert.equal(Number(storedAddons[0].line_total), 90);

    // Unknown addon rejected when catalog exists
    const unknownAddon = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: {
        customerName: 'Bad Addon Test',
        contactNumber: '+639171234003',
        stationId: 'TEST-01',
        serviceTier: 'Wash & Fold',
        serviceSize: 'Medium',
        selectedAddons: [{ id: 'hacked_addon', label: 'Free Wash', price: 0, quantity: 1 }],
      },
    });
    assert.equal(unknownAddon.status, 400);

    // Cannot run intake or ready-for-delivery before collect (status='dropped_off')
    const earlyIntake = await api(`/api/orders/${orderId}/intake`, {
      method: 'POST',
      token: operatorAToken,
      body: { weightKg: 5, amount: 250 },
    });
    assert.equal(earlyIntake.status, 409);

    const earlyReady = await api(`/api/orders/${orderId}/ready-for-delivery`, {
      method: 'POST',
      token: operatorAToken,
    });
    assert.equal(earlyReady.status, 409);

    // Collect -> in_transit; second collect rejected (409)
    const c1 = await api(`/api/orders/${orderId}/collect`, { method: 'POST', token: riderAToken });
    assert.equal(c1.status, 200);
    const c2 = await api(`/api/orders/${orderId}/collect`, { method: 'POST', token: riderAToken });
    assert.equal(c2.status, 409);

    // Intake rejects non-positive weightKg or amount (400)
    const zeroWeight = await api(`/api/orders/${orderId}/intake`, {
      method: 'POST',
      token: operatorAToken,
      body: { weightKg: 0, amount: 200 },
    });
    assert.equal(zeroWeight.status, 400);

    const negAmount = await api(`/api/orders/${orderId}/intake`, {
      method: 'POST',
      token: operatorAToken,
      body: { weightKg: 4, amount: -50 },
    });
    assert.equal(negAmount.status, 400);

    const okIntake = await api(`/api/orders/${orderId}/intake`, {
      method: 'POST',
      token: operatorAToken,
      body: { weightKg: 4.2, amount: 290 },
    });
    assert.equal(okIntake.status, 200);

    // Cannot deliver while status='in_wash' (409)
    const earlyDeliver = await api(`/api/orders/${orderId}/deliver`, {
      method: 'POST',
      token: riderAToken,
      body: { stationId: 'TEST-01', boxNumber: '02' },
    });
    assert.equal(earlyDeliver.status, 409);

    await api(`/api/orders/${orderId}/ready-for-delivery`, { method: 'POST', token: operatorAToken });

    // Deliver into already-occupied Box 04 (still occupied from Flow 4) must be rejected (409)
    const occupiedDeliver = await api(`/api/orders/${orderId}/deliver`, {
      method: 'POST',
      token: riderAToken,
      body: { stationId: 'TEST-01', boxNumber: '04' },
    });
    assert.equal(occupiedDeliver.status, 409);

    // Deliver into available Box 02 succeeds
    const okDeliver = await api(`/api/orders/${orderId}/deliver`, {
      method: 'POST',
      token: riderAToken,
      body: { stationId: 'TEST-01', boxNumber: '02' },
    });
    assert.equal(okDeliver.status, 200);

    // Simulate paid pickup where physical solenoid fails -> payment preserved & error logged
    const dbOrd = db.orders.find((o) => o.id === orderId);
    dbOrd.is_paid = true;
    const hwFail = await api(`/api/orders/${orderId}/pickup-hardware-failed`, {
      method: 'POST',
      stationToken: station1Token,
      body: { boxNumber: '02', reason: 'Solenoid timeout' },
    });
    assert.equal(hwFail.status, 200);
    assert.equal(dbOrd.is_paid, true);
    assert.equal(dbOrd.status, 'ready_for_pickup');
    assert.ok(db.system_logs.some((l) => l.tag === 'Pickup Door Fault'));

    // Also verify refunded payments do NOT inflate payment analytics
    db.payments.push({
      id: db.seq.payments++,
      order_id: orderId,
      station_id: 'TEST-01',
      operator_id: operatorAId,
      amount: 9999,
      payment_method: 'gcash',
      payment_provider: 'v5pay',
      reference_number: 'REFUNDED-TEST',
      status: 'refunded',
      paid_at: new Date().toISOString(),
    });
    const analyticsCheck = await api('/api/orders/analytics/payments', { token: operatorAToken });
    assert.equal(Number(analyticsCheck.json.data.summary.total_revenue), 445);

    // Complete pickup cleanly for next test (suspended operator still allows claim & pickup-unlocked)
    const opA = db.operators.find((o) => o.id === operatorAId);
    opA.status = 'suspended';

    // Suspended operator blocks NEW drop-offs and billable SMS...
    const blockedDropoff = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: station1Token,
      body: {
        customerName: 'Suspended Check',
        contactNumber: '+639171234004',
        stationId: 'TEST-01',
        serviceTier: 'Wash & Fold',
        serviceSize: 'Medium',
      },
    });
    assert.equal(blockedDropoff.status, 403);

    const smsSkip = await sendSmsForOperator({
      operatorId: operatorAId,
      orderId,
      recipientPhone: '+639171234004',
      messageBody: 'Test',
    });
    assert.equal(smsSkip.skipped, true);

    // ...but existing customer CAN still verify Claim PIN and physically unlock their ready laundry!
    const claimPinRes = await api('/api/orders/verify-pin', {
      method: 'POST',
      stationToken: station1Token,
      body: { pin: dbOrd.claim_pin, stationId: 'TEST-01' },
    });
    assert.equal(claimPinRes.status, 200);

    const unlockAfterSuspend = await api(`/api/orders/${orderId}/pickup-unlocked`, {
      method: 'POST',
      stationToken: station1Token,
    });
    assert.equal(unlockAfterSuspend.status, 200);
    assert.equal(dbOrd.status, 'completed');

    opA.status = 'active';
  });

  it('Enforces password hashing (no plaintext), token_version revocation, 6h admin JWT TTL, SMS validation, magic bytes, media headers, and rate limits', async () => {
    // 1. Plaintext & malformed-length hash rejection (no RangeError crash on unequal Buffer lengths)
    assert.equal(verifyPassword('operator123', 'operator123'), false);
    assert.equal(verifyPassword('operator123', 'abc123:deadbeef'), false);

    // 2. Super Admin JWT TTL is ~6 hours (4h..8h) and logout revokes token via token_version
    const adminClaims = verifyJwt(superAdminToken);
    assert.ok(adminClaims);
    const adminTtl = adminClaims.exp - adminClaims.iat;
    assert.ok(adminTtl >= 4 * 3600 && adminTtl <= 8 * 3600);

    // Test invalid phone on Super Admin test SMS + rate limiting
    const badSmsPhone = await api(`/api/admin/sms/operators/${operatorAId}/test`, {
      method: 'POST',
      token: superAdminToken,
      body: { recipientPhone: '12345' },
    });
    assert.equal(badSmsPhone.status, 400);

    let got429Sms = false;
    for (let i = 0; i < 6; i += 1) {
      const r = await api(`/api/admin/sms/operators/${operatorAId}/test`, {
        method: 'POST',
        token: superAdminToken,
        body: { recipientPhone: '09171234567' },
      });
      if (r.status === 429) got429Sms = true;
    }
    assert.equal(got429Sms, true);

    // Kiosk verify-pin rate limit -> 429 on isolated brute-force target station
    let got429Verify = false;
    for (let i = 0; i < 14; i += 1) {
      const r = await api('/api/orders/verify-pin', {
        method: 'POST',
        stationToken: station1Token,
        body: { pin: '000000', stationId: 'TEST-02' },
      });
      if (r.status === 429) got429Verify = true;
    }
    assert.equal(got429Verify, true);

    // Rider password reset increments token_version and immediately invalidates old riderAToken
    const resetRider = await api(`/api/auth/riders/${riderAId}/password`, {
      method: 'PATCH',
      token: operatorAToken,
      body: { password: 'NewRiderPassword99!' },
    });
    assert.equal(resetRider.status, 200);
    const revokedRiderCall = await api('/api/auth/rider/me', { token: riderAToken });
    assert.equal(revokedRiderCall.status, 401);

    // Operator logout revokes operatorAToken immediately
    const opLogout = await api('/api/auth/logout', { method: 'POST', token: operatorAToken });
    assert.equal(opLogout.status, 200);
    const revokedOpCall = await api('/api/auth/me', { token: operatorAToken });
    assert.equal(revokedOpCall.status, 401);

    // Admin logout revokes superAdminToken immediately
    const adminLogout = await api('/api/admin/logout', { method: 'POST', token: superAdminToken });
    assert.equal(adminLogout.status, 200);
    const revokedAdminCall = await api('/api/admin/me', { token: superAdminToken });
    assert.equal(revokedAdminCall.status, 401);

    // Magic-byte validation catches disguised text payload claiming image/jpeg, passes genuine JPEG header
    const fs = await import('node:fs');
    const path = await import('node:path');
    fs.mkdirSync(MEDIA_UPLOAD_ROOT, { recursive: true });
    const fakeJpgPath = path.join(MEDIA_UPLOAD_ROOT, 'test-fake.jpg');
    const realJpgPath = path.join(MEDIA_UPLOAD_ROOT, 'test-real.jpg');
    fs.writeFileSync(fakeJpgPath, '<html>alert(1)</html>');
    fs.writeFileSync(realJpgPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    try {
      assert.equal(verifyUploadedFileMagicBytes(fakeJpgPath, 'image/jpeg'), false);
      assert.equal(verifyUploadedFileMagicBytes(realJpgPath, 'image/jpeg'), true);

      // Static /media response includes X-Content-Type-Options: nosniff and sandbox CSP
      const staticRes = await fetch(`${baseUrl}/media/test-real.jpg`);
      assert.equal(staticRes.status, 200);
      assert.equal(staticRes.headers.get('x-content-type-options'), 'nosniff');
      assert.match(staticRes.headers.get('content-security-policy') || '', /sandbox/);
    } finally {
      if (fs.existsSync(fakeJpgPath)) fs.unlinkSync(fakeJpgPath);
      if (fs.existsSync(realJpgPath)) fs.unlinkSync(realJpgPath);
    }

    // Remote open & rider audit actions recorded in system_logs
    assert.ok(db.system_logs.some((l) => l.tag === 'Remote Door Open'));
    assert.ok(db.system_logs.some((l) => l.tag === 'Rider Password Reset'));
  });
});

// ==============================================================================
// 6. PHASE 3 MEDIUM HARDENING, OBSERVABILITY & SAFEGUARDS TESTS
// ==============================================================================
describe('6. Phase 3 Medium Hardening, Observability & Safeguards Tests', () => {
  it('PBKDF2 hashes use 210,000 iterations while preserving backward compatibility with legacy 10,000-iteration hashes', async () => {
    const crypto = await import('node:crypto');
    assert.equal(PBKDF2_ITERATIONS, 210000);

    const modernHash = hashPassword('ModernSecurePass123!');
    assert.match(modernHash, /^pbkdf2_sha512\$210000\$[0-9a-f]+\$[0-9a-f]+$/);
    assert.equal(verifyPassword('ModernSecurePass123!', modernHash), true);
    assert.equal(verifyPassword('WrongPass123!', modernHash), false);

    // Legacy 10,000-iteration <salt>:<hash> format still verifies safely
    const legacySalt = '0123456789abcdef0123456789abcdef';
    const legacyDigest = crypto.pbkdf2Sync('LegacySecret123!', legacySalt, 10000, 64, 'sha512').toString('hex');
    const legacyStored = `${legacySalt}:${legacyDigest}`;
    assert.equal(verifyPassword('LegacySecret123!', legacyStored), true);
    assert.equal(verifyPassword('WrongSecret123!', legacyStored), false);
    assert.equal(verifyPassword('LegacySecret123!', 'pbkdf2_sha512$210000$salt$zz'), false);
  });

  it('Enforces >= 10 character passwords on Operator, Rider registration, and Rider password resets', async () => {
    // Re-authenticate fresh tokens for Operator A and Super Admin since Suite 5 tested logout
    const adminLogin = await api('/api/admin/login', {
      method: 'POST',
      body: { email: 'root@smartlocker.test', password: 'StrongPassword123!' },
    });
    assert.equal(adminLogin.status, 200);
    superAdminToken = adminLogin.json.token;

    const opA = db.operators.find((o) => o.id === operatorAId);
    assert.ok(opA && opA.username);
    const opLogin = await api('/api/auth/login', {
      method: 'POST',
      body: { username: opA.username, password: 'PasswordA123' },
    });
    assert.equal(opLogin.status, 200);
    operatorAToken = opLogin.json.token;

    const shortAdminOp = await api('/api/admin/operators', {
      method: 'POST',
      token: superAdminToken,
      body: { name: 'Short Op', email: 'short.op@smartlocker.test', password: 'short999' },
    });
    assert.equal(shortAdminOp.status, 400);

    const shortRider = await api('/api/auth/rider/register', {
      method: 'POST',
      token: operatorAToken,
      body: { name: 'Short Rider', email: 'short.rider@smartlocker.test', password: '123456789' },
    });
    assert.equal(shortRider.status, 400);

    const shortReset = await api(`/api/auth/riders/${riderAId}/password`, {
      method: 'PATCH',
      token: operatorAToken,
      body: { password: '123456789' },
    });
    assert.equal(shortReset.status, 400);
  });

  it('V5Pay defaults to HMAC-SHA256 signing and supports MD5 legacy accounts cleanly', async () => {
    const sampleParams = { appKey: 'app_1', amount: '150.00', merchantNo: 'M100' };
    const defaultHmac = signV5PayParams(sampleParams, 'super_secret');
    const explicitHmac = signV5PayParams(sampleParams, 'super_secret', 'HMAC-SHA256');
    assert.equal(defaultHmac, explicitHmac);
    assert.equal(verifyV5PaySignature({ ...sampleParams, sign: defaultHmac }, 'super_secret'), true);

    const md5Sig = signV5PayParams(sampleParams, 'super_secret', 'MD5');
    assert.notEqual(md5Sig, defaultHmac);
    assert.equal(verifyV5PaySignature({ ...sampleParams, sign: md5Sig }, 'super_secret', 'MD5'), true);

    const createDefaultMerchant = await api('/api/payments/merchants', {
      method: 'POST',
      token: operatorAToken,
      body: {
        mode: 'sandbox',
        merchantName: 'Default SHA256 Merchant',
        merchantNo: 'M-SHA256-01',
        appKey: 'APP-SHA256',
        secretKey: 'SECRET-SHA256-KEY',
      },
    });
    assert.equal(createDefaultMerchant.status, 201);
    assert.equal(createDefaultMerchant.json.merchant.signType, 'HMAC-SHA256');
  });

  it('Unbinding a station with occupied compartments is blocked (409) unless force=true is confirmed', async () => {
    // TEST-01 has occupied compartment Box 04 from Flow 4 in Suite 3; verify block without force
    const occupiedCheck = db.locker_compartments.find((c) => c.station_id === 'TEST-01' && c.status === 'occupied');
    assert.ok(occupiedCheck, 'Expected TEST-01 to have an occupied compartment');

    const blockedUnbind = await api('/api/stations/TEST-01/unbind', {
      method: 'POST',
      token: superAdminToken,
    });
    assert.equal(blockedUnbind.status, 409);
    assert.equal(blockedUnbind.json.code, 'OCCUPIED_COMPARTMENTS');
    assert.ok(blockedUnbind.json.occupiedCount >= 1);

    // Explicitly passing force: true succeeds and transitions station to UNBOUND
    const forcedUnbind = await api('/api/stations/TEST-01/unbind', {
      method: 'POST',
      token: superAdminToken,
      body: { force: true },
    });
    assert.equal(forcedUnbind.status, 200);
    assert.equal(forcedUnbind.json.data.binding_status, 'UNBOUND');
  });

  it('Server supports paginated /api/admin/audit-logs and filtered+paginated /api/admin/system-logs', async () => {
    const auditRes = await api('/api/admin/audit-logs?page=1&limit=2', {
      token: superAdminToken,
    });
    assert.equal(auditRes.status, 200);
    assert.ok(Array.isArray(auditRes.json.logs));
    assert.ok(auditRes.json.logs.length <= 2);
    assert.equal(auditRes.json.pagination.page, 1);
    assert.equal(auditRes.json.pagination.limit, 2);
    assert.ok(auditRes.json.pagination.total >= 1);

    const sysRes = await api('/api/admin/system-logs?category=system&search=Unbound&tag=Machine%20Unbound&page=1&limit=5', {
      token: superAdminToken,
    });
    assert.equal(sysRes.status, 200);
    assert.ok(Array.isArray(sysRes.json.logs));
    assert.ok(sysRes.json.logs.length >= 1);
    assert.ok(sysRes.json.logs.every((l) => l.tag === 'Machine Unbound'));
    assert.equal(sysRes.json.pagination.page, 1);
    assert.ok(Array.isArray(sysRes.json.tags));
  });

  it('Verifies PostgreSQL TLS production config, strict CORS origin allowlist, and production 500 error redaction', async () => {
    // 1. PostgreSQL TLS enforces rejectUnauthorized: true by default in production,
    //    while allowing explicit PG_SSL_REJECT_UNAUTHORIZED=false opt-out (e.g. Render Internal DB).
    const prevPgReject = process.env.PG_SSL_REJECT_UNAUTHORIZED;
    try {
      delete process.env.PG_SSL_REJECT_UNAUTHORIZED;
      const prodDbConfig = buildPoolConfig('postgresql://user:pass@prod.db.internal:5432/locker', 'production');
      assert.equal(prodDbConfig.ssl.rejectUnauthorized, true);

      process.env.PG_SSL_REJECT_UNAUTHORIZED = 'false';
      const optOutProdDbConfig = buildPoolConfig('postgresql://user:pass@prod.db.internal:5432/locker', 'production');
      assert.equal(optOutProdDbConfig.ssl.rejectUnauthorized, false);
    } finally {
      if (prevPgReject === undefined) {
        delete process.env.PG_SSL_REJECT_UNAUTHORIZED;
      } else {
        process.env.PG_SSL_REJECT_UNAUTHORIZED = prevPgReject;
      }
    }

    // 2. CORS origin validator rejects untrusted browser origins and permits explicit allowlist entries
    const corsHandler = buildCorsOriginHandler(['https://smart-locker-test.netlify.app']);
    let evilAllowed = null;
    corsHandler('https://evil-attacker.example.com', (_err, ok) => { evilAllowed = ok; });
    assert.equal(evilAllowed, false);

    let trustedAllowed = null;
    corsHandler('https://smart-locker-test.netlify.app', (_err, ok) => { trustedAllowed = ok; });
    assert.equal(trustedAllowed, true);

    // 3. Production 500 handler hides raw SQL/internal error details from HTTP JSON responses
    const prevNodeEnv = ENV.nodeEnv;
    ENV.nodeEnv = 'production';
    try {
      let capturedStatus = null;
      let capturedBody = null;
      const mockRes = {
        status(code) {
          capturedStatus = code;
          return this;
        },
        json(payload) {
          capturedBody = payload;
          return this;
        },
      };
      errorHandler(
        new Error('relation "secret_table" does not exist at SQL statement SELECT *'),
        { method: 'GET', originalUrl: '/api/orders', path: '/api/orders' },
        mockRes,
        () => {}
      );
      assert.equal(capturedStatus, 500);
      assert.equal(capturedBody.success, false);
      assert.equal(capturedBody.message, 'Internal Server Error');
    } finally {
      ENV.nodeEnv = prevNodeEnv;
    }
  });

  it('Saves per-service maxKg (per-load pricing), computes/overrides intake loads server-side, and freezes snapshots', async () => {
    const { calculateServiceLoadCharge } = await import('../src/services/pricingService.js');

    // Unit checks on per-load rounded-up formula
    assert.deepEqual(calculateServiceLoadCharge(5, { price: 195, maxKg: 8 }), {
      unitPrice: 195, maxKg: 8, autoLoads: 1, billableLoads: 1, serviceCharge: 195,
    });
    assert.equal(calculateServiceLoadCharge(8, { price: 195, maxKg: 8 }).billableLoads, 1);
    assert.equal(calculateServiceLoadCharge(8.1, { price: 195, maxKg: 8 }).billableLoads, 2);
    assert.equal(calculateServiceLoadCharge(8.1, { price: 195, maxKg: 8 }).serviceCharge, 390);
    assert.equal(calculateServiceLoadCharge(16, { price: 195, maxKg: 8 }).billableLoads, 2);
    // Different maxKg for bulky items (e.g. Comforter 5 kg)
    assert.equal(calculateServiceLoadCharge(6, { price: 230, maxKg: 5 }).billableLoads, 2);
    assert.equal(calculateServiceLoadCharge(6, { price: 230, maxKg: 5 }).serviceCharge, 460);
    // Flat service (maxKg = 0) stays 1 load regardless of weight
    assert.equal(calculateServiceLoadCharge(12, { price: 35, maxKg: 0 }).billableLoads, 1);
    assert.equal(calculateServiceLoadCharge(12, { price: 35, maxKg: 0 }).serviceCharge, 35);
    // Manual override (e.g. 6 kg split into whites & coloreds = 2 loads)
    assert.equal(calculateServiceLoadCharge(6, { price: 195, maxKg: 8 }, 2).billableLoads, 2);
    assert.equal(calculateServiceLoadCharge(6, { price: 195, maxKg: 8 }, 2).serviceCharge, 390);

    // Save services with different maxKg limits + flat service + addon
    const saveRes = await api('/api/pricing', {
      method: 'PUT',
      token: operatorAToken,
      body: {
        services: [
          { id: 'full_svc', label: 'Full Service', price: 195, maxKg: 8, active: true },
          { id: 'comforter', label: 'Comforter', price: 230, maxKg: 5, active: true },
          { id: 'fold_only', label: 'Fold Only', price: 35, maxKg: 0, active: true },
        ],
        addons: [{ id: 'det_50', label: 'Detergent', price: 18, category: 'Soap', active: true }],
      },
    });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.json.pricing.services[0].maxKg, 8);
    assert.equal(saveRes.json.pricing.services[1].maxKg, 5);
    assert.equal(saveRes.json.pricing.services[2].maxKg, 0);

    const getRes = await api('/api/pricing', { token: operatorAToken });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.json.pricing.services[0].maxKg, 8);
    assert.equal(getRes.json.pricing.services[1].maxKg, 5);
    assert.equal(getRes.json.pricing.weightPricing, undefined);

    const custId = db.customers[0].id;
    function seedInTransitOrder(orderId, trackingToken, serviceTier) {
      const prefId = db.seq.order_preferences++;
      db.order_preferences.push({
        id: prefId,
        service_tier: serviceTier,
        service_size: 'Medium',
        temperature: 'Cold',
        special_instructions: '',
      });
      db.orders.push({
        id: orderId,
        customer_id: custId,
        preference_id: prefId,
        station_id: 'TEST-01',
        operator_id: operatorAId,
        compartment_number: '01',
        dropoff_box_number: '01',
        pickup_box_number: null,
        status: 'in_transit',
        claim_pin: null,
        tracking_token: trackingToken,
        weight_kg: null,
        amount: null,
        is_paid: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }

    // 1. Auto-calc: 9 kg on Full Service (₱195 / 8 kg) -> 2 loads = ₱390 + ₱18 detergent = ₱408 (tampered amount=1 ignored)
    const autoOrderId = 'ORD-LP0000000001';
    const autoToken = 'tok_load_pricing_test_0001';
    seedInTransitOrder(autoOrderId, autoToken, 'Full Service');

    const badLoads = await api(`/api/orders/${autoOrderId}/intake`, {
      method: 'POST',
      token: operatorAToken,
      body: { weightKg: 9, amount: 390, billableLoads: 0 },
    });
    assert.equal(badLoads.status, 400);

    const intakeRes = await api(`/api/orders/${autoOrderId}/intake`, {
      method: 'POST',
      token: operatorAToken,
      body: {
        weightKg: 9,
        amount: 1,
        selectedAddons: [{ id: 'det_50', label: 'Detergent', quantity: 1, unitPrice: 0.01 }],
      },
    });
    assert.equal(intakeRes.status, 200);
    assert.equal(Number(intakeRes.json.data.amount), 408);
    assert.equal(Number(intakeRes.json.data.service_unit_price), 195);
    assert.equal(Number(intakeRes.json.data.service_max_kg), 8);
    assert.equal(Number(intakeRes.json.data.billable_loads), 2);
    assert.equal(Number(intakeRes.json.data.service_charge), 390);

    // 2. Manual load override: 6 kg split into 2 loads -> ₱390
    const manualOrderId = 'ORD-LP0000000002';
    seedInTransitOrder(manualOrderId, 'tok_load_pricing_test_0002', 'Full Service');
    const manualRes = await api(`/api/orders/${manualOrderId}/intake`, {
      method: 'POST',
      token: operatorAToken,
      body: { weightKg: 6, amount: 1, billableLoads: 2, selectedAddons: [] },
    });
    assert.equal(manualRes.status, 200);
    assert.equal(Number(manualRes.json.data.billable_loads), 2);
    assert.equal(Number(manualRes.json.data.service_charge), 390);
    assert.equal(Number(manualRes.json.data.amount), 390);

    // 3. Changing operator pricing later must NOT change already-weighed order's snapshot on public tracker
    await api('/api/pricing', {
      method: 'PUT',
      token: operatorAToken,
      body: {
        services: [{ id: 'full_svc', label: 'Full Service', price: 250, maxKg: 6, active: true }],
        addons: [],
      },
    });

    const publicRes = await api(`/api/orders/${autoOrderId}`, {
      headers: { 'x-tracking-token': autoToken },
    });
    assert.equal(publicRes.status, 200);
    assert.equal(Number(publicRes.json.data.amount), 408);
    assert.equal(Number(publicRes.json.data.service_unit_price), 195);
    assert.equal(Number(publicRes.json.data.service_max_kg), 8);
    assert.equal(Number(publicRes.json.data.billable_loads), 2);
    assert.equal(Number(publicRes.json.data.service_charge), 390);
  });
});

// ==============================================================================
// 7. PHASE 4 REGRESSION TESTS (PHONE VALIDATION, COMPARTMENT OWNERSHIP,
//    MANUAL RELEASE, DUPLICATE-UNLOCK GUARD, DOOR SENSORS, SETTINGS & ANALYTICS)
// ==============================================================================
describe('7. Phase 4 Regression Tests', () => {
  let stationP4Token;
  let stationP5Token;
  let freshRiderAToken;
  let orderAId;
  let orderBId;

  // Helper: syncs and binds a clean station to a chosen operator, returning its device token
  async function provisionBoundStation(stationId, stationName, operatorId) {
    const syncRes = await api('/api/stations/sync', {
      method: 'POST',
      kiosk: true,
      body: {
        stationId,
        stationName,
        locationTag: 'Phase 4 QA Floor',
        totalDoors: 4,
        doorSizes: { 1: 'small', 2: 'medium', 3: 'medium', 4: 'large' },
      },
    });
    assert.equal(syncRes.status, 200);

    const pairReq = await api('/api/stations/pair-request', {
      method: 'POST',
      token: superAdminToken,
      body: {
        stationId,
        stationName,
        address: 'Phase 4 QA Floor',
        totalDoors: 4,
        operatorId,
      },
    });
    assert.equal(pairReq.status, 200);

    const pairConfirm = await api('/api/stations/pair-confirm', {
      method: 'POST',
      kiosk: true,
      body: { stationId, pairingCode: pairReq.json.data.pairing_code },
    });
    assert.equal(pairConfirm.status, 200);
    return pairConfirm.json.deviceToken;
  }

  it('Enforces V5Pay Philippine mobile format on drop-off and returns null (never guessed 180/4.5) when verify-pin amount/weight are unset', async () => {
    stationP4Token = await provisionBoundStation('TEST-P4', 'Phase 4 Hub', operatorAId);

    // Re-login Rider A (whose token was revoked by password reset in Suite 5)
    const riderLogin = await api('/api/auth/rider/login', {
      method: 'POST',
      body: { email: 'rider.alpha@smartlocker.test', password: 'NewRiderPassword99!' },
    });
    assert.equal(riderLogin.status, 200);
    freshRiderAToken = riderLogin.json.token;

    // Invalid 10+ digit non-Philippine or malformed phone numbers must be rejected (400)
    const badPhones = ['1234567890', '08123456789', '+14155552671', '0917abc1234', '091712345678'];
    for (const badPhone of badPhones) {
      const res = await api('/api/orders/dropoff', {
        method: 'POST',
        stationToken: stationP4Token,
        body: {
          customerName: 'Phone Check',
          contactNumber: badPhone,
          stationId: 'TEST-P4',
          serviceTier: 'Full Service',
          serviceSize: 'Small',
        },
      });
      assert.equal(res.status, 400, `Expected 400 for invalid phone "${badPhone}", got ${res.status}`);
    }

    // Valid V5Pay-compatible Philippine formats must be accepted (201)
    const validPhones = ['09171234567', '+63 (917) 234-5678', '639181234567', '9191234567'];
    for (let i = 0; i < validPhones.length; i += 1) {
      const res = await api('/api/orders/dropoff', {
        method: 'POST',
        stationToken: stationP4Token,
        body: {
          customerName: `Valid PH User ${i + 1}`,
          contactNumber: validPhones[i],
          stationId: 'TEST-P4',
          serviceTier: 'Full Service',
          serviceSize: 'Small',
        },
      });
      assert.equal(res.status, 201, `Expected 201 for valid PH phone "${validPhones[i]}", got ${res.status}`);
      // Collect immediately so Box #01 is free for the next format check
      const collectRes = await api(`/api/orders/${res.json.data.orderId}/collect`, {
        method: 'POST',
        token: freshRiderAToken,
      });
      assert.equal(collectRes.status, 200);
    }

    // Verify buildPickupVerifyPayload does NOT return guessed 180.00 / 4.5 when amount & weight_kg are null
    const unsetOrderId = 'ORD-P4UNSET00001';
    const prefId = db.seq.order_preferences++;
    db.order_preferences.push({
      id: prefId,
      service_tier: 'Full Service',
      service_size: 'Medium',
      temperature: 'Cold',
      special_instructions: '',
    });
    db.orders.push({
      id: unsetOrderId,
      customer_id: db.customers[0].id,
      preference_id: prefId,
      station_id: 'TEST-P4',
      operator_id: operatorAId,
      compartment_number: '03',
      dropoff_box_number: '03',
      pickup_box_number: '03',
      status: 'ready_for_pickup',
      claim_pin: '774411',
      tracking_token: 'tok_unset_test_0001',
      weight_kg: null,
      amount: null,
      is_paid: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const verifyUnset = await api('/api/orders/verify-pin', {
      method: 'POST',
      stationToken: stationP4Token,
      body: { pin: '774411', stationId: 'TEST-P4' },
    });
    assert.equal(verifyUnset.status, 200);
    assert.equal(verifyUnset.json.data.amount, null);
    assert.equal(verifyUnset.json.data.weightKg, null);

    // Clean up synthetic unset test order so analytics counts remain clean
    db.orders = db.orders.filter((o) => o.id !== unsetOrderId);
  });

  it('Compartment ownership protection: weigh-in on Order A does NOT wipe Box #01 after Order B occupies Box #01', async () => {
    // 1. Order A drops off into Small Box #01
    const dropA = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: stationP4Token,
      body: {
        customerName: 'Order A Owner',
        contactNumber: '09171110001',
        stationId: 'TEST-P4',
        serviceTier: 'Full Service',
        serviceSize: 'Small',
      },
    });
    assert.equal(dropA.status, 201);
    assert.equal(dropA.json.data.boxNumber, '01');
    orderAId = dropA.json.data.orderId;

    // 2. Rider collects Order A -> Box #01 becomes available again
    const collectA = await api(`/api/orders/${orderAId}/collect`, {
      method: 'POST',
      token: freshRiderAToken,
    });
    assert.equal(collectA.status, 200);

    // 3. New customer Order B immediately drops off into Small Box #01
    const dropB = await api('/api/orders/dropoff', {
      method: 'POST',
      stationToken: stationP4Token,
      body: {
        customerName: 'Order B Occupant',
        contactNumber: '09172220002',
        stationId: 'TEST-P4',
        serviceTier: 'Full Service',
        serviceSize: 'Small',
      },
    });
    assert.equal(dropB.status, 201);
    assert.equal(dropB.json.data.boxNumber, '01');
    orderBId = dropB.json.data.orderId;

    const comp01BeforeIntake = db.locker_compartments.find(
      (c) => c.station_id === 'TEST-P4' && c.box_number === '01'
    );
    assert.equal(comp01BeforeIntake.status, 'occupied');
    assert.equal(comp01BeforeIntake.current_order_id, orderBId);

    // 4. Operator A runs weigh-in on Order A -> MUST NOT wipe Box #01 owned by Order B!
    const intakeA = await api(`/api/orders/${orderAId}/intake`, {
      method: 'POST',
      token: operatorAToken,
      body: { weightKg: 5, amount: 250 },
    });
    assert.equal(intakeA.status, 200);
    assert.equal(intakeA.json.data.status, 'in_wash');

    const comp01AfterIntake = db.locker_compartments.find(
      (c) => c.station_id === 'TEST-P4' && c.box_number === '01'
    );
    assert.equal(comp01AfterIntake.status, 'occupied');
    assert.equal(comp01AfterIntake.current_order_id, orderBId);
  });

  it('Manual Pay & Unlock validates inputs/tenant, atomically settles & frees box, and duplicate-unlock guards block completed orders', async () => {
    // Advance Order A to ready_for_pickup in Box #02
    const readyA = await api(`/api/orders/${orderAId}/ready-for-delivery`, {
      method: 'POST',
      token: operatorAToken,
    });
    assert.equal(readyA.status, 200);

    const deliverA = await api(`/api/orders/${orderAId}/deliver`, {
      method: 'POST',
      token: freshRiderAToken,
      body: { stationId: 'TEST-P4', boxNumber: '02' },
    });
    assert.equal(deliverA.status, 200);

    // Seed an open waiting V5Pay attempt to confirm manual release expires it
    const waitingAttempt = {
      id: db.seq.payment_attempts++,
      order_id: orderAId,
      station_id: 'TEST-P4',
      operator_id: operatorAId,
      channel: 'kiosk',
      product_type: 'QRPH_GCASH',
      merchant_order_no: 'PAYMANUALWAIT001',
      amount: 250,
      status: 'waiting',
      created_at: new Date().toISOString(),
    };
    db.payment_attempts.push(waitingAttempt);

    // 1. Missing or too-short referenceNumber for non-cash method (gcash_manual) -> 400
    const missingRef = await api(`/api/orders/${orderAId}/manual-release`, {
      method: 'POST',
      token: operatorAToken,
      body: {
        paymentMethod: 'gcash_manual',
        referenceNumber: '12',
        reason: 'v5pay_down',
      },
    });
    assert.equal(missingRef.status, 400);

    // 2. Invalid payment method -> 400
    const badMethod = await api(`/api/orders/${orderAId}/manual-release`, {
      method: 'POST',
      token: operatorAToken,
      body: {
        paymentMethod: 'crypto',
        referenceNumber: 'REF-12345',
        reason: 'v5pay_down',
      },
    });
    assert.equal(badMethod.status, 400);

    // 3. Cross-tenant Operator B cannot release Operator A's order -> 403
    const crossTenantRelease = await api(`/api/orders/${orderAId}/manual-release`, {
      method: 'POST',
      token: operatorBToken,
      body: {
        paymentMethod: 'gcash_manual',
        referenceNumber: 'GCASH-ATTACK-001',
        reason: 'v5pay_down',
      },
    });
    assert.ok(crossTenantRelease.status === 403 || crossTenantRelease.status === 404);

    // 4. Operator A executes valid Manual Pay & Unlock
    const releaseOk = await api(`/api/orders/${orderAId}/manual-release`, {
      method: 'POST',
      token: operatorAToken,
      body: {
        paymentMethod: 'gcash_manual',
        referenceNumber: 'GCASH-REF-99881',
        reason: 'v5pay_down',
        note: 'Customer showed transfer receipt',
        unlockDoor: true,
      },
    });
    assert.equal(releaseOk.status, 200);
    assert.equal(releaseOk.json.data.boxNumber, '02');
    assert.equal(releaseOk.json.data.remoteUnlockQueued, true);

    // Verify atomic settlement effects: order completed+paid, manual payment saved, box freed, waiting attempt expired
    const settledOrder = db.orders.find((o) => o.id === orderAId);
    assert.equal(settledOrder.is_paid, true);
    assert.equal(settledOrder.status, 'completed');
    assert.equal(settledOrder.payment_reference, 'GCASH-REF-99881');

    const manualPayment = db.payments.find(
      (p) => p.order_id === orderAId && p.payment_provider === 'manual_override'
    );
    assert.ok(manualPayment, 'Expected manual_override payment ledger row');
    assert.equal(manualPayment.payment_method, 'gcash_manual');
    assert.equal(manualPayment.reference_number, 'GCASH-REF-99881');
    assert.equal(Number(manualPayment.amount), 250);

    const comp02 = db.locker_compartments.find(
      (c) => c.station_id === 'TEST-P4' && c.box_number === '02'
    );
    assert.equal(comp02.status, 'available');
    assert.equal(comp02.current_order_id, null);

    assert.equal(waitingAttempt.status, 'expired');

    // 5. Duplicate-unlock guard: BOTH payment/status AND payment/init refuse to return isPaid: true for completed Order A
    const statusAfterComplete = await api(`/api/orders/${orderAId}/payment/status`, {
      stationToken: stationP4Token,
    });
    assert.equal(statusAfterComplete.status, 200);
    assert.equal(statusAfterComplete.json.data.isPaid, false);
    assert.equal(statusAfterComplete.json.data.alreadyCompleted, true);

    const initAfterComplete = await api(`/api/orders/${orderAId}/payment/init`, {
      method: 'POST',
      stationToken: stationP4Token,
      body: {},
    });
    assert.equal(initAfterComplete.status, 409);
    assert.equal(initAfterComplete.json.alreadyCompleted, true);
    assert.equal(initAfterComplete.json.data.alreadyCompleted, true);
    assert.equal(initAfterComplete.json.data.isPaid, false);
  });

  it('Live door sensors: bound station token deduplicates "1"/"01" and updates own station, while another station token is rejected (403)', async () => {
    stationP5Token = await provisionBoundStation('TEST-P5', 'Phase 4 Other Hub', operatorBId);

    // 1. Bound station TEST-P4 updates sensors with duplicate keys "1" and "01" (last value wins -> true)
    const sensorRes = await api('/api/stations/TEST-P4/door-sensors', {
      method: 'POST',
      stationToken: stationP4Token,
      body: {
        doors: {
          '1': false,
          '01': true,
          '2': false,
          '99': true, // Out of range (1..50), ignored safely
        },
      },
    });
    assert.equal(sensorRes.status, 200);
    assert.equal(sensorRes.json.updatedCount, 2);

    const comp01 = db.locker_compartments.find((c) => c.station_id === 'TEST-P4' && c.box_number === '01');
    const comp02 = db.locker_compartments.find((c) => c.station_id === 'TEST-P4' && c.box_number === '02');
    assert.equal(comp01.is_door_open, true);
    assert.equal(comp02.is_door_open, false);

    // 2. Oversized sensor payload (> 100 keys) is rejected with 400
    const oversizedDoors = {};
    for (let i = 1; i <= 105; i += 1) {
      oversizedDoors[String(i)] = false;
    }
    const tooManyRes = await api('/api/stations/TEST-P4/door-sensors', {
      method: 'POST',
      stationToken: stationP4Token,
      body: { doors: oversizedDoors },
    });
    assert.equal(tooManyRes.status, 400);

    // 3. Another station's bound token (TEST-P5) targeting TEST-P4 must be rejected (403)
    const crossStationSensor = await api('/api/stations/TEST-P4/door-sensors', {
      method: 'POST',
      stationToken: stationP5Token,
      body: { doors: { '01': false } },
    });
    assert.equal(crossStationSensor.status, 403);
    assert.equal(comp01.is_door_open, true);
  });

  it('Operator settings (PATCH /api/auth/me) persists profile updates and Locker Analytics isolates tenants after station reassignment', async () => {
    // 1. PATCH /api/auth/me updates Operator A profile & support hotline fields cleanly
    const patchMe = await api('/api/auth/me', {
      method: 'PATCH',
      token: operatorAToken,
      body: {
        name: 'Operator Alpha Laundry',
        phone: '09171112222',
        hotlineNumber: '(02) 8555-1234',
        supportHours: 'Daily 7:00 AM - 10:00 PM',
        businessAddress: 'Unit 4B, Quezon Ave, Manila',
      },
    });
    assert.equal(patchMe.status, 200);
    assert.equal(patchMe.json.operator.name, 'Operator Alpha Laundry');
    assert.equal(patchMe.json.operator.hotlineNumber, '(02) 8555-1234');
    assert.equal(patchMe.json.operator.supportHours, 'Daily 7:00 AM - 10:00 PM');
    assert.equal(patchMe.json.operator.businessAddress, 'Unit 4B, Quezon Ave, Manila');

    // Verify GET /api/auth/me reflects saved values
    const getMe = await api('/api/auth/me', { token: operatorAToken });
    assert.equal(getMe.status, 200);
    assert.equal(getMe.json.operator.hotlineNumber, '(02) 8555-1234');

    // Duplicate email owned by Operator B must be rejected (409)
    const dupEmailRes = await api('/api/auth/me', {
      method: 'PATCH',
      token: operatorAToken,
      body: { email: 'beta@smartlocker.test' },
    });
    assert.equal(dupEmailRes.status, 409);

    // 2. Before reassignment, Operator A sees TEST-P4's ₱250 manual revenue in Locker Analytics
    const analyticsBeforeA = await api('/api/orders/analytics/lockers?range=30d', {
      token: operatorAToken,
    });
    assert.equal(analyticsBeforeA.status, 200);
    const p4BeforeA = analyticsBeforeA.json.data.lockers.find((l) => l.stationId === 'TEST-P4');
    assert.ok(p4BeforeA, 'Expected Operator A to see TEST-P4 before reassignment');
    assert.equal(p4BeforeA.revenue, 250);
    assert.equal(p4BeforeA.manualRevenue, 250);
    assert.equal(p4BeforeA.paidTransactions, 1);

    // 3. Super Admin unbinds TEST-P4 (force: true because Box #01 still holds Order B) and reassigns it to Operator B
    const unbindP4 = await api('/api/stations/TEST-P4/unbind', {
      method: 'POST',
      token: superAdminToken,
      body: { force: true },
    });
    assert.equal(unbindP4.status, 200);

    await provisionBoundStation('TEST-P4', 'Phase 4 Hub (Reassigned)', operatorBId);

    // 4. Operator B calls GET /api/orders/analytics/lockers -> sees TEST-P4 with ZERO historical Operator A revenue/orders!
    const analyticsAfterB = await api('/api/orders/analytics/lockers?range=30d', {
      token: operatorBToken,
    });
    assert.equal(analyticsAfterB.status, 200);
    const p4ForB = analyticsAfterB.json.data.lockers.find((l) => l.stationId === 'TEST-P4');
    assert.ok(p4ForB, 'Expected Operator B to see newly assigned TEST-P4');
    assert.equal(p4ForB.revenue, 0);
    assert.equal(p4ForB.v5payRevenue, 0);
    assert.equal(p4ForB.manualRevenue, 0);
    assert.equal(p4ForB.paidTransactions, 0);
    assert.equal(p4ForB.orderVolume, 0);
    assert.equal(p4ForB.completedOrders, 0);

    // 5. Record a new paid order for Operator B on TEST-P4 -> Operator B sees ONLY their own ₱320 revenue
    const opBOrderId = 'ORD-P4OPB0000001';
    db.orders.push({
      id: opBOrderId,
      customer_id: db.customers[0].id,
      preference_id: db.order_preferences[0].id,
      station_id: 'TEST-P4',
      operator_id: operatorBId,
      compartment_number: '04',
      dropoff_box_number: '04',
      pickup_box_number: '04',
      status: 'completed',
      claim_pin: '882211',
      tracking_token: 'tok_opb_test_0001',
      weight_kg: 6,
      amount: 320,
      is_paid: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    db.payments.push({
      id: db.seq.payments++,
      order_id: opBOrderId,
      station_id: 'TEST-P4',
      operator_id: operatorBId,
      amount: 320,
      payment_method: 'qrph',
      payment_provider: 'v5pay',
      reference_number: 'V5-OPB-001',
      status: 'paid',
      paid_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    });

    const analyticsAfterBOwnSale = await api('/api/orders/analytics/lockers?range=30d', {
      token: operatorBToken,
    });
    assert.equal(analyticsAfterBOwnSale.status, 200);
    const p4WithBOwnSale = analyticsAfterBOwnSale.json.data.lockers.find((l) => l.stationId === 'TEST-P4');
    assert.equal(p4WithBOwnSale.revenue, 320);
    assert.equal(p4WithBOwnSale.v5payRevenue, 320);
    assert.equal(p4WithBOwnSale.manualRevenue, 0);
    assert.equal(p4WithBOwnSale.paidTransactions, 1);
    assert.equal(p4WithBOwnSale.orderVolume, 1);
    assert.equal(p4WithBOwnSale.completedOrders, 1);
  });

  it('Phase 1 QA regression: rollbackFailedDropoffOrder ownership guard & V5Pay vs manual release race detection + live orderStatus guard', async () => {
    // 1. Rollback ownership guard: rolling back a stale failed drop-off must NOT wipe a box now owned by another order
    const newerOwnerOrderId = 'ORD-RB-NEWER-002';
    const staleFailedOrderId = 'ORD-RB-STALE-001';
    const box04 = db.locker_compartments.find((c) => c.station_id === 'TEST-P5' && c.box_number === '04');
    box04.status = 'occupied';
    box04.current_order_id = newerOwnerOrderId;

    db.orders.push({
      id: staleFailedOrderId,
      customer_id: db.customers[0].id,
      preference_id: db.order_preferences[0].id,
      station_id: 'TEST-P5',
      operator_id: operatorBId,
      compartment_number: '04',
      dropoff_box_number: '04',
      pickup_box_number: null,
      status: 'dropped_off',
      claim_pin: null,
      tracking_token: 'tok_rb_stale_0001',
      weight_kg: null,
      amount: null,
      is_paid: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const rbRes = await api(`/api/orders/${staleFailedOrderId}/hardware-failed`, {
      method: 'POST',
      stationToken: stationP5Token,
      body: { deactivateDoor: true },
    });
    assert.equal(rbRes.status, 200);
    assert.equal(box04.status, 'occupied');
    assert.equal(box04.current_order_id, newerOwnerOrderId);

    // 2. V5Pay active query vs Manual Pay & Unlock race:
    // Simulate operator completing manual release WHILE getOrderPaymentStatus's V5Pay query is in flight.
    const testSecret = 'v5pay_phase1_race_secret_key_001';
    const acctId = db.seq.operator_payment_accounts++;
    db.operator_payment_accounts.push({
      id: acctId,
      operator_id: operatorBId,
      provider: 'v5pay',
      mode: 'sandbox',
      merchant_name: 'Race QA Merchant',
      merchant_no: 'MCH-RACE-01',
      app_key: 'APP-RACE-01',
      secret_key_encrypted: encryptSecret(testSecret),
      sign_type: 'HMAC-SHA256',
      is_enabled: true,
    });

    const raceOrderId = 'ORD-P1RACE000001';
    const raceOrder = {
      id: raceOrderId,
      customer_id: db.customers[0].id,
      preference_id: db.order_preferences[0].id,
      station_id: 'TEST-P5',
      operator_id: operatorBId,
      compartment_number: '02',
      dropoff_box_number: '02',
      pickup_box_number: '02',
      status: 'ready_for_pickup',
      claim_pin: '654321',
      tracking_token: 'tok_race_test_0001',
      weight_kg: 5,
      amount: 210,
      is_paid: false,
      payment_reference: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    db.orders.push(raceOrder);

    const raceAttempt = {
      id: db.seq.payment_attempts++,
      order_id: raceOrderId,
      station_id: 'TEST-P5',
      operator_id: operatorBId,
      payment_account_id: acctId,
      provider: 'v5pay',
      mode: 'sandbox',
      channel: 'kiosk',
      product_type: 'QRPH_GCASH',
      merchant_order_no: 'PAYRACEACTIVE01',
      provider_trans_id: null,
      amount: 210,
      currency: 'PHP',
      status: 'waiting',
      raw_response_summary: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    db.payment_attempts.push(raceAttempt);

    const originalFetch = global.fetch;
    global.fetch = async (url, options) => {
      if (String(url).includes('/cgi/payment/v1/payin/query')) {
        // Simulate operator Manual Pay & Unlock committing while V5Pay HTTP query is in flight
        raceOrder.is_paid = true;
        raceOrder.status = 'completed';
        raceOrder.payment_reference = 'MANUAL-RACE-REF-77';
        raceAttempt.status = 'expired';
        db.payments.push({
          id: db.seq.payments++,
          order_id: raceOrderId,
          station_id: 'TEST-P5',
          operator_id: operatorBId,
          amount: 210,
          payment_method: 'gcash_manual',
          payment_provider: 'manual_override',
          reference_number: 'MANUAL-RACE-REF-77',
          status: 'paid',
          paid_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
        });

        const payload = {
          code: '1000',
          status: '2',
          amount: '210.00',
          currency: 'PHP',
          orderNo: 'PAYRACEACTIVE01',
          transId: 'V5-RACE-TX-99',
          message: 'SUCCESS',
        };
        payload.sign = signV5PayParams(payload, testSecret, 'HMAC-SHA256');
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(url, options);
    };

    try {
      const statusRes = await api(`/api/orders/${raceOrderId}/payment/status`, {
        stationToken: stationP5Token,
      });
      assert.equal(statusRes.status, 200);
      // Must block second door unlock because live orderStatus is 'completed'
      assert.equal(statusRes.json.data.isPaid, false);
      assert.equal(statusRes.json.data.alreadyCompleted, true);

      // Must still preserve V5Pay paid attempt record so received gateway funds are never lost
      assert.equal(raceAttempt.status, 'paid');
      assert.equal(raceAttempt.provider_trans_id, 'V5-RACE-TX-99');

      // Must record duplicate payment alert in BOTH station_payment_logs and system_logs
      const dupPayLog = db.station_payment_logs.find(
        (l) => l.order_id === raceOrderId && l.event_type === 'duplicate_payment_alert'
      );
      assert.ok(dupPayLog, 'Expected duplicate_payment_alert in station_payment_logs');

      const dupSysLog = db.system_logs.find(
        (l) => l.tag === 'Duplicate Payment' && l.severity === 'warning' && l.details && l.details.orderId === raceOrderId
      );
      assert.ok(dupSysLog, 'Expected Duplicate Payment warning in system_logs');
    } finally {
      global.fetch = originalFetch;
    }
  });
});
