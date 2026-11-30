// UAT for the 29.11.26 change request. Usage: API_URL=... UAT_PASSWORD=... node scripts/uat-29-11.mjs
const API = process.env.API_URL || 'http://127.0.0.1:3011/api/v1';
const PW = process.env.UAT_PASSWORD;
if (!PW) throw new Error('UAT_PASSWORD required');
const out = [];
const ok = (id, c, d = '') => { out.push(c); console.log(`  ${c ? 'PASS' : 'FAIL'}  ${id}${d ? ' — ' + d : ''}`); };
async function req(path, { token, method = 'GET', body } = {}) {
  const r = await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { s: r.status, ok: r.ok, b: j };
}
const login = async (email) => (await req('/auth/login', { method: 'POST', body: { email, password: PW } })).b.accessToken;
const must = async (...a) => { const r = await req(...a); if (!r.ok) throw new Error(`${a[0]} ${r.s} ${JSON.stringify(r.b)}`); return r.b; };

const prod = await login('production@ems.com'), admin = await login('admin@ems.com'), inv = await login('inventory@ems.com'), sales = await login('sales@ems.com');
ok('login', !!(prod && admin && inv && sales));

// ---- pick containers
const pending = await must('/production/pending-contracts', { token: prod });
const flat = [];
for (const c of pending) for (const ct of c.containers || []) for (const l of ct.productLines || []) if (l.pendingKg > 0) flat.push({ c, ct, l });
const eu = flat.find((x) => x.c.euClassification === 'EU');
const non = [...flat].sort((a, b) => a.l.pendingKg - b.l.pendingKg).find((x) => x.c.euClassification !== 'EU' && x.l.productId);
ok('pending-contracts has extra fields', !!(non && 'buyer' in non.c && non.l.pendingKg), `${flat.length} lines`);
const locs = await must('/production/masters/locations', { token: prod });
const plant = locs.find((l) => l.code === 'BHRAMANWADA') || locs[0];

async function allocate(x, qty) {
  return req('/production/fulfilment/allocate', { token: prod, method: 'POST', body: { productId: x.l.productId, locationId: plant.id, contractId: x.c.contractId || x.c.id, containerId: x.ct.id || x.ct.containerId, containerProductId: x.l.id, quantityKg: qty } });
}
const cid = (x) => x.c.contractId || x.c.id, ctid = (x) => x.ct.id || x.ct.containerId;
const view = async (x) => (await must(`/contracts/${cid(x)}/containers/workflow`, { token: prod })).find((v) => v.containerId === ctid(x));

