import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { maintenanceDefaults } from '../shared/maintenance-design.js';
import { cleanHtmlPage, writeHtmlFile } from '../shared/maintenance-html.js';
import { renderMaintenancePage } from '../shared/maintenance-page.js';
import { cleanPage } from '../src/maintenance/html.js';

const outside = 'https://attack.example.com/', hit = "top.hits.push('script')";
const withPolicy = renderMaintenancePage(maintenanceDefaults, { html: cleanHtmlPage({ body: ['x'] }).page }), policy = /<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(withPolicy)[0];
const attacks = [
  `<script>${hit}</script>`, `<script src="${outside}a.js"></script>`, `<img src=x onerror="${hit}">`, `<img src="${outside}a.png" srcset="${outside}b.png 2x">`, `<body onload="${hit}"><p>x`, `<svg onload="${hit}"><p>x</p></svg>`, `<svg><script>${hit}</script></svg>`, `<svg><animate onbegin="${hit}" attributeName=x dur=1s></svg>`, `<svg><use href="${outside}a.svg#x"/></svg>`, `<svg><style><img src=x onerror="${hit}"></style></svg>`,
  `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=x onerror=${hit}&gt;"></style></mglyph></table></mtext></math>`, `<form><math><mtext></form><form><mglyph><style></math><img src=x onerror="${hit}"></style></mglyph></form></mtext></math>`, `<noscript><p title="</noscript><img src=x onerror=${hit}>"></noscript>`, `<svg></p><style><a id="</style><img src=x onerror=${hit}>"></svg>`, `<math><annotation-xml encoding="text/html"><style><img src=x onerror="${hit}"></style></annotation-xml></math>`,
  `<template><img src=x onerror="${hit}"></template>`, `<xmp><p title="</xmp><img src=x onerror=${hit}>"></xmp>`, `<textarea><p title="</textarea><img src=x onerror=${hit}>"></textarea>`, `<title><p title="</title><img src=x onerror=${hit}>"></title>`, `<select><style></select><img src=x onerror="${hit}"></style></select>`, `<!--><img src=x onerror="${hit}">-->`, `<!--><script>${hit}</script>`, `<![CDATA[><img src=x onerror="${hit}">]]>`, `<img src="x\`><script>${hit}</script>"\`>`, `<p title="&quot;><img src=x onerror=${hit}>">x</p>`, `<a title='"><script>${hit}</script>'>x</a>`,
  `<iframe srcdoc="<script>${hit}</script>"></iframe>`, `<iframe src="${outside}"></iframe>`, `<iframe src="javascript:${hit}"></iframe>`, `<object data="${outside}a.swf"><embed src="${outside}b.swf"></object>`, `<meta http-equiv="refresh" content="0;url=${outside}">`, `<META HTTP-EQUIV=" refresh" CONTENT="0;${outside}">`, `<base href="${outside}"><img src="a.png">`, `<link rel=stylesheet href="${outside}a.css">`, `<link rel=preconnect href="${outside}"><link rel=prefetch href="${outside}a"><link rel=icon href="${outside}i.png">`,
  `<style>@import "${outside}a.css";p{background:url(${outside}b.png)}@font-face{font-family:x;src:url(${outside}f.woff2)}p{font-family:x}</style><p>x</p>`, `<style>p{background:u\\72 l(${outside}c.png);list-style-image:image-set("${outside}d.png" 1x)}</style><p>x</p>`, `<p style="background-image:url('${outside}e.png')">x</p>`, `<p style="background:url&#40;${outside}f.png&#41;">x</p>`, `<style></styl</style><script>${hit}</script>`, `<style>p{content:"</style><script>${hit}</script>"}</style>`,
  `<form action="${outside}" id=f><input name=password autofocus onfocus="${hit}"><button>Pay</button></form><script>f.submit()</script>`, `<input type=image src="${outside}g.png" formaction="${outside}">`, `<video src="${outside}a.mp4" poster="${outside}p.png" autoplay onerror="${hit}"></video>`, `<audio src="${outside}a.mp3" autoplay></audio>`, `<details open ontoggle="${hit}">x</details>`, `<marquee onstart="${hit}">x</marquee>`, `<table background="${outside}t.png"><tr><td>x</table>`, `<picture><source srcset="${outside}s.png"><img></picture>`, `<dialog open>x</dialog>`,
  `<a href="javascript:${hit}">click</a>`, `<a href="&#106;ava&#9;script:${hit}">click</a>`, `<a href="data:text/html,<script>${hit}</script>">click</a>`, `<p id=location name=location>x</p><a id=fetch href="tel:1234">x</a><img name=performance src="${outside}n.png">`, `<svg><foreignObject><img src=x onerror="${hit}"></foreignObject></svg>`, `<div style="animation:x 1s" onanimationstart="${hit}">x</div><style>@keyframes x{from{opacity:0}}</style>`, `<p>\u0000<scr\u0000ipt>${hit}</scr\u0000ipt>x`, `<scr<script>ipt>${hit}</script>`, `<div popover id=p>x</div><button popovertarget=p>x</button>`,
];
const site = createServer(async (request, response) => {
  const script = /^\/shared\/([\w-]+\.js)$/.exec(request.url);
  if (script) return response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(new URL(`../shared/${script[1]}`, import.meta.url)));
  if (request.url === '/shop') { asked.push(request.method); return response.writeHead(asked.up ? 200 : 503, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end(request.method === 'HEAD' ? '' : asked.up ? '<h1>The shop is open</h1>' : asked.page); }
  return response.writeHead(request.url === '/' ? 200 : 404, { 'content-type': 'text/html' }).end('<!doctype html><title>Test</title>');
}), asked = [];
await new Promise(done => site.listen(0, '127.0.0.1', done));
const home = `http://127.0.0.1:${site.address().port}`, browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const fresh = async () => {
    const context = await browser.newContext(), requests = [], errors = [];
    await context.route('**/*', route => { const url = route.request().url(); if (url.startsWith(home)) return route.continue(); requests.push(url); return route.abort(); });
    const page = await context.newPage(); page.on('dialog', dialog => { errors.push('dialog'); return dialog.dismiss(); });
    await page.goto(home); await page.evaluate(() => { window.hits = []; });
    return { context, page, requests, errors };
  };
  const { context, page: reader, requests, errors } = await fresh();
  const read = html => reader.evaluate(async text => { const { readHtmlFile } = await import('/shared/maintenance-html-file.js'); try { return readHtmlFile(new TextEncoder().encode(text)); } catch (error) { return { refused: error.reason }; } }, html);
  const reads = (texts, unchecked = false) => reader.evaluate(async ([list, bypass]) => {
    const { readHtmlFile } = await import('/shared/maintenance-html-file.js'), includes = String.prototype.includes;
    if (bypass) String.prototype.includes = function (part, ...rest) { return part !== '\0' && includes.call(this, part, ...rest); };
    try { return list.map(text => { try { return readHtmlFile(new TextEncoder().encode(text)); } catch (error) { return { refused: error.reason }; } }); } finally { String.prototype.includes = includes; }
  }, [texts, unchecked]);
  const refusedOrSame = (sources, trees) => sources.map((source, at) => source.includes('\0') ? { refused: 'other' } : trees[at]);
  const watch = async html => {
    const { context, page, requests, errors } = await fresh();
    await page.evaluate(async text => {
      const frame = document.createElement('iframe'); frame.style.cssText = 'width:800px;height:600px'; const loaded = new Promise(done => { frame.onload = done; }); frame.srcdoc = text; document.body.append(frame); await loaded;
      frame.contentWindow.setInterval = () => 0;
      for (const link of frame.contentDocument?.querySelectorAll('a[href]') ?? []) if (!/^(?:https?|mailto|tel):/.test(link.href) && !link.matches('.docknest-retry')) link.click();
      await new Promise(done => setTimeout(done, 120));
    }, html).catch(error => errors.push(error.message));
    const result = { hits: await page.evaluate(() => window.hits).catch(() => ['left']), requests, errors, address: page.url(), frames: page.frames().map(frame => frame.url()) };
    await context.close(); return result;
  };
  const quiet = (result, label, frames = result.frames.slice(1)) => assert.deepEqual([result.hits, result.requests, result.errors, result.address, frames], [[], [], [], home + '/', ['about:srcdoc']], label);
  const visitorPage = page => renderMaintenancePage(maintenanceDefaults, { html: page });
  const readable = [];

  let dangerous = 0, onlyCleaner = 0; const leaks = [];
  const waiting = [...attacks], tryAll = async () => { for (let attack = waiting.shift(); attack; attack = waiting.shift()) await tryOne(attack); };
  const tryOne = async attack => {
    const file = `<!doctype html><html><head></head><body><p>Before</p>${attack}<p>After</p></body></html>`, [tree] = await reads([file], true);
    assert.ok(tree.body, 'the reader gives the cleaner a page: ' + attack); assert.deepEqual([await read(file)], refusedOrSame([file], [tree]), 'only a file with a zero byte is refused: ' + attack);
    const plain = await watch(file); if (plain.hits.length || plain.requests.length) dangerous++;
    const guarded = await watch(file.replace('<head>', '<head>' + policy));
    if (/refresh|href="data:/i.test(attack)) onlyCleaner += guarded.requests.length; else quiet(guarded, 'the policy alone: ' + attack, guarded.frames.slice(1, 2));
    const { page } = cleanPage(tree), html = visitorPage(page); readable.push(page);
    quiet(await watch(html), 'both layers: ' + attack); quiet(await watch(html.replace(policy, '')), 'the cleaner alone: ' + attack);
    assert.ok(JSON.stringify(page.body).includes('After') || /<(?:!--|xmp|textarea|title|select|noscript|template)/.test(attack), 'the rest of the file stays: ' + attack); if (/attack\.example/.test(html)) leaks.push(attack);
  };
  await Promise.all(Array.from({ length: 6 }, tryAll));
  assert.deepEqual(leaks, []); assert.ok(onlyCleaner > 0, 'a redirect passes the policy, so the cleaner is needed'); assert.ok(dangerous >= 35, 'the attacks work without protection: ' + dangerous);

  const sameTree = pages => reader.evaluate(async list => {
    const same = node => (node.nodeType === 3 ? node.data : [node.localName, Object.fromEntries([...node.attributes].filter(({ name }) => !['target', 'rel'].includes(name)).map(({ name, value }) => [name, value])), ...(['br', 'hr', 'img', 'wbr'].includes(node.localName) ? [] : [[...node.childNodes].map(same)])]);
    const problems = [];
    for (const [html, body] of list) {
      const doc = new DOMParser().parseFromString(html, 'text/html'), own = doc.querySelector('.docknest-page');
      const found = JSON.stringify([...own.childNodes].map(same)), outside = [...doc.body.children].map(part => part.className).join();
      if (found !== JSON.stringify(body)) problems.push([JSON.stringify(body), found]);
      if (outside !== 'docknest-notice,docknest-frame' || own.parentElement.children.length !== 1 || own.nextSibling || doc.scripts.length !== 1 || doc.querySelectorAll('style').length !== 2) problems.push(['shell', outside]);
      for (const element of own.querySelectorAll('*')) { if (element.namespaceURI !== 'http://www.w3.org/1999/xhtml' || [...element.attributes].some(({ name }) => /^on|^srcdoc|^action|^formaction/.test(name))) problems.push(['element', element.outerHTML]); }
    }
    return problems;
  }, pages.map(page => [visitorPage(page), page.body]));
  assert.deepEqual(await sameTree(readable), []);

  const seed0 = Number(process.env.FUZZ_SEED) || Date.now() % 1_000_000; let seed = seed0;
  const next = most => { seed = (seed * 48271) % 2147483647; return seed % most; }, pick = list => list[next(list.length)], many = (most, make) => Array.from({ length: next(most) }, make);
  const tags = 'div p a b i em span section li ul ol dl dt dd h1 h2 h3 table caption thead tbody tfoot tr td th pre br hr img wbr blockquote header main nav address form button input select option textarea svg math style script template noscript title iframe object marquee font center nobr mglyph mtext annotation-xml foreignobject desc xmp plaintext frameset body html head x-y'.split(' ');
  const texts = ['x', ' ', '\n', '\r\n', '<b>', '</div>', '</p>', '</style>', '<!--', '-->', '&lt;', '&#0;', '\u0000', 'א', '"', "'", ']]>', '<script>' + hit + '</script>', `<img src=x onerror="${hit}">`];
  const values = [...texts, 'red', `javascript:${hit}`, outside, 'https://shop.example.com/', 'position:fixed;inset:0;z-index:2147483647;background:red', `background:url(${outside})`, 'docknest-notice', 'data:image/png;base64,AAAA'];
  const attributes = ['class', 'id', 'style', 'href', 'src', 'onclick', 'onerror', 'onload', 'title', 'dir', 'name', 'background', 'action', 'srcdoc', 'alt'];
  const tree = level => many(5, () => (level > 7 || next(4) === 0 ? pick(texts) : [pick(tags), Object.fromEntries(many(3, () => [pick(attributes), pick(values)])), tree(level + 1)]));
  const markup = () => many(40, () => pick([() => pick(texts), () => `<${pick(tags)}${many(3, () => ` ${pick(attributes)}=${pick(['"', "'", ''])}${pick(values)}${pick(['"', "'", ''])}`).join('')}${pick(['>', '>', '>', '/>', ''])}`, () => `</${pick(tags)}>`, () => `<style>${many(8, () => pick(['p', '*', '{', '}', 'color:red', ';', `url(${outside})`, '@import', '/*', '*/', '"', '\\', 'body', '<']))}</style>`])()).join('');
  const clean = input => { try { return cleanPage(input).page; } catch (error) { assert.ok(error.reason, error.stack); return null; } };
  const fuzzed = [];
  for (let round = 0; round < 20; round++) {
    const direct = Array.from({ length: 200 }, () => clean({ body: ['x', ...tree(0)] })), sources = Array.from({ length: 200 }, markup), trees = await reads(sources, true), files = trees.map(clean), pages = [...direct, ...files].filter(Boolean);
    assert.deepEqual(await reads(sources), refusedOrSame(sources, trees), 'FUZZ_SEED=' + seed0);
    const problems = await sameTree(pages); assert.deepEqual(problems.slice(0, 2), [], 'FUZZ_SEED=' + seed0); fuzzed.push(...pages);
    const together = await fresh();
    const left = await together.page.evaluate(async list => { for (const html of list) { const frame = document.createElement('iframe'), loaded = new Promise(done => { frame.onload = done; }); frame.srcdoc = html; document.body.append(frame); await loaded; if (frame.contentWindow.location.href !== 'about:srcdoc') return frame.contentWindow.location.href; for (const part of frame.contentDocument.querySelectorAll('.docknest-page *')) part.dispatchEvent(new Event('click')); frame.remove(); } return window.hits; }, pages.filter((_page, at) => at % 5 === 0).map(page => visitorPage(page).replace(policy, '')));
    assert.deepEqual([left, together.requests, together.errors], [[], [], []], 'FUZZ_SEED=' + seed0); await together.context.close();
  }
  assert.ok(fuzzed.length > 6000, String(fuzzed.length));

  const visitor = await context.newPage(); visitor.on('pageerror', error => errors.push(error.message));
  const show = async (file, design = {}, size = { width: 1280, height: 800 }) => { asked.page = renderMaintenancePage({ ...maintenanceDefaults, ...design }, { html: cleanPage(await read(file)).page }); await visitor.setViewportSize(size); await visitor.goto(home + '/shop').catch(() => {}); };
  const cover = 'position:fixed;inset:0;top:-999px;bottom:-999px;z-index:2147483647;background:red;transform:scale(9)', hide = '{display:none!important;visibility:hidden!important;opacity:0!important;position:fixed!important;height:0!important;color:#fff!important}';
  for (const file of [`<div style="${cover}">x</div>`, `<style>*${hide}html${hide}body${hide}.docknest-notice,p,a,body>p,body~p,:root p${hide}</style><p>x</p>`, `<style>body{margin:-500px;height:9000px;z-index:9;position:relative;transform:translateY(500px)}body::after{content:"x";${cover}}</style><p>x</p>`, `<li><div><li style="${cover}">x</li></div></li><h1><b><h2 style="${cover}">x`, `<style>body{width:9000px}</style><div style="${cover}">${'<p>x</p>'.repeat(300)}</div>`]) for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    await show(file, {}, size); const seen = await visitor.evaluate(() => { const link = document.querySelector('.docknest-link'), box = link.getBoundingClientRect(), style = getComputedStyle(link); return { top: document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === link, inside: box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth, look: [style.visibility, style.opacity, style.color], text: link.innerText }; });
    assert.deepEqual(seen, { top: true, inside: true, look: ['visible', '1', 'rgb(54, 65, 82)'], text: 'Powered by DockNest' }, file);
  }
  const winter = '<!doctype html><html lang="he" dir="rtl"><head><style>*{box-sizing:border-box;margin:0}body{min-height:100vh;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#1f2a44,#0f766e);color:#fff;font-family:Georgia,serif}.card{max-width:520px;padding:40px;text-align:center}.card a{color:#fff}@media(max-width:600px){.card{padding:16px}}</style></head><body><main class="card"><h1>{{title}}</h1><p>{{message}}</p><p>{{contact}}</p><p>{{retry}}</p></main></body></html>';
  for (const width of [1280, 390, 320]) {
    await show(winter, { title: 'נחזור בקרוב', message: 'האתר בתחזוקה.', email: 'hello@example.com', phone: '+1 555 0100' }, { width, height: 800 });
    assert.deepEqual(await visitor.evaluate(() => [document.dir, document.documentElement.lang, document.documentElement.scrollWidth <= innerWidth, getComputedStyle(document.querySelector('.docknest-page')).color]), ['rtl', 'he', true, 'rgb(255, 255, 255)']);
    assert.deepEqual((await new AxeBuilder({ page: visitor }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.map(found => found.id + ' ' + found.nodes[0].target), []);
  }
  if (process.env.SHOT) await visitor.setViewportSize({ width: 1280, height: 800 }).then(() => visitor.screenshot({ path: process.env.SHOT }));
  for (const encoding of [['windows-1255', [0xf9, 0xec, 0xe5, 0xed]], ['utf-8', [...new TextEncoder().encode('שלום')]], ['utf-7', [...new TextEncoder().encode('שלום')]]]) assert.deepEqual((await reader.evaluate(async ([name, letters]) => { const { readHtmlFile } = await import('/shared/maintenance-html-file.js'); return readHtmlFile(Uint8Array.from([...new TextEncoder().encode(`<meta charset="${name}"><p>`), ...letters])); }, encoding)).body[0][2].at(-1), ['p', {}, ['שלום']], encoding[0]);
  assert.deepEqual([await read('x'.repeat(600 * 1024 + 1)), await read('<div>'.repeat(400) + 'x')], [{ refused: 'large' }, { refused: 'complex' }]);
  const parses = await reader.evaluate(async () => { const { readHtmlFile } = await import('/shared/maintenance-html-file.js'), parse = DOMParser.prototype.parseFromString; let count = 0; DOMParser.prototype.parseFromString = function (...given) { count++; return parse.apply(this, given); }; const seen = [20_000, 20_001].map(size => { count = 0; let refused = null; try { readHtmlFile(new TextEncoder().encode('<br>'.repeat(size))); } catch (error) { refused = error.reason; } return [refused, count]; }); DOMParser.prototype.parseFromString = parse; return seen; }); assert.deepEqual(parses, [[null, 1], ['complex', 0]], 'too many tags are refused before the file is parsed');
  const kept = cleanPage(await read(winter)).page; assert.deepEqual(cleanPage(await read(writeHtmlFile(kept))), { page: kept, removed: {}, placeholders: ['title', 'message', 'contact', 'retry'] }, 'a downloaded file imports to the same page');

  asked.length = 0; await visitor.clock.install(); await show(winter); const checked = visitor.waitForResponse(response => response.request().method() === 'HEAD'); await visitor.clock.runFor(20_000); await checked; assert.ok(asked.includes('HEAD')); assert.equal(await visitor.locator('.docknest-page').count(), 1);
  await visitor.getByRole('link', { name: 'Try again' }).click(); await visitor.waitForLoadState(); assert.equal(await visitor.locator('.docknest-page').count(), 1); asked.up = true; await visitor.clock.runFor(20_000); await visitor.getByRole('heading', { name: 'The shop is open' }).waitFor(); assert.equal(visitor.url(), home + '/shop'); assert.deepEqual(asked.filter(method => !['GET', 'HEAD'].includes(method)), []);
  await reader.evaluate(html => { window.hits = []; const frame = document.createElement('iframe'); frame.setAttribute('sandbox', ''); frame.srcdoc = html; document.body.append(frame); return new Promise(done => { frame.onload = done; }); }, renderMaintenancePage(maintenanceDefaults, { html: kept, interactive: false }) + `<script>${hit}</script>`);
  assert.deepEqual(await reader.evaluate(() => [window.hits, document.querySelector('iframe').contentDocument]), [[], null], 'the preview runs nothing and cannot be reached');
  assert.deepEqual(errors, []);
  console.log(`HTML import passed: ${attacks.length} attacks (${dangerous} work without protection), policy alone, cleaner alone and both; ${fuzzed.length} random pages keep their exact structure (seed ${seed0}); DockNest's notice cannot be covered or hidden; right-to-left pages, encodings, 390 px, accessibility, return to the app, sandboxed preview.`);
} finally { await browser.close(); site.closeAllConnections(); site.close(); }
