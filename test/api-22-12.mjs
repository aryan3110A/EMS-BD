/**
 * 22.12.26 ERP changes — API checks per role (Section 10 checklist).
 * LOCAL / TEST DATABASE ONLY. Never point this at production: it creates and moves stock.
 *
 *   API=http://localhost:3011/api/v1 PASS=... node test/api-22-12.mjs [section...]
 *
 * Accounts: admin@ems.com (Owner), bhramanwada.prod@ems.com (Bhramanwada operator, home BHRAMANWADA, ALL),
 *           nedra.prod@ems.com (Nedra operator, home NEDRA, OWN_LOCATION).
 */
const API = process.env.API || 'http://localhost:3011/api/v1';
const PASS = process.env.PASS;
if (!PASS) throw new Error('PASS env var required');
if (!/localhost|127\.0\.0\.1/.test(API)) throw new Error('Refusing to run against a non-local API');

const only = process.argv.slice(2);
let passed = 0;
let failed = 0;
const failures = [];

async function call(token, method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, data };
}

function check(name, cond, info) {
  if (cond) {
    passed++;
    console.log(`  ✔ ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  ✘ ${name}${info !== undefined ? ' — ' + JSON.stringify(info).slice(0, 300) : ''}`);
  }
}

async function login(email) {
  const r = await call(null, 'POST', '/auth/login', { email, password: PASS });
  if (r.status >= 300) throw new Error(`login ${email} failed: ${r.status}`);
  return { token: r.data.accessToken, user: r.data.user };
}

const sections = {};
function section(name, fn) {
  sections[name] = fn;
}

const ctx = {};

