// Optional authenticated browser regressions: FORGE_TEST_USER and FORGE_TEST_PASSWORD.
export async function adminSession(page, base) {
  const user = process.env.FORGE_TEST_USER, password = process.env.FORGE_TEST_PASSWORD;
  if (!user || !password) return;
  await page.goto(base + '/admin', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.locator('.mer-admin:not(.mer-gate)').waitFor();
 await page.getByRole('heading', { name: 'Your store at a glance', exact: true }).waitFor();
}
export async function adminApi(page, base, path, method = 'GET', body) {
  const cookie = (await page.context().cookies(base)).map(c => c.name + '=' + c.value).join('; ');
  const session = await (await fetch(base + '/api/auth/session', { headers: { Cookie: cookie } })).json();
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Forge-CSRF': session.csrfToken, Cookie: cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json(); if (!r.ok) throw Error(data.error);
  if (path === '/api/state' && method === 'GET' && !session.authenticated) throw Error('Admin session required to read private store state.');
  return data;
}
