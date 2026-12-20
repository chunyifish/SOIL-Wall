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

export class Wall extends DurableObject {
  constructor(ctx,env){
    super(ctx,env)
    this.query=(sql,...args)=>ctx.storage.sql.exec(sql,...args).toArray()
    this.query('CREATE TABLE IF NOT EXISTS boards (id TEXT PRIMARY KEY,title TEXT,info TEXT,state TEXT)')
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
      if(!write)return json(this.query('SELECT *, (SELECT count(*) FROM posts WHERE board=boards.id) AS total FROM boards ORDER BY rowid DESC'))
      const key=id(),title=cut(data.title,100)
      if(!title)return error('請輸入標題')
      this.query('INSERT INTO boards VALUES(?,?,?,?)',key,title,cut(data.info,300),'open')
      return json(key)
    }
    const board=this.query('SELECT * FROM boards WHERE id=?',bid||'')[0]
    if(!board)return error('找不到看板',404)
    if(write&&action==='manage'){
      if(!teacher)return denied()
      if(data.copy){
        const key=id()
        this.query('INSERT INTO boards VALUES(?,?,?,?)',key,board.title+'（副本）',board.info,'open')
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
        const {likes,...body}=JSON.parse(row.body)
        return {...body,id:row.id,position:row.position,mine:row.owner===owner,likes:likes.length,liked:likes.includes(owner)}
      })
      return json({...board,posts,cursor,delta,removed})
    }
    if((action==='image'||action==='thumb')&&!write&&pid){
      const obj=await this.env.IMAGES.get(bid+'/'+pid+(action==='thumb'?'.thumb':''))
      return obj?new Response(obj.body,{headers:{'Content-Type':obj.httpMetadata.contentType,'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store'}}):error('圖片不存在',404)
    }
    if(!write||!owner||!/^[a-f0-9-]{36}$/.test(owner))return error('訪客識別失效',403)
    if(board.state!=='open'&&!(teacher&&action==='remove'))return error('目前停止投稿',403)
    const text=cut(data.text,1000)
    const key=action==='post'?id():pid
    if(action==='post'){
      const file=data.image,thumb=data.thumbnail
      if(thumb&&(!file||thumb.type!=='image/jpeg'||!thumb.size||thumb.size>131072))return error('縮圖格式或大小不符')
      if(!text&&!file)return error('請加入內容')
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
      this.query('INSERT INTO posts VALUES(?,?,?,?)',key,bid,owner,JSON.stringify({text,name:cut(data.name,32)||'匿名',image:!!file,thumbnail:!!thumb,likes:[],comments:[]}))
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
      if(action==='edit'&&owner===row.owner&&(text||body.image))body.text=text
      else if(action==='like')body.likes=body.likes.includes(owner)?body.likes.filter(x=>x!==owner):[...body.likes,owner]
      else if(action==='comment'&&text&&body.comments.length<100)body.comments.push(text.slice(0,300))
      else return error('無法執行此操作',403)
      this.query('UPDATE posts SET body=? WHERE id=?',JSON.stringify(body),pid)
    }
    this.notify(bid,key)
    return json(true)
  }
}
