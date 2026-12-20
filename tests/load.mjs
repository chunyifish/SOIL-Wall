// Local only. No account, existing board, or .dev.vars is used.
import {Miniflare,convertV4MiniflareOptions} from 'miniflare'
import WebSocket from 'ws'
import {Pool} from 'undici'
import {randomUUID} from 'node:crypto'
import {writeFileSync,readFileSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import {freemem} from 'node:os'
import {boardSync} from '../sync.ts'

const now=()=>Math.round(performance.now())
const waves=process.argv.includes('--waves')
const password=randomUUID()
const cfg=JSON.parse(readFileSync('wrangler.json'))
const mf=new Miniflare(convertV4MiniflareOptions({
  host:'127.0.0.1',port:0,modules:true,scriptPath:'worker.js',
  compatibilityDate:cfg.compatibility_date,bindings:{TEACHER_PASSWORD:password},
  durableObjects:{WALL:{className:'Wall',useSQLite:true}},r2Buckets:['IMAGES']
}))
const {origin}=await mf.ready
const pool=new Pool(origin,{connections:100})
const teacher=randomUUID()
let cookie=''
async function call(path,who,data){
  const headers={origin,'x-visitor':who}
  if(who===teacher&&cookie)headers.cookie=cookie
  let payload
  if(data instanceof FormData){
    const req=new Request(origin,{method:'POST',body:data})
    headers['content-type']=req.headers.get('content-type')
    payload=Buffer.from(await req.arrayBuffer())
  }else if(data)payload=JSON.stringify(data)
  const r=await pool.request({path:'/api/'+path,method:data?'POST':'GET',headers,body:payload})
  if(path==='login')cookie=[r.headers['set-cookie']].flat()[0].split(';')[0]
  const bytes=await r.body.arrayBuffer()
  if(r.statusCode!==200)throw Error(path.split('/')[0]+': '+r.statusCode)
  return [JSON.parse(Buffer.from(bytes).toString()),bytes.byteLength]
}
function summary(values){
 const sorted=values.slice().sort((a,b)=>a-b)
 const q=p=>sorted[Math.ceil(sorted.length*p)-1]??null
 return {count:values.length,p50:q(.5),p95:q(.95),max:q(1)}
}
async function round(n){
 const [id]=await call('boards',teacher,{title:'Local '+n})
 const people=Array.from({length:n+1},(_,i)=>({uid:i?randomUUID():teacher,events:0,seen:0,last:0,full:null}))
 const texts=people.map((_,i)=>'第'+i+'位：我預測金屬盤上的冰塊融得比較快，因為金屬傳熱快。')
 const target=n*(n+1),errors={},posts=[],reads=[],seen=new Map()
 let pending=0,bytes=0,started,peak=0,minFree=Infinity,peakQueue=0,closed=0
 const fail=e=>{errors[e.message]=(errors[e.message]||0)+1}
 const valid=rows=>rows.length===n&&new Set(rows.map(p=>p.text)).size===n&&rows.every(p=>texts[+p.name]===p.text&&+p.name>=1)
 async function read(person,suffix){
  pending++;peakQueue=Math.max(pending,peakQueue)
  const t=now()
  try{
   const [board,size]=await call('board/'+id+suffix,person.uid)
   const time=now()
   if(started){bytes+=size;reads.push(time-t)}
   return board
  }finally{pending--}
 }
 function apply(person,rows){
   if(!started)return
   const time=now()
   person.last=rows.length
   person.seen=Math.max(person.seen,rows.length)
   if(person.uid===teacher)for(const row of rows)if(!seen.has(row.name))seen.set(row.name,time-started)
   if(rows.length===n&&person.full===null&&valid(rows))person.full=time-started
 }
 function update(person){
   person.done=person.sync().catch(fail)
   return person.done
 }
 async function join(person){
  person.sync=boardSync(s=>read(person,s),b=>apply(person,b.posts))
  await person.sync()
  const ws=person.ws=new WebSocket(origin.replace('http:', 'ws:')+'/api/live/'+id,{origin,handshakeTimeout:15000})
  ws.on('message',msg=>{if(String(msg)==='refresh'){person.events++;update(person)}})
  ws.on('close',()=>closed++)
  await new Promise((ok,no)=>{ws.once('open',ok);ws.on('error',e=>{fail(e);no(e)})})
  await person.sync()
 }
 const joinStart=now()
 for(let j=0;j<people.length;j+=25)await Promise.all(people.slice(j,j+25).map(join))
 const joinMs=now()-joinStart
 console.log(n,'joined',joinMs,'ms')
 const sample=setInterval(()=>{
   peak=Math.max(peak,process.memoryUsage.rss())
   minFree=Math.min(minFree,freemem())
 },200)
 const forms=people.map((_,i)=>{const f=new FormData();f.set('name',String(i));f.set('text',texts[i]);return f})
 started=now()
 await Promise.all(people.slice(1).map(async(person,j)=>{
   if(waves)await wait(Math.floor(j/25)*450)
   const t=now()
   try{await call('post/'+id,person.uid,forms[j+1]);posts.push(now()-t);await update(person)}catch(e){fail(e)}
 }))
 let log=now()
 while(pending||people.some(p=>p.full===null)){
   await wait(100)
   if(now()-log>10000){console.log(n,'reads',reads.length,'pending',pending,'teacher',people[0].seen,'full',people.filter(p=>p.full!==null).length);log=now()}
   if(now()-started>180000)break
 }
 await Promise.all(people.map(p=>p.done))
 clearInterval(sample)
 peak=Math.max(peak,process.memoryUsage.rss())
 minFree=Math.min(minFree,freemem())
 const elapsed=now()-started
 const [final]=await call('board/'+id,teacher)
 const events=people.reduce((a,p)=>a+p.events,0)
 const result={n,joinMs,joined:people.length-1,closed,postsMs:summary(posts),teacherMs:people[0].full,
  teacherSeen:seen.size,studentFullMs:summary(people.slice(1).map(p=>p.full).filter(t=>t!==null)),
  finalFull:people.filter(p=>p.last===n).length,stored:final.posts.length,exact:valid(final.posts),
  events,target,readsMs:summary(reads),pending,peakQueue,bytes,elapsed,peakClientRSS:peak,minAvailableMemory:minFree,errors}
 result.ok=result.exact&&posts.length===n&&result.teacherMs!==null&&result.studentFullMs.count===n&&
   result.finalFull===n+1&&events>0&&events<target&&people.every(p=>p.events===people[0].events)&&
   !pending&&!closed&&!Object.keys(errors).length&&reads.length>=n+1&&reads.length<target+n
 for(const p of people)p.ws.close()
 console.log(JSON.stringify(result))
 return result
}
try{
 await call('login',teacher,{password})
 const results=[]
 for(const n of waves?[200]:[50,100,200]){
   results.push(await round(n))
   writeFileSync(waves?'work/load-waves.json':'work/load-sync.json',JSON.stringify(results,null,2))
   if(results.at(-1).pending)break
   await wait(1000)
 }
 if(results.some(r=>!r.ok))process.exitCode=1
}finally{await pool.destroy();await mf.dispose()}
