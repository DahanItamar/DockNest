import { maintenanceDesign } from './maintenance-design.js';
import { cleanHtmlPage, ownHtmlPage } from './maintenance-html.js';
import { cssVariables, maintenancePalette } from './maintenance-colors.js';
import { maintenanceLook } from './maintenance-look.js';
import { FONTS, LOOK_HEADINGS, blocksBody, blocksCss } from './maintenance-blocks.js';

const FONT_PATH = '/fonts/Roboto-Latin.woff2', PICTURE_PATH = '/api/maintenance/logos/';
const FONT = /^(?:\/fonts\/Roboto-Latin\.woff2|data:font\/woff2;base64,[A-Za-z0-9+/=]+)$/;
const PICTURE_ADDRESS = /^(?:\/api\/maintenance\/logos\/[0-9a-f]{64}|data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2})$/;
const escape = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

const LABELS = Object.freeze({
  en: { greeting: 'Dear visitor,', signed: 'With thanks,', website: 'Website', paused: 'Paused', state: 'Maintenance in progress', retry: 'Try again', checks: 'This page checks availability automatically.', thanks: 'Thank you for your patience.', contact: 'Contact', email: 'Email', phone: 'Phone', status: 'Status updates', logo: 'Logo' },
  he: { greeting: 'שלום,', signed: 'בתודה,', website: 'אתר', paused: 'מושהה', state: 'האתר בתחזוקה', retry: 'ניסיון חוזר', checks: 'הדף בודק באופן אוטומטי אם האתר חזר לפעול.', thanks: 'תודה על הסבלנות.', contact: 'יצירת קשר', email: 'דוא״ל', phone: 'טלפון', status: 'עדכוני סטטוס', logo: 'לוגו' },
});
const RTL_LETTER = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u;
const ADDRESS = String.raw`(?:https?:\/\/|www\.)\S*[\p{L}\p{N}\/]|(?<![\w.+~]|\w-)(?:\w[\w.+-]*@[\w-]+(?:\.[\w-]+)+|(?=[\d.-]*[A-Za-z_])\w[\w-]*(?:\.[\w-]+)+(?:[\/?#][!-~]*[\w\/])?|(?:[\w.~][\w.~-]*)?(?:\/[\w.~-]+)+\/?)`;
const HOURS = String.raw`\d\d?(?:\.\d\d)? ?- ?\d\d?(?:\.\d\d)?(?!\d)`;
const PHONE = String.raw`(?<![\w:.,]|\d ?- ?)(?!${HOURS}(?: +${HOURS})*(?![ ().-]*\d))(?:\+\d|\(\+?\d|0\d)[\d ().-]{5,}\d(?![\w:])`;
const ADDRESSES = new RegExp(ADDRESS, 'giu'), OWN_ORDER = new RegExp(`(${ADDRESS}|${PHONE})`, 'giu');
export function writingOf(text) {
  const letters = text.replace(ADDRESSES, ' ').match(/\p{L}/gu) ?? [], share = pattern => letters.filter(letter => pattern.test(letter)).length / letters.length;
  if (!letters.length) return null;
  if (share(/\p{Script=Hebrew}/u) >= 0.3) return { lang: 'he', dir: 'rtl' };
  return share(RTL_LETTER) >= 0.3 ? { lang: '', dir: 'rtl' } : { lang: 'en', dir: 'ltr' };
}
function pageWriting({ language, title, message }) {
  if (language === 'he') return { labels: 'he', dir: 'rtl' };
  const found = language === 'auto' ? writingOf(title + '\n' + message) : null;
  return { labels: found?.lang === 'he' ? 'he' : 'en', dir: found?.dir ?? 'ltr' };
}

