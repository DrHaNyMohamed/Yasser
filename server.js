'use strict';
/* HOTZZZ inventory + sales server. No npm dependencies: Node 22.13+ (built-in node:sqlite). */
const http = require('node:http'), https = require('node:https'), fs = require('node:fs'),
  path = require('node:path'), crypto = require('node:crypto'), os = require('node:os');
let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); }
catch (e) { console.error('هذا البرنامج يحتاج Node.js إصدار 22.13 أو أحدث (يحتوي على node:sqlite).'); process.exit(1); }

const PORT = +process.env.PORT || 3000;
const PASSWORD = process.env.HZ_PASSWORD || '';
const ROOT = __dirname, PUB = path.join(ROOT, 'public');
const DATA = process.env.HZ_DATA_DIR || path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });
const db = new DatabaseSync(path.join(DATA, 'hotzzz.db'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
db.exec(`
CREATE TABLE IF NOT EXISTS products(
 handle TEXT PRIMARY KEY, title TEXT NOT NULL, vendor TEXT, category TEXT, type TEXT, tags TEXT, status TEXT,
 published INTEGER, gift_card INTEGER, egypt INTEGER, opt1 TEXT, o1link TEXT, body TEXT,
 metas TEXT, images TEXT, ord INTEGER, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS variants(
 id INTEGER PRIMARY KEY AUTOINCREMENT, handle TEXT NOT NULL, idx INTEGER NOT NULL, option1 TEXT, sku TEXT, barcode TEXT,
 qty INTEGER NOT NULL DEFAULT 0, price REAL, compare REAL, cost REAL, grams REAL, tracker TEXT, policy TEXT, fulfil TEXT,
 ship INTEGER, tax INTEGER, wunit TEXT, UNIQUE(handle, idx));
CREATE INDEX IF NOT EXISTS ix_var_barcode ON variants(barcode);
CREATE TABLE IF NOT EXISTS invoices(
 id TEXT PRIMARY KEY, inv_no INTEGER UNIQUE NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL,
 customer_name TEXT, customer_phone TEXT, method TEXT, note TEXT,
 subtotal REAL, discount REAL, shipping REAL, total REAL, received REAL, cancelled_at INTEGER);
CREATE TABLE IF NOT EXISTS invoice_items(
 id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id TEXT NOT NULL REFERENCES invoices(id), idx INTEGER, handle TEXT,
 title TEXT, option1 TEXT, sku TEXT, barcode TEXT, qty INTEGER, price REAL, cost REAL);
CREATE TABLE IF NOT EXISTS stock_movements(
 id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, handle TEXT, idx INTEGER, sku TEXT, barcode TEXT,
 delta INTEGER, reason TEXT, ref TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
`);

let rev = Date.now();
const bump = () => { rev = Math.max(rev + 1, Date.now()); };
const S = x => String(x ?? ''), N = x => (Number.isFinite(+x) ? +x : 0), B = x => (x ? 1 : 0);
const pad = (n, l) => String(n).padStart(l, '0');
const err = (status, message) => Object.assign(new Error(message), { status });
const tx = fn => {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
};
const cairo = ms => (ms ? new Date(ms).toLocaleString('sv-SE', { timeZone: 'Africa/Cairo' }) : '');

/* ---------------- products ---------------- */
function logMove(handle, idx, sku, barcode, delta, reason, ref) {
  if (!delta) return;
  db.prepare('INSERT INTO stock_movements(at,handle,idx,sku,barcode,delta,reason,ref) VALUES(?,?,?,?,?,?,?,?)')
    .run(Date.now(), handle, idx, S(sku), S(barcode), delta, reason, S(ref));
}
function writeProduct(p, reason) {
  const handle = S(p.handle).trim();
  if (!handle || !S(p.title).trim()) throw err(400, 'بيانات المنتج ناقصة (الاسم/المعرّف)');
  const old = db.prepare('SELECT idx,qty FROM variants WHERE handle=?').all(handle), oldQ = {};
  old.forEach(o => { oldQ[o.idx] = o.qty; });
  db.prepare(`INSERT INTO products(handle,title,vendor,category,type,tags,status,published,gift_card,egypt,opt1,o1link,body,metas,images,ord,updated_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(handle) DO UPDATE SET title=excluded.title,vendor=excluded.vendor,category=excluded.category,type=excluded.type,tags=excluded.tags,
   status=excluded.status,published=excluded.published,gift_card=excluded.gift_card,egypt=excluded.egypt,opt1=excluded.opt1,o1link=excluded.o1link,
   body=excluded.body,metas=excluded.metas,images=excluded.images,ord=excluded.ord,updated_at=excluded.updated_at`)
    .run(handle, S(p.title), S(p.vendor), S(p.category), S(p.type), S(p.tags), S(p.status || 'draft'), B(p.published), B(p.giftCard), B(p.egypt),
      S(p.opt1), S(p.o1link), S(p.body), JSON.stringify(p.metas || {}), JSON.stringify(p.images || []), Math.trunc(N(p.ord)), Date.now());
  db.prepare('DELETE FROM variants WHERE handle=?').run(handle);
  const ins = db.prepare(`INSERT INTO variants(handle,idx,option1,sku,barcode,qty,price,compare,cost,grams,tracker,policy,fulfil,ship,tax,wunit)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  (p.variants || []).forEach((v, i) => {
    const qty = Math.max(0, Math.trunc(N(v.qty)));
    ins.run(handle, i, S(v.o1), S(v.sku), S(v.barcode), qty, N(v.price), N(v.compare), N(v.cost), N(v.grams), S(v.tracker || 'shopify'),
      S(v.policy || 'deny'), S(v.fulfil || 'manual'), B(v.ship !== false), B(v.tax !== false), S(v.wunit || 'kg'));
    if (reason !== 'seed') logMove(handle, i, v.sku, v.barcode, qty - (oldQ[i] ?? 0), oldQ[i] === undefined ? 'new' : 'edit', '');
  });
}
function readProducts() {
  const ps = db.prepare('SELECT * FROM products ORDER BY ord, rowid').all();
  const by = {};
  db.prepare('SELECT * FROM variants ORDER BY handle, idx').all().forEach(v => {
    (by[v.handle] = by[v.handle] || []).push({
      o1: v.option1, sku: v.sku, grams: v.grams, tracker: v.tracker, qty: v.qty, policy: v.policy, fulfil: v.fulfil,
      price: v.price, compare: v.compare, ship: !!v.ship, tax: !!v.tax, barcode: v.barcode, wunit: v.wunit, cost: v.cost });
  });
  return ps.map(p => ({
    handle: p.handle, title: p.title, body: p.body, vendor: p.vendor, category: p.category, type: p.type, tags: p.tags,
    published: !!p.published, status: p.status, giftCard: !!p.gift_card, egypt: !!p.egypt, opt1: p.opt1, o1link: p.o1link,
    metas: JSON.parse(p.metas || '{}'), images: JSON.parse(p.images || '[]'), variants: by[p.handle] || [], ord: p.ord }));
}
function seedIfEmpty() {
  const n = db.prepare('SELECT COUNT(*) c FROM products').get().c;
  const f = path.join(ROOT, 'seed', 'data.json');
  if (n || !fs.existsSync(f)) return;
  const arr = JSON.parse(fs.readFileSync(f, 'utf8'));
  tx(() => arr.forEach((p, i) => writeProduct(Object.assign({}, p, { ord: i }), 'seed')));
  console.log(`تم استيراد ${arr.length} منتج من seed/data.json`);
}

/* ---------------- invoices ---------------- */
function findVariant(handle, idx, o1, barcode, sku) {
  const v = db.prepare('SELECT * FROM variants WHERE handle=? AND idx=?').get(handle, idx);
  if (v && (o1 === undefined || v.option1 === o1)) return v;
  const all = db.prepare('SELECT * FROM variants WHERE handle=? ORDER BY idx').all(handle);
  return all.find(x => barcode && x.barcode === barcode) || all.find(x => sku && x.sku === sku) || all.find(x => x.option1 === o1) || null;
}
function readInvoices() {
  const items = {};
  db.prepare('SELECT * FROM invoice_items ORDER BY id').all().forEach(x => {
    (items[x.invoice_id] = items[x.invoice_id] || []).push({
      handle: x.handle, vi: x.idx, title: x.title, o1: x.option1, sku: x.sku, barcode: x.barcode, qty: x.qty, price: x.price, cost: x.cost });
  });
  return db.prepare('SELECT * FROM invoices ORDER BY inv_no DESC').all().map(i => ({
    id: i.id, no: i.inv_no, at: i.at, status: i.status, customer: { name: i.customer_name, phone: i.customer_phone },
    method: i.method, note: i.note, items: items[i.id] || [], sub: i.subtotal, discount: i.discount, shipping: i.shipping,
    total: i.total, received: i.received, cancelledAt: i.cancelled_at || undefined }));
}
function createInvoice(b) {
  if (!Array.isArray(b.items) || !b.items.length) throw err(400, 'الفاتورة فارغة');
  const id = tx(() => {
    const no = db.prepare('SELECT COALESCE(MAX(inv_no),0)+1 n FROM invoices').get().n, id = 'INV-' + pad(no, 6), now = Date.now();
    const lines = [];
    let sub = 0;
    for (const it of b.items) {
      const qty = Math.trunc(N(it.qty)), price = Math.max(0, N(it.price));
      if (qty <= 0) throw err(400, 'كمية غير صحيحة');
      const v = findVariant(S(it.handle), Number.isInteger(it.vi) ? it.vi : -1, it.o1 === undefined ? undefined : S(it.o1), S(it.barcode), S(it.sku));
      const title = v && (db.prepare('SELECT title FROM products WHERE handle=?').get(v.handle) || {}).title;
      if (!v) throw err(409, `الصنف غير موجود: ${S(it.title)}`);
      const r = db.prepare('UPDATE variants SET qty=qty-? WHERE id=? AND qty>=?').run(qty, v.id, qty);
      if (r.changes !== 1) {
        const left = db.prepare('SELECT qty FROM variants WHERE id=?').get(v.id).qty;
        throw err(409, `الكمية غير كافية للصنف «${title} ${v.option1}». المتاح الآن ${left} فقط`);
      }
      logMove(v.handle, v.idx, v.sku, v.barcode, -qty, 'sale', id);
      lines.push([id, v.idx, v.handle, S(title), v.option1, v.sku, v.barcode, qty, price, N(v.cost)]);
      sub += qty * price;
    }
    const discount = Math.min(Math.max(0, N(b.discount)), sub), shipping = Math.max(0, N(b.shipping));
    const c = b.customer || {};
    db.prepare(`INSERT INTO invoices(id,inv_no,at,status,customer_name,customer_phone,method,note,subtotal,discount,shipping,total,received)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, no, now, 'paid', S(c.name).trim(), S(c.phone).trim(), S(b.method || 'cash'), S(b.note).trim(),
        sub, discount, shipping, Math.round((sub - discount + shipping) * 100) / 100, Math.max(0, N(b.received)));
    const ins = db.prepare('INSERT INTO invoice_items(invoice_id,idx,handle,title,option1,sku,barcode,qty,price,cost) VALUES(?,?,?,?,?,?,?,?,?,?)');
    lines.forEach(l => ins.run(...l));
    return id;
  });
  bump();
  return readInvoices().find(i => i.id === id);
}
function cancelInvoice(id) {
  const missing = tx(() => {
    const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(id);
    if (!inv) throw err(404, 'الفاتورة غير موجودة');
    if (inv.status === 'cancelled') throw err(409, 'الفاتورة ملغاة بالفعل');
    let miss = 0;
    db.prepare('SELECT * FROM invoice_items WHERE invoice_id=?').all(id).forEach(it => {
      const v = findVariant(it.handle, it.idx, it.option1, it.barcode, it.sku);
      if (!v) { miss++; return; }
      db.prepare('UPDATE variants SET qty=qty+? WHERE id=?').run(it.qty, v.id);
      logMove(v.handle, v.idx, v.sku, v.barcode, it.qty, 'cancel', id);
    });
    db.prepare("UPDATE invoices SET status='cancelled', cancelled_at=? WHERE id=?").run(Date.now(), id);
    return miss;
  });
  bump();
  return missing;
}

