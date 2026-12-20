import {DurableObject} from 'cloudflare:workers'

const uuidRe=/^[a-f0-9-]{36}$/
const mediaTtl=60,stateTtl=10
const boardEpochs=new Map()
const cacheUrl=path=>new Request('https://soil-wall.cache/'+path)
const mediaPath=(bid,pid,kind)=>cacheUrl('media/'+bid+'/'+pid+'/'+kind)
const statePath=bid=>cacheUrl('state/'+bid)
const edgeCache=()=>typeof caches!=='undefined'?caches.default:null
const bumpEpoch=bid=>boardEpochs.set(bid,(boardEpochs.get(bid)||0)+1)
async function cacheMatch(key){try{return await edgeCache()?.match(key)}catch{return null}}
async function cachePut(key,res){try{await edgeCache()?.put(key,res)}catch{}}
async function cacheDelete(key){try{await edgeCache()?.delete(key)}catch{}}

async function isBoardReadable(bid,env){
  const epoch=boardEpochs.get(bid)||0
  const hit=await cacheMatch(statePath(bid))
  if(hit)return (await hit.text())==='1'
  const readable=await env.WALL.getByName('soil-wall-v1').isReadable(bid)
  if((boardEpochs.get(bid)||0)===epoch)
    await cachePut(statePath(bid),new Response(readable?'1':'0',{headers:{'Cache-Control':'public, max-age='+stateTtl}}))
  return readable
}

async function serveMedia(kind,bid,pid,env,ctx){
  if(!uuidRe.test(bid)||!uuidRe.test(pid))return error('找不到看板',404)
  if(!await isBoardReadable(bid,env))return error('看板已收起',404)
  const key=mediaPath(bid,pid,kind)
  const hit=await cacheMatch(key)
  if(hit){
    const headers=new Headers(hit.headers)
    headers.set('Cache-Control','private, max-age='+mediaTtl)
    headers.set('X-Media-Cache','HIT')
    return new Response(hit.body,{headers})
  }
  const obj=await env.IMAGES.get(bid+'/'+pid+(kind==='thumb'?'.thumb':''))
  if(!obj)return error('圖片不存在',404)
  const bytes=await obj.arrayBuffer()
  const contentType=obj.httpMetadata?.contentType||'application/octet-stream'
  const baseHeaders={'Content-Type':contentType,'Content-Length':String(bytes.byteLength),'X-Content-Type-Options':'nosniff'}
  const cachePromise=cachePut(key,new Response(bytes,{headers:{...baseHeaders,'Cache-Control':'public, max-age='+mediaTtl}}))
  if(ctx?.waitUntil)ctx.waitUntil(cachePromise)
  else await cachePromise
  return new Response(bytes,{headers:{...baseHeaders,'Cache-Control':'private, max-age='+mediaTtl,'X-Media-Cache':'MISS'}})
}

const summarySchema={
  type:'object',
  properties:{
    themes:{type:'array',items:{type:'object',properties:{title:{type:'string'},summary:{type:'string'},count:{type:'integer'}},required:['title','summary','count']}},
    misconceptions:{type:'array',items:{type:'string'}},
    questions:{type:'array',items:{type:'string'}}
  },
  required:['themes','misconceptions','questions']
}

const organizeSchema={
  type:'object',
  properties:{
    groups:{
      type:'array',
      items:{
        type:'object',
        properties:{
          title:{type:'string'},
          indices:{type:'array',items:{type:'integer'}}
        },
        required:['title','indices']
      }
    }
  },
  required:['groups']
}
const notesSchema={
  type:'object',
  properties:{
    headline:{type:'string'},
    highlights:{type:'array',items:{type:'string'}},
    pollSummary:{type:'array',items:{type:'string'}},
    commentHighlights:{type:'array',items:{type:'string'}},
    nextSteps:{type:'array',items:{type:'string'}},
    shareText:{type:'string'}
  },
  required:['headline','highlights','pollSummary','commentHighlights','nextSteps','shareText']
}