const icon = path => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICONS = Object.freeze({
  email: icon('<path d="M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="m3 7 9 6 9-6"/>'),
  phone: icon('<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>'),
  status: icon('<path d="M3 12h4l3 8 4-16 3 8h4"/>'),
});
const DRAWING = '<svg class="picture" viewBox="0 0 320 240" aria-hidden="true"><rect x="2" y="16" width="316" height="208" rx="16" fill="var(--card)" stroke="var(--line)" stroke-width="2"/><path d="M2 56h316" stroke="var(--line)" stroke-width="2"/><g fill="var(--line)"><circle cx="26" cy="36" r="5"/><circle cx="44" cy="36" r="5"/><circle cx="62" cy="36" r="5"/><rect x="32" y="80" width="112" height="14" rx="7"/><rect class="moving" x="32" y="108" width="256" height="10" rx="5"/><rect class="moving later" x="32" y="130" width="220" height="10" rx="5"/><rect x="32" y="164" width="72" height="36" rx="8"/><rect x="116" y="164" width="72" height="36" rx="8"/></g><circle cx="264" cy="182" r="30" fill="var(--button)" stroke="var(--text)" stroke-width="2"/><path d="M255 170v24m18-24v24" stroke="var(--button-text)" stroke-width="7" stroke-linecap="round"/></svg>';
const DRAWING_CSS = `.moving{animation:breathe 5s ease-in-out infinite}.later{animation-delay:1s}
@keyframes breathe{50%{transform:scaleX(.9)}}.moving{transform-box:fill-box;transform-origin:left}`;

