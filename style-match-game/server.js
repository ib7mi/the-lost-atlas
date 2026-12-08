'use strict';
const express=require('express'),http=require('http'),crypto=require('crypto'),path=require('path');
const {Server}=require('socket.io');
const app=express();app.disable('x-powered-by');app.use(express.static(path.join(__dirname,'public'),{extensions:['html']}));
app.get('/health',(_req,res)=>res.json({status:'ok'}));
const server=http.createServer(app),io=new Server(server,{transports:['websocket','polling'],pingTimeout:25000});
const rooms=new Map();
const allowed={
 gender:'female male',body:'slim medium curvy broad',face:'soft round heart oval sharp',facialHair:'none stubble short full',
 eye:'round almond happy cat',brow:'soft arched straight',mouth:'smile soft full cheeky',
 blush:'none soft peach rose',makeup:'none natural glam pastel',
 hairStyle:'short-bob long-wave ponytail bun pixie braids curly wolf quiff fade spiky mid-part',
 top:'hoodie jacket tshirt sweater crop blazer dress-top vest polo shirt denim bomber leather varsity suit knit coat blouse cardigan dress maxi-dress',
 bottom:'jeans skirt pants shorts dress-skirt wide-pants cargos leggings mini-skirt chinos',shoes:'sneakers boots heels loafers sandals',
 accessory:'none glasses earrings necklace cap beanie watch scarf headphones',background:'sunset studio city garden candy'
};
const palette={
 skin:['#F9DCC4','#EDC4A3','#D7A37A','#B97C57','#8F5C3B','#6F452C'],
 hairColor:['#1B1B1B','#4D3224','#7C4A2D','#B36A3C','#D8A062','#EFD6B6','#6A2B9B','#DA4E89','#4A72E8','#28A58D'],
 color1:['#1F2937','#4B5563','#7C3AED','#3B82F6','#EC4899','#EF4444','#F59E0B','#10B981','#14B8A6','#F8FAFC'],
 color2:['#111827','#374151','#A855F7','#2563EB','#F472B6','#DC2626','#FDBA74','#34D399','#67E8F9','#E5E7EB']
};
const base={gender:'female',body:'medium',skin:'#EDC4A3',face:'soft',eye:'round',brow:'soft',mouth:'smile',blush:'soft',makeup:'natural',facialHair:'none',hairStyle:'long-wave',hairColor:'#4D3224',top:'hoodie',bottom:'jeans',shoes:'sneakers',accessory:'none',color1:'#7C3AED',color2:'#A855F7',background:'sunset'};
const trim=x=>typeof x==='string'?x.trim().slice(0,24).replace(/[<>\r\n]/g,''):'';
const validSid=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{12,90}$/.test(s);
const codeOf=x=>String(x||'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6);
const clamp=n=>Math.max(0,Math.min(100,Math.round(Number(n)||0)));
function safeAvatar(data) { const a={...base};if(!data||typeof data!=='object')return a;
 for(const [k,list] of Object.entries(allowed)){if(typeof data[k]==='string'&&list.split(' ').includes(data[k]))a[k]=data[k];}
 for(const [k,list] of Object.entries(palette)){if(list.includes(data[k]))a[k]=data[k];}return a;}
function reply(ack,data){if(typeof ack==='function')ack(data);}
function randomCode(){for(let i=0;i<50;i++){const c=crypto.randomBytes(3).toString('hex').toUpperCase();if(!rooms.has(c))return c;}throw Error('No room');}
function get(socket){const room=rooms.get(socket.data.code);return room&&room.players.some(p=>p.id===socket.data.id)?room:null;}
function similarities(a,b){if(!a||!b)return 0;let same=0;const keys=Object.keys(base);for(const key of keys)if(a[key]===b[key])same++;return Math.round(same*100/keys.length);}
function state(room,id){const revealed=room.phase==='revealed'||room.phase==='scored';
 const both=room.players.length===2&&room.players.every(p=>p.rating);
 const result=both?{compatibility:Math.round((room.players[0].rating.compat+room.players[1].rating.compat)/2),style:Math.round((room.players[0].rating.style+room.players[1].rating.style)/2),auto:similarities(room.players[0].avatar,room.players[1].avatar)}:null;
 return {code:room.code,phase:room.phase,hostId:room.hostId,youId:id,updatedAt:room.time,
 players:room.players.map(p=>({id:p.id,name:p.name,connected:p.connected,ready:!!p.avatar,rated:!!p.rating,avatar:revealed||p.id===id?p.avatar:null,ratings:revealed?p.rating:null})),result,autoPreview:0};}
function broadcast(room){room.time=Date.now();for(const p of room.players)if(p.socketId)io.to(p.socketId).emit('room:state',state(room,p.id));}
function roomFor(socket,ack){const r=get(socket);if(!r)reply(ack,{ok:false,error:'لم تعد داخل الغرفة.'});return r;}
function detach(socket,leave=false){const room=get(socket);
 if(room){const p=room.players.find(x=>x.id===socket.data.id);if(p&&p.socketId===socket.id){p.connected=false;p.socketId=null;
 if(leave){room.players=room.players.filter(x=>x.id!==p.id);if(room.hostId===p.id)room.hostId=room.players[0]?.id||null;room.phase='lobby';}}
 if(!room.players.length)rooms.delete(room.code);else broadcast(room);socket.leave(room.code);}
 socket.data.code=null;socket.data.id=null;}
function join(socket,room,name,sid,ack){
 let p=room.players.find(x=>x.sid===sid);
 if(!p&&room.players.length===2)return reply(ack,{ok:false,error:'الغرفة مكتملة لشخصين.'});
 if(!p){p={id:crypto.randomUUID(),sid,name,connected:false,socketId:null,avatar:null,rating:null};room.players.push(p);}
 if(p.socketId&&p.socketId!==socket.id){const old=io.sockets.sockets.get(p.socketId);if(old){old.emit('room:replaced');old.leave(room.code);old.data.code=null;old.data.id=null;}}
 p.name=name||p.name;p.connected=true;p.socketId=socket.id;
 socket.data.code=room.code;socket.data.id=p.id;socket.join(room.code);
 reply(ack,{ok:true,code:room.code});broadcast(room);
}
io.on('connection',socket=>{
 socket.on('room:create',(data={},ack)=>{
 if(!validSid(data.sessionId))return reply(ack,{ok:false,error:'تعذر التعرف على الجهاز، أعد تحميل الصفحة.'});
 if(rooms.size>=10000)return reply(ack,{ok:false,error:'الغرف ممتلئة حالياً.'});
 detach(socket);const code=randomCode(),room={code,players:[],hostId:null,phase:'lobby',time:Date.now()};rooms.set(code,room);
 join(socket,room,trim(data.name)||'حبيبي',data.sessionId,ack);room.hostId=room.players[0].id;broadcast(room);
 });
 socket.on('room:join',(data={},ack)=>{
 if(!validSid(data.sessionId))return reply(ack,{ok:false,error:'أعد تحميل الصفحة.'});
 const room=rooms.get(codeOf(data.code));if(!room)return reply(ack,{ok:false,error:'لم يتم العثور على الغرفة.'});
 const existing=room.players.find(p=>p.sid===data.sessionId);
 if(room.players.length===2&&!existing)return reply(ack,{ok:false,error:'الغرفة مكتملة لشخصين.'});
 detach(socket);join(socket,room,trim(data.name)||'حبيبي',data.sessionId,ack);
 });
 socket.on('avatar:save',(data={},ack)=>{const r=roomFor(socket,ack);if(!r)return;
 if(r.phase==='revealed'||r.phase==='scored')return reply(ack,{ok:false,error:'ابدأ جولة جديدة أولاً.'});
 const p=r.players.find(x=>x.id===socket.data.id);p.avatar=safeAvatar(data.avatar);p.rating=null;
 r.phase=r.players.length===2&&r.players.every(x=>x.avatar)?'ready':'lobby';reply(ack,{ok:true});broadcast(r);
 });
 socket.on('avatar:clear',(_data={},ack)=>{const r=roomFor(socket,ack);if(!r)return;
 const p=r.players.find(x=>x.id===socket.data.id);p.avatar=null;p.rating=null;r.phase='lobby';reply(ack,{ok:true});broadcast(r);
 });
 socket.on('game:reveal',(_data={},ack)=>{const r=roomFor(socket,ack);if(!r)return;
 if(r.hostId!==socket.data.id)return reply(ack,{ok:false,error:'صاحب الغرفة هو من يكشف الشخصيتين.'});
 if(r.players.length!==2||r.players.some(p=>!p.avatar))return reply(ack,{ok:false,error:'يجب أن يجهز اللاعبان أولاً.'});
 r.phase='revealed';for(const p of r.players)p.rating=null;reply(ack,{ok:true});broadcast(r);
 });
 socket.on('rate:submit',(data={},ack)=>{const r=roomFor(socket,ack);if(!r)return;
 if(r.phase!=='revealed')return reply(ack,{ok:false,error:'انتظر الكشف عن الشخصيتين.'});
 const p=r.players.find(x=>x.id===socket.data.id);p.rating={compat:clamp(data.compat),style:clamp(data.style)};
 if(r.players.every(x=>x.rating))r.phase='scored';reply(ack,{ok:true});broadcast(r);
 });
 socket.on('game:restart',(_data={},ack)=>{const r=roomFor(socket,ack);if(!r)return;
 if(r.hostId!==socket.data.id)return reply(ack,{ok:false,error:'صاحب الغرفة يبدأ الجولة.'});
 r.phase='lobby';for(const p of r.players)p.rating=null;reply(ack,{ok:true});broadcast(r);
 });
 socket.on('room:leave',(_data={},ack)=>{detach(socket,true);reply(ack,{ok:true});});
 socket.on('disconnect',()=>detach(socket));
});
setInterval(()=>{const now=Date.now();for(const [k,r] of rooms)if(now-r.time>21600000)rooms.delete(k);},60000).unref();
server.listen(process.env.PORT||3000,'0.0.0.0',()=>console.log('Style Match mobile game online'));
