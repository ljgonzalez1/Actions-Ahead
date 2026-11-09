// Renders the pictures of the sign-in carousel (public/login/*.webp): long-exposure style scenes
// drawn procedurally on a canvas (light trails, a fork in the road, star trails, mountains at
// dawn). Original artwork, no third-party photos. Each scene is rendered twice: landscape for
// large screens and portrait for phones.
// Development tool (needs Playwright and sharp): node scripts/login-photos.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const sharp = require('sharp');

const OUT = new URL('../public/login/', import.meta.url);
const SIZES = { l: [1920, 1200], p: [1080, 1620] };
const QUALITY = 72;
const SCENES = ['lines', 'fork', 'stars', 'dawn'];

const PAGE = String.raw`<!doctype html><html><body style="margin:0;background:#000"><canvas id="c"></canvas><script>
function rng(seed){let s=seed>>>0;return()=>{s=(s+0x6D2B79F5)>>>0;let t=s;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
function grain(ctx,W,H,amount,r){const img=ctx.getImageData(0,0,W,H);const d=img.data;for(let i=0;i<d.length;i+=4){const n=(r()-0.5)*amount;d[i]+=n;d[i+1]+=n;d[i+2]+=n;}ctx.putImageData(img,0,0);}
function vignette(ctx,W,H,strength){const g=ctx.createRadialGradient(W/2,H*0.55,Math.min(W,H)*0.25,W/2,H*0.55,Math.hypot(W,H)*0.62);g.addColorStop(0,'rgba(0,0,0,0)');g.addColorStop(1,'rgba(0,0,0,'+strength+')');ctx.fillStyle=g;ctx.fillRect(0,0,W,H);}
function ridge(r,W,base,amp,rough,steps){let pts=[base,base];for(let k=0;k<steps;k++){const next=[];for(let i=0;i<pts.length-1;i++){next.push(pts[i]);next.push((pts[i]+pts[i+1])/2+(r()-0.5)*amp);}next.push(pts[pts.length-1]);pts=next;amp*=rough;}return pts.map((y,i)=>[i/(pts.length-1)*W,y]);}
function fillRidge(ctx,pts,H,fill){ctx.beginPath();ctx.moveTo(0,H);for(const [x,y] of pts)ctx.lineTo(x,y);ctx.lineTo(pts[pts.length-1][0],H);ctx.closePath();ctx.fillStyle=fill;ctx.fill();}
function bokeh(ctx,r,W,H,n,yMin,yMax,colors,rMin,rMax,blur){ctx.save();ctx.globalCompositeOperation='lighter';ctx.filter='blur('+blur+'px)';for(let i=0;i<n;i++){const x=r()*W,y=yMin+r()*(yMax-yMin),rad=rMin+r()*(rMax-rMin);const c=colors[Math.floor(r()*colors.length)];const g=ctx.createRadialGradient(x,y,0,x,y,rad);g.addColorStop(0,c.replace('A','0.55'));g.addColorStop(0.7,c.replace('A','0.32'));g.addColorStop(1,c.replace('A','0'));ctx.fillStyle=g;ctx.beginPath();ctx.arc(x,y,rad,0,Math.PI*2);ctx.fill();}ctx.restore();}
function trail(ctx,path,width,color,glow){ctx.save();ctx.globalCompositeOperation='lighter';ctx.lineCap='round';ctx.lineJoin='round';const passes=[[width*7,0.06,glow*1.6],[width*3.2,0.16,glow*0.7],[width*1.3,0.55,glow*0.18],[width*0.45,0.95,0]];for(const [w,a,b] of passes){ctx.filter=b?'blur('+b+'px)':'none';ctx.strokeStyle=color.replace('A',a);ctx.lineWidth=w;ctx.beginPath();path(ctx);ctx.stroke();}ctx.restore();}
function skyline(ctx,r,W,H,horizon,scale){ctx.save();let x=0;ctx.fillStyle='#07060d';const wins=[];while(x<W){const bw=(18+r()*70)*scale,bh=(20+r()*r()*170)*scale;ctx.fillRect(x,horizon-bh,bw,bh+2);for(let wy=horizon-bh+6*scale;wy<horizon-4*scale;wy+=9*scale)for(let wx=x+4*scale;wx<x+bw-5*scale;wx+=8*scale)if(r()<0.32)wins.push([wx,wy]);x+=bw+r()*6*scale;}ctx.globalCompositeOperation='lighter';ctx.filter='blur('+(1.2*scale)+'px)';for(const [wx,wy] of wins){ctx.fillStyle=r()<0.7?'rgba(255,196,120,0.55)':'rgba(170,210,255,0.45)';ctx.fillRect(wx,wy,3*scale,4*scale);}ctx.restore();}
function road(ctx,r,W,H,vx,vy,split,scale){
  // asphalt glow and the trails of the cars
  const g=ctx.createLinearGradient(0,vy,0,H);g.addColorStop(0,'rgba(30,24,48,0)');g.addColorStop(1,'rgba(18,14,30,0.9)');ctx.fillStyle=g;ctx.beginPath();ctx.moveTo(vx-8*scale,vy);ctx.lineTo(vx+8*scale,vy);ctx.lineTo(W*1.05,H);ctx.lineTo(-W*0.05,H);ctx.closePath();ctx.fill();
  const lanes=split?14:12;
  for(let i=0;i<lanes;i++){
    const side=i<lanes/2?-1:1;const k=(i%(lanes/2))/(lanes/2);
    const startX=vx+side*(W*0.06+k*W*0.62)+(r()-0.5)*40*scale;const red=side<0;
    const col=red?(r()<0.8?'rgba(255,40,60,A)':'rgba(255,120,40,A)'):(r()<0.75?'rgba(255,236,200,A)':'rgba(140,200,255,A)');
    const endOff=(r()-0.5)*14*scale;
    let path;
    if(split&&i%2===0){const fx=vx+side*W*0.18,fy=vy+H*0.16;const ex=vx+side*W*0.62,ey=vy-H*0.02;path=(c)=>{c.moveTo(startX,H+20);c.bezierCurveTo(startX*0.6+fx*0.4,H*0.8,fx,fy+H*0.12,fx,fy);c.quadraticCurveTo(fx+side*W*0.05,fy-H*0.05,ex,ey);};}
    else path=(c)=>{c.moveTo(startX,H+20);c.bezierCurveTo(startX*0.55+vx*0.45,H*0.78,vx+side*W*0.03+endOff,vy+H*0.12,vx+endOff*0.3,vy);};
    trail(ctx,path,(1.6+r()*1.8)*scale,col,10*scale);
  }
}
function lines(ctx,W,H,r,scale){
  const horizon=H*0.5;const sky=ctx.createLinearGradient(0,0,0,horizon);sky.addColorStop(0,'#0b0b24');sky.addColorStop(0.6,'#2b1745');sky.addColorStop(1,'#6a2a4a');ctx.fillStyle=sky;ctx.fillRect(0,0,W,horizon+2);
  ctx.fillStyle='#120e1e';ctx.fillRect(0,horizon,W,H-horizon);
  bokeh(ctx,r,W,H,90,horizon*0.55,horizon*1.05,['rgba(255,170,90,A)','rgba(255,90,140,A)','rgba(150,190,255,A)'],8*scale,34*scale,3*scale);
  skyline(ctx,r,W,H,horizon,scale);
  const glow=ctx.createRadialGradient(W/2,horizon,0,W/2,horizon,W*0.5);glow.addColorStop(0,'rgba(255,150,110,0.45)');glow.addColorStop(1,'rgba(255,150,110,0)');ctx.globalCompositeOperation='lighter';ctx.fillStyle=glow;ctx.fillRect(0,0,W,H);ctx.globalCompositeOperation='source-over';
  road(ctx,r,W,H,W/2,horizon,false,scale);
  bokeh(ctx,r,W,H,26,H*0.65,H,['rgba(255,80,90,A)','rgba(255,220,170,A)'],30*scale,90*scale,10*scale);
}
function fork(ctx,W,H,r,scale){
  const horizon=H*0.46;const sky=ctx.createLinearGradient(0,0,0,horizon);sky.addColorStop(0,'#0a1424');sky.addColorStop(0.7,'#1d3346');sky.addColorStop(1,'#4c5b66');ctx.fillStyle=sky;ctx.fillRect(0,0,W,horizon+2);
  ctx.fillStyle='#0d1116';ctx.fillRect(0,horizon,W,H-horizon);
  for(let layer=0;layer<3;layer++){const pts=ridge(r,W,horizon-(40-layer*12)*scale,(120-layer*30)*scale,0.55,9);fillRidge(ctx,pts,H,['#22313d','#18232c','#0f161c'][layer]);}
  // trees on both sides
  ctx.fillStyle='#06090c';for(let i=0;i<70;i++){const side=r()<0.5?r()*W*0.3:W-r()*W*0.3;const h=(60+r()*220)*scale;const base=horizon+(r()*0.25)*H;ctx.beginPath();ctx.moveTo(side,base-h);ctx.lineTo(side-h*0.18,base);ctx.lineTo(side+h*0.18,base);ctx.closePath();ctx.fill();}
  road(ctx,r,W,H,W/2,horizon,true,scale);
  const fog=ctx.createLinearGradient(0,horizon-H*0.12,0,horizon+H*0.18);fog.addColorStop(0,'rgba(170,190,205,0)');fog.addColorStop(0.5,'rgba(170,190,205,0.22)');fog.addColorStop(1,'rgba(170,190,205,0)');ctx.fillStyle=fog;ctx.fillRect(0,0,W,H);
}
function stars(ctx,W,H,r,scale){
  const sky=ctx.createLinearGradient(0,0,0,H);sky.addColorStop(0,'#03050f');sky.addColorStop(0.55,'#0b1a33');sky.addColorStop(0.8,'#1d3a52');sky.addColorStop(1,'#3a3a4a');ctx.fillStyle=sky;ctx.fillRect(0,0,W,H);
  const px=W*0.62,py=H*0.08;const maxR=Math.hypot(W,H);
  ctx.save();ctx.globalCompositeOperation='lighter';ctx.lineCap='round';
  for(let i=0;i<1400;i++){const rad=r()*maxR;const a0=r()*Math.PI*2;const span=0.42+r()*0.1;const bright=Math.pow(r(),3);const hue=r();const col=hue<0.6?'255,255,255':hue<0.8?'170,200,255':'255,210,160';ctx.strokeStyle='rgba('+col+','+(0.12+bright*0.75)+')';ctx.lineWidth=(0.5+bright*1.8)*scale;ctx.beginPath();ctx.arc(px,py,rad,a0,a0+span);ctx.stroke();}
  ctx.restore();
  const glow=ctx.createRadialGradient(W*0.3,H*0.95,0,W*0.3,H*0.95,W*0.7);glow.addColorStop(0,'rgba(255,170,110,0.35)');glow.addColorStop(1,'rgba(255,170,110,0)');ctx.globalCompositeOperation='lighter';ctx.fillStyle=glow;ctx.fillRect(0,0,W,H);ctx.globalCompositeOperation='source-over';
  fillRidge(ctx,ridge(r,W,H*0.8,H*0.22,0.56,10),H,'#05070b');
  fillRidge(ctx,ridge(r,W,H*0.9,H*0.12,0.5,10),H,'#020305');
  // a lit tent
  const tx=W*0.68,ty=H*0.9;ctx.fillStyle='rgba(255,180,90,0.95)';ctx.beginPath();ctx.moveTo(tx,ty-34*scale);ctx.lineTo(tx-30*scale,ty+4*scale);ctx.lineTo(tx+30*scale,ty+4*scale);ctx.closePath();ctx.fill();
  const tg=ctx.createRadialGradient(tx,ty-10*scale,0,tx,ty-10*scale,140*scale);tg.addColorStop(0,'rgba(255,170,80,0.5)');tg.addColorStop(1,'rgba(255,170,80,0)');ctx.globalCompositeOperation='lighter';ctx.fillStyle=tg;ctx.fillRect(0,0,W,H);ctx.globalCompositeOperation='source-over';
}
function dawn(ctx,W,H,r,scale){
  const sky=ctx.createLinearGradient(0,0,0,H*0.75);sky.addColorStop(0,'#2b2f6b');sky.addColorStop(0.35,'#7b5aa6');sky.addColorStop(0.62,'#f08aa0');sky.addColorStop(0.85,'#ffc28a');sky.addColorStop(1,'#ffe2a8');ctx.fillStyle=sky;ctx.fillRect(0,0,W,H);
  const sx=W*0.36,sy=H*0.56;const sun=ctx.createRadialGradient(sx,sy,0,sx,sy,W*0.45);sun.addColorStop(0,'rgba(255,245,215,1)');sun.addColorStop(0.05,'rgba(255,236,190,0.95)');sun.addColorStop(0.2,'rgba(255,190,140,0.45)');sun.addColorStop(1,'rgba(255,170,140,0)');ctx.fillStyle=sun;ctx.fillRect(0,0,W,H);
  // thin clouds
  ctx.save();ctx.filter='blur('+(8*scale)+'px)';for(let i=0;i<14;i++){ctx.fillStyle='rgba(255,'+(170+r()*60|0)+','+(160+r()*50|0)+',0.28)';ctx.beginPath();ctx.ellipse(r()*W,H*(0.12+r()*0.32),(120+r()*360)*scale,(6+r()*14)*scale,0,0,Math.PI*2);ctx.fill();}ctx.restore();
  const layers=[['#b07aa6',0.6,0.16],['#8a6194',0.66,0.15],['#634a7d',0.72,0.14],['#3f3361',0.8,0.13],['#241d3d',0.9,0.12]];
  layers.forEach(([c,base,amp],i)=>{fillRidge(ctx,ridge(r,W,H*base,H*amp,0.55,10),H,c);const fog=ctx.createLinearGradient(0,H*(base-0.05),0,H*(base+0.06));fog.addColorStop(0,'rgba(255,200,190,0)');fog.addColorStop(1,'rgba(255,200,190,'+(0.18-i*0.03)+')');ctx.fillStyle=fog;ctx.fillRect(0,H*(base-0.05),W,H*0.2);});
  // birds
  ctx.strokeStyle='rgba(40,30,60,0.8)';ctx.lineWidth=2*scale;ctx.lineCap='round';for(let i=0;i<7;i++){const bx=W*(0.5+r()*0.25),by=H*(0.25+r()*0.12),s=(6+r()*7)*scale;ctx.beginPath();ctx.moveTo(bx-s,by-s*0.4);ctx.quadraticCurveTo(bx-s*0.4,by-s*0.6,bx,by);ctx.quadraticCurveTo(bx+s*0.4,by-s*0.6,bx+s,by-s*0.4);ctx.stroke();}
}
window.render=(scene,W,H,seed)=>{const c=document.getElementById('c');c.width=W;c.height=H;const ctx=c.getContext('2d');const r=rng(seed);const scale=Math.min(W,H)/1200;({lines,fork,stars,dawn})[scene](ctx,W,H,r,scale);ctx.filter='none';ctx.globalCompositeOperation='source-over';vignette(ctx,W,H,0.55);grain(ctx,W,H,10,r);return c.toDataURL('image/png');};
</script></body></html>`;

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(PAGE);
const SEED = 20261104;
for (const [i, scene] of SCENES.entries()) {
  for (const [suffix, [w, h]] of Object.entries(SIZES)) {
    const url = await page.evaluate(([s, W, H, seed]) => window.render(s, W, H, seed), [scene, w, h, SEED + i]);
    const png = Buffer.from(url.split(',')[1], 'base64');
    const webp = await sharp(png).webp({ quality: QUALITY, effort: 6 }).toBuffer();
    writeFileSync(new URL(`${scene}-${suffix}.webp`, OUT), webp);
    console.log(`${scene}-${suffix}.webp`, Math.round(webp.length / 1024), 'KiB');
  }
}
await browser.close();
