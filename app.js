'use strict';
const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;if(cls)e.className=cls;return e};
const store={get(k,d){try{return JSON.parse(localStorage.getItem(k))??d}catch{return d}},set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch{}}};
const status=t=>$('status').textContent=t||'';
const COLORS={novice:'#35c46a',easy:'#35c46a',intermediate:'#3b8cff',advanced:'#111111',expert:'#e5483f',freeride:'#f2a900'};
const LABEL={novice:'Green',easy:'Green',intermediate:'Blue',advanced:'Black',expert:'Double black',freeride:'Freeride'};
let level='All',tracked=store.get('skiTracked',[]), runs=[], lifts=[], resort='', selected=null, map=null, mapReady=false, pending=[];

async function getJSON(url,opts={},ms=30000){
  let timer;
  const slow=new Promise((_,no)=>timer=setTimeout(()=>no(new Error('timed out')),ms));
  const go=(async()=>{const r=await fetch(url,opts);if(!r.ok)throw new Error('HTTP '+r.status);return r.json()})();
  try{return await Promise.race([go,slow])}finally{clearTimeout(timer)}
}
function meters(a,b){const R=6371000,p=Math.PI/180,dLa=(b[1]-a[1])*p,dLo=(b[0]-a[0])*p;
  const h=Math.sin(dLa/2)**2+Math.cos(a[1]*p)*Math.cos(b[1]*p)*Math.sin(dLo/2)**2;return 2*R*Math.asin(Math.sqrt(h))}
const miles=m=>(m/1609.34).toFixed(2)+' mi';
const feet=m=>Math.round(m*3.28084).toLocaleString()+' ft';
const lineData=list=>({type:'FeatureCollection',features:list.flatMap(r=>r.lines.map(c=>({type:'Feature',properties:{name:r.name,color:r.color,id:r.id},geometry:{type:'LineString',coordinates:c}})))});

