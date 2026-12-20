"""Local by default. --cloud-smoke creates one isolated synthetic board on SOIL Wall."""
import io, json, sys, uuid
from pathlib import Path
from PIL import Image
from playwright.sync_api import sync_playwright

cloud=sys.argv[1:]==['--cloud-smoke']
url='https://soil-wall.ntputec.workers.dev' if cloud else 'http://127.0.0.1:8791'
password=(json.loads(Path('.env.cloud.json').read_text())['TEACHER_PASSWORD'] if cloud
          else Path('.dev.vars').read_text().strip().split('=',1)[1])
title='圖片功能驗證 '+uuid.uuid4().hex[:10]
fixture=io.BytesIO()
Image.effect_noise((3200,2400),48).save(fixture,format='JPEG',quality=96)
assert fixture.tell()>3145728
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge')
    t=browser.new_page(viewport={'width':1366,'height':768})
    s=browser.new_page(viewport={'width':390,'height':844},has_touch=True,is_mobile=True)
    for p in (t,s):
        p.set_default_timeout(12000)
    t.goto(url)
    t.locator('[name=password]').fill(password)
    t.locator('.panel .primary').click()
    t.get_by_text('建立看板',exact=True).click()
    t.locator('[name=title]').fill(title)
    t.locator('.panel .primary').click()
    t.get_by_text('● 已連線').wait_for()
    t.get_by_text('分享',exact=True).click()
    link=t.locator('.panel input').input_value()
    key=link.split('/')[-1]
    assert link==url+'/#join/'+str(uuid.UUID(key))
    t.get_by_text('✕').click()
    def board():
        data=t.request.get(url+'/api/board/'+key).json()
        assert data['title']==title
        return data['posts']
    def action(path,data):
        r=t.request.post(url+'/api/'+path,headers={'Origin':url,'X-Visitor':str(uuid.uuid4())},data=data)
        assert r.ok,r.status
    paths=[]
    try:
        assert not board()
        s.goto(link)
        s.get_by_text('● 已連線').wait_for()
        urls=[]
        t.on('request',lambda r:urls.append(r.url))
        spacer=t.add_style_tag(content='.wall{margin-top:12000px}')
        s.get_by_text('新增貼文').tap()
        s.locator('[name=text]').fill('圖片測試')
        s.locator('[name=image]').set_input_files(dict(name='test.jpg',mimeType='image/jpeg',buffer=fixture.getvalue()))
        s.get_by_text('發布貼文').tap()
        t.locator('.preview img').wait_for(state='attached')
        post,=board()
        assert post['thumbnail']
        thumb,large=paths=[url+'/api/'+kind+'/'+key+'/'+post['id'] for kind in ['thumb','image']]
        t.wait_for_timeout(500)
        assert thumb not in urls and large not in urls
        spacer.evaluate('el=>el.remove()')
        t.wait_for_function('document.querySelector(".preview img").naturalWidth===480')
        assert thumb in urls and large not in urls
        t.locator('.preview').click()
        t.wait_for_function('document.fullscreenElement && document.querySelector("dialog img")?.naturalWidth>480')
        assert large in urls
        t.keyboard.press('Escape')
        t.locator('dialog').wait_for(state='hidden')
        s.evaluate('document.documentElement.requestFullscreen=undefined')
        s.locator('.preview').tap()
        s.wait_for_function('document.querySelector("dialog img")?.naturalWidth>480')
        s.locator('dialog button').tap()
        s.locator('dialog').wait_for(state='hidden')
        for p in (s,t):
            assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
        for path,limit in [(thumb,131072),(large,409600)]:
            data=t.request.get(path).body()
            with Image.open(io.BytesIO(data)) as im:
                print('original',fixture.tell(),'bytes; output',len(data),im.size)
                assert im.width*3==im.height*4 and len(data)<=limit
        if not cloud:
            small=io.BytesIO()
            Image.effect_noise((640,480),40).save(small,format='JPEG',quality=78)
            assert 128*1024<small.tell()<160*1024
            s.get_by_text('新增貼文').tap()
            s.locator('[name=image]').set_input_files(dict(name='small.jpg',mimeType='image/jpeg',buffer=small.getvalue()))
            s.get_by_text('發布貼文').tap()
            t.wait_for_function('document.querySelectorAll(".preview img").length===2 && document.querySelector(".preview img").naturalWidth===640')
            item=board()[0]
            assert item['image'] and not item['thumbnail']
            paths.append(url+'/api/image/'+key+'/'+item['id'])
            assert t.request.get(paths[-1]).body()==small.getvalue()
            assert t.request.get(url+'/api/thumb/'+key+'/'+item['id']).status==404
            print('Small photo remains a single file')
            old=t.request.get(thumb).body()
            r=s.request.post(url+'/api/post/'+key,headers={'Origin':url,'X-Visitor':str(uuid.uuid4())},
                             multipart={'image':dict(name='old.jpg',mimeType='image/jpeg',buffer=old)})
            assert r.ok
            t.wait_for_function('document.querySelectorAll(".preview img").length===3 && document.querySelector(".preview img").naturalWidth===480')
            assert '/api/image/' in t.locator('.preview img').first.get_attribute('src')
            print('Legacy single-image post OK')
        print('Lazy load, full-screen, touch fallback and size checks OK')
    finally:
        for post in board():
            action('remove/'+key+'/'+post['id'],{})
        assert not board()
        for path in paths: assert t.request.get(path).status==404
        action('manage/'+key,{'state':'trash'})
        action('logout',{})
        print('Cleanup OK')
        browser.close()