const BASE_CSS = `*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;background:var(--page);color:var(--text);font-family:Roboto,Arial,"Segoe UI",sans-serif;text-align:left;overflow-wrap:anywhere}
[dir=rtl] body{text-align:right}
.shell{width:100%;max-width:1152px;margin:0 auto;padding:32px 48px;flex:1;display:flex;flex-direction:column;gap:48px}
main{flex:1;display:flex;flex-direction:column;justify-content:center;min-width:0}
header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:16px 24px}
.brand{display:flex;align-items:center;flex-wrap:wrap;gap:12px;min-width:0;max-width:100%}
.logo{flex:none;border-radius:8px;padding:var(--plate-space);background:var(--plate)}
.logo img{display:block;width:auto;height:auto;max-width:220px;max-height:56px}
.name{font-size:18px;line-height:1.3;font-weight:600;min-width:0;text-wrap:balance}
.state{display:inline-flex;align-items:center;gap:8px;margin:0;font-size:14px;font-weight:500;color:var(--muted)}
.state:before{content:'';flex:none;width:8px;height:8px;border-radius:50%;background:var(--detail)}
.copy{width:100%;min-width:0;container-type:inline-size}
h1{margin:0 0 24px;font-size:calc(var(--heading)*var(--shrink));line-height:1.15;font-weight:600;color:var(--title);text-wrap:var(--title-wrap)}
@supports(width:1cqi){h1{font-size:max(24px,min(calc(var(--heading)*var(--shrink)),calc(100cqi/var(--longest-word))))}}
[dir=rtl] h1,[dir=rtl] .name{font-weight:700}
.message{margin:0 0 32px;font-size:18px;line-height:1.6;max-width:36em;color:var(--muted);text-wrap:balance;text-wrap:pretty}
.message span{display:block;white-space:pre-wrap}
.retry{min-height:48px;padding:10px 32px;border:2px solid var(--text);border-radius:8px;background:var(--button);color:var(--button-text);font:600 16px Roboto,Arial,"Segoe UI",sans-serif;cursor:pointer}
.retry:hover{text-decoration:underline}
a:focus-visible,.retry:focus-visible{outline:3px solid var(--text);outline-offset:3px}
.checks{margin:16px 0 0;font-size:13px;line-height:1.5;color:var(--muted);text-wrap:balance}
a{color:inherit;text-underline-offset:3px}
footer{border-top:1px solid var(--line);padding-top:24px;display:flex;flex-direction:column;gap:24px}
.contact{display:flex;flex-wrap:wrap;gap:16px 40px;margin:0;font-size:14px;line-height:1.5}
.contact div{min-width:0}
.contact dt{font-size:12px;color:var(--muted)}
.contact dd{margin:0}
.contact a{display:inline-block;padding:2px 0}
.last{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:8px 24px;font-size:13px;line-height:1.5;color:var(--muted)}
.last p{margin:0}
.last .powered{font-size:11px;text-decoration:none}
.last .powered:hover,.last .powered:focus-visible{text-decoration:underline}
@media(max-width:640px){.shell{padding:24px;gap:32px}.message{font-size:16px}.action,.retry{width:100%}.contact{flex-direction:column;gap:12px}}`;
const CENTERED_FOOTER = 'footer,.last{align-items:center}.last{flex-direction:column}.contact{justify-content:center}';
const THEME_CSS = Object.freeze({
  split: `main{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr);align-content:center;align-items:center;gap:64px}.picture{display:block;width:100%;max-width:440px;justify-self:end}@media(max-width:640px){main{grid-template-columns:minmax(0,1fr);gap:40px}.picture{justify-self:center;max-width:280px}}`,
  centered: `main{align-items:center}main,footer{text-align:center}.brand{justify-content:center;margin-bottom:24px}.string{display:block;width:200px;height:56px}.sign{max-width:640px;margin-bottom:32px;padding:32px 40px;border:2px solid var(--text);border-radius:20px;background:var(--button);box-shadow:inset 0 0 0 6px var(--button),inset 0 0 0 9px var(--button-text)}h1{margin:0;color:var(--button-text);text-transform:uppercase;font-weight:800}.state{margin-bottom:16px}.message{margin-inline:auto}${CENTERED_FOOTER}@media(max-width:640px){.sign{padding:28px 20px}.contact{align-items:center}}`,
  letter: `body,.retry{font-family:${FONTS.classic}}.shell{max-width:760px}.paper{background:var(--card);border:1px solid var(--line);border-radius:4px;padding:64px 72px}.paper header{border-bottom:2px solid var(--text);padding-bottom:20px;margin-bottom:40px}.greeting{margin:0 0 16px;font-size:20px}h1{font-weight:400}.message{color:var(--text);font-size:19px}.signed{margin:0 0 32px;font-size:18px}.signed b{display:block;font-size:24px;font-weight:400;font-style:italic}.retry{border-radius:2px}footer{border:0;padding:0}@media(max-width:640px){.paper{padding:28px 24px}.message{font-size:17px}}`,
  status: '.shell{max-width:820px}.board{background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}.head{display:flex;align-items:center;gap:16px;padding:28px 32px;background:var(--button)}h1{margin:0;color:var(--button-text)}.pause{flex:none;display:flex;align-items:center;justify-content:center;gap:5px;width:40px;height:40px;border:3px solid var(--button-text);border-radius:50%}.pause i{width:4px;height:16px;background:var(--button-text)}.row{display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px 24px;margin:0 32px;padding:24px 0 18px;border-bottom:1px solid var(--line)}.row span{color:var(--muted)}.row b{font-weight:600}.body{padding:24px 32px 32px}.message{margin-bottom:24px}@media(max-width:640px){.head,.body{padding:20px}.row{margin:0 20px}}',
  terminal: `body,.retry{font-family:${FONTS.typewriter}}.shell{max-width:860px}.window{background:var(--card);border:1px solid var(--line);border-radius:10px}.lights{display:flex;gap:8px;padding:14px 16px;border-bottom:1px solid var(--line)}.lights i{width:12px;height:12px;border-radius:50%;background:var(--line)}.body{padding:32px}.prompt{margin:0 0 20px;font-size:14px;color:var(--muted);text-align:left}h1:before{content:'> ';content:'> '/'';color:var(--muted)}.message{font-size:16px}.retry{border-radius:4px}@media(max-width:640px){.body{padding:20px}}`,
  minimal: `.shell{max-width:760px;padding-block:64px}main{align-items:center}main,footer{text-align:center}header,.brand{justify-content:center}.logo img{max-height:32px}.name{font-size:14px;font-weight:500;color:var(--muted)}h1{font-weight:300;line-height:1.2}.message{margin-inline:auto}.retry{width:auto;border:0;padding:10px 8px;background:transparent;color:var(--detail);text-decoration:underline;text-underline-offset:6px}footer{border:0}${CENTERED_FOOTER}@media(max-width:640px){.contact{align-items:center}.retry{width:auto}}`,
  business: `.bar{background:var(--card);border-bottom:1px solid var(--line)}.bar div{width:100%}.bar>div{max-width:1152px;min-height:88px;margin:0 auto;padding:16px 48px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:16px 24px}.bar .brand{width:auto}main{align-items:center;gap:16px}.card{width:100%;max-width:720px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:48px}.main-card{border-top:4px solid var(--detail)}.action{border-top:1px solid var(--line);padding-top:24px;display:flex;align-items:center;flex-wrap:wrap;gap:16px 24px}.checks{margin:0}.contact-card{padding:24px 48px}.contact div{position:relative;padding-inline-start:32px}.contact svg{position:absolute;inset-inline-start:0;top:50%;width:20px;height:20px;margin-top:-10px;color:var(--detail)}@media(max-width:640px){.bar>div{padding:16px 24px}.card{padding:24px}.action{display:block}.checks{margin-top:16px}}`,
  bold: '.state,.message{color:var(--text)}main{justify-content:flex-end}h1{line-height:1.02;font-weight:800;margin-bottom:32px}[dir=rtl] h1{line-height:1.1}.message{font-size:22px;max-width:32em}.long{font-size:18px}@media(max-width:640px){.message{font-size:18px}.long{font-size:16px}}',
});
const HEADING = Object.freeze({
  balanced: 'clamp(30px,4.4vw,48px)', bold: 'clamp(36px,5.6vw,68px)',
  business: Object.freeze({ balanced: 'clamp(28px,3.4vw,40px)', bold: 'clamp(32px,4.2vw,52px)' }), minimal: Object.freeze({ balanced: 'clamp(34px,5.2vw,56px)', bold: 'clamp(36px,6vw,64px)' }),
  letter: Object.freeze({ balanced: 'clamp(26px,3.4vw,36px)', bold: 'clamp(30px,4.2vw,46px)' }), status: Object.freeze({ balanced: 'clamp(24px,3vw,32px)', bold: 'clamp(26px,3.6vw,40px)' }),
  terminal: Object.freeze({ balanced: 'clamp(24px,3.4vw,36px)', bold: 'clamp(28px,4.2vw,46px)' }),
  poster: 'clamp(40px,max(9vw,min(13vw,64px)),116px)',
});
const headingSize = ({ template, typeScale }) => (template === 'bold' ? HEADING.poster : (HEADING[template] ?? HEADING)[typeScale]);
const shrink = title => (title.length > 100 ? 0.6 : title.length > 50 ? 0.75 : 1);
const longestWord = (title, letter = 0.62) => Math.max(1, ...title.split(/\s+/).map(word => [...word].length * letter)).toFixed(2);