section('rf01', async () => {
  console.log('\nRF-01/02 — plant-wise segregation');
  const { owner, bhr, nedra, loc } = ctx;
  check('login returns home location + scope for Nedra', nedra.user.homeLocationCode === 'NEDRA' && nedra.user.inventoryScope === 'OWN_LOCATION', nedra.user);
  check('Bhramanwada operator has ALL scope', bhr.user.homeLocationCode === 'BHRAMANWADA' && bhr.user.inventoryScope === 'ALL', bhr.user);

  // Nedra: default inventory = Nedra only
  const nInv = await call(nedra.token, 'GET', '/production/inventory/by-product');
  check('Nedra inventory loads', nInv.status === 200, nInv.status);
  const nNss = (nInv.data || []).find((p) => p.productCode === 'NSS');
  const oNedra = await call(owner.token, 'GET', `/production/inventory/by-product?locationId=${loc.NEDRA}`);
  const oNedraNss = (oNedra.data || []).find((p) => p.productCode === 'NSS');
  check('Nedra default view equals Owner "Nedra" view (NSS raw)', nNss && oNedraNss && nNss.rawKg === oNedraNss.rawKg, { n: nNss?.rawKg, o: oNedraNss?.rawKg });
  const oAll = await call(owner.token, 'GET', '/production/inventory/by-product');
  const oAllNss = (oAll.data || []).find((p) => p.productCode === 'NSS');
  check('Owner consolidated NSS raw > Nedra NSS raw (Nedra does not get consolidated stock)', oAllNss && nNss && oAllNss.rawKg > nNss.rawKg, { all: oAllNss?.rawKg, n: nNss?.rawKg });
  check('In-transit stock is NOT in Nedra total (shown separately)', nNss && Math.abs(nNss.totalKg - (nNss.rawKg + nNss.wipKg + nNss.processedKg + nNss.wastageKg + nNss.rejectedKg)) < 0.01, nNss);

  // Bypass attempts
  for (const code of ['BHRAMANWADA', 'INHOUSE']) {
    const r = await call(nedra.token, 'GET', `/production/inventory/by-product?locationId=${loc[code]}`);
    check(`Nedra API bypass: by-product?locationId=${code} → 403`, r.status === 403, r.status);
  }
  const bypassBal = await call(nedra.token, 'GET', `/production/inventory/balances?locationId=${loc.BHRAMANWADA}`);
  check('Nedra API bypass: balances?locationId=BHRAMANWADA → 403', bypassBal.status === 403, bypassBal.status);
  const nBal = await call(nedra.token, 'GET', '/production/inventory/balances');
  check('Nedra balances contain only Nedra rows', nBal.status === 200 && (nBal.data || []).every((b) => b.locationId === loc.NEDRA), (nBal.data || []).map((b) => b.location?.code));
  const nssId = (oAll.data || []).find((p) => p.productCode === 'NSS')?.productId;
  const det = await call(nedra.token, 'GET', `/production/inventory/products/${nssId}/detail?locationId=${loc.BHRAMANWADA}`);
  check('Nedra API bypass: product detail for Bhramanwada → 403', det.status === 403, det.status);
  const det2 = await call(nedra.token, 'GET', `/production/inventory/products/${nssId}/detail`);
  check('Nedra product detail lists only Nedra location', det2.status === 200 && det2.data.locations.every((l) => l.locationId === loc.NEDRA), det2.data?.locations?.map((l) => l.locationName));
  const inw = await call(nedra.token, 'GET', '/production/inwards');
  check('Nedra inward list = Nedra inwards only', inw.status === 200 && inw.data.length > 0 && inw.data.every((i) => i.locationId === loc.NEDRA), inw.data?.map((i) => i.location?.code));
  const inwB = await call(nedra.token, 'GET', `/production/inwards?locationId=${loc.BHRAMANWADA}`);
  check('Nedra API bypass: inwards?locationId=BHRAMANWADA → 403', inwB.status === 403, inwB.status);
  const runs = await call(nedra.token, 'GET', '/production/runs');
  check('Nedra runs list hides Bhramanwada run', runs.status === 200 && runs.data.every((r) => r.plantId === loc.NEDRA), runs.data?.map((r) => r.plant?.code));
  const oRuns = await call(owner.token, 'GET', '/production/runs');
  const bRun = (oRuns.data || []).find((r) => r.plantId === loc.BHRAMANWADA);
  if (bRun) {
    const rd = await call(nedra.token, 'GET', `/production/runs/${bRun.id}`);
    check('Nedra API bypass: open Bhramanwada run by id → 403', rd.status === 403, rd.status);
  }
  const tr = await call(nedra.token, 'GET', '/production/transfers');
  check('Nedra transfers list only involves Nedra', tr.status === 200 && tr.data.every((t) => t.sourceLocationId === loc.NEDRA || t.destLocationId === loc.NEDRA), tr.status);
  const aud = await call(nedra.token, 'GET', '/production/audit');
  check('Nedra production audit → 403', aud.status === 403, aud.status);
  const dash = await call(nedra.token, 'GET', '/production/dashboard');
  check('Nedra dashboard shows only Nedra location', dash.status === 200 && Object.keys(dash.data.byLocation || {}).every((n) => /nedra/i.test(n)), Object.keys(dash.data?.byLocation || {}));

  // Write restrictions
  const anyInward = inw.data[0];
  const wInw = await call(nedra.token, 'POST', '/production/inwards', {
    supplierId: anyInward.supplierId, inwardDate: new Date().toISOString().slice(0, 10), truckNumber: 'TEST-BYPASS', productId: anyInward.productId,
    numberOfBags: 1, weight: 1, unit: 'KG', inwardTypeId: anyInward.inwardTypeId, locationId: loc.BHRAMANWADA,
  });
  check('Nedra cannot create inward at Bhramanwada → 403', wInw.status === 403, wInw);
  const bInw = await call(bhr.token, 'POST', '/production/inwards', {
    supplierId: anyInward.supplierId, inwardDate: new Date().toISOString().slice(0, 10), truckNumber: 'TEST-BYPASS', productId: anyInward.productId,
    numberOfBags: 1, weight: 1, unit: 'KG', inwardTypeId: anyInward.inwardTypeId, locationId: loc.NEDRA,
  });
  check('Bhramanwada operator cannot create inward at Nedra → 403', bInw.status === 403, bInw);
  const eInw = await call(bhr.token, 'PATCH', `/production/inwards/${anyInward.id}`, { remarks: 'bypass' });
  check('Bhramanwada operator cannot edit a Nedra inward → 403', eInw.status === 403, eInw.status);
  const sRun = await call(nedra.token, 'POST', '/production/runs', {
    plantId: loc.BHRAMANWADA, processType: 'CLEANING', productId: nssId, stockCategory: 'NORMAL_RAW_MATERIAL', quantity: 1, unit: 'KG', startDate: new Date().toISOString().slice(0, 10),
  });
  check('Nedra cannot start a run at Bhramanwada → 403', sRun.status === 403, sRun);
  if (bRun) {
    const ai = await call(nedra.token, 'POST', `/production/runs/${bRun.id}/inputs`, { stockCategory: 'NORMAL_RAW_MATERIAL', quantity: 1, unit: 'KG', inputDate: new Date().toISOString().slice(0, 10) });
    check('Nedra cannot add input to a Bhramanwada run → 403', ai.status === 403, ai.status);
  }
  const ct = await call(nedra.token, 'POST', '/production/transfers', {
    sourceLocationId: loc.BHRAMANWADA, destLocationId: loc.NEDRA, stockCategory: 'RAW_MATERIAL', productId: nssId, quantity: 1, unit: 'KG', transferDate: new Date().toISOString().slice(0, 10),
  });
  check('Nedra cannot create a transfer out of Bhramanwada → 403', ct.status === 403, ct.status);

  // Owner / Bhramanwada keep cross-location view (RF-03 prerequisite)
  const bView = await call(bhr.token, 'GET', `/production/inventory/by-product?locationId=${loc.NEDRA}`);
  check('Bhramanwada operator can VIEW Nedra stock', bView.status === 200, bView.status);
  const oBal = await call(owner.token, 'GET', '/production/inventory/balances');
  check('Owner sees all locations', new Set((oBal.data || []).map((b) => b.locationId)).size >= 2, oBal.status);
});

