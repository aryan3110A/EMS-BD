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
  const all = await call(owner.token, 'GET', '/production/inventory/ledger?take=500');
  check('consolidated log (all locations): no in-transit bookkeeping rows', all.status === 200 && all.data.length > 0 && all.data.every((r) => r.stockCategory !== 'STOCK_IN_TRANSIT'), all.data?.filter((r) => r.stockCategory === 'STOCK_IN_TRANSIT').length);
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

section('rf05', async () => {
  console.log('\nRF-05/06 — transfers: receiver-only acceptance, no double dispatch / accept, no negative stock');
  const { owner, bhr, nedra, loc } = ctx;
  const today = new Date().toISOString().slice(0, 10);
  const prods = (await call(owner.token, 'GET', '/production/inventory/by-product')).data;
  const nssId = prods.find((p) => p.productCode === 'NSS').productId;
  const raw = async (l) =>
    ((await call(owner.token, 'GET', `/production/inventory/balances?stockCategory=RAW_MATERIAL&productId=${nssId}&locationId=${l}`)).data[0] || {}).quantityKg || 0;
  const transit = async (l) =>
    ((await call(owner.token, 'GET', `/production/inventory/balances?stockCategory=STOCK_IN_TRANSIT&productId=${nssId}&locationId=${l}`)).data[0] || {}).quantityKg || 0;

  const b0 = await raw(loc.BHRAMANWADA);
  const n0 = await raw(loc.NEDRA);
  const t0 = await transit(loc.NEDRA);

  const over = await call(bhr.token, 'POST', '/production/transfers', {
    transferDate: today, sourceLocationId: loc.BHRAMANWADA, destLocationId: loc.NEDRA, stockCategory: 'RAW_MATERIAL', productId: nssId, quantity: b0 + 1000, unit: 'KG',
  });
  check('transfer above available stock is refused', over.status === 400, over.data?.message);
  const same = await call(bhr.token, 'POST', '/production/transfers', {
    transferDate: today, sourceLocationId: loc.BHRAMANWADA, destLocationId: loc.BHRAMANWADA, stockCategory: 'RAW_MATERIAL', productId: nssId, quantity: 1, unit: 'KG',
  });
  check('source = destination is refused', same.status === 400);
  const resv = await call(bhr.token, 'POST', '/production/transfers', {
    transferDate: today, sourceLocationId: loc.BHRAMANWADA, destLocationId: loc.NEDRA, stockCategory: 'PROCESSED_RESERVED', productId: nssId, quantity: 1, unit: 'KG',
  });
  check('reserved stock cannot be transferred', resv.status === 400);

  const cr = await call(bhr.token, 'POST', '/production/transfers', {
    transferDate: today, sourceLocationId: loc.BHRAMANWADA, destLocationId: loc.NEDRA, stockCategory: 'RAW_MATERIAL', productId: nssId, quantity: 1000, unit: 'KG', numberOfBags: 20,
  });
  check('Bhramanwada creates a 1,000 kg transfer to Nedra with 20 bags', cr.status === 201 && cr.data.numberOfBags === 20, cr.data);
  const id = cr.data.id;
  const listN = (await call(nedra.token, 'GET', '/production/transfers')).data;
  check('Nedra cannot dispatch the Bhramanwada draft (flag)', listN.find((t) => t.id === id)?.canDispatch === false);
  const nd = await call(nedra.token, 'POST', `/production/transfers/${id}/dispatch`);
  check('Nedra API bypass: dispatch Bhramanwada transfer → 403', nd.status === 403, nd.status);

  const [d1, d2] = await Promise.all([
    call(bhr.token, 'POST', `/production/transfers/${id}/dispatch`),
    call(bhr.token, 'POST', `/production/transfers/${id}/dispatch`),
  ]);
  check('double dispatch (parallel): exactly one succeeds', [d1, d2].filter((r) => r.status < 300).length === 1, [d1.status, d2.status]);
  check('source deducted exactly once', Math.abs((await raw(loc.BHRAMANWADA)) - (b0 - 1000)) < 0.001);
  check('destination NOT increased before acceptance', Math.abs((await raw(loc.NEDRA)) - n0) < 0.001);
  check('in transit to Nedra +1,000', Math.abs((await transit(loc.NEDRA)) - (t0 + 1000)) < 0.001);
  const nInv = (await call(nedra.token, 'GET', '/production/inventory/by-product')).data.find((p) => p.productId === nssId);
  check('Nedra inventory: raw unchanged, shown as incoming in transit', Math.abs(nInv.rawKg - n0) < 0.001 && nInv.incomingTransitKg >= 1000, nInv);
  const bInv = (await call(bhr.token, 'GET', `/production/inventory/by-product?locationId=${loc.BHRAMANWADA}`)).data.find((p) => p.productId === nssId);
  check('Bhramanwada inventory shows it as dispatched in transit', bInv.outgoingTransitKg >= 1000, bInv);

  const bl = (await call(bhr.token, 'GET', '/production/transfers')).data.find((t) => t.id === id);
  check('sender sees no Accept (canAccept=false)', bl.canAccept === false);
  const ba = await call(bhr.token, 'POST', `/production/transfers/${id}/receive`);
  check('sender API bypass: Bhramanwada accepts own transfer → 403', ba.status === 403, ba.status);
  check('receiver sees Accept (canAccept=true)', (await call(nedra.token, 'GET', '/production/transfers')).data.find((t) => t.id === id)?.canAccept === true);

  const [a1, a2] = await Promise.all([
    call(nedra.token, 'POST', `/production/transfers/${id}/receive`),
    call(nedra.token, 'POST', `/production/transfers/${id}/receive`),
  ]);
  check('double accept (parallel): exactly one succeeds', [a1, a2].filter((r) => r.status < 300).length === 1, [a1.status, a2.status, a1.data?.message, a2.data?.message]);
  const a3 = await call(owner.token, 'POST', `/production/transfers/${id}/receive`);
  check('accepting again later is refused', a3.status === 400, a3.status);
  check('destination increased exactly once', Math.abs((await raw(loc.NEDRA)) - (n0 + 1000)) < 0.001);
  check('in transit cleared', Math.abs((await transit(loc.NEDRA)) - t0) < 0.001);
  const done = (await call(owner.token, 'GET', '/production/transfers')).data.find((t) => t.id === id);
  check('receiver and time recorded; dispatcher recorded', done.status === 'RECEIVED' && done.receivedBy?.name && done.receivedDate && done.dispatchedBy?.name, {
    s: done.status, r: done.receivedBy, d: done.dispatchedBy,
  });
  const inwards = (await call(nedra.token, 'GET', '/production/inwards')).data;
  const auto = inwards.find((i) => i.id === done.linkedInwardId);
  check('auto inward created under "Internal Transfer", marked system generated', auto && auto.supplier?.code === 'INTERNAL-TRANSFER' && auto.systemGenerated && auto.numberOfBags === 20, auto && { s: auto.supplier, g: auto.systemGenerated });
  const ed = await call(owner.token, 'PATCH', `/production/inwards/${done.linkedInwardId}`, { weight: 1 });
  check('auto inward cannot be edited (even by Owner)', ed.status === 400, ed.data?.message);
  const sup = (await call(owner.token, 'GET', '/production/masters/suppliers')).data;
  check('"Internal Transfer" party hidden from the normal supplier list', !sup.some((x) => x.code === 'INTERNAL-TRANSFER'));

  // Existing transfer created before this release (no dispatcher recorded) — Nedra accepts it.
  const legacy = (await call(nedra.token, 'GET', '/production/transfers')).data.find((t) => t.transferNumber === 'TRF-2026-00002');
  if (legacy && legacy.status === 'IN_TRANSIT') {
    check('legacy TRF-2026-00002: Bhramanwada cannot accept', (await call(bhr.token, 'POST', `/production/transfers/${legacy.id}/receive`)).status === 403);
    const n1 = await raw(loc.NEDRA);
    const la = await call(nedra.token, 'POST', `/production/transfers/${legacy.id}/receive`);
    check('legacy TRF-2026-00002: Nedra accepts, +10,000 kg once', la.status < 300 && Math.abs((await raw(loc.NEDRA)) - (n1 + legacy.quantityKg)) < 0.001, la.data?.message);
    check('all in-transit to Nedra cleared after legacy acceptance', Math.abs(await transit(loc.NEDRA)) < 0.001);
  }

  // Concurrent dispatches that together exceed stock: no negative balance.
  const avail = await raw(loc.NEDRA);
  const q = Math.floor(avail * 0.6);
  const mk = () => call(nedra.token, 'POST', '/production/transfers', {
    transferDate: today, sourceLocationId: loc.NEDRA, destLocationId: loc.BHRAMANWADA, stockCategory: 'RAW_MATERIAL', productId: nssId, quantity: q, unit: 'KG',
  });
  const x = await mk();
  const y = await mk();
  const [dx, dy] = await Promise.all([
    call(nedra.token, 'POST', `/production/transfers/${x.data.id}/dispatch`),
    call(nedra.token, 'POST', `/production/transfers/${y.data.id}/dispatch`),
  ]);
  check('two drafts over-drawing stock: only one dispatch succeeds', [dx, dy].filter((r) => r.status < 300).length === 1, [dx.status, dy.status, dx.data?.message, dy.data?.message]);
  const left = await raw(loc.NEDRA);
  check('source never negative', left >= 0 && Math.abs(left - (avail - q)) < 0.001, { avail, q, left });
  const failedDraft = [x, y][[dx, dy].findIndex((r) => r.status >= 300)];
  const fd = (await call(owner.token, 'GET', '/production/transfers')).data.find((t) => t.id === failedDraft.data.id);
  check('failed dispatch left its transfer as DRAFT (rolled back)', fd.status === 'DRAFT', fd.status);
});

