import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cleanDeclarations, readCss, writeCss } from '../shared/maintenance-css.js';
import { HTML_LIMITS, HTML_MESSAGES, cleanHtmlPage, removedLines, writeHtmlFile } from '../shared/maintenance-html.js';
import { maintenanceDefaults } from '../shared/maintenance-design.js';
import { renderMaintenancePage } from '../shared/maintenance-page.js';

const clean = (...body) => cleanHtmlPage({ body: ['text', ...body] });
const nodes = (...body) => clean(...body).page.body.slice(1), removedBy = (...body) => clean(...body).removed;
const reason = input => { try { cleanHtmlPage(input); return null; } catch (error) { assert.equal(error.message, HTML_MESSAGES[error.reason]); return error.reason; } };
const css = text => { const counts = {}; return [writeCss(readCss(text, kind => { counts[kind] = (counts[kind] ?? 0) + 1; })), counts]; };
const between = (text, from, to) => { const start = text.indexOf(from) + from.length; return text.slice(start, text.indexOf(to, start)); };
const render = (input, design = {}, options = {}) => renderMaintenancePage({ ...maintenanceDefaults, ...design }, { html: cleanHtmlPage(input).page, ...options });

test('what is on the list stays, everything else goes and is counted by kind', () => {
  assert.deepEqual(nodes(['section', { class: 'hero docknest-notice', id: 'top', title: 'x' }, [['h1', {}, ['Hi']], ['br'], ['a', { href: 'https://shop.example.com/a?b=1', target: '_top' }, ['Shop']]]]), [['section', { class: 'hero', id: 'top', title: 'x' }, [['h1', {}, ['Hi']], ['br', {}], ['a', { href: 'https://shop.example.com/a?b=1' }, ['Shop']]]]]);
  const cases = [
    [['script', {}, ['x']], 'scripts'], [['SCRIPT', { src: 'x' }, []], 'scripts'], [['svg', { onload: 'x' }, [['script', {}, ['x']]]], 'drawings'], [['math', {}, []], 'drawings'], [['iframe', { srcdoc: 'x' }, ['x']], 'frames'], [['object', {}, [['b', {}, ['x']]]], 'frames'], [['embed', {}], 'frames'],
    [['input', { autofocus: '', onfocus: 'x' }], 'fields'], [['button', { formaction: 'x' }, ['x']], 'fields'], [['textarea', {}, ['x']], 'fields'], [['select', {}, ['x']], 'fields'], [['meta', { 'http-equiv': 'Refresh', content: '0;url=x' }], 'redirects'], [['base', { href: 'https://x' }], 'redirects'],
    [['link', { rel: 'stylesheet', href: 'x' }], 'styleFiles'], [['video', {}, []], 'media'], [['template', {}, ['x']], 'elements'], [['noscript', {}, ['<img src=x>']], 'elements'], [['xmp', {}, ['x']], 'elements'], [['#comment'], 'comments'],
    [['img', { src: 'https://pictures.example.com/a.png' }], 'outsidePictures'], [['img', { src: '/a.png' }], 'outsidePictures'], [['img', { src: 'data:image/svg+xml;base64,AAAA' }], 'pictures'], [['img', { src: 'data:text/html;base64,AAAA' }], 'pictures'], [['img', { src: 'data:image/png,<svg>' }], 'pictures'],
  ];
  for (const [node, kind] of cases) { assert.deepEqual(clean(node).page.body, ['text'], JSON.stringify(node)); assert.deepEqual(removedBy(node), { [kind]: 1 }, JSON.stringify(node)); }
  assert.deepEqual(nodes(['form', { action: 'x', onsubmit: 'x' }, [['p', {}, ['Kept']]]], ['x-thing', {}, ['too']]), [['p', {}, ['Kept']], 'too']); assert.deepEqual(removedBy(['form', { onsubmit: 'x' }, []]), { forms: 1, handlers: 1 });
  assert.deepEqual(clean(['title', {}, ['x']], ['meta', { charset: 'x' }]).removed, {});
});