section('rf04', async () => {
  console.log('\nRF-04 — location-wise inventory logs');
  const { owner, bhr, nedra, loc } = ctx;
  const touches = (row, l) =>
    (row.sourceLocationId === l && row.quantityOutKg > 0) || (row.destLocationId === l && row.quantityInKg > 0);
  const nl = await call(nedra.token, 'GET', '/production/inventory/ledger?take=500');
  check('Nedra log loads', nl.status === 200, nl.status);
  check('Nedra log: every row moved stock at Nedra', nl.data.length > 0 && nl.data.every((r) => touches(r, loc.NEDRA)), nl.data?.filter((r) => !touches(r, loc.NEDRA)).map((r) => r.txnType));
  check('Nedra log: no in-transit rows', nl.data.every((r) => r.stockCategory !== 'STOCK_IN_TRANSIT'));
  const byp = await call(nedra.token, 'GET', `/production/inventory/ledger?locationId=${loc.BHRAMANWADA}`);
  check('Nedra API bypass: ledger?locationId=BHRAMANWADA → 403', byp.status === 403, byp.status);

  const transfers = (await call(owner.token, 'GET', '/production/transfers')).data || [];
  const pendingIn = transfers.filter((t) => t.destLocationId === loc.NEDRA && ['IN_TRANSIT', 'DISPATCHED'].includes(t.status));
  const received = transfers.filter((t) => t.destLocationId === loc.NEDRA && t.status === 'RECEIVED');
  check('fixture: at least one pending incoming transfer to Nedra', pendingIn.length > 0);
  for (const t of pendingIn) {
    check(`Nedra log excludes pending incoming ${t.transferNumber}`, !nl.data.some((r) => r.referenceId === t.id), nl.data.filter((r) => r.referenceId === t.id).map((r) => r.txnType));
  }
  for (const t of received) {
    check(`Nedra log includes accepted ${t.transferNumber} (transfer in)`, nl.data.some((r) => r.referenceId === t.id && r.txnType === 'PLANT_TRANSFER_IN'));
  }
  const bl = await call(bhr.token, 'GET', `/production/inventory/ledger?take=500&locationId=${loc.BHRAMANWADA}`);
  for (const t of pendingIn.filter((x) => x.sourceLocationId === loc.BHRAMANWADA)) {
    check(`Bhramanwada log shows dispatch of ${t.transferNumber}`, bl.data.some((r) => r.referenceId === t.id && r.txnType === 'PLANT_TRANSFER_OUT' && r.quantityOutKg > 0));
  }
  check('Bhramanwada log: every row moved stock at Bhramanwada', bl.data.every((r) => touches(r, loc.BHRAMANWADA)));
  const nssId = ((await call(owner.token, 'GET', '/production/inventory/by-product')).data || []).find((p) => p.productCode === 'NSS')?.productId;
  const det = await call(nedra.token, 'GET', `/production/inventory/products/${nssId}/detail`);
  check('Nedra product-detail log excludes pending incoming transfers', pendingIn.every((t) => !det.data.ledger.some((r) => r.referenceId === t.id)));
  const ol = await call(owner.token, 'GET', '/production/inventory/ledger?take=500');
  check('Owner consolidated log has more rows than Nedra log', ol.data.length > nl.data.length, { owner: ol.data.length, nedra: nl.data.length });
});

