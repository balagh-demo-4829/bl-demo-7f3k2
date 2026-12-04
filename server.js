// بلّغ - خادم بدون أي مكتبات خارجية. تخزين في ملف JSON.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const DATA = process.env.DATA_FILE || path.join(__dirname, 'data.json');
// مهلة الحل قبل التصعيد للمحافظة (بالدقائق). الافتراضي 48 ساعة. (افتراض: يتغير من هنا)
const SLA_MIN = Number(process.env.SLA_MINUTES || 48 * 60);
// أكواد دخول تجريبية (مؤقتة): غيّرها قبل أي استخدام حقيقي
const PINS = { council: process.env.COUNCIL_PIN || '1111', governorate: process.env.GOV_PIN || '2222' };
const STATUSES = ['new', 'in_progress', 'resolved'];
const CATS = ['garbage', 'road', 'lighting', 'sewage', 'other'];
let db = { reports: [], seq: 0 };
try { db = JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch {}
const save = () => fs.writeFileSync(DATA, JSON.stringify(db));
const tokens = new Map();

function escalate(now = Date.now()) {
  let ch = false;
  for (const r of db.reports) {
    if (r.status !== 'resolved' && !r.escalatedAt && now >= r.dueAt) {
      r.escalatedAt = r.dueAt; ch = true;
      r.history.push({ at: new Date(now).toISOString(), type: 'escalated', note: 'تم التصعيد تلقائياً للمحافظة لتجاوز المهلة' });
    }
  }
  if (ch) save();
}
setInterval(() => escalate(), 15000);

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
const pub = (r, full) => { const { photo, ...rest } = r; return { ...rest, hasPhoto: !!photo, ...(full ? {} : {}) }; };
const body = req => new Promise((ok, no) => { let b = ''; req.on('data', c => { b += c; if (b.length > 6e6) { no(new Error('big')); req.destroy(); } }); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch (e) { no(e); } }); });
const role = req => tokens.get((req.headers.authorization || '').replace('Bearer ', ''));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.css': 'text/css' };

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname;
  try {
    if (p.startsWith('/api/')) {
      escalate();
      if (req.method === 'GET' && p === '/api/config') return json(res, 200, { slaMinutes: SLA_MIN, categories: CATS });
      if (req.method === 'POST' && p === '/api/login') {
        const b = await body(req);
        if (!PINS[b.role] || b.pin !== PINS[b.role]) return json(res, 401, { error: 'كود غير صحيح' });
        const t = crypto.randomBytes(16).toString('hex'); tokens.set(t, b.role); return json(res, 200, { token: t, role: b.role });
      }
      if (req.method === 'POST' && p === '/api/reports') {
        const b = await body(req);
        const lat = Number(b.lat), lng = Number(b.lng);
        if (!CATS.includes(b.category)) return json(res, 400, { error: 'نوع البلاغ غير صحيح' });
        if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return json(res, 400, { error: 'الموقع مطلوب' });
        const desc = String(b.description || '').trim().slice(0, 1000);
        if (desc.length < 3) return json(res, 400, { error: 'اكتب وصف للمشكلة' });
        if (b.photo && !/^data:image\/(jpeg|png|webp);base64,/.test(b.photo)) return json(res, 400, { error: 'صيغة الصورة غير مدعومة' });
        const now = Date.now(); db.seq++;
        const r = { id: 'B-' + String(db.seq).padStart(4, '0'), category: b.category, description: desc, lat, lng, address: String(b.address || '').slice(0, 200),
          photo: b.photo || null, status: 'new', createdAt: new Date(now).toISOString(), dueAt: now + SLA_MIN * 60000, escalatedAt: null,
          history: [{ at: new Date(now).toISOString(), type: 'created', note: 'تم استلام البلاغ' }] };
        db.reports.push(r); save(); return json(res, 201, pub(r));
      }
      if (req.method === 'GET' && p === '/api/reports') {
        const rl = role(req); const ids = (u.searchParams.get('ids') || '').split(',').filter(Boolean);
        let list = db.reports;
        if (!rl) { if (!ids.length) return json(res, 401, { error: 'غير مصرح' }); list = list.filter(r => ids.includes(r.id)); }
        else if (rl === 'governorate' && u.searchParams.get('scope') !== 'all') list = list.filter(r => r.escalatedAt);
        return json(res, 200, list.slice().reverse().map(r => pub(r)));
      }
      let m = p.match(/^\/api\/reports\/([\w-]+)(\/photo)?$/);
      if (m) {
        const r = db.reports.find(x => x.id === m[1]); if (!r) return json(res, 404, { error: 'غير موجود' });
        if (req.method === 'GET' && m[2]) { if (!r.photo) return json(res, 404, {}); const [h, d] = r.photo.split(','); res.writeHead(200, { 'Content-Type': h.slice(5, h.indexOf(';')), 'Cache-Control': 'max-age=3600' }); return res.end(Buffer.from(d, 'base64')); }
        if (req.method === 'GET') return json(res, 200, pub(r));
        if (req.method === 'PATCH') {
          const rl = role(req); if (!rl) return json(res, 401, { error: 'غير مصرح' });
          if (rl === 'governorate' && !r.escalatedAt) return json(res, 403, { error: 'المحافظة تتعامل فقط مع البلاغات المصعّدة' });
          const b = await body(req);
          if (!STATUSES.includes(b.status)) return json(res, 400, { error: 'حالة غير صحيحة' });
          if (b.status === 'resolved' && !String(b.note || '').trim()) return json(res, 400, { error: 'اكتب ملاحظة الحل' });
          r.status = b.status;
          r.history.push({ at: new Date().toISOString(), type: 'status', status: b.status, by: rl, note: String(b.note || '').slice(0, 500) });
          save(); return json(res, 200, pub(r));
        }
      }
      return json(res, 404, { error: 'غير موجود' });
    }
    let f = p === '/' ? '/index.html' : p === '/dashboard' ? '/dashboard.html' : p;
    const fp = path.join(__dirname, 'public', path.normalize(f).replace(/^(\.\.[\/\\])+/, ''));
    if (!fp.startsWith(path.join(__dirname, 'public')) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' }); fs.createReadStream(fp).pipe(res);
  } catch (e) { json(res, 400, { error: 'طلب غير صالح' }); }
});
if (require.main === module) server.listen(PORT, () => console.log('بلّغ شغال على http://localhost:' + PORT));
module.exports = { server };