/* ---------- map ---------- */
function initMap(){
  if(!window.maplibregl){status('Map library did not load. Check your connection.');return}
  try{
    map=new maplibregl.Map({container:'map',center:[-119.03,37.64],zoom:12,pitch:65,maxPitch:80,attributionControl:false,style:{version:8,
      sources:{
        sat:{type:'raster',tileSize:256,maxzoom:18,tiles:['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],attribution:'Imagery © Esri, Maxar · Trails © OpenStreetMap'},
        dem:{type:'raster-dem',tileSize:256,maxzoom:14,encoding:'terrarium',tiles:['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png']}},
      layers:[{id:'sat',type:'raster',source:'sat'}],terrain:{source:'dem',exaggeration:1.3}}});
  }catch(e){map=null;status('3D map needs WebGL, which is off or unsupported here.');return}
  
  map.addControl(new maplibregl.AttributionControl({compact:true}),'bottom-left');
  map.on('load',()=>{
    const empty={type:'FeatureCollection',features:[]};
    for(const id of ['lifts','runs','sel','me'])map.addSource(id,{type:'geojson',data:empty});
    const round={'line-cap':'round','line-join':'round'};
    map.addLayer({id:'lifts',type:'line',source:'lifts',paint:{'line-color':'#ffd84d','line-width':1.5,'line-dasharray':[2,2]}});
    map.addLayer({id:'casing',type:'line',source:'runs',layout:round,paint:{'line-color':'#fff','line-width':5}});
    map.addLayer({id:'runs',type:'line',source:'runs',layout:round,paint:{'line-color':['get','color'],'line-width':3}});
    map.addLayer({id:'selglow',type:'line',source:'sel',layout:round,paint:{'line-color':'#ff3df2','line-width':11,'line-opacity':.8}});
    map.addLayer({id:'sel',type:'line',source:'sel',layout:round,paint:{'line-color':['get','color'],'line-width':5}});
    map.addLayer({id:'me',type:'circle',source:'me',paint:{'circle-radius':9,'circle-color':'#1e90ff','circle-stroke-color':'#fff','circle-stroke-width':3}});
    map.on('click','runs',e=>{const r=runs.find(x=>x.id===e.features[0].properties.id);if(r)track(r)});
    mapReady=true;pending.splice(0).forEach(f=>f());
  });
}
const onMap=f=>{if(!map)return;mapReady?f():pending.push(f)};
function fit(lines){onMap(()=>{const b=new maplibregl.LngLatBounds();lines.flat().forEach(p=>b.extend(p));if(!b.isEmpty())map.fitBounds(b,{padding:{top:90,left:40,right:80,bottom:Math.min($('sheet').offsetHeight+70,innerHeight-220)},pitch:$('tilt').classList.contains('on')?55:0,maxZoom:15.5,duration:900})})}

/* ---------- search ---------- */
let seq=0,typing;
const place=p=>{const l=p?.[0]?.localized?.en||{};return [l.locality,l.region,l.country].filter(Boolean).join(', ')};
async function findSki(q){
  const j=await getJSON('https://api.openskimap.org/search?query='+encodeURIComponent(q),{},10000);
  const f=(Array.isArray(j)?j:j.features||[]).filter(x=>x.properties.name);
  const areas=f.filter(x=>x.properties.type==='skiArea'&&(x.properties.activities||[]).includes('downhill'))
    .map(x=>({name:x.properties.name,sub:place(x.properties.places),tag:'Resort',go:()=>loadRuns(x.properties.name,x.geometry)}));
  const seen=new Set();
  const found=f.filter(x=>x.properties.type==='run'&&(x.properties.uses||[]).includes('downhill')&&x.geometry.type==='LineString').map(x=>{
    const p=x.properties,area=p.skiAreas?.[0],where=area?.properties?.name||place(p.places);
    const way=(p.sources?.[0]?.id||'').split('/')[1]||p.id;
    const r={id:'w'+way,name:p.name,resort:where,diff:p.difficulty,color:COLORS[p.difficulty]||'#8a8f98',lines:[x.geometry.coordinates.map(c=>[c[0],c[1]])]};
    return {name:p.name,sub:where,tag:LABEL[p.difficulty]||'Run',key:p.name+where,go:()=>{track(r);if(area)loadRuns(where,area.geometry,r)}};
  }).filter(x=>!seen.has(x.key)&&seen.add(x.key));
  return [...areas.slice(0,5),...found.slice(0,5)];
}
async function findPlace(q){
  const j=await getJSON('https://geocoding-api.open-meteo.com/v1/search?count=6&name='+encodeURIComponent(q),{},10000);
  return (j.results||[]).map(p=>({name:p.name,sub:[p.admin1,p.country].filter(Boolean).join(', '),tag:'Place',go:()=>loadRuns(p.name,{type:'Point',coordinates:[p.longitude,p.latitude]})}));
}
async function suggest(q){
  const mine=++seq;status('Searching…');
  let list=[],err=null;
  for(const find of [findSki,findPlace]){try{list=await find(q);err=null}catch(e){err=e}if(mine!==seq)return;if(list.length)break}
  if(err&&!list.length){$('places').textContent='';
    status(location.protocol==='https:'?'Search failed ('+err.message+'). Try again.':'Search is blocked in this preview. Open the app from its web link.');return}
  status(list.length?'':'Nothing found. Check the spelling.');
  $('places').replaceChildren(...list.map(f=>{const b=el('button',null,'row'),n=el('span',null,'n');b.type='button';
    n.append(el('div',f.name),el('div',f.sub,'mute'));b.append(n,el('span',f.tag,'mute'));
    b.onclick=()=>{seq++;$('q').value=f.name;$('q').blur();$('places').textContent='';status('');f.go()};return b}));
}
$('q').oninput=()=>{clearTimeout(typing);const q=$('q').value.trim();
  if(q.length<3){seq++;$('places').textContent='';status('');return}
  typing=setTimeout(()=>suggest(q),350)};
$('search').onsubmit=e=>{e.preventDefault();clearTimeout(typing);const q=$('q').value.trim();if(q)suggest(q)};
function inside(p,ring){let k=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const a=ring[i],b=ring[j];
  if((a[1]>p[1])!==(b[1]>p[1])&&p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])k=!k}return k}