test('settings of elements: handlers, addresses and everything unknown go', () => {
  assert.deepEqual(clean(['p', { onclick: 'x', ONLOAD: 'x', 'data-x': '1', class: 'a\u0000b ok docknest-page "x', id: 'a b', style: 'color:red;background:url(//x)', dir: 'RTL', lang: 'he' }, []]), { page: { ...clean().page, body: ['text', ['p', { class: 'ok', id: 'a', style: 'color:red', dir: 'rtl', lang: 'he' }, []]] }, removed: { handlers: 2, settings: 1, styles: 1 }, placeholders: [] });
  const link = href => nodes(['a', { href }, ['x']])[0][1].href;
  for (const [given, kept] of [['https://a.example.com', 'https://a.example.com/'], ['HTTP://a.example.com/x', 'http://a.example.com/x'], ['mailto:a@example.com', 'mailto:a@example.com'], ['TEL:+15550100', 'tel:+15550100']]) assert.equal(link(given), kept);
  for (const bad of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'java\nscript:alert(1)', 'java\tscript:x', '\u0001javascript:x', '&#106;avascript:x', 'data:text/html,x', 'vbscript:x', 'blob:x', 'file:///x', '//a.example.com', '/x', 'x', '#x', '', 'https:', 'https://', 'https:\\\\a.example.com', 'https://user:pass@a.example.com', 'view-source:https://x', 'mailto:a@example.com?bcc=b@example.com', 'mailto:', 'tel:1;x']) assert.equal(link(bad), undefined, JSON.stringify(bad));
  assert.deepEqual(removedBy(['a', { href: 'javascript:x' }, []]), { links: 1 });
});

test('nesting that a browser would repair is written in a form it leaves alone', () => {
  assert.deepEqual(nodes(['li', {}, [['div', {}, [['li', {}, ['x']]]]]]), [['div', {}, [['div', {}, [['div', {}, ['x']]]]]]]);
  assert.deepEqual(nodes(['h1', {}, [['b', {}, [['h2', {}, ['x']]]]]]), [['h1', {}, [['b', {}, [['div', {}, ['x']]]]]]]); assert.deepEqual(nodes(['p', {}, [['b', {}, [['div', {}, ['x', ['hr']]]]]]]), [['p', {}, [['b', {}, [['span', {}, ['x', ['span', {}, []]]]]]]]]);
  assert.deepEqual(nodes(['a', { href: 'https://a.example.com/' }, [['b', {}, [['a', { href: 'https://b.example.com/' }, ['x']]]]]]), [['a', { href: 'https://a.example.com/' }, [['b', {}, [['span', {}, ['x']]]]]]]);
  assert.deepEqual(nodes(['table', {}, ['out', ['div', {}, ['x']], ['tr', {}, []], ['tbody', {}, [['tr', {}, ['out', ['td', { colspan: '2' }, ['in']]]]]]]]), [['table', {}, [['tbody', {}, [['tr', {}, [['td', { colspan: '2' }, ['in']]]]]]]]]);
});

