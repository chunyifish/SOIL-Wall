from pathlib import Path
import base64, json, re

folder = Path('.stitch/designs')
def picture(n):
    return 'data:image/png;base64,' + base64.b64encode((folder/f'0{n}.png').read_bytes()).decode()

posts = []
for card in re.findall('<article.*?</article>', (folder/'02.html').read_text('utf8'), re.S):
    group, _, likes, _, comments = re.findall('<span[^>]*>(.*?)</span>', card, re.S)
    answer = re.search('<p[^>]*>(.*?)</p>', card, re.S)[1].strip()
    posts.append([group,answer,likes,comments])
assert len(posts)==8
html = """<!doctype html><html lang="zh-Hant"><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>SOIL Wall · 第二版</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f8faf8;color:#17291f;font:16px system-ui,'Microsoft JhengHei',sans-serif}
button{font:inherit;color:inherit;background:transparent;border:0;cursor:pointer;padding:9px 15px;border-radius:9px}
button:hover{background:#e4eee7}button[aria-pressed=true],.primary{background:#286746;color:white}.primary:hover{background:#175737}
nav,header,.row,.switch,footer{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
nav{background:white;border-bottom:1px solid #dce4de;padding:12px 4vw}nav strong{margin-right:auto;font-size:20px}nav strong span{color:#30704d}
main{width:min(92%,1380px);margin:32px auto}header{justify-content:space-between;margin:0 0 26px}h1{font-size:clamp(24px,2.5vw,38px);margin:0;letter-spacing:.01em}
.switch{padding:3px;background:#e9efea;border-radius:10px;gap:2px}.switch button{padding:6px 14px}
.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:20px;align-items:start}
article{padding:22px;background:white;border:1px solid #192f2014;border-radius:16px;margin-bottom:20px;cursor:zoom-in}
article:hover{border-color:#7d9b87}article p{font-size:clamp(18px,1.5vw,24px);line-height:1.6;margin:12px 0 18px;text-wrap:pretty}
article small,footer{font-size:15px;color:#42564d}footer{gap:18px}
.pastel article{background:var(--paper)}.photo{aspect-ratio:4/3;border-radius:10px;background-size:552% auto;margin:0 0 16px}
#slide{position:fixed;inset:0;background:#eff6ef;padding:6vh 7vw;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;overflow:auto}
#slide h2{font-size:clamp(18px,2.4vw,52px);font-weight:500;margin:0;color:#3c6150}
#quote{font-size:min(6.5vw,12vh);font-weight:700;line-height:1.45;text-wrap:balance;margin:6vh auto;max-width:14em}
#author{font-size:min(3vw,5vh)}#count{position:absolute;bottom:5%;font-variant-numeric:tabular-nums;color:#52675a}
#controls{position:absolute;right:2%;bottom:3%;background:white;border-radius:12px;opacity:0;transition:opacity .2s}
#controls.active,#controls:focus-within{opacity:1}#controls button{font-size:18px}
[hidden]{display:none!important}body.present{overflow:hidden}.still{display:block;margin:auto;max-height:calc(100dvh - 125px);max-width:100%;cursor:zoom-in}.still.big{max-height:none;max-width:none;width:1250px;cursor:zoom-out}
.tip{color:#4a6455;font-size:14px;text-align:center;margin:18px 0}
@media(max-width:900px){.cards{grid-template-columns:1fr 1fr}nav{gap:2px}nav button{padding:8px;font-size:14px}}
@media(max-width:600px){.cards{display:block}nav strong{width:100%}main{margin-top:18px}#quote{font-size:8.5vw}#author{font-size:20px}#count{bottom:13%}.still.big[alt="學生投稿"]{width:100%}}
</style>
<nav><strong><span>⚘</span> SOIL Wall</strong><button>我的看板</button><button>建立看板</button><button>學生投稿</button><button>協作牆</button><button>AI 分類</button><button class="primary" id="play">⛶　投影展示</button></nav>
<main><section id="board"><header><h1>冰塊放在哪裡融得最快？</h1><div class="row">便利貼<div class="switch"><button>白色</button><button>淡色</button></div></div></header>
<div class="cards"></div><p class="tip">點選回答即可投影　·　← → 切換回答　·　Esc 返回</p></section>
<section id="other" hidden><img class="still"><p class="tip">靜態設計稿　·　點圖放大</p></section></main>
<section id="slide" hidden><h2>冰塊放在哪裡融得最快？</h2><div id="quote"></div><div id="author"></div><div id="count"></div>
<div id="controls"><button aria-label="上一則">←</button><button aria-label="下一則">→</button><button>退出展示</button></div></section>
<script>
const posts=POSTS, images=IMAGES;
const $=s=>document.querySelector(s), tabs=[...document.querySelectorAll('nav button')].slice(0,5), colors=[...document.querySelectorAll('.switch button')];
const slide=$('#slide'),controls=$('#controls'),cards=$('.cards'),still=$('.still');
let current=0,timer;
function page(i){
 tabs.forEach((b,j)=>b.setAttribute('aria-pressed',i===j));
 $('#board').hidden=i!==3;$('#other').hidden=i===3;
 if(i!==3){still.src=images[i];still.alt=tabs[i].textContent;still.className='still'}
 scrollTo(0,0)
}
tabs.forEach((b,i)=>b.onclick=()=>page(i));still.onclick=()=>still.classList.toggle('big');
function tint(i){cards.classList.toggle('pastel',i===1);colors.forEach((b,j)=>b.setAttribute('aria-pressed',i===j))}
colors.forEach((b,i)=>b.onclick=()=>tint(i));
const palette=['#e2f0e6','#fcf2d9','#e4eef9','#f9e8e3','#fcf2d9','#e2f0e6','#f9e8e3','#e4eef9'];
posts.forEach(([group,answer,likes,replies],i)=>{
 if(i%2===0)cards.append(document.createElement('div'));
 let a=document.createElement('article');a.tabIndex=0;a.setAttribute('role','button');a.style.setProperty('--paper',palette[i]);
 a.innerHTML=`<small>${group}</small><p>${answer}</p><footer><span>♡ ${likes}</span><span>留言 ${replies}</span></footer>`;
 if(i===0||i===4){let photo=document.createElement('div');photo.className='photo';photo.style.backgroundImage='url('+images[3]+')';photo.style.backgroundPosition=i===0?'5.5% 33.1%':'62.3% 36.1%';a.lastChild.before(photo)}
 a.onclick=()=>present(i);a.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();present(i)}};cards.lastChild.append(a)
});
function change(i){
 current=(i+posts.length)%posts.length;
 const [name,answer]=posts[current];
 $('#quote').replaceChildren(...answer.split(/(?<=，)/).map(part=>{
   const phrase=document.createElement('span');phrase.style.display='inline-block';phrase.textContent=part;return phrase
 }));
 $('#author').textContent=name;$('#count').textContent='0'+(current+1)+' / 08'
}
function wake(){controls.classList.add('active');clearTimeout(timer);timer=setTimeout(()=>controls.classList.remove('active'),2100)}
function present(i){change(i);slide.hidden=false;document.body.classList.add('present');wake();slide.requestFullscreen?.().catch(()=>{})}
function leave(){slide.hidden=true;document.body.classList.remove('present');if(document.fullscreenElement)document.exitFullscreen()}
document.onfullscreenchange=()=>{if(!document.fullscreenElement)leave()};
$('#play').onclick=()=>present(0);slide.onpointermove=wake;slide.onclick=wake;
controls.children[0].onclick=()=>change(current-1);controls.children[1].onclick=()=>change(current+1);controls.children[2].onclick=leave;
controls.onpointerdown=e=>e.preventDefault();
onkeydown=e=>{if(slide.hidden)return;if(e.key==='Escape')leave();if(e.key==='ArrowRight')change(current+1);if(e.key==='ArrowLeft')change(current-1)};
tint(1);page(0)
</script></html>"""
Path('SOIL-Wall-v2.html').write_text(html.replace('POSTS',json.dumps(posts,ensure_ascii=False)).replace('IMAGES',json.dumps([picture(i) for i in [7,3,6,2,5]])),encoding='utf8')
