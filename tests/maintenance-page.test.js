import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MAINTENANCE_GALLERY, MAINTENANCE_THEMES, MAINTENANCE_LIMITS, maintenanceDefaults, maintenanceDefaultText, maintenanceDesign, maintenanceEmail, maintenancePhone, maintenanceStatusUrl, normalizeMaintenance, storedMaintenance } from '../shared/maintenance-design.js';
import { renderMaintenancePage, writingOf } from '../shared/maintenance-page.js';
import { contrastRatio, maintenancePalette, readableGradient } from '../shared/maintenance-colors.js';
import { BACKGROUND_CHOICES, CUSTOM_LIMITS, DESIGN_FILE_MESSAGES, LOOK_CHOICES, MAINTENANCE_BLOCKS, SHADE_STRENGTH, freeName, lookProblem, maintenanceLook, readDesignFile, startingLook, writeDesignFile } from '../shared/maintenance-look.js';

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

test('a damaged saved design falls back to the default, whatever type sits in a field', () => {
  const fields = [...Object.keys(maintenanceDefaults), 'layout', 'theme', 'v2'];
  for (const value of [[], ['#123456'], [LOGO], ['studio'], {}, { toString: 'x', valueOf: 1 }, 5, true, null, '\u0000']) {
    assert.deepEqual(maintenanceDesign(value), maintenanceDefaults, JSON.stringify(value));
    for (const field of fields) { assert.deepEqual(maintenanceDesign({ [field]: value }), maintenanceDefaults, field + ' ' + JSON.stringify(value)); assert.deepEqual(maintenanceDesign({ v2: { [field]: value } }), maintenanceDefaults, 'v2 ' + field); }
  }
});