test('style: only known settings, functions and selectors, whatever the spelling', () => {
  assert.deepEqual(css('/* x */ body.dark > h1, .card:hover::before { COLOR : Red ; margin:0 auto!important; content:"a;b}" } @media screen and (max-width:600px) { .a { width : calc(100% - 2 * var(--gap, 4px)) } }'), ['body.dark > h1,.card:hover::before{color:Red;margin:0 auto!important;content:"a;b}"}\n@media screen and (max-width:600px){.a{width:calc(100% - 2 * var(--gap, 4px))}}', {}]);
  const bad = ['background:url(https://x)', 'background:URL (x)', 'background:u\\72l(x)', 'background:\\75 rl(x)', 'background:url/**/(x)', 'background:image-set("x" 1x)', 'background:-webkit-image-set(x)', 'background:image("x")', 'background:src("x")', 'background:cross-fade(x)', 'background:element(#x)', 'width:expression(alert(1))', 'width:exp/**/ression(1)', 'behavior:x', '-moz-binding:x', 'content:attr(x)', 'content:"</style><script>"', 'content:"\\3c"', "content:'x", 'color:red}*{color:blue', 'width:calc(1px', 'width:1px)', 'color:red@import', 'x:y', '-:x', ':x', 'color', 'color:', 'cursor:url(x),auto', 'filter:url(#x)', 'mask:x', 'src:x', 'color:\u202ered', 'width:env(x)', '--x:url(x)', '--x:{a:b}', 'font-family:\u05d0', 'all:unset', 'view-transition-name:x', 'color:var(--x())'];
  for (const text of bad) { let count = 0; const kept = cleanDeclarations(text, () => count++); assert.ok(!/url|src|image|expression|behavior|binding|attr|<|\\|import|@|\}|env|\u202e|unset|view/i.test(kept), text + ' -> ' + kept); assert.ok(count > 0, text); }
  for (const [text, kind] of [['@import url(x);', 'styleFiles'], ['@IMPORT "x";', 'styleFiles'], ['@font-face{font-family:x;src:url(x)}', 'fonts'], ['@supports (a:b){p{color:red}}', 'styles'], ['@layer x{p{color:red}}', 'styles'], ['@media (width>1px){p{color:red}}', 'styles'], ['@media x{}</style>{p{color:red}}', 'styles'], ['a[href^="x"]{color:red}', 'styles'], [':is(a,b){color:red}', 'styles'], ['p:has(b){color:red}', 'styles'], ['p\\{{color:red}', 'styles'], ['</style><script>{color:red}', 'styles'], ['@keyframes x{y{color:red}}', 'styles'], ['@\\69mport "x";', 'styles'], ['p{color:red;b{color:red}}', 'styles']]) {
    const [kept, counts] = css(text); assert.ok(counts[kind] >= 1, text); assert.ok(kept === '' || text.startsWith('p{') || text.startsWith(':is'), text + ' -> ' + kept);
  }
  assert.deepEqual(css('p{color:red'), ['p{color:red}', {}]); for (const end of ['-->', '--!>']) assert.deepEqual(css(`<!-- p{color:red} ${end} .a{color:blue}`), ['p{color:red}\n.a{color:blue}', {}]);
});

test('style longer than a file may be is refused before it is read', () => {
  const long = '/* x */'.repeat(HTML_LIMITS.fileBytes / 7 + 1);
  assert.equal(reason({ css: long, body: ['x'] }), 'large'); assert.equal(reason({ body: [['style', {}, [long]], 'x'] }), 'large');
  assert.equal(reason({ css: long.slice(0, HTML_LIMITS.fileBytes), body: ['x'] }), null);
});

test('the style of a file reaches only its own part of the page', () => {
  const scoped = text => writeCss(readCss(text), '.own');
  for (const [text, kept] of [['p', '.own p'], ['body', '.own'], ['html', '.own'], [':root', '.own'], ['html.a > body.b .c', '.own.a.b .c'], ['body:before', '.own:before'], ['*', '.own,.own *'], ['body ~ p', '.own ~ p'], ['> p', '.own > p'], ['html p, .x', '.own p,.own .x'], ['bodyx', '.own bodyx'], ['.docknest-notice', '.own .docknest-notice']]) assert.equal(scoped(text + '{color:red}'), kept + '{color:red}', text);
});