section('rf13', async () => {
  console.log('\nRF-13 — "Cleaning + Hulling + Sortex" label (logic unchanged)');
  const runs = (await call(ctx.owner.token, 'GET', '/production/runs')).data;
  const hs = runs.find((r) => r.processType === 'HULLING_SORTEX');
  check('fixture: a HULLING_SORTEX run exists', !!hs);
  if (hs) {
    const d = await call(ctx.owner.token, 'GET', `/production/runs/${hs.id}`);
    check('stored process type unchanged (HULLING_SORTEX)', d.data.processType === 'HULLING_SORTEX');
    check('summary label is "Cleaning + Hulling + Sortex"', d.data.summary.stage2.processType === 'Cleaning + Hulling + Sortex', d.data.summary.stage2.processType);
  }
});

section('rf10', async () => {
  console.log('\nRF-10 — roasted products RNSS / RHSS');
  const prods = (await call(ctx.owner.token, 'GET', '/masters/products')).data;
  for (const [code, name] of [['RNSS', 'Roasted Natural Sesame Seeds'], ['RHSS', 'Roasted Hulled Sesame Seeds']]) {
    const p = prods.find((x) => x.code === code);
    check(`${code} exists, active, named "${name}"`, p && p.isActive && p.name === name, p);
    check(`${code} has a NORMAL variant (selectable in contracts)`, p && (p.variants || []).some((v) => v.code === 'NORMAL'), p?.variants);
    check(`${code} is a separate product from NSS / HSS`, p && !['NSS', 'HSS'].includes(p.code));
  }
  const thss = prods.find((x) => x.code === 'THSS');
  check('legacy THSS left untouched (inactive)', !thss || thss.isActive === false);
});

section('rf11', async () => {
  console.log('\nRF-11 — direct inward of roasted products (finished stock, no production)');
  const { owner, bhr, nedra, loc } = ctx;
  const today = new Date().toISOString().slice(0, 10);
  const prods = (await call(owner.token, 'GET', '/masters/products')).data;
  const rnss = prods.find((p) => p.code === 'RNSS');
  const rhss = prods.find((p) => p.code === 'RHSS');
  const sup = (await call(owner.token, 'GET', '/production/masters/suppliers')).data[0];
  const type = (await call(owner.token, 'GET', '/production/masters/inward-types')).data[0];
  const runsBefore = (await call(owner.token, 'GET', '/production/runs')).data.length;
  const mkInward = (token, productId, locationId, weight) =>
    call(token, 'POST', '/production/inwards', {
      supplierId: sup.id, inwardDate: today, truckNumber: 'RST-1', productId, numberOfBags: 40, weight, unit: 'KG', inwardTypeId: type.id, locationId,
    });
  const r1 = await mkInward(bhr.token, rnss.id, loc.BHRAMANWADA, 2000);
  check('Bhramanwada inwards 2,000 kg RNSS', r1.status === 201, r1.data);
  const r2 = await mkInward(nedra.token, rhss.id, loc.NEDRA, 1500);
  check('Nedra inwards 1,500 kg RHSS', r2.status === 201, r2.data);
  ctx.rnssInward = r1.data;
  ctx.rhssInward = r2.data;
  const inv = async (token, l, pid) => (await call(token, 'GET', `/production/inventory/by-product?locationId=${l}`)).data.find((p) => p.productId === pid) || {};
  const b = await inv(bhr.token, loc.BHRAMANWADA, rnss.id);
  check('RNSS appears as finished (processed, unassigned) stock — not raw', b.processedKg === 2000 && (b.rawKg || 0) === 0, b);
  const n = await inv(nedra.token, loc.NEDRA, rhss.id);
  check('RHSS appears as finished stock at Nedra', n.processedKg === 1500 && (n.rawKg || 0) === 0, n);
  check('no production run was created', (await call(owner.token, 'GET', '/production/runs')).data.length === runsBefore);
  const lots = (await call(owner.token, 'GET', '/production/processed-lots')).data;
  const lot = lots.find((l) => l.lotNumber === `${r1.data.inwardNumber}-LOT`);
  check('lot traceable to the inward number, source PURCHASED, at Bhramanwada', lot && lot.productionSource === 'PURCHASED' && lot.plantId === loc.BHRAMANWADA && lot.availableKg === 2000, lot);
  const fs = (await call(owner.token, 'GET', `/production/fulfilment/processed-stock?productId=${rnss.id}`)).data;
  check('RNSS immediately available for fulfilment', fs.totalAvailableKg >= 2000, fs.totalAvailableKg);
  const nl = (await call(nedra.token, 'GET', '/production/inventory/ledger?take=50')).data;
  check('Nedra log shows the RHSS inward as processed stock in', nl.some((r) => r.referenceId === r2.data.id && r.stockCategory === 'PROCESSED_AVAILABLE' && r.quantityInKg === 1500));
  const nlots = (await call(nedra.token, 'GET', '/production/processed-lots')).data;
  check('Nedra sees only Nedra processed lots', nlots.every((l) => l.plantId === loc.NEDRA) && nlots.some((l) => l.productId === rhss.id));

  // Edit while untouched: quantity correction moves the finished stock correctly.
  const e1 = await call(bhr.token, 'PATCH', `/production/inwards/${r1.data.id}`, { weight: 2100, unit: 'KG' });
  check('untouched roasted inward can be corrected (2,000 → 2,100)', e1.status === 200, e1.data);
  const b2 = await inv(bhr.token, loc.BHRAMANWADA, rnss.id);
  check('finished stock now 2,100 (no double count)', b2.processedKg === 2100, b2);
  // Transfer part of the lot → lot used → stock fields locked.
  const lotAfter = (await call(owner.token, 'GET', '/production/processed-lots')).data.find((l) => l.lotNumber === `${r1.data.inwardNumber}-LOT`);
  const tr = await call(bhr.token, 'POST', '/production/transfers', {
    transferDate: today, sourceLocationId: loc.BHRAMANWADA, destLocationId: loc.NEDRA, stockCategory: 'PROCESSED_AVAILABLE', productId: rnss.id, processedLotId: lotAfter.id, quantity: 100, unit: 'KG',
  });
  check('processed RNSS lot transfer created', tr.status === 201, tr.data);
  const wrongPlant = await call(nedra.token, 'POST', '/production/transfers', {
    transferDate: today, sourceLocationId: loc.NEDRA, destLocationId: loc.BHRAMANWADA, stockCategory: 'PROCESSED_AVAILABLE', productId: rnss.id, processedLotId: lotAfter.id, quantity: 1, unit: 'KG',
  });
  check('lot from another plant cannot be transferred from Nedra', wrongPlant.status === 400, wrongPlant.data?.message);
  await call(bhr.token, 'POST', `/production/transfers/${tr.data.id}/dispatch`);
  const e2 = await call(bhr.token, 'PATCH', `/production/inwards/${r1.data.id}`, { weight: 50, unit: 'KG' });
  check('roasted inward locked for quantity once its lot is used', e2.status === 400, e2.data?.message);
  const e3 = await call(bhr.token, 'PATCH', `/production/inwards/${r1.data.id}`, { truckNumber: 'RST-1-FIX' });
  check('…but truck / date / remarks can still be edited', e3.status === 200, e3.status);
  const acc = await call(nedra.token, 'POST', `/production/transfers/${tr.data.id}/receive`);
  check('Nedra accepts the RNSS transfer', acc.status < 300, acc.data?.message);
  const n2 = await inv(nedra.token, loc.NEDRA, rnss.id);
  check('RNSS arrives at Nedra as finished stock (100 kg)', n2.processedKg === 100, n2);
  const b3 = await inv(bhr.token, loc.BHRAMANWADA, rnss.id);
  check('Bhramanwada RNSS finished stock reduced to 2,000', b3.processedKg === 2000, b3);
});

