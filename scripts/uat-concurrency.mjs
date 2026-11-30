// Concurrency check: N parallel allocations on one container must never exceed its requirement.
const API = process.env.API_URL || 'http://127.0.0.1:3011/api/v1'; const PW = process.env.UAT_PASSWORD;
const call = async (p, o = {}) => { const r = await fetch(API + p, { ...o, headers: { 'Content-Type': 'application/json', ...(o.token ? { Authorization: 'Bearer ' + o.token } : {}) }, body: o.body && JSON.stringify(o.body) }); return { ok: r.ok, b: await r.json().catch(() => ({})) }; };
const t = (await call('/auth/login', { method: 'POST', body: { email: 'production@ems.com', password: PW } })).b.accessToken;
const pend = (await call('/production/pending-contracts', { token: t })).b;
const x = pend.flatMap((c) => (c.containers || []).flatMap((ct) => (ct.productLines || []).filter((l) => l.pendingKg > 0).map((l) => ({ c, ct, l }))))[0];
const plant = (await call('/production/masters/locations', { token: t })).b[0];
const q = Math.min(x.l.pendingKg, 2000);
const body = { productId: x.l.productId, locationId: plant.id, contractId: x.c.contractId || x.c.id, containerId: x.ct.id || x.ct.containerId, containerProductId: x.l.id, quantityKg: q };
const need = x.l.pendingKg;
const res = await Promise.all(Array.from({ length: 8 }, () => call('/production/fulfilment/allocate', { token: t, method: 'POST', body })));
for (const r of res.filter((r) => !r.ok)) console.log('failed:', JSON.stringify(r.b).slice(0, 160));
const okCount = res.filter((r) => r.ok).length;
const after = (await call('/production/pending-contracts', { token: t })).b.flatMap((c) => (c.containers || []).flatMap((ct) => (ct.productLines || []).filter((l) => l.id === x.l.id)))[0];
const done = need - (after ? after.pendingKg : 0);
console.log(`required pending ${need}, each request ${q}, succeeded ${okCount}/8, allocated ${done}`);
const good = done <= need + 0.001 && Math.abs(done - okCount * q) < 0.01;
console.log(good ? 'PASS no over-allocation' : 'FAIL'); process.exit(good ? 0 : 1);