let loadSeq=0;
/* resorts seen before are kept on the phone for 30 days, so the shared trail servers are rarely asked */
function cached(key,geo,picked){const all=store.get('skiResorts',[]),hit=all.find(x=>x.key===key);
  if(hit||geo.type!=='Point'||!picked)return hit;
  return all.find(x=>x.runs.some(r=>r.lines.some(l=>l.some(p=>meters(p,geo.coordinates)<2500))))}
/* each server is asked once; one that fails is left alone for 5 minutes */
async function askTrails(query){
  for(const host of ['https://overpass-api.de','https://overpass.private.coffee']){
    const rest=store.get('skiRest',{});if(rest[host]>Date.now())continue;
    try{const r=await getJSON(host+'/api/interpreter',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'data='+encodeURIComponent(query)},30000);
      if(Array.isArray(r.elements)&&!(r.remark&&!r.elements.length))return r}catch{}
    store.set('skiRest',{...store.get('skiRest',{}),[host]:Date.now()+3e5});
  }
  return null}
async function loadRuns(name,geo,picked){
  const mine=++loadSeq;resort=name;status('Loading runs at '+name+'…');
  const rings=geo.type==='Polygon'?[geo.coordinates[0]]:geo.type==='MultiPolygon'?geo.coordinates.map(p=>p[0]):[];
  let at;
  if(rings.length){const p=rings.flat(),x=p.map(c=>c[0]),y=p.map(c=>c[1]);at=`(${Math.min(...y)},${Math.min(...x)},${Math.max(...y)},${Math.max(...x)})`}
  else at=`(around:5000,${geo.coordinates[1]},${geo.coordinates[0]})`;
  const saved=cached(at,geo,picked);
  if(saved&&Date.now()-saved.at<30*864e5){showRuns(saved,picked);return}
  const query=`[out:json][timeout:25];(way["piste:type"="downhill"]${at};way["aerialway"~"^(chair_lift|gondola|cable_car|mixed_lift|drag_lift|t-bar|platter|magic_carpet)$"]${at};);out geom;`;
  const j=await askTrails(query);
  if(mine!==loadSeq)return;
  if(!j){if(saved)showRuns(saved,picked);else status('The trail servers are busy. Try again in 5 minutes.');return}
  if(rings.length)j.elements=j.elements.filter(w=>w.geometry&&w.geometry.some(p=>rings.some(r=>inside([p.lon,p.lat],r))));
  const lined=new Set(j.elements.filter(w=>w.tags?.area!=='yes').map(w=>w.tags?.name));
  j.elements=j.elements.filter(w=>w.tags?.area!=='yes'||(w.tags.name&&!lined.has(w.tags.name)));
  const groups=new Map(),lines=[];
  for(const w of j.elements){
    if(!w.geometry)continue;const c=w.geometry.map(p=>[+p.lon.toFixed(5),+p.lat.toFixed(5)]),t=w.tags||{};
    if(t.aerialway){lines.push({id:'l'+w.id,name:t.name||'Unnamed lift',lift:true,color:'#ffd84d',lines:[c]});continue}
    const nm=t.name||t['piste:name']||(t['piste:ref']||t.ref?'Run '+(t['piste:ref']||t.ref):'');
    const d=t['piste:difficulty'],key=nm?nm+'|'+d:'w'+w.id;
    if(!groups.has(key))groups.set(key,{id:'w'+w.id,name:nm||'Unnamed run',resort:name,diff:d,color:COLORS[d]||'#8a8f98',lines:[]});
    groups.get(key).lines.push(c);
  }
  const found={key:at,at:Date.now(),name,runs:[...groups.values()].sort((a,b)=>a.name.localeCompare(b.name)),lifts:lines};
  if(found.runs.length)store.set('skiResorts',[found,...store.get('skiResorts',[]).filter(x=>x.key!==at)].slice(0,6));
  showRuns(found,picked);
}
function showRuns(found,picked){
  runs=found.runs;lifts=found.lifts;resort=found.name;
  onMap(()=>{map.getSource('runs').setData(lineData(runs));map.getSource('lifts').setData(lineData(lifts))});
  if(!runs.length){status('No mapped downhill runs there. Try another result.');$('runsBox').hidden=true;$('hint').hidden=false;return}
  status('');$('places').textContent='';$('hint').hidden=true;level='All';if(!picked){showTab('runs');setSheet('')}$('runsBox').hidden=false;$('filter').value='';renderRuns();if(!picked)fit(runs.flatMap(r=>r.lines));
}
function runRow(r,onclick){const b=el('button',null,'row'),d=el('span',null,'dot');d.style.background=r.color;
  b.append(d,el('span',r.name,'n'),el('span',LABEL[r.diff]||'Unrated','mute'));b.onclick=onclick;return b}
