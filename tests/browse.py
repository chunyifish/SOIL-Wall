"""Generate local JPEG fixtures or measure the real mobile layout for browse.mjs."""
import json, sys
from pathlib import Path
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright

if sys.argv[1]=='fixtures':
    folder=Path(sys.argv[2])
    for width,quality in [(480,51),(1280,45)]:
        im=Image.effect_noise((width,width*3//4),48)
        draw=ImageDraw.Draw(im)
        for i in range(200):
            draw.rectangle((0,0,60,20),fill=255)
            draw.text((4,3),str(i),fill=0)
            im.save(folder/f'{width}-{i}.jpg',quality=quality)
    sys.exit()

url=sys.argv[1]
assert url.startswith('http://127.0.0.1:')
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge')
    page=browser.new_page(viewport={'width':390,'height':844},is_mobile=True,has_touch=True)
    def route(r):
        path=r.request.url.split('/',3)[-1]
        if not r.request.url.startswith(url.split('/#')[0]+'/'):
            return r.abort()
        if path.startswith('api/'):
            return r.continue_()
        if not path or path.startswith('assets/'):
            return r.fulfill(path=Path('dist')/(path or 'index.html'))
        r.abort()
    page.route('**/*',route)
    page.goto(url,wait_until='domcontentloaded')
    page.wait_for_function('document.querySelectorAll(".preview img").length===200')
    steps=[]
    for i in range(20):
        step=page.evaluate("""async i=>{
          const imgs=[...document.querySelectorAll('.preview img')]
          if(i) imgs[i].scrollIntoView({block:'center'})
          const visible=imgs.filter(el=>{
            const r=el.getBoundingClientRect()
            return r.top<innerHeight && r.bottom>0
          })
          await Promise.all(visible.map(el=>el.decode()))
          const ms=Math.round(performance.now())
          await new Promise(resolve=>setTimeout(resolve,250))
          const loaded=imgs.filter(el=>el.naturalWidth===480)
          if(!visible.length||visible.some(el=>!loaded.includes(el))||
             loaded.some(el=>!el.src.includes('/api/thumb/'))) throw Error('Invalid thumbnail')
          return {visible:visible.map(el=>imgs.indexOf(el)), loaded:loaded.map(el=>imgs.indexOf(el)),ms}
        }""",i)
        steps.append(step)
        if 19 in step['visible']: break
    assert set(range(20))<=set(j for s in steps for j in s['visible'])
    print(json.dumps(steps))
    browser.close()