section('rf09', async () => {
  console.log('\nRF-09 — roasting production (scenarios A–D)');
  const { owner, bhr, nedra, loc } = ctx;
  const B = loc.BHRAMANWADA;
  const today = new Date().toISOString().slice(0, 10);
  const prods = (await call(owner.token, 'GET', '/masters/products')).data;
  const P = Object.fromEntries(prods.map((p) => [p.code, p]));
  const wtC = (await call(owner.token, 'GET', '/production/masters/wastage-types?stage=CLEANING')).data[0];
  const wtH = (await call(owner.token, 'GET', '/production/masters/wastage-types?stage=HULLING')).data[0];
  const bal = async (code, cat, l = B) =>
    ((await call(owner.token, 'GET', `/production/inventory/balances?stockCategory=${cat}&productId=${P[code].id}&locationId=${l}`)).data[0] || {}).quantityKg || 0;
  const lotsOf = async (code, l = B) =>
    (await call(owner.token, 'GET', '/production/processed-lots')).data.filter((x) => x.productId === P[code].id && x.plantId === l);
  const lotSum = async (code, l = B) => (await lotsOf(code, l)).reduce((s, x) => s + x.availableKg, 0);
  const start = (token, body) => call(token, 'POST', '/production/runs', { plantId: B, unit: 'KG', startDate: today, stockCategory: 'NORMAL_RAW_MATERIAL', ...body });
  const clean = (id, out, waste) => call(bhr.token, 'POST', `/production/runs/${id}/cleaning`, { actualCleanedOutputKg: out, lines: waste ? [{ wastageTypeId: wtC.id, quantity: waste, unit: 'KG' }] : [] });
  const stage2 = (id, out, waste) => call(bhr.token, 'POST', `/production/runs/${id}/hulling`, { actualProcessedOutputKg: out, lines: waste ? [{ wastageTypeId: wtH.id, quantity: waste, unit: 'KG' }] : [] });
  const roast = (token, id, out) => call(token, 'POST', `/production/runs/${id}/roasting`, { actualRoastedOutputKg: out });
  const finalise = (id) => call(bhr.token, 'POST', `/production/runs/${id}/finalise`, {});
  const detail = async (id) => (await call(owner.token, 'GET', `/production/runs/${id}`)).data;

  // ── Negative: stages cannot be skipped / wrong inputs
  const neg = [
    ['Roasting-only on raw NSS refused (cannot skip cleaning + sortex)', { productId: P.NSS.id, processType: 'ROASTING', quantity: 10 }],
    ['Roasting-only on raw HSS refused (not sortexed)', { productId: P.HSS.id, processType: 'ROASTING', quantity: 10 }],
    ['Cleaning + Sortex + Roasting on HSS refused (needs raw NSS)', { productId: P.HSS.id, processType: 'CLEANING_SORTEX_ROASTING', quantity: 10 }],
    ['Sortex + Roasting on raw NSS refused (needs cleaned NSS or HSS)', { productId: P.NSS.id, processType: 'SORTEX_ROASTING', quantity: 10 }],
    ['Roasted product (RNSS) cannot be a production input', { productId: P.RNSS.id, processType: 'CLEANING', quantity: 10 }],
  ];
  for (const [name, body] of neg) {
    const r = await start(bhr.token, body);
    check(name, r.status === 400, [r.status, r.data?.message]);
  }

  const wipC0 = await bal('NSS', 'WIP_CLEANING');
  const wipH0 = await bal('NSS', 'WIP_HULLING');
  const nssRaw0 = await bal('NSS', 'RAW_MATERIAL');
  const hssRaw0 = await bal('HSS', 'RAW_MATERIAL');
  const hssLots0 = await lotSum('HSS');
  const nssSortexLots0 = await lotSum('NSS-SORTEXED');
  const rnss0 = await lotSum('RNSS');
  const rhss0 = await lotSum('RHSS');

  // ── Scenario A: raw NSS → Cleaning + Sortex + Roasting → RNSS
  const a = await start(bhr.token, { productId: P.NSS.id, processType: 'CLEANING_SORTEX_ROASTING', quantity: 1000 });
  check('A: run started (raw NSS, Cleaning + Sortex + Roasting)', a.status === 201, a.data?.message);
  check('A: raw NSS deducted 1,000', Math.abs((await bal('NSS', 'RAW_MATERIAL')) - (nssRaw0 - 1000)) < 0.001);
  const fa0 = await finalise(a.data.id);
  check('A: cannot finalise before the stages are done', fa0.status === 400);
  check('A: cleaning', (await clean(a.data.id, 980, 20)).status < 300);
  check('A: stage 2 (sortex)', (await stage2(a.data.id, 950, 30)).status < 300);
  let d = await detail(a.data.id);
  check('A: status ROASTING IN PROGRESS, roasting input = sortex output (950)', d.status === 'ROASTING_IN_PROGRESS' && d.roastingInputKg === 950, { s: d.status, r: d.roastingInputKg });
  check('A: intermediate NSS – Sortexed NOT added to stock', Math.abs((await lotSum('NSS-SORTEXED')) - nssSortexLots0) < 0.001);
  check('A: finalise refused before roasting', (await finalise(a.data.id)).status === 400);
  check('A: roasting output above input refused', (await roast(bhr.token, a.data.id, 951)).status === 400);
  check('A: Nedra cannot submit roasting on a Bhramanwada run → 403', (await roast(nedra.token, a.data.id, 900)).status === 403);
  const [ra1, ra2] = await Promise.all([roast(bhr.token, a.data.id, 900), roast(bhr.token, a.data.id, 900)]);
  check('A: double roasting submit → exactly one accepted', [ra1, ra2].filter((r) => r.status < 300).length === 1, [ra1.status, ra2.status]);
  d = await detail(a.data.id);
  check('A: loss = input − output = 50 (entered output, no fixed %)', d.roastingLossKg === 50 && d.summary.stage3.lossKg === 50, d.roastingLossKg);
  const fa = await finalise(a.data.id);
  check('A: finalised', fa.status < 300, fa.data?.message);
  check('A: RNSS +900 finished stock at Bhramanwada', Math.abs((await lotSum('RNSS')) - (rnss0 + 900)) < 0.001);
  d = await detail(a.data.id);
  check('A: summary stage 3 = Roasting 950 → 900 RNSS', d.summary.stage3.inputKg === 950 && d.summary.stage3.outputKg === 900 && /Roasted Natural/.test(d.summary.final.finalProduct), d.summary.stage3);
  check('A: WIP back to baseline (no WIP left behind)', Math.abs((await bal('NSS', 'WIP_CLEANING')) - wipC0) < 0.001 && Math.abs((await bal('NSS', 'WIP_HULLING')) - wipH0) < 0.001, {
    c: await bal('NSS', 'WIP_CLEANING'), h: await bal('NSS', 'WIP_HULLING'), wipC0, wipH0,
  });

  // ── Scenario B: raw NSS → Cleaning + Hulling + Sortex + Roasting → RHSS (no HSS in stock)
  const b = await start(bhr.token, { productId: P.NSS.id, processType: 'CLEANING_HULLING_SORTEX_ROASTING', quantity: 1000 });
  check('B: run started', b.status === 201, b.data?.message);
  await clean(b.data.id, 990, 10);
  await stage2(b.data.id, 700, 290);
  d = await detail(b.data.id);
  check('B: intermediate HSS shown as not stocked', /not added to stock/.test(d.summary.stage2.outputProduct) && /Hulled/.test(d.summary.stage2.outputProduct), d.summary.stage2.outputProduct);
  check('B: HSS stock unchanged after hulling (no intermediate HSS)', Math.abs((await lotSum('HSS')) - hssLots0) < 0.001 && Math.abs((await bal('HSS', 'RAW_MATERIAL')) - hssRaw0) < 0.001);
  await roast(bhr.token, b.data.id, 680);
  check('B: finalised', (await finalise(b.data.id)).status < 300);
  check('B: RHSS +680; HSS still unchanged', Math.abs((await lotSum('RHSS')) - (rhss0 + 680)) < 0.001 && Math.abs((await lotSum('HSS')) - hssLots0) < 0.001);

  // ── Scenario C: existing (raw/purchased) HSS → Sortex + Roasting → RHSS
  const c = await start(bhr.token, { productId: P.HSS.id, processType: 'SORTEX_ROASTING', quantity: 500 });
  check('C: run started (HSS, Sortex + Roasting)', c.status === 201, c.data?.message);
  d = await detail(c.data.id);
  check('C: cleaning stage skipped (Stage 2 in progress)', d.status === 'HULLING_IN_PROGRESS' && d.summary.stage1.performed === false, d.status);
  check('C: cleaning submit refused', (await clean(c.data.id, 500, 0)).status === 400);
  check('C: back-to-stage-1 refused (no cleaning stage)', (await call(bhr.token, 'POST', `/production/runs/${c.data.id}/back-to-stage-1`, { reason: 't' })).status === 400);
  await stage2(c.data.id, 480, 20);
  await roast(bhr.token, c.data.id, 470);
  check('C: finalised', (await finalise(c.data.id)).status < 300);
  check('C: RHSS +470 (total +1,150)', Math.abs((await lotSum('RHSS')) - (rhss0 + 1150)) < 0.001);
  check('C: HSS raw deducted 500', Math.abs((await bal('HSS', 'RAW_MATERIAL')) - (hssRaw0 - 500)) < 0.001);

  // ── Scenario D1: NSS already cleaned + sortexed → Roasting → RNSS
  const s1 = await start(bhr.token, { productId: P.NSS.id, processType: 'SORTEX', quantity: 600 });
  await clean(s1.data.id, 600, 0);
  await stage2(s1.data.id, 590, 10);
  await finalise(s1.data.id);
  const sortexLot = (await lotsOf('NSS-SORTEXED')).find((l) => l.productionRunId === s1.data.id);
  check('D1 fixture: NSS – Sortexed lot of 590 kg', sortexLot && sortexLot.availableKg === 590, sortexLot);
  const d1 = await start(bhr.token, { productId: P['NSS-SORTEXED'].id, processType: 'ROASTING', stockCategory: 'EXISTING_PROCESSED_STOCK', processedLotId: sortexLot.id, quantity: 300 });
  check('D1: Roasting-only run started from the sortexed lot', d1.status === 201, d1.data?.message);
  d = await detail(d1.data.id);
  check('D1: goes straight to Stage 3 (stages 1–2 not performed)', d.status === 'ROASTING_IN_PROGRESS' && d.roastingInputKg === 300 && !d.summary.stage1.performed && !d.summary.stage2.performed, d.status);
  check('D1: stage 2 submit refused', (await stage2(d1.data.id, 300, 0)).status === 400);
  await roast(bhr.token, d1.data.id, 290);
  check('D1: finalised', (await finalise(d1.data.id)).status < 300);
  check('D1: RNSS +290; sortexed lot 590 → 290', Math.abs((await lotSum('RNSS')) - (rnss0 + 1190)) < 0.001 && (await lotsOf('NSS-SORTEXED')).find((l) => l.id === sortexLot.id).availableKg === 290);

  // ── Scenario D2: sortexed (processed) HSS lot → Roasting → RHSS
  const s2 = await start(bhr.token, { productId: P.HSS.id, processType: 'SORTEX', quantity: 400 });
  await clean(s2.data.id, 400, 0);
  await stage2(s2.data.id, 390, 10);
  await finalise(s2.data.id);
  const hssLot = (await lotsOf('HSS')).find((l) => l.productionRunId === s2.data.id);
  check('D2 fixture: processed HSS lot 390 kg', hssLot && hssLot.availableKg === 390, hssLot);
  const nedraTry = await start(nedra.token, { plantId: loc.NEDRA, productId: P.HSS.id, processType: 'ROASTING', stockCategory: 'EXISTING_PROCESSED_STOCK', processedLotId: hssLot.id, quantity: 10 });
  check('plant rule: Nedra cannot roast a Bhramanwada lot', nedraTry.status === 400 || nedraTry.status === 403, nedraTry.status);
  const d2 = await start(bhr.token, { productId: P.HSS.id, processType: 'ROASTING', stockCategory: 'EXISTING_PROCESSED_STOCK', processedLotId: hssLot.id, quantity: 200 });
  check('D2: Roasting-only run from processed HSS', d2.status === 201, d2.data?.message);
  await roast(bhr.token, d2.data.id, 195);
  check('D2: finalised', (await finalise(d2.data.id)).status < 300);
  check('D2: RHSS +195 (total +1,345)', Math.abs((await lotSum('RHSS')) - (rhss0 + 1345)) < 0.001);

  // ── NSS – Cleaned → Sortex + Roasting (allowed), then delete the unfinished run → stock restored
  const cl = await start(bhr.token, { productId: P.NSS.id, processType: 'CLEANING', quantity: 300 });
  await clean(cl.data.id, 300, 0);
  await finalise(cl.data.id);
  const cleanedLot = (await lotsOf('NSS-CLEANED')).find((l) => l.productionRunId === cl.data.id);
  const sr = await start(bhr.token, { productId: P['NSS-CLEANED'].id, processType: 'SORTEX_ROASTING', stockCategory: 'EXISTING_PROCESSED_STOCK', processedLotId: cleanedLot.id, quantity: 300 });
  check('NSS – Cleaned → Sortex + Roasting allowed', sr.status === 201, sr.data?.message);
  const del = await call(owner.token, 'POST', `/production/runs/${sr.data.id}/delete`, { reason: 'test reversal' });
  check('deleting the unfinished roasting run restores the cleaned lot (300)', del.status < 300 && (await lotsOf('NSS-CLEANED')).find((l) => l.id === cleanedLot.id).availableKg === 300, del.data?.message);
  check('WIP for NSS-CLEANED back to 0 after delete', (await bal('NSS-CLEANED', 'WIP_HULLING')) < 0.001 && (await bal('NSS-CLEANED', 'WIP_CLEANING')) < 0.001);
  // Processed balance equals lot totals for roasted products
  for (const code of ['RNSS', 'RHSS', 'HSS', 'NSS-SORTEXED', 'NSS-CLEANED']) {
    const bl = await bal(code, 'PROCESSED_AVAILABLE');
    const ls = await lotSum(code);
    check(`${code}: processed balance (${bl}) = lot total (${ls})`, Math.abs(bl - ls) < 0.001);
  }
});

