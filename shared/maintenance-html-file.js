import { HTML_LIMITS, HtmlRefused } from './maintenance-html.js';

const LEVELS = 200, PICTURE = /^(?:\xff\xd8\xff|\x89PNG\r\n|GIF8[79]a[^\t-\r -~]|RIFF[^]{4}WEBP)/;
function textOf(bytes) {
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, 1024)), named = /<meta[^>]*charset\s*=\s*["']?\s*([\w-]+)/i.exec(start)?.[1];
  const marked = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : bytes[0] === 0xef && bytes[1] === 0xbb ? 'utf-8' : null;
  try { return new TextDecoder(marked ?? (/^utf-?16/i.test(named) ? 'utf-8' : named) ?? 'utf-8').decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}
const settingsOf = element => Object.fromEntries([...element.attributes].map(({ name, value }) => [name, value]));
function treeOf(node, level) {
  if (level > LEVELS) throw new HtmlRefused('complex');
  if (node.nodeType === 3) return node.data;
  if (node.nodeType !== 1) return ['#comment'];
  const inside = ['script', 'svg', 'math'].includes(node.localName) ? [] : [...node.childNodes].map(child => treeOf(child, level + 1));
  return [node.localName, settingsOf(node), inside];
}
export function readHtmlFile(bytes) {
  if (bytes.length > HTML_LIMITS.fileBytes) throw new HtmlRefused('large');
  const text = textOf(bytes);
  if (text.includes('\0') || PICTURE.test(String.fromCharCode(...bytes.subarray(0, 12)))) throw new HtmlRefused('other');
  if (text.split('<', HTML_LIMITS.marks + 2).length > HTML_LIMITS.marks + 1) throw new HtmlRefused('complex');
  const { documentElement: html, head, body } = new DOMParser().parseFromString(text, 'text/html');
  if (body?.localName !== 'body') throw new HtmlRefused('other');
  const page = settingsOf(body), root = settingsOf(html), handlers = Object.fromEntries(Object.entries(page).filter(([name]) => name.startsWith('on')));
  return {
    lang: page.lang ?? root.lang ?? '', dir: page.dir ?? root.dir ?? '', class: [root.class, page.class].filter(Boolean).join(' '), id: page.id ?? '', style: [root.style, page.style].filter(Boolean).join(';'), css: '',
    body: [['body', handlers, [...head.childNodes, ...body.childNodes].map(node => treeOf(node, 0))]],
  };
}
