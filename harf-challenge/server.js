'use strict';
const crypto=require('node:crypto');
const http=require('node:http');
const path=require('node:path');
const express=require('express');
const {Server}=require('socket.io');
const {LETTERS,CATEGORY_KEYS,validate,sample,CATEGORIES}=require('./words');

const app=express();
app.disable('x-powered-by');
app.use(express.static(path.join(__dirname,'public')));
app.get('/health',(_req,res)=>res.json({ok:true,game:'harf-challenge',letters:LETTERS.length}));
const server=http.createServer(app);
const io=new Server(server,{transports:['websocket','polling'],pingTimeout:25000});
const rooms=new Map();
const ROOM_LIMIT=5000;
const MODES=new Set(['race','team']);
const allowedRounds=new Set([3,5,8,10]);
const allowedTime=new Set([60,90,120]);
const cleanName=x=>typeof x==='string'?x.trim().replace(/[<>\n\r]/g,'').slice(0,24):'';
const cleanCode=x=>String(x||'').trim().toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6);
const validSession=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{12,90}$/.test(x);
const reply=(ack,x)=>{if(typeof ack==='function')ack(x)};
const pick=x=>x[crypto.randomInt(x.length)];
function shuffle(array){const out=[...array];for(let i=out.length-1;i>0;i--){const j=crypto.randomInt(i+1);[out[j],out[i]]=[out[i],out[j]];}return out;}
function code(){for(let i=0;i<120;i++){const c=crypto.randomBytes(3).toString('hex').toUpperCase();if(!rooms.has(c))return c;}throw Error('Failed to generate code');}
function findRoom(socket){const room=rooms.get(socket.data.roomCode);return room&&room.players.some(p=>p.id===socket.data.playerId)?room:null;}
function ownRoom(socket,ack){const room=findRoom(socket);if(!room)reply(ack,{ok:false,error:'ما عدت داخل الغرفة. حاول تدخل من جديد.'});return room;}
function serializeAnswer(v){return v?{text:v.answer,by:v.by||null,at:v.at}:null;}
function publicState(room,viewerId){
 const playing=room.phase==='playing';
 const reveal=!playing;
 const round=room.current;
 const players=room.players.map(p=>({id:p.id,name:p.name,connected:p.connected,score:p.score,
   correct:p.answers?Object.keys(p.answers).length:0,
   entries:(room.mode==='race'&&(reveal||p.id===viewerId))?Object.fromEntries(Object.entries(p.answers||{}).map(([k,v])=>[k,serializeAnswer(v)])):undefined}));
 return {code:room.code,phase:room.phase,mode:room.mode,rounds:room.rounds,duration:room.duration,
   roundIndex:room.roundIndex,total:room.deck.length,hostId:room.hostId,youId:viewerId,
   players,teamScore:room.teamScore,serverNow:Date.now(),
   current:round?{letter:round.letter,startedAt:round.startedAt,deadline:round.deadline,
     reason:reveal?round.reason:null,winnerId:reveal?round.winnerId:null,
     shared:room.mode==='team'?Object.fromEntries(Object.entries(round.shared).map(([k,v])=>[k,serializeAnswer(v)])):undefined,
     examples:reveal?Object.fromEntries(CATEGORY_KEYS.map(k=>[k,sample(round.letter,k)])):undefined,
     elapsed:reveal?round.elapsed:null,
     roundPoints:reveal?round.roundPoints:null}:null,
   categoryNames:CATEGORIES,
   history:reveal?room.history.map(h=>({letter:h.letter,winnerId:h.winnerId,elapsed:h.elapsed,roundPoints:h.roundPoints})):undefined};
}
function broadcast(room){room.updated=Date.now();for(const p of room.players)if(p.socketId)io.to(p.socketId).emit('room:state',publicState(room,p.id));}
function leave(socket,permanent=false){const room=findRoom(socket);if(room){const p=room.players.find(p=>p.id===socket.data.playerId);if(p&&p.socketId===socket.id){p.connected=false;p.socketId=null;if(permanent){room.players=room.players.filter(x=>x.id!==p.id);if(room.hostId===p.id)room.hostId=room.players[0]?.id||null;if(room.phase!=='lobby'){room.phase='lobby';room.current=null;room.deck=[];room.history=[];room.roundIndex=0;room.teamScore=0;room.players.forEach(x=>{x.score=0;x.answers={};});}}}if(room.players.length===0)rooms.delete(room.code);else broadcast(room);socket.leave(room.code);}socket.data.roomCode=null;socket.data.playerId=null;}
function connectPlayer(socket,room,name,session,ack){
 let p=room.players.find(p=>p.session===session);
 if(!p&&room.players.length>=2){reply(ack,{ok:false,error:'الغرفة ممتلئة لشخصين. جرّب رمز ثاني.'});return;}
 if(!p){p={id:crypto.randomUUID(),name,session,socketId:null,connected:false,score:0,answers:{}};room.players.push(p);if(!room.hostId)room.hostId=p.id;}
 if(p.socketId&&p.socketId!==socket.id){const old=io.sockets.sockets.get(p.socketId);if(old){old.emit('room:replaced');old.leave(room.code);old.data.roomCode=null;old.data.playerId=null;}}
 p.name=name||p.name;p.socketId=socket.id;p.connected=true;socket.data.roomCode=room.code;socket.data.playerId=p.id;socket.join(room.code);
 reply(ack,{ok:true,code:room.code});broadcast(room);
}
function startRound(room){
 room.current={letter:room.deck[room.roundIndex],startedAt:Date.now(),deadline:Date.now()+room.duration*1000,shared:{},reason:null,winnerId:null,roundPoints:{},elapsed:null};
 for(const p of room.players)p.answers={};
 room.phase='playing';broadcast(room);
}
function finishRound(room,reason){
 if(room.phase!=='playing'||!room.current)return;
 const r=room.current,now=Date.now();r.reason=reason;r.elapsed=Math.round((Math.min(now,r.deadline)-r.startedAt)/1000);
 const points={};let winnerId=null;
 if(room.mode==='race'){
   const ranked=[...room.players].sort((a,b)=>Object.keys(b.answers).length-Object.keys(a.answers).length||
      (Math.max(0,...Object.values(a.answers).map(x=>x.at))-Math.max(0,...Object.values(b.answers).map(x=>x.at))));
   const top=ranked[0],second=ranked[1];
   const c1=Object.keys(top.answers).length,c2=Object.keys(second?.answers||{}).length;
   const t1=Math.max(0,...Object.values(top.answers).map(x=>x.at));
   const t2=Math.max(0,...Object.values(second?.answers||{}).map(x=>x.at));
   if(c1>c2||(c1>0&&c1===c2&&t1!==t2))winnerId=top.id;
   if(winnerId){const winner=room.players.find(p=>p.id===winnerId);winner.score+=20;}
   for(const p of room.players)points[p.id]=Object.keys(p.answers).length*10+(p.id===winnerId?20:0);
 }else{
   if(Object.keys(r.shared).length===5){room.teamScore+=20;}
   for(const p of room.players)points[p.id]=Object.values(r.shared).filter(v=>v.by===p.id).length*10;
 }
 r.roundPoints=points;r.winnerId=winnerId;
 room.history.push({letter:r.letter,winnerId,elapsed:r.elapsed,roundPoints:points});
 room.phase=room.roundIndex>=room.deck.length-1?'finished':'roundEnd';
 broadcast(room);
}
function handleSubmit(socket,data,ack){
 const room=ownRoom(socket,ack);if(!room)return;
 if(room.phase!=='playing'||!room.current)return reply(ack,{ok:false,error:'الجولة مو شغالة حالياً.'});
 if(Date.now()>room.current.deadline){finishRound(room,'time');return reply(ack,{ok:false,error:'انتهى وقت الجولة.'});}
 const category=typeof data.category==='string'?data.category:'';
 if(!CATEGORY_KEYS.includes(category))return reply(ack,{ok:false,error:'فئة غير صحيحة.'});
 const player=room.players.find(p=>p.id===socket.data.playerId);
 if(room.mode==='team'&&room.current.shared[category])return reply(ack,{ok:false,error:'هذه الفئة مكتملة بالفعل. اختار فئة ثانية!'});
 if(room.mode==='race'&&player.answers[category])return reply(ack,{ok:false,error:'سبق وجاوبت هاي الفئة صح.'});
 const result=validate(room.current.letter,category,data.word);
 if(!result.ok)return reply(ack,{ok:false,error:result.error});
 const answer={answer:result.answer,by:player.id,at:Date.now()};
 if(room.mode==='team'){room.current.shared[category]=answer;room.teamScore+=10;}
 else{player.answers[category]=answer;player.score+=10;}
 reply(ack,{ok:true,word:answer.answer});
 if(room.mode==='team'&&Object.keys(room.current.shared).length===CATEGORY_KEYS.length)finishRound(room,'complete');
 else if(room.mode==='race'&&Object.keys(player.answers).length===CATEGORY_KEYS.length)finishRound(room,'complete');
 else broadcast(room);
}
io.on('connection',socket=>{
 socket.on('room:create',(data={},ack)=>{
   const session=data.sessionId;
   if(!validSession(session))return reply(ack,{ok:false,error:'تعذّر فتح الغرفة، حدّث الصفحة.'});
   if(rooms.size>=ROOM_LIMIT)return reply(ack,{ok:false,error:'عدد الغرف كبير الآن. جرّب بعد قليل.'});
   leave(socket);const c=code();const room={code:c,hostId:null,phase:'lobby',mode:'race',rounds:5,duration:90,roundIndex:0,deck:[],current:null,players:[],teamScore:0,history:[],updated:Date.now()};rooms.set(c,room);
   connectPlayer(socket,room,cleanName(data.name)||'لاعب ١',session,ack);
 });
 socket.on('room:join',(data={},ack)=>{
   if(!validSession(data.sessionId))return reply(ack,{ok:false,error:'تعذّر الدخول، حدّث الصفحة.'});
   const room=rooms.get(cleanCode(data.code));if(!room)return reply(ack,{ok:false,error:'الغرفة غير موجودة أو انتهت.'});
   if(room.players.length===2&&!room.players.some(p=>p.session===data.sessionId))return reply(ack,{ok:false,error:'الغرفة ممتلئة لشخصين.'});
   leave(socket);connectPlayer(socket,room,cleanName(data.name)||'لاعب ٢',data.sessionId,ack);
 });
 socket.on('room:settings',(data={},ack)=>{
   const room=ownRoom(socket,ack);if(!room)return;
   if(room.hostId!==socket.data.playerId||room.phase!=='lobby')return reply(ack,{ok:false,error:'صاحب الغرفة يغيّر الإعدادات قبل اللعب.'});
   if(MODES.has(data.mode))room.mode=data.mode;
   if(allowedRounds.has(Number(data.rounds)))room.rounds=Number(data.rounds);
   if(allowedTime.has(Number(data.duration)))room.duration=Number(data.duration);
   reply(ack,{ok:true});broadcast(room);
 });
 socket.on('game:start',(_data={},ack)=>{
   const room=ownRoom(socket,ack);if(!room)return;
   if(room.hostId!==socket.data.playerId||!['lobby','finished'].includes(room.phase))return reply(ack,{ok:false,error:'صاحب الغرفة يبدأ اللعبة.'});
   if(room.players.length!==2||room.players.some(p=>!p.connected))return reply(ack,{ok:false,error:'لازم اللاعبان متصلين حتى تبدأ اللعبة.'});
   room.deck=shuffle(LETTERS).slice(0,room.rounds);room.roundIndex=0;room.history=[];room.teamScore=0;
   for(const p of room.players){p.score=0;p.answers={};}
   reply(ack,{ok:true});startRound(room);
 });
 socket.on('word:submit',(data={},ack)=>handleSubmit(socket,data,ack));
 socket.on('game:next',(_data={},ack)=>{
   const room=ownRoom(socket,ack);if(!room)return;
   if(room.hostId!==socket.data.playerId||room.phase!=='roundEnd')return reply(ack,{ok:false,error:'صاحب الغرفة ينتقل للجولة التالية.'});
   room.roundIndex++;reply(ack,{ok:true});startRound(room);
 });
 socket.on('room:leave',(_data={},ack)=>{leave(socket,true);reply(ack,{ok:true});});
 socket.on('disconnect',()=>leave(socket,false));
});
setInterval(()=>{
 const now=Date.now();for(const [key,room] of rooms){
   if(room.phase==='playing'&&room.current&&now>=room.current.deadline)finishRound(room,'time');
   if(now-room.updated>6*60*60*1000)rooms.delete(key);
 }
},600).unref();
const PORT=process.env.PORT||3000;
if(require.main===module)server.listen(PORT,'0.0.0.0',()=>console.log('Harf Challenge listening on '+PORT));
module.exports={app,server,io,rooms,finishRound,startRound};