async function callGeminiJson(env,systemInstruction,input,schema){
  const base=(env.GEMINI_API_BASE||'https://generativelanguage.googleapis.com').replace(/\/$/,'')
  const model=env.GEMINI_MODEL||'gemini-3.5-flash-lite'
  let res
  try{
    res=await fetch(base+'/v1/interactions',{
      method:'POST',
      headers:{'x-goog-api-key':env.GEMINI_API_KEY,'Content-Type':'application/json'},
      signal:AbortSignal.timeout(25000),
      body:JSON.stringify({
        model,
        store:false,
        system_instruction:systemInstruction,
        input,
        response_format:{type:'text',mime_type:'application/json',schema}
      })
    })
  }catch{return {status:504,error:'AI 服務連線逾時，請稍後再試'}}
  if(!res.ok){
    if(res.status===429)return {status:429,error:'AI 呼叫額度暫時已滿，請稍後再試'}
    return {status:502,error:'AI 服務暫時無法回應（HTTP '+res.status+'）'}
  }
  try{
    const data=await res.json()
    const steps=(data.steps||[]).filter(s=>s.type==='model_output')
    const raw=steps.at(-1)?.content?.filter(c=>c.type==='text').map(c=>c.text).join('')||''
    return {ok:true,data:JSON.parse(raw)}
  }catch{return {status:502,error:'AI 回傳格式異常，請重試'}}
}

async function runAiSummary(bid,req,env){
  const url=new URL(req.url)
  if(req.headers.get('Origin')!==url.origin)return error('來源不符',403)
  if(!env.GEMINI_API_KEY)return error('尚未設定 GEMINI_API_KEY',400)
  const session=req.headers.get('Cookie')?.match(/(?:^|; )soilwall=([a-f0-9-]+)/)?.[1]
  const payload=await env.WALL.getByName('soil-wall-v1').getSummaryInput(session||'',bid)
  if(payload.status)return error(payload.error,payload.status)
  if(!payload.lines.length)return error('目前沒有可分析的文字貼文或投票')
  const input=`看板標題：${payload.title}\n${payload.info?'說明：'+payload.info+'\n':''}貼文共 ${payload.lines.length} 則（已去識別化，不含姓名）：\n${payload.lines.join('\n')}`
  const out=await callGeminiJson(
    env,
    '你是臺灣課堂協作學習牆的教學助理，請用簡潔自然的臺灣繁體中文彙整匿名學生貼文。themes 列出 2–4 個主要觀點（title 短標、summary 一句話、count 約略則數）；misconceptions 列出 0–3 個值得澄清的迷思、盲點或觀點差異；questions 列出 2 個適合老師立刻拋給全班討論的開放式追問。勿編造貼文未出現的數據，勿猜測學生身分。',
    input,
    summarySchema
  )
  if(!out.ok)return error(out.error,out.status)
  const parsed=out.data
  if(!Array.isArray(parsed?.themes)||!Array.isArray(parsed?.misconceptions)||!Array.isArray(parsed?.questions))
    return error('AI 回傳格式異常，請重試',502)
  return json({
    themes:parsed.themes.slice(0,5).map(t=>({title:cut(t?.title,40),summary:cut(t?.summary,200),count:Number(t?.count)||0})),
    misconceptions:parsed.misconceptions.slice(0,4).map(x=>cut(x,200)).filter(Boolean),
    questions:parsed.questions.slice(0,3).map(x=>cut(x,200)).filter(Boolean),
    analyzed:payload.lines.length,
    truncated:payload.truncated
  })
}

async function runAiOrganize(bid,req,env){
  const url=new URL(req.url)
  if(req.headers.get('Origin')!==url.origin)return error('來源不符',403)
  if(!env.GEMINI_API_KEY)return error('尚未設定 GEMINI_API_KEY',400)
  const session=req.headers.get('Cookie')?.match(/(?:^|; )soilwall=([a-f0-9-]+)/)?.[1]
  const payload=await env.WALL.getByName('soil-wall-v1').getOrganizeInput(session||'',bid)
  if(payload.status)return error(payload.error,payload.status)
  if(payload.items.length<2)return error('至少需有 2 則貼文才能建議分類')
  const lines=payload.items.map(it=>`${it.idx}: ${it.label}`).join('\n')
  const input=`看板標題：${payload.title}\n以下為 ${payload.items.length} 則匿名貼文（以編號表示）：\n${lines}`
  const out=await callGeminiJson(
    env,
    '你是臺灣課堂協作學習牆的整理助理。請依內容主題將匿名貼文分成 3–5 個清楚的群組（若貼文少於 5 則可分 2–3 組）。title 用簡短易懂的臺灣繁體中文（最多 16 字）；indices 填入對應的貼文編號，每則盡量歸入最適合的一組且不重複。勿猜測學生身分。',
    input,
    organizeSchema
  )
  if(!out.ok)return error(out.error,out.status)
  if(!Array.isArray(out.data?.groups)||!out.data.groups.length)
    return error('AI 回傳格式異常，請重試',502)
  const byIdx=new Map(payload.items.map(it=>[it.idx,it]))
  const used=new Set(),groups=[]
  for(const g of out.data.groups.slice(0,8)){
    const title=cut(g?.title,40)
    if(!title)continue
    const items=[]
    for(const num of Array.isArray(g?.indices)?g.indices:[]){
      const it=byIdx.get(Number(num))
      if(it&&!used.has(it.id)){used.add(it.id);items.push({id:it.id,preview:it.label})}
    }
    if(items.length)groups.push({title,items})
  }
  const leftover=payload.items.filter(it=>!used.has(it.id)).map(it=>({id:it.id,preview:it.label}))
  if(leftover.length)groups.push({title:'其他',items:leftover})
  if(!groups.length)return error('無法產生有效分類，請重試',502)
  return json({groups,total:payload.items.length,truncated:payload.truncated})
}