function colorCss(design) {
  const colors = scheme => {
    const plate = { light: '#FFFFFF', dark: '#364152', auto: scheme === 'dark' || design.template === 'bold' ? '#FFFFFF' : null }[design.logoPlate];
    return `:root{${cssVariables(maintenancePalette(design.color, design.template, scheme), scheme, plate)}}`;
  };
  if (design.template === 'terminal') return colors('dark');
  return design.mode === 'auto' ? `${colors('light')}@media(prefers-color-scheme:dark){${colors('dark')}}` : colors(design.mode);
}
const phoneTarget = phone => (phone.startsWith('*') ? '*' : phone.includes('+') ? '+' : '') + (phone.includes('+') ? phone.replace('(0)', '') : phone).replace(/[^0-9]/g, '');
function statusText(address) {
  const url = new URL(address), full = url.host + url.pathname.replace(/\/$/, '');
  return full.length <= 48 ? full : url.host;
}
const RELOAD = "<script>const here=location.href;let busy=0;function openAgain(){busy=performance.now()+120000;if(here.includes('#'))history.replaceState(null,'','?'+Date.now());location.replace(here);setTimeout(()=>history.replaceState(null,'',here),100)}setInterval(async()=>{try{const response=await fetch(here,{method:'HEAD',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(4000)});if(response.status<502&&performance.now()>=busy)openAgain()}catch{}},15000+Math.random()*5000)</script>";
const POLICY = "default-src 'none'; script-src 'sha256-1/J7PbRXbhz/ZEpui9qKwHmC9QRwQUiY2d4f+jVUYIs='; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'";
const MARKER = '<meta name="dbm-maintenance" content="dbm-maintenance-v1">';
const cleaned = new WeakMap();
function readHtml(html) {
  if (cleaned.has(html)) return cleaned.get(html);
  try {
    const { page } = cleanHtmlPage(html);
    cleaned.set(html, page);
    return page;
  } catch { return null; }
}

