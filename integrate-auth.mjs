import fs from 'node:fs';
let s = fs.readFileSync('server.mjs', 'utf8');
const replace = (a, b) => { if (!s.includes(a)) throw Error('Missing: ' + a.slice(0, 130)); s = s.replace(a, b); };
replace("import { LOGO_TYPES, MAX_LOGO_BYTES, normalizeSettings } from './src/website.js';", "import { LOGO_TYPES, MAX_LOGO_BYTES, normalizeSettings } from './src/website.js';\nimport { createAuth } from './src/auth.js';\nimport { publicOrder, publicState } from './src/public.js';");
replace("const save = () => { fs.mkdirSync(dataDir, { recursive: true }); const temp = file + '.tmp'; fs.writeFileSync(temp, JSON.stringify(state, null, 2)); fs.renameSync(temp, file); };", "const save = () => { fs.mkdirSync(dataDir, { recursive: true }); const temp = file + '.tmp'; fs.writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 }); fs.renameSync(temp, file); };\nconst COOKIE = 'forge_admin';\nconst auth = createAuth(process.env);\nif (process.env.NODE_ENV === 'production' && !auth.enabled) throw Error('Production requires FORGE_ADMIN_USER, FORGE_ADMIN_PASSWORD_HASH and FORGE_SESSION_SECRET. Run npm run admin:password.');");
replace("const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };", "const json = (res, status, data, extra = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra }); res.end(JSON.stringify(data)); };");
replace("const server = http.createServer(async (req, res) => {\n    try {", `const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    try {`);
replace("if (route === '/api/health') return json(res, 200, { ok: true, store: state.settings.storeName, database: 'local JSON', integrations: state.settings.integrations });", `if (route === '/api/health') return json(res, 200, { ok: true, store: state.settings.storeName });
      if (route === '/api/auth/session' && req.method === 'GET') return json(res, 200, { authenticated: Boolean(auth.verified(req)), enabled: auth.enabled, csrfToken: auth.csrf(req) });
      if (route === '/api/auth/login' && req.method === 'POST') {
        const ip = req.socket.remoteAddress || 'unknown';
        if (auth.limited(ip)) return json(res, 429, { error: 'Too many sign-in attempts. Try again in 15 minutes.' });
        const { user, password } = await read(req);
        if (!auth.enabled) return json(res, 503, { error: 'Admin sign-in is not configured. Run npm run admin:password.' });
        if (!await auth.authenticate(user, password)) { auth.failed(ip); return json(res, 401, { error: 'Incorrect username or password.' }); }
        return json(res, 200, { authenticated: true, csrfToken: auth.csrf(req) }, { 'Set-Cookie': auth.cookieHeader(auth.token(req, crypto.randomUUID())) });
      }
      if (route === '/api/auth/logout' && req.method === 'POST') return json(res, 200, { authenticated: false }, { 'Set-Cookie': auth.cookieHeader('', 0) });
      const admin = () => {
        if (!auth.enabled || !auth.verified(req)) { json(res, 401, { error: 'Sign in to admin to continue.' }); return false; }
        if (req.method !== 'GET' && !auth.csrfValid(req)) { json(res, 403, { error: 'Your admin session changed. Refresh and sign in again.' }); return false; }
        return true;
      };`);
replace("if (route === '/api/state' && req.method === 'GET') return json(res, 200, state);", "if (route === '/api/state' && req.method === 'GET') return json(res, 200, auth.enabled && auth.verified(req) ? state : publicState(state));");
replace("if (route === '/api/state' && req.method === 'PUT') { const next = await read(req);", "if (route === '/api/state' && req.method === 'PUT') { if (!admin()) return; const next = await read(req);");
replace("if (route === '/api/reset' && req.method === 'POST') { state = seed(); save(); return json(res, 200, state); }", "if (route === '/api/reset' && req.method === 'POST') { if (!admin()) return; state = seed(); save(); return json(res, 200, state); }");
replace("if (route === '/api/reset' && req.method === 'GET') { state = seed(); save(); return json(res, 200, state); }", "if (route === '/api/reset') return json(res, 405, { error: 'Method not allowed' });");
replace("if (route === '/api/uploads/logo' && req.method === 'POST') {", "if (route === '/api/uploads/logo' && req.method === 'POST') { if (!admin()) return;");
replace("if (route === '/api/products' && req.method === 'POST') { const input = await read(req);", "if (route === '/api/products' && req.method === 'POST') { if (!admin()) return; const input = await read(req);");
replace("const order = placeOrder(state, input); save(); return json(res, 201, { order }); }\n      if (route === '/api/carts' && req.method === 'POST')", "const order = placeOrder(state, input); save(); return json(res, 201, { order: { ...publicOrder(order), receiptToken: auth.sign(order.id) } }); }\n      if (route === '/api/carts' && req.method === 'POST')");
replace("if (route === '/api/carts' && req.method === 'GET') return json(res, 200, { carts: state.carts });", "if (route === '/api/carts' && req.method === 'GET') { if (!admin()) return; return json(res, 200, { carts: state.carts }); }");
replace("if (route === '/api/orders' && req.method === 'POST') { const input = await read(req); const order = placeOrder(state, input); save(); return json(res, 201, { order }); }", `if (route === '/api/orders' && req.method === 'POST') { if (!admin()) return; const input = await read(req); const order = placeOrder(state, input); save(); return json(res, 201, { order }); }
      if (route === '/api/order-lookup' && req.method === 'POST') {
        const ip = req.socket.remoteAddress || 'unknown';
        if (auth.limited(ip)) return json(res, 429, { error: 'Too many lookups. Try again in 15 minutes.' });
        const { email, number } = await read(req);
        const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
        const orders = state.orders.filter(o => o.email === normalized && String(o.number) === String(number).trim());
        if (!orders.length) auth.failed(ip);
        return json(res, 200, { orders: orders.map(o => ({ ...publicOrder(o), receiptToken: auth.sign(o.id) })) });
      }`);
replace("if (route === '/api/orders' && req.method === 'GET') return json(res, 200, { orders: state.orders });", "if (route === '/api/orders' && req.method === 'GET') { if (!admin()) return; return json(res, 200, { orders: state.orders }); }");
replace("if (route.startsWith('/api/orders/') && req.method === 'GET') { const order = state.orders.find(o => o.id === route.split('/').at(-1)); return order ? json(res, 200, { order }) : json(res, 404, { error: 'Order not found' }); }", "if (route.startsWith('/api/orders/') && req.method === 'GET') { const id = route.split('/').at(-1); const order = state.orders.find(o => o.id === id); if (!order) return json(res, 404, { error: 'Order not found' }); if (auth.enabled && auth.verified(req)) return json(res, 200, { order }); const token = req.headers['x-order-token']; if (typeof token !== 'string' || token.length > 512 || !auth.verified({ headers: { cookie: COOKIE + '=' + token } })) return json(res, 401, { error: 'Use your order confirmation link or look up your order.' }); return json(res, 200, { order: publicOrder(order) }); }");
replace("if (route.startsWith('/api/orders/') && req.method === 'PATCH') { const input = await read(req);", "if (route.startsWith('/api/orders/') && req.method === 'PATCH') { if (!admin()) return; const input = await read(req);");
replace("if (route === '/api/mcp' && req.method === 'POST') { const input = await read(req);", "if (route === '/api/mcp' && req.method === 'POST') { if (!admin()) return; const input = await read(req);");
replace("Forge Commerce Â· Forge preview at http://${host}:${port} Â· Admin: /admin", "Forge Commerce · Forge preview at http://${host}:${port} · Admin: /admin");
fs.writeFileSync('server.mjs', s);
