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

export default {
  async fetch(req,env,ctx){
    const url=new URL(req.url)
    const parts=url.pathname.split('/')
    const [,api,action,bid,pid]=parts
    if(req.method==='GET'&&api==='api'&&(action==='image'||action==='thumb')){
      if(parts.length!==5||!bid||!pid)return error('找不到看板',404)
      return serveMedia(action,bid,pid,env,ctx)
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
      return json({...formatBoard(board),posts,cursor,delta,removed})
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