async function runAiApplyOrganize(bid,req,env){
  const url=new URL(req.url)
  if(req.headers.get('Origin')!==url.origin)return error('來源不符',403)
  let body={}
  try{body=await req.json()}catch{return error('格式錯誤')}
  const session=req.headers.get('Cookie')?.match(/(?:^|; )soilwall=([a-f0-9-]+)/)?.[1]
  const out=await env.WALL.getByName('soil-wall-v1').applyOrganize(session||'',bid,body)
  if(out.status)return error(out.error,out.status)
  // Copy R2 images independently so archiving/deleting the source board never breaks the new board.
  if(out.copies.length){
    await Promise.allSettled(out.copies.map(async c=>{
      const copyKey=async(from,to)=>{
        const obj=await env.IMAGES.get(from)
        if(!obj)return
        await env.IMAGES.put(to,obj.body,{httpMetadata:{contentType:obj.httpMetadata?.contentType||'application/octet-stream'}})
      }
      await copyKey(c.from,c.to)
      if(c.thumb)await copyKey(c.from+'.thumb',c.to+'.thumb')
    }))
  }
  return json({boardId:out.boardId})
}

async function runAiNotes(bid,req,env){
  const url=new URL(req.url)
  if(req.headers.get('Origin')!==url.origin)return error('來源不符',403)
  if(!env.GEMINI_API_KEY)return error('尚未設定 GEMINI_API_KEY',400)
  const session=req.headers.get('Cookie')?.match(/(?:^|; )soilwall=([a-f0-9-]+)/)?.[1]
  const payload=await env.WALL.getByName('soil-wall-v1').getNotesInput(session||'',bid)
  if(payload.status)return error(payload.error,payload.status)
  if(!payload.lines.length)return error('目前沒有可彙整的貼文、投票或留言')
  const input=`看板標題：${payload.title}\n${payload.info?'說明：'+payload.info+'\n':''}貼文共 ${payload.totalPosts} 則（已去識別化，不含姓名）｜投票 ${payload.pollsCount} 則｜留言 ${payload.commentsCount} 則：\n${payload.lines.join('\n')}`
  const out=await callGeminiJson(
    env,
    '你是臺灣課堂協作學習牆的課後整理助理，請用溫暖清楚的臺灣繁體中文產出一份可直接貼進簡報、課程群組或 Email 的課後教學紀錄。headline 用一句話總結本堂重點；highlights 整理 3–5 條主要討論成果（若有分欄請標示欄名）；pollSummary 摘要投票結果（無投票回傳空陣列）；commentHighlights 精選 0–3 則有價值的延伸留言重點（無留言回傳空陣列）；nextSteps 列出 2 條下週銜接或複習建議；shareText 寫成一段適合直接傳給全班或貼進課程公告的簡潔純文字（無 Markdown 符號、約 120–260 字）。勿編造數據、勿猜測學生身分。',
    input,
    notesSchema
  )
  if(!out.ok)return error(out.error,out.status)
  const d=out.data
  if(!d||typeof d.headline!=='string'||!Array.isArray(d.highlights)||!Array.isArray(d.pollSummary)||!Array.isArray(d.commentHighlights)||!Array.isArray(d.nextSteps)||typeof d.shareText!=='string')
    return error('AI 回傳格式異常，請重試',502)
  return json({
    headline:cut(d.headline,160),
    highlights:d.highlights.slice(0,6).map(x=>cut(x,220)).filter(Boolean),
    pollSummary:d.pollSummary.slice(0,5).map(x=>cut(x,220)).filter(Boolean),
    commentHighlights:d.commentHighlights.slice(0,4).map(x=>cut(x,200)).filter(Boolean),
    nextSteps:d.nextSteps.slice(0,4).map(x=>cut(x,200)).filter(Boolean),
    shareText:cut(d.shareText,900),
    analyzed:payload.lines.length,
    pollsCount:payload.pollsCount,
    commentsCount:payload.commentsCount,
    truncated:payload.truncated
  })
}

