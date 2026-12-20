/// <reference types="vite/client" />
import {useEffect,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {QRCodeSVG} from 'qrcode.react'
import {Sprout,BookOpen,Leaf,Cloud,Sun,Mountain,Feather,Heart,ImagePlus,Plus,Maximize,QrCode,Camera,PenTool,BarChart3,Sparkles} from 'lucide-react'
import './wall.css'
import {boardSync} from './sync'
import {preparePhoto} from './photos'
import {DrawPad,CameraPad} from './media'

type Column={id:string,title:string}
type PollOption={id:string,text:string,votes:number,voted:boolean}
type AiSummary={themes:{title:string,summary:string,count:number}[],misconceptions:string[],questions:string[],analyzed:number,truncated?:boolean}
type AiGroup={title:string,items:{id:string,preview:string}[]}
type AiOrganize={groups:AiGroup[],total:number,truncated?:boolean}
type AiNotes={headline:string,highlights:string[],pollSummary:string[],commentHighlights:string[],nextSteps:string[],shareText:string,analyzed:number,pollsCount:number,commentsCount:number,truncated?:boolean}
type Board={id:string,title:string,info:string,state:string,total:number,layout?:'wall'|'columns',columns?:Column[],ai?:boolean}
type Post={id:string,name:string,text:string,image:boolean,thumbnail?:boolean,mine:boolean,likes:number,liked:boolean,comments:string[],col?:string,poll?:{options:PollOption[]}}
const makeCol=(title=''):Column=>({id:crypto.randomUUID(),title})
const defaultCols=()=>['欄位 1','欄位 2','欄位 3'].map(makeCol)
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
 const [layoutDraft,setLayoutDraft]=useState<'wall'|'columns'>('wall')
 const [colsDraft,setColsDraft]=useState<Column[]>(defaultCols)
 const [targetCol,setTargetCol]=useState(''),[activeCol,setActiveCol]=useState('')
 const [attach,setAttach]=useState<File|null>(null),[attachUrl,setAttachUrl]=useState('')
 const [pollOn,setPollOn]=useState(false),[pollOpts,setPollOpts]=useState<string[]>(['',''])
 const [subTool,setSubTool]=useState<''|'draw'|'camera'>('')
 const [summary,setSummary]=useState<AiSummary|null>(null),[aiSlide,setAiSlide]=useState(false),[aiBusy,setAiBusy]=useState(false),[copied,setCopied]=useState(false)
 const [aiTab,setAiTab]=useState<0|1|2>(0),[orgData,setOrgData]=useState<AiOrganize|null>(null),[orgApplying,setOrgApplying]=useState(false)
 const [notesData,setNotesData]=useState<AiNotes|null>(null),[notesCopied,setNotesCopied]=useState<''|'md'|'txt'>('')
 const fileRef=useRef<HTMLInputElement>(null),camRef=useRef<HTMLInputElement>(null)
 const posts=board?.posts||[]
 useEffect(()=>{
  if(!attach){setAttachUrl('');return}
  const u=URL.createObjectURL(attach)
  setAttachUrl(u)
  return ()=>URL.revokeObjectURL(u)
 },[attach])
 const isColumns=board?.layout==='columns'&&!!board.columns?.length
 const boardCols=isColumns?board!.columns!:[]
 const colOf=(p:Post)=>boardCols.some(c=>c.id===p.col)?p.col!:boardCols[0]?.id||''
 const colTitle=(cid:string)=>boardCols.find(c=>c.id===cid)?.title||''
 const orderedPosts=isColumns?boardCols.flatMap(c=>posts.filter(p=>colOf(p)===c.id)):posts
 const currentColId=boardCols.some(c=>c.id===activeCol)?activeCol:(boardCols[0]?.id||'')
 const [photoId,setPhotoId]=useState('')
 const photo=photoId&&posts.find(p=>p.id===photoId)
 function enlarge(p:Post){
  setPhotoId(p.id)
  document.documentElement.requestFullscreen?.().catch(()=>{})
 }
 const current=orderedPosts.findIndex(p=>p.id===slide)
 const open=board?.state==='open'
 function dialog(name=''){setError('');setSubTool('');if(name!=='新增貼文'){setAttach(null);setPollOn(false);setPollOpts(['',''])}setModal(name)}
 function openCreate(){setSelected(undefined);setLayoutDraft('wall');setColsDraft(defaultCols());dialog('建立看板')}
 function openPost(cid=''){setTargetCol(cid||currentColId);setAttach(null);setPollOn(false);setPollOpts(['','']);dialog('新增貼文')}
 function pickFile(file?:File|null){
  if(!file)return
  if(!['image/jpeg','image/png','image/webp'].includes(file.type)){setError('無法讀取圖片，請改用 JPG、PNG 或 WebP。');return}
  setError('');setAttach(file);setPollOn(false);setSubTool('')
 }
 function onPostPaste(e:React.ClipboardEvent<HTMLFormElement>){
  const items=[...(e.clipboardData?.items||[])]
  const img=items.find(it=>it.type.startsWith('image/'))
  if(!img)return
  const f=img.getAsFile()
  if(f){e.preventDefault();pickFile(f)}
 }
 function openCamera(){
  if(window.matchMedia('(pointer: coarse)').matches)camRef.current?.click()
  else setSubTool('camera')
 }
 function openManageCols(){setColsDraft(boardCols.map(c=>({...c})));dialog('管理欄位')}
 async function fetchSummary(){
  setAiBusy(true);setError('');setCopied(false)
  try{setSummary(await api('ai-summary/'+key,{}))}
  catch(e){setError((e as Error).message)}
  finally{setAiBusy(false)}
 }
 async function fetchOrganize(){
  setAiBusy(true);setError('')
  try{setOrgData(await api('ai-organize/'+key,{}))}
  catch(e){setError((e as Error).message)}
  finally{setAiBusy(false)}
 }
 async function applyOrganize(){
  if(!orgData||orgApplying)return
  setOrgApplying(true);setError('')
  try{
   const res=await api('ai-apply-organize/'+key,{groups:orgData.groups.map(g=>({title:g.title,postIds:g.items.map(it=>it.id)}))})
   dialog()
   location.hash='teach/'+res.boardId
  }catch(e){setError((e as Error).message)}
  finally{setOrgApplying(false)}
 }
 async function fetchNotes(){
  setAiBusy(true);setError('');setNotesCopied('')
  try{setNotesData(await api('ai-notes/'+key,{}))}
  catch(e){setError((e as Error).message)}
  finally{setAiBusy(false)}
 }
 function notesMarkdown(n:AiNotes){
  return [`# ${board?.title}｜課後教學紀錄`,'',n.headline,'',
   '## 課堂重點',...n.highlights.map(x=>`- ${x}`),
   ...(n.pollSummary.length?['','## 投票結果',...n.pollSummary.map(x=>`- ${x}`)]:[]),
   ...(n.commentHighlights.length?['','## 精選留言',...n.commentHighlights.map(x=>`- ${x}`)]:[]),
   '','## 下次銜接建議',...n.nextSteps.map((x,i)=>`${i+1}. ${x}`)].join('\n')
 }
 function copyNotes(kind:'md'|'txt'){
  if(!notesData)return
  const text=kind==='md'?notesMarkdown(notesData):notesData.shareText
  navigator.clipboard?.writeText(text).then(()=>setNotesCopied(kind)).catch(()=>{})
 }
 function openSummary(){setAiTab(0);dialog('AI 課堂總覽');if(!summary)fetchSummary()}
 function switchAiTab(t:0|1|2){
  setError('');setAiTab(t)
  if(t===0&&!summary)fetchSummary()
  if(t===1&&!orgData)fetchOrganize()
  if(t===2&&!notesData)fetchNotes()
 }
 function summaryText(s:AiSummary){
  return [`【${board?.title}｜AI 課堂總覽（已去識別 ${s.analyzed} 則）】`,'',
   '■ 大家怎麼想',...s.themes.map(t=>`- ${t.title}（約 ${t.count} 則）：${t.summary}`),
   ...(s.misconceptions.length?['','■ 值得澄清的點',...s.misconceptions.map(x=>`- ${x}`)]:[]),
   '','■ 接下來可以問',...s.questions.map((x,i)=>`${i+1}. ${x}`)].join('\n')
 }
 function copySummary(){
  if(!summary)return
  navigator.clipboard?.writeText(summaryText(summary)).then(()=>setCopied(true)).catch(()=>{})
 }
 function closeMenu(el:HTMLElement){el.closest('details')?.removeAttribute('open')}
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
 function interact(action:string,p:Post,payload:string|object=''){
  run(async()=>{await api(action+'/'+key+'/'+p.id,typeof payload==='string'?{text:payload}:payload);await refresh()})
 }
 function saveCols(next:Column[]){
  return run(async()=>{await api('manage/'+key,{columns:next});await refresh();dialog()})
 }
 function shiftCol(index:number,delta:number){
  const next=[...boardCols];const j=index+delta
  if(j<0||j>=next.length)return
  ;[next[index],next[j]]=[next[j],next[index]]
  saveCols(next)
 }
 function renameCol(col:Column){
  const v=prompt('修改欄位名稱',col.title)?.trim()
  if(v&&v!==col.title)saveCols(boardCols.map(c=>c.id===col.id?{...c,title:v.slice(0,40)}:c))
 }
 function addCol(){
  if(boardCols.length>=12)return alert('最多 12 個欄位。')
  const v=prompt('新增欄位名稱','欄位 '+(boardCols.length+1))?.trim()
  if(v)saveCols([...boardCols,makeCol(v.slice(0,40))])
 }
 function removeCol(col:Column){
  if(boardCols.length<=1)return alert('至少需保留一個欄位。')
  const count=posts.filter(p=>colOf(p)===col.id).length
  const msg=count?`「${col.title}」內有 ${count} 則貼文，移除後會自動移至第一個剩餘欄位。確定移除？`:`移除欄位「${col.title}」？`
  if(confirm(msg))saveCols(boardCols.filter(c=>c.id!==col.id))
 }
 function leave(){show('');if(document.fullscreenElement)document.exitFullscreen()}
 function turn(delta:number){show(orderedPosts[(current+delta+orderedPosts.length)%orderedPosts.length].id)}
 useEffect(()=>{
  if(!aiSlide)return
  const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape'){setAiSlide(false);if(document.fullscreenElement)document.exitFullscreen().catch(()=>{})}}
  const onEnd=()=>{if(!document.fullscreenElement)setAiSlide(false)}
  window.addEventListener('keydown',onKey);document.addEventListener('fullscreenchange',onEnd)
  return ()=>{window.removeEventListener('keydown',onKey);document.removeEventListener('fullscreenchange',onEnd)}
 },[aiSlide])
 useEffect(()=>{
  if(!modal||modal==='登入')return
  const onKey=(e:KeyboardEvent)=>{
   if(e.key!=='Escape')return
   if(subTool)setSubTool('')
   else dialog()
  }
  window.addEventListener('keydown',onKey)
  return ()=>window.removeEventListener('keydown',onKey)
 },[modal,subTool])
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
 function renderPoll(p:Post,interactive:boolean){
  if(!p.poll)return null
  const total=p.poll.options.reduce((s,o)=>s+o.votes,0)
  return <div className="poll-box" onClick={e=>e.stopPropagation()}>
  {p.poll.options.map(o=>{
   const pct=total?Math.round(o.votes*100/total):0
   return <button key={o.id} type="button" className={'poll-opt'+(o.voted?' voted':'')} disabled={!interactive||!open} onClick={()=>interact('vote',p,{option:o.id})}>
   <span className="poll-fill" style={{width:pct+'%'}}/>
   <span className="poll-txt">{o.voted?'✓ ':''}{o.text}</span>
   <span className="poll-num">{o.votes} ({pct}%)</span>
   </button>
  })}
  <small className="poll-total">共 {total} 票</small>
  </div>
 }
 function renderCard(p:Post,i:number,shelfMode:boolean){
  const canMove=isColumns&&(teacher||(open&&p.mine))&&boardCols.length>1
  const canEdit=open&&p.mine
  const canRemove=teacher||(p.mine&&open)
  const hasMenu=shelfMode&&(canEdit||canMove||canRemove)
  return <article key={p.id} style={{background:pastel?colors[i%4]:'white'}}>
  <div className="card-head"><small>{p.name}</small>
  {hasMenu&&<details className="card-menu"><summary aria-label="貼文操作">⋮</summary>
  <div className="menu-pop">
  {canEdit&&<button type="button" onClick={e=>{closeMenu(e.currentTarget);const v=prompt('修改文字',p.text);if(v!==null)interact('edit',p,v)}}>編輯</button>}
  {canMove&&<><hr/><small className="menu-label">移至欄位</small>{boardCols.filter(c=>c.id!==colOf(p)).map(c=><button key={c.id} type="button" onClick={e=>{closeMenu(e.currentTarget);interact('move',p,{col:c.id})}}>{c.title}</button>)}</>}
  {canRemove&&<><hr/><button type="button" className="danger" onClick={e=>{closeMenu(e.currentTarget);confirm('刪除此貼文？')&&interact('remove',p)}}>刪除</button></>}
  </div></details>}</div>
  <div className="answer" onClick={()=>teacher&&present(p)}>{p.text}{p.image&&
  <button className="preview" aria-label="放大圖片" onClick={e=>{e.stopPropagation();enlarge(p)}}>
  <img alt="投稿圖片" loading="lazy" decoding="async" src={thumb(p)} onError={e=>{
   if(e.currentTarget.getAttribute('src')!==image(p))e.currentTarget.src=image(p)
  }}/></button>}</div>
  {renderPoll(p,true)}
  <footer><button disabled={!open} onClick={()=>interact('like',p)}><Heart fill={p.liked?'currentColor':'none'}/>{p.likes}</button>
  {!shelfMode&&canEdit&&<button onClick={()=>{const v=prompt('修改文字',p.text);if(v!==null)interact('edit',p,v)}}>編輯</button>}
  {!shelfMode&&canRemove&&<button onClick={()=>confirm('刪除此貼文？')&&interact('remove',p)}>刪除</button>}</footer>
  <details><summary>留言 {p.comments.length}</summary>{p.comments.map((c,k)=><p key={k}>{c}</p>)}
  {open&&<form onSubmit={e=>{e.preventDefault();const f=e.currentTarget;run(async()=>{await api('comment/'+key+'/'+p.id,{text:f.reply.value});f.reset();await refresh()})}}><input name="reply" required maxLength={300} placeholder="寫下留言"/><button disabled={busy}>送出</button></form>}</details>
  </article>
 }
 return <>
 <nav><b>{teacher&&key?<a href="/" title="回到我的看板"><Sprout/> SOIL Wall</a>:<><Sprout/> SOIL Wall</>}</b>
 {board&&<small>{live?'● 已連線':'連線中…'}</small>}
 {board&&teacher&&<><button onClick={()=>dialog('分享看板')}><QrCode/> 分享</button>
 {isColumns&&<button onClick={openManageCols}>管理欄位</button>}
 {board.ai&&<button onClick={openSummary}><Sparkles/> AI 整理</button>}
 <button className="primary" disabled={!orderedPosts.length} onClick={()=>present(orderedPosts[0])}><Maximize/> 展示</button></>}
 {teacher&&!key&&modal!=='登入'&&<><input placeholder="搜尋看板" onChange={e=>setQuery(e.target.value)}/><button onClick={()=>run(async()=>{await api('logout',{});location.reload()})}>登出</button></>}
 </nav>
 {!modal&&error&&<p role="alert">{error}</p>}
 <main className={isColumns?'shelf-main':undefined}>
 {!key&&teacher&&!modal.includes('登入')&&<>
 <header><h1>我的看板</h1><button className="primary" onClick={openCreate}><Plus/>建立看板</button></header>
 <div className="tabs">{['全部','已封存','垃圾桶'].map((t,i)=><button key={t} aria-pressed={tab===i} onClick={()=>setTab(i)}>{t}</button>)}</div>
 <section>{visible.map((b,i)=>{
  const Icon=icons[i%6]
  return <article key={b.id}><a href={tab?undefined:'#teach/'+b.id}>
  <div className="cover" style={{background:colors[i%6]}}><Icon size={60} strokeWidth={1}/></div>
  <h3>{b.title}</h3></a>
  <footer><small>{b.total} 則貼文{b.layout==='columns'?' · 分欄':''}{b.state==='closed'?' · 停止投稿':''}</small>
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
 {!isColumns&&<>
 <header><small>{posts.length} 則貼文 {!open&&' · 已停止投稿'}</small>{open&&<button className="primary" onClick={()=>openPost()}><Plus/>新增貼文</button>}</header>
 {!posts.length&&<aside>尚無貼文</aside>}
 <div className="wall">{posts.map((p,i)=>renderCard(p,i,false))}</div>
 </>}
 {isColumns&&<>
 {!open&&<small className="closed-note">{posts.length} 則貼文 · 已停止投稿</small>}
 <div className="shelf-tabs" role="tablist" aria-label="切換欄位">
 {boardCols.map(c=><button key={c.id} type="button" role="tab" aria-selected={currentColId===c.id} onClick={()=>setActiveCol(c.id)}>{c.title} <span>{posts.filter(p=>colOf(p)===c.id).length}</span></button>)}
 </div>
 <div className="shelf">
 {boardCols.map((col,idx)=>{
  const items=posts.filter(p=>colOf(p)===col.id)
  return <div key={col.id} className={'col'+(currentColId===col.id?' active':'')}>
  <div className="col-head"><strong>{col.title}</strong>
  {teacher&&<details className="card-menu"><summary aria-label="欄位操作">⋮</summary>
  <div className="menu-pop">
  <button type="button" onClick={e=>{closeMenu(e.currentTarget);renameCol(col)}}>改名</button>
  {idx>0&&<button type="button" onClick={e=>{closeMenu(e.currentTarget);shiftCol(idx,-1)}}>← 左移</button>}
  {idx<boardCols.length-1&&<button type="button" onClick={e=>{closeMenu(e.currentTarget);shiftCol(idx,1)}}>→ 右移</button>}
  {boardCols.length>1&&<><hr/><button type="button" className="danger" onClick={e=>{closeMenu(e.currentTarget);removeCol(col)}}>移除欄位</button></>}
  </div></details>}</div>
  {open&&<button type="button" className="col-add" aria-label={'新增貼文到 '+col.title} onClick={()=>openPost(col.id)}><Plus size={18}/></button>}
  <div className="col-list">
  {items.map((p,i)=>renderCard(p,i+idx,true))}
  {!items.length&&<p className="col-empty">尚無貼文</p>}
  </div>
  </div>
 })}
 {teacher&&boardCols.length<12&&<button type="button" className="shelf-add" onClick={addCol}><Plus size={18}/>新增欄位</button>}
 </div>
 </>}
 </>}
 </main>
 {modal&&<div className="veil" onMouseDown={e=>{if(e.target===e.currentTarget&&modal!=='登入')dialog()}}><form className={'panel'+(modal==='AI 課堂總覽'?' ai-panel':'')} onPaste={modal==='新增貼文'?onPostPaste:undefined} onSubmit={e=>{
   e.preventDefault();const form=new FormData(e.currentTarget)
   if(modal==='AI 課堂總覽')return void (aiTab===0?fetchSummary():aiTab===1?fetchOrganize():fetchNotes())
   if(modal==='編輯看板')return void manage(selected!,Object.fromEntries(form))
   if(modal==='管理欄位')return void saveCols(colsDraft)
   run(async()=>{
    if(modal==='登入'){await api('login',Object.fromEntries(form));location.reload()}
    if(modal==='建立看板'){
     const payload={...Object.fromEntries(form),layout:layoutDraft,...(layoutDraft==='columns'?{columns:colsDraft.filter(c=>c.title.trim())}:{})}
     location.hash='teach/'+await api('boards',payload)
    }
    if(modal==='新增貼文'){
      if(pollOn){
        const valid=pollOpts.map(s=>s.trim()).filter(Boolean)
        if(valid.length<2)throw Error('請至少填寫 2 個投票選項')
        form.delete('image')
        form.set('poll',JSON.stringify(valid))
      }else{
        if(attach)form.set('image',attach)
        else form.delete('image')
        await preparePhoto(form)
      }
      await api('post/'+key,form);dialog();await refresh()
    }
   })
 }}>
 <header><h2>{modal==='登入'?'教師登入':modal==='AI 課堂總覽'?'AI 整理':modal}</h2>{modal!=='登入'&&<button type="button" onClick={()=>dialog()}>✕</button>}</header>
 {modal==='登入'?<input required type="password" name="password" placeholder="教師密碼"/>:
 modal==='分享看板'?<><QRCodeSVG value={link} size={220} marginSize={3}/><input readOnly value={link} onFocus={e=>e.target.select()}/>{location.hostname==='127.0.0.1'&&<small>本機試用，請以另一個瀏覽器開啟。手機無法連到此網址。</small>}<a href={link} target="_blank" rel="noreferrer">開啟學生頁 ↗</a></>:
 modal==='AI 課堂總覽'?<div className="ai-body">
 <div className="tabs ai-tabs"><button type="button" aria-pressed={aiTab===0} onClick={()=>switchAiTab(0)}>課堂總覽</button><button type="button" aria-pressed={aiTab===1} onClick={()=>switchAiTab(1)}>主題分欄</button><button type="button" aria-pressed={aiTab===2} onClick={()=>switchAiTab(2)}>課後紀錄</button></div>
 {aiTab===0?(aiBusy?<p className="ai-loading">正在分析去識別貼文…</p>:summary?<>
 <small className="media-hint">已去識別分析 {summary.analyzed} 則{summary.truncated?'（取最新 200 則）':''}，不含學生姓名與識別碼。</small>
 <div className="ai-sec"><h3>大家怎麼想</h3><div className="ai-themes">{summary.themes.map((t,i)=><div key={i} className="ai-theme"><b>{t.title} <span>約 {t.count} 則</span></b><p>{t.summary}</p></div>)}</div></div>
 {summary.misconceptions.length>0&&<div className="ai-sec"><h3>值得澄清的點</h3><ul>{summary.misconceptions.map((x,i)=><li key={i}>{x}</li>)}</ul></div>}
 <div className="ai-sec"><h3>接下來可以問</h3><ol>{summary.questions.map((x,i)=><li key={i}>{x}</li>)}</ol></div>
 </>:<p className="ai-loading">點下方「重新整理」開始分析。</p>):aiTab===1?(aiBusy?<p className="ai-loading">正在建議主題分類…</p>:orgData?<>
 <small className="media-hint">預覽共 {orgData.total} 則{orgData.truncated?'（取最新 200 則）':''}。可先修改欄名，套用時會另存新分欄看板，原看板不受影響。</small>
 <div className="ai-themes">{orgData.groups.map((g,i)=><div key={i} className="ai-theme">
  <div className="org-head"><input value={g.title} maxLength={40} aria-label={'分類名稱 '+(i+1)} onChange={e=>setOrgData({...orgData,groups:orgData.groups.map((x,k)=>k===i?{...x,title:e.target.value}:x)})}/><span>{g.items.length} 則</span></div>
  <ul className="org-list">{g.items.slice(0,3).map(it=><li key={it.id}>{it.preview}</li>)}{g.items.length>3&&<li className="org-more">…等共 {g.items.length} 則</li>}</ul>
 </div>)}</div>
 </>:<p className="ai-loading">點下方「重新整理」產生分類預覽。</p>):(aiBusy?<p className="ai-loading">正在彙整課後紀錄…</p>:notesData?<>
 <small className="media-hint">已去識別彙整 {notesData.analyzed} 則貼文{notesData.truncated?'（取最新 200 則）':''} · 投票 {notesData.pollsCount} · 留言 {notesData.commentsCount}</small>
 <div className="ai-theme"><b>本堂一句話</b><p>{notesData.headline}</p></div>
 <div className="ai-sec"><h3>課堂重點</h3><ul>{notesData.highlights.map((x,i)=><li key={i}>{x}</li>)}</ul></div>
 {notesData.pollSummary.length>0&&<div className="ai-sec"><h3>投票結果</h3><ul>{notesData.pollSummary.map((x,i)=><li key={i}>{x}</li>)}</ul></div>}
 {notesData.commentHighlights.length>0&&<div className="ai-sec"><h3>精選留言</h3><ul>{notesData.commentHighlights.map((x,i)=><li key={i}>{x}</li>)}</ul></div>}
 <div className="ai-sec"><h3>下次銜接建議</h3><ol>{notesData.nextSteps.map((x,i)=><li key={i}>{x}</li>)}</ol></div>
 <div className="ai-sec"><h3>可直接分享的短文</h3><p className="notes-share">{notesData.shareText}</p></div>
 </>:<p className="ai-loading">點下方「重新整理」產生課後教學紀錄。</p>)}
 </div>:
 modal==='管理欄位'?<div className="col-editor">
 {colsDraft.map((c,i)=>{
  const count=posts.filter(p=>colOf(p)===c.id).length
  return <div key={c.id} className="col-row"><input value={c.title} maxLength={40} placeholder={'欄位 '+(i+1)} onChange={e=>setColsDraft(colsDraft.map(x=>x.id===c.id?{...x,title:e.target.value}:x))}/>
  <button type="button" disabled={i===0} aria-label="上移" onClick={()=>{const a=[...colsDraft];[a[i-1],a[i]]=[a[i],a[i-1]];setColsDraft(a)}}>↑</button>
  <button type="button" disabled={i===colsDraft.length-1} aria-label="下移" onClick={()=>{const a=[...colsDraft];[a[i+1],a[i]]=[a[i],a[i+1]];setColsDraft(a)}}>↓</button>
  <button type="button" disabled={colsDraft.length<=1} aria-label="移除" onClick={()=>{if(count&&!confirm(`「${c.title}」內有 ${count} 則貼文，儲存後會移至第一個剩餘欄位。確定移除？`))return;setColsDraft(colsDraft.filter(x=>x.id!==c.id))}}>✕</button></div>
 })}
 {colsDraft.length<12&&<button type="button" className="col-add-btn" onClick={()=>setColsDraft([...colsDraft,makeCol('新欄位')])}>＋ 新增欄位</button>}
 <small>最多 12 欄。移除含貼文的欄位時，貼文會移至第 1 欄。</small></div>:
 modal==='新增貼文'?<><strong>{board?.title}</strong>
 {isColumns&&<label>所屬欄位<select name="col" defaultValue={boardCols.some(c=>c.id===targetCol)?targetCol:boardCols[0]?.id}>{boardCols.map(c=><option key={c.id} value={c.id}>{c.title}</option>)}</select></label>}
 <input name="name" maxLength={32} placeholder="姓名或組別（選填）"/><textarea name="text" placeholder="寫下你的想法" maxLength={1000}/>
 <div className="media-bar">
  <button type="button" disabled={busy} onClick={()=>fileRef.current?.click()}><ImagePlus/>照片</button>
  <button type="button" disabled={busy} onClick={openCamera}><Camera/>拍照</button>
  <button type="button" disabled={busy} onClick={()=>setSubTool('draw')}><PenTool/>手繪</button>
  <button type="button" aria-pressed={pollOn} disabled={busy} onClick={()=>{setPollOn(!pollOn);if(!pollOn)setAttach(null)}}><BarChart3/>投票</button>
  <input ref={fileRef} name="image" hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{pickFile(e.target.files?.[0]);e.target.value=''}}/>
  <input ref={camRef} hidden type="file" accept="image/*" capture="environment" onChange={e=>{pickFile(e.target.files?.[0]);e.target.value=''}}/>
 </div>
 {pollOn?<div className="col-editor">
  {pollOpts.map((v,i)=><div key={i} className="col-row"><input value={v} maxLength={80} placeholder={'選項 '+(i+1)} onChange={e=>setPollOpts(pollOpts.map((x,k)=>k===i?e.target.value:x))}/>
  <button type="button" disabled={pollOpts.length<=2} aria-label="移除選項" onClick={()=>setPollOpts(pollOpts.filter((_,k)=>k!==i))}>✕</button></div>)}
  {pollOpts.length<6&&<button type="button" className="col-add-btn" onClick={()=>setPollOpts([...pollOpts,''])}>＋ 新增選項</button>}
  <div className="poll-meta"><small className="media-hint">單選投票，可改投或取消（上限 6 項）</small><button type="button" className="poll-off" onClick={()=>{setPollOn(false);setPollOpts(['',''])}}>取消投票</button></div>
 </div>:attachUrl?<div className="attach-preview"><img alt="待發布圖片預覽" src={attachUrl}/><button type="button" disabled={busy} onClick={()=>setAttach(null)}>✕ 移除圖片</button></div>:<small className="media-hint">支援 Ctrl+V 直接貼上截圖 · 上傳前自動壓縮</small>}</>:
 <><label>看板標題<input required name="title" defaultValue={selected?.title} maxLength={100}/></label><label>說明<textarea name="info" defaultValue={selected?.info} maxLength={300}/></label>
 {modal==='建立看板'&&<><div className="layout-pick"><span>版面</span><button type="button" aria-pressed={layoutDraft==='wall'} onClick={()=>setLayoutDraft('wall')}>自由牆面</button><button type="button" aria-pressed={layoutDraft==='columns'} onClick={()=>setLayoutDraft('columns')}>分欄看板</button></div>
 {layoutDraft==='columns'&&<div className="col-editor">
 {colsDraft.map((c,i)=><div key={c.id} className="col-row"><input value={c.title} maxLength={40} placeholder={'欄位 '+(i+1)} onChange={e=>setColsDraft(colsDraft.map(x=>x.id===c.id?{...x,title:e.target.value}:x))}/>
 <button type="button" disabled={colsDraft.length<=1} aria-label="移除" onClick={()=>setColsDraft(colsDraft.filter(x=>x.id!==c.id))}>✕</button></div>)}
 {colsDraft.length<12&&<button type="button" className="col-add-btn" onClick={()=>setColsDraft([...colsDraft,makeCol('')])}>＋ 新增欄位</button>}</div>}</>}</>}
 {error&&<p role="alert">{error}</p>}
 {modal==='AI 課堂總覽'?<div className="panel-actions ai-actions">
  <button type="button" className="btn-cancel" disabled={orgApplying} onClick={()=>dialog()}>關閉</button>
  {aiTab===0&&<button type="button" className="btn-cancel" disabled={!summary||aiBusy} onClick={copySummary}>{copied?'已複製':'複製'}</button>}
  {aiTab===2&&<button type="button" className="btn-cancel" disabled={!notesData||aiBusy} onClick={()=>copyNotes('md')}>{notesCopied==='md'?'已複製':'複製 MD'}</button>}
  <button type="submit" className="btn-cancel" disabled={aiBusy||orgApplying}>{aiBusy?'整理中…':'重新整理'}</button>
  {aiTab===0?<button type="button" className="primary" disabled={!summary||aiBusy} onClick={()=>{dialog();setAiSlide(true);document.documentElement.requestFullscreen?.().catch(()=>{})}}>投影給全班</button>
  :aiTab===1?<button type="button" className="primary" disabled={!orgData||aiBusy||orgApplying} onClick={applyOrganize}>{orgApplying?'建立中…':'另存為分欄看板'}</button>
  :<button type="button" className="primary" disabled={!notesData||aiBusy} onClick={()=>copyNotes('txt')}>{notesCopied==='txt'?'已複製分享短文':'複製分享短文'}</button>}
 </div>:modal!=='分享看板'&&<div className="panel-actions">{modal!=='登入'&&<button type="button" className="btn-cancel" disabled={busy} onClick={()=>dialog()}>取消</button>}<button className="primary" disabled={busy}>{busy?'處理中…':modal==='新增貼文'?'發布貼文':(modal==='編輯看板'||modal==='管理欄位')?'儲存':modal}</button></div>}
 </form></div>}
 {subTool==='draw'&&<DrawPad done={pickFile} cancel={()=>setSubTool('')}/>}
 {subTool==='camera'&&<CameraPad done={pickFile} cancel={()=>setSubTool('')}/>}
 {photo&&<PhotoViewer post={photo} close={()=>setPhotoId('')}/>}
 {aiSlide&&summary&&<div id="slide" className="ai-slide"><h2>{board?.title}｜課堂總覽</h2>
  <div className="ai-slide-grid">
   <div className="ai-sec"><h3>大家怎麼想</h3>{summary.themes.map((t,i)=><div key={i} className="ai-theme"><b>{t.title} <span>約 {t.count} 則</span></b><p>{t.summary}</p></div>)}</div>
   <div className="ai-slide-col">
    {summary.misconceptions.length>0&&<div className="ai-sec"><h3>值得澄清的點</h3><ul>{summary.misconceptions.map((x,i)=><li key={i}>{x}</li>)}</ul></div>}
    <div className="ai-sec"><h3>接下來可以問</h3><ol>{summary.questions.map((x,i)=><li key={i}>{x}</li>)}</ol></div>
   </div>
  </div>
  <footer><button onClick={()=>{setAiSlide(false);if(document.fullscreenElement)document.exitFullscreen().catch(()=>{})}}>退出展示</button></footer>
 </div>}
 {current>=0&&<div id="slide" onClick={()=>wake(true)}><h2>{board?.title}</h2><div>{orderedPosts[current].text}{orderedPosts[current].image&&<img alt="投影圖片" src={image(orderedPosts[current])}/>}{orderedPosts[current].poll&&<div className="slide-poll">{renderPoll(orderedPosts[current],false)}</div>}</div>
 <p>{isColumns?colTitle(colOf(orderedPosts[current]))+' · ':''}{orderedPosts[current].name}　{current+1} / {orderedPosts.length}</p><footer hidden={!controls}><button onClick={()=>turn(-1)}>←</button><button onClick={()=>turn(1)}>→</button><button onClick={leave}>退出展示</button></footer></div>}
 </>
}
createRoot(document.getElementById('root')!).render(<App/>)
