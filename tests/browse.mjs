// Isolated local Worker. Replay Edge's observed lazy loads with independent visitors.
import {Log,LogLevel,Miniflare,convertV4MiniflareOptions} from 'miniflare'
import {Pool} from 'undici'
import {randomUUID} from 'node:crypto'
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'

const cfg=JSON.parse(readFileSync('wrangler.json'))
const password=randomUUID(),teacher=randomUUID()
const storage=mkdtempSync('work/browse-r2-')
const mf=new Miniflare(convertV4MiniflareOptions({
 log:new Log(LogLevel.WARN),host:'127.0.0.1',port:0,modules:true,scriptPath:'worker.js',compatibilityDate:cfg.compatibility_date,
 bindings:{TEACHER_PASSWORD:password},durableObjects:{WALL:{className:'Wall',useSQLite:true}},r2Buckets:['IMAGES'],r2Persist:storage
}))
const {origin}=await mf.ready
const pool=new Pool(origin,{connections:100})
const runPython=async(...args)=>(await promisify(execFile)('python',['tests/browse.py',...args],{timeout:90000})).stdout
let cookie='',id
const thumbs=new Map(),interval=750
async function request(path,who,data){
 const headers={origin,'x-visitor':who}
 if(who===teacher&&cookie)headers.cookie=cookie
 let body
 if(data instanceof FormData){
   const req=new Request(origin,{method:'POST',body:data})
   headers['content-type']=req.headers.get('content-type')
   body=Buffer.from(await req.arrayBuffer())
 }else if(data)body=JSON.stringify(data)
 const r=await pool.request({path:'/api/'+path,method:data?'POST':'GET',headers,body})
 const bytes=Buffer.from(await r.body.arrayBuffer())
 if(r.statusCode!==200)throw Error(r.statusCode+' '+bytes.toString().slice(0,600))
 if(path==='login')cookie=[r.headers['set-cookie']].flat()[0].split(';')[0]
 return path.startsWith('thumb/')?bytes:JSON.parse(bytes)
}
async function seed(){
 const dir=mkdtempSync('work/browse-')
 try{
  await runPython('fixtures',dir)
  await request('login',teacher,{password})
  id=await request('boards',teacher,{title:'Local photos'})
  for(let i=0;i<200;i++){
   const form=new FormData()
   form.set('name',String(i))
   form.set('text','我的觀察紀錄')
   for(const [field,width] of [['image',1280],['thumbnail',480]]){
    const bytes=readFileSync(dir+'/'+width+'-'+i+'.jpg')
    if(width===480)thumbs.set(String(i),bytes)
    form.set(field,new Blob([bytes],{type:'image/jpeg'}),'photo.jpg')
   }
   const req=new Request(origin,{method:'POST',body:form})
   const r=await mf.dispatchFetch(origin+'/api/post/'+id,{method:'POST',headers:{origin,'x-visitor':randomUUID(),'content-type':req.headers.get('content-type')},body:Buffer.from(await req.arrayBuffer())})
   if(!r.ok)throw Error(await r.text())
   await r.text()
  }
 }finally{rmSync(dir,{recursive:true,force:true})}
}
function stats(values){
 const a=values.slice().sort((x,y)=>x-y)
 const q=p=>a[Math.ceil(a.length*p)-1]??null
 return {count:a.length,p50:q(.5),p95:q(.95),max:q(1)}
}
async function round(n,steps){
 const start=performance.now(),ms=()=>Math.round(performance.now()-start)
 const errors={},first=[],latency=[],board=[],last=[],late=[],finish=[]
 let bytes=0,missing=0,attempts=0,behind=0
 const fail=e=>{errors[e.message]=(errors[e.message]||0)+1}
 await Promise.all(Array.from({length:n},async()=>{
  const uid=randomUUID(),done=[],pending=new Map()
  let posts
  try{
   posts=(await request('board/'+id,uid)).posts
   assert.equal(posts.length,200)
   assert(posts.every((p,i)=>p.name===String(199-i)&&p.thumbnail))
   board.push(ms())
  }catch(e){fail(e);missing+=20;return}
  async function load(i){
   attempts++
   const post=posts[i],t=ms()
   try{
    const b=await request('thumb/'+id+'/'+post.id,uid)
    bytes+=b.length
    if(!b.equals(thumbs.get(post.name)))throw Error('Image mismatch')
    done[i]=ms()
    latency.push(done[i]-t)
   }catch(e){fail(e)}
  }
  for(const [j,s] of steps.entries()){
   if(j)await wait(Math.max(0,j*interval-ms()))
   for(const i of s.loaded)if(!pending.has(i))pending.set(i,load(i))
  }
  await Promise.all(pending.values())
  const visible=new Set()
  for(const [j,s] of steps.entries())for(const i of s.visible){
   if(visible.has(i))continue
   visible.add(i)
   if(done[i]===undefined)missing++
   else if(j&&done[i]>j*interval)late.push(done[i]-j*interval)
  }
  if(steps[0].visible.every(i=>done[i]!=null))first.push(Math.max(...steps[0].visible.map(i=>done[i])))
  if([...visible].every(i=>done[i]!=null))last.push(Math.max(...[...visible].map(i=>done[i])))
  if([...visible].some(i=>done[i]==null))behind++
  finish.push(ms())
 }))
 const expected=n*new Set(steps.flatMap(s=>s.loaded)).size
 return {n,boardMs:stats(board),firstVisibleMs:stats(first),thumbMs:stats(latency),visibleDownloadedMs:stats(last),
  endMs:stats(finish),lateScrollMs:stats(late),missing,studentsMissing:behind,expected,attempts,bytes,errors,
  ok:missing===0&&first.length===n&&latency.length===expected&&!Object.keys(errors).length}
}
try{
 await seed()
 console.log('Seeded 200 images')
 const steps=JSON.parse(await runPython(origin+'/#join/'+id))
 for(const s of steps)assert(s.visible.every(i=>s.loaded.includes(i)))
 const report={interval,steps,rounds:[]}
 console.log('Edge',steps[0],steps.at(-1))
 for(const n of [50,100,200]){
  const result=await round(n,steps)
  console.log(JSON.stringify(result))
  report.rounds.push(result)
  writeFileSync('work/browse.json',JSON.stringify(report,null,2))
  if(!result.ok)process.exitCode=1
  await wait(1000)
 }
}finally{await pool.destroy();await mf.dispose();rmSync(storage,{recursive:true,force:true})}