function renderRuns(){const f=$('filter').value.toLowerCase(),list=runs.filter(r=>r.name.toLowerCase().includes(f)&&(level==='All'||LABEL[r.diff]===level));
  $('chips').replaceChildren(...['All','Green','Blue','Black','Double black'].map(x=>{const c=el('button',x,x===level?'on':'');c.onclick=()=>{level=x;renderRuns()};return c}));
  $('runs').replaceChildren(...list.slice(0,40).map(r=>runRow(r,()=>track(r))));
  if(list.length>40)$('runs').append(el('div',`${list.length-40} more. Type to narrow.`,'mute'));
  if(!list.length)$('runs').append(el('div','No run by that name.','mute'))}
$('filter').oninput=renderRuns;
$('filter').onfocus=()=>setSheet('s-full');

/* ---------- tracking + weather ---------- */
function showTab(t){for(const [n,tab,btn] of [['runs','runsTab','tRuns'],['saved','savedTab','tSaved'],['live','liveTab','tLive']]){$(tab).hidden=n!==t;$(btn).classList.toggle('on',n===t)}$('body').scrollTop=0}
function setSheet(c){document.body.className=c}
for(const [btn,t] of [['tRuns','runs'],['tSaved','saved'],['tLive','live']])$(btn).onclick=()=>{showTab(t);if(document.body.className==='s-min')setSheet('')};
$('grab').onclick=()=>setSheet({'':'s-full','s-full':'s-min','s-min':''}[document.body.className]);
function track(r){
  let t=tracked.find(x=>x.id===r.id||(x.name===r.name&&x.resort===r.resort&&x.name!=='Unnamed run'&&x.diff===r.diff));
  if(!t){t={...r,history:[]};tracked.push(t)}
  showTab('saved');setSheet('');select(t);
}
const save=()=>store.set('skiTracked',tracked);
function renderTracked(){
  $('tracked').replaceChildren(...tracked.map(t=>{const b=runRow(t,()=>select(t));const h=t.history.at(-1);
    b.lastChild.textContent=h?`${h.temp}°F · ${h.wind} mph`:t.resort;if(selected===t)b.classList.add('on');return b}));
  if(!tracked.length)$('tracked').append(el('div','None yet. Search a resort, then tap a run.','mute'));
}
function sky(c){return c===0?'Clear':c<=2?'Partly cloudy':c===3?'Overcast':c<=48?'Fog':c<=67?'Rain':c<=77?'Snow':c<=82?'Rain showers':c<=86?'Snow showers':'Thunderstorm'}
async function ensureElevation(t){
  if(t.top)return;
  const pts=t.lines.flat(),step=Math.max(1,Math.ceil(pts.length/98)),s=pts.filter((_,i)=>i%step===0);s.push(pts.at(-1));
  const j=await getJSON(`https://api.open-meteo.com/v1/elevation?latitude=${s.map(p=>p[1].toFixed(5))}&longitude=${s.map(p=>p[0].toFixed(5))}`);
  const hi=j.elevation.indexOf(Math.max(...j.elevation)),lo=j.elevation.indexOf(Math.min(...j.elevation));
  t.top={p:s[hi],e:j.elevation[hi]};t.base={p:s[lo],e:j.elevation[lo]};
  t.length=t.lines.reduce((sum,l)=>sum+l.slice(1).reduce((a,p,i)=>a+meters(l[i],p),0),0);
}
async function fetchWeather(t){
  await ensureElevation(t);
  const one=x=>getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${x.p[1]}&longitude=${x.p[0]}&elevation=${x.e}`+
    '&current=temperature_2m,apparent_temperature,wind_speed_10m,wind_gusts_10m,weather_code'+
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,snowfall_sum,wind_gusts_10m_max'+
    '&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timezone=auto&forecast_days=7');
  const [top,base]=await Promise.all([one(t.top),one(t.base)]);
  t.wx={top,base,at:Date.now()};
  const c=top.current,last=t.history.at(-1);
  if(!last||Date.now()-last.at>36e5)t.history.push({at:Date.now(),temp:Math.round(c.temperature_2m),wind:Math.round(c.wind_speed_10m),sky:sky(c.weather_code),snow:top.daily.snowfall_sum[0]});
  t.history=t.history.slice(-100);save();
}
async function select(t){
  selected=t;renderTracked();renderDetail();save();
  onMap(()=>map.getSource('sel').setData(lineData([t])));fit(t.lines);
  try{await fetchWeather(t)}catch(err){if(selected===t)status('Weather failed ('+err.message+'). Showing the last saved report.')}
  renderTracked();if(selected===t)renderDetail();
}
function table(head,rows){const t=el('table');[head,...rows].forEach((r,i)=>{const tr=el('tr');r.forEach(v=>tr.append(el(i?'td':'th',v)));t.append(tr)});return t}
function renderDetail(){
  const t=selected,box=$('detail');box.replaceChildren();if(!t)return;
  box.append(el('h2',t.name+' · '+t.resort));
  if(!t.wx){box.append(el('div',t.history.length?'Updating…':'Loading weather…','mute'))}
  else{
    box.append(el('div',`Length ${miles(t.length)} · Vertical ${feet(t.top.e-t.base.e)}`,'mute'));
    for(const [label,w,e] of [['Top',t.wx.top,t.top.e],['Bottom',t.wx.base,t.base.e]]){const c=w.current,card=el('div',null,'card');
      card.append(el('b',`${label} (${feet(e)}): ${Math.round(c.temperature_2m)}°F, ${sky(c.weather_code)}`),
        el('div',`Feels ${Math.round(c.apparent_temperature)}°F · Wind ${Math.round(c.wind_speed_10m)} mph, gusts ${Math.round(c.wind_gusts_10m)}`,'mute'));box.append(card)}
    const d=t.wx.top.daily;box.append(el('h2','7 days at the top'),table(['Day','Hi/Lo °F','New snow','Gusts','Sky'],
      d.time.map((day,i)=>[new Date(day+'T12:00').toLocaleDateString([], {weekday:'short',day:'numeric'}),`${Math.round(d.temperature_2m_max[i])}/${Math.round(d.temperature_2m_min[i])}`,d.snowfall_sum[i].toFixed(1)+'″',String(Math.round(d.wind_gusts_10m_max[i])),sky(d.weather_code[i])])));
  }
  if(t.history.length)box.append(el('h2','Your report log'),table(['When','Temp','Wind','Sky'],
    t.history.slice(-10).reverse().map(h=>[new Date(h.at).toLocaleString([], {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}),h.temp+'°F',h.wind+' mph',h.sky])));
  const rm=el('button','Stop tracking');rm.style.marginTop='10px';
  rm.onclick=()=>{tracked=tracked.filter(x=>x!==t);selected=null;save();renderTracked();renderDetail();onMap(()=>map.getSource('sel').setData(lineData([])))};
  box.append(rm);
}
async function refreshAll(){for(const t of tracked){try{await fetchWeather(t)}catch{}}renderTracked();renderDetail()}
setInterval(refreshAll,15*60*1000);

/* ---------- live: which run am I on ---------- */
let watch=null,follow=false,me=null,lock=null,live=null,askedAt=null;
const dayKey=()=>new Date().toLocaleDateString('en-CA');
let log=store.get('skiLog',[]);
const hud=t=>{$('hud').style.display=t?'block':'none';$('hud').textContent=t||''};
const say=(state,name,info='')=>{$('lvState').textContent=state;$('lvName').textContent=name;$('lvInfo').textContent=info};
function bearing(a,b){return(Math.atan2((b[0]-a[0])*Math.cos(a[1]*Math.PI/180),b[1]-a[1])*180/Math.PI+360)%360}
const turn=(a,b)=>Math.abs((a-b+540)%360-180);
function segDist(p,a,b){const k=Math.cos(p[1]*Math.PI/180),ax=(a[0]-p[0])*k,ay=a[1]-p[1],dx=(b[0]-a[0])*k,dy=b[1]-a[1];
  const u=Math.max(0,Math.min(1,-(ax*dx+ay*dy)/(dx*dx+dy*dy||1)));return[Math.hypot(ax+u*dx,ay+u*dy)*111320,u]}
/* closest point of one run or lift, with a penalty for travelling the wrong way along it */
function measure(r,p,dir){let best=null;
  for(const l of r.lines)for(let i=1;i<l.length;i++){const [d,u]=segDist(p,l[i-1],l[i]);
    let cost=d;if(dir!=null){const t=turn(dir,bearing(l[i-1],l[i]));if(t>110)cost+=40;else if(t>75)cost+=r.lift?25:6}
    if(!best||cost<best.cost)best={r,d,cost,l,i,u}}
  return best}
function left(m){let d=meters(m.l[m.i-1],m.l[m.i])*(1-m.u);for(let i=m.i+1;i<m.l.length;i++)d+=meters(m.l[i-1],m.l[i]);return d}
function locate(fix){
  const S=live;S.fixes.push(fix);S.fixes=S.fixes.filter(f=>fix.t-f.t<30000);
  const past=[...S.fixes].reverse().find(f=>meters(f.p,fix.p)>Math.max(10,fix.acc/2));
  const gap=past?(fix.t-past.t)/1000:0;
  const speed=fix.speed??(gap>0?meters(past.p,fix.p)/gap:0);
  const dir=speed>1?(past?bearing(past.p,fix.p):fix.head):null;
  const withAlt=S.fixes.filter(f=>f.alt!=null),climb=withAlt.length>4?withAlt.at(-1).alt-withAlt[0].alt:0;
  S.top=Math.max(S.top,fix.acc<30&&speed<45?speed:0);
  const range=30+Math.min(fix.acc,50),hits=[];
  for(const r of [...runs,...lifts]){const m=measure(r,fix.p,dir);if(!m||m.d>range*3)continue;
    if(r.lift){if(climb<-8)m.cost+=60;if(speed>8)m.cost+=60;if(speed<=1&&S.now?.r!==r)m.cost+=15}else if(climb>8)m.cost+=60;
    /* average over recent fixes so one bad reading does not flip the answer */
    const old=S.avg.get(r.id);m.avg=old==null?m.cost:old*.6+m.cost*.4;hits.push(m)}
  S.avg=new Map(hits.map(m=>[m.r.id,m.avg]));
  hits.sort((a,b)=>a.avg-b.avg);
  let pick=hits[0]&&hits[0].d<range&&hits[0].avg<range+15?hits[0]:null;
  const held=S.now&&hits.find(m=>m.r===S.now.r);
  if(pick&&held&&pick!==held&&held.d<range&&pick.avg>held.avg-8)pick=held;
  const rival=pick&&hits.find(m=>m!==pick&&m.r.name!==pick.r.name&&m.avg-pick.avg<8&&m.d<range);
  if(pick&&S.now?.r===pick.r)S.count++;else S.count=1;
  S.now=pick;
  /* log a run once it has held for a few fixes while moving */
  if(pick&&!pick.r.lift&&S.count>=4&&speed>1&&pick.r.id!==S.logged){S.logged=pick.r.id;
    log.push({day:dayKey(),at:Date.now(),name:pick.r.name,color:pick.r.color,diff:pick.r.diff});log=log.slice(-300);store.set('skiLog',log);renderLog()}
  if(pick?.r.lift&&S.count>=4)S.logged=null;
  return {pick,rival,speed,near:hits[0]};
}
function renderLog(){const today=log.filter(x=>x.day===dayKey()).reverse();
  $('lvLog').replaceChildren(...today.map(x=>{const b=runRow(x,null);b.lastChild.textContent=new Date(x.at).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'});return b}));
  if(!today.length)$('lvLog').append(el('div','Runs show up here as you ski them.','mute'))}
function onFix(pos){
  const c=pos.coords;me=[c.longitude,c.latitude];
  onMap(()=>map.getSource('me').setData({type:'Feature',properties:{},geometry:{type:'Point',coordinates:me}}));
  if(map&&(follow||live.first))map.easeTo({center:me,zoom:Math.max(map.getZoom(),14.5),offset:[0,-$('sheet').offsetHeight/2+30]});live.first=false;
  /* load whatever resort you are standing at */
  const close=runs.some(r=>r.lines.some(l=>l.some(p=>meters(p,me)<2000)));
  if(!close&&(!askedAt||meters(askedAt.p,me)>2000||(!runs.length&&Date.now()-askedAt.t>310000))){askedAt={p:me,t:Date.now()};loadRuns('Near you',{type:'Point',coordinates:me.map(v=>+v.toFixed(2))},true)}
  const {pick,rival,speed,near}=locate({p:me,t:pos.timestamp||Date.now(),acc:c.accuracy,alt:c.altitude,speed:c.speed,head:c.heading});
  const bits=[`${(speed*2.23694).toFixed(0)} mph (${speed.toFixed(1)} m/s)`];
  if(live.top>1)bits.push(`top ${(live.top*2.23694).toFixed(0)} mph`);
  if(c.altitude!=null)bits.push(feet(c.altitude));
  bits.push('GPS ±'+feet(c.accuracy));
  let state,name;
  if(c.accuracy>100){state='Weak GPS signal';name='Waiting for a better fix'}
  else if(pick){state=pick.r.lift?'On a lift':rival?`Probably on (or ${rival.r.name})`:'You are on';name=pick.r.name;
    if(!pick.r.lift){state+=' · '+(LABEL[pick.r.diff]||'Unrated');if(pick.r.lines.length===1)bits.unshift(miles(left(pick))+' left')}}
  else if(near){state='Off the mapped runs';name=`Nearest: ${near.r.name}`;bits.unshift(feet(near.d)+' away')}
  else{state='No mapped run close by';name=runs.length?'Not on a run':'Looking for runs near you'}
  say(state,name,bits.join(' · '));hud(`${state}: ${name}`);
  const onRun=c.accuracy<=100&&pick&&!pick.r.lift;
  $('lvTrack').hidden=!onRun;$('lvTrack').onclick=()=>track(pick.r);
  onMap(()=>map.getSource('sel').setData(lineData(c.accuracy<=100&&pick?[pick.r]:[])));
}
async function awake(){try{lock=await navigator.wakeLock?.request('screen')}catch{}}
document.addEventListener('visibilitychange',()=>{if(watch!=null&&!document.hidden)awake()});
function stopLive(state='Live is off',name="Tap Start to see which run you're on"){
  if(watch!=null)navigator.geolocation.clearWatch(watch);watch=null;lock?.release?.().catch(()=>{});lock=null;
  $('gps').classList.remove('on');$('lvBtn').textContent='Start Live';$('lvTrack').hidden=true;hud('');say(state,name);
  onMap(()=>{map.getSource('me').setData(lineData([]));map.getSource('sel').setData(lineData(selected?[selected]:[]))})}
function startLive(){
  showTab('live');if(document.body.className==='s-min')setSheet('');
  if(!navigator.geolocation||!window.isSecureContext){say('GPS is not available here','Open the app from its web link');return}
  live={fixes:[],avg:new Map(),now:null,count:0,logged:null,top:0,first:true};askedAt=null;
  $('gps').classList.add('on');$('lvBtn').textContent='Stop Live';follow=true;$('follow').classList.add('on');say('Starting','Finding you…');awake();
  watch=navigator.geolocation.watchPosition(onFix,err=>{
    if(err.code===1)stopLive('Location is blocked','Allow location for this site in Settings, then tap Start');
    else say('No GPS signal','Move into the open and wait')},{enableHighAccuracy:true,maximumAge:1000,timeout:20000});
}
$('gps').onclick=$('lvBtn').onclick=()=>watch!=null?stopLive():startLive();
$('follow').onclick=()=>{follow=!follow;$('follow').classList.toggle('on',follow);if(follow&&me&&map)map.easeTo({center:me})};
$('tilt').onclick=()=>{const on=$('tilt').classList.toggle('on');onMap(()=>map.easeTo({pitch:on?65:0}))};

initMap();renderLog();renderTracked();refreshAll();
