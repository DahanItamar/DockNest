import { cssVariables, lookPalette, maintenancePalette, readableGradient } from './maintenance-colors.js';

export const FONTS = Object.freeze({ modern: 'Roboto,Arial,"Segoe UI",sans-serif', system: 'system-ui,"Segoe UI",Arial,sans-serif', classic: 'Georgia,"Times New Roman",serif', typewriter: 'ui-monospace,Consolas,Menlo,"Courier New",monospace' });
export const LOOK_HEADINGS = Object.freeze({ small: 'clamp(24px,3.4vw,32px)', normal: 'clamp(28px,4.4vw,44px)', large: 'clamp(32px,5.6vw,60px)', huge: 'clamp(40px,9vw,84px)' });
const TEXT = Object.freeze({ small: '15px', normal: '18px', large: '20px', huge: '23px' }), WIDTH = Object.freeze({ narrow: '440px', normal: '640px', wide: '920px' });
const CORNERS = Object.freeze({ square: ['0', '0', '0'], rounded: ['12px', '8px', '8px'], round: ['28px', '24px', '16px'] });
const DIRECTION = Object.freeze({ down: '180deg', across: '90deg', diagonal: '135deg' });
const BUTTONS = Object.freeze({ filled: '', outline: 'background:transparent;color:var(--text)', link: 'width:auto;border:0;padding:10px 0;background:transparent;color:var(--detail);text-decoration:underline;text-underline-offset:6px' });

function colorSet(design, look, scheme) {
  const { page, box } = lookPalette(look, design.color, scheme), inside = box ?? page, bare = !box && look.background.type !== 'plain';
  const plate = { light: '#FFFFFF', dark: '#364152', auto: bare || scheme === 'dark' ? '#FFFFFF' : null }[design.logoPlate];
  const drawing = bare ? maintenancePalette(design.color, 'split', 'light') : inside;
  return `:root{${cssVariables(page, scheme, plate)}}.box{${cssVariables(inside, scheme, plate)};--surface:${box?.surface ?? 'transparent'}}.picture{${cssVariables(drawing, scheme, plate)}}`;
}
function backgroundImage({ background }, picture) {
  if (background.type === 'gradient') {
    const { from, to } = readableGradient(background.from, background.to);
    return background.direction === 'center' ? `radial-gradient(circle at center,${from},${to})` : `linear-gradient(${DIRECTION[background.direction]},${from},${to})`;
  }
  if (background.type !== 'picture' || !picture) return null;
  const shade = `rgba(${background.shade === 'dark' ? '0,0,0' : '255,255,255'},${background.strength / 100})`;
  return `linear-gradient(${shade},${shade}),url('${picture}')`;
}
export function blocksCss(design, look, picture) {
  const image = backgroundImage(look, picture), [card, button, logo] = CORNERS[look.corners], atStart = look.layout === 'side' || look.layout === 'columns', bare = look.card === 'none';
  return `${colorSet(design, look, design.mode === 'dark' ? 'dark' : 'light')}${design.mode === 'auto' ? `@media(prefers-color-scheme:dark){${colorSet(design, look, 'dark')}}` : ''}
body,.retry{font-family:${FONTS[look.font]}}${image ? `body{background-image:${image};background-position:center ${look.background.focus ?? 'center'};background-size:cover}` : ''}
.shell{gap:24px}main{align-items:${look.layout === 'side' ? 'flex-start' : 'center'};justify-content:${look.layout === 'bottom' ? 'flex-end' : 'center'}}
.box{width:100%;max-width:${look.layout === 'columns' ? '1040px' : WIDTH[look.width]};color:var(--text);background:var(--surface);border-radius:${card}${bare ? '' : ';padding:40px'}}
.copy{display:flex;flex-direction:column;gap:24px;max-width:${WIDTH[look.width]};${atStart ? 'align-items:flex-start' : 'align-items:center;text-align:center'}}.copy>*{margin:0}
.columns{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,.9fr);align-items:center;gap:48px}
.picture{display:block;width:100%;max-width:${look.layout === 'columns' ? '440px' : '240px'};justify-self:end}${atStart ? '' : '.brand,.contact{justify-content:center}'}
h1{width:100%}.message{font-size:${TEXT[look.size]}}.long{font-size:min(18px,${TEXT[look.size]})}.closing{font-size:13px;color:var(--muted)}
.logo{border-radius:${logo}}.retry{border-radius:${button};${BUTTONS[look.button]}}
footer{border:0;padding:0;align-items:center}
@media(max-width:640px){.shell{padding:16px}${bare ? '.box{padding:8px}' : '.box{padding:24px}'}.columns{grid-template-columns:minmax(0,1fr);gap:32px}.picture{max-width:240px;justify-self:center}${look.button === 'link' ? '.retry{width:auto}' : ''}${atStart ? '' : '.contact{align-items:center}'}}`;
}
export function blocksBody(look, parts, footer) {
  const shown = look.blocks.filter(block => block.shown).map(block => block.id), beside = look.layout === 'columns' && shown.includes('art');
  const copy = `<div class="copy">${shown.filter(id => !beside || id !== 'art').map(id => parts[id]).join('')}</div>`;
  return `<div class="shell"><main><section class="box${beside ? ' columns' : ''}">${copy}${beside ? parts.art : ''}</section></main>${footer}</div>`;
}