test('version 3.0.11 can still read the shared design, and a save there is read back with the newer text', () => {
  const release3011 = value => ({ title: typeof value.title === 'string' && value.title.trim() ? value.title.slice(0, 150) : 'default', message: typeof value.message === 'string' && value.message.trim() ? value.message.slice(0, 1000) : 'default', color: /^#[0-9a-f]{6}$/i.test(value.color || '') ? value.color : 'default', layout: ['studio', 'editorial', 'compact'].includes(value.layout) ? value.layout : 'default', theme: 'light', typeScale: ['balanced', 'bold'].includes(value.typeScale) ? value.typeScale : 'default' });
  const layouts = { split: 'studio', centered: 'editorial', minimal: 'compact', business: 'compact', bold: 'compact', letter: 'compact', status: 'compact', terminal: 'compact' };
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
      assert.ok(!/<[^>]*\son(?!click="openAgain\(\)")[a-z]+=/i.test(html.replace(/="[^"]*"/g, value => (value === '="openAgain()"' ? value : '=""')).replace(/ onclick="openAgain\(\)"/, '')), label);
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
    assert.deepEqual([...html.matchAll(/url\('([^']+)'\)/g)].map(match => match[1]), ['letter', 'terminal'].includes(template) ? [] : ['data:font/woff2;base64,AAAA']);
    assert.ok(!/@import|<link|<iframe|srcset/.test(html));
  });
});

function openPage(hash = '', random = 0) {
  const code = between(renderMaintenancePage(full), '<script>', '</script>'), page = { sent: [], answer: 503, now: 0, address: 'https://shop.example.com/cart?step=2' + hash };
  const location = { get href() { return page.address; }, get hash() { return new URL(page.address).hash; }, reload: () => page.sent.push('reload'), replace: to => page.sent.push(to.includes('#') && to.split('#')[0] === page.address.split('#')[0] ? 'only a jump' : 'GET ' + to) };
  const history = { replaceState: (_state, _title, to) => { page.address = new URL(to, page.address).href; } };
  const fetch = async (address, options) => { page.sent.push([address, options.method, options.cache, options.redirect]); if (page.answer instanceof Error) throw page.answer; return { status: page.answer }; };
  page.click = new Function('setInterval', 'setTimeout', 'fetch', 'location', 'history', 'AbortSignal', 'Math', 'performance', code + ';return typeof openAgain === "function" ? openAgain : () => location.reload()')((work, ms) => { page.check = work; page.delay = ms; }, work => { page.later = work; }, fetch, location, history, { timeout: ms => { assert.equal(ms, 4000); return null; } }, { random: () => random }, { now: () => page.now });
  return page;
}
test('the page looks for the app itself at the address the visitor opened', async () => {
  for (const hash of ['', '#', '#/orders']) for (const [answer, opens] of [...[200, 0, 301, 401, 404, 405, 500, 501].map(status => [status, true]), ...[502, 503, 504, 522, new Error('offline')].map(status => [status, false])]) {
    const page = openPage(hash), address = page.address; page.answer = answer; await page.check();
    assert.deepEqual(page.sent, [[address, 'HEAD', 'no-store', 'manual'], ...(opens ? ['GET ' + address] : [])], `${answer} ${hash}`);
    page.later?.(); assert.equal(page.address, address, 'a stopped load leaves the visitor at the right address');
  }
  const preview = renderMaintenancePage(full, { interactive: false }); assert.ok(!preview.includes('<script') && !preview.includes('onclick') && preview.includes(' disabled'));
});
test('neither the check nor Try again sends a form a second time', async () => {
  for (const hash of ['', '#', '#x']) {
    const page = openPage(hash), address = page.address; page.answer = 200; await page.check(); page.later?.(); page.click();
    assert.deepEqual(page.sent.slice(1), ['GET ' + address, 'GET ' + address], 'an ordinary request, never a reload: ' + hash);
  }
  assert.ok(renderMaintenancePage(full).includes('type="button" onclick="openAgain()"') && !renderMaintenancePage(full).includes('.reload('));
});
test('a check never drops a slow load, and a load that failed or was stopped does not hold the page for good', async () => {
  const page = openPage(), get = 'GET ' + page.address, gets = () => page.sent.filter(entry => entry === get).length; page.answer = 200;
  await page.check(); assert.equal(gets(), 1);
  for (page.now = 15_000; page.now < 120_000; page.now += 15_000) await page.check();
  assert.equal(gets(), 1, 'the first load is still on its way');
  page.now = 120_001; await page.check(); assert.equal(gets(), 2, 'after two minutes it is tried again');
  page.click(); assert.equal(gets(), 3, 'a click always tries at once'); await page.check(); assert.equal(gets(), 3, 'the load of a click is not dropped either');
});
test('open pages do not all check in the same second', () => {
  assert.deepEqual([0, 0.5, 1].map(random => openPage('', random).delay), [15000, 17500, 20000]);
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

test('the plate behind the logo: automatic in dark and on Poster, or as chosen', () => {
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

test('web and email addresses, file names and phone numbers do not decide the direction', () => {
  const start = design => renderMaintenancePage({ ...maintenanceDefaults, ...design }).match(/<html lang="(.*?)" dir="(.*?)">/).slice(1).join(' ');
  assert.equal(start({ title: 'נחזור בקרוב', message: 'עדכונים: https://status.harborlane.example.com/incidents' }), 'he rtl');
  for (const text of ['שאלות? hello@example.com', 'עדכון: www.harborlane.example.com/news', 'עדכון: status.harborlane.example.com', 'קובץ: docker-compose.production.yml', 'קובץ: /var/www/harborlane/configuration', 'חייגו +1 555 0100', 'שאלות? 03-555-0100']) assert.deepEqual(writingOf(text), { lang: 'he', dir: 'rtl' }, text);
  assert.deepEqual(writingOf('Updates: https://example.com/עדכונים-שוטפים-כאן'), { lang: 'en', dir: 'ltr' });
  assert.deepEqual(writingOf('Questions? hello@example.com'), { lang: 'en', dir: 'ltr' });
  for (const text of ['hello@example.com', 'https://status.example.com/', '+1 555 0100']) assert.equal(writingOf(text), null, text);
  assert.equal(start({ title: 'Back soon', message: 'https://status.example.com/' }), 'en ltr');
});
test('an address or phone number inside a Hebrew line reads in its own order', () => {
  const lines = message => between(renderMaintenancePage({ ...maintenanceDefaults, title: 'נחזור בקרוב', message }), '<div class="message">', '</div>');
  assert.equal(lines('שאלות? hello@example.com\nhttps://status.example.com/?a=1&b=2.\nחייגו +1 555 0100 או *2700'), '<span dir="rtl">שאלות? <bdi dir="ltr">hello@example.com</bdi></span><span dir="rtl"><bdi dir="ltr">https://status.example.com/?a=1&amp;b=2</bdi>.</span><span dir="rtl">חייגו <bdi dir="ltr">+1 555 0100</bdi> או *2700</span>');
  assert.equal(lines('הכתובת החדשה ב-harborlane.example.com.'), '<span dir="rtl">הכתובת החדשה ב-<bdi dir="ltr">harborlane.example.com</bdi>.</span>');
  for (const text of ['פתוח 16:00 - 18:00', 'מחיר 1,250.00', 'סכום 1,000,000.50', 'הנחה 12.5%', 'רק ₪12.50', 'רק $3.50', 'שעות 08-12 16-20', 'שעות 08.00 - 12.00', 'שעות 08.30-12.30 16.00-19.00', 'ביום 23.12.2026', 'ביום 2026-12-23']) assert.equal(lines(text), `<span dir="rtl">${text}</span>`, text);
  for (const [before, part] of [['טלפון', '03-555-0100'], ['טלפון', '(03) 555-0100'], ['טלפון', '03 - 555 0100'], ['טלפון', '02-55 50 10 00'], ['קובץ', '3.0.12-notes.txt'], ['אתר', '4u.example.com'], ['אתר', 'shop.example.com/a?b=1'], ['קובץ', '/etc/app/site.conf'], ['דואר', '24.7@example.com']]) assert.equal(lines(`${before} ${part}`), `<span dir="rtl">${before} <bdi dir="ltr">${part}</bdi></span>`, part);
});

test('the longest message is laid out quickly, whatever is repeated in it', () => {
  for (const part of ['a', 'a.', 'a-', 'a--', '1.', '1-', '1.1-', '01', '01 - ', '08-12 ', '0 ', '(0', '+1', '/a', 'a/', '~/', 'www.', 'a@', 'a@a.', 'https://', '1,']) {
    const message = 'שלום שלום\n' + part.repeat(1000).slice(0, 980) + '!', started = performance.now();
    renderMaintenancePage({ ...maintenanceDefaults, title: 'שלום', message, language: 'he' }); assert.ok(performance.now() - started < 250, part);
  }
});

test('Hebrew pages use the approved words, and each line keeps its own direction', () => {
  everyTheme(template => {
    const html = renderMaintenancePage({ ...full, template, title: 'נחזור בקרוב', message: 'אנחנו משדרגים.\nWe are upgrading.\n16:00' });
    for (const text of [...(template === 'minimal' ? [] : ['האתר בתחזוקה', 'תודה על הסבלנות.']), 'ניסיון חוזר', 'הדף בודק באופן אוטומטי אם האתר חזר לפעול.', 'דוא״ל', 'טלפון', 'עדכוני סטטוס', 'Powered by DockNest']) assert.ok(html.includes(text), template + ' ' + text);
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

const GOLDEN = { business: '6944384bfcb0b0c4', bold: '01a4f7789c661663', centered: 'eddcdbe055020996', letter: 'f05d1cc351fd00d1', status: 'a27f0d162e872280', terminal: '20a4fec9931a0476', split: '683d767499883a04', minimal: 'fb61253871a2a7a3' };
test('a change of the page is deliberate: every published page then shows as an old design', () => {
  const hash = template => createHash('sha256').update(renderMaintenancePage({ ...full, template, mode: 'auto' })).digest('hex').slice(0, 16);
  assert.deepEqual(Object.fromEntries(MAINTENANCE_THEMES.map(template => [template, hash(template)])), GOLDEN);
});

const PICTURE = 'b'.repeat(64), lookWith = (changes = {}) => ({ ...startingLook('split'), ...changes });
const photo = (shade, strength = SHADE_STRENGTH[shade].min) => ({ type: 'picture', focus: 'center', shade, strength });
const gradient = (from, to, direction = 'down') => ({ type: 'gradient', from, to, direction });
const own = (look, design = {}, options = {}) => renderMaintenancePage({ ...full, ...design }, { look, ...(look.background.type === 'picture' ? { picture: PICTURE } : {}), ...options });

test('the gallery names all eight designs once', () => {
  assert.deepEqual(MAINTENANCE_GALLERY.map(theme => theme.name), ['Notice', 'Poster', 'Door sign', 'Letter', 'Status board', 'Terminal', 'Split', 'Quiet']);
  assert.deepEqual(MAINTENANCE_THEMES, MAINTENANCE_GALLERY.map(theme => theme.id)); assert.equal(new Set(MAINTENANCE_THEMES).size, 8);
});

test('no page shows a progress bar or a time to be back', () => {
  for (const html of [...MAINTENANCE_THEMES.map(template => renderMaintenancePage({ ...full, template }, { until: '2026-12-23T18:00:00.000Z' })), own(lookWith(), {}, { until: '2026-12-23T18:00:00.000Z' })]) assert.ok(!/progress"|<progress|Expected back|2026|18:00/i.test(html));
});

test('a look of your own is a strict list of choices, and anything else is refused as a whole', () => {
  everyTheme(theme => { assert.equal(lookProblem(startingLook(theme)), null, theme); assert.deepEqual(maintenanceLook(startingLook(theme)), startingLook(theme)); });
  const wrong = [
    [null, 'look'], [[], 'look'], ['x', 'look'], [{ ...lookWith(), css: 'x' }, 'look'], [lookWith({ layout: 'center}' }), 'layout'], [lookWith({ corners: undefined }), 'corners'], [lookWith({ font: ['modern'] }), 'font'], [lookWith({ size: 'constructor' }), 'size'],
    ...[null, [], {}, { type: 'plain', color: '#000000' }, { type: '__proto__' }, { type: ['plain'] }, { type: 'color', color: 'red' }, { type: 'color', color: '#000000;}' }, { type: 'color', color: ['#000000'] }, { type: 'gradient', from: '#000000', to: '#FFFFFF', direction: '45deg' }, { type: 'gradient', from: '#000000', to: 'url(x)', direction: 'down' },
      { ...photo('dark'), url: 'https://pictures.example.com/a.png' }, photo('dark', 54), photo('dark', 86), photo('light', 49), photo('dark', 60.5), photo('dark', '60'), { ...photo('dark'), focus: 'x' }].map(background => [lookWith({ background }), 'background']),
    ...[null, [], lookWith().blocks.slice(1), [...lookWith().blocks, { id: 'title', shown: true }], lookWith().blocks.map(block => ({ ...block, id: 'title' })), lookWith().blocks.map(block => ({ ...block, html: 'x' })), lookWith().blocks.map(block => ({ ...block, shown: 1 })), ...['title', 'message'].map(id => lookWith().blocks.map(block => ({ ...block, shown: block.id !== id })))].map(blocks => [lookWith({ blocks }), 'blocks']),
  ];
  for (const [look, field] of wrong) { assert.equal(lookProblem(look), field, JSON.stringify(look)); assert.equal(maintenanceLook(look), null); assert.equal(renderMaintenancePage(full, { look }), renderMaintenancePage(full), 'the built-in design is used instead'); }
  assert.equal(maintenanceLook(lookWith({ background: { type: 'color', color: '#abcdef' } })).background.color, '#ABCDEF');
});

test('blocks appear in the chosen order, a hidden one is not in the page, and Powered by always is', () => {
  const marks = { logo: 'class="brand"', status: 'class="state"', title: '<h1 ', message: 'class="message"', art: 'class="picture"', button: 'class="action"', contact: 'class="contact"', closing: 'class="closing"' };
  const order = html => Object.entries(marks).map(([id, mark]) => [html.indexOf(mark), id]).filter(([at]) => at >= 0).sort((a, b) => a[0] - b[0]).map(([, id]) => id);
  for (const layout of ['center', 'side', 'bottom']) for (const blocks of [MAINTENANCE_BLOCKS, MAINTENANCE_BLOCKS.toReversed()]) assert.deepEqual(order(own(lookWith({ layout, blocks: blocks.map(id => ({ id, shown: true })) }))), [...blocks]);
  for (const hidden of ['logo', 'status', 'art', 'button', 'contact', 'closing']) for (const layout of LOOK_CHOICES.layout) {
    const html = own(lookWith({ layout, blocks: MAINTENANCE_BLOCKS.map(id => ({ id, shown: id !== hidden })) }));
    assert.ok(!between(html, '<body', '</body>').includes(marks[hidden]), hidden + ' ' + layout); assert.equal(html.match(/Powered by DockNest/g).length, 1); assert.ok(html.indexOf('Powered by') > html.indexOf('</main>'));
  }
});

test('hostile text, pictures and addresses cannot leave their place in a look of your own', () => {
  const attack = '</style><script>x()</script>\'"><img src=x onerror=x()>', clean = tagsOf(own(lookWith({ background: photo('dark') }), { title: 'a', message: 'a', businessName: 'a' }));
  assert.equal(tagsOf(own(lookWith({ background: photo('dark') }), { title: attack, message: attack, businessName: attack })), clean);
  const urls = options => [...own(lookWith({ background: photo('dark') }), {}, options).matchAll(/url\('([^']*)'\)/g)].map(match => match[1]);
  assert.deepEqual(urls({}), ['/fonts/Roboto-Latin.woff2', '/api/maintenance/logos/' + PICTURE]);
  assert.deepEqual(urls({ pictureData: 'data:image/jpeg;base64,AAAA' }).at(-1), 'data:image/jpeg;base64,AAAA');
  for (const bad of ["x') ;background:url('https://bad.example.com/", '../state', PICTURE + 'c', ['a']]) assert.deepEqual(urls({ picture: bad }), ['/fonts/Roboto-Latin.woff2'], String(bad));
  for (const bad of ['https://bad.example.com/a.png', 'data:image/svg+xml;base64,AAAA', "data:image/png;base64,AAAA');x:url('y", 'data:text/html;base64,AAAA']) assert.deepEqual(urls({ pictureData: bad }), ['/fonts/Roboto-Latin.woff2'], bad);
  assert.deepEqual([...renderMaintenancePage(full, { look: lookWith(), picture: PICTURE }).matchAll(/logos\/(\w+)/g)].map(match => match[1]), [LOGO], 'a picture is drawn only for a picture background');
});

const blend = (over, under, share) => '#' + [1, 3, 5].map(at => hex(Math.round(parseInt(under.slice(at, at + 2), 16) * (1 - share) + parseInt(over.slice(at, at + 2), 16) * share))).join('');
const variables = text => Object.fromEntries([...text.matchAll(/--([a-z-]+):([^;}]+)/g)].map(match => [match[1], match[2]]));
function backsOf(css, page) {
  const stops = /-gradient\([^#]*?(#[0-9A-F]{6}),(#[0-9A-F]{6})\)/.exec(css), shade = /rgba\((\d+),\d+,\d+,([\d.]+)\)/.exec(css);
  if (stops) return Array.from({ length: 33 }, (_, at) => blend(stops[2], stops[1], at / 32));
  if (shade) return ['#000000', '#FFFFFF', '#FF0000', '#00FF00', '#0000FF', '#808080', '#FFFF00'].map(color => blend(shade[1] === '0' ? '#000000' : '#FFFFFF', color, Number(shade[2])));
  return [page];
}
test('text stays readable on every background, card, scheme and color, also over a picture', () => {
  const few = ['#000000', '#FFFFFF', '#808080', '#767676', '#FFFF00', '#FF0000', '#00FF00', '#0000FF', '#5E35B1', '#0F766E', '#EEF2F6', '#111927'];
  const backgrounds = [{ type: 'plain' }, { type: 'color', color: 'accent' }, ...few.map(color => ({ type: 'color', color })), ...few.flatMap((from, at) => few.slice(at + 1).filter((_to, next) => next % 3 === 0).map(to => gradient(from, to))), gradient('#FF0000', '#00FF00', 'center'), ...['dark', 'light'].flatMap(shade => [photo(shade), photo(shade, 85)])];
  let checked = 0;
  for (const background of backgrounds) for (const card of LOOK_CHOICES.card) for (const color of few) {
    const css = between(own(lookWith({ background, card }), { color, mode: 'auto' }), '<style>', '</style>');
    for (const [scheme, part] of [['light', css.slice(0, css.indexOf('@media(prefers-color-scheme'))], ['dark', css.slice(css.indexOf('@media(prefers-color-scheme'))]]) {
      const page = variables(between(part, ':root{color-scheme', '}')), box = variables(between(part, '.box{', '}')), backs = backsOf(css, page.page), label = JSON.stringify([background, card, color, scheme]);
      const inside = box.surface === 'transparent' ? backs : box.surface.length === 7 ? [box.surface] : backs.map(back => blend(box.surface.slice(0, 7), back, parseInt(box.surface.slice(7), 16) / 255));
      for (const [set, on] of [[page, backs], [box, inside]]) for (const back of on) for (const text of [set.text, set.muted, set.title, set.detail]) if (contrastRatio(text, back) < 4.5) assert.fail(`${label} ${text} on ${back}`);
      assert.ok(contrastRatio(box['button-text'], box.button) >= 4.5, label + ' button'); checked++;
    }
  }
  assert.equal(checked, backgrounds.length * 3 * few.length * 2);
});

test('a gradient is made darker or lighter only when its text needs it, and the editor can say so', () => {
  assert.deepEqual(readableGradient('#111927', '#0F766E'), { text: '#FFFFFF', shade: 0, from: '#111927', to: '#0F766E' });
  assert.ok(readableGradient('#000000', '#FFFFFF').shade > 0); assert.ok(own(lookWith({ background: gradient('#111927', '#0F766E') })).includes('linear-gradient(180deg,#111927,#0F766E)'));
});

test('a gradient is worked out once, and at most 200 results are kept', () => {
  const color = number => '#' + number.toString(16).padStart(6, '0').toUpperCase(), first = readableGradient('#ABCDEF', '#123456');
  assert.equal(readableGradient('#ABCDEF', '#123456'), first); assert.notEqual(readableGradient('#123456', '#ABCDEF'), first); assert.ok(Object.isFrozen(first));
  for (let number = 0; number < 200; number++) readableGradient(color(number), color(number));
  const again = readableGradient('#ABCDEF', '#123456'); assert.notEqual(again, first); assert.deepEqual(again, first);
});

test('the design file: what goes out comes back, and nothing about the business is in it', () => {
  const look = lookWith({ background: photo('light', 70) }), picture = { type: 'image/webp', data: 'AAAA' };
  const text = writeDesignFile({ ...full, name: 'Summer', base: 'split', look, id: 'x', usedBy: 'x' }, { ...picture, sha256: PICTURE });
  assert.deepEqual(readDesignFile(text), { name: 'Summer', base: 'split', look, picture }); assert.deepEqual(readDesignFile('\ufeff' + text).name, 'Summer');
  assert.deepEqual(Object.keys(JSON.parse(text)), ['format', 'version', 'name', 'kind', 'base', 'look', 'picture']);
  for (const secret of ['Harbor', 'hello@', '555', 'status.example', LOGO, PICTURE, full.title, full.message, full.color]) assert.ok(!text.includes(secret), secret);
  assert.equal(readDesignFile(writeDesignFile({ name: 'Plain', base: 'letter', look: startingLook('letter') })).picture, null);
});

test('a design file that is not exactly right is refused with one plain sentence', () => {
  const good = JSON.parse(writeDesignFile({ name: 'Summer', base: 'split', look: lookWith({ background: photo('dark') }) }, { type: 'image/png', data: 'AAAA' }));
  const reason = file => { try { readDesignFile(typeof file === 'string' ? file : JSON.stringify(file)); return null; } catch (error) { assert.equal(error.message, DESIGN_FILE_MESSAGES[error.reason]); return error.reason; } };
  assert.equal(reason(good), null);
  for (const other of ['', 'x', 'null', '[]', '<svg/>', {}, { ...good, format: 'x' }]) assert.equal(reason(other), 'other', JSON.stringify(other));
  for (const version of [2, 99]) assert.equal(reason({ ...good, version }), 'newer');
  assert.equal(reason(JSON.stringify(good).padEnd(CUSTOM_LIMITS.fileBytes + 1)), 'large'); assert.equal(reason(JSON.stringify(good).padEnd(CUSTOM_LIMITS.fileBytes)), null);
  const damaged = [{ version: 0 }, { version: '1' }, { extra: 1 }, { title: 'x' }, { kind: 'html' }, { base: 'x' }, { base: '__proto__' }, { name: '' }, { name: 5 }, { name: 'x'.repeat(61) }, { look: { ...good.look, css: 'x' } }, { picture: null }, { picture: { ...good.picture, name: 'x' } }, { picture: { type: 'image/svg+xml', data: 'AAAA' } }, { picture: { type: 'image/png', data: 'https://x' } }, { picture: { type: 'image/png', data: 'AAA' } }, { picture: { type: 'image/png', data: ['AAAA'] } }, { look: lookWith() }];
  for (const change of damaged) assert.equal(reason({ ...good, ...change }), 'damaged', JSON.stringify(change));
});

test('a new name is free, in the limit and never cuts a letter in two', () => {
  assert.equal(freeName('Summer', []), 'Summer'); assert.equal(freeName('summer', ['Summer', 'SUMMER (2)']), 'summer (3)'); assert.equal(freeName(' \u202e ', []), 'My design');
  const long = freeName('x'.repeat(80), ['x'.repeat(60)]); assert.equal(long, 'x'.repeat(56) + ' (2)'); assert.equal(freeName('x'.repeat(59) + '🥖', []), 'x'.repeat(59));
});

const GOLDEN_LOOKS = { business: '50447a8051682c20', bold: '9ccd7d1f8aaa0bda', centered: 'fc47af83334735e5', letter: '38504f9e1481a901', status: '11f2a062f942e9a4', terminal: 'e535787c57a7496c', split: '0b4422499220afdd', minimal: 'a746edbb637e3e3b', gradient: '18f9ba5d69ade446', picture: 'd1eeae7b52169a3c' };
test('a change of the look of your own designs is deliberate too', () => {
  const looks = { ...Object.fromEntries(MAINTENANCE_THEMES.map(theme => [theme, startingLook(theme)])), gradient: lookWith({ background: gradient('#FF0000', '#00FF00', 'center'), card: 'clear' }), picture: lookWith({ background: photo('light'), layout: 'bottom', button: 'outline' }) };
  assert.deepEqual(Object.fromEntries(Object.entries(looks).map(([name, look]) => [name, createHash('sha256').update(own(look, { mode: 'auto' })).digest('hex').slice(0, 16)])), GOLDEN_LOOKS);
  assert.ok(Object.values(looks).every(look => Buffer.byteLength(own(look, { mode: 'auto' })) < 12_000));
});