section('rf03', async () => {
  console.log('\nRF-03 — Bhramanwada location tabs / consolidated view');
  const { owner, bhr, nedra, loc } = ctx;
  const sb = await call(bhr.token, 'GET', '/production/inventory/location-summary');
  check('Bhramanwada operator gets location summary', sb.status === 200 && !sb.data.restricted, sb.status);
  const codes = (sb.data.locations || []).map((l) => l.code);
  check('tabs: Bhramanwada, Nedra, Godown in that order', codes.slice(0, 3).join(',') === 'BHRAMANWADA,NEDRA,INHOUSE', codes);
  const tableTotal = async (token, l) => {
    const r = await call(token, 'GET', `/production/inventory/by-product${l ? `?locationId=${l}` : ''}`);
    return Math.round(r.data.reduce((s, p) => s + (p.totalKg || 0) + (p.allocatedKg || 0), 0) * 1000) / 1000;
  };
  for (const l of sb.data.locations) {
    const t = await tableTotal(bhr.token, l.locationId);
    check(`${l.code} tab total (${l.totalKg}) = product table total (${t})`, Math.abs(t - l.totalKg) < 0.01);
  }
  const all = await tableTotal(bhr.token);
  check(`consolidated total (${sb.data.consolidated.totalKg}) = product table "All" (${all})`, Math.abs(all - sb.data.consolidated.totalKg) < 0.01);
  const sum = sb.data.locations.reduce((s, l) => s + l.totalKg, 0);
  check('consolidated = sum of location tabs', Math.abs(sum - sb.data.consolidated.totalKg) < 0.01, { sum, c: sb.data.consolidated.totalKg });
  const ned = sb.data.locations.find((l) => l.code === 'NEDRA');
  const bh = sb.data.locations.find((l) => l.code === 'BHRAMANWADA');
  check('pending transfer shown as Nedra incoming / Bhramanwada dispatched, not in totals', ned.incomingTransitKg > 0 && bh.outgoingTransitKg > 0, { ned, bh });
  const sn = await call(nedra.token, 'GET', '/production/inventory/location-summary');
  check('Nedra summary contains only Nedra and no consolidated figure', sn.data.restricted && sn.data.locations.length === 1 && sn.data.locations[0].code === 'NEDRA' && sn.data.consolidated === null, sn.data);
  const so = await call(owner.token, 'GET', '/production/inventory/location-summary');
  check('Owner sees the same tabs as Bhramanwada', JSON.stringify(so.data.locations.map((l) => l.code)) === JSON.stringify(codes));
  // Viewing never grants editing
  const anyNedraInward = (await call(owner.token, 'GET', `/production/inwards?locationId=${loc.NEDRA}`)).data[0];
  const e = await call(bhr.token, 'PATCH', `/production/inwards/${anyNedraInward.id}`, { remarks: 'view≠edit' });
  check('Bhramanwada viewing Nedra tab still cannot edit Nedra data → 403', e.status === 403, e.status);
});

