import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MAINTENANCE_THEMES, MAINTENANCE_LIMITS, maintenanceDefaults, maintenanceDefaultText, maintenanceDesign, maintenanceEmail, maintenancePhone, maintenanceStatusUrl, normalizeMaintenance, storedMaintenance } from '../shared/maintenance-design.js';
import { renderMaintenancePage, writingOf } from '../shared/maintenance-page.js';
import { contrastRatio, maintenancePalette } from '../shared/maintenance-colors.js';

const LOGO = 'a'.repeat(64);
const full = { ...maintenanceDefaults, businessName: 'Harbor Lane Bakery', logo: LOGO, email: 'hello@example.com', phone: '+1 555 0100', statusUrl: 'https://status.example.com/' };
const everyTheme = work => { for (const template of MAINTENANCE_THEMES) work(template); };
const between = (html, from, to) => { const start = html.indexOf(from) + from.length; return html.slice(start, html.indexOf(to, start)); };
const tagsOf = html => [...between(html, '<body', '</body>').matchAll(/<([a-z0-9]+)/g)].map(match => match[1]).join(' ');

test('an old saved design keeps its text, color and heading style and gets the closest theme', () => {
  for (const [layout, template] of [['studio', 'split'], ['editorial', 'centered'], ['compact', 'minimal']]) {
    const design = maintenanceDesign({ title: 'Our own words', message: 'First line\nSecond line', color: '#123abc', layout, theme: 'light', typeScale: 'bold' });
    assert.deepEqual(design, { ...maintenanceDefaults, title: 'Our own words', message: 'First line\nSecond line', color: '#123ABC', template, typeScale: 'bold' });
    assert.equal(normalizeMaintenance(design).layout, layout);
  }
  assert.deepEqual(maintenanceDesign(null), maintenanceDefaults);
  assert.deepEqual([maintenanceDefaults.template, maintenanceDefaults.mode], ['split', 'light']);
  assert.deepEqual(maintenanceDesign({ template: 'x', mode: 'x', color: 'red;}', logo: '../x', logoPlate: 'x', language: 'x', email: 'x', phone: 'x', statusUrl: 'http://x', layout: '__proto__' }), maintenanceDefaults);
});

