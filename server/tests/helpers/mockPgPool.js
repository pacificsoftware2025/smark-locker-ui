// ==============================================================================
// ISOLATED IN-MEMORY POSTGRESQL MOCK POOL FOR AUTOMATED WORKFLOW TESTING
// Replaces `pool.query` and `pool.connect` inside Node tests so the REAL Express
// app, middleware, controllers, and services run end-to-end without EVER touching
// the live Render PostgreSQL database.
// ==============================================================================

export function createMockDbState() {
  return {
    seq: {
      super_admins: 1,
      operators: 1,
      riders: 1,
      locker_compartments: 1,
      locker_remote_commands: 1,
      customers: 1,
      order_preferences: 1,
      order_addons: 1,
      order_face_scans: 1,
      payments: 1,
      operator_services: 1,
      operator_addons: 1,
      admin_audit_logs: 1,
      system_logs: 1,
      payment_attempts: 1,
      operator_payment_accounts: 1,
    },
    super_admins: [],
    operators: [],
    riders: [],
    locker_stations: [],
    locker_compartments: [],
    locker_remote_commands: [],
    customers: [],
    order_preferences: [],
    orders: [],
    order_addons: [],
    order_face_scans: [],
    payments: [],
    payment_attempts: [],
    operator_payment_accounts: [],
    operator_services: [],
    operator_addons: [],
    operator_feature_settings: [],
    station_payment_gateways: [],
    station_payment_logs: [],
    operator_sms_gateways: [],
    sms_logs: [],
    admin_audit_logs: [],
    platform_settings: [],
    system_logs: [],
    station_media_ads: [],
  };
}

function nowIso() {
  return new Date().toISOString();
}

function normSql(sql) {
  return String(sql || '').replace(/\s+/g, ' ').trim();
}

