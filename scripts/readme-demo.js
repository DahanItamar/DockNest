import {chromium} from '@playwright/test';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {servers,open,settle,go} from './readme-fixtures.js';

const width=1280,height=1040,out='docs/media/demo.gif';
const ffmpeg=process.env.FFMPEG||'ffmpeg';
const cursor=()=>addEventListener('DOMContentLoaded',()=>{
 const dot=document.createElement('div');
 dot.style.cssText='position:fixed;left:0;top:0;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(13,120,108,.35);border:2px solid #0d786c;z-index:2147483647;pointer-events:none;transform:translate(-40px,-40px)';
 document.body.append(dot);
 addEventListener('mousemove',e=>{dot.style.transform=`translate(${e.clientX}px,${e.clientY}px)`;},true);
});
const dir=await mkdtemp(join(tmpdir(),'docknest-demo-'));
const browser=await chromium.launch({channel:process.env.TEST_BROWSER_CHANNEL||'chrome',headless:true}).catch(()=>chromium.launch({headless:true}));
try{
 const started=Date.now();
 const {context,page}=await open(browser,{width,height,scale:1,init:cursor,video:{dir,size:{width,height}}});
 await page.waitForFunction(()=>[...document.images].every(image=>image.complete));await settle(page);
 const ready=(Date.now()-started)/1000;
 let at={x:width/2,y:height/2};
 const glide=async target=>{
  await target.scrollIntoViewIfNeeded();
  const box=await target.boundingBox();
  const to={x:box.x+Math.min(box.width/2,60),y:box.y+box.height/2};
  await page.mouse.move(at.x,at.y);await page.mouse.move(to.x,to.y,{steps:18});at=to;
 };
 const click=async target=>{await glide(target);await page.waitForTimeout(150);await target.click();};
 const nav=name=>page.getByRole('navigation',{name:'Main navigation'}).getByRole('button',{name,exact:true});
 await page.mouse.move(at.x,at.y);await page.waitForTimeout(1800);
 await click(nav('Map'));await page.locator('.map-site').first().waitFor();
 await page.waitForTimeout(900);await click(page.locator('.map-layers label',{hasText:'Backups'}));
 await page.locator('[data-node^="storage:"]').first().waitFor();
 await page.waitForTimeout(600);await page.getByRole('button',{name:'Fit to screen'}).click();await page.waitForTimeout(500);
 await click(page.getByRole('button',{name:/zoom out/i}));await settle(page);await page.waitForTimeout(1600);
 await click(page.locator(`[data-node="server:${servers[0].id}"]`));await settle(page);await page.waitForTimeout(2200);
 await page.keyboard.press('Escape');await settle(page);
 await click(nav('Jobs'));await settle(page);await page.waitForTimeout(500);
 await click(page.locator('tr',{hasText:'Studio Journal'}).filter({hasText:/running/i}).first().getByRole('button',{name:'View job'}));
 await page.getByRole('dialog').waitFor();await settle(page);await page.waitForTimeout(2400);
 await page.keyboard.press('Escape');await settle(page);
 await click(nav('Backups'));await page.locator('.backup-group').first().waitFor();await settle(page);await page.waitForTimeout(2200);
 await click(nav('Dashboard'));await page.locator('.dash-metrics').waitFor();await settle(page);await page.waitForTimeout(1200);
 const video=await page.video().path();
 await context.close();
 const palette=join(dir,'palette.png');
 const filters='fps=10,scale=960:-1:flags=lanczos';
 execFileSync(ffmpeg,['-y','-loglevel','error','-ss',String(ready),'-i',video,'-vf',filters+',palettegen=stats_mode=diff:max_colors=64',palette]);
 execFileSync(ffmpeg,['-y','-loglevel','error','-ss',String(ready),'-i',video,'-i',palette,'-lavfi',filters+'[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle',out]);
 console.log(`${out}: ${Math.round((await stat(out)).size/1024)} KB, synthetic data only.`);
}finally{await browser.close();await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300}).catch(()=>{});}