export default {
  async fetch(req,env,ctx){
    const url=new URL(req.url)
    const parts=url.pathname.split('/')
    const [,api,action,bid,pid]=parts
    if(req.method==='GET'&&api==='api'&&(action==='image'||action==='thumb')){
      if(parts.length!==5||!bid||!pid)return error('找不到看板',404)
      return serveMedia(action,bid,pid,env,ctx)
    }
    if(req.method==='POST'&&api==='api'&&(action==='ai-summary'||action==='ai-organize'||action==='ai-apply-organize'||action==='ai-notes')){
      if(parts.length!==4||!bid||!uuidRe.test(bid))return error('找不到看板',404)
      if(action==='ai-summary')return runAiSummary(bid,req,env)
      if(action==='ai-organize')return runAiOrganize(bid,req,env)
      if(action==='ai-notes')return runAiNotes(bid,req,env)
      return runAiApplyOrganize(bid,req,env)
    }
    const res=await env.WALL.getByName('soil-wall-v1').fetch(req)
    if(req.method==='POST'&&api==='api'&&res.ok&&bid&&uuidRe.test(bid)){
      if(action==='manage'){
        bumpEpoch(bid)
        await cacheDelete(statePath(bid))
      }else if(action==='remove'&&pid&&uuidRe.test(pid)){
        await Promise.all([cacheDelete(mediaPath(bid,pid,'image')),cacheDelete(mediaPath(bid,pid,'thumb'))])
      }
    }
    return res
  }
}
const json=(value,status=200,headers={})=>Response.json(value,{status,headers:{'Cache-Control':'no-store',...headers}})
const error=(msg,status=400)=>json({error:msg},status)
const id=()=>crypto.randomUUID()
const cut=(v,n)=>typeof v==='string'?v.trim().slice(0,n):''
const parseCols=raw=>{try{const a=JSON.parse(raw||'[]');return Array.isArray(a)?a.filter(c=>c&&typeof c.id==='string'&&typeof c.title==='string'):[]}catch{return []}}
const cleanCols=raw=>{
  if(!Array.isArray(raw))return []
  const seen=new Set(),out=[]
  for(const item of raw){
    if(out.length>=12)break
    const title=cut(typeof item==='string'?item:item?.title,40)
    if(!title)continue
    const cid=typeof item==='object'&&uuidRe.test(item?.id||'')&&!seen.has(item.id)?item.id:id()
    seen.add(cid);out.push({id:cid,title})
  }
  return out
}
const cleanPoll=raw=>{
  try{
    const arr=typeof raw==='string'?JSON.parse(raw):raw
    if(!Array.isArray(arr))return null
    const opts=arr.map(t=>cut(typeof t==='string'?t:t?.text,80)).filter(Boolean).slice(0,6)
    return opts.length>=2?{options:opts.map(text=>({id:id(),text,votes:[]}))}:null
  }catch{return null}
}
const formatBoard=row=>({...row,layout:row.layout==='columns'?'columns':'wall',columns:row.layout==='columns'?parseCols(row.columns):[]})