test('cleaning a clean page changes nothing, also for random input', () => {
  let seed = 7; const next = most => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % most; }, pick = list => list[next(list.length)];
  const bits = ['{', '}', '(', ')', ';', ':', ',', '"', "'", '\\', '/*', '*/', '<', '</style>', '@media print', '@import', '@keyframes x', 'from', 'p', '.a', '#b', '*', '>', ' ', '\n', 'color', 'red', 'width', '1px', 'url(', 'calc(', '!important', '-', '--x', '%', 'content', '\u0000', 'א', '&', 'html', 'body', ':root', ':hover'];
  const tags = ['div', 'p', 'a', 'b', 'li', 'ul', 'h1', 'h2', 'table', 'tbody', 'tr', 'td', 'pre', 'form', 'svg', 'script', 'br', 'img', 'span', 'x-y', 'style', 'dl', 'dt', 'hr'];
  const tree = level => Array.from({ length: next(4) }, () => (next(3) === 0 || level > 6 ? pick(['x', '\n', '<b>', '&amp;', '\r', '{{title}}', ' ']) : [pick(tags), { [pick(['class', 'style', 'href', 'onclick', 'id', 'src'])]: Array.from({ length: next(6) }, () => pick(bits)).join('') }, tree(level + 1)]));
  for (let round = 0; round < 3000; round++) {
    const text = Array.from({ length: next(40) }, () => pick(bits)).join(''), [once] = css(text); assert.deepEqual(css(once), [once, {}], JSON.stringify(text)); assert.ok(!/[<\\@](?!media|keyframes)|url|\/\*/i.test(once), once);
    const { page } = cleanHtmlPage({ css: text, style: text, class: text, body: ['x', ...tree(0)] }), again = cleanHtmlPage(page); assert.deepEqual([again.page, again.removed], [page, {}]);
  }
});

