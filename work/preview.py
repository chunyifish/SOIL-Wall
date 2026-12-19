from pathlib import Path
from base64 import b64encode
from playwright.sync_api import sync_playwright
labels=['我的看板','建立看板','學生投稿','協作牆','AI 分類']
files=[1,3,6,2,5]
html="""<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SOIL Wall ｜ 介面初稿</title>
<style>*{box-sizing:border-box}body{margin:0;background:#e9eeea;color:#173526;font:16px system-ui,sans-serif}nav{display:flex;align-items:center;justify-content:center;gap:5px;padding:10px;background:white;flex-wrap:wrap}button{font:inherit;cursor:pointer;color:inherit;border:none;background:none;border-radius:8px;padding:9px 14px}button[aria-pressed=true]{background:#286746;color:white}main{padding:14px;display:grid;justify-items:center}img{max-width:100%;max-height:calc(100dvh - 132px);cursor:zoom-in;border-radius:8px;box-shadow:0 2px 12px #15352314}img.large{max-height:none;cursor:zoom-out}p{font-size:14px;text-align:center;margin:10px 0 0}img[hidden]{display:none}@media(max-width:600px){button{font-size:14px;padding:9px 5px}nav{gap:0;padding:6px 0}main{padding:6px}img.large{max-width:none;width:980px}img.large[alt=學生投稿]{width:100%}}</style>
<nav>"""+''.join(f'<button>{x}</button>' for x in labels)+'</nav><main>'
for x,i in zip(labels,files):
    data=b64encode(Path(f'.stitch/designs/0{i}.png').read_bytes()).decode()
    html+=f'<img hidden alt="{x}" src="data:image/png;base64,{data}">'
html+="""<p>SOIL Wall　介面初稿 · 點圖放大，按 ← → 換頁</p></main>
<script>let n=3;const tabs=[...document.querySelectorAll('button')],pics=[...document.images];
function show(i){n=(i+5)%5;tabs.forEach((b,j)=>{b.setAttribute('aria-pressed',j===n);pics[j].hidden=j!==n;pics[j].className='' });window.scrollTo(0,0)}
tabs.forEach((b,i)=>{b.onclick=()=>show(i);pics[i].onclick=()=>pics[i].classList.toggle('large')});
onkeydown=e=>{if(e.key==='ArrowRight')show(n+1);if(e.key==='ArrowLeft')show(n-1)};show(n)</script></html>"""
out=Path('SOIL-Wall-v1.html')
out.write_text(html,encoding='utf-8')
with sync_playwright() as p:
    browser=p.chromium.launch(channel='msedge',headless=True)
    page=browser.new_page()
    page.goto(out.resolve().as_uri())
    for w,h in [(1366,768),(390,844)]:
        page.set_viewport_size(dict(width=w,height=h))
        for label in labels:
            page.get_by_role('button',name=label).click()
            assert page.locator('img:visible').get_attribute('alt')==label
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth && [...document.images].every(i=>i.naturalWidth>0)')
        page.keyboard.press('ArrowLeft')
        assert page.locator('img:visible').get_attribute('alt')=='協作牆'
        page.locator('img:visible').click()
        assert page.locator('img.large').count()==1
        print(w,'OK')
    browser.close()