const inOwnOrder = text => text.split(OWN_ORDER).map((part, at) => (at % 2 ? `<bdi dir="ltr">${escape(part)}</bdi>` : escape(part))).join('');
const STRING = '<svg class="string" viewBox="0 0 200 56" aria-hidden="true"><path d="M8 56 100 8l92 48" fill="none" stroke="var(--muted)" stroke-width="3"/><circle cx="100" cy="8" r="7" fill="var(--text)"/></svg>';
const NO_ROBOTO = Object.freeze(['letter', 'terminal']);
export function renderMaintenancePage(value, { font = FONT_PATH, logo, interactive = true, look: wantedLook = null, picture = null, pictureData, html = null } = {}) {
  const design = maintenanceDesign(value), look = maintenanceLook(wantedLook), { labels, dir } = pageWriting(design), words = LABELS[labels];
  const fontUrl = FONT.test(font) ? font : FONT_PATH, logoUrl = design.logo ? logo ?? PICTURE_PATH + design.logo : '', pictureUrl = picture ? pictureData ?? PICTURE_PATH + picture : '';
  const own = text => { const writing = writingOf(text) ?? { lang: labels, dir }; return `dir="${writing.dir}"${writing.lang === labels ? '' : ` lang="${writing.lang}"`}`; };
  const written = text => ((writingOf(text)?.dir ?? dir) === 'rtl' ? inOwnOrder(text) : escape(text));
  const fixed = labels === 'en' && dir === 'rtl' ? ' dir="ltr"' : '';
  const logoPicture = PICTURE_ADDRESS.test(logoUrl) ? `<span class="logo"><img src="${logoUrl}" alt="${design.businessName ? '' : words.logo}"></span>` : '';
  const name = design.businessName ? `<span class="name" ${own(design.businessName)}>${escape(design.businessName)}</span>` : '';
  const brand = logoPicture || name ? `<div class="brand">${logoPicture}${name}</div>` : '';
  const state = `<p class="state"${fixed}>${words.state}</p>`;
  const heading = `<h1 ${own(design.title)}>${written(design.title)}</h1>`;
  const lines = design.message.split('\n').map(line => `<span ${own(line)}>${written(line) || '&nbsp;'}</span>`).join('');
  const message = `<div class="message${design.message.length > 240 ? ' long' : ''}">${lines}</div>`;
  const action = `<div class="action"><button class="retry" type="button"${interactive ? ' onclick="openAgain()"' : ' disabled'}>${words.retry}</button><p class="checks"${fixed}>${words.checks}</p></div>`;
  const copy = heading + message + action;
  const ways = [
    design.email && ['email', `<a href="mailto:${escape(design.email)}" dir="ltr">${escape(design.email)}</a>`],
    design.phone && ['phone', `<a href="tel:${phoneTarget(design.phone)}" dir="ltr">${escape(design.phone)}</a>`],
    design.statusUrl && ['status', `<a href="${escape(design.statusUrl)}" dir="ltr" target="_blank" rel="noopener noreferrer">${escape(statusText(design.statusUrl))}</a>`],
  ].filter(Boolean);
  const contact = ways.length ? `<dl class="contact">${ways.map(([way, link]) => `<div><dt>${design.template === 'business' && !look ? ICONS[way] : ''}${words[way]}</dt><dd>${link}</dd></div>`).join('')}</dl>` : '';
  const notice = kind => `<a class="${kind}" href="https://github.com/DahanItamar/DockNest" target="_blank" rel="noopener">Powered by DockNest</a>`, ownPage = readHtml(html);
  if (ownPage) return ownHtmlPage(ownPage, {
    lang: labels, dir, title: design.title, marker: MARKER, policy: POLICY, script: interactive ? RELOAD : '', notice: notice('docknest-link'),
    fills: {
      title: () => written(design.title), message: () => design.message.split('\n').map(written).join('<br>'), business: () => escape(design.businessName),
      logo: () => (PICTURE_ADDRESS.test(logoUrl) ? `<img class="docknest-logo" src="${logoUrl}" alt="${design.businessName ? '' : words.logo}">` : ''),
      contact: inLink => ways.map(([way, link]) => `${words[way]}: ${inLink ? escape(design[way === 'status' ? 'statusUrl' : way]) : link}`).join('<br>'),
      retry: inLink => (interactive && !inLink ? `<a class="docknest-retry" href="">${words.retry}</a>` : `<span class="docknest-retry">${words.retry}</span>`),
    },
  });
  const powered = `<p lang="en">${notice('powered')}</p>`, thanks = `<p${fixed}>${words.thanks}</p>`;
  const footer = (inside, closing = thanks) => `<footer>${inside}<div class="last">${closing}${powered}</div></footer>`;
  const signed = design.businessName ? `<p class="signed"><span${fixed}>${words.signed}</span><b ${own(design.businessName)}>${escape(design.businessName)}</b></p>` : '';
  const themes = {
    split: () => `<div class="shell"><header>${brand}${state}</header><main><section class="copy">${copy}</section>${DRAWING}</main>${footer(contact)}</div>`,
    centered: () => `<div class="shell"><main>${brand}${STRING}<div class="sign copy">${heading}</div>${state}${message}${action}</main>${footer(contact)}</div>`,
    minimal: () => `<div class="shell">${brand ? `<header>${brand}</header>` : ''}<main><section class="copy">${copy}</section></main>${footer(contact, '')}</div>`,
    business: () => `<header class="bar"><div>${brand}${state}</div></header><div class="shell"><main><section class="card main-card"><div class="copy">${copy}</div></section>${contact ? `<section class="card contact-card" aria-label="${words.contact}">${contact}</section>` : ''}</main>${footer('')}</div>`,
    bold: () => `<div class="shell"><header>${brand}${state}</header><main><section class="copy">${copy}</section></main>${footer(contact)}</div>`,
    letter: () => `<div class="shell"><main><section class="paper"><header>${brand}${state}</header><p class="greeting"${fixed}>${words.greeting}</p><div class="copy">${heading}${message}${signed}${action}</div></section></main>${footer(contact)}</div>`,
    status: () => `<div class="shell"><header>${brand}${state}</header><main><section class="board"><div class="head"><span class="pause" aria-hidden="true"><i></i><i></i></span><div class="copy">${heading}</div></div><p class="row"${fixed}><span>${words.website}</span><b>${words.paused}</b></p><div class="body">${message}${action}</div></section></main>${footer(contact)}</div>`,
    terminal: () => `<div class="shell"><header>${brand}${state}</header><main><section class="window"><div class="lights" aria-hidden="true"><i></i><i></i><i></i></div><div class="body"><p class="prompt" dir="ltr" aria-hidden="true">$ maintenance --status</p><div class="copy">${copy}</div></div></section></main>${footer(contact)}</div>`,
  };
  const body = look ? blocksBody(look, { logo: brand, status: state, title: heading, message, art: DRAWING, button: action, contact, closing: `<p class="closing"${fixed}>${words.thanks}</p>` }, footer('', '')) : themes[design.template]();
  const roboto = look ? look.font === 'modern' : !NO_ROBOTO.includes(design.template);
  const css = [
    roboto && `@font-face{font-family:Roboto;src:url('${fontUrl}') format('woff2');font-weight:100 900;font-display:swap}`,
    look ? null : colorCss(design),
    `:root{--heading:${look ? LOOK_HEADINGS[look.size] : headingSize(design)};--shrink:${shrink(design.title)};--longest-word:${longestWord(design.title, !look && design.template === 'centered' ? 0.78 : 0.62)};--title-wrap:${design.title.length > 80 ? 'pretty' : 'balance'}}`,
    BASE_CSS, look ? blocksCss(design, look, PICTURE_ADDRESS.test(pictureUrl) ? pictureUrl : null) : THEME_CSS[design.template],
    body.includes(DRAWING) && DRAWING_CSS, '@media(prefers-reduced-motion:reduce){*{animation:none!important}}',
  ].filter(Boolean).join('\n');
  return `<!doctype html><html lang="${labels}" dir="${dir}"><head><meta charset="utf-8">${MARKER}<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(design.title)}</title>
<style>
${css}
</style></head><body class="${look ? 'own' : design.template}">
${body}${interactive ? '\n' + RELOAD : ''}
</body></html>`;
}