export class Wall extends DurableObject {
  constructor(ctx,env){
    super(ctx,env)
    this.query=(sql,...args)=>ctx.storage.sql.exec(sql,...args).toArray()
    this.query('CREATE TABLE IF NOT EXISTS boards (id TEXT PRIMARY KEY,title TEXT,info TEXT,state TEXT,layout TEXT DEFAULT \'wall\',columns TEXT DEFAULT \'[]\')')
    const cols=this.query('PRAGMA table_info(boards)').map(r=>r.name)
    if(!cols.includes('layout'))this.query("ALTER TABLE boards ADD COLUMN layout TEXT DEFAULT 'wall'")
    if(!cols.includes('columns'))this.query("ALTER TABLE boards ADD COLUMN columns TEXT DEFAULT '[]'")
    this.query('CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY,board TEXT,owner TEXT,body TEXT)')
    this.query('CREATE INDEX IF NOT EXISTS by_board ON posts(board)')
    this.query('CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY AUTOINCREMENT,board TEXT,post TEXT UNIQUE)')
    this.query('CREATE INDEX IF NOT EXISTS by_sequence ON changes(board,seq)')
    this.query('CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY,expires INTEGER)')
    this.failures=new Map()
    this.batches=new Map()
  }
  isReadable(bid){
    const board=this.query('SELECT state FROM boards WHERE id=?',bid||'')[0]
    return !!board&&!['archived','trash'].includes(board.state)
  }
  getSummaryInput(session,bid){
    const teacher=session&&this.query('SELECT expires FROM sessions WHERE token=?',session)[0]?.expires>Date.now()
    if(!teacher)return {status:401,error:'請重新登入教師端'}
    const board=this.query('SELECT * FROM boards WHERE id=?',bid||'')[0]
    if(!board)return {status:404,error:'找不到看板'}
    if(['archived','trash'].includes(board.state))return {status:404,error:'看板已收起'}
    const colMap=new Map((board.layout==='columns'?parseCols(board.columns):[]).map(c=>[c.id,c.title]))
    const rows=this.query('SELECT body FROM posts WHERE board=? ORDER BY rowid DESC LIMIT 201',bid)
    const lines=[]
    for(const r of rows.slice(0,200)){
      const body=JSON.parse(r.body)
      const parts=[]
      if(body.col&&colMap.has(body.col))parts.push('['+colMap.get(body.col)+']')
      if(body.text)parts.push(cut(body.text,300))
      if(body.poll?.options?.length)parts.push('投票：'+body.poll.options.map(o=>o.text+'('+o.votes.length+'票)').join('／'))
      if(parts.length)lines.push('- '+parts.join(' '))
    }
    return {title:board.title,info:board.info||'',lines,truncated:rows.length>200}
  }
  getOrganizeInput(session,bid){
    const teacher=session&&this.query('SELECT expires FROM sessions WHERE token=?',session)[0]?.expires>Date.now()
    if(!teacher)return {status:401,error:'請重新登入教師端'}
    const board=this.query('SELECT * FROM boards WHERE id=?',bid||'')[0]
    if(!board)return {status:404,error:'找不到看板'}
    if(['archived','trash'].includes(board.state))return {status:404,error:'看板已收起'}
    const rows=this.query('SELECT id,body FROM posts WHERE board=? ORDER BY rowid DESC LIMIT 201',bid)
    const items=[]
    rows.slice(0,200).forEach((r,i)=>{
      const body=JSON.parse(r.body)
      const label=body.text?cut(body.text,160):(body.poll?.options?.length?'投票：'+body.poll.options.map(o=>o.text).join('／'):(body.image?'（圖片貼文）':''))
      if(label)items.push({idx:i+1,id:r.id,label})
    })
    return {title:board.title,items,truncated:rows.length>200}
  }
  applyOrganize(session,bid,data){
    const teacher=session&&this.query('SELECT expires FROM sessions WHERE token=?',session)[0]?.expires>Date.now()
    if(!teacher)return {status:401,error:'請重新登入教師端'}
    const board=this.query('SELECT * FROM boards WHERE id=?',bid||'')[0]
    if(!board)return {status:404,error:'找不到看板'}
    if(['archived','trash'].includes(board.state))return {status:404,error:'看板已收起'}
    const rawGroups=Array.isArray(data?.groups)?data.groups:[]
    const rows=new Map(this.query('SELECT id,owner,body FROM posts WHERE board=?',bid).map(r=>[r.id,r]))
    const columns=[],assigned=new Map()
    for(const g of rawGroups.slice(0,12)){
      const title=cut(g?.title,40)
      if(!title)continue
      const cid=id()
      columns.push({id:cid,title})
      for(const pid of Array.isArray(g?.postIds)?g.postIds:[]){
        if(rows.has(pid)&&!assigned.has(pid))assigned.set(pid,cid)
      }
    }
    if(!columns.length)return {status:400,error:'請至少保留一個欄位'}
    const newBid=id()
    const newTitle=cut(data?.title,100)||(board.title+'（AI 分類）').slice(0,100)
    this.query('INSERT INTO boards(id,title,info,state,layout,columns) VALUES(?,?,?,?,?,?)',newBid,newTitle,board.info||'','open','columns',JSON.stringify(columns))
    const copies=[]
    for(const [pid,row] of rows.entries()){
      const body=JSON.parse(row.body)
      body.col=assigned.get(pid)||columns[0].id
      const newPid=id()
      this.query('INSERT INTO posts VALUES(?,?,?,?)',newPid,newBid,row.owner,JSON.stringify(body))
      if(body.image)copies.push({from:bid+'/'+pid,to:newBid+'/'+newPid,thumb:!!body.thumbnail})
    }
    return {boardId:newBid,copies}
  }
  getNotesInput(session,bid){
    const teacher=session&&this.query('SELECT expires FROM sessions WHERE token=?',session)[0]?.expires>Date.now()
    if(!teacher)return {status:401,error:'請重新登入教師端'}
    const board=this.query('SELECT * FROM boards WHERE id=?',bid||'')[0]
    if(!board)return {status:404,error:'找不到看板'}
    if(['archived','trash'].includes(board.state))return {status:404,error:'看板已收起'}
    const colMap=new Map((board.layout==='columns'?parseCols(board.columns):[]).map(c=>[c.id,c.title]))
    const rows=this.query('SELECT body FROM posts WHERE board=? ORDER BY rowid DESC LIMIT 201',bid)
    const lines=[]
    let pollsCount=0,commentsCount=0,commentBudget=30
    for(const r of rows.slice(0,200)){
      const body=JSON.parse(r.body)
      const parts=[]
      if(body.col&&colMap.has(body.col))parts.push('['+colMap.get(body.col)+']')
      if(body.likes?.length)parts.push('(讚'+body.likes.length+')')
      if(body.text)parts.push(cut(body.text,250))
      if(body.poll?.options?.length){
        pollsCount++
        const total=body.poll.options.reduce((s,o)=>s+o.votes.length,0)
        parts.push('投票(共'+total+'票)：'+body.poll.options.map(o=>o.text+'('+o.votes.length+'票)').join('／'))
      }
      if(Array.isArray(body.comments)&&body.comments.length){
        commentsCount+=body.comments.length
        if(commentBudget>0){
          const pick=body.comments.slice(-Math.min(3,commentBudget)).map(c=>cut(c,120)).filter(Boolean)
          commentBudget-=pick.length
          if(pick.length)parts.push('留言：'+pick.join(' | '))
        }
      }
      if(parts.length)lines.push('- '+parts.join(' '))
    }
    return {title:board.title,info:board.info||'',totalPosts:Math.min(rows.length,200),pollsCount,commentsCount,lines,truncated:rows.length>200}
  }
  notify(board,post){
    if(post)this.query('INSERT OR REPLACE INTO changes(board,post) VALUES(?,?)',board,post)
    // Preserve each change in SQLite, but send a single wake-up per burst.
    if(!post)return this.broadcast(board)
    const batch=this.batches.get(board)
    if(batch){batch.dirty=true;return}
    if(!this.ctx.getWebSockets(board).length)return
    this.broadcast(board)
    const state={dirty:false}
    this.batches.set(board,state)
    this.ctx.waitUntil(this.flush(board,state))
  }
  async flush(board,state){
    try{
      do{
        state.dirty=false
        await new Promise(resolve=>setTimeout(resolve,750))
        if(!state.dirty)return
        this.broadcast(board)
      }while(this.ctx.getWebSockets(board).length)
    }finally{this.batches.delete(board)}
  }
  broadcast(board){
    for(const socket of this.ctx.getWebSockets(board)) {
      try{socket.send('refresh')}catch{}
    }
  }
  async fetch(req){
    const url=new URL(req.url)
    const [,api,action,bid,pid]=url.pathname.split('/')
    const write=req.method==='POST'
    if(api!=='api'||(!write&&req.method!=='GET'))return error('無此操作',404)
    if((write||action==='live') && req.headers.get('Origin')!==url.origin)return error('來源不符',403)
    const session=req.headers.get('Cookie')?.match(/(?:^|; )soilwall=([a-f0-9-]+)/)?.[1]
    const teacher=session&&this.query('SELECT expires FROM sessions WHERE token=?',session)[0]?.expires>Date.now()
    const owner=req.headers.get('X-Visitor')
    const denied=()=>error('請重新登入教師端',401)
    if(write&&Number(req.headers.get('Content-Length'))>3300000)return error('檔案過大')
    let data={}
    if(write){
      try{
        data=action==='post'?Object.fromEntries(await req.formData()):await req.json()
        if(!data||typeof data!=='object')return error('格式錯誤')
      }catch{return error('格式錯誤')}
    }
    if(write&&action==='login'){
      const ip=req.headers.get('CF-Connecting-IP')||'local'
      const f=this.failures.get(ip)
      if(f?.until>Date.now()&&f.count>=8)return error('請稍後再試',429)
      if(!this.env.TEACHER_PASSWORD||data.password!==this.env.TEACHER_PASSWORD){
        this.failures.set(ip,f?.until>Date.now()?{...f,count:f.count+1}:{count:1,until:Date.now()+60000})
        return error('密碼不正確',401)
      }
      this.failures.delete(ip)
      const token=id()
      this.query('DELETE FROM sessions WHERE expires<=?',Date.now())
      this.query('INSERT INTO sessions VALUES(?,?)',token,Date.now()+43200000)
      return json(true,200,{'Set-Cookie':'soilwall='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200'+(url.protocol==='https:'?'; Secure':'')})
    }
    if(write&&action==='logout'){this.query('DELETE FROM sessions WHERE token=?',session||'');return json(true,200,{'Set-Cookie':'soilwall=; Path=/; Max-Age=0'})}
    if(action==='boards'){
      if(!teacher)return denied()
      if(!write)return json(this.query('SELECT *, (SELECT count(*) FROM posts WHERE board=boards.id) AS total FROM boards ORDER BY rowid DESC').map(formatBoard))
      const key=id(),title=cut(data.title,100)
      if(!title)return error('請輸入標題')
      const layout=data.layout==='columns'?'columns':'wall'
      let columns=[]
      if(layout==='columns'){
        columns=cleanCols(data.columns)
        if(!columns.length)columns=['欄位 1','欄位 2','欄位 3'].map(t=>({id:id(),title:t}))
      }
      this.query('INSERT INTO boards(id,title,info,state,layout,columns) VALUES(?,?,?,?,?,?)',key,title,cut(data.info,300),'open',layout,JSON.stringify(columns))
      return json(key)
    }
    const board=this.query('SELECT * FROM boards WHERE id=?',bid||'')[0]
    if(!board)return error('找不到看板',404)
    if(write&&action==='manage'){
      if(!teacher)return denied()
      if(data.copy){
        const key=id(),layout=board.layout==='columns'?'columns':'wall'
        const copied=layout==='columns'?parseCols(board.columns).map(c=>({id:id(),title:c.title})):[]
        this.query('INSERT INTO boards(id,title,info,state,layout,columns) VALUES(?,?,?,?,?,?)',key,board.title+'（副本）',board.info,'open',layout,JSON.stringify(copied))
      }else if(Array.isArray(data.columns)){
        if(board.layout!=='columns')return error('此看板不是分欄版面')
        const next=cleanCols(data.columns)
        if(!next.length)return error('請至少保留一個欄位')
        this.query('UPDATE boards SET columns=? WHERE id=?',JSON.stringify(next),bid)
        const valid=new Set(next.map(c=>c.id))
        const rows=this.query('SELECT id,body FROM posts WHERE board=?',bid)
        for(const r of rows){
          const body=JSON.parse(r.body)
          if(!valid.has(body.col)){
            body.col=next[0].id
            this.query('UPDATE posts SET body=? WHERE id=?',JSON.stringify(body),r.id)
            this.query('INSERT OR REPLACE INTO changes(board,post) VALUES(?,?)',bid,r.id)
          }
        }
      }else if(data.title?.trim?.()){
        this.query('UPDATE boards SET title=?,info=? WHERE id=?',cut(data.title,100),cut(data.info,300),bid)
      }else if(['open','closed','archived','trash'].includes(data.state)){
        this.query('UPDATE boards SET state=? WHERE id=?',data.state,bid)
      }else return error('設定無效')
      this.notify(bid)
      return json(true)
    }
    if(['archived','trash'].includes(board.state))return error('看板已收起',404)
    if(action==='live'&&req.headers.get('Upgrade')==='websocket'){
      const [client,server]=Object.values(new WebSocketPair())
      this.ctx.acceptWebSocket(server,[bid])
      return new Response(null,{status:101,webSocket:client})
    }
    if(action==='board'&&!write){
      const cursor=this.query('SELECT max(seq) AS n FROM changes WHERE board=?',bid)[0].n||0
      const since=Number(url.searchParams.get('since'))
      const delta=url.searchParams.has('since')&&Number.isSafeInteger(since)&&since>=0&&since<=cursor
      const rows=delta?this.query(`SELECT c.post,p.rowid AS position,p.id,p.owner,p.body
        FROM changes c LEFT JOIN posts p ON c.post=p.id AND c.board=p.board
        WHERE c.board=? AND c.seq>?`,bid,since):
        this.query('SELECT rowid AS position,* FROM posts WHERE board=? ORDER BY rowid DESC',bid)
      const removed=rows.filter(r=>!r.id).map(r=>r.post)
      const posts=rows.filter(r=>r.id).map(row=>{
        const {likes,poll,...body}=JSON.parse(row.body)
        const out={...body,id:row.id,position:row.position,mine:row.owner===owner,likes:likes.length,liked:likes.includes(owner)}
        if(poll)out.poll={options:poll.options.map(o=>({id:o.id,text:o.text,votes:o.votes.length,voted:o.votes.includes(owner)}))}
        return out
      })
      return json({...formatBoard(board),posts,cursor,delta,removed,...(teacher&&this.env.GEMINI_API_KEY?{ai:true}:{})})
    }
    if((action==='image'||action==='thumb')&&!write&&pid){
      const obj=await this.env.IMAGES.get(bid+'/'+pid+(action==='thumb'?'.thumb':''))
      return obj?new Response(obj.body,{headers:{'Content-Type':obj.httpMetadata.contentType,'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store'}}):error('圖片不存在',404)
    }
    if(!write||!owner||!/^[a-f0-9-]{36}$/.test(owner))return error('訪客識別失效',403)
    if(board.state!=='open'&&!(teacher&&(action==='remove'||action==='move')))return error('目前停止投稿',403)
    const text=cut(data.text,1000)
    const key=action==='post'?id():pid
    const cols=board.layout==='columns'?parseCols(board.columns):[]
    if(action==='post'){
      const hasPoll=data.poll!==undefined&&data.poll!==''
      const poll=hasPoll?cleanPoll(data.poll):null
      if(hasPoll&&!poll)return error('投票至少需 2 個有效選項')
      const file=poll?null:data.image,thumb=poll?null:data.thumbnail
      if(thumb&&(!file||thumb.type!=='image/jpeg'||!thumb.size||thumb.size>131072))return error('縮圖格式或大小不符')
      if(!text&&!file&&!poll)return error('請加入內容')
      if(file){
        if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size>3145728)return error('請選擇 3 MB 內的 JPG、PNG 或 WebP')
        const path=bid+'/'+key
        try{
          // Wait for both writes before cleanup, even when one fails early.
          const put=async(name,part)=>this.env.IMAGES.put(name,part.stream(),{httpMetadata:{contentType:part.type}})
          const writes=[put(path,file)]
          if(thumb)writes.push(put(path+'.thumb',thumb))
          const saved=await Promise.allSettled(writes)
          if(saved.some(r=>r.status==='rejected'))throw Error('image storage failed')
        }catch{
          await this.env.IMAGES.delete(thumb?[path,path+'.thumb']:path)
          return error('照片儲存失敗，請稍後再試。',503)
        }
        if(this.query('SELECT state FROM boards WHERE id=?',bid)[0].state!=='open'){
          await this.env.IMAGES.delete(thumb?[path,path+'.thumb']:path)
          return error('已停止投稿',403)
        }
      }
      const col=cols.length?(cols.some(c=>c.id===data.col)?data.col:cols[0].id):undefined
      const postBody={text,name:cut(data.name,32)||'匿名',image:!!file,thumbnail:!!thumb,likes:[],comments:[]}
      if(col)postBody.col=col
      if(poll)postBody.poll=poll
      this.query('INSERT INTO posts VALUES(?,?,?,?)',key,bid,owner,JSON.stringify(postBody))
    }else{
      const row=this.query('SELECT * FROM posts WHERE board=? AND id=?',bid,pid||'')[0]
      if(!row)return error('貼文不存在',404)
      const body=JSON.parse(row.body)
      if(action==='remove'&&(teacher||row.owner===owner)){
        this.query('DELETE FROM posts WHERE id=?',pid)
        this.notify(bid,pid)
        if(body.image){
          const path=bid+'/'+pid
          await this.env.IMAGES.delete(body.thumbnail?[path,path+'.thumb']:path)
        }
        return json(true)
      }
      if(action==='move'&&(teacher||(board.state==='open'&&row.owner===owner))){
        if(!cols.length||!cols.some(c=>c.id===data.col))return error('找不到目標欄位')
        body.col=data.col
      }
      else if(action==='vote'){
        if(!body.poll||!body.poll.options.some(o=>o.id===data.option))return error('找不到投票選項')
        const already=body.poll.options.find(o=>o.id===data.option).votes.includes(owner)
        for(const o of body.poll.options)o.votes=o.votes.filter(x=>x!==owner)
        if(!already)body.poll.options.find(o=>o.id===data.option).votes.push(owner)
      }
      else if(action==='edit'&&owner===row.owner&&(text||body.image||body.poll))body.text=text
      else if(action==='like')body.likes=body.likes.includes(owner)?body.likes.filter(x=>x!==owner):[...body.likes,owner]
      else if(action==='comment'&&text&&body.comments.length<100)body.comments.push(text.slice(0,300))
      else return error('無法執行此操作',403)
      this.query('UPDATE posts SET body=? WHERE id=?',JSON.stringify(body),pid)
    }
    this.notify(bid,key)
    return json(true)
  }
}
