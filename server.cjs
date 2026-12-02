const http=require('node:http'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const stages=require('./stages.cjs'),rooms=new Map();
const publicStages=stages.map(({title,story,url,hints})=>({title,story,url,hints}));
const token=()=>crypto.randomBytes(24).toString('hex');
const normalize=s=>String(s||'').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
const SOFT_TIMEOUT=8000,HARD_TIMEOUT=30000;
function expired(r,now=Date.now()){return r.members.some(t=>now-r.seen.get(t)>=HARD_TIMEOUT)}
function connectionPaused(r,now=Date.now()){return r.members.some(t=>now-r.seen.get(t)>=SOFT_TIMEOUT)}
function cleanup(){const now=Date.now();for(const [code,r] of rooms)if(expired(r,now))rooms.delete(code)}
setInterval(cleanup,2000).unref();
function view(r,t){
 const role=r.members.indexOf(t),started=r.members.length===r.size,waitingForConnection=connectionPaused(r);
 return {size:r.size,joined:r.members.length,started,stage:r.stage,role,publicStages,manualPaused:r.manualPaused,connectionPaused:waitingForConnection,paused:r.manualPaused||waitingForConnection,clues:started?(stages[r.stage]?.clues.filter((_,i)=>i%r.size===role)||[]):[]};
}
const server=http.createServer(async(req,res)=>{
 const send=(status,obj)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj))};
 try{
  if(req.method==='GET'&&req.url==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache'});return res.end(fs.readFileSync(path.join(__dirname,'index.html')))}
  if(req.method!=='POST'||!req.url.startsWith('/api/'))return send(404,{error:'Not found'});
  let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>8192)return send(413,{error:'Request too large'})}
  const b=JSON.parse(raw||'{}'),a=req.url.slice(5),now=Date.now();
  if(a==='create'){
   cleanup();const size=Number(b.size);
   if(!Number.isInteger(size)||size<2||size>5)return send(400,{error:'Choose 2–5 players'});
   if(rooms.size>=1000)return send(503,{error:'Server full'});
   let code;do{code=crypto.randomBytes(4).toString('hex').toUpperCase()}while(rooms.has(code));
   const t=token();rooms.set(code,{size,stage:0,members:[t],seen:new Map([[t,now]]),manualPaused:false});
   return send(200,{code,token:t});
  }
  const r=rooms.get(b.code);
  if(!r||expired(r,now)){if(r)rooms.delete(b.code);return send(404,{error:'Room closed. Create or join a new room with a new code.'})}
  if(a==='join'){
   if(r.members.length>=r.size)return send(409,{error:'Room full'});
   if(connectionPaused(r,now))return send(409,{error:'A player is reconnecting. Please try again.'});
   const t=token();r.members.push(t);r.seen.set(t,now);return send(200,{code:b.code,token:t});
  }
  if(!r.members.includes(b.token))return send(403,{error:'Invalid session'});
  if(a==='leave'){rooms.delete(b.code);return send(200,{closed:true})}
  r.seen.set(b.token,now);
  if(a==='state')return send(200,view(r,b.token));
  if(a==='pause'||a==='resume'){
   if(r.members.length!==r.size||r.stage>=stages.length)return send(409,{error:'No active expedition'});
   if(a==='resume'&&connectionPaused(r,now))return send(409,{error:'Waiting for a player to reconnect.'});
   r.manualPaused=a==='pause';return send(200,view(r,b.token));
  }
  if(a==='solve'){
   if(r.members.length!==r.size)return send(409,{error:'Waiting for investigators'});
   if(r.manualPaused||connectionPaused(r,now))return send(409,{error:'Team paused. Resume together before solving.'});
   const correct=b.stage===r.stage&&!!stages[r.stage]?.answers.includes(normalize(b.answer));
   if(correct)r.stage++;
   return send(200,{...view(r,b.token),correct});
  }
  return send(404,{error:'Unknown action'});
 }catch(e){return send(400,{error:'Invalid request'})}
});
server.listen(process.env.PORT||3000,'0.0.0.0',()=>console.log('Atlas ready'));
