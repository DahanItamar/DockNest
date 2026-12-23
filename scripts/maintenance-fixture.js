import { readFile } from 'node:fs/promises';
import { maintenanceDefaults } from '../shared/maintenance-design.js';
import { startingLook } from '../shared/maintenance-look.js';

const pictures = JSON.parse(await readFile(new URL('../tests/fixtures/maintenance-logos.json', import.meta.url), 'utf8'));
const LOGO = 'a'.repeat(64), CUSTOM = '11111111-2222-4333-8444-555555555555';
const at = hours => new Date(Date.now() + hours * 3_600_000).toISOString();

export function app(siteId, name, status, extra = {}) {
  return { siteId, name, status, oldDesign: false, lastKnown: null, onSince: null, holder: null, checkedAt: at(-0.05), triedAt: at(-0.05), checkError: null, limitMinutes: null, endsAt: null, endTries: 0, nextTryAt: null, endError: null, request: null, requestedAt: null, publishedAt: at(-24), publishError: null, setupError: null, canSetUp: true, job: null, waiting: null, ...extra };
}
export function fixture() {
  const apps = [
    app('docs', 'Docs', 'on', { onSince: at(-2), holder: 'manual', limitMinutes: 240, endsAt: at(2) }),
    app('photos', 'Photos', 'on_job', { onSince: at(-1), holder: 'job' }),
    app('shop', 'Shop', 'on', { onSince: at(-1), holder: 'manual' }),
    app('portal', 'Customer portal', 'old_design', { oldDesign: true }),
    app('news', 'Newsletter', 'unknown', { checkError: 'unreachable', lastKnown: 'on', checkedAt: at(-8) }),
    app('booking', 'Booking', 'ready'),
    app('invoices', 'Invoices', 'ready'),
    app('store', 'Warehouse stock and delivery planning for all branches', 'ready'),
    app('north', 'חנות ההזמנות של הסניף הצפוני', 'ready'),
    app('wiki', 'Wiki', 'not_set_up'),
    app('landing', 'Landing page', 'not_needed'),
  ];
  const shared = { ...maintenanceDefaults, businessName: 'Harbor Lane Bakery', color: '#0F766E', template: 'centered', logo: LOGO, email: 'hello@example.com', phone: '+1 555 0100', statusUrl: 'https://status.example.com', custom: CUSTOM };
  const look = { ...startingLook('centered'), card: 'clear', background: { type: 'gradient', from: '#1E2A47', to: '#0F766E', direction: 'diagonal' } };
  return {
    apps,
    sites: apps.map(item => ({ id: item.siteId, name: item.name, serverId: 'host', config: { domains: [(item.siteId === 'portal' ? 'customer' : item.siteId === 'news' ? 'newsletter' : item.siteId) + '.example.com'], ...(item.status === 'not_needed' ? { kind: 'static' } : {}) } })),
    jobs: [{ id: 'j1', siteId: 'photos', type: 'backup', status: 'copying', createdAt: at(-1) }],
    designs: { shared, own: [], apps: apps.filter(item => item.status !== 'not_needed').map(item => ({ id: item.siteId, source: 'shared', clientId: null, clientsDiffer: false })) },
    custom: [{ id: CUSTOM, name: 'Evening counter', kind: 'blocks', base: 'centered', look, picture: null, revision: 1, usedBy: { scopes: [{ scope: 'shared', id: null }], apps: [] } }],
    clients: [],
    alerts: { nodes: [], rules: [] },
  };
}
export async function mountMaintenance(page, sites) {
  const shown = () => sites().map(site => ({ ...site, needed: site.config?.kind !== 'static' }));
  const answers = {
    '/api/maintenance/apps': () => ({ apps: shown().map(site => app(site.id, site.name, site.needed ? 'ready' : 'not_needed', { canSetUp: site.needed })) }),
    '/api/maintenance/designs': () => ({ shared: maintenanceDefaults, own: [], apps: shown().filter(site => site.needed).map(site => ({ id: site.id, source: 'shared', clientId: null, clientsDiffer: false })) }),
    '/api/maintenance/custom': () => ({ designs: [], limit: 50 }),
    '/api/clients': () => ({ clients: [] }),
  };
  for (const [path, answer] of Object.entries(answers)) await page.route('**' + path, route => route.fulfill({ json: answer() }));
}
export async function mount(page, data, { role = 'admin', handle } = {}) {
  const calls = [];
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname.slice(4), method = request.method();
    const raw = request.postData();
    const body = raw && request.headers()['content-type']?.includes('json') ? JSON.parse(raw) : null;
    if (method !== 'GET' && !path.startsWith('/auth/')) calls.push({ method, path, body });
    const answer = handle && await handle({ method, path, body, data });
    if (answer) return route.fulfill(answer);
    if (path === '/auth/status') return route.fulfill({ json: { authenticated: true, csrfToken: 'fixture', user: { id: 'u', name: 'Admin', role } } });
    if (path === '/state') return route.fulfill({ json: { servers: [{ id: 'host', name: 'Production' }], sites: data.sites, jobs: data.jobs, backups: [], audit: [], policies: [], storage: { used: 0, total: 1e12 }, maintenance: {} } });
    if (path === '/maintenance/apps') return route.fulfill({ json: { apps: data.apps.map(item => ({ ...item, canSetUp: role === 'admin' && item.status !== 'not_needed' })) } });
    if (path === '/maintenance/designs') return route.fulfill({ json: data.designs });
    if (path === '/maintenance/custom') return route.fulfill({ json: { designs: data.custom, limit: 50 } });
    if (path === '/clients') return route.fulfill({ json: { clients: data.clients } });
    if (path === '/alerts') return route.fulfill({ json: data.alerts });
    if (path.startsWith('/maintenance/logos/')) return route.fulfill({ contentType: 'image/png', body: Buffer.from(pictures.png ?? Object.values(pictures)[0], 'base64') });
    return route.fulfill({ json: {} });
  });
  return calls;
}
