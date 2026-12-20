import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
const config=JSON.parse(readFileSync('wrangler.json'))
if(config.name!=='soil-wall'||config.r2_buckets[0].bucket_name!=='soil-wall-images'||config.routes||config.route)
  throw Error('請確認 SOIL Wall 獨立設定')
if(!existsSync('.dev.vars')) writeFileSync('.dev.vars','TEACHER_PASSWORD='+randomBytes(12).toString('hex')+'\n',{flag:'wx'})
console.log('本機教師密碼請查看專案內 .dev.vars，勿分享此檔。')