test('version 3.0.11 can still read the shared design, and a save there is read back with the newer text', () => {
  const release3011 = value => ({ title: typeof value.title === 'string' && value.title.trim() ? value.title.slice(0, 150) : 'default', message: typeof value.message === 'string' && value.message.trim() ? value.message.slice(0, 1000) : 'default', color: /^#[0-9a-f]{6}$/i.test(value.color || '') ? value.color : 'default', layout: ['studio', 'editorial', 'compact'].includes(value.layout) ? value.layout : 'default', theme: 'light', typeScale: ['balanced', 'bold'].includes(value.typeScale) ? value.typeScale : 'default' });
  const layouts = { split: 'studio', centered: 'editorial', minimal: 'compact', business: 'compact', bold: 'compact' };
  everyTheme(template => {
    const design = { ...full, template, mode: 'dark' }, stored = JSON.parse(JSON.stringify(storedMaintenance(design)));
    assert.deepEqual(release3011(stored), { title: full.title, message: full.message, color: full.color, layout: layouts[template], theme: 'light', typeScale: template === 'bold' ? 'bold' : 'balanced' });
    assert.deepEqual(maintenanceDesign(stored), design, 'nothing is lost in 3.0.12');
    const savedThere = { ...release3011(stored), title: 'Written in 3.0.11' };
    assert.deepEqual(maintenanceDesign(savedThere), { ...maintenanceDefaults, title: 'Written in 3.0.11', template: { studio: 'split', editorial: 'centered', compact: 'minimal' }[layouts[template]], typeScale: savedThere.typeScale });
  });
});

test('contact details: what is accepted, how it is stored, what is refused', () => {
  assert.equal(maintenanceEmail(' info+site@example.com '), 'info+site@example.com');
  for (const bad of ['info', 'info@localhost', 'a@b', 'info@example.com?bcc=x@example.com', 'a@example.com&cc=b', 'a%0abcc@example.com', 'a b@example.com', 'a@example.com\nbcc:x@example.com', '"a"@example.com', 'javascript:alert(1)@example.com', 'a@192.0.2.1', 'a@-example.com', 'a@example..com', `${'a'.repeat(250)}@example.com`]) assert.equal(maintenanceEmail(bad), null, bad);
  for (const good of ['+1 555 0100', '(03) 555-0100', '+972 (0)3-555-0100', '*2700', '100', '\u202a+972 3 555 0100\u202c']) assert.ok(maintenancePhone(good), good);
  for (const bad of ['12', '#21#', '*1', '*1234567', '+1+2 555', '555-0100 ext 3', '1'.repeat(16), 'tel:+1555', '555;phone-context=x', '5'.repeat(3) + ' '.repeat(3) + '%0a']) assert.equal(maintenancePhone(bad), null, bad);
  assert.equal(maintenanceStatusUrl('HTTPS://Status.Example.com'), 'https://status.example.com/');
  assert.equal(maintenanceStatusUrl('https://status.example.com/a"onclick="x'), 'https://status.example.com/a%22onclick=%22x');
  for (const bad of ['http://status.example.com', 'javascript:alert(1)', 'data:text/html,x', '//example.com', 'https://user:pass@example.com', 'https://user@example.com', 'https://192.0.2.1/', 'https://3221225985/', 'https://0xC0000201/', 'https://[2001:db8::1]/', 'https://localhost/', 'https://nas.local/', 'https://x.localhost/', 'https://intranet/', 'https://example.com\\@evil.example', 'https://exa mple.com', 'https://example.com/\u202egnp.exe', 'https://' + 'a'.repeat(300) + '.com', 'https://example.com/' + 'ש'.repeat(100), 'mailto:a@example.com', 'vbscript:x', ' ftp://example.com']) assert.equal(maintenanceStatusUrl(bad), null, bad);
  for (const read of [maintenanceEmail, maintenancePhone, maintenanceStatusUrl]) assert.equal(read('  '), '');
});

const attacks = ['</title><script>evil()</script>', '"><img src=x onerror=evil()>', "' onmouseover='evil()", '&lt;script&gt;&#x3c;', '</style><style>*{display:none}', '</h1></main><footer>', '{{evil}}${evil}', 'javascript:evil()', 'data:text/html,<script>evil()</script>', '${alert(1)}', '\u202eevil\u202c \u200b\u2066x\u2069', '<!--', ']]>', '\0\x1b[31m', '"'.repeat(1000), 'url(https://evil.example/x)', '\ud800'];
test('hostile text in any field of any theme stays text', () => {
  everyTheme(template => {
    const clean = tagsOf(renderMaintenancePage({ ...full, template, language: 'en' }));
    for (const attack of attacks) for (const field of ['title', 'message', 'businessName', 'color', 'template', 'mode', 'typeScale', 'language', 'logo', 'logoPlate', 'email', 'phone', 'statusUrl']) {
      const html = renderMaintenancePage({ ...full, template, language: 'en', [field]: attack }), label = `${template} ${field} ${attack.slice(0, 20)}`;
      const checked = field === 'template' ? tagsOf(renderMaintenancePage({ ...full, language: 'en' })) : clean;
      if (['title', 'message', 'businessName', 'color', 'mode', 'typeScale', 'language', 'logoPlate', 'template'].includes(field) && !(field === 'businessName' && !maintenanceDesign({ businessName: attack }).businessName)) assert.equal(tagsOf(html), checked, label);
      assert.equal(html.match(/<script>/g).length, 1, label); assert.equal(html.match(/<style>/g).length, 1, label); assert.equal(html.match(/<title>/g).length, 1, label);
      assert.ok(!/<[^>]*\son(?!click="location\.reload\(\)")[a-z]+=/i.test(html.replace(/="[^"]*"/g, value => (value === '="location.reload()"' ? value : '=""')).replace(/ onclick="location\.reload\(\)"/, '')), label);
      assert.ok(!/[\u202a-\u202e\u2066-\u2069\u200b\0\x1b]/.test(html), label);
      for (const address of html.matchAll(/(?:href|src)="([^"]*)"/g)) assert.match(address[1], /^(?:mailto:hello@example\.com|tel:\+15550100|https:\/\/status\.example\.com\/|https:\/\/github\.com\/DahanItamar\/DockNest|\/api\/maintenance\/logos\/a{64})$/, label);
      assert.ok(!html.includes('evil.example/x)') || field === 'title' || field === 'message' || field === 'businessName', label);
    }
  });
});

test('the logo and the font are only a DockNest path or data the server made', () => {
  const picture = 'data:image/png;base64,iVBORw0KGgo=', page = logo => renderMaintenancePage(full, { logo });
  assert.ok(page(picture).includes(`src="${picture}"`)); assert.ok(renderMaintenancePage(full).includes(`src="/api/maintenance/logos/${LOGO}"`));
  for (const bad of ['https://evil.example/x.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:text/html;base64,PHN2Zz4=', 'data:image/png;base64,x" onerror="evil()', '/api/maintenance/logos/../../state', 'javascript:evil()', picture + '\n']) assert.ok(!page(bad).includes('<img'), bad);
  assert.ok(!renderMaintenancePage({ ...full, logo: null }, { logo: picture }).includes('<img'), 'no picture without a logo in the design');
  assert.ok(renderMaintenancePage(full, { font: "x');color:red" }).includes("url('/fonts/Roboto-Latin.woff2')"));
});

test('the published page asks no other server for anything and is found by the probe', () => {
  everyTheme(template => {
    const html = renderMaintenancePage({ ...full, template, mode: 'auto' }, { font: 'data:font/woff2;base64,AAAA', logo: 'data:image/png;base64,AAAA' });
    assert.ok(Buffer.from(html).subarray(0, 1024).includes('content="dbm-maintenance-v1"'));
    assert.deepEqual([...html.matchAll(/https?:\/\/[^"'\s<]+/g)].map(match => match[0]), ['https://status.example.com/', 'https://github.com/DahanItamar/DockNest']);
    assert.deepEqual([...html.matchAll(/url\('([^']+)'\)/g)].map(match => match[1]), ['data:font/woff2;base64,AAAA']);
    assert.ok(!/@import|<link|<iframe|srcset/.test(html));
  });
});

test('the page looks for the app itself and never sends a form again', async () => {
  const code = between(renderMaintenancePage(full), '<script>', '</script>'), seen = [];
  const run = async (answer, hash = '') => {
    let check, delay; const location = { href: 'https://shop.example.com/cart' + hash, hash, reload: () => seen.push('reload'), replace: address => seen.push('replace ' + address) };
    new Function('setInterval', 'fetch', 'location', 'AbortSignal', code)((work, ms) => { check = work; delay = ms; }, async (address, options) => { seen.push([address, options.method, options.cache, options.redirect]); if (answer instanceof Error) throw answer; return { status: answer }; }, location, { timeout: ms => { assert.equal(ms, 4000); return null; } });
    assert.equal(delay, 15000); seen.length = 0; await check(); return seen.slice(1);
  };
  for (const status of [200, 0, 301, 401, 404, 405, 500, 501]) assert.deepEqual(await run(status), ['replace https://shop.example.com/cart'], String(status));
  for (const waiting of [502, 503, 504, 522, new Error('offline')]) assert.deepEqual(await run(waiting), [], String(waiting));
  assert.deepEqual(await run(200, '#/orders'), ['reload'], 'an address with a # needs a real reload');
  await run(503); assert.deepEqual(seen, [['https://shop.example.com/cart', 'HEAD', 'no-store', 'manual']]);
  const preview = renderMaintenancePage(full, { interactive: false }); assert.ok(!preview.includes('<script') && !preview.includes('onclick') && preview.includes(' disabled'));
});

const steps = [0, 51, 102, 153, 204, 255], hex = value => value.toString(16).padStart(2, '0').toUpperCase();
const accents = [...steps.flatMap(red => steps.flatMap(green => steps.map(blue => '#' + hex(red) + hex(green) + hex(blue)))), '#808080', '#767676', '#FFFF00', '#5E35B1', '#0F766E', '#7F7F7F', '#111927', '#EEF2F6', '#364152'];
test('all text reaches 4.5:1 and every edge 3:1, whatever color is chosen', () => {
  for (const template of MAINTENANCE_THEMES) for (const scheme of ['light', 'dark']) for (const accent of accents) {
    const color = maintenancePalette(accent, template, scheme), label = `${template} ${scheme} ${accent}`;
    for (const back of [color.page, color.card]) {
      for (const text of [color.text, color.muted, color.title, color.detail]) assert.ok(contrastRatio(text, back) >= 4.5, `${label} ${text} on ${back}`);
      assert.ok(contrastRatio(color.text, back) >= 3, label + ' button edge and focus ring');
    }
    assert.ok(contrastRatio(color.buttonText, color.button) >= 4.5, label + ' button text');
  }
});

test('Light and Dark write one color set, Match device writes both', () => {
  const css = mode => between(renderMaintenancePage({ ...full, mode }), '<style>', '</style>');
  assert.ok(css('light').includes('color-scheme:light') && !css('light').includes('color-scheme:dark') && !css('light').includes('prefers-color-scheme'));
  assert.ok(css('dark').includes('color-scheme:dark') && !css('dark').includes('color-scheme:light'));
  assert.match(css('auto'), /:root\{color-scheme:light;[^}]+\}@media\(prefers-color-scheme:dark\)\{:root\{color-scheme:dark;/);
});

test('the plate behind the logo: automatic in dark and on Bold, or as chosen', () => {
  const plate = design => between(renderMaintenancePage({ ...full, ...design }), '--plate:', '}');
  assert.equal(plate({}), 'transparent;--plate-space:0');
  assert.equal(plate({ mode: 'dark' }), '#FFFFFF;--plate-space:8px'); assert.equal(plate({ template: 'bold' }), '#FFFFFF;--plate-space:8px');
  for (const template of MAINTENANCE_THEMES) { assert.equal(plate({ template, logoPlate: 'light' }), '#FFFFFF;--plate-space:8px'); assert.equal(plate({ template, logoPlate: 'dark' }), '#364152;--plate-space:8px'); }
});

test('the language follows the words: Hebrew from 30% Hebrew letters, other right-to-left text keeps English labels', () => {
  assert.deepEqual(writingOf('האתר Example Shop בתחזוקה'), { lang: 'he', dir: 'rtl' }); assert.deepEqual(writingOf('Back soon at שלום'), { lang: 'en', dir: 'ltr' });
  assert.deepEqual(writingOf('سنعود قريبا'), { lang: '', dir: 'rtl' }); assert.equal(writingOf('16:00 *** 🥐'), null);
  const start = design => renderMaintenancePage({ ...maintenanceDefaults, ...design }).match(/<html lang="(.*?)" dir="(.*?)">/).slice(1).join(' ');
  everyTheme(template => {
    assert.equal(start({ template }), 'en ltr'); assert.equal(start({ template, ...maintenanceDefaultText.he }), 'he rtl');
    assert.equal(start({ template, language: 'he' }), 'he rtl'); assert.equal(start({ template, ...maintenanceDefaultText.he, language: 'en' }), 'en ltr');
    assert.equal(start({ template, title: '16:00', message: '...', businessName: 'מאפיית הנמל' }), 'en ltr', 'the business name does not decide');
    assert.equal(start({ template, title: 'سنعود قريبا', message: 'الموقع قيد الصيانة.' }), 'en rtl');
  });
});

test('Hebrew pages use the approved words, and each line keeps its own direction', () => {
  everyTheme(template => {
    const html = renderMaintenancePage({ ...full, template, title: 'נחזור בקרוב', message: 'אנחנו משדרגים.\nWe are upgrading.\n16:00' });
    for (const text of ['האתר בתחזוקה', 'ניסיון חוזר', 'הדף בודק באופן אוטומטי אם האתר חזר לפעול.', 'תודה על הסבלנות.', 'דוא״ל', 'טלפון', 'עדכוני סטטוס', 'Powered by DockNest']) assert.ok(html.includes(text), template + ' ' + text);
    for (const text of ['Try again', 'Maintenance in progress', 'Thank you', '>Email<', '>Phone<']) assert.ok(!html.includes(text), template + ' ' + text);
    assert.ok(html.includes('<h1 dir="rtl">נחזור בקרוב</h1>') && html.includes('<span dir="rtl">אנחנו משדרגים.</span><span dir="ltr" lang="en">We are upgrading.</span><span dir="rtl">16:00</span>'));
    assert.ok(html.includes('<span class="name" dir="ltr" lang="en">Harbor Lane Bakery</span>'));
    assert.equal(html.match(/<a href="(?:mailto|tel|https):[^>]* dir="ltr"/g).length, 3);
  });
  const arabic = renderMaintenancePage({ ...full, title: 'سنعود قريبا', message: 'الموقع قيد الصيانة.' });
  assert.ok(arabic.includes('<h1 dir="rtl" lang="">') && arabic.includes('<p dir="ltr">Thank you for your patience.</p>'));
});

test('contact links hold only an address or digits, and nothing is drawn for an empty field', () => {
  const tel = phone => between(renderMaintenancePage({ ...full, phone }), 'href="tel:', '"');
  assert.deepEqual(['+1 555 0100', '(03) 555-0100', '+972 (0)3-555-0100', '*2700'].map(tel), ['+15550100', '035550100', '+97235550100', '*2700']);
  assert.ok(renderMaintenancePage(full).includes('<a href="https://status.example.com/" dir="ltr" target="_blank" rel="noopener noreferrer">status.example.com</a>'));
  everyTheme(template => {
    const html = renderMaintenancePage({ ...maintenanceDefaults, template }), body = between(html, '<body', '</body>');
    for (const part of ['class="brand"', 'class="contact"', '<dl', '<img', 'contact-card', '<header></header>']) assert.ok(!body.includes(part), template + ' ' + part);
    const named = renderMaintenancePage({ ...full, template }), nameless = renderMaintenancePage({ ...full, template, businessName: '' });
    assert.ok(named.includes('alt=""'), 'the name beside the logo is read once'); assert.ok(nameless.includes('alt="Logo"') && !nameless.includes('class="name"'));
  });
});

test('joined emoji stay whole and text is never cut in the middle of one', () => {
  const design = maintenanceDesign({ title: 'Back 👩‍💻', message: 'Bye 👨‍👩‍👧‍👦 a\u200db', businessName: 'x'.repeat(79) + '🥖' });
  assert.equal(design.title, 'Back 👩‍💻'); assert.equal(design.message, 'Bye 👨‍👩‍👧‍👦 ab'); assert.equal(design.businessName, 'x'.repeat(79));
});

test('only the chosen theme and no old text is in the page', () => {
  const sizes = MAINTENANCE_THEMES.map(template => Buffer.byteLength(renderMaintenancePage({ ...full, template })));
  assert.ok(Math.max(...sizes) < 12_000, String(sizes));
  everyTheme(template => { const html = renderMaintenancePage({ ...full, template }); for (const old of ['A little care goes a long way', 'A MOMENT TO RESET', 'A brief pause', 'A smooth return', '__backup_status', 'colour']) assert.ok(!html.includes(old), old); });
  const longest = renderMaintenancePage({ ...full, template: 'business', mode: 'auto', title: '"'.repeat(MAINTENANCE_LIMITS.title), message: '"'.repeat(MAINTENANCE_LIMITS.message), businessName: '"'.repeat(MAINTENANCE_LIMITS.businessName) });
  assert.ok(Buffer.byteLength(longest) < 24_000, String(Buffer.byteLength(longest)));
});

const GOLDEN = { split: 'de4e25a8f7d964c8', centered: 'a9f5a84ffd94d17b', minimal: '80105607faf82811', business: 'ceb9f2948b7c3a61', bold: '780f6f1d8565aff9' };
test('a change of the page is deliberate: every published page then shows as an old design', () => {
  const hash = template => createHash('sha256').update(renderMaintenancePage({ ...full, template, mode: 'auto' })).digest('hex').slice(0, 16);
  assert.deepEqual(Object.fromEntries(MAINTENANCE_THEMES.map(template => [template, hash(template)])), GOLDEN);
});
