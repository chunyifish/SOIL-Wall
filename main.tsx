/// <reference types="vite/client" />
import {useEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {QRCodeSVG} from 'qrcode.react'
import {Sprout,BookOpen,Leaf,Cloud,Sun,Mountain,Feather,Heart,ImagePlus,Plus,Maximize,QrCode} from 'lucide-react'
import './wall.css'
import {boardSync} from './sync'
import {preparePhoto} from './photos'

type Board={id:string,title:string,info:string,state:string,total:number}
type Post={id:string,name:string,text:string,image:boolean,thumbnail?:boolean,mine:boolean,likes:number,liked:boolean,comments:string[]}
const visitor=localStorage.wallVisitor ||= crypto.randomUUID()
const [mode,key]=location.hash.slice(1).split('/')
const teacher=mode!=='join'
const link=location.origin+'/#join/'+key
window.onhashchange=()=>location.reload()
const icons=[Leaf,Sun,Mountain,Cloud,BookOpen,Feather]
const colors=['#e2f0e6','#fcf2d9','#e4eef9','#f9e8e3','#eeeaf7','#e4f3ef']
const image=(p:Post)=>'/api/image/'+key+'/'+p.id
const thumb=(p:Post)=>p.thumbnail?'/api/thumb/'+key+'/'+p.id:image(p)
async function api(path:string,data?:object){
 const res=await fetch('/api/'+path,{headers:{'X-Visitor':visitor},...(data?{method:'POST',body:data instanceof FormData?data:JSON.stringify(data)}:{})})
 if(!res.ok)throw Error((await res.json()).error||'操作失敗')
 return res.json()
}
function PhotoViewer({post,close}:{post:Post,close:()=>void}){
 const ref=useRef<HTMLDialogElement>(null)
 const [failed,fail]=useState(false)
 useEffect(()=>{
  const dialog=ref.current!
  dialog.showModal()
  const exit=()=>{if(!document.fullscreenElement)dialog.close()}
  document.addEventListener('fullscreenchange',exit)
  return ()=>{
   document.removeEventListener('fullscreenchange',exit)
   if(document.fullscreenElement===document.documentElement)document.exitFullscreen().catch(()=>{})
  }
 },[])
 return <dialog ref={ref} className="viewer" aria-label="圖片全螢幕展示" onClose={close}>
  <button autoFocus onClick={()=>ref.current?.close()}>✕　關閉</button>
  {failed?<p>暫時無法載入圖片，請關閉後重試。</p>:<img alt={post.name+'的投稿圖片'} src={image(post)} onError={()=>fail(true)}/>}
 </dialog>
}
function App(){
 const [list,setList]=useState<Board[]>([]),[board,setBoard]=useState<Board&{posts:Post[]}>()
 const [modal,setModal]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const [tab,setTab]=useState(0),[query,setQuery]=useState(''),[live,setLive]=useState(false)
 const [selected,setSelected]=useState<Board>(),[pastel,tint]=useState(true)
 const [slide,show]=useState(''),[controls,wake]=useState(true)
 const posts=board?.posts||[]
 const [photoId,setPhotoId]=useState('')
 const photo=photoId&&posts.find(p=>p.id===photoId)
 function enlarge(p:Post){
  setPhotoId(p.id)
  document.documentElement.requestFullscreen?.().catch(()=>{})
 }
 const current=posts.findIndex(p=>p.id===slide)
 const open=board?.state==='open'
 function dialog(name=''){setError('');setModal(name)}
 async function run(fn:()=>Promise<void>){
  if(busy)return
  setBusy(true);setError('')
  try{await fn()}catch(e){setError((e as Error).message)}finally{setBusy(false)}
 }
 async function home(){setList(await api('boards'))}
 const path='board/'+key
 const [refresh]=useState(()=>boardSync(suffix=>api(path+suffix),setBoard))
 useEffect(()=>{
   let active=true,socket:WebSocket,timer:number,connecting=false
   async function connect(){
     if(!active||connecting||socket?.readyState===WebSocket.OPEN||socket?.readyState===WebSocket.CONNECTING)return
     connecting=true
     try{
      if(teacher)await home()
      if(!key)return
      await refresh()
      if(!active)return
      socket=new WebSocket(location.origin.replace(/^http/,'ws')+'/api/live/'+key)
      const current=socket
      const update=()=>refresh().catch(e=>{
        if(e.message==='看板已收起'||e.message==='找不到看板')setBoard(undefined)
        setError(e.message)
        current.close()
      })
      socket.onopen=()=>{setLive(true);update()}
      socket.onmessage=update
      socket.onclose=()=>{if(current!==socket)return;setLive(false);if(active)timer=window.setTimeout(connect,2000)}
     }catch(e){
       const message=(e as Error).message
       if(message.includes('登入'))dialog('登入')
       else {setError(message);if(e instanceof TypeError)timer=window.setTimeout(connect,2500)}
     }finally{connecting=false}
   }
   const offline=()=>{socket?.close();setLive(false)}
   const online=()=>{clearTimeout(timer);setError('');connect()}
   window.addEventListener('offline',offline)
   window.addEventListener('online',online)
   connect()
   return ()=>{active=false;clearTimeout(timer);socket?.close();window.removeEventListener('offline',offline);window.removeEventListener('online',online)}
 },[])
 function manage(b:Board,data:object){
  return run(async()=>{await api('manage/'+b.id,data);await home();if(key)await refresh();dialog()})
 }
 function interact(action:string,p:Post,text=''){
  run(async()=>{await api(action+'/'+key+'/'+p.id,{text});await refresh()})
 }
 function leave(){show('');if(document.fullscreenElement)document.exitFullscreen()}
 function turn(delta:number){show(posts[(current+delta+posts.length)%posts.length].id)}
 useEffect(()=>{
  if(!slide)return
  if(current<0){leave();return}
  let timer:number
  const move=()=>{wake(true);clearTimeout(timer);timer=window.setTimeout(()=>wake(false),2000)}
  const end=()=>{if(!document.fullscreenElement)show('')}
  function keys(e:KeyboardEvent){
   if(e.key==='Escape')leave()
   if(e.key==='ArrowLeft')turn(-1)
   if(e.key==='ArrowRight')turn(1)
  }
  move();window.onpointermove=move;window.onkeydown=keys;document.onfullscreenchange=end
  return ()=>{clearTimeout(timer);window.onpointermove=null;window.onkeydown=null;document.onfullscreenchange=null}
 },[slide,posts])
 function present(p:Post){show(p.id);document.documentElement.requestFullscreen?.().catch(()=>{})}
 const visible=list.filter(b=>(tab===0?['open','closed']:tab===1?['archived']:['trash']).includes(b.state)&&b.title.includes(query))
 return <>
 <nav><b><Sprout/> SOIL Wall</b>{teacher&&key&&<a href="/">← 我的看板</a>}
 {board&&<small>{live?'● 已連線':'連線中…'}</small>}
 {board&&teacher&&<><button onClick={()=>dialog('分享看板')}><QrCode/> 分享</button>
 <button className="primary" disabled={!posts.length} onClick={()=>present(posts[0])}><Maximize/> 展示</button></>}
 {teacher&&!key&&modal!=='登入'&&<><input placeholder="搜尋看板" onChange={e=>setQuery(e.target.value)}/><button onClick={()=>run(async()=>{await api('logout',{});location.reload()})}>登出</button></>}
 </nav>
 {!modal&&error&&<p role="alert">{error}</p>}
 <main>
 {!key&&teacher&&!modal.includes('登入')&&<>
 <header><h1>我的看板</h1><button className="primary" onClick={()=>{setSelected(undefined);dialog('建立看板')}}><Plus/>建立看板</button></header>
 <div className="tabs">{['全部','已封存','垃圾桶'].map((t,i)=><button key={t} aria-pressed={tab===i} onClick={()=>setTab(i)}>{t}</button>)}</div>
 <section>{visible.map((b,i)=>{
  const Icon=icons[i%6]
  return <article key={b.id}><a href={tab?undefined:'#teach/'+b.id}>
  <div className="cover" style={{background:colors[i%6]}}><Icon size={60} strokeWidth={1}/></div>
  <h3>{b.title}</h3></a>
  <footer><small>{b.total} 則貼文 {b.state==='closed'?' · 停止投稿':''}</small>
  {!tab&&<><button onClick={()=>{setSelected(b);dialog('編輯看板')}}>編輯</button><button onClick={()=>manage(b,{copy:true})}>複製空板</button><button onClick={()=>manage(b,{state:'archived'})}>封存</button></>}
  {!!tab&&<button onClick={()=>manage(b,{state:'closed'})}>還原</button>}
  {tab!==2&&<button onClick={()=>confirm('移至垃圾桶？')&&manage(b,{state:'trash'})}>移除</button>}</footer></article>
 })}</section>
 {!visible.length&&<aside>{query?'找不到符合的看板':tab?'這裡還沒有看板':'建立第一面看板，分享給學生一起討論。'}</aside>}
 </>}
 {board&&<>
 <header><div><h1>{board.title}</h1>{board.info&&<p>{board.info}</p>}</div>
 {teacher&&<div className="tools"><button onClick={()=>manage(board,{state:open?'closed':'open'})}>{open?'停止投稿':'開放投稿'}</button>
 <button aria-pressed={!pastel} onClick={()=>tint(false)}>白色</button><button aria-pressed={pastel} onClick={()=>tint(true)}>淡色</button></div>}</header>
 <header><small>{posts.length} 則貼文 {!open&&' · 已停止投稿'}</small>{open&&<button className="primary" onClick={()=>dialog('新增貼文')}><Plus/>新增貼文</button>}</header>
 {!posts.length&&<aside>尚無貼文</aside>}
 <div className="wall">{posts.map((p,i)=><article key={p.id} style={{background:pastel?colors[i%4]:'white'}}>
 <small>{p.name}</small><div className="answer" onClick={()=>teacher&&present(p)}>{p.text}{p.image&&
 <button className="preview" aria-label="放大圖片" onClick={e=>{e.stopPropagation();enlarge(p)}}>
 <img alt="投稿圖片" loading="lazy" decoding="async" src={thumb(p)} onError={e=>{
  if(e.currentTarget.getAttribute('src')!==image(p))e.currentTarget.src=image(p)
 }}/></button>}</div>
 <footer><button disabled={!open} onClick={()=>interact('like',p)}><Heart fill={p.liked?'currentColor':'none'}/>{p.likes}</button>
 {open&&p.mine&&<button onClick={()=>{const v=prompt('修改文字',p.text);if(v!==null)interact('edit',p,v)}}>編輯</button>}
 {(teacher||(p.mine&&open))&&<button onClick={()=>confirm('刪除此貼文？')&&interact('remove',p)}>刪除</button>}</footer>
 <details><summary>留言 {p.comments.length}</summary>{p.comments.map((c,k)=><p key={k}>{c}</p>)}
 {open&&<form onSubmit={e=>{e.preventDefault();const f=e.currentTarget;run(async()=>{await api('comment/'+key+'/'+p.id,{text:f.reply.value});f.reset();await refresh()})}}><input name="reply" required maxLength={300} placeholder="寫下留言"/><button disabled={busy}>送出</button></form>}</details>
 </article>)}</div>
 </>}
 </main>
 {modal&&<div className="veil"><form className="panel" onSubmit={e=>{
   e.preventDefault();const form=new FormData(e.currentTarget)
   if(modal==='編輯看板')return void manage(selected!,Object.fromEntries(form))
   run(async()=>{
    if(modal==='登入'){await api('login',Object.fromEntries(form));location.reload()}
    if(modal==='建立看板')location.hash='teach/'+await api('boards',Object.fromEntries(form))
    if(modal==='新增貼文'){
      await preparePhoto(form)
      await api('post/'+key,form);dialog();await refresh()
    }
   })
 }}>
 <header><h2>{modal==='登入'?'教師登入':modal}</h2>{modal!=='登入'&&<button type="button" onClick={()=>dialog()}>✕</button>}</header>
 {modal==='登入'?<input required type="password" name="password" placeholder="教師密碼"/>:
 modal==='分享看板'?<><QRCodeSVG value={link} size={220} marginSize={3}/><input readOnly value={link} onFocus={e=>e.target.select()}/>{location.hostname==='127.0.0.1'&&<small>本機試用，請以另一個瀏覽器開啟。手機無法連到此網址。</small>}<a href={link} target="_blank" rel="noreferrer">開啟學生頁 ↗</a></>:
 modal==='新增貼文'?<><strong>{board?.title}</strong><input name="name" maxLength={32} placeholder="姓名或組別（選填）"/><textarea name="text" placeholder="寫下你的想法" maxLength={1000}/><label><ImagePlus/> 照片 · 上傳前自動壓縮<input name="image" disabled={busy} type="file" accept="image/png,image/jpeg,image/webp"/></label></>:
 <><label>看板標題<input required name="title" defaultValue={selected?.title} maxLength={100}/></label><label>說明<textarea name="info" defaultValue={selected?.info} maxLength={300}/></label></>}
 {error&&<p role="alert">{error}</p>}
 {modal!=='分享看板'&&<button className="primary" disabled={busy}>{busy?'處理中…':modal==='新增貼文'?'發布貼文':modal==='編輯看板'?'儲存':modal}</button>}
 </form></div>}
 {photo&&<PhotoViewer post={photo} close={()=>setPhotoId('')}/>}
 {current>=0&&<div id="slide" onClick={()=>wake(true)}><h2>{board?.title}</h2><div>{posts[current].text}{posts[current].image&&<img alt="投影圖片" src={image(posts[current])}/>}</div>
 <p>{posts[current].name}　{current+1} / {posts.length}</p><footer hidden={!controls}><button onClick={()=>turn(-1)}>←</button><button onClick={()=>turn(1)}>→</button><button onClick={leave}>退出展示</button></footer></div>}
 </>
}
createRoot(document.getElementById('root')!).render(<App/>)