/* ---------------- settings ---------------- */
function readShop() {
  const o = {};
  db.prepare("SELECT key,value FROM settings WHERE key LIKE 'shop.%'").all().forEach(r => { o[r.key.slice(5)] = r.value; });
  return o;
}
function writeShop(b) {
  tx(() => ['name', 'phone', 'addr', 'note'].forEach(k => {
    if (b[k] !== undefined) db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('shop.' + k, S(b[k]));
  }));
}

/* ---------------- export (CSV / JSON for Microsoft Access) ---------------- */
const EXPORTS = {
  products: 'SELECT handle,title,vendor,category,type,tags,status,published,gift_card,egypt,opt1,o1link,body,metas,images,ord FROM products ORDER BY ord',
  variants: 'SELECT id,handle,idx,option1,sku,barcode,qty,price,compare,cost,grams,ship,tax FROM variants ORDER BY handle,idx',
  invoices: 'SELECT id,inv_no,at,status,customer_name,customer_phone,method,note,subtotal,discount,shipping,total,received,cancelled_at FROM invoices ORDER BY inv_no',
  invoice_items: 'SELECT id,invoice_id,idx,handle,title,option1,sku,barcode,qty,price,cost FROM invoice_items ORDER BY id',
  stock_movements: 'SELECT id,at,handle,idx,sku,barcode,delta,reason,ref FROM stock_movements ORDER BY id',
};
function exportRows(t) {
  return db.prepare(EXPORTS[t]).all().map(r => {
    const o = Object.assign({}, r);
    if ('at' in o) { o.at_local = cairo(o.at); delete o.at; }
    if ('cancelled_at' in o) { o.cancelled_local = cairo(o.cancelled_at); delete o.cancelled_at; }
    return o;
  });
}
const csvCell = v => { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
function toCsv(rows, t) {
  const cols = rows.length ? Object.keys(rows[0]) : Object.keys(Object.assign({}, db.prepare(EXPORTS[t] + ' LIMIT 1').get() || {}));
  return '﻿' + [cols.join(',')].concat(rows.map(r => cols.map(c => csvCell(r[c])).join(','))).join('\r\n');
}

/* ---------------- http ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.css': 'text/css; charset=utf-8' };
const send = (res, code, obj, headers) => {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, headers));
  res.end(body);
};
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > 25e6) { reject(err(413, 'الطلب كبير جداً')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(err(400, 'JSON غير صالح')); } });
    req.on('error', reject);
  });
}
const authOk = req => {
  if (!PASSWORD) return true;
  const a = Buffer.from(S(req.headers['x-auth'])), b = Buffer.from(PASSWORD);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

async function route(req, res, u) {
  const p = u.pathname, m = req.method;
  if (p === '/api/ping') return send(res, 200, { ok: true, auth: !!PASSWORD });
  if (!authOk(req)) { await new Promise(r => setTimeout(r, 300)); return send(res, 401, { error: 'كلمة المرور غير صحيحة' }); }
  if (p === '/api/rev' && m === 'GET') return send(res, 200, { rev });
  if (p === '/api/state' && m === 'GET') return send(res, 200, { rev, products: readProducts(), invoices: readInvoices(), shop: readShop() });
  let mm;
  if ((mm = /^\/api\/products\/([^/]+)$/.exec(p))) {
    const handle = decodeURIComponent(mm[1]);
    if (m === 'PUT') {
      const b = await readBody(req);
      if (S(b.handle) !== handle) throw err(400, 'المعرّف لا يطابق الرابط');
      tx(() => writeProduct(b)); bump(); return send(res, 200, { ok: true, rev });
    }
    if (m === 'DELETE') {
      tx(() => { db.prepare('DELETE FROM variants WHERE handle=?').run(handle); db.prepare('DELETE FROM products WHERE handle=?').run(handle); });
      bump(); return send(res, 200, { ok: true, rev });
    }
  }
  if (p === '/api/invoices' && m === 'POST') { const inv = createInvoice(await readBody(req)); return send(res, 200, { ok: true, invoice: inv, rev }); }
  if ((mm = /^\/api\/invoices\/([^/]+)\/cancel$/.exec(p)) && m === 'POST') {
    const missing = cancelInvoice(decodeURIComponent(mm[1])); return send(res, 200, { ok: true, missing, rev });
  }
  if (p === '/api/shop' && m === 'PUT') { writeShop(await readBody(req)); bump(); return send(res, 200, { ok: true, rev }); }
  if (p === '/api/export/all.json' && m === 'GET') {
    const o = {}; Object.keys(EXPORTS).forEach(t => { o[t] = exportRows(t); }); return send(res, 200, o);
  }
  if ((mm = /^\/api\/export\/(\w+)\.csv$/.exec(p)) && EXPORTS[mm[1]] && m === 'GET') {
    return send(res, 200, toCsv(exportRows(mm[1]), mm[1]), { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${mm[1]}.csv"` });
  }
  throw err(404, 'غير موجود');
}

function serveStatic(req, res, p) {
  if (p === '/data.json') p = '/__seed';
  let f;
  if (p === '/__seed') f = path.join(ROOT, 'seed', 'data.json');
  else {
    f = path.join(PUB, p === '/' ? 'index.html' : decodeURIComponent(p));
    if (!f.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end(); }
  }
  fs.readFile(f, (e, buf) => {
    if (e) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('غير موجود'); }
    const ext = path.extname(f);
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': ext === '.png' ? 'public, max-age=86400' : 'no-cache' });
    res.end(buf);
  });
}

const handler = (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname.startsWith('/api/')) {
    route(req, res, u).catch(e => {
      if (e.status) return send(res, e.status, { error: e.message });
      console.error(e); send(res, 500, { error: 'خطأ في السيرفر' });
    });
  } else serveStatic(req, res, u.pathname);
};

seedIfEmpty();
const cert = process.env.HZ_CERT, key = process.env.HZ_KEY;
const server = cert && key ? https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, handler) : http.createServer(handler);
server.listen(PORT, '0.0.0.0', () => {
  const proto = cert && key ? 'https' : 'http';
  console.log(`\nالسيرفر يعمل. قاعدة البيانات: ${path.join(DATA, 'hotzzz.db')}`);
  console.log(`  على هذا الجهاز:  ${proto}://localhost:${PORT}`);
  Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal)
    .forEach(i => console.log(`  من الموبايل (نفس الواي فاي): ${proto}://${i.address}:${PORT}`));
  console.log(PASSWORD ? '  كلمة المرور: مفعّلة' : '  تنبيه: لا توجد كلمة مرور. اضبط HZ_PASSWORD قبل فتح السيرفر على الإنترنت.');
});