export function installMockPgPool(pool) {
  const db = createMockDbState();

  async function executeQuery(rawSql, params = []) {
    const sql = normSql(rawSql);
    const upper = sql.toUpperCase();

    // Transaction control & DDL statements are no-ops in memory
    if (
      upper === 'BEGIN' ||
      upper === 'COMMIT' ||
      upper === 'ROLLBACK' ||
      upper.startsWith('CREATE TABLE') ||
      upper.startsWith('CREATE INDEX') ||
      upper.startsWith('CREATE UNIQUE INDEX') ||
      upper.startsWith('DROP INDEX') ||
      upper.startsWith('ALTER TABLE')
    ) {
      return { rows: [], rowCount: 0 };
    }

    // ------------------------------------------------------------------
    // OPERATOR LOCKER ANALYTICS (GET /api/orders/analytics/lockers)
    // Placed before generic table matchers because this CTE joins stations,
    // compartments, payments, and orders in a single query.
    // ------------------------------------------------------------------
    if (upper.startsWith('WITH OPERATOR_STATIONS AS (')) {
      const opId = Number(params[0]);
      const monthParam = params.length > 1 && params[1] ? String(params[1]) : null;
      const nowDate = new Date();
      const todayKey = nowDate.toISOString().slice(0, 10);
      const currentMonthKey = nowDate.toISOString().slice(0, 7);

      const matchesDateRange = (isoVal) => {
        if (!isoVal) return false;
        const d = new Date(isoVal);
        if (Number.isNaN(d.getTime())) return false;
        const dayKey = d.toISOString().slice(0, 10);
        const monthKey = d.toISOString().slice(0, 7);
        if (upper.includes("::DATE = (NOW() AT TIME ZONE 'ASIA/MANILA')::DATE")) {
          return dayKey === todayKey;
        }
        if (upper.includes('::DATE - 6')) {
          return Date.now() - d.getTime() <= 7 * 86_400_000;
        }
        if (upper.includes('::DATE - 29')) {
          return Date.now() - d.getTime() <= 30 * 86_400_000;
        }
        if (upper.includes('::DATE - 89')) {
          return Date.now() - d.getTime() <= 90 * 86_400_000;
        }
        if (upper.includes("TO_CHAR(P.PAID_AT AT TIME ZONE 'ASIA/MANILA', 'YYYY-MM') = COALESCE($2")) {
          return monthKey === (monthParam || currentMonthKey);
        }
        return true;
      };

      const operatorStations = db.locker_stations.filter(
        (s) => Number(s.operator_id) === opId && s.binding_status === 'BOUND_ACTIVE'
      );

      const rows = operatorStations.map((os) => {
        const stationKey = os.id.toUpperCase();
        const comps = db.locker_compartments.filter((c) => c.station_id.toUpperCase() === stationKey);

        // Enforce strict operator ownership on payments (COALESCE(p.operator_id, o.operator_id, os.operator_id) = $1)
        const scopedPaidPayments = db.payments.filter((p) => {
          if (p.station_id.toUpperCase() !== stationKey || p.status !== 'paid') return false;
          const linkedOrder = db.orders.find((o) => o.id === p.order_id);
          const ownerId =
            p.operator_id !== null && p.operator_id !== undefined
              ? Number(p.operator_id)
              : linkedOrder && linkedOrder.operator_id !== null && linkedOrder.operator_id !== undefined
                ? Number(linkedOrder.operator_id)
                : Number(os.operator_id);
          return ownerId === opId;
        });

        const periodPayments = scopedPaidPayments.filter((p) => matchesDateRange(p.paid_at));
        const revenue = periodPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
        const v5payRevenue = periodPayments
          .filter((p) => (p.payment_provider || 'v5pay') !== 'manual_override')
          .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
        const manualRevenue = periodPayments
          .filter((p) => p.payment_provider === 'manual_override')
          .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
        const lastPaymentAt =
          periodPayments.length > 0
            ? periodPayments
                .map((p) => p.paid_at)
                .filter(Boolean)
                .sort()
                .slice(-1)[0] || null
            : null;

        const todayRevenue = scopedPaidPayments
          .filter((p) => p.paid_at && String(p.paid_at).slice(0, 10) === todayKey)
          .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
        const monthRevenue = scopedPaidPayments
          .filter((p) => p.paid_at && String(p.paid_at).slice(0, 7) === currentMonthKey)
          .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

        // Enforce strict operator ownership on orders (COALESCE(o.operator_id, os.operator_id) = $1)
        const scopedOrders = db.orders.filter((o) => {
          if (o.station_id.toUpperCase() !== stationKey) return false;
          const ownerId =
            o.operator_id !== null && o.operator_id !== undefined
              ? Number(o.operator_id)
              : Number(os.operator_id);
          return ownerId === opId && matchesDateRange(o.created_at);
        });

        return {
          station_id: os.id,
          station_name: os.name,
          address: os.address,
          status: os.status,
          total_compartments: comps.length || Number(os.total_compartments) || 0,
          occupied_compartments: comps.filter((c) => c.status === 'occupied').length,
          available_compartments: comps.filter((c) => c.status === 'available').length,
          maintenance_compartments: comps.filter((c) => c.status === 'maintenance').length,
          revenue,
          v5pay_revenue: v5payRevenue,
          manual_revenue: manualRevenue,
          paid_transactions: periodPayments.length,
          last_payment_at: lastPaymentAt,
          today_revenue: todayRevenue,
          month_revenue: monthRevenue,
          order_volume: scopedOrders.filter((o) => o.status !== 'cancelled').length,
          completed_orders: scopedOrders.filter((o) => o.status === 'completed').length,
        };
      });

      rows.sort((a, b) => {
        if (b.revenue !== a.revenue) return b.revenue - a.revenue;
        if (b.paid_transactions !== a.paid_transactions) return b.paid_transactions - a.paid_transactions;
        if (b.order_volume !== a.order_volume) return b.order_volume - a.order_volume;
        return String(a.station_name || '').localeCompare(String(b.station_name || ''));
      });

      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('SELECT DISTINCT MONTH_KEY FROM (')) {
      const opId = Number(params[0]);
      const monthSet = new Set([new Date().toISOString().slice(0, 7)]);
      const boundStationKeys = new Set(
        db.locker_stations
          .filter((s) => Number(s.operator_id) === opId && s.binding_status === 'BOUND_ACTIVE')
          .map((s) => s.id.toUpperCase())
      );

      for (const p of db.payments) {
        if (p.status !== 'paid' || !boundStationKeys.has(p.station_id.toUpperCase())) continue;
        const linkedOrder = db.orders.find((o) => o.id === p.order_id);
        const ownerId =
          p.operator_id !== null && p.operator_id !== undefined
            ? Number(p.operator_id)
            : linkedOrder && linkedOrder.operator_id !== null && linkedOrder.operator_id !== undefined
              ? Number(linkedOrder.operator_id)
              : opId;
        if (ownerId === opId && p.paid_at) {
          monthSet.add(String(p.paid_at).slice(0, 7));
        }
      }
      for (const o of db.orders) {
        if (!boundStationKeys.has(o.station_id.toUpperCase())) continue;
        const ownerId =
          o.operator_id !== null && o.operator_id !== undefined ? Number(o.operator_id) : opId;
        if (ownerId === opId && o.created_at) {
          monthSet.add(String(o.created_at).slice(0, 7));
        }
      }

      const sortedMonths = Array.from(monthSet).sort().reverse();
      return {
        rows: sortedMonths.map((m) => ({ month_key: m })),
        rowCount: sortedMonths.length,
      };
    }

    // ------------------------------------------------------------------
    // SYSTEM LOGS & HEARTBEAT
    // ------------------------------------------------------------------
    if (upper.startsWith('INSERT INTO SYSTEM_LOGS')) {
      const row = {
        id: db.seq.system_logs++,
        category: params[0],
        source_id: params[1],
        tag: params[2],
        severity: params[3],
        message: params[4],
        details: typeof params[5] === 'string' ? JSON.parse(params[5]) : params[5],
        created_at: nowIso(),
      };
      db.system_logs.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.includes('FROM SYSTEM_LOGS')) {
      const filterSystemLogs = () => {
        let filtered = db.system_logs.slice();
        let pIdx = 0;
        if (upper.includes('CATEGORY = $')) {
          const cat = params[pIdx++];
          filtered = filtered.filter((l) => l.category === cat);
        }
        if (upper.includes('LOWER(TAG) = LOWER($')) {
          const tagVal = String(params[pIdx++] || '').toLowerCase();
          filtered = filtered.filter((l) => String(l.tag || '').toLowerCase() === tagVal);
        }
        if (upper.includes('LOWER(SOURCE_ID) LIKE $')) {
          const needle = String(params[pIdx++] || '').replace(/%/g, '').toLowerCase();
          filtered = filtered.filter((l) => {
            const haystack = `${l.source_id || ''} ${l.message || ''} ${l.tag || ''}`.toLowerCase();
            return haystack.includes(needle);
          });
        }
        return { filtered, nextIdx: pIdx };
      };

      if (upper.includes('SELECT COUNT(*) AS TOTAL')) {
        const { filtered } = filterSystemLogs();
        return { rows: [{ total: String(filtered.length) }], rowCount: 1 };
      }

      if (upper.includes('SELECT DISTINCT TAG')) {
        let rows = db.system_logs.slice();
        if (upper.includes('WHERE CATEGORY = $1')) {
          rows = rows.filter((l) => l.category === params[0]);
        }
        const unique = Array.from(new Set(rows.map((r) => r.tag).filter(Boolean))).sort();
        return { rows: unique.map((t) => ({ tag: t })), rowCount: unique.length };
      }

      const { filtered, nextIdx } = filterSystemLogs();
      const sorted = filtered.slice().sort((a, b) => b.id - a.id);
      const limitVal = Number(params[nextIdx] || 25);
      const offsetVal = Number(params[nextIdx + 1] || 0);
      const sliced = sorted.slice(offsetVal, offsetVal + limitVal);
      return { rows: sliced, rowCount: sliced.length };
    }
    if (upper.includes('SET LAST_HEARTBEAT_AT = CURRENT_TIMESTAMP')) {
      const id = String(params[0] || '').toUpperCase();
      const st = db.locker_stations.find((s) => s.id.toUpperCase() === id);
      if (st) {
        st.last_heartbeat_at = nowIso();
        st.updated_at = nowIso();
        return { rows: [{ id: st.id, name: st.name, binding_status: st.binding_status, status: st.status, prev_status: st.status }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (upper.startsWith('UPDATE LOCKER_STATIONS SET STATUS = \'OFFLINE\'')) {
      return { rows: [], rowCount: 0 };
    }

    // ------------------------------------------------------------------
    // SUPER ADMINS
    // ------------------------------------------------------------------
    if (upper.startsWith('SELECT COUNT(*) FROM SUPER_ADMINS')) {
      return { rows: [{ count: String(db.super_admins.length) }], rowCount: 1 };
    }
    if (upper.startsWith('SELECT ID FROM SUPER_ADMINS WHERE LOWER(EMAIL) = $1')) {
      const email = String(params[0] || '').toLowerCase();
      const rows = db.super_admins.filter((a) => a.email.toLowerCase() === email).map((a) => ({ id: a.id }));
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('INSERT INTO SUPER_ADMINS')) {
      const row = {
        id: db.seq.super_admins++,
        name: params[0],
        email: params[1],
        password_hash: params[2],
        status: 'active',
        token_version: 1,
        last_login_at: null,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      db.super_admins.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.includes('FROM SUPER_ADMINS') && upper.includes('WHERE LOWER(EMAIL) = $1')) {
      const email = String(params[0] || '').toLowerCase();
      const rows = db.super_admins.filter((a) => a.email.toLowerCase() === email);
      return { rows, rowCount: rows.length };
    }
    if (upper.includes('FROM SUPER_ADMINS') && upper.includes('WHERE ID = $1')) {
      const id = Number(params[0]);
      const rows = db.super_admins.filter((a) => a.id === id);
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('UPDATE SUPER_ADMINS SET TOKEN_VERSION')) {
      const id = Number(params[0]);
      const row = db.super_admins.find((a) => a.id === id);
      if (row) {
        row.token_version = (row.token_version || 1) + 1;
        row.updated_at = nowIso();
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE SUPER_ADMINS SET LAST_LOGIN_AT')) {
      const id = Number(params[1]);
      const row = db.super_admins.find((a) => a.id === id);
      if (row) {
        row.last_login_at = params[0];
        row.updated_at = params[0];
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }

    // ------------------------------------------------------------------
    // OPERATORS
    // ------------------------------------------------------------------
    if (upper.startsWith('UPDATE OPERATORS SET STATUS = \'SUSPENDED\'')) {
      const targetId = params.length > 0 ? Number(params[0]) : null;
      const now = Date.now();
      const updated = [];
      for (const op of db.operators) {
        if (targetId && op.id !== targetId) continue;
        if (op.status === 'active' && op.valid_until && new Date(op.valid_until).getTime() <= now) {
          op.status = 'suspended';
          op.updated_at = nowIso();
          updated.push({ id: op.id });
        }
      }
      return { rows: updated, rowCount: updated.length };
    }
    if (upper.startsWith('SELECT ID FROM OPERATORS WHERE LOWER(EMAIL) = $1')) {
      const email = String(params[0] || '').toLowerCase();
      const excludeId = upper.includes('AND ID <> $2') ? Number(params[1]) : null;
      const rows = db.operators
        .filter((o) => o.email.toLowerCase() === email && (excludeId === null || o.id !== excludeId))
        .map((o) => ({ id: o.id }));
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('SELECT ID FROM OPERATORS WHERE LOWER(USERNAME) = $1')) {
      const username = String(params[0] || '').toLowerCase();
      const rows = db.operators.filter((o) => (o.username || '').toLowerCase() === username).map((o) => ({ id: o.id }));
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('INSERT INTO OPERATORS')) {
      const hasUsername = upper.includes('USERNAME');
      const hasValidUntil = upper.includes('VALID_UNTIL');
      let row;
      if (hasUsername) {
        row = {
          id: db.seq.operators++,
          name: params[0],
          username: params[1],
          email: params[2],
          phone: params[3],
          hotline_number: null,
          support_hours: null,
          business_address: null,
          password_hash: params[4],
          status: 'active',
          token_version: 1,
          valid_until: hasValidUntil ? params[5] || null : null,
          last_login_at: null,
          created_at: nowIso(),
          updated_at: nowIso(),
        };
      } else {
        row = {
          id: db.seq.operators++,
          name: params[0],
          username: null,
          email: params[1],
          phone: params[2],
          password_hash: params[3],
          status: 'active',
          token_version: 1,
          valid_until: hasValidUntil ? params[4] || null : null,
          last_login_at: null,
          created_at: nowIso(),
          updated_at: nowIso(),
        };
      }
      db.operators.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.includes('FROM OPERATORS') && upper.includes('WHERE LOWER(EMAIL) = $1')) {
      const email = String(params[0] || '').toLowerCase();
      const rows = db.operators.filter((o) => o.email.toLowerCase() === email);
      return { rows, rowCount: rows.length };
    }
    if (upper.includes('FROM OPERATORS') && upper.includes('WHERE LOWER(USERNAME) = $1')) {
      const username = String(params[0] || '').toLowerCase();
      const rows = db.operators.filter((o) => (o.username || '').toLowerCase() === username);
      return { rows, rowCount: rows.length };
    }
    if (upper.includes('FROM OPERATORS') && upper.includes('WHERE ID = $1')) {
      const id = Number(params[0]);
      const rows = db.operators.filter((o) => o.id === id);
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('UPDATE OPERATORS SET NAME = $1')) {
      const id = Number(params[6]);
      const row = db.operators.find((o) => o.id === id);
      if (row) {
        row.name = params[0];
        row.email = params[1];
        row.phone = params[2];
        row.hotline_number = params[3];
        row.support_hours = params[4];
        row.business_address = params[5];
        row.updated_at = nowIso();
      }
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE OPERATORS SET STATUS = $1')) {
      const status = params[0];
      const id = Number(params[1]);
      const row = db.operators.find((o) => o.id === id);
      if (row) {
        row.status = status;
        row.updated_at = nowIso();
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE OPERATORS SET VALID_UNTIL')) {
      const validUntil = params[0];
      const id = Number(params[params.length - 1]);
      const row = db.operators.find((o) => o.id === id);
      if (row) {
        row.valid_until = validUntil;
        if (upper.includes("STATUS = 'ACTIVE'") && validUntil && new Date(validUntil).getTime() > Date.now()) {
          row.status = 'active';
        }
        if (upper.includes('STATUS = $2')) {
          row.status = params[1];
        }
        row.updated_at = nowIso();
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE OPERATORS SET TOKEN_VERSION')) {
      const id = Number(params[0]);
      const row = db.operators.find((o) => o.id === id);
      if (row) {
        row.token_version = (row.token_version || 1) + 1;
        row.updated_at = nowIso();
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE OPERATORS SET LAST_LOGIN_AT')) {
      const id = Number(params[1]);
      const row = db.operators.find((o) => o.id === id);
      if (row) row.last_login_at = params[0];
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE OPERATORS SET PASSWORD_HASH')) {
      const id = Number(params[1]);
      const row = db.operators.find((o) => o.id === id);
      if (row) row.password_hash = params[0];
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (upper.startsWith('SELECT COUNT(*)::INT AS TOTAL_OPERATORS')) {
      const total = db.operators.length;
      const active = db.operators.filter((o) => o.status === 'active').length;
      return {
        rows: [{ total_operators: total, active_operators: active, suspended_operators: total - active }],
        rowCount: 1,
      };
    }
    if (upper.startsWith('SELECT ID, NAME, EMAIL, PHONE, STATUS') && upper.includes('FROM OPERATORS')) {
      return { rows: [...db.operators], rowCount: db.operators.length };
    }

    // ------------------------------------------------------------------
    // RIDERS
    // ------------------------------------------------------------------
    if (upper.startsWith('SELECT ID FROM RIDERS WHERE LOWER(EMAIL) = $1')) {
      const email = String(params[0] || '').toLowerCase();
      const rows = db.riders.filter((r) => r.email.toLowerCase() === email).map((r) => ({ id: r.id }));
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('INSERT INTO RIDERS')) {
      const row = {
        id: db.seq.riders++,
        name: params[0],
        email: params[1],
        phone: params[2],
        password_hash: params[3],
        vehicle_plate: params[4],
        assigned_route: params[5],
        operator_id: params[6] !== undefined ? params[6] : null,
        status: 'active',
        token_version: 1,
        last_login_at: null,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      db.riders.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.includes('FROM RIDERS') && upper.includes('WHERE LOWER(EMAIL) = $1')) {
      const email = String(params[0] || '').toLowerCase();
      const rows = db.riders.filter((r) => r.email.toLowerCase() === email);
      return { rows, rowCount: rows.length };
    }
    if (upper.includes('FROM RIDERS') && upper.includes('WHERE ID = $1')) {
      const id = Number(params[0]);
      const rows = db.riders.filter((r) => r.id === id);
      return { rows, rowCount: rows.length };
    }
    if (upper.includes('FROM RIDERS') && upper.includes('WHERE OPERATOR_ID = $1')) {
      const opId = Number(params[0]);
      const rows = db.riders.filter((r) => Number(r.operator_id) === opId);
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('SELECT') && upper.includes('FROM RIDERS')) {
      return { rows: [...db.riders], rowCount: db.riders.length };
    }
    if (upper.startsWith('UPDATE RIDERS SET TOKEN_VERSION')) {
      const id = Number(params[0]);
      const row = db.riders.find((r) => r.id === id);
      if (row) {
        row.token_version = (row.token_version || 1) + 1;
        row.updated_at = nowIso();
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE RIDERS SET LAST_LOGIN_AT')) {
      const id = Number(params[1]);
      const row = db.riders.find((r) => r.id === id);
      if (row) row.last_login_at = params[0];
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE RIDERS SET PASSWORD_HASH')) {
      const id = Number(params[1]);
      const opId = params[2] !== undefined ? Number(params[2]) : null;
      const row = db.riders.find((r) => r.id === id && (opId === null || Number(r.operator_id) === opId));
      if (row) {
        row.password_hash = params[0];
        row.token_version = (row.token_version || 1) + 1;
        row.updated_at = nowIso();
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (upper.startsWith('DELETE FROM RIDERS WHERE ID = $1')) {
      const id = Number(params[0]);
      const opId = params[1] !== undefined ? Number(params[1]) : null;
      const idx = db.riders.findIndex((r) => r.id === id && (opId === null || Number(r.operator_id) === opId));
      if (idx >= 0) {
        const [removed] = db.riders.splice(idx, 1);
        return { rows: [removed], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }

    // ------------------------------------------------------------------
    // LOCKER STATIONS
    // ------------------------------------------------------------------
    if (upper.startsWith('INSERT INTO LOCKER_STATIONS')) {
      const id = String(params[0]).toUpperCase();
      let st = db.locker_stations.find((s) => s.id.toUpperCase() === id);
      const isPairReq = upper.includes("'PENDING_CONFIRMATION'");
      if (isPairReq) {
        if (!st) {
          st = {
            id,
            name: params[1],
            address: params[2],
            total_compartments: Number(params[3]),
            status: 'online',
            binding_status: 'PENDING_CONFIRMATION',
            pairing_code: params[4],
            device_token_hash: null,
            operator_id: params[5] ? Number(params[5]) : null,
            pairing_requested_at: nowIso(),
            created_at: nowIso(),
            updated_at: nowIso(),
          };
          db.locker_stations.push(st);
        } else {
          st.name = params[1];
          st.address = params[2];
          st.total_compartments = Number(params[3]) || st.total_compartments;
          st.binding_status = 'PENDING_CONFIRMATION';
          st.pairing_code = params[4];
          st.operator_id = params[5] ? Number(params[5]) : st.operator_id;
          st.pairing_requested_at = nowIso();
          st.updated_at = nowIso();
        }
      } else {
        if (!st) {
          st = {
            id,
            name: params[1],
            address: params[2],
            total_compartments: Number(params[3]),
            status: 'online',
            binding_status: 'UNBOUND',
            pairing_code: null,
            device_token_hash: null,
            operator_id: null,
            pairing_requested_at: null,
            created_at: nowIso(),
            updated_at: nowIso(),
          };
          db.locker_stations.push(st);
        } else {
          st.name = params[1];
          st.address = params[2];
          st.total_compartments = Number(params[3]);
          st.status = 'online';
          if (st.binding_status === 'UNREGISTERED') st.binding_status = 'UNBOUND';
          st.updated_at = nowIso();
        }
      }
      return { rows: [{ ...st }], rowCount: 1 };
    }
    if (upper.startsWith('UPDATE LOCKER_STATIONS SET BINDING_STATUS = \'BOUND_ACTIVE\'')) {
      const id = String(params[0]).toUpperCase();
      const expectedCode = params[1];
      const tokenHash = params[2];
      const st = db.locker_stations.find((s) => {
        if (s.id.toUpperCase() !== id) return false;
        if (s.binding_status !== 'PENDING_CONFIRMATION') return false;
        if (expectedCode !== undefined && s.pairing_code !== expectedCode) return false;
        if (!s.pairing_requested_at) return false;
        return Date.now() - new Date(s.pairing_requested_at).getTime() <= 60000;
      });
      if (st) {
        st.binding_status = 'BOUND_ACTIVE';
        st.pairing_code = null;
        if (tokenHash !== undefined) {
          st.device_token_hash = tokenHash;
        }
        st.status = 'online';
        st.updated_at = nowIso();
        const { device_token_hash, ...safeStation } = st;
        return { rows: [safeStation], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (upper.includes("BINDING_STATUS = 'UNBOUND'") && upper.includes('OPERATOR_ID = NULL')) {
      const id = String(params[0]).toUpperCase();
      const st = db.locker_stations.find((s) => s.id.toUpperCase() === id);
      if (st) {
        st.binding_status = 'UNBOUND';
        st.operator_id = null;
        st.pairing_code = null;
        st.pairing_requested_at = null;
        st.device_token_hash = null;
        st.updated_at = nowIso();
        const { device_token_hash, ...safeStation } = st;
        return { rows: [safeStation], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (upper.startsWith('UPDATE LOCKER_STATIONS SET BINDING_STATUS = \'UNREGISTERED\'')) {
      const id = String(params[0]).toUpperCase();
      const st = db.locker_stations.find((s) => s.id.toUpperCase() === id);
      if (st) {
        st.binding_status = 'UNREGISTERED';
        st.operator_id = null;
        st.pairing_code = null;
        st.pairing_requested_at = null;
        st.status = 'offline';
        st.updated_at = nowIso();
      }
      return { rows: st ? [{ ...st }] : [], rowCount: st ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE LOCKER_STATIONS SET BINDING_STATUS = \'EXPIRED\'')) {
      const id = String(params[0]).toUpperCase();
      const st = db.locker_stations.find((s) => s.id.toUpperCase() === id && s.binding_status === 'PENDING_CONFIRMATION');
      if (st) {
        st.binding_status = 'EXPIRED';
        st.pairing_code = null;
        st.updated_at = nowIso();
      }
      return { rows: st ? [{ ...st }] : [], rowCount: st ? 1 : 0 };
    }
    if (upper.startsWith('SELECT COUNT(*)::INT AS TOTAL_STATIONS')) {
      return {
        rows: [
          {
            total_stations: db.locker_stations.length,
            bound_stations: db.locker_stations.filter((s) => s.binding_status === 'BOUND_ACTIVE').length,
            online_stations: db.locker_stations.filter((s) => s.binding_status === 'BOUND_ACTIVE' && s.status === 'online').length,
            pending_stations: db.locker_stations.filter((s) => s.binding_status === 'PENDING_CONFIRMATION').length,
          },
        ],
        rowCount: 1,
      };
    }
    if (upper.includes('FROM LOCKER_STATIONS') && upper.includes('DEVICE_TOKEN_HASH = $1')) {
      const tokenHash = String(params[0] || '');
      const rows = db.locker_stations.filter(
        (s) => s.device_token_hash === tokenHash && s.binding_status === 'BOUND_ACTIVE'
      );
      return { rows: rows.map((s) => ({ ...s })), rowCount: rows.length };
    }
    if (upper.includes('FROM LOCKER_STATIONS S') && upper.includes('OPERATOR_PAYMENT_ACCOUNTS OPA')) {
      const id = String(params[0] || '').toUpperCase();
      const st = db.locker_stations.find((s) => s.id.toUpperCase() === id);
      if (!st) return { rows: [], rowCount: 0 };
      const opa = db.operator_payment_accounts.find((a) => a.id === st.payment_account_id);
      return {
        rows: [
          {
            station_id: st.id,
            station_operator_id: st.operator_id || null,
            epayment_enabled: Boolean(st.epayment_enabled),
            account_id: opa ? opa.id : null,
            account_operator_id: opa ? opa.operator_id : null,
            provider: opa ? opa.provider : null,
            mode: opa ? opa.mode : null,
            merchant_name: opa ? opa.merchant_name : null,
            merchant_no: opa ? opa.merchant_no : null,
            app_key: opa ? opa.app_key : null,
            secret_key_encrypted: opa ? opa.secret_key_encrypted : null,
            sign_type: opa ? opa.sign_type : null,
            account_enabled: opa ? opa.is_enabled : null,
          },
        ],
        rowCount: 1,
      };
    }
    if (upper.includes('FROM LOCKER_STATIONS') && upper.includes("WHERE S.BINDING_STATUS = 'BOUND_ACTIVE'")) {
      const opFilter = params.length > 0 ? Number(params[0]) : null;
      const rows = db.locker_stations
        .filter((s) => s.binding_status === 'BOUND_ACTIVE' && (opFilter === null || Number(s.operator_id) === opFilter))
        .map((s) => {
          const op = db.operators.find((o) => o.id === Number(s.operator_id));
          return { ...s, operator_name: op ? op.name : 'Operator' };
        });
      return { rows, rowCount: rows.length };
    }
    if (upper.includes('FROM LOCKER_STATIONS') && (upper.includes('WHERE ID = $1') || upper.includes('WHERE S.ID = $1') || upper.includes('WHERE UPPER(ID) = $1') || upper.includes('WHERE UPPER(ID) = UPPER($1)') || upper.includes('WHERE UPPER(S.ID) = UPPER($1)'))) {
      const id = String(params[0]).toUpperCase();
      const rows = db.locker_stations
        .filter((s) => s.id.toUpperCase() === id)
        .map((s) => {
          const op = db.operators.find((o) => o.id === Number(s.operator_id));
          return {
            ...s,
            operator_name: op ? op.name : 'Operator',
            operator_email: op ? op.email : null,
            operator_phone: op ? op.phone : null,
            operator_hotline: op ? op.hotline_number || null : null,
            operator_support_hours: op ? op.support_hours || null : null,
            operator_business_address: op ? op.business_address || null : null,
            operator_status: op ? op.status : null,
            operator_valid_until: op ? op.valid_until : null,
          };
        });
      return { rows, rowCount: rows.length };
    }

    // ------------------------------------------------------------------
    // LOCKER COMPARTMENTS
    // ------------------------------------------------------------------
    if (upper.startsWith('INSERT INTO LOCKER_COMPARTMENTS')) {
      const stationId = String(params[0]).toUpperCase();
      const boxNum = String(params[1]);
      const size = String(params[2]).toLowerCase();
      let comp = db.locker_compartments.find((c) => c.station_id.toUpperCase() === stationId && c.box_number === boxNum);
      if (!comp) {
        comp = {
          id: db.seq.locker_compartments++,
          station_id: stationId,
          box_number: boxNum,
          size,
          status: 'available',
          current_order_id: null,
          is_door_open: false,
          door_sensor_updated_at: null,
          updated_at: nowIso(),
        };
        db.locker_compartments.push(comp);
      } else if (upper.includes('DO UPDATE SET')) {
        comp.size = size;
        comp.updated_at = nowIso();
      }
      return { rows: [{ ...comp }], rowCount: 1 };
    }
    if (upper.includes('SELECT BOX_NUMBER, SIZE FROM LOCKER_COMPARTMENTS')) {
      const stationId = String(params[0]).toUpperCase();
      const size = String(params[1]).toLowerCase();
      const rows = db.locker_compartments
        .filter((c) => c.station_id.toUpperCase() === stationId && c.size === size && c.status === 'available')
        .sort((a, b) => a.box_number.localeCompare(b.box_number))
        .slice(0, 1);
      return { rows, rowCount: rows.length };
    }
    if (upper.includes('SELECT SIZE, COUNT(*) AS TOTAL') && upper.includes('FROM LOCKER_COMPARTMENTS')) {
      const stationId = String(params[0]).toUpperCase();
      const bySize = {};
      for (const c of db.locker_compartments.filter((x) => x.station_id.toUpperCase() === stationId)) {
        if (!bySize[c.size]) bySize[c.size] = { size: c.size, total: 0, available: 0 };
        bySize[c.size].total += 1;
        if (c.status === 'available') bySize[c.size].available += 1;
      }
      const rows = Object.values(bySize);
      return { rows, rowCount: rows.length };
    }
    if (upper.includes('FROM LOCKER_COMPARTMENTS') && upper.includes("STATUS = 'OCCUPIED'")) {
      const stationId = String(params[0] || '').toUpperCase();
      const occupiedCount = db.locker_compartments.filter(
        (c) => c.station_id.toUpperCase() === stationId && c.status === 'occupied'
      ).length;
      return { rows: [{ occupied_count: String(occupiedCount) }], rowCount: 1 };
    }
    if (upper.startsWith('SELECT COUNT(*) FROM LOCKER_COMPARTMENTS WHERE STATION_ID = $1')) {
      const stationId = String(params[0]).toUpperCase();
      const count = db.locker_compartments.filter((c) => c.station_id.toUpperCase() === stationId).length;
      return { rows: [{ count: String(count) }], rowCount: 1 };
    }
    if (upper.startsWith('SELECT COUNT(*)::INT AS TOTAL_COMPARTMENTS')) {
      return {
        rows: [
          {
            total_compartments: db.locker_compartments.length,
            occupied_compartments: db.locker_compartments.filter((c) => c.status === 'occupied').length,
            available_compartments: db.locker_compartments.filter((c) => c.status === 'available').length,
            maintenance_compartments: db.locker_compartments.filter((c) => c.status === 'maintenance').length,
          },
        ],
        rowCount: 1,
      };
    }
    if (upper.startsWith('UPDATE LOCKER_COMPARTMENTS SET STATUS = \'OCCUPIED\'')) {
      const orderId = params[0];
      const stationId = String(params[1]).toUpperCase();
      const boxNum = String(params[2]);
      const comp = db.locker_compartments.find((c) => c.station_id.toUpperCase() === stationId && c.box_number === boxNum);
      if (comp) {
        comp.status = 'occupied';
        comp.current_order_id = orderId;
        comp.updated_at = nowIso();
      }
      return { rows: comp ? [{ ...comp }] : [], rowCount: comp ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE LOCKER_COMPARTMENTS AS C SET IS_DOOR_OPEN')) {
      const stationId = String(params[0] || '').toUpperCase();
      const boxNumbers = Array.isArray(params[1]) ? params[1] : [];
      const openFlags = Array.isArray(params[2]) ? params[2] : [];
      const updatedRows = [];
      const ts = nowIso();
      for (let i = 0; i < boxNumbers.length; i += 1) {
        const boxNum = String(boxNumbers[i]);
        const isOpen = Boolean(openFlags[i]);
        const comp = db.locker_compartments.find(
          (c) => c.station_id.toUpperCase() === stationId && c.box_number === boxNum
        );
        if (comp) {
          comp.is_door_open = isOpen;
          comp.door_sensor_updated_at = ts;
          comp.updated_at = ts;
          updatedRows.push({
            box_number: comp.box_number,
            is_door_open: comp.is_door_open,
            door_sensor_updated_at: comp.door_sensor_updated_at,
          });
        }
      }
      return { rows: updatedRows, rowCount: updatedRows.length };
    }
    if (upper.startsWith('UPDATE LOCKER_COMPARTMENTS SET STATUS = \'AVAILABLE\'')) {
      const stationId = String(params[0]).toUpperCase();
      const boxNum = String(params[1]);
      const hasOwnerGuard = upper.includes('AND CURRENT_ORDER_ID = $3');
      const expectedOrderId = hasOwnerGuard ? params[2] : null;
      const comp = db.locker_compartments.find((c) => {
        if (c.station_id.toUpperCase() !== stationId || c.box_number !== boxNum) {
          return false;
        }
        if (hasOwnerGuard && c.current_order_id !== expectedOrderId) {
          return false;
        }
        return true;
      });
      if (comp) {
        comp.status = 'available';
        comp.current_order_id = null;
        comp.updated_at = nowIso();
      }
      return { rows: comp ? [{ ...comp }] : [], rowCount: comp ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE LOCKER_COMPARTMENTS SET STATUS = $1')) {
      const nextStatus = params[0];
      const stationId = String(params[1]).toUpperCase();
      const boxNum = String(params[2]);
      const hasOwnerOrNullGuard = upper.includes('AND (CURRENT_ORDER_ID = $4 OR CURRENT_ORDER_ID IS NULL)');
      const expectedOrderId = hasOwnerOrNullGuard ? params[3] : null;
      const comp = db.locker_compartments.find((c) => {
        if (c.station_id.toUpperCase() !== stationId || c.box_number !== boxNum) {
          return false;
        }
        if (hasOwnerOrNullGuard && c.current_order_id !== expectedOrderId && c.current_order_id !== null) {
          return false;
        }
        return true;
      });
      if (comp) {
        comp.status = nextStatus;
        if (upper.includes('CURRENT_ORDER_ID = NULL')) comp.current_order_id = null;
        comp.updated_at = nowIso();
      }
      return { rows: comp ? [{ ...comp }] : [], rowCount: comp ? 1 : 0 };
    }
    if (upper.includes('FROM LOCKER_COMPARTMENTS') && (upper.includes('AND BOX_NUMBER = $2') || upper.includes('BOX_NUMBER = $2'))) {
      const stationId = String(params[0]).toUpperCase();
      const boxNum = String(params[1]);
      const rows = db.locker_compartments.filter((c) => c.station_id.toUpperCase() === stationId && c.box_number === boxNum);
      return { rows, rowCount: rows.length };
    }
    if (upper.includes('FROM LOCKER_COMPARTMENTS')) {
      const stationId = String(params[0]).toUpperCase();
      const rows = db.locker_compartments
        .filter((c) => c.station_id.toUpperCase() === stationId)
        .sort((a, b) => a.box_number.localeCompare(b.box_number))
        .map((c) => {
          const order = db.orders.find((o) => o.id === c.current_order_id);
          const cust = order ? db.customers.find((cu) => cu.id === order.customer_id) : null;
          const pref = order ? db.order_preferences.find((p) => p.id === order.preference_id) : null;
          return {
            ...c,
            customer_name: cust ? cust.name : null,
            customer_phone: cust ? cust.phone : null,
            service_tier: pref ? pref.service_tier : null,
            service_size: pref ? pref.service_size : null,
            dropped_time: order ? order.created_at : null,
          };
        });
      return { rows, rowCount: rows.length };
    }

    // ------------------------------------------------------------------
    // LOCKER REMOTE COMMANDS
    // ------------------------------------------------------------------
    if (upper.startsWith('INSERT INTO LOCKER_REMOTE_COMMANDS')) {
      const row = {
        id: db.seq.locker_remote_commands++,
        station_id: String(params[0]).toUpperCase(),
        box_number: String(params[1]),
        order_id: params[2] || null,
        status: 'PENDING',
        created_at: nowIso(),
      };
      db.locker_remote_commands.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (upper.startsWith('UPDATE LOCKER_REMOTE_COMMANDS SET STATUS = \'DISPATCHED\'')) {
      const stationId = String(params[0]).toUpperCase();
      const pending = db.locker_remote_commands.filter(
        (cmd) => cmd.station_id.toUpperCase() === stationId && cmd.status === 'PENDING'
      );
      for (const cmd of pending) cmd.status = 'DISPATCHED';
      return { rows: pending.map((c) => ({ ...c })), rowCount: pending.length };
    }

    // ------------------------------------------------------------------
    // CUSTOMERS & PREFERENCES & ORDER ADDONS & FACE SCANS
    // ------------------------------------------------------------------
    if (upper.startsWith('SELECT ID FROM CUSTOMERS WHERE PHONE = $1')) {
      const phone = params[0];
      const name = String(params[1] || '').trim().toLowerCase();
      const rows = db.customers
        .filter((c) => c.phone === phone && c.name.trim().toLowerCase() === name)
        .map((c) => ({ id: c.id }));
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('UPDATE CUSTOMERS SET EMAIL')) {
      const id = Number(params[1]);
      const c = db.customers.find((x) => x.id === id);
      if (c && params[0]) c.email = params[0];
      return { rows: c ? [c] : [], rowCount: c ? 1 : 0 };
    }
    if (upper.startsWith('INSERT INTO CUSTOMERS')) {
      const row = {
        id: db.seq.customers++,
        name: params[0],
        phone: params[1],
        email: params[2],
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      db.customers.push(row);
      return { rows: [{ id: row.id }], rowCount: 1 };
    }
    if (upper.startsWith('INSERT INTO ORDER_PREFERENCES')) {
      const row = {
        id: db.seq.order_preferences++,
        service_tier: params[0],
        service_size: params[1],
        temperature: params[2],
        special_instructions: params[3],
        created_at: nowIso(),
      };
      db.order_preferences.push(row);
      return { rows: [{ id: row.id }], rowCount: 1 };
    }
    if (upper.startsWith('SELECT SERVICE_TIER FROM ORDER_PREFERENCES WHERE ID = $1')) {
      const pref = db.order_preferences.find((p) => Number(p.id) === Number(params[0]));
      return { rows: pref ? [{ service_tier: pref.service_tier }] : [], rowCount: pref ? 1 : 0 };
    }
    if (upper.startsWith('INSERT INTO ORDER_ADDONS')) {
      const row = {
        id: db.seq.order_addons++,
        order_id: params[0],
        addon_id: params[1],
        addon_name: params[2],
        category: params[3],
        unit_price: params[4],
        quantity: params[5],
        line_total: params[6],
        created_at: nowIso(),
      };
      db.order_addons.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.startsWith('DELETE FROM ORDER_ADDONS WHERE ORDER_ID = $1')) {
      const before = db.order_addons.length;
      db.order_addons = db.order_addons.filter((a) => a.order_id !== params[0]);
      return { rows: [], rowCount: before - db.order_addons.length };
    }
    if (upper.includes('FROM ORDER_ADDONS WHERE ORDER_ID = ANY($1)')) {
      const ids = params[0] || [];
      const rows = db.order_addons.filter((a) => ids.includes(a.order_id));
      return { rows, rowCount: rows.length };
    }
    if (upper.includes('FROM ORDER_ADDONS WHERE ORDER_ID = $1')) {
      const rows = db.order_addons.filter((a) => a.order_id === params[0]);
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('INSERT INTO ORDER_FACE_SCANS')) {
      const row = {
        id: db.seq.order_face_scans++,
        order_id: params[0],
        customer_id: params[1],
        face_embedding: typeof params[2] === 'string' ? JSON.parse(params[2]) : params[2],
        created_at: nowIso(),
      };
      db.order_face_scans.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.startsWith('DELETE FROM ORDER_FACE_SCANS WHERE ORDER_ID = $1')) {
      const removed = db.order_face_scans.filter((f) => f.order_id === params[0]);
      db.order_face_scans = db.order_face_scans.filter((f) => f.order_id !== params[0]);
      return { rows: removed.map((r) => ({ id: r.id })), rowCount: removed.length };
    }
    if (upper.includes('FROM ORDER_FACE_SCANS OFS JOIN ORDERS O')) {
      const stationId = String(params[0]).toUpperCase();
      const rows = [];
      for (const ofs of [...db.order_face_scans].reverse()) {
        const o = db.orders.find((ord) => ord.id === ofs.order_id);
        if (!o) continue;
        if (o.station_id.toUpperCase() !== stationId || o.status !== 'ready_for_pickup') continue;
        const st = db.locker_stations.find((s) => s.id.toUpperCase() === o.station_id.toUpperCase());
        const cust = db.customers.find((c) => c.id === o.customer_id);
        const pref = db.order_preferences.find((p) => p.id === o.preference_id);
        rows.push({
          ...o,
          face_scan_id: ofs.id,
          face_embedding: ofs.face_embedding,
          station_name: st ? st.name : null,
          customer_name: cust ? cust.name : null,
          customer_phone: cust ? cust.phone : null,
          service_tier: pref ? pref.service_tier : null,
          service_size: pref ? pref.service_size : null,
        });
      }
      return { rows, rowCount: rows.length };
    }

    // ------------------------------------------------------------------
    // ORDERS
    // ------------------------------------------------------------------
    if (upper.startsWith('SELECT OPERATOR_ID FROM LOCKER_STATIONS')) {
      const id = String(params[0] || '').toUpperCase();
      const st = db.locker_stations.find((s) => s.id.toUpperCase() === id);
      return { rows: st ? [{ operator_id: st.operator_id }] : [], rowCount: st ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE ORDERS O SET OPERATOR_ID = S.OPERATOR_ID')) {
      return { rows: [], rowCount: 0 };
    }
    if (upper.startsWith('UPDATE PAYMENTS P SET OPERATOR_ID = COALESCE')) {
      return { rows: [], rowCount: 0 };
    }
    if (upper.startsWith('INSERT INTO ORDERS')) {
      const hasOperatorParam = upper.includes('OPERATOR_ID');
      const hasTrackingToken = upper.includes('TRACKING_TOKEN');
      const row = {
        id: params[0],
        customer_id: params[1],
        preference_id: params[2],
        station_id: String(params[3]).toUpperCase(),
        operator_id: hasOperatorParam ? (params[4] !== undefined && params[4] !== null ? Number(params[4]) : null) : null,
        compartment_number: hasOperatorParam ? params[5] : params[4],
        dropoff_box_number: hasOperatorParam ? params[6] : params[5],
        pickup_box_number: null,
        status: 'dropped_off',
        claim_pin: null,
        tracking_token: hasTrackingToken ? params[7] : null,
        weight_kg: null,
        amount: null,
        service_unit_price: null,
        service_max_kg: null,
        billable_loads: null,
        service_charge: null,
        is_paid: false,
        payment_reference: null,
        collected_at: null,
        in_wash_at: null,
        ready_for_delivery_at: null,
        delivered_at: null,
        completed_at: null,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      db.orders.push(row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (upper.includes('FROM ORDERS O') && upper.includes('WHERE O.CLAIM_PIN = $1')) {
      const pin = params[0];
      const stationId = String(params[1]).toUpperCase();
      const o = db.orders.find(
        (ord) => ord.claim_pin === pin && ord.station_id.toUpperCase() === stationId && ord.status === 'ready_for_pickup'
      );
      if (!o) return { rows: [], rowCount: 0 };
      const st = db.locker_stations.find((s) => s.id.toUpperCase() === o.station_id.toUpperCase());
      const cust = db.customers.find((c) => c.id === o.customer_id);
      const pref = db.order_preferences.find((p) => p.id === o.preference_id);
      return {
        rows: [
          {
            ...o,
            station_name: st ? st.name : null,
            customer_name: cust ? cust.name : null,
            customer_phone: cust ? cust.phone : null,
            service_tier: pref ? pref.service_tier : null,
            service_size: pref ? pref.service_size : null,
          },
        ],
        rowCount: 1,
      };
    }
    if (upper.startsWith('SELECT O.ID, O.STATION_ID,') && upper.includes('FROM ORDERS O')) {
      const o = db.orders.find((ord) => ord.id === params[0]);
      if (!o) return { rows: [], rowCount: 0 };
      const st = db.locker_stations.find((s) => s.id.toUpperCase() === o.station_id.toUpperCase());
      const cust = db.customers.find((c) => c.id === o.customer_id);
      const effectiveOpId = o.operator_id !== null && o.operator_id !== undefined
        ? o.operator_id
        : (st ? st.operator_id : null);
      return {
        rows: [
          {
            id: o.id,
            station_id: o.station_id,
            operator_id: effectiveOpId,
            amount: o.amount,
            is_paid: o.is_paid,
            status: o.status,
            pickup_box_number: o.pickup_box_number,
            compartment_number: o.compartment_number,
            customer_phone: cust ? cust.phone : null,
            station_operator_id: st ? st.operator_id : null,
          },
        ],
        rowCount: 1,
      };
    }
    if (upper.startsWith('SELECT S.OPERATOR_ID, S.NAME AS STATION_NAME') && upper.includes('FROM ORDERS O')) {
      const o = db.orders.find((ord) => ord.id === params[0]);
      if (!o) return { rows: [], rowCount: 0 };
      const st = db.locker_stations.find((s) => s.id.toUpperCase() === o.station_id.toUpperCase());
      const cust = db.customers.find((c) => c.id === o.customer_id);
      return {
        rows: [
          {
            operator_id: st ? st.operator_id : null,
            station_name: st ? st.name : null,
            customer_name: cust ? cust.name : null,
            customer_phone: cust ? cust.phone : null,
          },
        ],
        rowCount: 1,
      };
    }
    if (upper.includes('FROM ORDERS O') && upper.includes('WHERE O.ID = $1')) {
      const o = db.orders.find((ord) => ord.id === params[0]);
      if (!o) return { rows: [], rowCount: 0 };
      const st = db.locker_stations.find((s) => s.id.toUpperCase() === o.station_id.toUpperCase());
      const cust = db.customers.find((c) => c.id === o.customer_id);
      const pref = db.order_preferences.find((p) => p.id === o.preference_id);
      const copy = {
        id: o.id,
        customer_id: o.customer_id,
        preference_id: o.preference_id,
        station_id: o.station_id,
        operator_id: o.operator_id !== undefined ? o.operator_id : null,
        ...(upper.includes('RESOLVED_OPERATOR_ID')
          ? {
              resolved_operator_id:
                o.operator_id !== null && o.operator_id !== undefined
                  ? o.operator_id
                  : st
                    ? st.operator_id
                    : null,
            }
          : {}),
        compartment_number: o.compartment_number,
        dropoff_box_number: o.dropoff_box_number,
        pickup_box_number: o.pickup_box_number,
        status: o.status,
        claim_pin: o.claim_pin,
        tracking_token: o.tracking_token || null,
        weight_kg: o.weight_kg,
        amount: o.amount,
        service_unit_price: o.service_unit_price !== undefined ? o.service_unit_price : null,
        service_max_kg: o.service_max_kg !== undefined ? o.service_max_kg : null,
        billable_loads: o.billable_loads !== undefined ? o.billable_loads : null,
        service_charge: o.service_charge !== undefined ? o.service_charge : null,
        is_paid: o.is_paid,
        payment_reference: o.payment_reference,
        collected_at: o.collected_at,
        in_wash_at: o.in_wash_at,
        ready_for_delivery_at: o.ready_for_delivery_at,
        delivered_at: o.delivered_at,
        completed_at: o.completed_at,
        created_at: o.created_at,
        updated_at: o.updated_at,
        has_face_scan: db.order_face_scans.some((f) => f.order_id === o.id),
        station_name: st ? st.name : null,
        customer_name: cust ? cust.name : null,
        customer_phone: cust ? cust.phone : null,
        customer_email: cust ? cust.email : null,
        service_tier: pref ? pref.service_tier : null,
        service_size: pref ? pref.service_size : null,
        temperature: pref ? pref.temperature : null,
        special_instructions: pref ? pref.special_instructions : null,
      };
      return { rows: [copy], rowCount: 1 };
    }
    if (upper.includes('FROM ORDERS O') && upper.includes('LOCKER_STATIONS S') && !upper.includes('WHERE O.ID = $1') && !upper.includes('WHERE O.CLAIM_PIN = $1')) {
      let rows = db.orders.map((o) => {
        const st = db.locker_stations.find((s) => s.id.toUpperCase() === o.station_id.toUpperCase());
        const cust = db.customers.find((c) => c.id === o.customer_id);
        const pref = db.order_preferences.find((p) => p.id === o.preference_id);
        const effectiveOp = o.operator_id !== null && o.operator_id !== undefined
          ? Number(o.operator_id)
          : (st ? Number(st.operator_id) : null);
        return {
          id: o.id,
          customer_id: o.customer_id,
          preference_id: o.preference_id,
          station_id: o.station_id,
          compartment_number: o.compartment_number,
          dropoff_box_number: o.dropoff_box_number,
          pickup_box_number: o.pickup_box_number,
          status: o.status,
          weight_kg: o.weight_kg,
          amount: o.amount,
          service_unit_price: o.service_unit_price !== undefined ? o.service_unit_price : null,
          service_max_kg: o.service_max_kg !== undefined ? o.service_max_kg : null,
          billable_loads: o.billable_loads !== undefined ? o.billable_loads : null,
          service_charge: o.service_charge !== undefined ? o.service_charge : null,
          is_paid: o.is_paid,
          payment_reference: o.payment_reference,
          collected_at: o.collected_at,
          in_wash_at: o.in_wash_at,
          ready_for_delivery_at: o.ready_for_delivery_at,
          delivered_at: o.delivered_at,
          completed_at: o.completed_at,
          created_at: o.created_at,
          updated_at: o.updated_at,
          _operator_id: effectiveOp,
          station_name: st ? st.name : null,
          customer_name: cust ? cust.name : null,
          customer_phone: cust ? cust.phone : null,
          customer_email: cust ? cust.email : null,
          service_tier: pref ? pref.service_tier : null,
          service_size: pref ? pref.service_size : null,
          temperature: pref ? pref.temperature : null,
          special_instructions: pref ? pref.special_instructions : null,
        };
      });
      let pIdx = 0;
      if (upper.includes('OPERATOR_ID) = $') || upper.includes('S.OPERATOR_ID = $')) {
        const opId = Number(params[pIdx++]);
        rows = rows.filter((r) => r._operator_id === opId);
      }
      if (upper.includes('O.STATUS = $')) {
        const status = params[pIdx++];
        rows = rows.filter((r) => r.status === status);
      }
      rows.forEach((r) => delete r._operator_id);
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('SELECT COUNT(*)::INT AS TOTAL_ORDERS')) {
      return {
        rows: [
          {
            total_orders: db.orders.length,
            active_orders: db.orders.filter((o) => o.status !== 'completed' && o.status !== 'cancelled').length,
            completed_orders: db.orders.filter((o) => o.status === 'completed').length,
          },
        ],
        rowCount: 1,
      };
    }
    if (upper.startsWith('DELETE FROM ORDERS WHERE ID = $1')) {
      const before = db.orders.length;
      db.orders = db.orders.filter((o) => o.id !== params[0]);
      db.order_addons = db.order_addons.filter((a) => a.order_id !== params[0]);
      db.order_face_scans = db.order_face_scans.filter((f) => f.order_id !== params[0]);
      return { rows: [], rowCount: before - db.orders.length };
    }
    if (upper.startsWith('SELECT') && upper.includes('FROM ORDERS WHERE ID = $1')) {
      const o = db.orders.find((ord) => ord.id === params[0]);
      return { rows: o ? [{ ...o }] : [], rowCount: o ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE ORDERS SET IS_PAID = TRUE')) {
      const payRef = params[0];
      const id = params[1];
      const o = db.orders.find((ord) => ord.id === id);
      if (o) {
        o.is_paid = true;
        o.payment_reference = payRef;
        if (upper.includes("STATUS = 'COMPLETED'")) {
          o.status = 'completed';
          o.completed_at = o.completed_at || nowIso();
        }
        o.updated_at = nowIso();
      }
      return { rows: o ? [{ ...o }] : [], rowCount: o ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE ORDERS SET STATUS = \'COMPLETED\'')) {
      const o = db.orders.find((ord) => ord.id === params[0]);
      if (o) {
        o.status = 'completed';
        o.completed_at = o.completed_at || nowIso();
        o.updated_at = nowIso();
      }
      return { rows: o ? [{ ...o }] : [], rowCount: o ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE ORDERS SET STATUS = \'IN_TRANSIT\'')) {
      const o = db.orders.find((ord) => ord.id === params[0]);
      if (o) {
        o.status = 'in_transit';
        o.collected_at = nowIso();
        o.updated_at = nowIso();
      }
      return { rows: o ? [{ ...o }] : [], rowCount: o ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE ORDERS SET STATUS = \'IN_WASH\'')) {
      const hasBreakdown = upper.includes('SERVICE_UNIT_PRICE = $3');
      const orderIdParam = hasBreakdown ? params[6] : params[2];
      const o = db.orders.find((ord) => ord.id === orderIdParam);
      if (o) {
        o.status = 'in_wash';
        o.weight_kg = params[0];
        o.amount = params[1];
        if (hasBreakdown) {
          o.service_unit_price = params[2];
          o.service_max_kg = params[3];
          o.billable_loads = params[4];
          o.service_charge = params[5];
        }
        o.in_wash_at = nowIso();
        o.updated_at = nowIso();
      }
      return { rows: o ? [{ ...o }] : [], rowCount: o ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE ORDERS SET STATUS = \'READY_FOR_DELIVERY\'')) {
      const o = db.orders.find((ord) => ord.id === params[0]);
      if (o) {
        o.status = 'ready_for_delivery';
        o.ready_for_delivery_at = nowIso();
        o.updated_at = nowIso();
      }
      return { rows: o ? [{ ...o }] : [], rowCount: o ? 1 : 0 };
    }
    if (upper.startsWith('UPDATE ORDERS SET STATUS = \'READY_FOR_PICKUP\'')) {
      const o = db.orders.find((ord) => ord.id === params[2]);
      if (o) {
        o.status = 'ready_for_pickup';
        o.pickup_box_number = params[0];
        o.compartment_number = params[0];
        o.claim_pin = params[1];
        o.delivered_at = nowIso();
        o.updated_at = nowIso();
      }
      return { rows: o ? [{ ...o }] : [], rowCount: o ? 1 : 0 };
    }

    // ------------------------------------------------------------------
    // PAYMENT ATTEMPTS & PAYMENTS & ANALYTICS
    // ------------------------------------------------------------------
    if (upper.includes('FROM PAYMENT_ATTEMPTS PA') && upper.includes('WHERE PA.ORDER_ID = $1')) {
      const orderIdParam = String(params[0] || '').trim();
      const matches = db.payment_attempts
        .filter((a) => a.order_id === orderIdParam)
        .sort((a, b) => Number(b.id) - Number(a.id))
        .slice(0, 1)
        .map((a) => {
          const opa = db.operator_payment_accounts.find((acc) => acc.id === a.payment_account_id);
          return {
            ...a,
            merchant_no: opa ? opa.merchant_no : null,
            app_key: opa ? opa.app_key : null,
            secret_key_encrypted: opa ? opa.secret_key_encrypted : null,
            sign_type: opa ? opa.sign_type : null,
            account_mode: opa ? opa.mode : null,
          };
        });
      return { rows: matches, rowCount: matches.length };
    }
    if (upper.includes('FROM PAYMENT_ATTEMPTS') && upper.includes('WHERE ORDER_ID = $1')) {
      const orderIdParam = String(params[0] || '').trim();
      const expectedAmount = params[1] !== undefined ? Number(params[1]) : null;
      const nowPlus30s = Date.now() + 30_000;
      const matches = db.payment_attempts
        .filter((a) => {
          if (a.order_id !== orderIdParam) return false;
          if (upper.includes("COALESCE(CHANNEL, 'KIOSK') = 'KIOSK'") && (a.channel || 'kiosk') !== 'kiosk') {
            return false;
          }
          if (upper.includes("PRODUCT_TYPE = 'QRPH_GCASH'") && a.product_type !== 'QRPH_GCASH') {
            return false;
          }
          if (upper.includes("STATUS IN ('WAITING', 'PROCESSING')") && !['waiting', 'processing'].includes(a.status)) {
            return false;
          }
          if (expectedAmount !== null && Number(a.amount) !== expectedAmount) {
            return false;
          }
          if (a.expires_at && new Date(a.expires_at).getTime() <= nowPlus30s) {
            return false;
          }
          return true;
        })
        .sort((a, b) => Number(b.id) - Number(a.id))
        .slice(0, 1)
        .map((a) => ({ ...a }));
      return { rows: matches, rowCount: matches.length };
    }
    if (upper.includes('FROM PAYMENT_ATTEMPTS') && upper.includes('WHERE MERCHANT_ORDER_NO = $1')) {
      const orderNo = String(params[0] || '').trim();
      const rows = db.payment_attempts.filter((a) => a.merchant_order_no === orderNo);
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }
    if (upper.startsWith('UPDATE PAYMENT_ATTEMPTS SET STATUS = \'EXPIRED\'')) {
      const orderIdParam = String(params[0] || '').trim();
      let updatedCount = 0;
      for (const attempt of db.payment_attempts) {
        if (
          attempt.order_id === orderIdParam &&
          (attempt.status === 'waiting' || attempt.status === 'processing')
        ) {
          attempt.status = 'expired';
          attempt.raw_response_summary = 'Superseded by operator manual payment release.';
          attempt.updated_at = nowIso();
          updatedCount += 1;
        }
      }
      return { rows: [], rowCount: updatedCount };
    }
    if (upper.startsWith('UPDATE PAYMENT_ATTEMPTS SET STATUS = \'PAID\'')) {
      const id = Number(params[params.length - 1]);
      const row = db.payment_attempts.find((a) => a.id === id);
      if (row) {
        row.status = 'paid';
        if (params[0]) row.provider_trans_id = params[0];
        if (upper.includes('RAW_RESPONSE_SUMMARY') && params[1]) {
          row.raw_response_summary = params[1];
        }
        row.paid_at = row.paid_at || nowIso();
        row.updated_at = nowIso();
      }
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }
    if (upper.startsWith('INSERT INTO PAYMENTS')) {
      const hasOperatorParam = upper.includes('OPERATOR_ID');
      const isManualLiteral = upper.includes("'MANUAL_OVERRIDE'");
      let paymentProvider = (hasOperatorParam ? params[5] : params[4]) || 'paymongo';
      let referenceNumber = hasOperatorParam ? params[6] : (params[5] || params[4]);
      if (isManualLiteral) {
        paymentProvider = 'manual_override';
        referenceNumber = params[5];
      }
      const row = {
        id: db.seq.payments++,
        order_id: params[0],
        station_id: String(params[1]).toUpperCase(),
        operator_id: hasOperatorParam ? (params[2] !== undefined && params[2] !== null ? Number(params[2]) : null) : null,
        amount: Number(hasOperatorParam ? params[3] : params[2]),
        payment_method: hasOperatorParam ? params[4] : params[3],
        payment_provider: paymentProvider,
        reference_number: referenceNumber,
        status: 'paid',
        paid_at: nowIso(),
        created_at: nowIso(),
      };
      db.payments.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.includes('FROM PAYMENTS') && upper.includes('PLATFORM_REVENUE')) {
      const paid = db.payments.filter((p) => p.status === 'paid');
      const sum = paid.reduce((acc, p) => acc + Number(p.amount || 0), 0);
      return { rows: [{ platform_revenue: sum, total_transactions: paid.length }], rowCount: 1 };
    }
    if (upper.includes('FROM PAYMENTS') && upper.includes('WHERE ORDER_ID = $1')) {
      const targetOrderId = String(params[0] || '').trim();
      let rows = db.payments.filter((p) => p.order_id === targetOrderId);
      if (upper.includes("STATUS = 'PAID'")) {
        rows = rows.filter((p) => p.status === 'paid');
      }
      rows = rows.slice().sort((a, b) => Number(b.id) - Number(a.id));
      if (upper.includes('LIMIT 1')) {
        rows = rows.slice(0, 1);
      }
      return { rows: rows.map((r) => ({ ...r })), rowCount: rows.length };
    }
    if (upper.includes('FROM PAYMENTS P')) {
      let filtered = [...db.payments];
      if (upper.includes("P.STATUS = 'PAID'")) {
        filtered = filtered.filter((p) => p.status === 'paid');
      }
      let pIdx = 0;
      if (upper.includes('OPERATOR_ID) = $') || upper.includes('S.OPERATOR_ID = $')) {
        const opId = Number(params[pIdx++]);
        filtered = filtered.filter((p) => {
          const st = db.locker_stations.find((s) => s.id.toUpperCase() === p.station_id.toUpperCase());
          const effectiveOp = p.operator_id !== null && p.operator_id !== undefined
            ? Number(p.operator_id)
            : (st && st.operator_id !== null && st.operator_id !== undefined ? Number(st.operator_id) : null);
          return effectiveOp === opId;
        });
      }
      if (upper.includes('UPPER(P.STATION_ID) = $')) {
        const stId = String(params[pIdx++]).toUpperCase();
        filtered = filtered.filter((p) => p.station_id.toUpperCase() === stId);
      }
      if (upper.includes('TOTAL_REVENUE')) {
        const sum = filtered.reduce((acc, p) => acc + Number(p.amount || 0), 0);
        const avg = filtered.length > 0 ? Math.round((sum / filtered.length) * 100) / 100 : 0;
        return { rows: [{ total_revenue: sum, total_transactions: filtered.length, average_order_value: avg }], rowCount: 1 };
      }
      if (upper.includes('GROUP BY P.PAYMENT_METHOD')) {
        const map = {};
        for (const p of filtered) {
          if (!map[p.payment_method]) map[p.payment_method] = { payment_method: p.payment_method, count: 0, total: 0 };
          map[p.payment_method].count += 1;
          map[p.payment_method].total += Number(p.amount || 0);
        }
        const rows = Object.values(map);
        return { rows, rowCount: rows.length };
      }
      return { rows: filtered.slice(-10).reverse(), rowCount: Math.min(filtered.length, 10) };
    }

    // ------------------------------------------------------------------
    // PRICING (OPERATOR_SERVICES & OPERATOR_ADDONS)
    // ------------------------------------------------------------------
    if (upper.startsWith('DELETE FROM OPERATOR_SERVICES')) {
      const opId = Number(params[0]);
      const keep = params[1] || [];
      db.operator_services = db.operator_services.filter(
        (s) => !(s.operator_id === opId && (params.length === 1 || !keep.includes(s.service_key)))
      );
      return { rows: [], rowCount: 0 };
    }
    if (upper.startsWith('INSERT INTO OPERATOR_SERVICES')) {
      const opId = Number(params[0]);
      const key = params[1];
      let row = db.operator_services.find((s) => s.operator_id === opId && s.service_key === key);
      if (!row) {
        row = { id: db.seq.operator_services++, operator_id: opId, service_key: key };
        db.operator_services.push(row);
      }
      const hasMaxKg = upper.includes('MAX_KG');
      row.label = params[2];
      row.description = params[3];
      row.rate_per_kg = params[4];
      if (hasMaxKg) {
        row.max_kg = params[5];
        row.active = params[6];
        row.recommended = params[7];
        row.is_custom = params[8];
        row.sort_order = params[9];
      } else {
        row.max_kg = 0;
        row.active = params[5];
        row.recommended = params[6];
        row.is_custom = params[7];
        row.sort_order = params[8];
      }
      row.updated_at = nowIso();
      return { rows: [{ updated_at: row.updated_at }], rowCount: 1 };
    }
    if (upper.includes('FROM OPERATOR_SERVICES WHERE OPERATOR_ID = $1')) {
      const opId = Number(params[0]);
      const rows = db.operator_services.filter((s) => s.operator_id === opId).sort((a, b) => a.sort_order - b.sort_order);
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('DELETE FROM OPERATOR_ADDONS')) {
      const opId = Number(params[0]);
      const keep = params[1] || [];
      db.operator_addons = db.operator_addons.filter(
        (a) => !(a.operator_id === opId && (params.length === 1 || !keep.includes(a.addon_key)))
      );
      return { rows: [], rowCount: 0 };
    }
    if (upper.startsWith('INSERT INTO OPERATOR_ADDONS')) {
      const opId = Number(params[0]);
      const key = params[1];
      let row = db.operator_addons.find((a) => a.operator_id === opId && a.addon_key === key);
      if (!row) {
        row = { id: db.seq.operator_addons++, operator_id: opId, addon_key: key };
        db.operator_addons.push(row);
      }
      row.label = params[2];
      row.description = params[3];
      row.price = params[4];
      row.category = params[5];
      row.auto_apply = params[6];
      row.active = params[7];
      row.is_custom = params[8];
      row.sort_order = params[9];
      row.updated_at = nowIso();
      return { rows: [{ updated_at: row.updated_at }], rowCount: 1 };
    }
    if (upper.includes('FROM OPERATOR_ADDONS WHERE OPERATOR_ID = $1')) {
      const opId = Number(params[0]);
      const rows = db.operator_addons.filter((a) => a.operator_id === opId).sort((a, b) => a.sort_order - b.sort_order);
      return { rows, rowCount: rows.length };
    }
    if (upper.includes('FROM OPERATOR_PRICING_SETTINGS')) {
      return { rows: [], rowCount: 0 };
    }

    // ------------------------------------------------------------------
    // GATEWAYS, PLATFORM SETTINGS & AUDIT LOGS
    // ------------------------------------------------------------------
    if (upper.startsWith('INSERT INTO STATION_PAYMENT_LOGS')) {
      const row = {
        id: db.station_payment_logs.length + 1,
        station_id: params[0],
        order_id: params[1],
        provider: params[2] || 'v5pay',
        mode: params[3] || 'sandbox',
        event_type: params[4] || 'unknown',
        status: params[5] || 'failed',
        http_status: params[6] !== undefined ? params[6] : null,
        reference_id: params[7] || null,
        response_summary: params[8] || null,
        created_at: nowIso(),
      };
      db.station_payment_logs.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.includes('FROM OPERATORS OP') && upper.includes('OPERATOR_SMS_GATEWAYS GW')) {
      const opId = Number(params[0]);
      const op = db.operators.find((o) => o.id === opId);
      if (!op) return { rows: [], rowCount: 0 };
      const ofs = db.operator_feature_settings.find((f) => f.operator_id === opId);
      const gw = db.operator_sms_gateways.find((g) => g.operator_id === opId);
      return {
        rows: [
          {
            id: op.id,
            operator_name: op.name,
            operator_status: op.status,
            operator_valid_until: op.valid_until || null,
            sms_enabled: ofs ? Boolean(ofs.sms_enabled) : false,
            provider: gw ? gw.provider : null,
            sender_name: gw ? gw.sender_name : null,
            api_key_encrypted: gw ? gw.api_key_encrypted : null,
            gateway_enabled: gw ? Boolean(gw.is_enabled) : false,
          },
        ],
        rowCount: 1,
      };
    }
    if (upper.includes('FROM OPERATORS OP LEFT JOIN OPERATOR_FEATURE_SETTINGS OFS')) {
      return { rows: [], rowCount: 0 };
    }
    if (upper.startsWith('INSERT INTO SMS_LOGS')) {
      const row = {
        id: db.sms_logs.length + 1,
        operator_id: params[0],
        order_id: params[1],
        recipient_phone: params[2],
        provider: params[3],
        sender_name: params[4],
        message_body: params[5],
        status: params[6],
        provider_response: params[7],
        sent_at: nowIso(),
      };
      db.sms_logs.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.includes('FROM STATION_PAYMENT_GATEWAYS')) {
      const stId = String(params[0] || '').toUpperCase();
      const rows = db.station_payment_gateways.filter((g) => g.station_id.toUpperCase() === stId && g.is_enabled);
      return { rows, rowCount: rows.length };
    }
    if (upper.includes('FROM STATION_MEDIA_ADS')) {
      const opId = Number(params[0]);
      const stId = String(params[1] || '').toUpperCase();
      const rows = db.station_media_ads.filter(
        (m) => m.operator_id === opId && m.is_active && (!m.station_id || m.station_id.toUpperCase() === stId)
      );
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('INSERT INTO OPERATOR_PAYMENT_ACCOUNTS')) {
      const row = {
        id: db.seq.operator_payment_accounts++,
        operator_id: Number(params[0]),
        provider: params[1],
        mode: params[2],
        merchant_name: params[3],
        merchant_no: params[4],
        app_key: params[5],
        secret_key_encrypted: params[6],
        sign_type: params[7],
        is_enabled: Boolean(params[8]),
        linked_station_count: 0,
        created_at: nowIso(),
        updated_at: nowIso(),
      };
      db.operator_payment_accounts.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.includes('FROM OPERATOR_SMS_GATEWAYS') || upper.includes('FROM OPERATOR_FEATURE_SETTINGS')) {
      return { rows: [], rowCount: 0 };
    }
    if (upper.startsWith('INSERT INTO OPERATOR_FEATURE_SETTINGS')) {
      return { rows: [], rowCount: 1 };
    }
    if (upper.startsWith('INSERT INTO ADMIN_AUDIT_LOGS')) {
      const row = {
        id: db.seq.admin_audit_logs++,
        super_admin_id: params[0],
        action: params[1],
        target_type: params[2],
        target_id: params[3],
        details: typeof params[4] === 'string' ? JSON.parse(params[4]) : params[4],
        ip_address: params[5],
        created_at: nowIso(),
      };
      db.admin_audit_logs.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (upper.includes('FROM ADMIN_AUDIT_LOGS')) {
      let filtered = db.admin_audit_logs.filter((al) => al.action !== 'AUTO_SUSPEND_EXPIRED_OPERATOR');
      let pIdx = 0;
      if (upper.includes('AL.ACTION = $')) {
        const cleanAction = String(params[pIdx++] || '').toUpperCase();
        filtered = filtered.filter((al) => String(al.action || '').toUpperCase() === cleanAction);
      }

      if (upper.includes('SELECT COUNT(*) AS TOTAL')) {
        return { rows: [{ total: String(filtered.length) }], rowCount: 1 };
      }

      const sorted = filtered.slice().sort((a, b) => b.id - a.id);
      const limitVal = Number(params[pIdx] || 25);
      const offsetVal = Number(params[pIdx + 1] || 0);
      const rows = sorted.slice(offsetVal, offsetVal + limitVal).map((al) => {
        const admin = db.super_admins.find((sa) => sa.id === Number(al.super_admin_id));
        return {
          ...al,
          admin_name: admin ? admin.name : null,
          admin_email: admin ? admin.email : null,
        };
      });
      return { rows, rowCount: rows.length };
    }
    if (upper.startsWith('INSERT INTO PLATFORM_SETTINGS')) {
      const key = params[0];
      let row = db.platform_settings.find((p) => p.key === key);
      if (!row) {
        row = { key };
        db.platform_settings.push(row);
      }
      row.value = params[1];
      row.updated_by_admin_id = params[2];
      row.updated_at = nowIso();
      return { rows: [row], rowCount: 1 };
    }
    if (upper.includes('FROM PLATFORM_SETTINGS') && upper.includes('WHERE PS.KEY = $1')) {
      const row = db.platform_settings.find((p) => p.key === params[0]);
      if (!row) return { rows: [], rowCount: 0 };
      const admin = db.super_admins.find((a) => a.id === Number(row.updated_by_admin_id));
      return {
        rows: [
          {
            key: row.key,
            updated_at: row.updated_at,
            updated_by_name: admin ? admin.name : null,
            updated_by_email: admin ? admin.email : null,
          },
        ],
        rowCount: 1,
      };
    }
    if (upper.includes('FROM PLATFORM_SETTINGS') && upper.includes('WHERE KEY = $1')) {
      const row = db.platform_settings.find((p) => p.key === params[0]);
      return { rows: row ? [{ value: row.value }] : [], rowCount: row ? 1 : 0 };
    }

    throw new Error(`[MockPgPool] Unhandled SQL in test mock: ${sql}`);
  }

  // Override pool.query & pool.connect so all queries stay 100% local in RAM
  pool.query = executeQuery;
  pool.connect = async () => ({
    query: executeQuery,
    release: () => {},
  });
  pool.end = async () => {};

  return db;
}
