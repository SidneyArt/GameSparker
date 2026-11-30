'use strict';

(() => {
  const blueScanPhases=[
    {y:-27,slope:.82,first:-63,step:18,at:212,interval:43,groups:8},
    {y:48,slope:.63,first:-121,step:27,at:538,interval:36,groups:10}
  ];
  const variants = [
    { duration: 1200, contact: 652, length: .749 },
    { duration: 1220, contact: 664, length: .753 },
    { duration: 1410, length: 1.13 },
  ];
  const query = new URLSearchParams(location.search);
  const embeddedWorkspace = window.parent !== window && location.hostname.endsWith('.gamesparker-ssh.invalid');
  if (embeddedWorkspace || (window.gameSparkerDesktop && query.get('desktop-splash') === 'shown')) return;
  const screen = document.getElementById('startup');
  const canvas = screen?.querySelector('canvas');
  const ctx = canvas?.getContext('2d', { alpha: false });
  const requested = query.get('variant');
  const variant = ['0', '1', '2'].includes(requested) ? Number(requested) : Math.floor(Math.random() * variants.length);
  const finish = () => {
    if (screen) screen.dataset.finished = '';
    document.dispatchEvent(new Event('gamesparker:startup-finished'));
  };
  const whenLoaded = action => document.readyState === 'complete' ? action() : window.addEventListener('load', action, { once: true });
  if (!ctx || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    whenLoaded(finish);
    return;
  }

  const logo=new Path2D('M25 7H15L7 15v10l8 8h10l8-8v-6H21v5h6l-4 4h-6l-5-5v-6l5-5h7z');
  const arrow=new Path2D('m30 3 7 7-7 7-3.5-3.5L30 10l-3.5-3.5z');
  const arrowFacet=new Path2D('m30 3 7 7h-7l-3.5-3.5z');
  const ink='#d9dde3', blue='#7aa7ed', markScale=104/44;
  const clamp=(x)=>Math.max(0,Math.min(1,x));
  const span=(t,a,b)=>clamp((t-a)/(b-a));
  const out=(p)=>1-(1-p)**3;
  const smooth=(p)=>p*p*(3-2*p);
  const pulse=(t,a,b,c)=>span(t,a,b)*(1-span(t,b,c));

  const mechanicalParts=[
    {box:[0,0,40,14], shift:[-8,-6], start:37, land:174},
    {box:[0,14,17,13], shift:[-11,1], start:111, land:255},
    {box:[0,27,40,13], shift:[3,8], start:190, land:337},
    {box:[17,14,23,13], shift:[10,-1], start:270, land:422},
  ];
  const pixelTimes=Array.from({length:18},(_,i)=>Math.round(94+31.4*i-.26*i*i));
  const pixelTiles=[];
  const pixelSize=2.35;
  for(let y=4.2;y<34.8;y+=pixelSize)for(let x=4.2;x<34.8;x+=pixelSize){
    const samples=[.06,.5,.94];
    if(!samples.some(u=>samples.some(v=>ctx.isPointInPath(logo,x+u*pixelSize,y+v*pixelSize)))) continue;
    pixelTiles.push({x,y,order:.74*x+.54*(35-y)+.84*Math.sin(7*x+3*y)});
  }
  pixelTiles.sort((a,b)=>a.order-b.order);
  const pixelGroups=pixelTimes.map(()=>[]);
  pixelTiles.forEach((tile,i)=>pixelGroups[Math.floor(i*pixelTimes.length/pixelTiles.length)].push(tile));

  function tapSequence(index) {
    const [mechanical,pixel]=variants;
    if(index===0){
      return mechanicalParts.map(({land},i)=>({at:land,gain:.46+i*.052,body:960+i*91,edge:4150+i*307,fall:.0038}))
        .concat({at:mechanical.contact,gain:.88,body:1010,edge:5280,fall:.0055},
                {at:mechanical.contact+14,gain:.25,body:1380,edge:5190,fall:.003});
    }
    if(index===1){
      const pitchedTap=(at,i,gain,fall)=>{
        const frequency=2**((i*.57)/12);
        return {at,gain,body:1170*frequency,edge:4120*frequency,fall};
      };
      return pixelTimes.map((at,i)=>pitchedTap(at,i,.269+(i%3)*.026+i*.003,.0028))
        .concat(pitchedTap(pixel.contact,pixelTimes.length,.72,.0041));
    }
    const keyShapes=[
      {body:740,edge:2830,up:.0102},
      {body:830,edge:3210,up:.0116},
      {body:680,edge:2630,up:.0123},
      {body:900,edge:3080,up:.0093}
    ];
    const betweenKeys=[
      [[],[15,29],[20],[],[13,27],[24]],
      [[12,25],[11,24],[19],[],[13,24],[16],[],[16,27],[]]
    ];
    const taps=[];
    for(const {at,count,phase,index} of bluePixelGroups){
      if(!count) continue;
      const shape=keyShapes[(index+phase*2)%keyShapes.length];
      const gain=.43+Math.min(count,18)*.012+(index%3===0?.05:0);
      taps.push({at,gain,...shape});
      const offsets=betweenKeys[phase][index]??[];
      offsets.forEach((delay,beat)=>{
        const lightGain=.31+((index+beat*2)%4)*.032;
        const shape=keyShapes[(index+beat+phase+1)%keyShapes.length];
        taps.push({at:at+delay,gain:gain*lightGain,...shape,ghost:true});
      });
    }
    return taps.concat({at:blueRelease,gain:.13,body:510,edge:1900,up:.015,enter:true});
  }

  // Simulate the separate keycap impact, plate resonance and key return.
  function terminalKey(age,tap,grain){
    if(age<0||age>=.033) return 0;
    const attack=smooth(span(age,0,tap.enter?.00085:.00038));
    const bottom=.49*Math.sin(2*Math.PI*tap.body*age)*Math.exp(-age/(tap.enter?.0047:.0036));
    const cap=.21*Math.sin(2*Math.PI*tap.edge*age)*Math.exp(-age/.00175);
    const contact=(tap.enter?.16:.34)*grain*Math.exp(-age/.0019);
    const lift=age-tap.up;
    const returnClick=smooth(span(lift,0,.00072))*Math.exp(-Math.max(0,lift)/.0022)*(.086*grain);
    return (attack*(bottom+cap+contact)+returnClick)*(1-smooth(span(age,.023,.033)));
  }

  function synthesize(index, sampleRate) {
    const data=new Float32Array(Math.round(variants[index].length*sampleRate));
    let seed=0x57a91+index*733, past=0, peak=0;
    const taps=tapSequence(index);
    const scan=index===2;
    const noise=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed>>>8)/0x800000-1;};
    function hit(x,n,body,edge,fall) {
      if(x<0||x>.066) return 0;
      const attack=Math.min(1,x/.00072);
      const tone=.31*Math.sin(2*Math.PI*body*x)*Math.exp(-x/.0085)
        +.22*Math.sin(2*Math.PI*edge*x)*Math.exp(-x/.0037);
      return attack*(tone+.49*n*Math.exp(-x/fall));
    }
    for(let i=0;i<data.length;i++){
      const t=i/sampleRate, n=noise(), high=(n-.82*past)/1.3;
      past=n;
      let value=0;
      if(scan){
        for(const tap of taps) value+=tap.gain*terminalKey(t-tap.at/1000,tap,high);
      } else {
        for(const tap of taps) value+=tap.gain*hit(t-tap.at/1000,high,tap.body,tap.edge,tap.fall);
      }
      value*=Math.min(1,(data.length-i-1)/(sampleRate*.010));
      data[i]=value;
      peak=Math.max(peak,Math.abs(value));
    }
    const maximum=index===2?.27:.66;
    for(let i=0;i<data.length;i++) data[i]*=maximum/peak;
    return data;
  }

  let lightField;

  function backgroundField(w,h){
    if(lightField?.width===w&&lightField.height===h) return lightField;
    const makeLayer=()=>{
      const layer=document.createElement('canvas');layer.width=w;layer.height=h;
      return layer.getContext('2d',{alpha:false});
    };
    const dim=makeLayer(),lit=makeLayer(), dimPixels=dim.createImageData(w,h),litPixels=lit.createImageData(w,h);
    const dark=dimPixels.data,bright=litPixels.data;
    const [cx,cy]=[w*.5,h*.51],rx=w*.66,ry=Math.min(w*.25,h*.48);
    const axis=(count,center,radius,falloff)=>Float32Array.from({length:count},(_,i)=>Math.exp(-falloff*((i-center)/radius)**2));
    const shadeX=axis(w,cx,rx,1.28),shadeY=axis(h,cy,ry,1.28);
    const lightX=axis(w,cx,rx,2.52),lightY=axis(h,cy,ry,2.52);
    let seed=0x57c290,offset=0;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++,offset+=4){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const grain=((seed>>>24)/255-.5)*1.65;
      const base=shadeX[x]*shadeY[y],add=lightX[x]*lightY[y];
      const r=22+7*base+grain,g=26+9*base+grain,b=32+12*base+grain;
      dark[offset]=r;dark[offset+1]=g;dark[offset+2]=b;dark[offset+3]=255;
      bright[offset]=r+18*add;bright[offset+1]=g+22*add;bright[offset+2]=b+29*add;bright[offset+3]=255;
    }
    dim.putImageData(dimPixels,0,0);lit.putImageData(litPixels,0,0);
    lightField={width:w,height:h,dim:dim.canvas,lit:lit.canvas};
    return lightField;
  }

  function softLight(x,y,rx,ry,angle,opacity){
    if(opacity<=0) return;
    ctx.save();ctx.translate(x,y);ctx.rotate(angle);ctx.scale(rx,ry);
    const haze=ctx.createRadialGradient(0,0,0,0,0,1);
    for(let step=0;step<=20;step++){
      const r=step/20;
      const alpha=opacity*Math.exp(-3.6*r*r)*(1-smooth(span(r,.72,1)));
      haze.addColorStop(r,'rgba(126,153,190,'+alpha+')');
    }
    ctx.fillStyle=haze;ctx.fillRect(-1,-1,2,2);ctx.restore();
  }

  function paintBackdrop(index,t) {
    const w=canvas.width,h=canvas.height,contact=index===2?blueRelease:variants[index].contact;
    const {dim,lit}=backgroundField(w,h);
    const start=[contact-145,pixelTimes[4],blueScanPhases[0].at][index];
    const spread=smooth(span(t,start,contact+430));
    ctx.drawImage(dim,0,0);
    if(spread>0){ctx.save();ctx.globalAlpha=spread;ctx.drawImage(lit,0,0);ctx.restore();}
    const age=t-contact;
    if(age>=0&&age<232){
      const level=smooth(span(age,0,26))*(1-smooth(span(age,26,232)));
      softLight(w*.5+8*markScale,h*.5-27-8*markScale,139,111,0,level*[.081,.068,0][index]);
    }
    if(index===0){
      const alpha=.038+.142*pulse(t,70,260,730);
      ctx.strokeStyle='rgba(131,161,208,'+alpha+')';ctx.lineWidth=1.3;
      const x=w/2-73,y=h/2-100,r=15;
      for(const sx of [-1,1]) for(const sy of [-1,1]){
        const xx=x+(sx===1?146:0), yy=y+(sy===1?146:0);
        ctx.beginPath();ctx.moveTo(xx-sx*r,yy);ctx.lineTo(xx,yy);ctx.lineTo(xx,yy-sy*r);ctx.stroke();
      }
    }else if(index===1){
      const alpha=.02+.102*pulse(t,36,330,741);
      ctx.fillStyle='rgba(128,157,206,'+alpha+')';
      for(let x=w/2-96;x<=w/2+96;x+=8)for(let y=h/2-114;y<=h/2+57;y+=8)ctx.fillRect(x,y,1.35,1.35);
    }
  }

  function paintClipped(path,x,y,w,h,ox,oy,alpha,color) {
    ctx.save();
    ctx.globalAlpha=clamp(alpha);
    ctx.translate(ox,oy);
    ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();
    ctx.fillStyle=color;ctx.fill(path);ctx.restore();
  }

  function paintArrow(t,from,to,dx,dy,angle=0) {
    if(t<from) return;
    const p=out(span(t,from,to));
    ctx.save();
    ctx.globalAlpha=span(t,from,from+(to-from)*.48);
    ctx.translate(30,10);ctx.translate(dx*(1-p),dy*(1-p));ctx.rotate(angle*(1-p));ctx.translate(-30,-10);
    ctx.fillStyle=blue;ctx.fill(arrow);
    const flash=pulse(t,to,to+30,to+128);
    if(flash>0){ctx.globalAlpha=.46*flash;ctx.fillStyle='#f5fbff';ctx.fill(arrowFacet);}
    ctx.restore();
  }

  function paintLatch(t,contact) {
    const p=span(t,contact,contact+175);
    if(t<contact||p>=1) return;
    ctx.save();
    ctx.globalAlpha=.72*(1-p)**2;
    ctx.strokeStyle=blue;ctx.lineWidth=.31;
    const spread=p*3.5;
    for(const angle of [-1.45,-.65,.05]){
      const x=30.5+Math.cos(angle)*(8+spread),y=10+Math.sin(angle)*(8+spread);
      ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+1.7*Math.cos(angle),y+1.7*Math.sin(angle));ctx.stroke();
    }
    ctx.restore();
  }

  function paintImpactRing(t,at,intensity=1) {
    const age=t-at;
    if(age<0||age>348) return;
    ctx.save();
    const loops=[{delay:0,duration:270,width:.34,alpha:.68},{delay:32,duration:310,width:.22,alpha:.31}];
    for(const {delay,duration,width,alpha} of loops){
      const local=age-delay;
      if(local<0||local>=duration) continue;
      const p=span(local,0,duration);
      const level=span(local,0,17)*(1-p)**1.65;
      ctx.globalAlpha=alpha*level*intensity;
      ctx.strokeStyle='#b7d7ff';ctx.lineWidth=width;
      ctx.beginPath();ctx.arc(30,10,6+out(p)*19.5,0,Math.PI*2);ctx.stroke();
    }
    ctx.restore();
  }

  function paintFlyingArrow(t,at) {
    const from=445;
    if(t<from) return;
    const elapsed=span(t,from,at);
    const x=-Math.min(118,canvas.width*.176/markScale)*(1-elapsed);
    if(elapsed<1){
      const active=span(t,from,from+32)*(1-span(t,at-28,at));
      const trail=ctx.createLinearGradient(4+x,10,26+x,10);
      trail.addColorStop(0,'rgba(132,181,255,0)');
      trail.addColorStop(1,'rgba(132,181,255,'+(.74*active)+')');
      ctx.save();ctx.strokeStyle=trail;ctx.lineWidth=.34;
      for(const [y,length] of [[7.7,14],[10,22],[12.3,11]]){
        ctx.beginPath();ctx.moveTo(26+x-length,y);ctx.lineTo(26+x,y);ctx.stroke();
      }
      ctx.restore();
    }
    ctx.save();
    ctx.globalAlpha=span(t,from,from+24);
    ctx.translate(x,0);
    ctx.fillStyle=blue;ctx.fill(arrow);
    const flash=pulse(t,at,at+23,at+126);
    if(flash>0){ctx.globalAlpha=.64*flash;ctx.fillStyle='#f5fbff';ctx.fill(arrowFacet);}
    ctx.restore();
  }

  function paintPixels(t) {
    if(t>=pixelTimes.at(-1)+44){ctx.fillStyle=ink;ctx.fill(logo);return;}
    ctx.save();ctx.clip(logo);
    pixelGroups.forEach((tiles,i)=>{
      const age=t-pixelTimes[i];
      if(age<0) return;
      const heat=1-span(age,8,46);
      ctx.fillStyle=heat>0?'rgb('+Math.round(225-74*heat)+','
        +Math.round(229-24*heat)+','+Math.round(237+18*heat)+')':ink;
      for(const {x,y} of tiles) ctx.fillRect(x,y,pixelSize+.04,pixelSize+.04);
    });
    ctx.restore();
  }

  function paintTitle(context,x,y,color){
    context.textAlign='center';context.textBaseline='middle';
    context.fillStyle=color;context.font='650 36px "Segoe UI", sans-serif';
    context.fillText('Game Sparker',x,y);
  }

  const blueBrand=document.createElement('canvas');
  blueBrand.width=320;blueBrand.height=198;
  const brandInk=blueBrand.getContext('2d',{willReadFrequently:true});
  const brandCenter=blueBrand.width/2, brandMiddle=blueBrand.height/2;

  brandInk.save();
  brandInk.translate(brandCenter,brandMiddle+blueScanPhases[0].y);
  brandInk.scale(markScale,markScale);brandInk.translate(-22,-18);
  brandInk.fillStyle=ink;brandInk.fill(logo);
  brandInk.fillStyle=blue;brandInk.fill(arrow);
  brandInk.restore();
  paintTitle(brandInk,brandCenter,brandMiddle+48,'#dcdde0');

  // Rasterize the mark and title to cells, preserving the exact shape as each group settles.
  const bluePhasedGroups=blueScanPhases.map(({at,interval,groups},phase)=>Array.from({length:groups},(_,index)=>({
    phase,index,at:at+index*interval,
    mask:new Path2D(),blocks:[new Path2D(),new Path2D()],edge:new Path2D(),count:0,x:0,y:0
  })));
  const bluePixelGroups=bluePhasedGroups.flat();
  const brandPixels=brandInk.getImageData(0,0,blueBrand.width,blueBrand.height).data;
  const blueCellSize=6;
  for(let y=0;y<blueBrand.height;y+=blueCellSize){
    for(let x=0;x<blueBrand.width;x+=blueCellSize){
      let total=0;
      for(let dy=0;dy<blueCellSize&&y+dy<blueBrand.height;dy++){
        for(let dx=0;dx<blueCellSize&&x+dx<blueBrand.width;dx++){
          total+=brandPixels[4*((y+dy)*blueBrand.width+x+dx)+3];
        }
      }
      if(!total) continue;
      const half=blueCellSize/2;
      const phase=y+half<brandMiddle+24?0:1;
      const scan=blueScanPhases[phase];
      const projection=x+half-brandCenter+scan.slope*(y+half-brandMiddle-scan.y);
      const index=Math.max(0,Math.min(scan.groups-1,Math.floor((projection-scan.first)/scan.step)));
      const group=bluePhasedGroups[phase][index];
      group.mask.rect(x,y,blueCellSize,blueCellSize);
      if(total<255*blueCellSize**2*.12) continue;
      const bright=(x/blueCellSize+2*y/blueCellSize)%4===0;
      group.blocks[bright?1:0].rect(x+.43,y+.43,blueCellSize-.86,blueCellSize-.86);
      if(bright) group.edge.rect(x+.8,y+.8,blueCellSize-1.6,.8);
      group.count++;
      group.x+=x+half;
      group.y+=y+half;
    }
  }
  const blueLastPixel=bluePixelGroups.filter(group=>group.count>0).at(-1).at;
  const blueRelease=blueLastPixel+94;

  function paintBluePixels(cx,cy,t){
    const left=cx-brandCenter,top=cy-brandMiddle;
    if(t>=blueLastPixel+101){
      ctx.drawImage(blueBrand,left,top);
      return;
    }
    ctx.save();
    ctx.translate(left,top);
    for(const {at,mask,blocks,edge,count} of bluePixelGroups){
      const age=t-at;
      if(age<0) continue;
      const settle=smooth(span(age,33,100));
      if(settle>0){
        ctx.save();ctx.clip(mask);ctx.globalAlpha=settle;ctx.drawImage(blueBrand,0,0);ctx.restore();
      }
      if(settle<1&&count){
        const light=smooth(span(age,-6,11))*(1-settle);
        ctx.globalAlpha=light*.89;ctx.fillStyle='#86c7ff';ctx.fill(blocks[0]);
        ctx.globalAlpha=light;ctx.fillStyle='#d2edff';ctx.fill(blocks[1]);
        ctx.globalAlpha=light*(1-smooth(span(age,12,40)));
        ctx.fillStyle='#f2fbff';ctx.fill(edge);
        ctx.globalAlpha=1;
      }
    }
    ctx.restore();
  }

  function paintBlueScene(t){
    const cx=canvas.width*.5,cy=canvas.height*.5;
    // The moving light comes from the cells under the scan, so it stays on the artwork.
    for(const {at,phase,count,x,y} of bluePixelGroups){
      const age=t-at;
      if(!count||age<0||age>84) continue;
      const level=smooth(span(age,-6,16))*(1-smooth(span(age,24,84)));
      const px=cx-brandCenter+x/count,py=cy-brandMiddle+y/count;
      softLight(px,py,phase===0?49:52,phase===0?31:24,-.53,level*.21);
      ctx.save();
      ctx.translate(px+3+span(age,0,70)*6,py);
      ctx.transform(1,0,-blueScanPhases[phase].slope,1,0,0);
      ctx.scale(10,phase===0?26:20);
      const sheen=ctx.createRadialGradient(0,0,0,0,0,1);
      sheen.addColorStop(0,'rgba(158,219,255,.32)');
      sheen.addColorStop(.34,'rgba(114,187,251,.17)');
      sheen.addColorStop(.72,'rgba(82,162,255,.045)');
      sheen.addColorStop(1,'rgba(82,162,255,0)');
      ctx.globalAlpha=level;
      ctx.fillStyle=sheen;ctx.fillRect(-1,-1,2,2);ctx.restore();
    }
    const release=smooth(span(t,blueRelease-20,blueRelease+32))*(1-smooth(span(t,blueRelease+32,blueRelease+205)));
    softLight(cx,cy+13,Math.min(canvas.width*.34,460),118,0,release*.065);
    paintBluePixels(cx,cy,t);
  }

  function paintMark(index,t) {
    const at=variants[index].contact;
    ctx.save();
    ctx.translate(canvas.width*.5,canvas.height*.5-27);
    ctx.scale(markScale,markScale);
    ctx.translate(-22,-18);
    if(index===0){
      paintImpactRing(t,at);
      ctx.save();
      const hit=t>=at ? (1-span(t,at,at+154))*Math.sin(Math.PI*span(t,at,at+110))*.65 : 0;
      ctx.translate(0,hit);
      if(t>=mechanicalParts.at(-1).land){ctx.fillStyle=ink;ctx.fill(logo);}
      else for(const part of mechanicalParts){
        const p=out(span(t,part.start,part.land));
        paintClipped(logo,...part.box,part.shift[0]*(1-p),part.shift[1]*(1-p),p,ink);
      }
      ctx.restore();
      paintFlyingArrow(t,at);
      paintLatch(t,at);
    }else if(index===1){
      paintImpactRing(t,at,.68);
      paintPixels(t);
      paintArrow(t,at-124,at,6,-8);
      const strength=pulse(t,at,at+35,at+170);
      if(strength){ctx.fillStyle='rgba(137,185,255,'+(.66*strength)+')';
        [[35,3],[39,11],[32,17],[24,2]].forEach(([x,y])=>ctx.fillRect(x,y,.8,.8));}
    }
    ctx.restore();
  }

  function draw(index,t) {
    paintBackdrop(index,t);
    if(index===2) paintBlueScene(t);
    else{
      paintMark(index,t);
      const text=out(span(t,variants[index].contact+80,variants[index].contact+344));
      if(text>0){
        ctx.save();ctx.globalAlpha=text;
        paintTitle(ctx,canvas.width*.5,canvas.height*.5+48+10*(1-text),'#dcdde0');
        ctx.restore();
      }
    }
  }

  let time = 0;
  function resize() {
    const { clientWidth, clientHeight } = canvas.parentElement;
    if (!clientWidth || !clientHeight) return;
    if (canvas.width === clientWidth && canvas.height === clientHeight) return;
    canvas.width = clientWidth;
    canvas.height = clientHeight;
    draw(variant, time);
  }

  new ResizeObserver(resize).observe(canvas.parentElement);
  resize();
  canvas.hidden = false;

  whenLoaded(() => requestAnimationFrame(() => {
    let audio, source;
    let start = performance.now();
    let done = false;
    const duration = variants[variant].duration;
    const play = (synchronize) => {
      if (done || source || audio?.state !== 'running') return;
      const samples = synthesize(variant, audio.sampleRate);
      const buffer = audio.createBuffer(1, samples.length, audio.sampleRate);
      const offset = synchronize ? 0 : Math.max(0, (performance.now() - start) / 1000);
      if (offset >= buffer.duration) return;
      buffer.copyToChannel(samples, 0);
      source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(audio.destination);
      const delay = synchronize ? .025 : 0;
      if (synchronize) start = performance.now() + delay * 1000;
      source.start(audio.currentTime + delay, offset);
    };
    const input = new AbortController();
    function unlock() {
      if (source || done) return;
      try {
        audio ??= new AudioContext();
        void audio.resume().then(() => play(false)).catch(() => {});
      } catch { /* Keep the visual opening available without an audio device. */ }
    }
    try {
      audio = new AudioContext();
      if (audio.state === 'running') play(true);
      else if (location.protocol === 'file:' || navigator.userActivation?.hasBeenActive) unlock();
    } catch {
      // Keep startup moving if the sound device is unavailable.
    }
    window.addEventListener('pointerup', unlock, { signal: input.signal });
    window.addEventListener('keydown', unlock, { signal: input.signal });

    function frame(now) {
      time = Math.min(duration, Math.max(0, now - start));
      draw(variant, time);
      if (time < duration) requestAnimationFrame(frame);
      else {
        done = true;
        input.abort();
        if (audio) void audio.close().catch(() => {});
        finish();
      }
    }
    requestAnimationFrame(frame);
  }));
})();
