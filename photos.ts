const target=400*1024
const invalid='無法讀取照片，請改用 JPG、PNG 或 WebP。'

export async function preparePhoto(form:FormData){
 const file=form.get('image')
 if(!(file instanceof File)||!file.size){form.delete('image');return}
 if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error(invalid)
 const url=URL.createObjectURL(file)
 const source=new Image()
 const canvas=document.createElement('canvas')
 try{
  source.src=url
  await source.decode().catch(()=>{throw Error(invalid)})
  const longest=Math.max(source.naturalWidth,source.naturalHeight)
  const encode=async(side:number,quality:number)=>{
   const scale=Math.min(1,side/longest)
   canvas.width=Math.max(1,Math.round(source.naturalWidth*scale))
   canvas.height=Math.max(1,Math.round(source.naturalHeight*scale))
   const ctx=canvas.getContext('2d')
   if(!ctx)throw Error('裝置記憶體不足，請選擇較小的照片。')
   ctx.fillStyle='white'
   ctx.fillRect(0,0,canvas.width,canvas.height)
   ctx.drawImage(source,0,0,canvas.width,canvas.height)
   return new Promise<Blob>((resolve,reject)=>canvas.toBlob(
    blob=>blob?resolve(blob):reject(Error('壓縮失敗，請選擇較小的照片。')),'image/jpeg',quality))
  }
  let large:Blob=file
  if(file.size>target||longest>2048){
   for(const [side,quality] of [[2048,.86],[1920,.78],[1600,.72],[1280,.68],[1024,.62]]){
    large=await encode(side,quality)
    if(large.size<=target)break
   }
   if(large.size>3145728)throw Error('壓縮後仍超過 3 MB，請換一張照片。')
   if(large.size<file.size||file.size>target)form.set('image',large,'photo.jpg')
   else large=file
  }
  // A second file is only worthwhile when the wall saves substantial bandwidth.
  if(large.size>160*1024){
   const small=await encode(480,.72)
   if(small.size<=large.size*.75&&small.size<=128*1024)form.set('thumbnail',small,'thumb.jpg')
  }
 }finally{
  URL.revokeObjectURL(url)
  canvas.width=canvas.height=0
 }
}