test('the page: policy first, our script and notice before the file, placeholders filled as text', () => {
  const html = render({ css: 'body{color:red}', class: 'x', body: [['p', {}, ['{{title}} {{ message }} {{business}} {{nothing}}']], ['a', { href: 'https://a.example.com/' }, ['{{contact}}{{retry}}']], '{{logo}}{{logo}}{{contact}}{{retry}}'] }, { title: '<script>{{message}}', message: 'a\n<b>', businessName: '"B"', email: 'a@example.com', logo: 'a'.repeat(64) }, { logo: 'data:image/png;base64,AAAA' });
  const order = ['<meta charset="utf-8">', 'http-equiv="Content-Security-Policy"', 'dbm-maintenance-v1', '<style>', '<script>', '</head>', 'class="docknest-notice"', 'class="docknest-frame"', 'class="docknest-page x"'].map(part => html.indexOf(part)), body = html.slice(html.indexOf('<div class="docknest-frame">'));
  assert.ok(order[0] > 0); assert.deepEqual(order, order.toSorted((a, b) => a - b)); assert.ok(Buffer.from(html).subarray(0, 1024).includes('dbm-maintenance-v1'));
  assert.ok(body.includes('<p><bdi>&lt;script&gt;{{message}}</bdi> <bdi>a</bdi><br><bdi>&lt;b&gt;</bdi> <bdi>&quot;B&quot;</bdi> {{nothing}}</p>')); assert.equal(body.match(/<img/g).length, 1); assert.equal(body.match(/href="mailto:/g).length, 1); assert.ok(!/<a [^>]*>[^<]*<a /.test(body)); assert.equal(html.match(/<script/g).length, 1);
  const script = between(html, '<script>', '</script>'); assert.ok(html.includes(`script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'`)); assert.equal(script, between(renderMaintenancePage(maintenanceDefaults), '<script>', '</script>'));
  assert.equal(between(html, 'Content-Security-Policy" content="', '"').replace(/sha256-[^']+/, 'HASH'), "default-src 'none'; script-src 'HASH'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'");
  assert.ok(!render({ body: ['x'] }, {}, { interactive: false }).includes('<script')); assert.ok(render({ body: ['{{title}}'] }, { title: 'שלום' }).includes('<html lang="en" dir="ltr">')); assert.ok(render({ lang: 'he', dir: 'rtl', body: ['x'] }).includes('<html lang="he" dir="rtl">'));
  for (const wrong of [{}, { body: [] }, { body: [['script']] }, 'x', []]) assert.equal(renderMaintenancePage(maintenanceDefaults, { html: wrong }), renderMaintenancePage(maintenanceDefaults), 'a page that is not valid is never used');
});

test('wrong, empty and too large input is refused with one plain sentence', () => {
  for (const wrong of [null, 'x', [], { body: 'x' }, { body: [5] }, { body: [[]] }, { body: [[5]] }, { body: [['p', 'x']] }, { body: [['p', { class: 5 }]] }, { body: [['p', {}, 'x']] }, { body: [['style', { media: { x: 1 } }, ['p{color:red}']]] }, { body: [['meta', { 'http-equiv': { toString: 5 } }]] }, { body: [['link', { rel: { toString: 5 } }]] }, { body: [['script', { src: 5 }]] }, { body: ['x'], css: 5 }, { body: ['x'], other: '' }]) assert.equal(reason(wrong), 'other', JSON.stringify(wrong));
  for (const empty of [[], [' '], [['p', {}, [['script']]]], [['br']]]) assert.equal(reason({ body: empty }), 'empty');
  const deep = levels => Array.from({ length: levels }).reduce(inner => [['div', {}, inner]], ['x']);
  assert.equal(reason({ body: deep(30) }), null); for (const levels of [31, 300, 100_000]) assert.equal(reason({ body: deep(levels) }), 'complex', String(levels)); assert.equal(reason({ body: Array.from({ length: 300 }).reduce(inner => [['font', {}, inner]], ['x']) }), 'complex');
  assert.equal(reason({ body: Array.from({ length: 2000 }, () => ['b', {}, ['x']]) }), null); assert.equal(reason({ body: Array.from({ length: 2001 }, () => ['b', {}, ['x']]) }), 'complex');
  assert.equal(reason({ body: ['x'.repeat(HTML_LIMITS.pageBytes)] }), 'page'); assert.equal(reason({ body: ['<'.repeat(HTML_LIMITS.pageBytes / 3)] }), 'page', 'counted as it is written'); assert.equal(reason({ body: ['א'.repeat(HTML_LIMITS.pageBytes / 2)] }), 'page');
});

test('no input keeps the cleaner busy', () => {
  const size = 1_000_000, times = [];
  for (const piece of ['/*', '{', '}', '(', '"', "'", '\\', ' ', '\n', ';', ':', 'a', 'a ', 'a,', '@', '@media ', '@media x{', 'a{', 'a{b:c;', '!', ' !', 'a:! ', '<!--', '-->', '{{', '{{ ', '\u202e', '1', '1.', '--', '#a', ':nth-child(', '&', '&#', 'mailto:', '\ud800']) {
    const text = piece.repeat(size / piece.length), start = performance.now();
    for (const input of [{ css: text, body: ['x'] }, { style: text, body: ['x'] }, { class: text, body: ['x'] }, { body: ['x', text] }, { body: ['x', ['a', { href: text }]] }, { body: ['x', ['img', { src: 'data:image/png;base64,' + text }]] }]) { try { cleanHtmlPage(input); } catch (error) { assert.ok(error.reason, piece); } }
    times.push([performance.now() - start, piece]);
  }
  const slowest = times.toSorted((a, b) => b[0] - a[0])[0]; assert.ok(slowest[0] < 2000, JSON.stringify(slowest));
});

test('the counts read as plain lines, and the downloaded file imports to the same page', () => {
  assert.deepEqual(removedLines({ outsidePictures: 3, forms: 1, scripts: 2 }), ['2 scripts', '1 form', '3 outside pictures']); assert.deepEqual(removedLines({}), []);
  const { page } = clean(['pre', {}, ['\nx']]); assert.ok(writeHtmlFile(page).includes('<pre>\n\nx</pre>')); assert.ok(writeHtmlFile({ ...page, lang: 'he', dir: 'rtl', class: 'a', css: 'p{color:red}' }).startsWith('<!doctype html>\n<html lang="he" dir="rtl"><head><meta charset="utf-8">'));
});