// ---- Non-EU: partial -> full -> RTS -> details partial -> dispatch
console.log('\nNon-EU path');
if (non) {
  const half = Math.min(non.l.pendingKg / 2, 400);
  let r = await allocate(non, half);
  ok('partial allocation', r.ok, r.ok ? '' : JSON.stringify(r.b));
  let v = await view(non);
  ok('status Partially Fulfilled, not in RTS', v.stage === 'PARTIALLY_FULFILLED', v.stage);
  let rts = await must('/ready-to-ship', { token: prod });
  ok('partial not in Ready to Ship', !rts.find((x) => x.containerId === v.containerId));
  const rest = (await view(non)).fulfilment.remainingKg;
  r = await allocate(non, rest);
  ok('full allocation (no container prompt required)', r.ok, r.ok ? '' : JSON.stringify(r.b));
  v = await view(non);
  ok('auto Awaiting Container for non-EU', v.stage === 'AWAITING_CONTAINER', v.stage);
  rts = await must('/ready-to-ship', { token: prod });
  ok('appears in Ready to Ship automatically', !!rts.find((x) => x.containerId === v.containerId));
  const row = rts.find((x) => x.containerId === v.containerId);
  ok('RTS row fields', ['contract', 'fulfilment', 'sampling', 'details', 'nextAction', 'pendingDetails'].every((k) => k in row));
  const dup = await allocate(non, 1);
  ok('over-allocation rejected', !dup.ok);
  const act = (a, body = {}, t = prod) => req(`/contracts/${cid(non)}/containers/${ctid(non)}/workflow`, { token: t, method: 'POST', body: { action: a, ...body } });
  let a = await act('CONFIRM_DISPATCH', {});
  ok('dispatch blocked without mandatory details', !a.ok);
  a = await act('UPDATE_DETAILS', { containerNo: 'TEST1234567' });
  ok('partial details save allowed', a.ok, a.ok ? '' : JSON.stringify(a.b));
  v = await view(non);
  ok('status Container Loading after details', v.stage === 'CONTAINER_LOADING', v.stage);
  const before = await must('/production/inventory/summary', { token: prod }).catch(() => null);
  a = await act('CONFIRM_DISPATCH', { containerNo: 'TEST1234567', factorySealNo: 'FS1', shippingLineName: 'MSC', shippingLineSealNo: 'SL1', dispatchDate: new Date().toISOString().slice(0, 10) });
  ok('Confirm Container Loading & Dispatch', a.ok, a.ok ? '' : JSON.stringify(a.b));
  v = await view(non);
  ok('status Dispatched + user/time recorded', v.stage === 'DISPATCHED_FROM_FACTORY' && !!v.dispatch.dispatchedAt, v.stage);
  rts = await must('/ready-to-ship', { token: prod });
  ok('removed from active RTS list', !rts.find((x) => x.containerId === v.containerId));
  a = await act('CONFIRM_DISPATCH', { containerNo: 'TEST1234567', factorySealNo: 'FS1', shippingLineName: 'MSC', shippingLineSealNo: 'SL1' });
  ok('second dispatch rejected (no double deduction)', !a.ok);
  const led = await must('/production/inventory/ledger?limit=500', { token: prod }).catch(() => null);
  a = await act('MARK_REACHED_PORT'); ok('Reached Port', a.ok);
  a = await act('MARK_SHIPPED'); ok('Shipped', a.ok);
  v = await view(non); ok('final status Shipped', v.stage === 'SHIPPED', v.stage);
} else console.log('  (no non-EU line available)');

// ---- EU sampling
console.log('\nEU path');
if (eu) {
  const act = (a, body = {}) => req(`/contracts/${cid(eu)}/containers/${ctid(eu)}/workflow`, { token: prod, method: 'POST', body: { action: a, ...body } });
  const r = await allocate(eu, (await view(eu)).fulfilment.remainingKg);
  ok('EU full allocation', r.ok, r.ok ? '' : JSON.stringify(r.b));
  let v = await view(eu);
  ok('EU → Ready to Ship – Sampling Pending', v.stage === 'READY_FOR_SAMPLING', v.stage);
  let a = await act('UPDATE_DETAILS', { containerNo: 'X' });
  ok('details blocked before sampling clears', !a.ok);
  a = await act('MARK_SAMPLE_SENT'); ok('Mark as Sent for Sampling (time recorded)', a.ok);
  v = await view(eu); ok('Sent for Sampling', v.stage === 'SAMPLE_SENT' && !!v.sampling.sentAt, v.stage);
  a = await act('RECORD_RESULT', { result: 'FAILED' }); ok('Result Failed', a.ok, a.ok ? '' : JSON.stringify(a.b));
  v = await view(eu); ok('Sampling Failed – Action Pending', v.stage === 'SAMPLING_FAILED', v.stage);
  a = await act('MOVE_TO_REJECTED', {}); ok('reject without remarks refused', !a.ok);
  a = await act('MOVE_TO_REJECTED', { remarks: 'UAT failed lab report' }); ok('Move to Rejected Sampling Inventory', a.ok, a.ok ? '' : JSON.stringify(a.b));
  v = await view(eu);
  ok('container pending fulfilment again, contract not cancelled', v.fulfilment.status !== 'FULFILLED' && v.stage !== 'CANCELLED', `${v.stage} remaining ${v.fulfilment.remainingKg}`);
  const rej = await must('/production/sample-rejected-lots', { token: prod }).catch(() => must('/production/rejected-lots', { token: prod }));
  ok('rejected lot has source lot refs', rej.some((x) => typeof x.sourceLots === 'string' && x.sourceLots.includes('lot')));
  // replacement fulfilment, then pass with Option B
  const r2 = await allocate(eu, v.fulfilment.remainingKg); ok('replacement allocation', r2.ok, r2.ok ? '' : JSON.stringify(r2.b));
  v = await view(eu); ok('back to Sampling Pending', v.stage === 'READY_FOR_SAMPLING', v.stage);
  await act('MARK_SAMPLE_SENT');
  a = await act('RECORD_RESULT', { result: 'PASSED', containerReady: 'FILLING' }); ok('Passed → Filling Container', a.ok, a.ok ? '' : JSON.stringify(a.b));
  v = await view(eu); ok('status Container Loading', v.stage === 'CONTAINER_LOADING', v.stage);
}

