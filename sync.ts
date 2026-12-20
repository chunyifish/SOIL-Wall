// One in-flight read per viewer. A notification during a read schedules one trailing batch.
export function boardSync(read:(suffix:string)=>Promise<any>,apply:(board:any)=>void){
 const posts=new Map<string,any>()
 let cursor:number|undefined,dirty=false,running:Promise<void>|undefined
 async function drain(){
  try{
   while(dirty){
    if(cursor!==undefined)await new Promise(resolve=>setTimeout(resolve,180))
    dirty=false
    const data=await read(cursor===undefined?'':'?since='+cursor)
    if(!data.delta)posts.clear()
    for(const id of data.removed)posts.delete(id)
    for(const post of data.posts)posts.set(post.id,post)
    cursor=data.cursor
    apply({...data,posts:[...posts.values()].sort((a,b)=>b.position-a.position)})
   }
  }finally{running=undefined}
 }
 return ()=>{
  dirty=true
  return running??=drain()
 }
}
