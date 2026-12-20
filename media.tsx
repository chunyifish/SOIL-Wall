import {useEffect,useRef,useState} from 'react'
import {Eraser,Undo2,Trash2,Camera} from 'lucide-react'

const inks=['#192e23','#286747','#c24130','#2b6cb0']

export function DrawPad({done,cancel}:{done:(file:File)=>void,cancel:()=>void}){
 const ref=useRef<HTMLCanvasElement>(null)
 const drawing=useRef(false)
 const last=useRef<{x:number,y:number}|null>(null)
 const history=useRef<ImageData[]>([])
 const [color,setColor]=useState(inks[0])
 const [erase,setErase]=useState(false)
 const [thick,setThick]=useState(false)

 useEffect(()=>{
  const c=ref.current!,ctx=c.getContext('2d')!
  ctx.fillStyle='#ffffff'
  ctx.fillRect(0,0,c.width,c.height)
  history.current=[ctx.getImageData(0,0,c.width,c.height)]
 },[])

 const point=(e:React.PointerEvent<HTMLCanvasElement>)=>{
  const r=ref.current!.getBoundingClientRect()
  return {x:(e.clientX-r.left)*ref.current!.width/r.width,y:(e.clientY-r.top)*ref.current!.height/r.height}
 }
 const saveSnap=()=>{
  const c=ref.current!,ctx=c.getContext('2d')!
  history.current.push(ctx.getImageData(0,0,c.width,c.height))
  if(history.current.length>16)history.current.shift()
 }
 const start=(e:React.PointerEvent<HTMLCanvasElement>)=>{
  e.currentTarget.setPointerCapture(e.pointerId)
  drawing.current=true
  const p=point(e)
  last.current=p
  const ctx=ref.current!.getContext('2d')!
  ctx.lineCap='round';ctx.lineJoin='round'
  ctx.strokeStyle=erase?'#ffffff':color
  ctx.lineWidth=erase?22:(thick?8:3.5)
  ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(p.x+.1,p.y+.1);ctx.stroke()
 }
 const move=(e:React.PointerEvent<HTMLCanvasElement>)=>{
  if(!drawing.current||!last.current)return
  const p=point(e),ctx=ref.current!.getContext('2d')!
  ctx.beginPath();ctx.moveTo(last.current.x,last.current.y);ctx.lineTo(p.x,p.y);ctx.stroke()
  last.current=p
 }
 const stop=()=>{
  if(!drawing.current)return
  drawing.current=false;last.current=null;saveSnap()
 }
 const undo=()=>{
  if(history.current.length<=1)return
  history.current.pop()
  ref.current!.getContext('2d')!.putImageData(history.current.at(-1)!,0,0)
 }
 const clear=()=>{
  const c=ref.current!,ctx=c.getContext('2d')!
  ctx.fillStyle='#ffffff';ctx.fillRect(0,0,c.width,c.height);saveSnap()
 }
 const useDrawing=()=>{
  ref.current!.toBlob(blob=>{
   if(blob)done(new File([blob],'sketch.png',{type:'image/png'}))
  },'image/png')
 }
 return <div className="veil"><div className="panel pad-panel" role="dialog" aria-label="手繪圖">
  <header><h2>手繪圖</h2><button type="button" onClick={cancel}>✕</button></header>
  <canvas ref={ref} width={640} height={480} className="pad-canvas"
   onPointerDown={start} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop}/>
  <div className="pad-tools">
   {inks.map(c=><button key={c} type="button" aria-label={'畫筆 '+c} className={'swatch'+(!erase&&color===c?' on':'')} style={{background:c}} onClick={()=>{setColor(c);setErase(false)}}/>)}
   <button type="button" aria-pressed={thick} onClick={()=>setThick(!thick)}>{thick?'粗':'細'}</button>
   <button type="button" aria-label="橡皮擦" aria-pressed={erase} onClick={()=>setErase(!erase)}><Eraser/></button>
   <button type="button" aria-label="復原" onClick={undo}><Undo2/></button>
   <button type="button" aria-label="清除" onClick={clear}><Trash2/></button>
  </div>
  <button type="button" className="primary" onClick={useDrawing}>使用這張手繪圖</button>
 </div></div>
}

export function CameraPad({done,cancel}:{done:(file:File)=>void,cancel:()=>void}){
 const videoRef=useRef<HTMLVideoElement>(null)
 const [err,setErr]=useState('')
 const [ready,setReady]=useState(false)
 useEffect(()=>{
  let stream:MediaStream|undefined,active=true
  if(!navigator.mediaDevices?.getUserMedia){setErr('此瀏覽器不支援直接開啟相機，請改用「照片」或貼上截圖。');return}
  navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'},audio:false})
   .then(s=>{
    if(!active){s.getTracks().forEach(t=>t.stop());return}
    stream=s
    if(videoRef.current){videoRef.current.srcObject=s;videoRef.current.play().catch(()=>{});setReady(true)}
   })
   .catch(()=>setErr('無法開啟相機，請確認權限或改用「照片」。'))
  return ()=>{active=false;stream?.getTracks().forEach(t=>t.stop())}
 },[])
 const snap=()=>{
  const v=videoRef.current
  if(!v||!v.videoWidth)return
  const c=document.createElement('canvas')
  c.width=v.videoWidth;c.height=v.videoHeight
  c.getContext('2d')!.drawImage(v,0,0,c.width,c.height)
  c.toBlob(blob=>{
   if(blob)done(new File([blob],'camera.jpg',{type:'image/jpeg'}))
  },'image/jpeg',.9)
 }
 return <div className="veil"><div className="panel pad-panel" role="dialog" aria-label="相機拍照">
  <header><h2>相機拍照</h2><button type="button" onClick={cancel}>✕</button></header>
  {err?<p role="alert">{err}</p>:<video ref={videoRef} playsInline muted className="cam-video"/>}
  {!err&&<button type="button" className="primary" disabled={!ready} onClick={snap}><Camera/> 拍照並附加</button>}
 </div></div>
}