// ---- Dashboard
console.log('\nDashboard / misc');
const d = await must('/contracts/containers/dashboard', { token: prod });
const keys = ['pendingFulfilment', 'partiallyFulfilled', 'samplingPending', 'sentForSampling', 'samplingFailed', 'awaitingContainer', 'containerLoading', 'dispatched', 'reachedPort', 'shipped'];
const bk = d.containers;
ok('dashboard 10 buckets', keys.every((k) => k in bk), '');
const sumCounts = keys.reduce((s, k) => s + (bk[k]?.count ?? 0), 0) + (bk.onHold?.count ?? 0);
ok('each container counted once', sumCounts === (bk.total?.count ?? bk.total), `sum ${sumCounts} total ${bk.total?.count ?? bk.total}`);

// ---- Roles / redaction
const c = await must(`/contracts/${cid(flat[0])}`, { token: prod });
ok('production sees contract (no 403)', !!c.contractNumber);
ok('commercial fields hidden for production', c.fobPrice == null && c.cifPrice == null, '');
const cs = await must(`/contracts/${cid(flat[0])}`, { token: sales });
ok('sales still sees pricing', cs.fobPrice != null);
const list = await req('/contracts', { token: prod }); ok('contracts list for production', list.ok);

// ---- Accounts
console.log('\nAccounts');
ok('non-admin blocked', (await req('/accounts', { token: prod })).s === 403);
const stamp = Date.now().toString(36);
const meta = await must('/accounts/meta', { token: admin });
let cr = await req('/accounts', { token: admin, method: 'POST', body: { name: 'UAT User', email: `uat${stamp}@example.com`, role: 'PRODUCTION_TEAM', password: 'short', officeId: meta.offices[0]?.id } });
ok('weak password rejected', !cr.ok);
cr = await req('/accounts', { token: admin, method: 'POST', body: { name: 'UAT User', email: `uat${stamp}@example.com`, role: 'PRODUCTION_TEAM', password: 'Strong-Pass-123', officeId: meta.offices[0]?.id, productionUnitId: meta.units[0]?.id } });
ok('account created', cr.ok, cr.ok ? '' : JSON.stringify(cr.b));
ok('no hash in response', !JSON.stringify(cr.b).includes('passwordHash'));
const newLogin = await req('/auth/login', { method: 'POST', body: { email: `uat${stamp}@example.com`, password: 'Strong-Pass-123' } });
ok('new user can log in', newLogin.ok);
const id = cr.b.id;
ok('reset password', (await req(`/accounts/${id}/reset-password`, { token: admin, method: 'POST', body: { password: 'Another-Pass-456' } })).ok);
ok('deactivate', (await req(`/accounts/${id}/active`, { token: admin, method: 'PATCH', body: { isActive: false } })).ok);
ok('deactivated cannot log in', !(await req('/auth/login', { method: 'POST', body: { email: `uat${stamp}@example.com`, password: 'Another-Pass-456' } })).ok);

// ---- Add product
console.log('\nProducts');
const np = await req('/production/masters/products', { token: inv, method: 'POST', body: { name: `UAT Product ${stamp}` } });
ok('inventory can add product', np.ok, np.ok ? np.b.code : JSON.stringify(np.b));
ok('duplicate product blocked', !(await req('/production/masters/products', { token: inv, method: 'POST', body: { name: `uat  product ${stamp}` } })).ok);
const prods = await must('/masters/products', { token: prod });
ok('Natural Sesame Seeds – Type 2 present', prods.some((p) => /type 2/i.test(p.name)), '');
ok('NSS Cleaned / Sortexed products present', prods.some((p) => p.code === 'NSS-CLEANED') && prods.some((p) => p.code === 'NSS-SORTEXED'));

console.log(`\n${out.filter(Boolean).length}/${out.length} checks passed`);
process.exit(out.every(Boolean) ? 0 : 1);