section('conc', async () => {
  console.log('\nRF-06 foundation — atomic stock updates under concurrency');
  const { nedra, loc } = ctx;
  const inw = (await call(nedra.token, 'GET', '/production/inwards')).data[0];
  const bal = async () =>
    ((await call(nedra.token, 'GET', `/production/inventory/balances?stockCategory=RAW_MATERIAL&productId=${inw.productId}`)).data[0] || {}).quantityKg || 0;
  const before = await bal();
  const rs = await Promise.all(
    Array.from({ length: 15 }, (_, i) =>
      call(nedra.token, 'POST', '/production/inwards', {
        supplierId: inw.supplierId, inwardDate: new Date().toISOString().slice(0, 10), truckNumber: `CONC-${i}`, productId: inw.productId,
        numberOfBags: 1, weight: 1, unit: 'KG', inwardTypeId: inw.inwardTypeId, locationId: loc.NEDRA,
      }),
    ),
  );
  const after = await bal();
  check('15 parallel inwards all succeed (no number collisions)', rs.every((r) => r.status === 201), [...new Set(rs.map((r) => r.status))]);
  check('balance rises by exactly 15 kg (no lost update)', Math.abs(after - before - 15) < 0.001, { before, after });

  // Two parallel runs that together exceed available stock: exactly one may succeed.
  const avail = await bal();
  const q = Math.floor(avail * 0.6);
  const mk = () =>
    call(nedra.token, 'POST', '/production/runs', {
      plantId: loc.NEDRA, processType: 'CLEANING', productId: inw.productId, stockCategory: 'NORMAL_RAW_MATERIAL', quantity: q, unit: 'KG',
      startDate: new Date().toISOString().slice(0, 10),
    });
  const [a, b] = await Promise.all([mk(), mk()]);
  const okCount = [a, b].filter((r) => r.status < 300).length;
  const left = await bal();
  check('two parallel over-drawing runs: exactly one succeeds', okCount === 1, [a.status, b.status, a.data?.message, b.data?.message]);
  check('raw stock never negative and equals available − one run', left >= 0 && Math.abs(left - (avail - q)) < 0.001, { avail, q, left });
  // Clean up the run we just started so later sections see the original stock.
  const ok = [a, b].find((r) => r.status < 300);
  if (ok?.data?.id) {
    const del = await call(ctx.owner.token, 'POST', `/production/runs/${ok.data.id}/delete`, { reason: 'API test cleanup' });
    check('test run deleted (stock returned)', del.status < 300 && Math.abs((await bal()) - avail) < 0.001, del.status);
  }
});

(async () => {
  ctx.owner = await login('admin@ems.com');
  ctx.bhr = await login('bhramanwada.prod@ems.com');
  ctx.nedra = await login('nedra.prod@ems.com');
  const locs = await call(ctx.owner.token, 'GET', '/production/masters/locations');
  ctx.loc = Object.fromEntries(locs.data.map((l) => [l.code, l.id]));
  for (const [name, fn] of Object.entries(sections)) {
    if (only.length && !only.includes(name)) continue;
    try {
      await fn();
    } catch (e) {
      failed++;
      failures.push(`${name}: crashed ${e.message}`);
      console.log(`  ✘ ${name} crashed: ${e.stack}`);
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failures.length) console.log('Failures:\n - ' + failures.join('\n - '));
  process.exit(failed ? 1 : 0);
})();