section('conc', async () => {
  console.log('\nRF-06 foundation — atomic stock updates under concurrency');
  const { nedra, loc } = ctx;
  // A raw (non-roasted, non-system) Nedra inward: its product is stocked as RAW_MATERIAL.
  const inw = (await call(nedra.token, 'GET', '/production/inwards')).data.find(
    (i) => !i.systemGenerated && !['RNSS', 'RHSS'].includes(i.product?.code),
  );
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

section('rf07', async () => {
  console.log('\nRF-07/08 — Local Sales (+ RF-12 roasted products)');
  const { owner, bhr, nedra, loc } = ctx;
  const B = loc.BHRAMANWADA;
  const today = new Date().toISOString().slice(0, 10);
  const prods = (await call(owner.token, 'GET', '/masters/products')).data;
  const P = Object.fromEntries(prods.map((p) => [p.code, p]));
  const bal = async (code, cat, l = B) =>
    ((await call(owner.token, 'GET', `/production/inventory/balances?stockCategory=${cat}&productId=${P[code].id}&locationId=${l}`)).data[0] || {}).quantityKg || 0;
  const lotById = async (id) => (await call(owner.token, 'GET', '/production/processed-lots')).data.find((x) => x.id === id);
  const sell = (token, body) => call(token, 'POST', '/local-sales', body);
  const key = () => `t-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const RUN = Date.now().toString(36);
  const partyA = `Local Trader A ${RUN}`;

  // ── Access
  const nAvail = await call(nedra.token, 'GET', '/local-sales/available');
  check('Nedra operator: Local Sales available → 403', nAvail.status === 403, nAvail.status);
  const nList = await call(nedra.token, 'GET', '/local-sales');
  check('Nedra operator: Local Sales history → 403', nList.status === 403, nList.status);
  let other = null;
  try { other = await login('production1@ems.com'); } catch { /* account may not exist locally */ }
  if (other) {
    const o = await call(other.token, 'GET', '/local-sales/available');
    check('user without Bhramanwada home (production1) → 403', o.status === 403, o.status);
  }
  const noAuth = await call(null, 'GET', '/local-sales/available');
  check('no token → 401', noAuth.status === 401, noAuth.status);

  const bAvail = await call(bhr.token, 'GET', '/local-sales/available');
  check('Bhramanwada operator sees available inventory', bAvail.status === 200, bAvail.status);
  check('Bhramanwada operator: only Bhramanwada stock offered', bAvail.data.locations.length === 1 && bAvail.data.locations[0].id === B &&
    [...bAvail.data.raw, ...bAvail.data.processed].every((r) => r.locationId === B), bAvail.data.locations);
  const oAvail = await call(owner.token, 'GET', '/local-sales/available');
  check('Owner may sell from every active location', oAvail.status === 200 && oAvail.data.locations.length >= 3, oAvail.data.locations?.length);

  // ── Raw sale fixture: a fresh NSS inward at Bhramanwada (lot reference = inward number)
  const anyInward = (await call(owner.token, 'GET', '/production/inwards')).data[0];
  const inw = await call(bhr.token, 'POST', '/production/inwards', {
    supplierId: anyInward.supplierId, inwardDate: today, truckNumber: 'TEST-LS', productId: P.NSS.id,
    numberOfBags: 20, weight: 1000, unit: 'KG', inwardTypeId: anyInward.inwardTypeId, locationId: B,
  });
  check('fixture inward 1,000 kg NSS at Bhramanwada', inw.status < 300, inw.data?.message);
  const raw0 = await bal('NSS', 'RAW_MATERIAL');
  const avail2 = (await call(bhr.token, 'GET', '/local-sales/available')).data;
  const nssRow = avail2.raw.find((r) => r.productId === P.NSS.id);
  const inwLot = nssRow?.lots.find((l) => l.inwardId === inw.data.id);
  check('new inward offered as a raw lot (1,000 kg)', inwLot && Math.abs(inwLot.remainingKg - 1000) < 0.001 && inwLot.lotReference === inw.data.inwardNumber, inwLot);

  const base = { productId: P.NSS.id, locationId: B, stockCategory: 'RAW_MATERIAL', inwardId: inw.data.id, unit: 'KG' };
  // ── Validation (required fields)
  const bad = [
    ['missing party refused', { ...base, quantity: 10, numberOfBags: 1 }],
    ['blank party refused', { ...base, quantity: 10, numberOfBags: 1, partyName: '   ' }],
    ['zero bags refused', { ...base, quantity: 10, numberOfBags: 0, partyName: 'X' }],
    ['missing bags refused', { ...base, quantity: 10, partyName: 'X' }],
    ['zero quantity refused', { ...base, quantity: 0, numberOfBags: 1, partyName: 'X' }],
    ['negative quantity refused', { ...base, quantity: -5, numberOfBags: 1, partyName: 'X' }],
    ['missing lot refused', { ...base, inwardId: undefined, quantity: 10, numberOfBags: 1, partyName: 'X' }],
    ['wastage / WIP category refused', { ...base, stockCategory: 'WIP_CLEANING', quantity: 10, numberOfBags: 1, partyName: 'X' }],
    ['lot of another product refused', { ...base, productId: P.HSS.id, quantity: 10, numberOfBags: 1, partyName: 'X' }],
    ['quantity above the lot refused', { ...base, quantity: 1000.5, numberOfBags: 1, partyName: 'X' }],
  ];
  for (const [name, body] of bad) {
    const r = await sell(bhr.token, body);
    check(name, r.status === 400, [r.status, r.data?.message]);
  }
  check('no stock moved by refused sales', Math.abs((await bal('NSS', 'RAW_MATERIAL')) - raw0) < 0.001);

  // ── Location bypass
  const toNedra = await sell(bhr.token, { ...base, locationId: loc.NEDRA, quantity: 1, numberOfBags: 1, partyName: 'X' });
  check('Bhramanwada operator cannot sell Nedra stock → 403', toNedra.status === 403, [toNedra.status, toNedra.data?.message]);
  const nSell = await sell(nedra.token, { ...base, quantity: 1, numberOfBags: 1, partyName: 'X' });
  check('Nedra operator cannot create a sale via API → 403', nSell.status === 403, nSell.status);

  // ── Successful raw sale
  const contracts0 = (await call(owner.token, 'GET', '/contracts')).data.length;
  const k1 = key();
  const s1 = await sell(bhr.token, { ...base, quantity: 250, numberOfBags: 5, partyName: partyA, remarks: 'cash', idempotencyKey: k1 });
  check('raw sale confirmed', s1.status < 300, s1.data?.message);
  check('transaction id LS-YYYY-NNNNN', /^LS-\d{4}-\d{5}$/.test(s1.data?.saleNumber || ''), s1.data?.saleNumber);
  check('sold by + date/time auto-filled', s1.data?.soldBy?.email === 'bhramanwada.prod@ems.com' && !!s1.data?.soldAt, s1.data?.soldBy);
  check('lot reference = inward number', s1.data?.lotReference === inw.data.inwardNumber);
  check('raw stock deducted 250', Math.abs((await bal('NSS', 'RAW_MATERIAL')) - (raw0 - 250)) < 0.001);
  // Duplicate submit with the same key → same sale, no second deduction
  const s1b = await sell(bhr.token, { ...base, quantity: 250, numberOfBags: 5, partyName: partyA, idempotencyKey: k1 });
  check('repeat submit (same key) returns the same sale', s1b.status < 300 && s1b.data?.id === s1.data?.id && s1b.data?.duplicate === true, s1b.data?.saleNumber);
  check('repeat submit did not deduct again', Math.abs((await bal('NSS', 'RAW_MATERIAL')) - (raw0 - 250)) < 0.001);
  // Parallel double-click (same key)
  const k2 = key();
  const par = await Promise.all([0, 1, 2].map(() => sell(bhr.token, { ...base, quantity: 100, numberOfBags: 2, partyName: 'Local Trader B', idempotencyKey: k2 })));
  const ids = new Set(par.filter((r) => r.status < 300).map((r) => r.data.id));
  check('3 parallel submits with one key → one sale', ids.size === 1 && par.every((r) => r.status < 300), par.map((r) => r.status));
  check('parallel submits deducted only once (100)', Math.abs((await bal('NSS', 'RAW_MATERIAL')) - (raw0 - 350)) < 0.001);
  // Ledger row
  const led = (await call(owner.token, 'GET', `/production/inventory/ledger?productId=${P.NSS.id}&locationId=${B}&take=50`)).data;
  const row = (Array.isArray(led) ? led : led.rows || []).find((r) => r.referenceId === s1.data.id);
  check('LOCAL_SALE ledger row at Bhramanwada (out 250)', row && row.txnType === 'LOCAL_SALE' && Math.abs(row.quantityOutKg - 250) < 0.001, row);
  // No contract created
  const contracts1 = (await call(owner.token, 'GET', '/contracts')).data.length;
  check('no contract created for a local sale (contract count unchanged)', Number.isInteger(contracts0) && contracts1 === contracts0, [contracts0, contracts1]);
  // Owner notified
  const notes = (await call(owner.token, 'GET', '/notifications')).data;
  const nRows = Array.isArray(notes) ? notes : notes?.data || notes?.rows || [];
  check('Owner notified of the sale', nRows.some((n) => n.type === 'LOCAL_SALE' && n.message.includes(s1.data.saleNumber)), nRows.slice(0, 2));
  const bNotes = (await call(bhr.token, 'GET', '/notifications')).data;
  const bRows = Array.isArray(bNotes) ? bNotes : bNotes?.data || bNotes?.rows || [];
  check('operator does not receive the Owner notification', !bRows.some((n) => n.type === 'LOCAL_SALE'));

  // Lot remaining now 650 — over-selling the lot in parallel: two 400 kg sales → exactly one
  const left = (await call(bhr.token, 'GET', '/local-sales/available')).data.raw.find((r) => r.productId === P.NSS.id)?.lots.find((l) => l.inwardId === inw.data.id);
  check('lot remaining = 1,000 − 350 = 650', left && Math.abs(left.remainingKg - 650) < 0.001, left);
  const race = await Promise.all([0, 1].map(() => sell(bhr.token, { ...base, quantity: 400, numberOfBags: 8, partyName: 'Race', idempotencyKey: key() })));
  check('two parallel 400 kg sales on a 650 kg lot → exactly one succeeds', race.filter((r) => r.status < 300).length === 1 && race.some((r) => r.status === 400), race.map((r) => [r.status, r.data?.message]));
  check('raw stock = start − 750, never negative', Math.abs((await bal('NSS', 'RAW_MATERIAL')) - (raw0 - 750)) < 0.001);

  // ── Processed / roasted (RF-12) sale: RNSS lot at Bhramanwada (direct roasted inward)
  const rInw = await call(bhr.token, 'POST', '/production/inwards', {
    supplierId: anyInward.supplierId, inwardDate: today, truckNumber: 'TEST-LS-R', productId: P.RNSS.id,
    numberOfBags: 10, weight: 500, unit: 'KG', inwardTypeId: anyInward.inwardTypeId, locationId: B,
  });
  check('fixture roasted inward RNSS 500 kg', rInw.status < 300, rInw.data?.message);
  const rAvail = (await call(bhr.token, 'GET', '/local-sales/available')).data;
  const rLot = rAvail.processed.find((l) => l.lotReference === `${rInw.data.inwardNumber}-LOT`);
  check('RNSS lot offered under processed stock', rLot && Math.abs(rLot.availableKg - 500) < 0.001, rLot);
  check('roasted product never offered as raw', !rAvail.raw.some((r) => ['RNSS', 'RHSS'].includes(r.productCode)));
  const rnss0 = await bal('RNSS', 'PROCESSED_AVAILABLE');
  const pBase = { productId: P.RNSS.id, locationId: B, stockCategory: 'PROCESSED_AVAILABLE', processedLotId: rLot.processedLotId, unit: 'KG' };
  const rawRnss = await sell(bhr.token, { ...pBase, stockCategory: 'RAW_MATERIAL', processedLotId: undefined, inwardId: rInw.data.id, quantity: 1, numberOfBags: 1, partyName: 'X' });
  check('RNSS as raw stock refused', rawRnss.status === 400, rawRnss.data?.message);
  const wrongProd = await sell(bhr.token, { ...pBase, productId: P.RHSS.id, quantity: 1, numberOfBags: 1, partyName: 'X' });
  check('RNSS lot cannot be sold as RHSS (exact product)', wrongProd.status === 400, wrongProd.data?.message);
  const sMt = await sell(bhr.token, { ...pBase, quantity: 0.2, unit: 'MT', numberOfBags: 4, partyName: 'Roast Buyer', idempotencyKey: key() });
  check('RNSS sale of 0.2 MT confirmed (= 200 kg)', sMt.status < 300 && Math.abs(sMt.data.quantityKg - 200) < 0.001, sMt.data?.message);
  check('RNSS lot 500 → 300', Math.abs(((await lotById(rLot.processedLotId))?.availableKg ?? -1) - 300) < 0.001);
  check('RNSS processed balance −200 (= lot total)', Math.abs((await bal('RNSS', 'PROCESSED_AVAILABLE')) - (rnss0 - 200)) < 0.001);
  const over = await sell(bhr.token, { ...pBase, quantity: 300.01, numberOfBags: 1, partyName: 'X', idempotencyKey: key() });
  check('selling more than the lot refused', over.status === 400, over.data?.message);
  const pRace = await Promise.all([0, 1].map(() => sell(bhr.token, { ...pBase, quantity: 200, numberOfBags: 4, partyName: 'Race P', idempotencyKey: key() })));
  check('two parallel 200 kg sales on a 300 kg lot → exactly one', pRace.filter((r) => r.status < 300).length === 1, pRace.map((r) => r.status));
  check('RNSS lot = 100 and balance = start − 400', Math.abs(((await lotById(rLot.processedLotId))?.availableKg ?? -1) - 100) < 0.001 &&
    Math.abs((await bal('RNSS', 'PROCESSED_AVAILABLE')) - (rnss0 - 400)) < 0.001);

  // ── Owner selling from Nedra
  const nAvailO = oAvail.data.processed.find((l) => l.locationId === loc.NEDRA) || oAvail.data.raw.find((r) => r.locationId === loc.NEDRA && r.lots.length);
  if (nAvailO) {
    const body = nAvailO.processedLotId
      ? { productId: nAvailO.productId, locationId: loc.NEDRA, stockCategory: 'PROCESSED_AVAILABLE', processedLotId: nAvailO.processedLotId }
      : { productId: nAvailO.productId, locationId: loc.NEDRA, stockCategory: 'RAW_MATERIAL', inwardId: nAvailO.lots[0].inwardId };
    const os = await sell(owner.token, { ...body, quantity: 1, unit: 'KG', numberOfBags: 1, partyName: 'Owner Nedra Sale', idempotencyKey: key() });
    check('Owner can sell from Nedra', os.status < 300, os.data?.message);
  }

  // ── History + filters
  const h = await call(bhr.token, 'GET', '/local-sales');
  check('history lists sales (newest first)', h.status === 200 && h.data.rows.length >= 4 && new Date(h.data.rows[0].soldAt) >= new Date(h.data.rows[h.data.rows.length - 1].soldAt), h.status);
  const hp = await call(bhr.token, 'GET', `/local-sales?productId=${P.RNSS.id}`);
  check('filter by product', hp.data.rows.length >= 2 && hp.data.rows.every((r) => r.productId === P.RNSS.id));
  const hparty = await call(bhr.token, 'GET', `/local-sales?party=${encodeURIComponent(partyA.toLowerCase())}`);
  check('filter by party (case-insensitive)', hparty.data.rows.length === 1 && hparty.data.rows[0].id === s1.data.id, hparty.data.rows.length);
  const hs = await call(bhr.token, 'GET', `/local-sales?search=${s1.data.saleNumber}`);
  check('search by transaction id', hs.data.rows.length === 1 && hs.data.rows[0].id === s1.data.id);
  const hl = await call(owner.token, 'GET', `/local-sales?locationId=${B}`);
  check('filter by location', hl.data.rows.every((r) => r.locationId === B) && hl.data.rows.length >= 4);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const hd = await call(owner.token, 'GET', `/local-sales?from=${tomorrow}`);
  check('filter by date (from tomorrow → none)', hd.data.rows.length === 0, hd.data.rows.length);
  const hd2 = await call(owner.token, 'GET', `/local-sales?from=${today}&to=${today}`);
  check('filter by date (today) includes the new sales', hd2.data.rows.some((r) => r.id === s1.data.id));
  check('history totals = sum of rows', Math.abs(h.data.totalKg - h.data.rows.reduce((s, r) => s + r.quantityKg, 0)) < 0.001);
  const nedraLedger = (await call(nedra.token, 'GET', `/production/inventory/ledger?productId=${P.NSS.id}&take=200`)).data;
  const nl = Array.isArray(nedraLedger) ? nedraLedger : nedraLedger.rows || [];
  check('Bhramanwada local sales not in Nedra logs', !nl.some((r) => r.referenceId === s1.data.id));
});

section('rf12', async () => {
  console.log('\nRF-12 — roasted products across inward, transfers, contracts, fulfilment');
  const { owner, bhr, nedra, loc } = ctx;
  const B = loc.BHRAMANWADA;
  const N = loc.NEDRA;
  const today = new Date().toISOString().slice(0, 10);
  const prods = (await call(owner.token, 'GET', '/masters/products')).data;
  const P = Object.fromEntries(prods.map((p) => [p.code, p]));
  const bal = async (code, cat, l) =>
    ((await call(owner.token, 'GET', `/production/inventory/balances?stockCategory=${cat}&productId=${P[code].id}&locationId=${l}`)).data[0] || {}).quantityKg || 0;
  const lotsAt = async (code, l) =>
    (await call(owner.token, 'GET', '/production/processed-lots')).data.filter((x) => x.productId === P[code].id && x.plantId === l);
  const lotSum = async (code, l) => (await lotsAt(code, l)).reduce((s, x) => s + x.availableKg, 0);

  // ── Contract product selection: RNSS / RHSS are selectable with a Normal variant
  for (const code of ['RNSS', 'RHSS']) {
    check(`${code} selectable for contracts (active, Normal variant)`, P[code]?.isActive && P[code].variants?.some((v) => v.code === 'NORMAL'), P[code]?.variants);
  }

  // ── Fixtures: roasted inwards at Bhramanwada
  const anyInward = (await call(owner.token, 'GET', '/production/inwards')).data[0];
  const inward = (productId, weight) =>
    call(bhr.token, 'POST', '/production/inwards', {
      supplierId: anyInward.supplierId, inwardDate: today, truckNumber: 'TEST-RF12', productId,
      numberOfBags: 10, weight, unit: 'KG', inwardTypeId: anyInward.inwardTypeId, locationId: B,
    });
  const rh = await inward(P.RHSS.id, 1500);
  const rn = await inward(P.RNSS.id, 300);
  check('fixture inwards RHSS 1,500 + RNSS 300', rh.status < 300 && rn.status < 300, [rh.data?.message, rn.data?.message]);
  const rhLot = (await lotsAt('RHSS', B)).find((l) => l.lotNumber === `${rh.data.inwardNumber}-LOT`);
  const rnLot = (await lotsAt('RNSS', B)).find((l) => l.lotNumber === `${rn.data.inwardNumber}-LOT`);
  check('roasted inward lots exist', !!rhLot && !!rnLot);

  // ── Transfer RHSS Bhramanwada → Nedra (product-level processed transfer)
  const b0 = await bal('RHSS', 'PROCESSED_AVAILABLE', B);
  const n0 = await bal('RHSS', 'PROCESSED_AVAILABLE', N);
  const nLots0 = await lotSum('RHSS', N);
  const tr = await call(bhr.token, 'POST', '/production/transfers', {
    transferDate: today, sourceLocationId: B, destLocationId: N, stockCategory: 'PROCESSED_AVAILABLE', productId: P.RHSS.id, quantity: 200, unit: 'KG', numberOfBags: 8,
  });
  check('RHSS transfer created', tr.status < 300, tr.data?.message);
  const dp = await call(bhr.token, 'POST', `/production/transfers/${tr.data.id}/dispatch`, {});
  check('RHSS transfer dispatched', dp.status < 300, dp.data?.message);
  check('Bhramanwada RHSS −200 on dispatch', Math.abs((await bal('RHSS', 'PROCESSED_AVAILABLE', B)) - (b0 - 200)) < 0.001);
  check('Bhramanwada RHSS lots = balance after dispatch', Math.abs((await lotSum('RHSS', B)) - (await bal('RHSS', 'PROCESSED_AVAILABLE', B))) < 0.001);
  const ac = await call(nedra.token, 'POST', `/production/transfers/${tr.data.id}/receive`, {});
  check('Nedra accepts RHSS transfer', ac.status < 300, ac.data?.message);
  check('Nedra RHSS +200 (balance and lots)', Math.abs((await bal('RHSS', 'PROCESSED_AVAILABLE', N)) - (n0 + 200)) < 0.001 && Math.abs((await lotSum('RHSS', N)) - (nLots0 + 200)) < 0.001);
  const nInv = (await call(nedra.token, 'GET', '/production/inventory/by-product')).data;
  const nRows = Array.isArray(nInv) ? nInv : nInv.rows || nInv.products || [];
  check('RHSS visible in Nedra inventory', nRows.some((r) => (r.productId || r.product?.id) === P.RHSS.id), nRows.length);

  // ── Contract requiring RHSS → exact product fulfilment
  const [pk, sp, buyers, ports, offices] = await Promise.all(
    ['/masters/packaging', '/masters/salespersons', '/masters/buyers', '/masters/ports', '/offices'].map((p) => call(owner.token, 'GET', p).then((r) => r.data)),
  );
  const v = P.RHSS.variants.find((x) => x.code === 'NORMAL');
  const c = await call(owner.token, 'POST', '/contracts', {
    officeId: offices[0].id, contractDate: today, salespersonId: sp[0].id, buyerId: buyers[0].id, productId: P.RHSS.id, productVariantId: v.id,
    processingType: 'Normal', totalMt: 1, quantityUnit: 'MT', numberOfContainers: 1, incoterm: 'FOB', fobPrice: 2000, fobCurrency: 'USD', fobPriceUnit: 'PER_MT',
    exchangeRate: 83, paymentType: 'ADVANCE', advancePercentage: 20, balancePaymentMode: 'BANK', packagingTypeId: pk[0].id, packagingSizeId: pk[0].sizes[0].id,
    packingSizeValue: 25, packingSizeUnit: 'KG', destinationPortId: ports.find((p) => p.portType !== 'LOADING').id, shipmentMonth: 'Jan-27', shipmentYear: 2027,
    expectedShipmentDate: '2027-01-20', euClassification: 'NON_EU', status: 'UNDER_PREPARATION',
    containerProducts: [{ containerIndex: 1, productId: P.RHSS.id, productVariantId: v.id, processingType: 'Normal', quantityMt: 1 }],
  });
  check('contract with RHSS created', c.status < 300, c.data?.message);
  const match = (await call(owner.token, 'GET', `/production/fulfilment/matching-containers?productId=${P.RHSS.id}`)).data.find((m) => m.contractId === c.data.id);
  check('RHSS container appears for RHSS fulfilment', !!match && Math.abs(match.pendingKg - 1000) < 0.001, match);
  for (const code of ['HSS', 'RNSS']) {
    const m = (await call(owner.token, 'GET', `/production/fulfilment/matching-containers?productId=${P[code].id}`)).data.find((x) => x.contractId === c.data.id);
    check(`RHSS container NOT offered for ${code}`, !m);
  }
  const stock = (await call(owner.token, 'GET', `/production/fulfilment/processed-stock?productId=${P.RHSS.id}`)).data;
  check('fulfilment stock for RHSS lists only RHSS lots', stock.lots.length > 0 && stock.lots.every((l) => l.product.code === 'RHSS'), stock.lots.map((l) => l.product.code));
  const line = match.productLines[0];
  const base = { contractId: c.data.id, containerId: match.containerId, containerProductId: line.id, quantity: 100, unit: 'KG' };
  const wrongLot = await call(bhr.token, 'POST', '/production/fulfilment/from-stock', { ...base, productId: P.RNSS.id, processedLotId: rnLot.id });
  check('RNSS lot cannot fulfil an RHSS line', wrongLot.status === 400, wrongLot.data?.message);
  const spoof = await call(bhr.token, 'POST', '/production/fulfilment/from-stock', { ...base, productId: P.RHSS.id, processedLotId: rnLot.id });
  check('RNSS lot posted as RHSS refused (product mismatch)', spoof.status === 400, spoof.data?.message);
  const hssLot = (await call(owner.token, 'GET', '/production/processed-lots')).data.find((l) => l.product?.code === 'HSS' && l.plantId === B);
  if (hssLot) {
    const h = await call(bhr.token, 'POST', '/production/fulfilment/from-stock', { ...base, productId: P.HSS.id, processedLotId: hssLot.id });
    check('HSS lot cannot fulfil an RHSS line', h.status === 400, h.data?.message);
  }
  const nedraAlloc = await call(nedra.token, 'POST', '/production/fulfilment/from-stock', { ...base, productId: P.RHSS.id, processedLotId: rhLot.id });
  check('Nedra cannot allocate a Bhramanwada RHSS lot → 403', nedraAlloc.status === 403, nedraAlloc.status);
  const rb0 = await bal('RHSS', 'PROCESSED_AVAILABLE', B);
  const ok = await call(bhr.token, 'POST', '/production/fulfilment/from-stock', { ...base, quantity: 1000, productId: P.RHSS.id, processedLotId: rhLot.id });
  check('RHSS lot fulfils the RHSS line (1,000 kg)', ok.status < 300, ok.data?.message);
  check('RHSS available −1,000, reserved +1,000', Math.abs((await bal('RHSS', 'PROCESSED_AVAILABLE', B)) - (rb0 - 1000)) < 0.001 &&
    (await bal('RHSS', 'PROCESSED_RESERVED', B)) >= 1000 - 0.001);
  const again = await call(bhr.token, 'POST', '/production/fulfilment/from-stock', { ...base, quantity: 1, productId: P.RHSS.id, processedLotId: rhLot.id });
  check('cannot over-fulfil the container', again.status === 400, again.data?.message);
  check('RHSS lots = available balance at Bhramanwada', Math.abs((await lotSum('RHSS', B)) - (await bal('RHSS', 'PROCESSED_AVAILABLE', B))) < 0.001);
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
