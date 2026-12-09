'use strict';
const express = require('express');
const http = require('http');
const crypto = require('crypto');
const { Server } = require('socket.io');
const questions = [...require('./questions'), ...require('./spicy')].map(q=>({
 ...q, id:crypto.createHash('sha256').update(q.type+'|'+q.text).digest('hex').slice(0,16)
}));
const knownQuestionIds = new Set(questions.map(q=>q.id));

const app = express();
app.disable('x-powered-by');
app.use(express.static(require('path').join(__dirname, 'public'), { extensions: ['html'] }));
app.get('/health', (_req, res) => res.json({ status: 'ok' }));
const server = http.createServer(app);
const io = new Server(server, { transports: ['websocket','polling'], pingTimeout: 24000 });
const rooms = new Map();
const MAX_ROOMS = 10000;
const VIBES = new Set(['sweet','funny','deep','spicy','mix']);
const TYPES = ['truth','dare','choice','memory'];

const cleanName = x => typeof x === 'string' ? x.trim().slice(0,24).replace(/[<>\r\n]/g,'') : '';
const cleanCode = x => String(x||'').trim().toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6);
const validSession = x => typeof x === 'string' && /^[a-zA-Z0-9_-]{12,90}$/.test(x);
function mergeSeen(room, payload) {
 const ids=Array.isArray(payload?.seenIds)?payload.seenIds.slice(0,500):[];
 for(const id of ids) if(typeof id==='string'&&knownQuestionIds.has(id)) room.seen.add(id);
}
function pickCards(room, eligible) {
 // Draw every unseen card first, balanced across all four types.
 // Once a mood's pool is exhausted, begin another cycle without duplicates in a round.
 const unused=shuffle(eligible.filter(q=>!room.seen.has(q.id)));
 const drawn=[];
 const drawFrom=(items)=>{
  const pools=Object.fromEntries(TYPES.map(t=>[t,shuffle(items.filter(q=>q.type===t))]));
  while(drawn.length<room.length){
   let moved=false;
   for(const type of shuffle(TYPES)){
    const card=pools[type].shift();
    if(card){drawn.push(card);moved=true;if(drawn.length>=room.length)break;}
   }
   if(!moved)break;
  }
 };
 drawFrom(unused);
 if(drawn.length<room.length){
  const eligibleIds=new Set(eligible.map(q=>q.id));
  room.seen=new Set([...room.seen].filter(id=>!eligibleIds.has(id)));
  const selectedIds=new Set(drawn.map(q=>q.id));
  drawFrom(eligible.filter(q=>!selectedIds.has(q.id)));
 }
 for(const q of drawn)room.seen.add(q.id);
 return drawn;
}
const shuffle = a => { const b=[...a]; for(let i=b.length-1;i>0;i--){const j=crypto.randomInt(i+1);[b[i],b[j]]=[b[j],b[i]];} return b; };
function roomCode() { for(let i=0;i<100;i++){const code=crypto.randomBytes(4).toString('hex').slice(0,6).toUpperCase(); if(!rooms.has(code)) return code;} throw new Error('Cannot create room'); }
function ackReply(ack, data) { if(typeof ack === 'function') ack(data); }
function getRoom(socket) { const r=rooms.get(socket.data.code); if(!r||!r.players.some(p=>p.id===socket.data.playerId)) return null; return r; }
function publicState(room, youId) {
 const current = room.deck[room.index] || null;
 return {
  code:room.code,phase:room.phase,hostId:room.hostId,youId,
  vibe:room.vibe,length:room.length,index:room.index,
  seenIds:[...room.seen],
  remaining:questions.filter(q=>(room.vibe==='mix'||q.vibe==='all'||q.vibe===room.vibe)&&!room.seen.has(q.id)).length,
  players:room.players.map(p=>({id:p.id,name:p.name,connected:p.connected,score:p.score})),
  card:room.phase==='playing' && current ? {id:current.id,type:current.type,text:current.text,playerId:room.players[room.index%2].id} : null,
  step:room.step,answer:room.step==='judging'?room.answer:null,
  winner:room.phase==='finished' ? room.players.filter(p=>p.score===Math.max(...room.players.map(x=>x.score))).map(p=>p.id) : null
 };
}
function broadcast(room) { room.updated=Date.now(); for(const p of room.players){ if(p.socketId) io.to(p.socketId).emit('room:state', publicState(room,p.id)); } }
function inRoom(socket, ack){const room=getRoom(socket); if(!room){ackReply(ack,{ok:false,error:'لم تعد في الغرفة. انضم مجدداً. '});return null;}return room;}
function advance(room) { room.index++;room.step='answering';room.answer=null; if(room.index>=room.deck.length) room.phase='finished'; broadcast(room); }
function detach(socket, permanent=false) {
 const r=getRoom(socket); if(!r) {socket.data.code=null;socket.data.playerId=null;return;}
 const p=r.players.find(p=>p.id===socket.data.playerId);
 if(p && p.socketId===socket.id){ p.connected=false;p.socketId=null;if(permanent){r.players=r.players.filter(x=>x.id!==p.id);if(r.phase!=='lobby'){r.phase='lobby';r.index=0;r.deck=[];r.step='answering';r.answer=null;}if(r.hostId===p.id)r.hostId=r.players[0]?.id||null;} }
 if(!r.players.length)rooms.delete(r.code);else broadcast(r);
 socket.leave(r.code);socket.data.code=null;socket.data.playerId=null;
}
function join(socket, room, name, sessionId, ack) {
 let player=room.players.find(p=>p.sessionId===sessionId);
 if (!player && room.players.length>=2) return ackReply(ack,{ok:false,error:'الغرفة مكتملة لشخصين. جرّب رمزاً آخر.'});
 if (!player){player={id:crypto.randomUUID(),sessionId,name,score:0,connected:false,socketId:null};room.players.push(player);}
 if(player.socketId && player.socketId!==socket.id){const old=io.sockets.sockets.get(player.socketId);if(old){old.emit('room:replaced');old.leave(room.code);old.data.code=null;old.data.playerId=null;}}
 player.name=name||player.name;player.connected=true;player.socketId=socket.id;socket.data.code=room.code;socket.data.playerId=player.id;socket.join(room.code);
 ackReply(ack,{ok:true,code:room.code});broadcast(room);
}
io.on('connection', socket=>{
 socket.on('room:create', (payload={}, ack)=>{
  const name=cleanName(payload.name)||'قلبي';const sid=payload.sessionId;
  if(!validSession(sid))return ackReply(ack,{ok:false,error:'تعذّر التعرف على جهازك. حدّث الصفحة.'});
  if(rooms.size>=MAX_ROOMS) return ackReply(ack,{ok:false,error:'عدد الغرف كبير حالياً. حاول بعد قليل.'});
  detach(socket);const code=roomCode();const room={code,players:[],hostId:null,phase:'lobby',vibe:'mix',length:12,deck:[],index:0,step:'answering',answer:null,seen:new Set(),updated:Date.now()};rooms.set(code,room);
  mergeSeen(room,payload);join(socket,room,name,sid,ack);room.hostId=room.players[0].id;broadcast(room);
 });
 socket.on('room:join',(payload={},ack)=>{
  const code=cleanCode(payload.code);const name=cleanName(payload.name)||'قلبي';const sid=payload.sessionId;
  if(!validSession(sid))return ackReply(ack,{ok:false,error:'تعذّر التعرف على جهازك. حدّث الصفحة.'});
  const room=rooms.get(code);if(!room)return ackReply(ack,{ok:false,error:'الغرفة غير موجودة. تأكد من الرمز، أو أنشئ غرفة جديدة.'});
  detach(socket);mergeSeen(room,payload);join(socket,room,name,sid,ack);
 });
 socket.on('room:settings',(settings={},ack)=>{
  const room=inRoom(socket,ack);if(!room)return;
  if(socket.data.playerId!==room.hostId||room.phase!=='lobby')return ackReply(ack,{ok:false,error:'فقط صاحب الغرفة يغيّر الإعدادات قبل البدء.'});
  if(VIBES.has(settings.vibe))room.vibe=settings.vibe;
  if([10,12,20,30,50].includes(settings.length))room.length=settings.length;
  ackReply(ack,{ok:true});broadcast(room);
 });
 socket.on('game:start',(_payload={},ack)=>{
  const room=inRoom(socket,ack);if(!room)return;
  if(socket.data.playerId!==room.hostId)return ackReply(ack,{ok:false,error:'صاحب الغرفة هو من يبدأ الجولة.'});
  if(room.players.length!==2||room.players.some(p=>!p.connected))return ackReply(ack,{ok:false,error:'يجب اتصال اللاعبين قبل بدء اللعب.'});
  const eligible=questions.filter(q=>room.vibe==='mix'||q.vibe==='all'||q.vibe===room.vibe);
  room.deck=pickCards(room,eligible);room.index=0;room.phase='playing';room.step='answering';room.answer=null;
  for(const p of room.players)p.score=0;
  ackReply(ack,{ok:true});broadcast(room);
 });
 socket.on('game:submit',(payload={},ack)=>{
  const room=inRoom(socket,ack);if(!room)return;
  if(room.phase!=='playing'||room.step!=='answering')return ackReply(ack,{ok:false,error:'لا يمكن إرسال الإجابة الآن.'});
  if(room.players[room.index%2]?.id!==socket.data.playerId)return ackReply(ack,{ok:false,error:'انتظر دورك ❤️'});
  const answer=typeof payload.answer==='string'?payload.answer.trim().slice(0,500):'';
  const isDare=room.deck[room.index].type==='dare';
  if(!answer&&!isDare)return ackReply(ack,{ok:false,error:'اكتب إجابة قصيرة أو اختر تخطّي.'});
  room.answer=isDare ? (answer||'تم تنفيذ التحدّي 💗') : answer;
  room.step='judging';ackReply(ack,{ok:true});broadcast(room);
 });
 socket.on('game:judge',(payload={},ack)=>{
  const room=inRoom(socket,ack);if(!room)return;
  if(room.phase!=='playing'||room.step!=='judging')return ackReply(ack,{ok:false,error:'لا توجد إجابة بانتظار التقييم.'});
  const actor=room.players[room.index%2];if(actor.id===socket.data.playerId)return ackReply(ack,{ok:false,error:'شريكك هو من يمنح القلب.'});
  if(payload.heart===true)actor.score++;
  ackReply(ack,{ok:true});advance(room);
 });
 socket.on('game:skip',(_payload={},ack)=>{
  const room=inRoom(socket,ack);if(!room)return;
  if(room.phase!=='playing'||room.step!=='answering'||room.players[room.index%2]?.id!==socket.data.playerId)return ackReply(ack,{ok:false,error:'يمكن لصاحب الدور فقط التخطي.'});
  ackReply(ack,{ok:true});advance(room);
 });
 socket.on('room:leave',(_payload={},ack)=>{detach(socket,true);ackReply(ack,{ok:true});});
 socket.on('disconnect',()=>detach(socket,false));
});
setInterval(()=>{const now=Date.now();for(const [code,r] of rooms){if(now-r.updated>1000*60*60*6)rooms.delete(code);}},60000).unref();
const PORT=process.env.PORT||3000;
if(require.main===module){server.listen(PORT,'0.0.0.0',()=>console.log(`Bayn Qalbayn listening on :${PORT}`));}
module.exports={app,server,io,rooms};
