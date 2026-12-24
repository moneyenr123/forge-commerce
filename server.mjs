import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seed, placeOrder, refundOrder, fulfillOrder, totals, productStock, validateCart, cents, uid, slug, money } from './src/engine.js';
import { LOGO_TYPES, MAX_LOGO_BYTES, normalizeSettings } from './src/website.js';
import { createAuth } from './src/auth.js';
import { publicOrder, publicState } from './src/public.js';
const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.MERIDIAN_DATA_DIR || path.join(root, 'data');
const file = path.join(dataDir, 'store.json');
fs.mkdirSync(dataDir, { recursive: true });
let state;
try { state = JSON.parse(fs.readFileSync(file, 'utf8')); state.settings = normalizeSettings(state.settings); } catch { state = seed(); }
const save = () => { fs.mkdirSync(dataDir, { recursive: true }); const temp = file + '.tmp'; fs.writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 }); fs.renameSync(temp, file); };
const COOKIE = 'forge_admin';
const auth = createAuth(process.env);
if (process.env.NODE_ENV === 'production' && !auth.enabled) throw Error('Production requires FORGE_ADMIN_USER, FORGE_ADMIN_PASSWORD_HASH and FORGE_SESSION_SECRET. Run npm run admin:password.');
const json = (res, status, data, extra = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra }); res.end(JSON.stringify(data)); };
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json' };
const read = async req => { const chunks = []; let size = 0; for await (const chunk of req) { size += chunk.length; if (size > 2_000_000) throw Error('Request body too large'); chunks.push(chunk); } try { return JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw Error('Invalid JSON'); } };
export function createServer(port = Number(process.env.PORT) || 4180, host = process.env.HOST || '127.0.0.1') {
  const dist = path.join(root, 'dist');
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = url.pathname;
      if (route === '/api/health') return json(res, 200, { ok: true, store: state.settings.storeName });
      if (route === '/api/auth/session' && req.method === 'GET') return json(res, 200, { authenticated: Boolean(auth.verified(req)), enabled: auth.enabled, csrfToken: auth.csrf(req) });
      if (route === '/api/auth/login' && req.method === 'POST') {
        const ip = req.socket.remoteAddress || 'unknown';
        if (auth.limited(ip)) return json(res, 429, { error: 'Too many sign-in attempts. Try again in 15 minutes.' });
        const { user, password } = await read(req);
        if (!auth.enabled) return json(res, 503, { error: 'Admin sign-in is not configured. Run npm run admin:password.' });
        if (!await auth.authenticate(user, password)) { auth.failed(ip); return json(res, 401, { error: 'Incorrect username or password.' }); }
        return json(res, 200, { authenticated: true, csrfToken: auth.csrf(req) }, { 'Set-Cookie': auth.cookieHeader(auth.token(req, crypto.randomUUID())) });
      }
      if (route === '/api/auth/logout' && req.method === 'POST') { if (auth.enabled && auth.verified(req) && !auth.csrfValid(req)) return json(res, 403, { error: 'Your admin session changed. Refresh and sign in again.' }); return json(res, 200, { authenticated: false }, { 'Set-Cookie': auth.cookieHeader('', 0) }); }
      const admin = () => {
        if (!auth.enabled || !auth.verified(req)) { json(res, 401, { error: 'Sign in to admin to continue.' }); return false; }
        if (req.method !== 'GET' && !auth.csrfValid(req)) { json(res, 403, { error: 'Your admin session changed. Refresh and sign in again.' }); return false; }
        return true;
      };
      if (route === '/api/state' && req.method === 'GET') return json(res, 200, auth.enabled && auth.verified(req) ? state : publicState(state));
      if (route === '/api/state' && req.method === 'PUT') { if (!admin()) return; const next = await read(req); if (next.version !== 1 || !Array.isArray(next.products) || !Array.isArray(next.orders) || !next.settings) return json(res, 422, { error: 'Invalid store data' }); state = { ...next, settings: normalizeSettings(next.settings) }; save(); return json(res, 200, { ok: true }); }
      if (route === '/api/reset' && req.method === 'POST') { if (!admin()) return; state = seed(); save(); return json(res, 200, state); }
      if (route === '/api/reset') return json(res, 405, { error: 'Method not allowed' });
      if (route === '/api/uploads/logo' && req.method === 'POST') { if (!admin()) return;
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > MAX_LOGO_BYTES) return json(res, 413, { error: 'Logo is too large. Choose an image up to 3 MB.' }); chunks.push(chunk); }
        const image = Buffer.concat(chunks);
        const png = image.length > 24 && image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        const jpg = image.length > 3 && image[0] === 255 && image[1] === 216 && image[2] === 255;
        const webp = image.length > 12 && image.subarray(0, 4).toString() === 'RIFF' && image.subarray(8, 12).toString() === 'WEBP';
        const mime = png ? 'image/png' : jpg ? 'image/jpeg' : webp ? 'image/webp' : '';
        if (!LOGO_TYPES.includes(mime) || !image.length) return json(res, 415, { error: 'Choose a PNG, WebP or JPG logo image.' });
        const dir = path.join(dataDir, 'uploads'); fs.mkdirSync(dir, { recursive: true });
        const name = 'logo-' + uid('img').slice(4) + '.' + (png ? 'png' : jpg ? 'jpg' : 'webp');
        await fs.promises.writeFile(path.join(dir, name), image, { flag: 'wx' });
        return json(res, 201, { url: '/uploads/' + name });
      }
      if (route === '/api/products' && req.method === 'GET') return json(res, 200, { products: state.products.filter(p => p.published).map(p => ({ ...p, available: productStock(state, p.id) })) });
      if (route === '/api/products' && req.method === 'POST') { if (!admin()) return; const input = await read(req); if (!input.title || !Number.isInteger(input.price) || input.price < 0 || !input.handle) return json(res, 422, { error: 'Title, handle and price in cents are required' }); if (state.products.some(p => p.handle === input.handle)) return json(res, 409, { error: 'Handle already exists' }); const p = { id: uid('product'), kind: 'product', status: 'active', published: true, stock: 0, images: [], displayTitle: input.title.toUpperCase(), size: '', fragrance: '', description: '', instructions: '', ingredients: '', components: [], sku: null, ...input }; state.products.push(p); save(); return json(res, 201, p); }
      if (route === '/api/quote' && req.method === 'POST') { const input = await read(req); return json(res, 200, totals(state, input.lines, input.code, input.shippingMethod)); }
      if (route === '/api/checkout' && req.method === 'POST') { const input = await read(req); if (state.settings.integrations.stripe) return json(res, 409, { error: 'Live Stripe checkout is not configured in this local build. Use test checkout.' }); const order = placeOrder(state, input); save(); return json(res, 201, { order: { ...publicOrder(order), receiptToken: auth.receipt(order.id) } }); }
      if (route === '/api/carts' && req.method === 'POST') { const input = await read(req); if (!input.id || !Array.isArray(input.lines)) return json(res, 422, { error: 'Cart id and lines required' }); const cart = { id: String(input.id).slice(0, 64), email: input.email || '', lines: input.lines, updatedAt: Date.now() }; state.carts = [...state.carts.filter(c => c.id !== cart.id), cart].slice(-100); save(); return json(res, 200, { ok: true }); }
      if (route === '/api/carts' && req.method === 'GET') { if (!admin()) return; return json(res, 200, { carts: state.carts }); }
      if (route === '/api/subscribers' && req.method === 'POST') { const { email, consent = false } = await read(req); if (!/^\S+@\S+\.\S+$/.test(email || '') || !consent) return json(res, 422, { error: 'Enter a valid email and consent to marketing.' }); if (!state.subscribers.some(s => s.email.toLowerCase() === email.trim().toLowerCase())) state.subscribers.push({ id: uid('subscriber'), email: email.trim().toLowerCase(), consent: true, createdAt: Date.now() }); save(); return json(res, 200, { ok: true }); }
      if (route === '/api/messages' && req.method === 'POST') { const { name, email, phone = '', comment } = await read(req); if (![name, email, comment].every(v => typeof v === 'string' && v.trim()) || !/^\S+@\S+\.\S+$/.test(email.trim()) || typeof phone !== 'string') return json(res, 422, { error: 'Enter your name, email and message.' }); const message = { id: uid('message'), name: name.trim().slice(0, 160), email: email.trim().slice(0, 254), phone: phone.trim().slice(0, 50), comment: comment.trim().slice(0, 5000), date: Date.now() }; state.messages = [...(state.messages || []), message].slice(-500); save(); return json(res, 201, { ok: true, message }); }
      if (route === '/api/orders' && req.method === 'POST') { if (!admin()) return; const input = await read(req); const order = placeOrder(state, input); save(); return json(res, 201, { order }); }
      if (route === '/api/order-lookup' && req.method === 'POST') {
        const ip = req.socket.remoteAddress || 'unknown';
        if (auth.limited(ip)) return json(res, 429, { error: 'Too many lookups. Try again in 15 minutes.' });
        const { email, number } = await read(req);
        const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
        if (!normalized || normalized.length > 254 || typeof number !== 'string' && typeof number !== 'number' || String(number).trim().length > 24) return json(res, 422, { error: 'Enter the email and order number from your confirmation.' });
        const orders = state.orders.filter(o => o.email === normalized && String(o.number) === String(number).trim());
        if (!orders.length) auth.failed(ip);
        return json(res, 200, { orders: orders.map(o => ({ ...publicOrder(o), receiptToken: auth.receipt(o.id) })) });
      }
      if (route === '/api/orders' && req.method === 'GET') { if (!admin()) return; return json(res, 200, { orders: state.orders }); }
      if (route.startsWith('/api/orders/') && req.method === 'GET') { const id = route.split('/').at(-1); const order = state.orders.find(o => o.id === id); if (!order) return json(res, 404, { error: 'Order not found' }); if (auth.enabled && auth.verified(req)) return json(res, 200, { order }); if (!auth.receiptValid(id, req.headers['x-order-token'])) return json(res, 401, { error: 'Use your order confirmation link or look up your order.' }); return json(res, 200, { order: publicOrder(order) }); }
      if (route.startsWith('/api/orders/') && req.method === 'PATCH') { if (!admin()) return; const input = await read(req); const id = route.split('/').at(-1); if (input.refundCents !== undefined) refundOrder(state, id, input.refundCents, input.restock !== false); if (input.tracking !== undefined) fulfillOrder(state, id, input.tracking, input.carrier || 'USPS'); save(); return json(res, 200, { order: state.orders.find(o => o.id === id) }); }
      if (route === '/api/mcp' && req.method === 'POST') { if (!admin()) return; const input = await read(req); if (input.jsonrpc !== '2.0' || typeof input.method !== 'string') return json(res, 400, { jsonrpc: '2.0', id: input.id || null, error: { code: -32600, message: 'Invalid JSON-RPC request' } }); const tools = ['list_products','get_inventory','list_orders','get_analytics','update_product','update_inventory','set_theme']; if (input.method === 'initialize') return json(res, 200, { jsonrpc: '2.0', id: input.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'forge-commerce', version: '0.1.0' } } }); if (input.method === 'notifications/initialized') { res.writeHead(202); return res.end(); } if (input.method === 'ping') return json(res, 200, { jsonrpc: '2.0', id: input.id, result: {} }); if (input.method === 'tools/list') return json(res, 200, { jsonrpc: '2.0', id: input.id, result: { tools: tools.map(name => ({ name, description: 'Forge Forge ' + name.replaceAll('_', ' '), inputSchema: { type: 'object', properties: {} } })) } }); if (input.method !== 'tools/call') return json(res, 200, { jsonrpc: '2.0', id: input.id, error: { code: -32601, message: 'Method not found' } }); const name = input.params?.name; const args = input.params?.arguments || {}; const result = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] }); let value; if (name === 'list_products') value = state.products.filter(p => p.published).map(p => ({ id: p.id, title: p.title, price: p.price, available: productStock(state, p.id) })); else if (name === 'get_inventory') value = state.products.map(p => ({ id: p.id, title: p.title, stock: productStock(state, p.id), components: p.components })); else if (name === 'list_orders') value = state.orders.map(o => ({ id: o.id, number: o.number, status: o.status, total: o.total })); else if (name === 'get_analytics') value = { orders: state.orders.length, revenue: state.orders.reduce((s,o)=>s+o.total,0), customers: state.customers.length }; else if (name === 'update_product' && state.products.some(p => p.id === args.id)) { const p = state.products.find(p => p.id === args.id); if (args.title !== undefined) p.title = String(args.title); if (args.description !== undefined) p.description = String(args.description); if (args.price !== undefined && Number.isInteger(args.price) && args.price >= 0) p.price = args.price; value = p; } else if (name === 'update_inventory' && state.products.some(p => p.id === args.id && p.kind !== 'bundle') && Number.isInteger(args.stock) && args.stock >= 0) { state.products.find(p => p.id === args.id).stock = args.stock; value = { id: args.id, stock: args.stock }; } else if (name === 'set_theme' && typeof args.headline === 'string') { state.settings.heroHeadline = args.headline; value = { headline: state.settings.heroHeadline }; } else return json(res, 200, { jsonrpc: '2.0', id: input.id, error: { code: -32602, message: 'Unknown tool or invalid arguments' } }); save(); return json(res, 200, { jsonrpc: '2.0', id: input.id, result: result(value) }); }
      if (route.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
      const folder = fs.existsSync(path.join(dist, 'index.html')) ? dist : path.join(root, 'public');
      let target = path.resolve(folder, '.' + decodeURIComponent(route));
      const upload = route.startsWith('/uploads/') && /^\/uploads\/logo-[a-z0-9]+\.(png|jpg|webp)$/.test(route);
      if (upload) target = path.join(dataDir, route);
      const allowedFolder = upload ? path.resolve(dataDir) : folder;
      if (!target.startsWith(allowedFolder + path.sep) && target !== allowedFolder) return json(res, 403, { error: 'Forbidden' });
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
      if (!fs.existsSync(target)) { if (fs.existsSync(path.join(dist, 'index.html'))) target = path.join(dist, 'index.html'); else return json(res, 404, { error: 'Not found' }); }
      const stat = fs.statSync(target);
      res.writeHead(200, { 'Content-Type': types[path.extname(target)] || 'application/octet-stream', 'Content-Length': stat.size, 'Cache-Control': target.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache' });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(target).pipe(res);
    } catch (e) { json(res, 400, { error: e.message }); }
  });
  server.listen(port, host, () => console.log(`Forge Commerce · ${state.settings.storeName} at http://${host}:${port} · Admin: /admin`));
  const shutdown = () => { server.close(() => process.exit(0)); server.closeIdleConnections(); };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  return server;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) createServer();
