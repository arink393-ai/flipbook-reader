/* reader-enhance.js — 翻頁閱讀器增強外掛
 * 用一行 <script src="reader-enhance.js"></script> 引入即可（放在主程式 </script> 之後）。
 * 全部以「附加／覆寫全域函式」的方式運作，完全不動主程式；主程式改版也不受影響。
 *
 * 內容：
 *  1) PWA：注入 manifest / apple-touch-icon / theme-color 等 <head> 標籤（可安裝到主畫面、獨立視窗）
 *  2) 朗讀逐字高亮，抓「完整一個單字」：
 *     a. 用瀏覽器原生 Intl.Segmenter 斷詞——整個英文單字（含 don't、well-known）算一個詞，標點分開
 *     b. 修正 pdf.js 把一個字拆成多塊（如 inclusive → 「i」＋「nclusive」）造成開頭字母漏標的問題：
 *        依「實際渲染幾何」把相鄰、緊貼、無空白、跨不同文字節點的碎片重新合併成一個完整單字
 *        （用實際畫面座標比 pdf.js 回報的字寬更準，而字寬回報不準正是原本會漏字的主因）
 *  …（3～21 見各段說明）
 * 22) 用網址開啟論文／文章（arXiv、DOI、ERIC、PDF 連結、網頁文字版→EPUB）
 * 23) 整頁翻譯側邊面板　24) 手機選單加「用網址開啟」「整頁翻譯」
 * 25) 摘要小幫手（免金鑰：複製給 AI → 貼回匯入）＋論文摘要格式＋下載摘要
 * 26) 一鍵開啟資料夾：整個資料夾匯入書庫並放進同名資料夾（可拖曳資料夾；iPhone 改多選檔案）
 * 27) 平板排版：選單置中、橫放 EPUB 自動雙頁、直放單頁
 */
(function(){
  'use strict';

  /* ---------- 1) PWA <head> 標籤 ---------- */
  function injectPWA(){
    if(location.protocol==='file:')return; // Standalone HTML has no relative manifest/icon assets.
    const head=document.head||document.getElementsByTagName('head')[0];
    if(!head)return;
    const add=(sel,make)=>{ if(!head.querySelector(sel)) head.appendChild(make()); };
    const link=(attrs)=>{ const l=document.createElement('link'); for(const k in attrs) l.setAttribute(k,attrs[k]); return l; };
    const meta=(name,content)=>{ const m=document.createElement('meta'); m.name=name; m.content=content; return m; };
    add('link[rel="manifest"]',            ()=>link({rel:'manifest',href:'manifest.json'}));
    add('link[rel="apple-touch-icon"]',    ()=>link({rel:'apple-touch-icon',href:'icons/apple-touch-icon.png'}));
    add('link[rel="icon"]',                ()=>link({rel:'icon',type:'image/png',sizes:'192x192',href:'icons/icon-192.png'}));
    add('meta[name="theme-color"]',                        ()=>meta('theme-color','#171a20'));
    add('meta[name="apple-mobile-web-app-capable"]',       ()=>meta('apple-mobile-web-app-capable','yes'));
    add('meta[name="apple-mobile-web-app-status-bar-style"]',()=>meta('apple-mobile-web-app-status-bar-style','black-translucent'));
    add('meta[name="apple-mobile-web-app-title"]',         ()=>meta('apple-mobile-web-app-title','翻頁閱讀器'));
  }
  injectPWA();

  /* ---------- 2a) 更準的斷詞：Intl.Segmenter（覆寫全域 tokenize） ---------- */
  const seg=(typeof Intl!=='undefined' && Intl.Segmenter)
    ? new Intl.Segmenter(undefined,{granularity:'word'}) : null;
  const CJK=/[㐀-龿぀-ヿ가-힣]/;
  if(seg && typeof window.tokenize==='function'){
    window.tokenize=function(txt){
      const out=[]; let i=0;
      while(i<txt.length){
        const c=txt[i];
        if(/\s/.test(c)){ i++; continue; }
        if(CJK.test(c)){ out.push({s:i,e:i+1}); i++; continue; }   // 中文逐字，卡拉OK照舊
        let j=i; while(j<txt.length && !/\s/.test(txt[j]) && !CJK.test(txt[j])) j++;
        const run=txt.slice(i,j); let hit=false;
        for(const s of seg.segment(run)){
          if(s.isWordLike){ out.push({s:i+s.index, e:i+s.index+s.segment.length}); hit=true; }
        }
        if(!hit) out.push({s:i,e:j});   // 純標點也保留，高亮才不會卡住
        i=j;
      }
      return out;
    };
  }

  /* ---------- 2b) 重寫 wordRanges：片段邊界一律視為斷詞邊界 ----------
   * 逐字高亮偶爾一次框住 2~4 個字（例如「volume demonstrate」），原因是主程式的
   * splitBodySpans 會把相鄰兩個字片段標記為 joinNext（誤判成同一個字，因 pdf.js 對每個字用
   * transform:scaleX 縮放、字距判斷在兩端對齊掃描書上失準）；重建文字時中間就少了空白，
   * 「volumedemonstrate」被 Segmenter 當成一個字 → 高亮跨兩字。
   * 這裡重寫 wordRanges：相鄰片段之間「一律」補一個空白，相鄰單字就絕不會被黏成同一個 token。
   * 最壞情況只是「真的被拆開的字」變成兩個 token（各自仍會被高亮），遠比黏成一團好。 */
  (function(){
    if(typeof window.wordRanges!=='function') return;
    const orig=window.wordRanges;
    window.wordRanges=function(parts){
      try{
        if(!parts||!parts.length) return [];
        let full=''; const map=[];
        parts.forEach((p,idx)=>{
          if(!p?.span)return;
          const whole=p.span.textContent||'';
          const so=Math.max(0,Math.min(whole.length,p.so)), eo=Math.max(so,Math.min(whole.length,p.eo));
          const walker=document.createTreeWalker(p.span,NodeFilter.SHOW_TEXT);let node,offset=0;
          while(node=walker.nextNode()){
            for(let k=0;k<node.nodeValue.length;k++)if(offset+k>=so&&offset+k<eo)map.push({node,pos:k,span:p.span});
            offset+=node.nodeValue.length;
          }
          full+=whole.slice(so,eo);
          if(idx<parts.length-1){ full+=' '; map.push(null); }   // 一律以空白分隔片段
        });
        const toks=(typeof window.tokenize==='function')?window.tokenize(full):[];
        const words=[];
        toks.forEach(t=>{
          if(t.s>=map.length) return;
          const endIdx=Math.min(t.e,map.length)-1;
          if(endIdx<t.s) return;
          const si=map[t.s], ei=map[endIdx];
          if(!si||!ei) return;
          words.push({startNode:si.node,startPos:si.pos,endNode:ei.node,endPos:ei.pos+1,
            span:si.span,text:full.slice(t.s,t.e),charStart:t.s,charEnd:t.e});
        });
        return words;
      }catch(e){ try{ return orig.call(this,parts); }catch(_){ return []; } }
    };
  })();

  /* ---------- 3) 簡體 → 繁體（可開關、狀態記憶、翻頁自動套用） ----------
   * 用 OpenCC（業界標準，詞彙級：頭髮／裡面／乾燥／麵條 這類上下文字才會正確）。
   * 只在按下開關後才延遲載入字典（約 1MB，之後瀏覽器會快取）。
   * 用 MutationObserver「只監看新增節點」來轉換，避免改字造成無限迴圈；
   * 簡→繁是「字數 1:1」，因此不會破壞逐字高亮的位移。
   * 註：PDF 一般模式的頁面是圖片（canvas），轉換會套在其上的文字層——
   *     朗讀／選字／查詞會變繁體；要「看到」繁體請切「重排模式」（文字才是可見的）。 */
  (function(){
    const LS='reader_s2t_on';
    let enabled=false; try{ enabled=localStorage.getItem(LS)==='1'; }catch(e){}
    let convert=null, loading=null, observer=null, btn=null;
    const origMap=new WeakMap();
    const HAN=/[㐀-鿿豈-﫿]/;   // 中日韓統一表意文字（含相容區）

    function loadOpenCC(){
      if(convert) return Promise.resolve(convert);
      if(loading) return loading;
      loading=new Promise((res,rej)=>{
        if(window.OpenCC) return res();
        const s=document.createElement('script');
        s.src='https://cdn.jsdelivr.net/npm/opencc-js@1.0.5/dist/umd/full.js';
        s.onload=()=>res(); s.onerror=()=>rej(new Error('opencc load failed'));
        document.head.appendChild(s);
      }).then(()=>{ convert=window.OpenCC.Converter({from:'cn',to:'tw'}); return convert; });
      return loading;
    }
    function toast(m){ try{ if(typeof window.toast==='function'){window.toast(m);return;} }catch(e){} }

    function convertNode(n){
      if(!convert||!n||!n.nodeValue||!HAN.test(n.nodeValue)) return;
      if(!origMap.has(n)) origMap.set(n,n.nodeValue);
      const t=convert(n.nodeValue);
      if(t!==n.nodeValue) n.nodeValue=t;
    }
    function convertTree(root){
      if(!root||!root.querySelectorAll) { if(root&&root.nodeType===3)convertNode(root); return; }
      const layers = root.classList&&root.classList.contains('textLayer') ? [root] : root.querySelectorAll('.textLayer');
      layers.forEach(tl=>{
        const w=document.createTreeWalker(tl,NodeFilter.SHOW_TEXT,null); let n;
        while(n=w.nextNode()) convertNode(n);
      });
    }
    function convertAllVisible(){ document.querySelectorAll('.textLayer').forEach(convertTree); }
    function revertVisible(){
      document.querySelectorAll('.textLayer').forEach(tl=>{
        const w=document.createTreeWalker(tl,NodeFilter.SHOW_TEXT,null); let n;
        while(n=w.nextNode()){ if(origMap.has(n)) n.nodeValue=origMap.get(n); }
      });
    }
    function startObserver(){
      if(observer) return;
      const book=document.getElementById('book')||document.body;
      observer=new MutationObserver(recs=>{
        if(!convert) return;
        for(const r of recs){
          r.addedNodes && r.addedNodes.forEach(node=>{
            if(node.nodeType===3){ const tl=node.parentElement&&node.parentElement.closest&&node.parentElement.closest('.textLayer'); if(tl)convertNode(node); }
            else if(node.nodeType===1){
              if(node.closest && node.closest('.textLayer')) convertTree(node);
              else convertTree(node);   // node 可能自身或子孫含 .textLayer
            }
          });
        }
      });
      observer.observe(book,{childList:true,subtree:true});
    }
    function stopObserver(){ if(observer){ observer.disconnect(); observer=null; } }

    async function enable(){
      enabled=true; try{localStorage.setItem(LS,'1');}catch(e){} updateBtn();
      try{ await loadOpenCC(); }
      catch(e){ toast('簡繁轉換元件載入失敗，請確認網路連線'); enabled=false; try{localStorage.setItem(LS,'0');}catch(_){} updateBtn(); return; }
      if(!enabled){ updateBtn(); return; }
      convertAllVisible(); startObserver();
    }
    function disable(){
      enabled=false; try{localStorage.setItem(LS,'0');}catch(e){} updateBtn();
      stopObserver(); revertVisible();
    }

    function updateBtn(){
      if(btn){ btn.classList.toggle('on',enabled); btn.setAttribute('aria-pressed',enabled?'true':'false');
        btn.title=enabled?'簡體→繁體：開啟中（點按關閉）':'把簡體字轉成繁體（點按開啟）'; }
      const tile=document.getElementById('mS2tTile'); if(tile) tile.classList.toggle('on',enabled);
    }
    window.__readerS2T={ isOn:()=>enabled, toggle:()=>{ enabled?disable():enable(); } };
    function mkBtn(){
      // 電腦版：放進上方工具列「護眼模式」旁（以前是浮在頁面左上角，會擋到頁面）；
      // 手機版：按鈕隱藏，改由 ☰ 選單裡的「簡→繁」磚塊操作（見第 16 段）
      btn=document.createElement('button'); btn.id='s2tToggle'; btn.type='button';
      btn.addEventListener('click',()=>{ enabled?disable():enable(); });
      const elder=document.getElementById('elderBtn');
      if(!document.body.classList.contains('m-ui') && elder){
        btn.className='btn'; btn.innerHTML='<span class="ico">繁</span><span class="t">簡→繁</span>';
        elder.insertAdjacentElement('afterend',btn);
      }else{
        btn.style.display='none'; document.body.appendChild(btn);
      }
      updateBtn();
    }
    function init(){ mkBtn(); if(enabled) enable(); }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
  })();

  /* ---------- 4) 背景／鎖屏播放：MediaSession ----------
   * 讓手機系統知道「正在播放朗讀」，因而：
   *   - 鎖屏／控制中心顯示播放控制（播放／暫停／停止）
   *   - 系統維持音訊工作階段，切到背景或鎖屏時較不會被中止（大幅提高續播成功率）
   * 只對「真正的音檔」引擎有效（手機自然語音／雲端語音）；裝置內建語音（Web Speech）
   * 在 iOS 背景／鎖屏一定會停，這是平台限制，本外掛無法突破——會在狀態列提示改用音檔引擎。
   * 全部用讀取全域狀態＋驅動現有按鈕的方式，不改主程式。 */
  (function(){
    if(!('mediaSession' in navigator)) return;
    const ms=navigator.mediaSession;
    // 直接讀取主程式的全域朗讀狀態；若未定義（版本改名）則安靜退出，不影響其他功能
    const readState=()=>{ try{ return {reading:reading, paused:paused}; }catch(e){ return null; } };
    const call=name=>{ try{ if(typeof window[name]==='function'){ window[name](); return true; } }catch(e){} return false; };
    const clickId=id=>{ const el=document.getElementById(id); if(el){ el.click(); return true; } return false; };

    function bookTitle(){
      const f=document.getElementById('filename'); const t=(f&&f.textContent||'').trim();
      const m=document.getElementById('mTitle'); const mt=(m&&m.textContent||'').trim();
      return t || mt || document.title || '翻頁閱讀器';
    }
    let curTitle='';
    function ensureMeta(){
      const t=bookTitle();
      if(t===curTitle&&ms.metadata?.title===t) return;
      try{ if(typeof MediaMetadata!=='undefined'){ ms.metadata=new MediaMetadata({title:t, artist:'朗讀中', album:'翻頁閱讀器'}); curTitle=t; } }catch(e){}
    }

    // 鎖屏／控制中心的動作 → 驅動主程式既有控制
    const H=(name,fn)=>{ try{ ms.setActionHandler(name,fn); }catch(e){} };
    H('play',()=>call('resumeReading'));
    H('pause',()=>call('pauseReading'));
    H('stop',  ()=>{ if(!call('stopReading')) clickId('stopBtn')||clickId('mPlayStop'); });

    // 依主程式的朗讀狀態同步系統播放狀態
    let last='';
    setInterval(()=>{
      const s=readState();
      if(!s || typeof s.reading!=='boolean'){ return; }   // 主程式變數名若改變則安靜退出
      let st = s.reading ? (s.paused ? 'paused' : 'playing') : 'none';
      if(st!=='none') ensureMeta();
      if(st!==last){ try{ ms.playbackState=st; }catch(e){} last=st; }
    }, 700);
  })();

  /* ---------- 5) 一鍵「背景朗讀」：連續音軌，切 App／鎖屏都不停 ----------
   * 一般朗讀是「一句一句」播；手機切到背景時 JS 會被系統凍結，句與句、翻頁之間就會斷。
   * 這顆按鈕改走 App 內建、已驗證的作法：把接下來的內容一次做成「一整條連續音檔」再播放，
   * 因為是單一音軌、句子間不需要 JS，所以退出到桌面、切換 App、鎖屏都能持續播放。
   * 直接呼叫主程式的 startSleepBackground()，只是免去「先手動選分鐘數」的步驟。
   * 需要「手機自然語音」；若尚未設定，主程式會自動切到該引擎並開啟設定引導。 */
  (function(){
    let btn=null;
    const bgOn=()=>{ try{ return !!backgroundSleep; }catch(e){ return false; } };
    // 偵測「iOS 且從主畫面 App 圖示開啟（獨立視窗模式）」——這種情況 iOS 會在切換 App 時
    // 把整個網頁 App 凍結，聲音一定停，任何網頁程式都無法突破；需改用 Safari 分頁才行。
    const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) ||
                  (/Mac/.test(navigator.platform) && navigator.maxTouchPoints>1);
    const standalone = (window.navigator.standalone===true) ||
                       (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    const iosStandalone = isIOS && standalone;
    function toast(m){ try{ if(typeof window.toast==='function'){ window.toast(m); return true; } }catch(e){} return false; }
    function start(){
      if(iosStandalone){
        // 直接告知限制，別讓使用者以為按鈕壞了
        if(!toast('主畫面模式的背景播放可能受系統限制；若鎖屏會停，請改用 Safari 分頁開啟。'))
          alert('主畫面模式的背景播放可能受系統限制；若鎖屏會停，請改用 Safari 分頁開啟。');
        // Still allow playback: platform behavior varies by OS version. Never promise background continuity.
      }
      // 沒有連續音軌能力（未設定手機語音 Worker）時，startSleepBackground 會自行引導設定
      const sel=document.getElementById('sleepSel');
      if(sel){ const v=parseInt(sel.value,10); if(!(v>=5&&v<=60)) sel.value='30'; }  // 預設一次準備約 30 分鐘
      try{
        if(typeof window.startSleepBackground==='function') window.startSleepBackground();
        else if(typeof startSleepBackground==='function') startSleepBackground();
      }catch(e){}
    }
    window.__readerBg={ start, isOn:bgOn };
    function mkBtn(){
      // 不再浮在頁面上：電腦版下方工具列本來就有「睡眠背景播放」；手機版改由 ☰ 選單的「背景朗讀」磚塊啟動（第 16 段）
      btn=document.createElement('button');
      btn.id='bgReadToggle'; btn.type='button'; btn.textContent='🎧 背景'; btn.style.display='none';
      btn.title='一鍵背景朗讀：把接下來的內容做成連續音檔，切換 App／鎖屏也不停（需用「手機自然語音」）';
      btn.addEventListener('click', start);
      document.body.appendChild(btn);
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',mkBtn); else mkBtn();
  })();

  /* Voice routing is now shared by every playback path in reader-core.js. */
  /* ---------- 7) 修正：手機放大後可拖曳／捲動到整頁（含左半邊） ----------
   * 主程式的 .scroller 用 justify-content:center 置中，但寬度只鎖在 100%；放大後書比畫面大時，
   * 左側會溢出到「捲軸到不了的負座標」，於是拖不到左半邊（有名的 flexbox 置中捲動 bug）。
   * 讓 .scroller 在內容較大時撐到內容寬度（小圖仍置中），溢出就全部捲得到——手機一指滑動即可
   * 平移到任何區域（一指拖曳不會翻頁；翻頁只在「輕點」左右邊緣時才觸發，兩者不衝突）。 */
  (function(){
    const st=document.createElement('style');
    st.setAttribute('data-reader-enhance','zoom-pan-fix');
    st.textContent='.scroller:not(.continuous-scroller){width:-webkit-max-content;width:max-content;min-width:100%}';
    (document.head||document.documentElement).appendChild(st);
  })();

  /* ---------- 8) 更會解析「印刷目錄頁」的章節（掃描書／無書籤 PDF） ----------
   * 覆寫主程式的 extractPrintedToc。原版有兩個在掃描書上常見的致命問題：
   *   a. 目錄頁文字經 clusterPdfItemsIntoLines 以 join('') 合併後，最右邊的頁碼會「黏」在標題
   *      末尾（例：「An introduction to multimodality14」），而原版正則要求數字前有空白，導致
   *      整頁一行都對不上 → 目錄全空。
   *   b. 目錄頁的偵測把「第一行＋最後一行」串起來要求結尾是 Contents，但掃描書那頁最後一行常是
   *      頁碼（vii），於是連目錄頁都找不到。
   * 本版：容忍黏住的頁碼、用「前兩行是否為 Contents/目錄」判斷目錄頁，並改用「目錄頁碼＋自動推算
   * 的偏移量」定位（偏移量取眾數，最穩），內文比對僅在與推算值吻合時採用（避免常見詞句誤中）。
   * 只在「沒有內建書籤」時才會被主程式呼叫；若本版失敗則退回原版，不影響原本正常的 PDF。 */
  (function(){
    if(typeof window.extractPrintedToc!=='function') return;
    const orig=window.extractPrintedToc;
    const HEAD=/^\s*(table of contents|contents|目錄|目次)\s*$/i;
    const LINE=/^(.{2,90}?)\s*(\d{1,4})\s*$/;                 // 頁碼可黏在標題後面（無空白）也能匹配
    const norm=s=>s.toLowerCase().replace(/[^a-z0-9一-鿿]+/g,'');
    const isHead=L=>L.slice(0,2).some(x=>HEAD.test((x||'').trim()));
    async function improved(){
      if(typeof getPageLines!=='function') return [];
      let total=0; try{ total=totalPages; }catch(e){ return []; }
      if(!(total>0)) return [];
      const scanLimit=Math.min(total,120);
      let start=-1;
      for(let i=1;i<=scanLimit;i++){ const L=await getPageLines(i); if(isHead(L)&&L.some(x=>LINE.test((x||'').trim()))){ start=i; break; } }
      if(start<0) return [];
      const tocPages=[start];
      for(let i=start+1;i<=scanLimit;i++){ const L=await getPageLines(i); const d=L.filter(x=>LINE.test((x||'').trim())).length/Math.max(1,L.length); if(isHead(L)||d>=0.3) tocPages.push(i); else break; }
      const raw=[];
      for(const p of tocPages){ for(const line of await getPageLines(p)){
        const m=LINE.exec((line||'').trim()); if(!m)continue;
        let title=m[1].replace(/[.·‧・、_\-\s]+$/,'').trim();
        title=title.replace(/^(\d+)([A-Za-z一-鿿])/,'$1 $2');   // 章號黏在標題（12Multimodality→12 Multimodality）
        const num=parseInt(m[2],10);
        if(!title||!/[a-zA-Z一-鿿]/.test(title))continue;
        if(isNaN(num)||num<1||num>total)continue;
        if(HEAD.test(title))continue;
        raw.push({title,stated:num});
      } }
      if(raw.length<3) return [];
      const bodyStart=tocPages[tocPages.length-1]+1;
      const searchTo=Math.min(total,bodyStart+400);
      async function findFrom(title,from,to){
        const t=norm(title.replace(/^\d+(\.\d+)*\s*/,'')); if(t.length<8)return null;
        for(let i=from;i<=to;i++){ const w=norm((await getPageLines(i)).join(' ')); if(w.includes(t))return i; }
        return null;
      }
      // 逐項比對內文求錨點；一旦偏移量有 3 個以上一致就鎖定，之後只在推算位置附近微調（省時）
      const cnt={}; let offset=null;
      const pick=()=>{ let o=null,b=0; for(const k in cnt){ if(cnt[k]>b){b=cnt[k];o=+k;} } return b>=3?o:null; };
      for(const e of raw){
        if(offset==null){
          try{ e.found=await findFrom(e.title,bodyStart,searchTo); }catch(_){ e.found=null; }
          if(e.found){ const o=e.found-e.stated; cnt[o]=(cnt[o]||0)+1; offset=pick(); }
        }else{
          const model=e.stated+offset;
          try{ e.found=await findFrom(e.title,Math.max(bodyStart,model-4),Math.min(searchTo,model+4)); }catch(_){ e.found=null; }
        }
      }
      const out=[];
      for(const e of raw){
        let page;
        if(offset!=null){ const model=e.stated+offset; page=(e.found&&Math.abs(e.found-model)<=3)?e.found:model; }
        else { page=e.found||null; }
        if(!page)continue;
        page=Math.max(1,Math.min(total,page));
        out.push({title:e.title,page,level:0});
      }
      out.sort((a,b)=>a.page-b.page);
      const seen=new Set(),fin=[];
      for(const it of out){ if(seen.has(it.page))continue; seen.add(it.page); fin.push(it); }
      // 自動編號：辨識好目錄後，依閱讀順序給每個章節一個流水號（去掉原本殘缺的章號避免重複）
      fin.forEach((it,i)=>{ it.title=(i+1)+'. '+String(it.title||'').replace(/^\d+(\.\d+)*[\s.]+/,'').trim(); });
      return fin.length>=3?fin:[];
    }
    window.extractPrintedToc=async function(){
      try{ const r=await improved(); if(r&&r.length>=3) return r; }catch(e){}
      try{ return await orig.apply(this,arguments); }catch(e){ return []; }
    };
    // 保險：已解析過的目錄會被快取（可能是尚未加編號的舊版）；在取用時補上流水號（若已編號則略過，不會重複）
    if(typeof window.getOrBuildPrintedToc==='function'){
      const origGet=window.getOrBuildPrintedToc;
      window.getOrBuildPrintedToc=async function(){
        const r=await origGet.apply(this,arguments);
        try{ if(Array.isArray(r)) r.forEach((it,i)=>{ if(it&&!/^\d+\.\s/.test(String(it.title||''))) it.title=(i+1)+'. '+String(it.title||'').replace(/^\d+(\.\d+)*[\s.]+/,'').trim(); }); }catch(e){}
        return r;
      };
    }
  })();

  /* ---------- 9) 朗讀標示改為低飽和度的莫蘭迪柔和色系 ----------
   * 取代原本較鮮豔的琥珀／黃／綠…選項，並把「目前單字」的深色標示調得更柔和（降低不透明度），
   * 讓長時間閱讀更舒服。沿用主程式的 applyHL 機制（覆寫成更溫和的透明度換算），選色選單、
   * 手機鏡像選單、雲端設定面板都會一起套用。 */
  (function(){
    if(typeof window.applyHL!=='function') return;
    // 莫蘭迪色盤（低飽和、帶灰的柔和色）；value 為底色 rgba，句子/單字的深淺由 applyHL 自動換算
    const MORANDI=[
      ['rgba(190,176,150,.42)','標示：燕麥'],
      ['rgba(191,158,156,.42)','標示：灰玫瑰'],
      ['rgba(198,164,142,.42)','標示：陶土'],
      ['rgba(158,173,151,.42)','標示：鼠尾草'],
      ['rgba(150,169,178,.42)','標示：霧藍'],
      ['rgba(178,164,182,.42)','標示：藕紫'],
      ['rgba(176,176,168,.34)','標示：淡灰']
    ];
    const DEFAULT=MORANDI[0][0];
    const values=MORANDI.map(o=>o[0]);
    // 更柔和的透明度換算：句子淡、目前單字也不要太重
    window.applyHL=function(c){
      const root=document.documentElement.style;
      root.setProperty('--hl',c);
      const m=/rgba?\(([^)]+)\)/.exec(c);
      if(!m){ root.setProperty('--hl-line',c); root.setProperty('--hl-word',c); return; }
      const p=m[1].split(',').map(s=>s.trim()); const r=p[0],g=p[1],b=p[2];
      const a=p[3]!==undefined?parseFloat(p[3]):0.4;
      const set=(k,v)=>root.setProperty(k,'rgba('+r+','+g+','+b+','+v.toFixed(2)+')');
      set('--hl-line',  Math.max(0.10,Math.min(0.20,a*0.42)));   // 句子底色：很淡
      set('--hl-word',  Math.min(0.55,a+0.14));                  // 目前單字：柔和，不刺眼
      set('--hl-line-solid', Math.min(0.30,a*0.5+0.08));
      set('--hl-word-solid', Math.min(0.42,a*0.55+0.12));
    };
    function fillSelect(sel){ if(!sel)return; sel.innerHTML=MORANDI.map(o=>'<option value="'+o[0]+'">'+o[1]+'</option>').join(''); }
    function apply(){
      const hlSel=document.getElementById('hlSel');
      fillSelect(hlSel);
      // 讀取目前設定；若是舊的鮮豔色（不在莫蘭迪色盤內）則自動遷移到莫蘭迪預設
      let cur=DEFAULT; try{ if(typeof lsGet==='function') cur=lsGet('reader_hl',DEFAULT); }catch(e){}
      if(values.indexOf(cur)<0) cur=DEFAULT;
      try{ if(typeof lsSet==='function') lsSet('reader_hl',cur); }catch(e){}
      if(hlSel){ hlSel.value=cur; }
      const mh=document.getElementById('mHlSel'); if(mh){ fillSelect(mh); mh.value=cur; }
      try{ window.applyHL(cur); }catch(e){}
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',apply); else apply();
  })();

  /* ---------- 10) 修正朗讀「跳行／半句標示」：把被切斷的句子片段接回去 ----------
   * 掃描 PDF 常因 OCR 的字高忽大忽小、或多餘的句號，使一個句子被切成兩段——朗讀時就會
   * 「跳行」、標示只框到半句（截圖中整段第一行沒被標示就是這樣）。
   * 正常英文句子一定以大寫／數字／引號開頭；因此凡是「以小寫字母開頭」的片段，幾乎都是被切斷
   * 的後半段，安全地接回前一句即可。此處只「合併、不再切割」，最壞情況是把兩句連在一起唸，
   * 遠比把一句切成兩半好。覆寫全域 buildSentences，只後處理其輸出。 */
  (function(){
    if(typeof window.buildSentences!=='function') return;
    const orig=window.buildSentences;
    const startsLower=t=>{ const s=String(t||'').replace(/^[\s"'“”‘’(\[]+/,''); return /^[a-z]/.test(s); };
    window.buildSentences=function(spans,tl){
      let arr; try{ arr=orig.call(this,spans,tl); }catch(e){ try{ return orig.apply(this,arguments); }catch(_){ return []; } }
      if(!Array.isArray(arr)||arr.length<2) return arr;
      const out=[arr[0]];
      for(let i=1;i<arr.length;i++){
        const s=arr[i], prev=out[out.length-1];
        if(prev && startsLower(s.text)){
          prev.text=String(prev.text||'').replace(/\s+$/,'')+' '+String(s.text||'').replace(/^\s+/,'');
          prev.parts=(prev.parts||[]).concat(s.parts||[]);
          prev.spans=(prev.spans||[]).concat(s.spans||[]);
        }else out.push(s);
      }
      return out;
    };
  })();

  /* ---------- 11) 修正目錄左側被黑條擋住 ----------
   * 目錄每列的展開箭頭佔位符 class 是「caret empty」，剛好撞到「空白首頁」的 .empty 樣式
   * （position:absolute + 深色背景 var(--stage)），那塊深色絕對定位方塊就蓋住了每行開頭的字。
   * 用更高優先權（.caret.empty，兩個 class）把這些有害屬性還原掉即可。 */
  (function(){
    const st=document.createElement('style');
    st.setAttribute('data-reader-enhance','caret-empty-fix');
    st.textContent='.toc-scroll .caret.empty,.drawer .caret.empty{position:static!important;inset:auto!important;'
      +'background:transparent!important;z-index:auto!important;overflow:visible!important;'
      +'width:0!important;flex:0 0 0!important;height:auto!important;padding:0!important;margin:0!important}';
    (document.head||document.documentElement).appendChild(st);
  })();

  /* ---------- 12) 朗讀標示框補足字尾（每頁自動校正） ----------
   * 掃描書（archive.org 等）的 OCR 文字層，記錄的字寬常比實際字形短一點（實測右側約短 0.2~0.3 個字高），
   * 標示框就會切掉最後一個字母，放大後特別明顯。這裡覆寫 paintRange：每頁第一次畫框時，讀取該頁
   * canvas 像素，量出「字形實際右緣 − 文字層右緣」的中位數，之後畫的每個框都依此往右補（左側同理）。
   * 原生電子書 PDF 幾乎沒有偏差 → 補償自動接近 0；EPUB/Word（文字本身就是畫面）不補償。 */
  (function(){
    if(typeof window.paintRange!=='function') return;
    const DEF={r:0.22,l:0.02};                       // 校正失敗時的保守預設
    function calibrate(leaf){
      const cv=leaf.querySelector('canvas'); const tl=leaf.querySelector('.textLayer');
      if(!cv||!tl||tl.classList.contains('flowtext')) return {r:0,l:0,done:true};
      const cvr=cv.getBoundingClientRect(); if(!cvr.width||!cv.width) return null;
      let data; try{ data=cv.getContext('2d',{willReadFrequently:true}).getImageData(0,0,cv.width,cv.height).data; }catch(e){ return {r:DEF.r,l:DEF.l,done:true}; }
      const CW=cv.width, CH=cv.height, sx=CW/cvr.width, sy=CH/cvr.height;
      const dark=(x,y)=>{ const i=(y*CW+x)*4; return (0.3*data[i]+0.59*data[i+1]+0.11*data[i+2])<120; };
      const col=(x,y0,y1)=>{ for(let y=y0;y<=y1;y++) if(dark(x,y)) return true; return false; };
      const spans=[...tl.querySelectorAll('span')].filter(s=>/^[A-Za-zÀ-ɏ]{3,}[.,;:)!?’'"]?$/.test((s.textContent||'').trim()));
      const step=Math.max(1,Math.floor(spans.length/60)); const R=[],L=[];
      for(let i=0;i<spans.length;i+=step){
        const r=spans[i].getBoundingClientRect(); const h=r.height; if(r.width<6||h<4) continue;
        const yMid=Math.floor(((r.top+r.bottom)/2-cvr.top)*sy);
        const y0=Math.max(0,yMid-Math.floor(h*0.3*sy)), y1=Math.min(CH-1,yMid+Math.floor(h*0.3*sy));
        const xL=Math.floor((r.left-cvr.left)*sx), xR=Math.floor((r.right-cvr.left)*sx), gap=Math.max(1,Math.round(h*0.3*sx));
        let last=-1; for(let x=Math.max(0,xR-Math.round(h*0.5*sx)); x<Math.min(CW,xR+Math.round(h*sx)); x++){ if(col(x,y0,y1)) last=x; else if(last>=0&&x>xR&&x-last>gap) break; }
        let first=-1; for(let x=Math.min(CW-1,xL+Math.round(h*0.5*sx)); x>Math.max(0,xL-Math.round(h*sx)); x--){ if(col(x,y0,y1)) first=x; else if(first>=0&&x<xL&&first-x>gap) break; }
        if(last>=0) R.push(((cvr.left+last/sx)-r.right)/h);
        if(first>=0) L.push((r.left-(cvr.left+first/sx))/h);
      }
      if(R.length<8) return null;                    // canvas 可能還沒畫好 → 之後再試
      const med=a=>{ a=a.slice().sort((x,y)=>x-y); return a[Math.floor(a.length/2)]; };
      const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
      return {r:clamp(med(R)+0.07,0,0.45), l:clamp((L.length?med(L):0)+0.02,0,0.15), done:true};
    }
    function padFor(leaf){
      let p=leaf.__hlPad;
      if(p&&p.done) return p;
      const tries=(leaf.__hlTries||0); if(tries>=4) return (leaf.__hlPad={r:DEF.r,l:DEF.l,done:true});
      leaf.__hlTries=tries+1;
      const c=calibrate(leaf);
      if(c){ leaf.__hlPad=c; return c; }
      return DEF;
    }
    window.paintRange=function(range,cls){
      if(!range) return;
      const node=range.startContainer; const el=node&&node.nodeType===3?node.parentElement:node;
      const leaf=el&&el.closest?el.closest('.leaf'):null;
      if(!leaf||typeof overlayFor!=='function') return;
      const ov=overlayFor(leaf); if(!ov) return;
      const lr=leaf.getBoundingClientRect(); const pad=padFor(leaf);
      let rects; try{ rects=[...range.getClientRects()]; }catch(e){ return; }
      ov.__last=ov.__last||{};
      rects.forEach(r=>{
        if(r.width<=0||r.height<=0) return;
        const h=r.height, left=r.left-pad.l*h-lr.left, top=r.top-lr.top, width=r.width+(pad.l+pad.r)*h;
        // 字距很緊時，前一個框的補償可能壓到這個字開頭 → 把前一個框截到這個框的起點，避免重疊變深
        const prev=ov.__last[cls];
        if(prev&&prev.isConnected&&Math.abs(prev.__top-top)<h*0.5&&prev.__left<left&&prev.__left+prev.__w>left){
          prev.__w=Math.max(1,left-prev.__left-0.5); prev.style.width=prev.__w+'px';
        }
        const d=document.createElement('div'); d.className='hl-rect '+cls;
        d.style.left=left+'px'; d.style.top=top+'px'; d.style.width=width+'px'; d.style.height=h+'px';
        d.__left=left; d.__top=top; d.__w=width;
        ov.appendChild(d); ov.__last[cls]=d;
      });
    };
  })();

  /* ---------- 13) 工具列在中等視窗寬度不再擠爆 ----------
   * 主程式只有手機（≤640px）的工具列規則；中等寬度時按鈕被壓縮，中文標籤逐字換行、撐出按鈕框
   * （「開啟PDF」「護眼模式」被拆成三行）。這裡：按鈕一律不換行、不被壓縮，改由檔名欄吸收空間並顯示
   * 「…」；再自動判斷——文字標籤放得下就顯示，放不下（或檔名剩不到 100px）就只顯示圖示（滑過仍有
   * title 提示）。會依視窗大小、以及「辨識文字／重排模式」等按鈕的出現或隱藏即時調整；萬一仍放不下，
   * 工具列可橫向滑動，任何按鈕都不會被切掉。 */
  (function(){
    const st=document.createElement('style');
    st.setAttribute('data-reader-enhance','toolbar-fit');
    st.textContent=
      '.topbar>*,.bottombar .btn,.bottombar .seg{flex-shrink:0}'
     +'.topbar .btn,.topbar .btn .t,.topbar .seg .btn,.bottombar .btn,.bottombar .btn .t{white-space:nowrap}'
     +'.topbar .filename{flex:1 1 0;min-width:0;max-width:none}'
     +'.topbar{overflow-x:auto;overflow-y:hidden;scrollbar-width:none}'
     +'.topbar::-webkit-scrollbar{display:none}'
     +'.topbar.tb-compact .btn .ico~.t{display:none}'
     +'.topbar.tb-compact .brand span.t{display:none}';
    (document.head||document.documentElement).appendChild(st);
    let tmr=0;
    function fit(){
      tmr=0;
      const bar=document.querySelector('.topbar');
      if(!bar||getComputedStyle(bar).display==='none') return;
      bar.classList.remove('tb-compact');                       // 先試著顯示完整文字標籤
      const fn=document.getElementById('filename');
      const hasName=!!(fn&&fn.textContent.trim()&&getComputedStyle(fn).display!=='none');
      const fnW=fn?fn.getBoundingClientRect().width:0;
      if(bar.scrollWidth>bar.clientWidth+1 || (hasName&&fnW<100)) bar.classList.add('tb-compact');
    }
    const schedule=()=>{ if(!tmr) tmr=setTimeout(fit,40); };   // 用 setTimeout（rAF 在背景分頁會暫停）
    function init(){
      const bar=document.querySelector('.topbar'); if(!bar) return;
      window.addEventListener('resize',schedule);
      try{ new ResizeObserver(schedule).observe(bar); }catch(e){}
      // 按鈕顯示/隱藏（style）、檔名變更（文字）時重新判斷；只看 style 屬性，不會因切換 class 而無限循環
      try{ new MutationObserver(schedule).observe(bar,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['style','hidden','disabled']}); }catch(e){}
      document.addEventListener('visibilitychange',schedule);
      // 保險：若某些環境沒送出 resize 事件，定時檢查到「已溢出」就切成只顯示圖示（只會收合，不會閃爍）
      setInterval(()=>{ if(!bar.classList.contains('tb-compact') && getComputedStyle(bar).display!=='none' && bar.scrollWidth>bar.clientWidth+1) schedule(); },1500);
      schedule();
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
  })();

  /* ---------- 14) 文字濃淡：讓掃描頁的黑字變深 ----------
   * 掃描書的字常是灰灰淡淡的（墨色本來就淡、或掃描曝光偏亮）。這裡對頁面 canvas 與翻頁動畫快照套
   * 「色階」濾鏡：以白點 w 為準把亮度拉成 v'=k(v−w)+1——白底維持白、灰字被壓成黑字。用 CSS 的
   * brightness()+contrast() 組合實作（GPU 加速，iPhone Safari 也順）：
   *   cb=k、0.5−0.5c=1−kw  ⇒  c=2kw−1、b=k/c。
   * EPUB/Word 等文字頁（字本身就是畫面）則用極細描邊加粗字形，不改變排版（不會重新分頁）。
   * 選擇會記住；桌面在下方列「標示」旁，手機在「選單」的主題區下方。 */
  (function(){
    const LEVELS=[                                  // [標籤, 白點 w, 斜率 k, EPUB 描邊 px]
      ['原始',  1.00,1.0,0   ],
      ['深一點',0.96,1.5,0.15],
      ['深',    0.94,2.0,0.3 ],
      ['很深',  0.92,2.6,0.45],
      ['最深',  0.90,3.3,0.6 ]
    ];
    const KEY='reader_ink';
    let lvl=2; try{ const v=localStorage.getItem(KEY); if(v!==null) lvl=Math.max(0,Math.min(LEVELS.length-1,parseInt(v,10)||0)); }catch(e){}
    const st=document.createElement('style'); st.setAttribute('data-reader-enhance','ink');
    (document.head||document.documentElement).appendChild(st);
    function css(i){
      const [,w,k,stroke]=LEVELS[i];
      if(i===0) return '';
      const c=2*k*w-1, b=k/c;
      const f='brightness('+b.toFixed(3)+') contrast('+c.toFixed(3)+')';
      return 'body.re-pdf .leaf canvas,body.re-pdf .turn .face img{filter:'+f+'}'
           + '.textLayer.flowtext{-webkit-text-stroke:'+stroke+'px currentColor}';
    }
    function apply(i,save){
      lvl=i; st.textContent=css(i);
      if(save){ try{ localStorage.setItem(KEY,String(i)); }catch(e){} }
      document.querySelectorAll('#inkSel,#mInkSel').forEach(s=>{ s.value=String(i); });
    }
    const optsHTML=()=>LEVELS.map((L,i)=>'<option value="'+i+'"'+(i===lvl?' selected':'')+'>字濃：'+L[0]+'</option>').join('');
    // 只對 PDF 套頁面濾鏡（EPUB 的翻頁快照含插圖，不該被拉高對比）
    function syncDocType(){ let t=''; try{ t=docType; }catch(e){} document.body.classList.toggle('re-pdf',t==='pdf'); }
    function mountDesktop(){
      if(document.getElementById('inkSel')) return;
      const anchor=document.getElementById('hlSel'); if(!anchor) return;
      const sel=document.createElement('select'); sel.className='sel'; sel.id='inkSel'; sel.title='文字濃淡（讓掃描頁的字變深）';
      sel.innerHTML=optsHTML(); sel.onchange=()=>apply(parseInt(sel.value,10)||0,true);
      anchor.insertAdjacentElement('afterend',sel);
    }
    function mountMobile(){
      const body=document.getElementById('mSheetBody'); if(!body||document.getElementById('mInkSel')) return;
      const tile=body.querySelector('[data-act="theme-day"]'); if(!tile) return;
      const grid=tile.closest('.m-grid')||tile.parentElement;
      const row=document.createElement('div'); row.className='m-row';
      row.innerHTML='<label>文字濃淡</label><select id="mInkSel">'+optsHTML()+'</select>';
      grid.insertAdjacentElement('afterend',row);
      const s=row.querySelector('select'); s.onchange=()=>apply(parseInt(s.value,10)||0,true);
    }
    function init(){
      apply(lvl,false); syncDocType(); mountDesktop(); mountMobile();
      setInterval(syncDocType,1000);
      const mb=document.getElementById('mSheetBody');
      if(mb){ try{ new MutationObserver(mountMobile).observe(mb,{childList:true}); }catch(e){} }
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
  })();

  /* ---------- 15) 下方工具列自動收納：放不下時把次要設定收進「朗讀設定」面板 ----------
   * 中等寬度（例如 1180px）時下方工具列太擠，頁碼框、頁面滑桿、⚙ 會跑到畫面外看不到，
   * 甚至能把整個介面往左推歪。這裡：全部放得下就照舊排在工具列上；放不下時，把定時、睡眠背景、
   * 譯源、語音來源、語速、語音、標示顏色、文字濃淡、進階設定移進一個彈出面板（元素本身直接搬移，
   * 原本的功能與設定值都不變），朗讀、停止、翻譯、頁碼、滑桿永遠留在工具列上。 */
  (function(){
    const ITEMS=[['engineSel','語音來源'],['voiceSel','語音'],['rateSel','語速'],['trSourceBar','翻譯來源'],
                 ['sleepSel','睡眠定時'],['hlSel','標示顏色'],['inkSel','文字濃淡'],['sleepBgBtn',''],['ttsGear','']];
    let bar,panel,moreBtn,compact=false,tmr=0;
    const st=document.createElement('style'); st.setAttribute('data-reader-enhance','bottombar-fit');
    st.textContent=
      '.bottombar .slider{min-width:150px}'
     +'.bottombar{overflow-x:auto;overflow-y:hidden;scrollbar-width:none}.bottombar::-webkit-scrollbar{display:none}'
     +'.bottombar>*{flex-shrink:0}.bottombar .slider{flex:1 1 150px}'
     +'#bbPanel{position:fixed;right:12px;bottom:66px;z-index:65;display:none;grid-template-columns:auto minmax(170px,1fr);'
     +  'gap:9px 12px;align-items:center;padding:14px 16px;min-width:300px;max-width:calc(100vw - 24px);'
     +  'max-height:calc(100vh - 150px);overflow:auto;background:#13161c;color:var(--ink);border:1px solid var(--bar-line);'
     +  'border-radius:12px;box-shadow:0 16px 44px rgba(0,0,0,.55)}'
     +'#bbPanel.open{display:grid}'
     +'#bbPanel h4{grid-column:1/-1;margin:0 0 2px;font-size:13px;color:var(--brass-hi)}'
     +'#bbPanel label{font-size:12.5px;color:var(--ink-dim);white-space:nowrap}'
     +'#bbPanel .sel{width:100%;max-width:none}'
     +'#bbPanel .bb-actions{grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}'
     +'body.theme-day #bbPanel{background:#fff;color:#101820}body.theme-sepia #bbPanel{background:#3d3325;color:#fffaf0}'
     +'#bbMoreBtn.open{background:var(--brass);color:#1a1300;border-color:var(--brass)}';
    (document.head||document.documentElement).appendChild(st);
    const els=()=>ITEMS.map(([id,label])=>({id,label,el:document.getElementById(id)})).filter(x=>x.el);
    function setCompact(on){
      if(on===compact) return; compact=on;
      if(on){
        panel.innerHTML='<h4>朗讀設定</h4>'; const actions=document.createElement('div'); actions.className='bb-actions';
        els().forEach(({id,label,el})=>{
          if(!label){ actions.appendChild(el); return; }
          const l=document.createElement('label'); l.textContent=label; l.htmlFor=id;
          panel.appendChild(l); panel.appendChild(el);
        });
        panel.appendChild(actions); moreBtn.style.display='';
      }else{
        els().forEach(({id,el})=>{ const a=bar.querySelector('[data-bb-anchor="'+id+'"]'); if(a) a.parentNode.insertBefore(el,a); });
        panel.classList.remove('open'); moreBtn.classList.remove('open'); moreBtn.style.display='none'; panel.innerHTML='';
      }
    }
    function fit(){
      tmr=0;
      if(!bar||document.body.classList.contains('m-ui')||getComputedStyle(bar).display==='none') return;
      const wasOpen=panel.classList.contains('open');
      setCompact(false);                                      // 先試著全部放回工具列
      if(bar.scrollWidth>bar.clientWidth+1){ setCompact(true); if(wasOpen){ panel.classList.add('open'); moreBtn.classList.add('open'); } }
    }
    const schedule=()=>{ if(!tmr) tmr=setTimeout(fit,60); };
    function init(){
      bar=document.querySelector('.bottombar'); if(!bar||document.body.classList.contains('m-ui')) return;
      els().forEach(({id,el})=>{ const a=document.createElement('span'); a.hidden=true; a.setAttribute('data-bb-anchor',id); el.parentNode.insertBefore(a,el); });
      moreBtn=document.createElement('button'); moreBtn.className='btn'; moreBtn.id='bbMoreBtn'; moreBtn.type='button';
      moreBtn.title='朗讀設定（語音、語速、翻譯來源、定時、標示顏色、文字濃淡）'; moreBtn.style.display='none';
      moreBtn.innerHTML='<span class="ico">🎚</span><span class="t">朗讀設定</span>';
      const tr=document.getElementById('transToggle'); (tr||document.getElementById('stopBtn')).insertAdjacentElement('afterend',moreBtn);
      panel=document.createElement('div'); panel.id='bbPanel'; document.body.appendChild(panel);
      moreBtn.addEventListener('click',e=>{ e.stopPropagation(); const o=!panel.classList.contains('open'); panel.classList.toggle('open',o); moreBtn.classList.toggle('open',o); });
      document.addEventListener('click',e=>{ if(panel.classList.contains('open')&&!panel.contains(e.target)&&e.target!==moreBtn){ panel.classList.remove('open'); moreBtn.classList.remove('open'); } });
      document.addEventListener('keydown',e=>{ if(e.key==='Escape'&&panel.classList.contains('open')){ panel.classList.remove('open'); moreBtn.classList.remove('open'); } });
      window.addEventListener('resize',schedule);
      try{ new MutationObserver(schedule).observe(document.getElementById('chapterTimeBox')||bar,{childList:true,characterData:true,subtree:true}); }catch(e){}
      setInterval(()=>{ if(!compact&&bar.scrollWidth>bar.clientWidth+1) schedule(); },1500);   // 保險：某些環境不送 resize
      schedule();
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
  })();

  /* ---------- 16) 手機選單：簡→繁、背景朗讀 ----------
   * 以前這兩個功能是浮在頁面左上角的按鈕，在手機上會蓋住頁面。改放進 ☰ 選單（與主題、文字濃淡同一個面板）。 */
  (function(){
    function mount(){
      const body=document.getElementById('mSheetBody'); if(!body||document.getElementById('mExtraGrid')) return;
      if(!body.querySelector('[data-act="theme-day"]')) return;            // 只放在主選單
      const sec=document.createElement('div'); sec.className='m-sheet-sec'; sec.textContent='其他';
      const grid=document.createElement('div'); grid.className='m-grid'; grid.id='mExtraGrid';
      const s2tOn=!!(window.__readerS2T&&window.__readerS2T.isOn());
      const bgOn=!!(window.__readerBg&&window.__readerBg.isOn());
      grid.innerHTML='<button class="m-tile'+(s2tOn?' on':'')+'" id="mS2tTile" type="button"><span class="em">繁</span>簡體轉繁體</button>'
                    +'<button class="m-tile'+(bgOn?' on':'')+'" id="mBgTile" type="button"><span class="em">🎧</span>'+(bgOn?'背景朗讀中':'背景朗讀')+'</button>';
      body.appendChild(sec); body.appendChild(grid);
      grid.querySelector('#mS2tTile').onclick=()=>{ if(window.__readerS2T){ window.__readerS2T.toggle(); } };
      grid.querySelector('#mBgTile').onclick=()=>{ const bg=document.getElementById('mSheetBg'); if(bg) bg.click(); if(window.__readerBg) window.__readerBg.start(); };
    }
    function init(){
      if(!document.body.classList.contains('m-ui')) return;
      const mb=document.getElementById('mSheetBody'); if(!mb) return;
      try{ new MutationObserver(mount).observe(mb,{childList:true}); }catch(e){}
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
  })();

  /* ---------- 17) PDF 翻頁加速＋控制記憶體：空閒時預先畫好前後頁，只保留附近幾頁的快取 ----------
   * 翻頁動畫需要「下一頁／下下頁」的整頁圖片，主程式是翻頁當下才臨時畫（掃描書每頁約 0.6~1 秒），
   * 所以按下一頁要等 2~3 秒。這裡在每次畫完頁面後，利用空閒時間預先把前後頁畫進快取，翻頁就能直接用。
   * 另外快取原本只增不減（讀整本 300 頁的掃描書會累積數十 MB 圖片，手機可能因記憶體不足重新整理），
   * 這裡只保留目前頁前後 8 頁。只作用於 PDF 的單頁／雙頁模式。 */
  (function(){
    if(typeof window.paintBook!=='function'||typeof window.pageImage!=='function') return;
    const origPaint=window.paintBook; let gen=0;
    const idle=()=>new Promise(r=>{ if(window.requestIdleCallback) requestIdleCallback(()=>r(),{timeout:600}); else setTimeout(r,60); });
    async function prefetch(myGen){
      let st; try{ st={doc:docType,pdf:pdfDoc,mode:viewMode,cur:curPage,total:totalPages,anim:animating,scale:currentScale}; }catch(e){ return; }
      if(st.doc!=='pdf'||!st.pdf||st.mode==='continuous') return;
      if(st.anim){ setTimeout(()=>{ if(myGen===gen) prefetch(myGen); },250); return; }   // 翻頁動畫還沒結束，稍後再試
      const spread=st.mode==='spread'&&st.total>1;
      const want=spread?[st.cur+2,st.cur+3,st.cur-1,st.cur-2]:[st.cur+1,st.cur-1];
      for(const i of want){
        if(myGen!==gen) return;                                   // 使用者又翻頁／縮放了，以新的位置為準
        if(i<1||i>st.total||imgCache.has(i)) continue;
        await idle(); if(myGen!==gen) return;
        try{ await pageImage(i); }catch(e){}
        try{ if(currentScale!==st.scale) imgCache.delete(i); }catch(e){}   // 期間縮放過：這張尺寸已過期
      }
      try{ for(const k of [...imgCache.keys()]) if(Math.abs(k-curPage)>8) imgCache.delete(k); }catch(e){}
    }
    window.paintBook=async function(){
      const r=await origPaint.apply(this,arguments);
      const my=++gen; setTimeout(()=>{ if(my===gen) prefetch(my); },150);
      return r;
    };
  })();

  /* ---------- 18) 空白鍵＝開始朗讀／暫停／繼續 ----------
   * 影音播放最直覺的按鍵。焦點在輸入框、選單或按鈕上時不攔截（保留它們原本的空白鍵行為）。 */
  (function(){
    window.addEventListener('keydown',e=>{
      if(e.key!==' '||e.ctrlKey||e.metaKey||e.altKey||e.repeat) return;
      const t=e.target;
      if(t&&(/^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(t.tagName)||t.isContentEditable)) return;
      if(document.querySelector('.modal-bg[style*="flex"]')) return;      // 有對話框開著
      let st; try{ if(!docLoaded()) return; st={reading:reading,paused:paused}; }catch(err){ return; }
      e.preventDefault();
      try{ if(st.reading&&!st.paused) pauseReading(); else resumeReading(); }catch(err){}
    });
  })();

  /* ---------- 19) 目錄：標出「你現在在這裡」並顯示每章頁碼 ----------
   * 打開目錄時，自動捲到並標示目前所在的章節；每個章節右側顯示頁碼，方便判斷遠近。 */
  (function(){
    const st=document.createElement('style'); st.setAttribute('data-reader-enhance','toc-here');
    st.textContent=
      '.toc-link{display:flex;justify-content:space-between;align-items:baseline;gap:10px}'
     +'.toc-link .toc-pg{flex:0 0 auto;font-size:11px;font-weight:400;color:var(--ink-dim);opacity:.85;font-variant-numeric:tabular-nums}'
     +'.toc-link.here{box-shadow:inset 3px 0 0 var(--brass);background:rgba(214,161,74,.12);font-weight:700;color:var(--brass-hi)}'
     +'.toc-link.here .toc-pg::before{content:"目前 · "}';
    (document.head||document.documentElement).appendChild(st);
    function decorate(scroll){
      let flat,cur; try{ flat=tocFlat; cur=curPage; }catch(e){ return; }
      const list=document.getElementById('tocList'); if(!list||!flat||!flat.length) return;
      const links=[...list.querySelectorAll('.toc-link')]; if(!links.length) return;
      const byTitle=new Map();
      flat.forEach(t=>{ const k=String(t.title||'').trim(); if(!byTitle.has(k)) byTitle.set(k,[]); byTitle.get(k).push(t.page); });
      const used=new Map(); let best=null,bestPage=-1;
      links.forEach(l=>{
        if(l.dataset.tocTitle===undefined) l.dataset.tocTitle=l.textContent.trim();
        const k=l.dataset.tocTitle, arr=byTitle.get(k); const i=used.get(k)||0; used.set(k,i+1);
        const pg=arr?arr[Math.min(i,arr.length-1)]:null;
        let tag=l.querySelector('.toc-pg');
        if(pg){ if(!tag){ tag=document.createElement('span'); tag.className='toc-pg'; l.appendChild(tag); } tag.textContent=pg;
                if(pg<=cur&&pg>=bestPage){ best=l; bestPage=pg; } }
        l.classList.remove('here');
      });
      if(best){ best.classList.add('here'); if(scroll){ try{ best.scrollIntoView({block:'center'}); }catch(e){} } }
    }
    function init(){
      if(typeof window.openDrawer==='function'){
        const orig=window.openDrawer;
        window.openDrawer=function(){ const r=orig.apply(this,arguments); setTimeout(()=>decorate(true),30); return r; };
      }
      const list=document.getElementById('tocList'); let t=0;
      if(list){ try{ new MutationObserver(()=>{ clearTimeout(t); t=setTimeout(()=>decorate(false),120); }).observe(list,{childList:true}); }catch(e){} }
      // 掃描書的目錄是非同步算出來的：抽屜開著時每秒補一次（很便宜）
      setInterval(()=>{ const d=document.getElementById('drawer'); if(d&&d.classList.contains('open')&&list&&list.style.display!=='none') decorate(false); },1200);
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
  })();

  /* ---------- 20) 電腦版：滑鼠移到工具列按鈕上，立刻顯示說明 ----------
   * 筆電寬度下工具列只顯示圖示；瀏覽器內建的提示要停 1~2 秒才出現、字又小。改成 0.2 秒就出現的
   * 清楚提示（原本的 title 文字移作提示內容，並保留為無障礙標籤）。觸控裝置不啟用。 */
  (function(){
    function init(){
      if(document.body.classList.contains('m-ui')||!window.matchMedia||!window.matchMedia('(hover:hover)').matches) return;
      const st=document.createElement('style'); st.setAttribute('data-reader-enhance','tips');
      st.textContent='#uiTip{position:fixed;z-index:90;pointer-events:none;max-width:280px;padding:6px 10px;border-radius:8px;'
        +'background:#0b0e13;color:#fff;border:1px solid #52606f;font:500 12.5px/1.45 var(--font,system-ui,sans-serif);'
        +'box-shadow:0 8px 22px rgba(0,0,0,.45);opacity:0;transition:opacity .12s;white-space:normal}'
        +'#uiTip.show{opacity:1}';
      document.head.appendChild(st);
      const tip=document.createElement('div'); tip.id='uiTip'; tip.setAttribute('role','tooltip'); document.body.appendChild(tip);
      let cur=null,timer=0;
      const hide=()=>{ clearTimeout(timer); tip.classList.remove('show'); cur=null; };
      function show(el){
        const text=el.dataset.tip; if(!text||!el.isConnected) return;
        tip.textContent=text; tip.style.left='0px'; tip.style.top='0px'; tip.classList.add('show');
        const r=el.getBoundingClientRect(), tw=tip.offsetWidth, th=tip.offsetHeight;
        const below=r.top<innerHeight/2;
        const left=Math.max(8,Math.min(innerWidth-tw-8,r.left+r.width/2-tw/2));
        tip.style.left=left+'px'; tip.style.top=(below?r.bottom+8:r.top-th-8)+'px';
      }
      document.addEventListener('mouseover',e=>{
        const el=e.target.closest&&e.target.closest('.topbar [title],.bottombar [title],.topbar [data-tip],.bottombar [data-tip],.nav-arrow[title],.nav-arrow[data-tip]');
        if(el===cur) return; hide(); if(!el) return;
        const t=el.getAttribute('title');
        if(t){ el.dataset.tip=t; el.removeAttribute('title'); if(!el.getAttribute('aria-label')||el.dataset.tipAria==='1'){ el.setAttribute('aria-label',t); el.dataset.tipAria='1'; } }
        if(!el.dataset.tip) return;
        cur=el; timer=setTimeout(()=>{ if(cur===el) show(el); },200);
      });
      document.addEventListener('mousedown',hide,true); document.addEventListener('keydown',hide,true);
      window.addEventListener('blur',hide); window.addEventListener('scroll',hide,true);
      document.documentElement.addEventListener('mouseleave',hide);
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
  })();

  /* ---------- 21) 手機：第一次開書時的手勢教學＋首頁改顯示觸控說明 ----------
   * 手機介面很乾淨，但「點左右翻頁、點中間收起工具列」沒有任何提示，新使用者不知道。
   * 第一次開書時顯示一次半透明教學（點一下就消失，之後不再出現）；首頁的「鍵盤快捷鍵」說明在手機上改成觸控說明。 */
  (function(){
    const KEY='reader_coach_v1';
    function coach(){
      let mode='single'; try{ mode=viewMode; }catch(e){}
      const cont=mode==='continuous';
      const st=document.createElement('style'); st.setAttribute('data-reader-enhance','coach');
      st.textContent='#coach{position:fixed;inset:0;z-index:75;background:rgba(8,10,14,.82);color:#fff;display:flex;flex-direction:column;'
        +'font-family:var(--font,system-ui,sans-serif);-webkit-tap-highlight-color:transparent}'
        +'#coach .cz{flex:1;display:flex;min-height:0}'
        +'#coach .cz>div{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;text-align:center;padding:10px;font-size:15px;font-weight:700;line-height:1.5}'
        +'#coach .cz .s{flex:0 0 28%}#coach .cz .m{flex:1;border-left:1.5px dashed rgba(255,255,255,.45);border-right:1.5px dashed rgba(255,255,255,.45)}'
        +'#coach .cz .em{font-size:34px;line-height:1}#coach small{display:block;font-size:12px;font-weight:400;opacity:.85}'
        +'#coach .cf{padding:14px 18px calc(22px + env(safe-area-inset-bottom,0px));text-align:center;font-size:13px;line-height:1.9;border-top:1px solid rgba(255,255,255,.2)}'
        +'#coach button{margin-top:10px;padding:11px 34px;border-radius:999px;border:0;background:#ffd166;color:#1a1300;font-size:15px;font-weight:800}';
      document.head.appendChild(st);
      const el=document.createElement('div'); el.id='coach'; el.setAttribute('role','dialog'); el.setAttribute('aria-label','操作說明');
      el.innerHTML='<div class="cz">'
        +(cont?'<div class="m" style="border:0"><span class="em">↕</span>上下滑動閱讀<small>點一下畫面中間：顯示／收起上下工具列</small></div>'
              :'<div class="s"><span class="em">‹</span>點左側<small>上一頁</small></div>'
               +'<div class="m"><span class="em">☝</span>點中間<small>顯示／收起<br>上下工具列</small></div>'
               +'<div class="s"><span class="em">›</span>點右側<small>下一頁</small></div>')
        +'</div><div class="cf">🔊 左下角：開始朗讀<br>☰ 左上角：目錄、主題、字體等全部功能<br>兩指開合：放大縮小　·　長按文字：翻譯／劃記'
        +'<br><button type="button">知道了</button></div>';
      const close=()=>{ try{ localStorage.setItem(KEY,'1'); }catch(e){} el.remove(); };
      el.addEventListener('click',close);
      document.body.appendChild(el);
    }
    function init(){
      if(!document.body.classList.contains('m-ui')) return;
      const hint=document.querySelector('#empty .hint');
      if(hint) hint.innerHTML='真實書本翻頁 · 朗讀 · 選取文字即時翻譯<br>點畫面左右兩側翻頁　·　兩指開合縮放　·　☰ 選單有全部功能';
      let seen=false; try{ seen=localStorage.getItem(KEY)==='1'; }catch(e){}
      if(seen) return;
      const iv=setInterval(()=>{
        const b=document.body;
        if(!b.classList.contains('has-doc')||b.classList.contains('home-open')||b.classList.contains('elder-mode')) return;
        const ld=document.getElementById('loading'); if(ld&&ld.style.display&&ld.style.display!=='none') return;
        clearInterval(iv); setTimeout(coach,500);
      },700);
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
  })();
  /* 18) 標題不要左右對齊拉開：窄螢幕（手機）上兩行的標題會被撐出大空隙（如 "Vagueness      and hedging"） */
  (function(){
    const st=document.createElement('style');
    st.textContent='.textLayer.flowtext h1,.textLayer.flowtext h2,.textLayer.flowtext h3,.textLayer.flowtext h4,.textLayer.flowtext h5,.textLayer.flowtext h6{text-align:left;text-align-last:left}';
    document.head.appendChild(st);
  })();
  /* 19) 掃描書朗讀跳過 OCR 亂碼：掃描書的空白頁／插圖頁常被辨識成一堆碎片（「點」「:」「§ i aa」「RB a」），
   *     朗讀會一個一個念出來，聽起來像當機。只有在「這一頁大部分都是亂碼」時才把亂碼句略過；
   *     一般頁面上的短句（如 "No."、"Yes."）不受影響。整頁都是亂碼時，主程式會自動跳到下一頁。 */
  (function(){
    if(typeof window.collectReadSentences!=='function')return;
    const orig=window.collectReadSentences;
    const CJK=/[㐀-鿿豈-﫿぀-ヿ가-힯]/g, WORD=/[A-Za-zÀ-ɏ]{3,}/g;
    const GOOD=/[㐀-鿿豈-﫿぀-ヿ가-힯]|[A-Za-zÀ-ɏ]{3,}/;
    const isJunk=t=>{
      t=String(t||'');
      const content=(t.match(CJK)||[]).length+(t.match(WORD)||[]).length;   // 中文字數＋三個字母以上的英文字數
      if(content<3)return true;                                             // 「點」「: 5」「RB a」「由 加」
      const toks=t.split(/\s+/).filter(Boolean);
      const good=toks.filter(w=>GOOD.test(w)).length;
      return toks.length>=4&&good/toks.length<0.4;                          // 「還 . = I EX 3: a 加 20) B Rs」
    };
    window.__isJunkSentence=isJunk;
    // 只處理「本程式自己 OCR 辨識出來」的頁面；PDF 原本就有的文字（如貼紙上的「5元」）照常朗讀
    if(typeof window.injectOcrSpans==='function'){
      const inj=window.injectOcrSpans;
      window.injectOcrSpans=function(tl){ const r=inj.apply(this,arguments); try{ if(tl&&tl.querySelector('span'))tl.dataset.ocr='1'; }catch(e){} return r; };
    }
    const fromOcr=s=>{ const sp=s&&(s.startSpan||(s.spans&&s.spans[0])); return !!(sp&&sp.closest&&sp.closest('[data-ocr]')); };
    window.collectReadSentences=async function(){
      const out=await orig.apply(this,arguments);
      try{
        if(typeof docType==='undefined'||docType!=='pdf'||!Array.isArray(out))return out;
        const ocr=out.filter(fromOcr); if(ocr.length<4)return out;
        const junk=ocr.filter(s=>isJunk(s.text)).length;
        if(junk>=3&&junk/ocr.length>=0.5)return out.filter(s=>!(fromOcr(s)&&isJunk(s.text)));
      }catch(e){}
      return out;
    };
  })();
  /* 20) 手機上英文段落改靠左：手機一行只放得下二十幾個英文字母，左右對齊會把字與字之間撐出大空隙
   *     （如 "Spatial      Language      in"）。只改「以英文為主」的段落、只在窄螢幕；中文段落維持左右對齊。
   *     只影響對齊、不影響換行，所以分頁、書籤、劃記位置都不變。 */
  (function(){
    const st=document.createElement('style');
    st.textContent='@media (max-width:600px){.textLayer.flowtext .lat{text-align:left;text-align-last:left}}';
    document.head.appendChild(st);
    if(typeof window.renderFlowLeaf!=='function')return;
    const orig=window.renderFlowLeaf;
    const latinMostly=t=>{
      const lat=(t.match(/[A-Za-zÀ-ɏ]/g)||[]).length;
      const cjk=(t.match(/[㐀-鿿豈-﫿぀-ヿ가-힯]/g)||[]).length;
      return lat>=8&&lat>=cjk*1.5;   // 英文字母明顯多於中日韓字（中英對照的標題也算）；純中文段落維持左右對齊
    };
    window.renderFlowLeaf=function(){
      const leaf=orig.apply(this,arguments);
      try{ leaf.querySelectorAll('.textLayer.flowtext > p,.textLayer.flowtext > li,.textLayer.flowtext > blockquote').forEach(el=>{ if(latinMostly(el.textContent||''))el.classList.add('lat'); }); }catch(e){}
      return leaf;
    };
  })();
  /* 21) EPUB 目錄改用「書本自帶的目錄」：很多中文電子書（Kobo／calibre 轉檔）的章名用一般段落加樣式，
   *     不是 <h1>~<h3> 標題，主程式只靠標題抓目錄，結果整本書的目錄只剩 1 項（例：《卡片盒筆記》25 章只顯示 1 項）。
   *     這裡讀取 EPUB 內建的 toc.ncx（EPUB2）或 nav（EPUB3），在對應章節的第一段做記號，分頁後依記號產生目錄。
   *     只有在「書本自帶目錄比標題抓到的更多」時才替換；標題本來就完整的書維持原樣。版面、文字都不變。 */
  (function(){
    if(typeof window.convertEpub!=='function'||typeof window.walkBlockNode!=='function'||typeof window.paginateBlocks!=='function')return;
    const origConvert=window.convertEpub, origWalk=window.walkBlockNode, origPaginate=window.paginateBlocks;
    let rec=null;   // 轉檔期間記錄：每一章從第幾段開始、章內各 id 在第幾段
    const LEAF=/^(h[1-6]|p|blockquote|table)$/i;
    window.walkBlockNode=function(n,blocks){
      if(rec&&n&&n.ownerDocument){
        let d=rec.docs[rec.docs.length-1];
        if(!d||d.doc!==n.ownerDocument){ d={doc:n.ownerDocument,start:blocks.length,ids:{}}; rec.docs.push(d); }
        if(n.nodeType===1){
          const pos=blocks.length, put=id=>{ if(id&&!(id in d.ids))d.ids[id]=pos; };
          put(n.id);
          if(LEAF.test(n.tagName||'')) try{ n.querySelectorAll('[id]').forEach(e=>put(e.id)); }catch(e){}
        }
      }
      return origWalk.apply(this,arguments);
    };
    const resolve=(base,href)=>{ try{ const u=new URL(href,'https://x/'+base); return {path:decodeURIComponent(u.pathname.replace(/^\//,'')),frag:decodeURIComponent((u.hash||'').slice(1))}; }catch(e){ return null; } };
    async function readEpubToc(file){
      const zip=await JSZip.loadAsync(file);
      const P=x=>new DOMParser().parseFromString(x,'application/xml');
      const c=zip.file('META-INF/container.xml'); if(!c)return null;
      const rf=P(await c.async('text')).querySelector('rootfile'); const opfPath=rf&&rf.getAttribute('full-path'); if(!opfPath||!zip.file(opfPath))return null;
      const opf=P(await zip.file(opfPath).async('text'));
      const items={}; [...opf.getElementsByTagNameNS('*','item')].forEach(it=>{ items[it.getAttribute('id')]=it; });
      const spine=[...opf.getElementsByTagNameNS('*','itemref')].map(r=>items[r.getAttribute('idref')]).filter(Boolean)
        .map(it=>resolve(opfPath,it.getAttribute('href')||'')).filter(r=>r&&zip.file(r.path)).map(r=>r.path);
      const entries=[];
      const navItem=Object.values(items).find(it=>/\bnav\b/.test(it.getAttribute('properties')||''));
      const navRes=navItem&&resolve(opfPath,navItem.getAttribute('href')||'');
      if(navRes&&zip.file(navRes.path)){
        const doc=new DOMParser().parseFromString(await zip.file(navRes.path).async('text'),'text/html');
        const navs=[...doc.querySelectorAll('nav')];
        const nav=navs.find(n=>/\btoc\b/.test(n.getAttribute('epub:type')||n.getAttribute('role')||''))||navs[0];
        const walk=(ol,depth)=>{ [...(ol?ol.children:[])].forEach(li=>{ if((li.tagName||'').toLowerCase()!=='li')return;
          const a=[...li.children].find(e=>/^(a|span)$/i.test(e.tagName)); const sub=[...li.children].find(e=>/^(ol|ul)$/i.test(e.tagName));
          const href=a&&a.getAttribute('href'); const t=a&&(a.textContent||'').replace(/\s+/g,' ').trim();
          if(href&&t){ const r=resolve(navRes.path,href); if(r)entries.push({title:t,depth,...r}); }
          if(sub)walk(sub,depth+1); }); };
        if(nav)walk(nav.querySelector('ol,ul'),0);
      }
      if(!entries.length){
        const tocId=(opf.getElementsByTagNameNS('*','spine')[0]||{getAttribute:()=>null}).getAttribute('toc');
        const ncxItem=(tocId&&items[tocId])||Object.values(items).find(it=>/ncx/i.test(it.getAttribute('media-type')||''));
        const ncxRes=ncxItem&&resolve(opfPath,ncxItem.getAttribute('href')||'');
        if(ncxRes&&zip.file(ncxRes.path)){
          const ncx=P(await zip.file(ncxRes.path).async('text'));
          const walk=(el,depth)=>{ [...el.children].forEach(np=>{ if(np.localName!=='navPoint')return;
            const lab=[...np.children].find(e=>e.localName==='navLabel'), con=[...np.children].find(e=>e.localName==='content');
            const t=lab&&(lab.textContent||'').replace(/\s+/g,' ').trim(), src=con&&con.getAttribute('src');
            if(t&&src){ const r=resolve(ncxRes.path,src); if(r)entries.push({title:t,depth,...r}); }
            walk(np,depth+1); }); };
          const map=ncx.getElementsByTagNameNS('*','navMap')[0]; if(map)walk(map,0);
        }
      }
      return {spine,entries};
    }
    window.convertEpub=async function(file){
      rec={docs:[]};
      let r; try{ r=await origConvert.apply(this,arguments); } finally{ var got=rec; rec=null; }
      try{
        const blocks=r&&r.blocks; if(!blocks||!blocks.length)return r;
        const toc=await readEpubToc(file); if(!toc||toc.entries.length<2)return r;
        // 只有在「實際有內容被讀進來的章節數」和書脊對得上時才能安全對應（否則寧可不動）
        if(got.docs.length!==toc.spine.length)return r;
        const byPath={}; toc.spine.forEach((p,i)=>{ byPath[p]={...got.docs[i],end:i+1<got.docs.length?got.docs[i+1].start:blocks.length}; });
        toc.entries.forEach(e=>{
          const ch=byPath[e.path]; if(!ch)return;
          let at=(e.frag&&(e.frag in ch.ids))?ch.ids[e.frag]:ch.start;
          if(at>=ch.end||at>=blocks.length)return;          // 空章節
          const b=blocks[at]; (b.epubToc||(b.epubToc=[])).push({title:e.title,level:Math.min(2,e.depth)});
        });
      }catch(e){}
      return r;
    };
    window.paginateBlocks=async function(){
      const res=await origPaginate.apply(this,arguments);
      try{
        if(!res||res.cancelled||!Array.isArray(res.pages))return res;
        const own=[], seen=new Set();
        res.pages.forEach((blks,i)=>blks.forEach(b=>{
          if(!b||!b.epubToc||seen.has(b.epubToc))return; seen.add(b.epubToc);   // 被切成兩頁的段落只算第一次出現
          b.epubToc.forEach(t=>own.push({title:t.title,level:t.level,page:i+1}));
        }));
        if(own.length>=2&&own.length>(res.headingMap||[]).length) return {...res,headingMap:own};
      }catch(e){}
      return res;
    };
  })();
})();

/* ============================================================
 * 3) 摘要「跳到全文」——點摘要章節即可把中央頁面翻到對應頁
 *    以覆寫 window 函式的方式附加，完全不動主程式。全域存取一律包 try/catch
 *    （比照本檔既有做法，個別全域未就緒也不會中斷）。
 *    頁碼：章節自帶 page → 直接用；否則用英文標題/關鍵詞/要點掃全文計分定位；找不到自動隱藏。
 * ========================================================== */
(function(){
  'use strict';
  if(typeof window.renderSummaryPanel!=='function') return;   // 主程式沒有摘要功能就不掛
  var G=function(fn,dflt){ try{ return fn(); }catch(e){ return dflt; } };   // 安全讀全域

  try{
    var st=document.createElement('style');
    st.setAttribute('data-reader-enhance','summary-jump');
    st.textContent='.sum-jump{display:inline-flex!important;align-items:center;gap:5px;width:auto!important;'
      +'background:rgba(214,161,74,.12);border:1px solid var(--bar-line)!important;color:var(--brass-hi);'
      +'font-size:12px;line-height:1.4;padding:6px 11px;border-radius:8px;cursor:pointer;margin:6px 0 4px;'
      +'border-left:1px solid var(--bar-line)!important;touch-action:manipulation}'
      +'.sum-jump:active{opacity:.8}.sum-jump .jp{font-weight:700}';
    (document.head||document.documentElement).appendChild(st);
  }catch(e){}

  function esc(s){ try{ if(typeof sEsc==='function')return sEsc(s); }catch(e){} return String(s==null?'':s).replace(/[&<>]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;'}[c];}); }
  function pickProbes(c){
    var probes=[];
    var add=function(t){ t=String(t||'').trim(); if(t.length>=4)probes.push(t); };
    add(c.title_en);
    (c.terms||[]).forEach(add);
    (c.points||[]).forEach(function(p){
      var en=String(p).match(/[A-Za-z][A-Za-z'’\- ]{5,}/g);
      if(en)en.slice(0,2).forEach(function(x){ add(x.trim()); });
    });
    add(c.title);
    return [...new Set(probes)].slice(0,6);
  }
  async function findPageForChapter(c){
    var tp=G(function(){return totalPages;},0);
    if(c.page!=null && c.page>=1 && c.page<=tp) return c.page;
    if(c._page!==undefined) return c._page;
    var ok=G(function(){return docLoaded();},false);
    var probes=pickProbes(c);
    if(!probes.length || !ok || !tp){ c._page=null; return null; }
    var best=-1, bestScore=0;
    var maxScan=Math.min(tp, 400);
    for(var p=1;p<=maxScan;p++){
      var txt='';
      try{ txt=((await getPageText(p))||'').toLowerCase(); }catch(e){ continue; }
      if(!txt)continue;
      var score=0;
      probes.forEach(function(pr){ if(txt.indexOf(pr.toLowerCase())>=0)score++; });
      if(score>bestScore){ bestScore=score; best=p; if(score===probes.length)break; }
    }
    c._page = (bestScore>0 ? best : null);
    return c._page;
  }
  function goToPage(p){
    if(!(p>=1))return;
    // 優先複用主程式既有的「跳到某頁」函式
    if(G(function(){return typeof jumpTo;},'')==='function'){ try{ jumpTo(p); return; }catch(e){} }
    try{
      curPage=Math.min(totalPages, Math.max(1,p));
      if(viewMode==='spread'&&curPage%2===0&&curPage>1)curPage--;
      if(typeof closeDrawer==='function')closeDrawer();
      if(typeof paintBook==='function')paintBook();
    }catch(e){}
    try{ if(typeof toast==='function')toast('已跳到第 '+p+' 頁'); }catch(e){}
  }
  async function wireChapterJumps(){
    var cs=G(function(){return curSummary;},null);
    if(!cs||!cs.chapters)return;
    var btns=[...document.querySelectorAll('.sum-jump[data-chap]')];
    for(var i=0;i<btns.length;i++){
      var btn=btns[i];
      var ci=parseInt(btn.dataset.chap); var c=cs.chapters[ci];
      if(!c){ btn.style.display='none'; continue; }
      var pg=await findPageForChapter(c);
      if(pg){ btn.dataset.page=pg; var jp=btn.querySelector('.jp'); if(jp)jp.textContent='第 '+pg+' 頁'; (function(pp){ btn.onclick=function(){ goToPage(pp); }; })(pg); btn.style.display=''; }
      else { btn.style.display='none'; }
    }
  }

  window.renderChapterSummary=function(c){
    var ci=G(function(){return summaryChapIdx;},-1);
    var h='<div class="sum-block">';
    h+='<h4>'+esc(c.number!=null?('第 '+c.number+' 章'):'')+' '+esc(c.title||'')+'</h4>';
    if(c.title_en)h+='<p style="color:var(--ink-dim);font-size:12px">'+esc(c.title_en)+'</p>';
    h+='<button class="sum-jump" data-chap="'+ci+'" style="display:none">📖 跳到全文 <span class="jp"></span></button>';
    if(c.purpose)h+='<p>'+esc(c.purpose)+'</p>';
    if(c.points&&c.points.length){ h+='<ul>'; c.points.forEach(function(p){ h+='<li>'+esc(p)+'</li>'; }); h+='</ul>'; }
    if(c.terms&&c.terms.length){ h+='<p style="margin-top:8px"><span class="term">關鍵詞：</span>'+esc([].concat(c.terms).join('、'))+'</p>'; }
    if(c.data && typeof c.data==='object'){
      h+='<div style="margin-top:8px">';
      Object.entries(c.data).forEach(function(kv){ h+='<div class="kv"><b>'+esc(kv[0])+'</b><span>'+esc(Array.isArray(kv[1])?kv[1].join('、'):String(kv[1]))+'</span></div>'; });
      h+='</div>';
    }
    h+='</div>';
    return h;
  };
  window.renderSummaryOverview=function(s){
    var h='';
    if(s.raw){ h+='<div class="sum-block"><p style="white-space:pre-wrap">'+esc(s.raw.slice(0,20000))+'</p></div>'; return h; }
    if(s.thesis){ h+='<div class="sum-sec">核心論點</div><div class="sum-block"><p>'+esc(s.thesis)+'</p></div>'; }
    if(s.concepts&&s.concepts.length){
      h+='<div class="sum-sec">核心概念</div><div class="sum-block">';
      s.concepts.forEach(function(c){ h+='<div class="kv"><b>'+esc(c.term)+'</b><span>'+esc(c.def)+'</span></div>'; });
      h+='</div>';
    }
    if(s.arguments&&s.arguments.length){
      h+='<div class="sum-sec">核心論點清單</div><div class="sum-block"><ul>';
      s.arguments.forEach(function(a){ h+='<li>'+esc(typeof a==='string'?a:(a.text||a.argument||JSON.stringify(a)))+'</li>'; });
      h+='</ul></div>';
    }
    if(s.chapters&&s.chapters.length){
      h+='<div class="sum-sec">各章要點（點數字看整章）</div><div class="sum-block">';
      s.chapters.forEach(function(c,i){
        h+='<h4>'+esc(c.number!=null?('第 '+c.number+' 章'):('第 '+(i+1)+' 章'))+' '+esc(c.title||'')+'</h4>';
        if(c.points&&c.points.length){ h+='<ul>'; c.points.slice(0,3).forEach(function(p){ h+='<li>'+esc(p)+'</li>'; }); if(c.points.length>3)h+='<li style="opacity:.6">…共 '+c.points.length+' 點</li>'; h+='</ul>'; }
        h+='<button class="sum-jump" data-chap="'+i+'" style="display:none">📖 跳到全文 <span class="jp"></span></button>';
      });
      h+='</div>';
    }
    if(s.corpora&&s.corpora.length){
      h+='<div class="sum-sec">語料庫 / 資料來源</div><div class="sum-block">';
      s.corpora.forEach(function(c){ h+='<div class="kv"><b>'+esc(c.abbr||c.name||'')+'</b><span>'+esc((c.full||'')+(c.size?(' ('+c.size+')'):''))+'</span></div>'; });
      h+='</div>';
    }
    return h;
  };

  var _origPanel=window.renderSummaryPanel;
  window.renderSummaryPanel=function(){
    var r=_origPanel.apply(this,arguments);
    try{ wireChapterJumps(); }catch(e){}
    return r;
  };

  window.findPageForChapter=findPageForChapter;
  window.__summaryGoToPage=goToPage;
  window.wireChapterJumps=wireChapterJumps;

  /* ---------- 22) 用網址開啟：論文（arXiv／DOI／ERIC）、PDF 連結、一般網頁 ----------
   * 瀏覽器只能直接下載「允許跨網站讀取」的檔案（arXiv 可以，多數期刊網站不行）。所以依序嘗試：
   *   1. 直接下載原始 PDF／EPUB／DOCX（保留原版排版與圖表）
   *   2. DOI → 用 OpenAlex 找開放取用的 PDF；PubMed Central 的論文改用 Europe PMC 的全文（有章節結構）
   *   3. 都不行時，透過 Jina Reader（r.jina.ai）取得「文字版」，轉成 EPUB 放進書庫（不含圖表）
   * 開啟後跟一般檔案一樣：存進書庫（記住原始網址）、可朗讀、翻譯、劃記；勾選「同時下載」會另存到裝置。 */
  (function(){
    if(typeof window.openAnyFile!=='function') return;
    const JINA='https://r.jina.ai/';
    const el=id=>document.getElementById(id);
    const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const say=m=>{ try{ toast(m); }catch(e){} };

    async function get(url,ms,as){
      const c=new AbortController(), t=setTimeout(()=>c.abort(),ms||30000);
      try{
        const r=await fetch(url,{signal:c.signal,redirect:'follow',credentials:'omit'});
        if(!r.ok) throw new Error('HTTP '+r.status);
        if(as==='json') return await r.json();
        if(as==='text') return await r.text();
        return {buf:await r.arrayBuffer(),type:(r.headers.get('content-type')||'').toLowerCase(),url:r.url||url};
      }finally{ clearTimeout(t); }
    }

    /* ---- 判斷使用者貼的是什麼 ---- */
    function parseInput(raw){
      let s=String(raw||'').trim().replace(/^<|>$/g,'');
      if(!s) return null;
      let m=s.match(/arxiv\.org\/(?:abs|pdf|html)\/([a-z\-]+(?:\.[a-z]{2})?\/\d{7}|\d{4}\.\d{4,5})(v\d+)?/i)
          ||s.match(/^(?:arxiv:\s*)?(\d{4}\.\d{4,5})(v\d+)?$/i);
      if(m) return {kind:'arxiv',id:m[1]+(m[2]||'')};
      m=s.match(/^(?:https?:\/\/)?(?:www\.)?(?:files\.)?eric\.ed\.gov\/.*?\b(E[JD]\d{6,7})\b/i)||s.match(/^(E[JD]\d{6,7})$/i);
      if(m) return {kind:'eric',id:m[1].toUpperCase()};
      const doiIn=t=>{ const d=decodeURIComponent(t).match(/\b(10\.\d{4,9}\/[^\s"<>?#]+)/); return d?d[1].replace(/[.,;:)\]]+$/,''):''; };
      if(/^(?:doi:\s*)?10\.\d{4,9}\//i.test(s)||/^(?:https?:\/\/)?(?:dx\.)?doi\.org\//i.test(s)) { const d=doiIn(s); if(d) return {kind:'doi',doi:d}; }
      if(!/^https?:\/\//i.test(s)){
        if(/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(s)&&!/\s/.test(s)) s='https://'+s; else return null;
      }
      try{ new URL(s); }catch(e){ return null; }
      return {kind:'url',url:s,doi:doiIn(s)};
    }

    /* ---- 小工具 ---- */
    function decodeEnt(t){ if(!/&[#a-z0-9]+;/i.test(t||''))return t||''; const d=document.createElement('textarea'); d.innerHTML=t; return d.value; }
    async function doiLanding(doi){     // DOI → 出版社網頁（doi.org 本身擋自動讀取，所以先問出真正的網址）
      try{ const j=await get('https://doi.org/api/handles/'+encodeURI(doi),15000,'json'); const v=(j.values||[]).find(x=>x.type==='URL'); return v&&v.data&&v.data.value||''; }catch(e){ return ''; }
    }
    function safeName(t){
      t=String(decodeEnt(t)||'').replace(/[\\/:*?"<>|\u0000-\u001f]+/g,' ').replace(/\s+/g,' ').trim();
      if(t.length>100){ t=t.slice(0,100); const sp=t.lastIndexOf(' '); if(sp>60) t=t.slice(0,sp); t+='…'; }
      return t||'網路文章';
    }
    function sniff(buf,type,url){
      const b=new Uint8Array(buf.slice(0,8)), head=String.fromCharCode(...b);
      if(head.startsWith('%PDF')) return 'pdf';
      if(head.startsWith('PK')){
        if(/\.docx(\?|$)/i.test(url)||/wordprocessingml/.test(type)) return 'docx';
        if(/\.pptx(\?|$)/i.test(url)||/presentationml/.test(type)) return 'pptx';
        return 'epub';
      }
      return '';
    }
    async function tryFile(url){        // 直接下載；網站不允許跨站讀取時回傳 null
      try{
        const r=await get(url,45000);
        const ext=sniff(r.buf,r.type,r.url);
        return ext?{buf:r.buf,ext}:null;
      }catch(e){ return null; }
    }
    async function openAlex(doi){
      try{ return await get('https://api.openalex.org/works/doi:'+encodeURI(doi),20000,'json'); }catch(e){ return null; }
    }
    function metaFromOA(w){
      if(!w) return {};
      const authors=(w.authorships||[]).map(a=>a&&a.author&&a.author.display_name).filter(Boolean);
      const locs=[w.best_oa_location].concat(w.locations||[]).filter(Boolean);
      let pdfs=[...new Set(locs.map(l=>l.pdf_url).filter(Boolean))];
      locs.forEach(l=>{ const m=String(l.landing_page_url||'').match(/arxiv\.org\/abs\/([^?#\s]+)/i); if(m) pdfs.unshift('https://arxiv.org/pdf/'+m[1]); });
      pdfs=[...new Set(pdfs)].sort((a,b)=>(/arxiv\.org/i.test(b)?1:0)-(/arxiv\.org/i.test(a)?1:0));
      const pm=String((w.ids&&w.ids.pmcid)||'').match(/PMC\d+/i);
      return {title:decodeEnt(w.title||w.display_name||''),authors,year:w.publication_year||'',pdfs,pmcid:pm?pm[0].toUpperCase():'',
        isOA:!!(w.open_access&&w.open_access.is_oa),oaUrl:(w.open_access&&w.open_access.oa_url)||'',venue:(w.primary_location&&w.primary_location.source&&w.primary_location.source.display_name)||''};
    }

    /* ---- 文字版：Markdown（Jina）→ 段落 ---- */
    const TOP_HEADS=/^(abstract|introduction|background|literature review|related work|method(s|ology)?|materials and methods|results?|findings|discussion|conclusions?|limitations|implications|references|bibliography|acknowledge?ments?|appendix(\s+[a-z0-9]+)?|摘要|前言|緒論|研究方法|結果|討論|結論|參考文獻)$/i;
    function inlineMd(t){
      return t.replace(/!\[[^\]]*\]\([^)]*\)/g,'')
              .replace(/\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g,'$1')
              .replace(/<[^>]+>/g,'')
              .replace(/(\*\*|__)(.+?)\1/g,'$2').replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g,'$1$2')
              .replace(/`([^`]+)`/g,'$1').replace(/\\([\\`*_{}\[\]()#+\-.!|>])/g,'$1')
              .replace(/[]/g,'').replace(/\s+/g,' ').trim();
    }
    function mdToBlocks(md){
      const lines=md.replace(/\r/g,'').split('\n');
      // 掃描 PDF 每頁重複的頁首頁尾（同一行出現 3 次以上）
      const freq=new Map(); lines.forEach(l=>{ const k=l.trim(); if(k&&k.length<140) freq.set(k,(freq.get(k)||0)+1); });
      const junk=[...freq].filter(([k,n])=>n>=3&&!/^#|^[-*|>]/.test(k)&&k.length>12).map(([k])=>k);
      const out=[]; let para=[];
      const flush=()=>{ if(para.length){ const t=inlineMd(para.join(' ')); if(t&&t.length>1) out.push(classify(t)); para=[]; } };
      function classify(t){
        if(t.length<110&&!/[.。,;:]$/.test(t)){
          const n=t.match(/^((?:\d+\.)*\d+)\.?\s+\S/);
          if(n&&/[A-Za-z一-鿿]/.test(t.slice(n[0].length-1))&&!/^\d+\.\d+\s*%/.test(t)) return {t:n[1].includes('.')?'h3':'h2',x:t};
          if(/^[IVX]{1,4}\.\s+[A-Z]/.test(t)||TOP_HEADS.test(t)) return {t:'h2',x:t};
        }
        return {t:'p',x:t};
      }
      for(let raw of lines){
        let l=raw;
        junk.forEach(j=>{ if(l.includes(j)) l=l.split(j).join(' '); });
        const tl=l.trim();
        if(!tl){ flush(); continue; }
        if(/^>\s*\d{1,4}\s*$/.test(tl)||/^\d{1,4}$/.test(tl)) { flush(); continue; }   // 頁碼
        if(/^\|?\s*:?-{3,}/.test(tl)) continue;                                          // 表格分隔線
        let m=tl.match(/^(#{1,6})\s+(.*)$/);
        if(m){ flush(); const x=inlineMd(m[2]); if(x) out.push({t:m[1].length<=1?'h1':m[1].length===2?'h2':'h3',x}); continue; }
        if(/^[-*_]{3,}$/.test(tl)) { flush(); continue; }
        if(/^!\[[^\]]*\]\([^)]*\)$/.test(tl)) { flush(); continue; }                     // 圖片
        m=tl.match(/^(?:[*+\-•●]|\d{1,3}[.)])\s+(.*)$/);
        if(m){
          flush();
          if(/^\[[^\]]*\]\([^)]*\)\s*$/.test(m[1].trim())) continue;                     // 只有連結的清單＝網站選單
          const x=inlineMd(m[1]); if(x) out.push({t:'li',x}); continue;
        }
        if(tl.startsWith('|')){ flush(); const x=inlineMd(tl.split('|').map(c=>c.trim()).filter(Boolean).join('　|　')); if(x) out.push({t:'p',x}); continue; }
        if(tl.startsWith('>')){ flush(); const x=inlineMd(tl.replace(/^>\s?/,'')); if(x) out.push({t:'quote',x}); continue; }
        para.push(tl);
      }
      flush();
      return out.filter(b=>!(b.t==='p'&&b.x.length<=2));
    }
    function parseJina(txt){
      const head=txt.split(/\nMarkdown Content:\n/);
      const meta=head.length>1?head[0]:'', body=head.length>1?head.slice(1).join('\nMarkdown Content:\n'):txt;
      const title=((meta.match(/^Title:\s*(.*)$/m)||[])[1]||'').trim();
      return {title,blocks:mdToBlocks(body)};
    }

    /* ---- Europe PMC（PubMed Central 全文 XML）→ 段落 ---- */
    function jatsToBlocks(xml){
      const d=new DOMParser().parseFromString(xml,'application/xml');
      if(d.getElementsByTagName('parsererror').length) return null;
      const tx=e=>(e&&e.textContent||'').replace(/\s+/g,' ').trim();
      const kids=(e,n)=>[...(e?e.children:[])].filter(c=>c.localName===n);
      const out=[];
      function walk(el,depth){
        for(const c of [...el.children]){
          const n=c.localName;
          if(n==='sec'){ const tt=kids(c,'title')[0]; if(tt&&tx(tt)) out.push({t:depth<=1?'h2':'h3',x:tx(tt)}); walk(c,depth+1); }
          else if(n==='p') { const x=tx(c); if(x) out.push({t:'p',x}); }
          else if(n==='list') [...c.getElementsByTagName('list-item')].forEach(li=>{ const x=tx(li); if(x) out.push({t:'li',x}); });
          else if(n==='fig'||n==='table-wrap'){ const x=(tx(kids(c,'label')[0])+' '+tx(kids(c,'caption')[0])).trim(); if(x) out.push({t:'quote',x}); }
          else if(n==='disp-quote'||n==='boxed-text') { const x=tx(c); if(x) out.push({t:'quote',x}); }
        }
      }
      const am=d.getElementsByTagName('article-meta')[0];
      const title=tx(am&&am.getElementsByTagName('article-title')[0]);
      const abs=am&&am.getElementsByTagName('abstract')[0];
      if(abs){ out.push({t:'h2',x:'Abstract'}); if(abs.getElementsByTagName('sec').length) walk(abs,2); else [...abs.getElementsByTagName('p')].forEach(p=>out.push({t:'p',x:tx(p)})); }
      const body=d.getElementsByTagName('body')[0]; if(body) walk(body,1);
      const refs=[...d.getElementsByTagName('ref')];
      if(refs.length){ out.push({t:'h2',x:'References'}); refs.forEach(r=>{ const x=tx(r); if(x) out.push({t:'li',x}); }); }
      return out.length>3?{title,blocks:out}:null;
    }

    /* ---- 段落 → EPUB 檔（沿用閱讀器原本的 EPUB 流程：分頁、目錄、朗讀、書庫都通） ---- */
    async function buildEpub(title,metaLines,blocks){
      if(!window.JSZip) throw new Error('EPUB 引擎載入失敗，請確認已連上網路');
      const X=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'');
      const hasTitle=blocks.slice(0,6).some(b=>/^h[12]$/.test(b.t)&&b.x.toLowerCase()===String(title).toLowerCase());
      let body='';
      if(!hasTitle) body+='<h1>'+X(title)+'</h1>\n';
      metaLines.filter(Boolean).forEach(m=>{ body+='<p class="meta">'+X(m)+'</p>\n'; });
      let inList=false;
      blocks.forEach(b=>{
        if(b.t==='li'){ if(!inList){ body+='<ul>\n'; inList=true; } body+='<li>'+X(b.x)+'</li>\n'; return; }
        if(inList){ body+='</ul>\n'; inList=false; }
        const tag=b.t==='quote'?'blockquote':b.t;
        body+='<'+tag+'>'+X(b.x)+'</'+tag+'>\n';
      });
      if(inList) body+='</ul>\n';
      const lang=/[一-鿿]/.test(title)?'zh-Hant':'en';
      const zip=new JSZip();
      zip.file('mimetype','application/epub+zip',{compression:'STORE'});
      zip.file('META-INF/container.xml','<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
      zip.file('OEBPS/content.opf','<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:flipreader:'+Date.now()+'</dc:identifier><dc:title>'+X(title)+'</dc:title><dc:language>'+lang+'</dc:language><meta property="dcterms:modified">'+new Date().toISOString().replace(/\.\d+Z$/,'Z')+'</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="text.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>');
      zip.file('OEBPS/nav.xhtml','<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>'+X(title)+'</title></head><body><nav epub:type="toc"><ol><li><a href="text.xhtml">'+X(title)+'</a></li></ol></nav></body></html>');
      zip.file('OEBPS/text.xhtml','<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" lang="'+lang+'"><head><title>'+X(title)+'</title></head><body>\n'+body+'</body></html>');
      return await zip.generateAsync({type:'arraybuffer',mimeType:'application/epub+zip'});
    }

    /* ---- 主流程 ---- */
    let runId=0;
    async function resolveAndOpen(input,status){
      const my=++runId, alive=()=>my===runId;
      const p=parseInput(input);
      if(!p) throw new Error('看不懂這個網址。請貼上完整網址（https://…）、DOI（10.xxxx/…）、arXiv 編號或 ERIC 編號（EJ／ED 開頭）。');
      let meta={}, srcUrl=p.url||'';
      const openBuf=async(buf,ext,name,via,suffix)=>{ if(!alive())return null; return {buf,ext,name:safeName(name)+(suffix||'')+'.'+ext,src:srcUrl,via}; };
      const textVersion=async(url,why)=>{
        status('正在取得「文字版」…'+(why?'（'+why+'）':'')+'　大約 5～30 秒');
        let txt=null;
        for(let k=0;k<2&&txt==null;k++){
          try{ txt=await get(JINA+url,75000,'text'); }
          catch(e){ if(/HTTP 4(0[0-4]|51)/.test(e&&e.message||'')) break; if(k===0){ status('文字版第一次沒抓到，再試一次…'); await new Promise(r=>setTimeout(r,1500)); } }
          if(!alive()) return null;
        }
        if(txt==null) return null;
        const j=parseJina(txt);
        const words=j.blocks.reduce((n,b)=>n+b.x.length,0);
        if(words<400) return null;
        const title=meta.title||decodeEnt(j.title)||url;
        const metaLines=[meta.authors&&meta.authors.length?meta.authors.slice(0,8).join(', ')+(meta.authors.length>8?' et al.':''):'',
          [meta.venue,meta.year].filter(Boolean).join(' · '),'來源：'+url,
          '（文字版：由網頁／PDF 擷取文字，不含圖表與公式排版；要看原版請到書庫按「⋯ → 打開原始網址」）'];
        if(meta.notOA) metaLines.push('⚠ 這篇論文不是開放取用，這裡可能只有公開頁面（例如摘要）。');
        const buf=await buildEpub(title,metaLines,j.blocks);
        return openBuf(buf,'epub',title,'text','（文字版）');
      };
      const doiRoute=async(doi)=>{
        status('正在查詢論文資料（OpenAlex）…');
        meta=metaFromOA(await openAlex(doi)); if(!alive()) return null;
        if(meta.title&&!meta.isOA) meta.notOA=true;
        if(!srcUrl) srcUrl='https://doi.org/'+doi;
        for(const u of (meta.pdfs||[]).slice(0,4)){
          status('正在下載 PDF…（'+new URL(u).hostname+'）');
          const f=await tryFile(u); if(!alive()) return null;
          if(f&&f.ext==='pdf') return openBuf(f.buf,'pdf',meta.title||doi,'pdf');
        }
        if(meta.pmcid){
          status('正在下載 PubMed Central 全文…');
          try{ const xml=await get('https://www.ebi.ac.uk/europepmc/webservices/rest/'+meta.pmcid+'/fullTextXML',45000,'text');
            const j=jatsToBlocks(xml);
            if(j&&alive()){
              const title=meta.title||j.title||doi;
              const buf=await buildEpub(title,[meta.authors&&meta.authors.slice(0,8).join(', '),[meta.venue,meta.year].filter(Boolean).join(' · '),'來源：'+srcUrl,'（全文來自 Europe PMC，不含圖片）'],j.blocks);
              return openBuf(buf,'epub',title,'pmc');
            }
          }catch(e){}
        }
        return null;
      };

      if(p.kind==='arxiv'){
        srcUrl='https://arxiv.org/abs/'+p.id;
        status('正在下載 arXiv 論文 PDF…');
        const [f,w]=await Promise.all([tryFile('https://arxiv.org/pdf/'+p.id), /^\d{4}\./.test(p.id)?openAlex('10.48550/arXiv.'+p.id.replace(/v\d+$/,'')):Promise.resolve(null)]);
        if(!alive()) return null;
        meta=metaFromOA(w);
        if(f) return openBuf(f.buf,f.ext,meta.title?meta.title+' (arXiv '+p.id+')':'arXiv '+p.id,'pdf');
        return textVersion(srcUrl,'arXiv PDF 下載失敗');
      }
      if(p.kind==='eric'){
        srcUrl='https://eric.ed.gov/?id='+p.id;
        status('正在查詢 ERIC 論文資料…');
        try{ const j=await get('https://api.ies.ed.gov/eric/?search=id:'+p.id+'&format=json&fields=title,author,publicationdateyear,source',20000,'json');
          const d=j&&j.response&&j.response.docs&&j.response.docs[0];
          if(d) meta={title:decodeEnt(d.title||''),authors:[].concat(d.author||[]),year:d.publicationdateyear||'',venue:d.source||''};
        }catch(e){}
        if(!alive()) return null;
        const pdf='https://files.eric.ed.gov/fulltext/'+p.id+'.pdf';
        const f=await tryFile(pdf); if(f) return openBuf(f.buf,f.ext,meta.title||p.id,'pdf');
        return (await textVersion(pdf,'ERIC 不允許直接下載 PDF'))||(await textVersion(srcUrl));
      }
      if(p.kind==='doi'){
        const r=await doiRoute(p.doi); if(r||!alive()) return r;
        status('正在找出版社網頁…');
        const land=await doiLanding(p.doi); if(!alive()) return null;
        if(land) srcUrl=land;
        const tries=[...new Set([meta.oaUrl,...(meta.pdfs||[]),land].filter(u=>u&&!/^https?:\/\/(dx\.)?doi\.org\//i.test(u)))].slice(0,3);
        for(const u of tries){ const t=await textVersion(u,'出版社不允許直接下載'); if(t||!alive()) return t; }
        return null;
      }
      // 一般網址
      status('正在下載…');
      const f=await tryFile(p.url); if(!alive()) return null;
      if(f){ const nm=decodeURIComponent((new URL(p.url).pathname.split('/').pop()||'').replace(/\.(pdf|epub|docx|pptx)$/i,''))||new URL(p.url).hostname; return openBuf(f.buf,f.ext,nm,'pdf'); }
      if(p.doi){ const r=await doiRoute(p.doi); if(r||!alive()) return r; }
      return textVersion(p.url,'這個網站不允許直接下載');
    }

    /* ---- 對話框 ---- */
    let modal=null;
    function build(){
      if(modal) return modal;
      const st=document.createElement('style');
      st.textContent=
        '#urlModal .modal{width:520px}'+
        '#urlModal .url-row{display:flex;gap:8px;margin-top:10px}'+
        '#urlModal .url-row input{flex:1;height:44px;font-size:15px}'+
        '#urlModal .url-ex{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;font-size:12px;color:var(--ink-dim);align-items:center}'+
        '#urlModal .url-ex button{background:none;border:1px solid var(--bar-line);color:inherit;border-radius:999px;padding:4px 10px;font-size:12px;cursor:pointer}'+
        '#urlModal .url-ex button:hover{border-color:var(--brass)}'+
        '#urlModal .url-opt{display:flex!important;align-items:center;gap:8px;margin:14px 0 0!important;font-size:13px!important;cursor:pointer}'+
        '#urlModal .url-opt input{width:auto;height:auto}'+
        '#urlModal .url-status{margin-top:12px;font-size:13px;line-height:1.7;min-height:1.7em}'+
        '#urlModal .url-status.err{color:#ff9b8f}'+
        'body.theme-day #urlModal .url-status.err{color:#b42318}'+
        '#urlModal .url-status .spin{display:inline-block;animation:urlspin 1s linear infinite;margin-right:6px}'+
        '@keyframes urlspin{to{transform:rotate(360deg)}}'+
        '#urlModal .url-tips{margin-top:10px;font-size:12px;color:var(--ink-dim);line-height:1.75}'+
        '#urlModal .url-tips b{color:var(--ink)}';
      document.head.appendChild(st);
      modal=document.createElement('div'); modal.className='modal-bg'; modal.id='urlModal';
      modal.innerHTML='<div class="modal" role="dialog" aria-labelledby="urlModalT">'
        +'<h3 id="urlModalT">🔗 用網址開啟論文／文章</h3>'
        +'<p>貼上網址就能在這裡閱讀、朗讀、翻譯，並自動存進書庫。</p>'
        +'<div class="url-row"><input id="urlInput" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="貼上網址、DOI 或 arXiv 編號"></div>'
        +'<div class="url-ex">例如：<button type="button" data-ex="https://arxiv.org/abs/1706.03762">arXiv 論文</button><button type="button" data-ex="10.3390/educsci13010021">DOI</button><button type="button" data-ex="EJ1172284">ERIC</button></div>'
        +'<label class="url-opt"><input type="checkbox" id="urlDl"> 開啟後同時下載檔案到這台裝置</label>'
        +'<div class="url-status" id="urlStatus" aria-live="polite"></div>'
        +'<div class="url-tips">✅ <b>arXiv</b>、開放取用的 <b>DOI</b> 論文：下載原版 PDF（含圖表）。<br>📝 期刊網站、<b>ERIC</b>、一般網頁：會擋直接下載，改抓「文字版」（不含圖表，可朗讀翻譯）。<br>🔒 需要登入／付費的論文抓不到全文，請先在學校網路下載 PDF 再用「開啟檔案」。</div>'
        +'<div class="actions"><button class="btn" id="urlCancel" type="button">取消</button><button class="btn primary" id="urlGo" type="button">開啟閱讀</button></div>'
        +'</div>';
      document.body.appendChild(modal);
      const inp=el('urlInput'), dl=el('urlDl'), go=el('urlGo');
      try{ dl.checked=localStorage.getItem('url_dl')==='1'; }catch(e){}
      dl.onchange=()=>{ try{ localStorage.setItem('url_dl',dl.checked?'1':'0'); }catch(e){} };
      modal.querySelectorAll('[data-ex]').forEach(b=>b.onclick=()=>{ inp.value=b.getAttribute('data-ex'); inp.focus(); });
      const close=()=>{ runId++; modal.style.display='none'; go.disabled=false; };
      el('urlCancel').onclick=close;
      modal.addEventListener('click',e=>{ if(e.target===modal) close(); });
      inp.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); go.click(); } if(e.key==='Escape') close(); });
      go.onclick=async()=>{
        const v=inp.value.trim(), box=el('urlStatus');
        if(!v){ box.className='url-status err'; box.textContent='請先貼上網址。'; inp.focus(); return; }
        go.disabled=true;
        const status=m=>{ box.className='url-status'; box.innerHTML='<span class="spin">⏳</span>'+esc(m); };
        const mine=runId+1;
        try{
          const r=await resolveAndOpen(v,status);
          if(mine!==runId) return;           // 中途按了取消
          if(!r){
            go.disabled=false; box.className='url-status err';
            box.innerHTML='抓不到這個網址的內容（可能需要登入、付費，或網站擋住了自動讀取）。<br>'
              +'<a href="'+esc(/^https?:/i.test(v)?v:(parseInput(v)&&parseInput(v).kind==='doi'?'https://doi.org/'+parseInput(v).doi:'#'))+'" target="_blank" rel="noopener">在新分頁打開原網頁</a>，下載 PDF 後再用「📂 開啟檔案」或直接拖進來。';
            return;
          }
          box.className='url-status'; box.textContent='✅ 開啟中…';
          const type={pdf:'application/pdf',epub:'application/epub+zip',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'}[r.ext]||'';
          const file=new File([r.buf],r.name,{type});
          try{ file.__srcUrl=r.src; }catch(e){}
          if(dl.checked){
            const u=URL.createObjectURL(file), a=document.createElement('a'); a.href=u; a.download=r.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(u),30000);
          }
          modal.style.display='none'; go.disabled=false; box.textContent=''; inp.value='';
          await window.openAnyFile(file);
          say(r.via==='text'?'已開啟「文字版」📝（不含圖表）':'已開啟 📄'+(dl.checked?'，也已下載到裝置':''));
        }catch(e){
          if(mine!==runId) return;
          go.disabled=false; box.className='url-status err'; box.textContent=(e&&e.message)||String(e);
        }
      };
      return modal;
    }
    function openUrlDialog(){
      build(); modal.style.display='flex';
      const box=el('urlStatus'); if(!el('urlGo').disabled){ box.textContent=''; box.className='url-status'; }
      setTimeout(()=>{ try{ el('urlInput').focus(); }catch(e){} },50);
    }
    window.openUrlDialog=openUrlDialog;
    window.__urlImport={parseInput,mdToBlocks,parseJina,jatsToBlocks,buildEpub,resolveAndOpen};

    function addButtons(){
      const ob=el('openBtn');
      if(ob&&!el('urlBtn')){
        const b=document.createElement('button'); b.className='btn'; b.id='urlBtn'; b.type='button';
        b.title='貼上論文或網頁網址來閱讀（arXiv、DOI、ERIC、PDF 連結）';
        b.innerHTML='<span class="ico">🔗</span><span class="t">網址</span>'; b.onclick=openUrlDialog;
        ob.insertAdjacentElement('afterend',b);
      }
      const ob2=el('openBtn2');
      if(ob2&&!el('urlBtn2')){
        const b=document.createElement('button'); b.className='btn'; b.id='urlBtn2'; b.type='button'; b.title='用網址開啟論文或文章';
        b.innerHTML='<span class="ico">🔗</span><span class="t">輸入網址</span>'; b.onclick=openUrlDialog;
        ob2.insertAdjacentElement('beforebegin',b);
      }
      const ob3=el('openBtnFirstRun');
      if(ob3&&!el('urlBtnFirstRun')){
        const b=document.createElement('button'); b.className='btn open'; b.id='urlBtnFirstRun'; b.type='button'; b.style.marginLeft='10px';
        b.innerHTML='<span class="ico">🔗</span> 用網址開啟（論文、網頁）'; b.onclick=openUrlDialog;
        ob3.insertAdjacentElement('afterend',b);
      }
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',addButtons); else addButtons();
  })();

  /* ---------- 23) 整頁翻譯：把目前這一頁（雙頁時兩頁）逐段翻成中文，原文／譯文對照 ----------
   * 讀論文時不用一句一句選取：打開側邊的「本頁翻譯」，翻頁時會自動跟著換。
   * PDF 依文字的行距判斷段落；EPUB／Word／網址文字版直接用原本的段落。翻譯來源沿用朗讀設定裡選的那一個。 */
  (function(){
    if(typeof window.getTranslation!=='function') return;
    const el=id=>document.getElementById(id);
    const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    let panel=null, shownKey='', gen=0, showSrc=true;
    try{ showSrc=localStorage.getItem('pt_showsrc')!=='0'; }catch(e){}
    const cjkRatio=t=>{ const m=t.match(/[㐀-鿿]/g); return m?m.length/t.replace(/\s/g,'').length:0; };

    function splitLong(t,max){
      if(t.length<=max) return [t];
      const parts=t.match(/[^.!?。！？]+[.!?。！？]+["”’)\]]*\s*|[^.!?。！？]+$/g)||[t];
      const out=[]; let cur='';
      parts.forEach(s=>{ if((cur+s).length>max&&cur){ out.push(cur.trim()); cur=''; } cur+=s; });
      if(cur.trim()) out.push(cur.trim());
      return out.flatMap(x=>x.length>max*1.5?x.match(new RegExp('[\\s\\S]{1,'+max+'}','g')):[x]);
    }
    async function pdfParagraphs(idx){
      const page=await pdfDoc.getPage(idx);
      const tc=await page.getTextContent();
      const vp=page.getViewport({scale:1});
      // 轉成頁面座標（左上為原點），交給主程式的版面區塊分析：分欄、並排的 Keywords／Abstract 各自成段
      const items=[];
      (tc.items||[]).forEach(it=>{
        if(!it||typeof it.str!=='string'||!it.str.trim()) return;
        let tx; try{ tx=pdfjsLib.Util.transform(vp.transform,it.transform); }catch(e){ return; }
        const fs=Math.hypot(tx[2],tx[3])||Math.abs(it.height)||10;
        items.push({left:tx[4],top:tx[5]-fs,width:it.width||0,fs,t:it.str});
      });
      if(!items.length) return [];
      const blocks=typeof layoutBlocks==='function'?layoutBlocks(items):[{lines:items.map(i=>({top:i.top,left:i.left,right:i.left+i.width,fs:i.fs,items:[i]}))}];
      const paras=[];
      blocks.forEach(bl=>{
        const L=bl.lines.map(f=>({top:f.top,left:f.left,right:f.right,h:f.fs,text:f.items.slice().sort((a,b)=>a.left-b.left).map(x=>x.t).join(' ').replace(/\s+/g,' ').trim()})).filter(l=>l.text);
        if(!L.length) return;
        const gaps=[]; for(let i=1;i<L.length;i++){ const g=L[i].top-L[i-1].top; if(g>0) gaps.push(g); }
        gaps.sort((a,b)=>a-b); const med=gaps.length?gaps[Math.floor(gaps.length/2)]:L[0].h*1.2;
        const widths=L.map(l=>l.right-l.left).sort((a,b)=>a-b), wmed=widths[Math.floor(widths.length*0.75)]||1;
        let p='';
        L.forEach((l,i)=>{
          const prev=L[i-1];
          let brk=false;
          if(prev){
            const g=l.top-prev.top;
            if(g<=0||g>med*1.45) brk=true;                                         // 空行
            else if(l.text.length<30&&/[:：]$/.test(l.text)) brk=true;             // 「Keywords:」這類小標題另起一段
            else if((prev.right-prev.left)<wmed*0.7&&/[.!?:。！？：]["”’)]?$/.test(prev.text)) brk=true;   // 上一行是段落結尾的短行
            else if(Math.abs(l.h-prev.h)>prev.h*0.35) brk=true;                    // 字級變了（標題）
          }
          if(brk&&p){ paras.push(p); p=''; }
          p=p?(/-$/.test(p)&&/^[a-z]/.test(l.text)?p.slice(0,-1)+l.text:p+' '+l.text):l.text;
        });
        if(p) paras.push(p);
      });
      return paras.filter(t=>!/^\d{1,4}$/.test(t.trim()));
    }
    async function pageParagraphs(idx){
      let paras=[];
      try{
        if(docType==='flow') paras=(flowPages[idx-1]||[]).filter(b=>b&&b.text&&b.text.trim()).map(b=>b.text.trim());
        else if(pdfDoc) paras=await pdfParagraphs(idx);
      }catch(e){ paras=[]; }
      if(!paras.length){ try{ const t=await getPageText(idx); if(t&&t.trim()) paras=[t.trim()]; }catch(e){} }
      // 太短的碎段落併進下一段，太長的切開（翻譯服務一次有長度上限）
      const merged=[];
      paras.forEach(t=>{ const last=merged[merged.length-1]; if(last&&last.length<40&&!/[.!?。！？:：]$/.test(last)&&t.length<600&&!/^(\d+(\.\d+)*\.?\s|[A-Z][A-Za-z ]{0,40}$)/.test(last)) merged[merged.length-1]=last+' '+t; else merged.push(t); });
      return merged.flatMap(t=>splitLong(t,1200));
    }
    function pagesNow(){
      let cp=1,tp=0,vm='single'; try{ cp=curPage; tp=totalPages; vm=viewMode; }catch(e){}
      const out=[cp]; if(vm==='spread'&&tp>1&&cp+1<=tp) out.push(cp+1);
      return out.filter(p=>p>=1&&p<=tp);
    }
    function build(){
      if(panel) return panel;
      const st=document.createElement('style');
      st.textContent=
        '#ptPanel{position:fixed;top:54px;bottom:56px;right:0;width:400px;max-width:92vw;background:#13161c;color:var(--ink);border-left:1px solid var(--bar-line);z-index:46;display:none;flex-direction:column;box-shadow:-8px 0 30px rgba(0,0,0,.4)}'+
        '#ptPanel.open{display:flex}'+
        '#ptPanel .pt-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--bar-line);flex-wrap:wrap}'+
        '#ptPanel .pt-title{font-weight:700;font-size:14px;flex:1;min-width:120px}'+
        '#ptPanel .pt-head .btn{height:32px;font-size:12px;padding:0 10px}'+
        '#ptPanel .pt-x{background:none;border:none;color:var(--ink-dim);font-size:22px;cursor:pointer;line-height:1;padding:0 4px}'+
        '#ptPanel .pt-body{overflow:auto;padding:10px 14px 24px;flex:1;user-select:text}'+
        '#ptPanel .pt-pg{font-size:11px;color:var(--ink-dim);margin:14px 0 6px;letter-spacing:.5px}'+
        '#ptPanel .pt-item{padding:10px 0;border-bottom:1px dashed var(--bar-line)}'+
        '#ptPanel .pt-src{font-size:12.5px;line-height:1.6;color:var(--ink-dim);margin-bottom:6px}'+
        '#ptPanel.nosrc .pt-src{display:none}'+
        '#ptPanel .pt-zh{font-size:15px;line-height:1.8}'+
        '#ptPanel .pt-zh.wait{color:var(--ink-dim);font-size:13px}'+
        '#ptPanel .pt-zh .retry{margin-left:6px;background:none;border:1px solid var(--bar-line);color:inherit;border-radius:6px;font-size:12px;cursor:pointer;padding:1px 8px}'+
        '#ptPanel .pt-empty{color:var(--ink-dim);font-size:13px;line-height:1.8;padding:20px 4px}'+
        'body.theme-day #ptPanel{background:#fff;color:#101820;border-color:#c9d2db}'+
        'body.theme-sepia #ptPanel{background:#3d3325;color:#fffaf0}'+
        'body.elder-mode #ptPanel .pt-zh{font-size:19px}body.elder-mode #ptPanel .pt-src{font-size:15px}'+
        '@media (min-width:1101px),(min-width:761px) and (orientation:landscape){body.pt-open .stage{right:400px}body.pt-open .nav-arrow.right{right:6px}}'+
        '@media (max-width:760px),(max-width:1100px) and (orientation:portrait){#ptPanel{top:auto;left:0;right:0;bottom:0;width:auto;max-width:none;height:min(62vh,640px);border-left:none;border-top:1px solid var(--bar-line);border-radius:16px 16px 0 0;box-shadow:0 -10px 30px rgba(0,0,0,.45);z-index:95}}';
      document.head.appendChild(st);
      panel=document.createElement('div'); panel.id='ptPanel'; panel.setAttribute('role','complementary'); panel.setAttribute('aria-label','本頁翻譯');
      panel.innerHTML='<div class="pt-head"><span class="pt-title" id="ptTitle">🌐 本頁翻譯</span>'
        +'<button class="btn" id="ptSrc" type="button" title="顯示或隱藏英文原文">對照原文</button>'
        +'<button class="btn" id="ptCopy" type="button" title="複製本頁譯文">複製譯文</button>'
        +'<button class="pt-x" id="ptClose" type="button" title="關閉" aria-label="關閉">×</button></div>'
        +'<div class="pt-body" id="ptBody"></div>';
      document.body.appendChild(panel);
      panel.classList.toggle('nosrc',!showSrc);
      el('ptSrc').classList.toggle('on',showSrc);
      el('ptSrc').onclick=()=>{ showSrc=!showSrc; panel.classList.toggle('nosrc',!showSrc); el('ptSrc').classList.toggle('on',showSrc); try{ localStorage.setItem('pt_showsrc',showSrc?'1':'0'); }catch(e){} };
      el('ptCopy').onclick=()=>{
        const t=[...panel.querySelectorAll('.pt-zh:not(.wait)')].map(x=>x.textContent.replace(/重試$/,'').trim()).filter(Boolean).join('\n\n');
        if(!t){ toast('譯文還沒好，請稍等'); return; }
        try{ navigator.clipboard.writeText(t).then(()=>toast('已複製本頁譯文'),()=>toast('無法複製')); }catch(e){ toast('無法複製'); }
      };
      el('ptClose').onclick=closePanel;
      setInterval(()=>{ if(panel.classList.contains('open')) refresh(false); },700);   // 翻頁時跟著換
      return panel;
    }
    async function translateInto(div,text,myGen){
      const t=await getTranslation(text).catch(()=>'');
      if(myGen!==gen) return;
      if(t){ div.className='pt-zh'; div.textContent=t; }
      else{
        div.className='pt-zh wait'; div.innerHTML='翻譯暫時無法使用<button class="retry" type="button">重試</button>';
        div.querySelector('.retry').onclick=()=>{ div.textContent='翻譯中…'; translateInto(div,text,gen); };
      }
    }
    async function refresh(force){
      let loaded=false; try{ loaded=docLoaded(); }catch(e){}
      const body=el('ptBody');
      if(!loaded){ shownKey=''; body.innerHTML='<div class="pt-empty">先開啟一本書或一篇論文，這裡就會顯示目前頁面的中文翻譯。</div>'; el('ptTitle').textContent='🌐 本頁翻譯'; return; }
      const pages=pagesNow(); let fk=''; try{ fk=fileKey; }catch(e){}
      const key=fk+'|'+pages.join(',')+'|'+(docType==='flow'?flowPages.length:0);
      if(!force&&key===shownKey) return;
      shownKey=key; const my=++gen;
      el('ptTitle').textContent='🌐 本頁翻譯　第 '+pages.join('–')+' 頁';
      body.innerHTML='<div class="pt-empty">正在讀取本頁文字…</div>';
      const groups=[];
      for(const p of pages){ const paras=await pageParagraphs(p); if(my!==gen) return; groups.push({p,paras}); }
      body.innerHTML=''; body.scrollTop=0;
      if(!groups.some(g=>g.paras.length)){
        let scanned=false; try{ scanned=isScannedPdf; }catch(e){}
        body.innerHTML='<div class="pt-empty">'+(scanned?'這一頁是掃描圖片，還沒有文字。請先按上方「🔍 辨識文字」，辨識完就能翻譯。':'這一頁沒有文字。')+'</div>';
        return;
      }
      const jobs=[];
      groups.forEach(g=>{
        if(groups.length>1){ const h=document.createElement('div'); h.className='pt-pg'; h.textContent='— 第 '+g.p+' 頁 —'; body.appendChild(h); }
        g.paras.forEach(t=>{
          const item=document.createElement('div'); item.className='pt-item';
          const src=document.createElement('div'); src.className='pt-src'; src.textContent=t;
          const zh=document.createElement('div');
          item.appendChild(src); item.appendChild(zh); body.appendChild(item);
          if(cjkRatio(t)>0.3){ zh.className='pt-zh'; zh.textContent=t; src.style.display='none'; return; }   // 原文已是中文
          zh.className='pt-zh wait'; zh.textContent='翻譯中…';
          jobs.push(()=>translateInto(zh,t,my));
        });
      });
      // 同時最多送 2 段，避免免費翻譯服務限流
      let i=0; const worker=async()=>{ while(i<jobs.length&&my===gen){ const j=jobs[i++]; await j(); } };
      worker(); worker();
    }
    const relayout=()=>{ try{ window.dispatchEvent(new Event('resize')); }catch(e){} };   // 電腦版：書頁讓出右側空間，不被面板蓋住
    function openPanel(){ build(); panel.classList.add('open'); document.body.classList.add('pt-open'); relayout(); refresh(true); syncBtn(); }
    function closePanel(){ if(panel) panel.classList.remove('open'); const was=document.body.classList.contains('pt-open'); document.body.classList.remove('pt-open'); if(was) relayout(); gen++; syncBtn(); }
    function togglePanel(){ if(panel&&panel.classList.contains('open')) closePanel(); else openPanel(); }
    function syncBtn(){ const b=el('pageTransBtn'); if(b){ const on=!!(panel&&panel.classList.contains('open')); b.classList.toggle('on',on); b.setAttribute('aria-pressed',on?'true':'false'); } }
    window.togglePageTranslate=togglePanel;
    window.__pageTranslate={pageParagraphs,splitLong,open:openPanel,close:closePanel};

    function addButton(){
      const after=el('exportBtn');
      if(after&&!el('pageTransBtn')){
        const b=document.createElement('button'); b.className='btn'; b.id='pageTransBtn'; b.type='button';
        b.title='整頁翻譯：把目前頁面逐段翻成中文，翻頁會自動跟著換'; b.setAttribute('aria-pressed','false');
        b.innerHTML='<span class="ico">🌐</span><span class="t">整頁翻譯</span>'; b.onclick=togglePanel;
        b.disabled=after.disabled;
        after.insertAdjacentElement('beforebegin',b);
        try{ new MutationObserver(()=>{ b.disabled=after.disabled; }).observe(after,{attributes:true,attributeFilter:['disabled']}); }catch(e){}
      }
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',addButton); else addButton();
  })();

  /* ---------- 24) 手機選單：加「開網址」「整頁翻譯」 ---------- */
  (function(){
    function mount(){
      const grid=document.getElementById('mExtraGrid'); if(!grid||document.getElementById('mUrlTile')) return;
      const a=document.createElement('button'); a.className='m-tile'; a.id='mUrlTile'; a.type='button'; a.innerHTML='<span class="em">🔗</span>用網址開啟';
      const b=document.createElement('button'); b.className='m-tile'; b.id='mPageTransTile'; b.type='button'; b.innerHTML='<span class="em">🌐</span>整頁翻譯';
      const closeSheet=()=>{ const bg=document.getElementById('mSheetBg'); if(bg) bg.click(); };
      a.onclick=()=>{ closeSheet(); if(window.openUrlDialog) window.openUrlDialog(); };
      b.onclick=()=>{ closeSheet(); if(window.togglePageTranslate) window.togglePageTranslate(); };
      grid.appendChild(a); grid.appendChild(b);
    }
    function init(){
      if(!document.body.classList.contains('m-ui')) return;
      const mb=document.getElementById('mSheetBody'); if(!mb) return;
      try{ new MutationObserver(()=>setTimeout(mount,0)).observe(mb,{childList:true}); }catch(e){}
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
  })();

  /* ---------- 25) 摘要小幫手：免金鑰「複製 → 貼給 AI → 貼回來匯入」＋論文專用摘要格式 ----------
   * 1. 「✨ 用 AI 做摘要」打開小幫手：自動擷取全文（PDF 標上頁碼），連同寫好的提示詞一鍵複製，
   *    貼到 Claude／ChatGPT／Gemini；AI 回覆的 JSON 貼回來就匯入。全文太長可下載成 .txt 上傳。
   *    有填 Gemini 金鑰的話，也可以在小幫手裡一鍵自動完成。
   * 2. 論文格式：一句話總結、書目與 APA 引用、研究背景、研究問題、方法、主要發現、限制、教學啟示、
   *    關鍵名詞、可引用的原文句子（附頁碼）、各段重點（可跳到全文）。書籍仍用原本的章節格式。
   * 3. 摘要可下載成 .json 保存或分享，重新匯入格式不變。 */
  (function(){
    if(typeof window.normalizeSummary!=='function'||typeof window.renderSummaryPanel!=='function') return;
    const G=(fn,d)=>{ try{ return fn(); }catch(e){ return d; } };
    const el=id=>document.getElementById(id);
    const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const arr=v=>Array.isArray(v)?v.filter(x=>x!=null&&String(typeof x==='object'?JSON.stringify(x):x).trim()):(v&&typeof v==='string'&&v.trim()?[v]:[]);
    const say=m=>{ try{ toast(m); }catch(e){} };

    /* ---- 格式：擴充 normalizeSummary（論文欄位、章節頁碼；並能讀回自己下載的摘要檔） ---- */
    const origNorm=window.normalizeSummary;
    window.normalizeSummary=function(j){
      j=j&&typeof j==='object'?j:{};
      const s=origNorm.call(this,j);
      if(!s.thesis) s.thesis=j.thesis||j.one_sentence||j.one_sentence_summary||j.tldr||'';
      if((!s.concepts||!s.concepts.length)){
        const src=Array.isArray(j.concepts)?j.concepts:(j.key_terms||(j.paper&&j.paper.key_terms));
        if(Array.isArray(src)) s.concepts=src.map(c=>typeof c==='string'?{term:c,def:''}:{term:c.term||c.name||'',def:c.def||c.definition||''});
        else if(src&&typeof src==='object') s.concepts=Object.entries(src).map(([k,v])=>({term:k,def:String(v)}));
      }
      const isPdf=G(()=>docType==='pdf',false), tp=G(()=>totalPages,0);
      const pageOf=o=>{ const n=parseInt(o&&(o.page||o.start_page),10); return isPdf&&n>=1&&(!tp||n<=tp)?n:undefined; };
      if(Array.isArray(j.chapters)&&s.chapters) s.chapters.forEach((c,i)=>{ const pg=pageOf(j.chapters[i]); if(pg) c.page=pg; });
      if(Array.isArray(j.sections)&&j.sections.length&&!(s.chapters&&s.chapters.length)){
        s.chapters=j.sections.map(c=>{ c=c||{}; const zh=c.title_zh||'', en=c.title_en||c.title||'';
          return {number:c.number, title:zh||en, title_en:zh&&en&&zh!==en?en:'',
            purpose:c.purpose||c.summary||c.central_purpose||'', points:arr(c.key_points||c.points), terms:arr(c.key_terms||c.terms), page:pageOf(c)}; });
      }
      const P=(j.paper&&typeof j.paper==='object')?j.paper:j;
      const isPaper=j.type==='paper'||!!j.paper||!!(P.research_questions||P.key_findings||P.method||P.implications);
      if(isPaper){
        s.type='paper';
        s.paper={
          title_zh:P.title_zh||'', venue:P.venue||P.journal||'', doi:P.doi||'', citation_apa:P.citation_apa||P.citation||'',
          background:P.background||'', research_questions:arr(P.research_questions),
          method:(P.method&&typeof P.method==='object')?P.method:(P.method?String(P.method):''),
          key_findings:arr(P.key_findings||P.findings), limitations:arr(P.limitations), implications:arr(P.implications||P.teaching_implications),
          keywords:arr(P.keywords),
          quotable:arr(P.quotable||P.quotes).map(q=>typeof q==='string'?{quote:q}:{quote:q.quote||q.text||'',page:q.page||'',why:q.why||q.use||''}).filter(q=>q.quote)
        };
        if(!j.title&&P.title) s.title=P.title;
        if(s.title==='書籍摘要') s.title=P.title||G(()=>document.getElementById('filename').textContent,'')||'論文摘要';
      }
      return s;
    };

    /* ---- 論文摘要的顯示 ---- */
    const METHOD_LABEL={design:'研究設計',approach:'研究取向',participants:'參與者',sample:'樣本',setting:'研究場域',context:'研究情境',instruments:'研究工具',materials:'教材／工具',procedure:'研究流程',intervention:'教學介入',duration:'時間長度',data:'資料來源',analysis:'分析方法'};
    function list(title,items){ if(!items||!items.length) return ''; return '<div class="sum-sec">'+title+'</div><div class="sum-block"><ul>'+items.map(x=>'<li>'+esc(typeof x==='string'?x:(x.text||JSON.stringify(x)))+'</li>').join('')+'</ul></div>'; }
    function para(title,t){ return t?'<div class="sum-sec">'+title+'</div><div class="sum-block"><p>'+esc(t)+'</p></div>':''; }
    function renderPaper(s){
      const P=s.paper; let h='';
      if(P.title_zh) h+='<div class="sum-block"><p style="color:var(--ink-dim)">'+esc(P.title_zh)+'</p></div>';
      h+=para('一句話總結',s.thesis);
      const bib=[]; if(P.venue)bib.push(['期刊／來源',P.venue]); if(s.year)bib.push(['年份',s.year]); if(P.doi)bib.push(['DOI',P.doi]);
      if(bib.length||P.citation_apa){
        h+='<div class="sum-sec">書目資料</div><div class="sum-block">'+bib.map(kv=>'<div class="kv"><b>'+esc(kv[0])+'</b><span>'+esc(kv[1])+'</span></div>').join('');
        if(P.citation_apa) h+='<div class="sum-cite"><span>'+esc(P.citation_apa)+'</span><button class="sum-copy" type="button" data-copy="'+esc(P.citation_apa)+'" title="複製 APA 引用">📋 複製引用</button></div>';
        h+='</div>';
      }
      h+=para('研究背景與缺口',P.background);
      h+=list('研究問題',P.research_questions);
      if(P.method&&typeof P.method==='object'){
        const rows=Object.entries(P.method).filter(([,v])=>v&&String(v).trim());
        if(rows.length) h+='<div class="sum-sec">研究方法</div><div class="sum-block">'+rows.map(([k,v])=>'<div class="kv"><b>'+esc(METHOD_LABEL[k]||k)+'</b><span>'+esc(Array.isArray(v)?v.join('、'):String(v))+'</span></div>').join('')+'</div>';
      }else h+=para('研究方法',P.method);
      h+=list('主要發現',P.key_findings);
      h+=list('研究限制',P.limitations);
      h+=list('教學／實務啟示',P.implications);
      if(s.concepts&&s.concepts.length) h+='<div class="sum-sec">關鍵名詞</div><div class="sum-block">'+s.concepts.map(c=>'<div class="kv"><b>'+esc(c.term)+'</b><span>'+esc(c.def)+'</span></div>').join('')+'</div>';
      else if(P.keywords.length) h+='<div class="sum-sec">關鍵詞</div><div class="sum-block"><p>'+esc(P.keywords.join('、'))+'</p></div>';
      if(P.quotable.length){
        h+='<div class="sum-sec">可引用的原文句子</div><div class="sum-block">';
        P.quotable.forEach(q=>{
          const pg=q.page?(' (p. '+String(q.page).replace(/^p\.?\s*/i,'')+')'):'';
          h+='<div class="sum-quote"><div class="q">“'+esc(q.quote)+'”'+esc(pg)+'</div>'+(q.why?'<div class="w">'+esc(q.why)+'</div>':'')
            +'<button class="sum-copy" type="button" data-copy="'+esc('“'+q.quote+'”'+pg)+'">📋 複製</button></div>';
        });
        h+='</div>';
      }
      if(s.chapters&&s.chapters.length){
        h+='<div class="sum-sec">各段重點（點上方數字看整段）</div><div class="sum-block">';
        s.chapters.forEach((c,i)=>{
          h+='<h4>'+(i+1)+'. '+esc(c.title||'')+(c.title_en?' <span style="font-weight:400;color:var(--ink-dim);font-size:12px">'+esc(c.title_en)+'</span>':'')+'</h4>';
          if(c.purpose) h+='<p>'+esc(c.purpose)+'</p>';
          if(c.points&&c.points.length){ h+='<ul>'+c.points.slice(0,3).map(p=>'<li>'+esc(p)+'</li>').join('')+(c.points.length>3?'<li style="opacity:.6">…共 '+c.points.length+' 點</li>':'')+'</ul>'; }
          h+='<button class="sum-jump" data-chap="'+i+'" style="display:none">📖 跳到全文 <span class="jp"></span></button>';
        });
        h+='</div>';
      }
      return h;
    }
    const origOverview=window.renderSummaryOverview;
    window.renderSummaryOverview=function(s){ return (s&&s.paper&&!s.raw)?renderPaper(s):origOverview.apply(this,arguments); };
    const origPlain=window.summaryToPlainText;
    window.summaryToPlainText=function(sum,chapIdx){
      if(!sum||!sum.paper||sum.raw||(chapIdx!=null&&chapIdx>=0)) return origPlain.apply(this,arguments);
      const P=sum.paper, L=[sum.title||'論文摘要'];
      if(sum.thesis)L.push('一句話總結：'+sum.thesis);
      if(P.background)L.push('研究背景：'+P.background);
      if(P.research_questions.length){ L.push('研究問題：'); P.research_questions.forEach(x=>L.push('・'+x)); }
      if(P.method){ L.push('研究方法：'+(typeof P.method==='object'?Object.entries(P.method).filter(([,v])=>v).map(([k,v])=>(METHOD_LABEL[k]||k)+'，'+v).join('；'):P.method)); }
      [['主要發現',P.key_findings],['研究限制',P.limitations],['教學與實務啟示',P.implications]].forEach(([t,a])=>{ if(a.length){ L.push(t+'：'); a.forEach(x=>L.push('・'+x)); } });
      return L.map(x=>String(x).trim()).filter(Boolean).map(x=>/[。！？：.!?:]$/.test(x)?x:x+'。').join('\n');
    };

    /* ---- 全文擷取＋提示詞 ---- */
    function guessKind(){
      const name=G(()=>document.getElementById('filename').textContent,'')||'';
      if(/文字版|arxiv|\bdoi\b|journal|論文|paper|thesis/i.test(name)) return 'paper';
      return G(()=>docType==='pdf'&&totalPages<=80,false)?'paper':'book';
    }
    async function collectFullText(onProgress){
      const tp=G(()=>totalPages,0), isPdf=G(()=>docType==='pdf',false), parts=[]; let chars=0, empty=0;
      for(let p=1;p<=tp;p++){
        let t=''; try{ t=((await getPageText(p))||'').replace(/\s+/g,' ').trim(); }catch(e){}
        if(!t){ empty++; continue; }
        parts.push(isPdf?'[第 '+p+' 頁]\n'+t:t); chars+=t.length;
        if(onProgress&&p%10===0) onProgress(p,tp);
        if(chars>600000) break;
      }
      return {text:parts.join('\n\n'),chars,pages:tp,empty,isPdf};
    }
    const PAPER_SCHEMA='{\n  "type": "paper",\n  "title": "論文原文標題",\n  "title_zh": "標題中文翻譯",\n  "authors": ["作者1", "作者2"],\n  "year": "年份",\n  "venue": "期刊或出處",\n  "doi": "DOI（沒有就留空）",\n  "citation_apa": "APA 第 7 版參考文獻格式",\n  "one_sentence": "一句話說明這篇研究做了什麼、發現什麼",\n  "background": "研究背景與想解決的缺口（2～3 句）",\n  "research_questions": ["研究問題或假設"],\n  "method": {"design": "研究設計", "participants": "參與者與人數", "setting": "研究場域", "instruments": "研究工具", "procedure": "研究流程或教學介入", "analysis": "分析方法"},\n  "key_findings": ["主要發現（盡量附數據）"],\n  "limitations": ["研究限制"],\n  "implications": ["對教學或實務的啟示"],\n  "key_terms": {"名詞（附英文）": "白話定義"},\n  "quotable": [{"quote": "值得引用的英文原句（逐字照抄）", "page": 頁碼數字, "why": "可以用在什麼地方"}],\n  "sections": [{"title": "原文段落標題", "title_zh": "中文標題", "page": 頁碼數字, "key_points": ["重點"]}]\n}';
    const BOOK_SCHEMA='{\n  "title": "書名",\n  "authors": ["作者"],\n  "year": "出版年",\n  "central_thesis": "全書核心論點（2～3 句）",\n  "core_concepts": {"概念": "白話定義"},\n  "core_arguments": ["全書最重要的論點，6～10 條"],\n  "chapters": [{"number": 1, "title": "章標題", "page": 頁碼數字, "central_purpose": "這章在講什麼（一句）", "key_points": ["要點，4～6 條，含書中例子"], "key_terms": ["關鍵詞"]}]\n}';
    function buildPrompt(kind,ft){
      const pageRule=ft.isPdf?'內文中的「[第 N 頁]」是頁碼標記；"page" 欄位請填該內容所在的頁碼數字。':'內文沒有頁碼，"page" 欄位請刪除。';
      const head=kind==='paper'
        ?'你是協助台灣英語教師閱讀學術論文的研究助理。請仔細閱讀下面整篇論文，用繁體中文（台灣用語）整理摘要。'
        :'你是專業的書籍摘要編輯。請仔細閱讀下面整本書，用繁體中文（台灣用語）整理成結構化摘要，章節依書中原本的章節。';
      const rules=['只能根據內文，不要自行補充或編造；內文沒提到的欄位填空字串或空陣列。',
        kind==='paper'?'"quotable" 的英文句子必須逐字照抄原文，挑 3～6 句最適合在論文或報告中引用的。':'每章要點要具體，盡量保留書中的例子與數據。',
        pageRule,
        '只輸出一個 JSON 物件，不要加 ``` 標記或任何說明文字。'];
      return head+'\n\n規則：\n'+rules.map((r,i)=>(i+1)+'. '+r).join('\n')+'\n\nJSON 格式：\n'+(kind==='paper'?PAPER_SCHEMA:BOOK_SCHEMA)+'\n\n===== 以下是全文 =====\n'+ft.text;
    }

    /* ---- 解析 AI 回覆（容錯：```json 圍欄、前後說明文字、結尾多逗號、彎引號） ---- */
    function parseReply(txt){
      let t=String(txt||'').trim();
      if(!t) throw new Error('還沒有貼上內容');
      t=t.replace(/^﻿/,'').replace(/```(?:json)?/gi,'').trim();
      const a=t.indexOf('{'), b=t.lastIndexOf('}');
      if(a<0||b<=a) return null;
      let body=t.slice(a,b+1);
      const tries=[body, body.replace(/,\s*([}\]])/g,'$1'), body.replace(/,\s*([}\]])/g,'$1').replace(/[“”]/g,'"')];
      for(const x of tries){ try{ return JSON.parse(x); }catch(e){} }
      return null;
    }
    function importSummaryObject(j,source){
      curSummary=window.normalizeSummary(j); curSummary.source=source||'import'; summaryChapIdx=-1;
      saveSummaryForBook();
      try{ switchDrawerTab('summary'); }catch(e){}
      renderSummaryPanel();
    }

    /* ---- 下載摘要 ---- */
    function downloadSummary(){
      const s=G(()=>curSummary,null); if(!s){ say('還沒有摘要'); return; }
      const name=String(s.title||'摘要').replace(/[\\/:*?"<>|]+/g,' ').trim().slice(0,80)+'_摘要.'+(s.raw?'md':'json');
      const blob=new Blob([s.raw?s.raw:JSON.stringify(s,null,2)],{type:s.raw?'text/markdown':'application/json'});
      const u=URL.createObjectURL(blob), a=document.createElement('a'); a.href=u; a.download=name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(u),30000);
      say('已下載「'+name+'」');
    }
    function copyText(t,okMsg){
      const fallback=()=>{ const ta=document.createElement('textarea'); ta.value=t; ta.setAttribute('readonly',''); ta.style.cssText='position:fixed;left:-9999px;top:0'; document.body.appendChild(ta); ta.select(); let ok=false; try{ ok=document.execCommand('copy'); }catch(e){} ta.remove(); return ok; };
      if(navigator.clipboard&&navigator.clipboard.writeText) return navigator.clipboard.writeText(t).then(()=>{ say(okMsg); return true; },()=>{ const ok=fallback(); say(ok?okMsg:'無法複製，請改用「下載成 .txt」'); return ok; });
      const ok=fallback(); say(ok?okMsg:'無法複製，請改用「下載成 .txt」'); return Promise.resolve(ok);
    }

    /* ---- 小幫手對話框 ---- */
    let modal=null, ft=null, ftKey='', kind='paper';
    function build(){
      if(modal) return modal;
      const st=document.createElement('style');
      st.textContent=
        '#sumHelper .modal{width:560px}'+
        '#sumHelper .sh-step{margin-top:16px;padding-top:14px;border-top:1px solid var(--bar-line)}'+
        '#sumHelper .sh-step:first-of-type{border-top:none;padding-top:0}'+
        '#sumHelper .sh-n{display:inline-flex;width:22px;height:22px;border-radius:50%;background:var(--brass);color:#1a1205;font-weight:700;font-size:12px;align-items:center;justify-content:center;margin-right:8px}'+
        '#sumHelper .sh-t{font-weight:700;font-size:14px}'+
        '#sumHelper .sh-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}'+
        '#sumHelper .sh-row .btn{height:38px}'+
        '#sumHelper .sh-kind{display:flex;gap:8px;margin-top:10px}'+
        '#sumHelper .sh-kind button{flex:1;height:40px;border-radius:10px;border:1px solid var(--bar-line);background:none;color:inherit;font-size:13px;cursor:pointer}'+
        '#sumHelper .sh-kind button.on{border-color:var(--brass);box-shadow:inset 0 0 0 1px var(--brass);font-weight:700}'+
        '#sumHelper .sh-info{font-size:12px;color:var(--ink-dim);margin-top:8px;line-height:1.7}'+
        '#sumHelper .sh-info.warn{color:#f0b35a}'+
        '#sumHelper .sh-info a{color:var(--brass-hi);font-weight:600}'+
        'body.theme-day #sumHelper .sh-info a{color:#8a5a00}'+
        '#sumHelper textarea{width:100%;height:120px;margin-top:10px;background:#1c212a;border:1px solid var(--bar-line);color:var(--ink);border-radius:8px;padding:8px 10px;font-size:12.5px;line-height:1.5;resize:vertical;user-select:text;font-family:inherit}'+
        'body.theme-day #sumHelper textarea{background:#f6f8fa;color:#101820;border-color:#c9d2db}'+
        'body.theme-day #sumHelper .sh-info.warn{color:#9a5b00}'+
        '#sumHelper .sh-ai a{display:inline-flex;align-items:center;height:36px;padding:0 12px;border-radius:999px;border:1px solid var(--bar-line);color:inherit;text-decoration:none;font-size:13px}'+
        '#sumHelper .sh-ai a:hover{border-color:var(--brass)}'+
        '#sumHelper .sh-err{color:#ff9b8f;font-size:12.5px;margin-top:8px;min-height:1em}'+
        'body.theme-day #sumHelper .sh-err{color:#b42318}'+
        '.sum-cite{display:flex;flex-direction:column;gap:6px;margin-top:8px;padding:8px 10px;border-radius:8px;background:rgba(214,161,74,.08);font-size:12.5px;line-height:1.6;user-select:text}'+
        '.sum-quote{margin:8px 0;padding:8px 10px;border-left:3px solid var(--brass);background:rgba(214,161,74,.06);border-radius:0 8px 8px 0;user-select:text}'+
        '.sum-quote .q{font-size:13px;line-height:1.65;font-style:italic}'+
        '.sum-quote .w{font-size:12px;color:var(--ink-dim);margin-top:4px}'+
        '.sum-copy{align-self:flex-start;margin-top:6px;background:none;border:1px solid var(--bar-line);color:var(--ink-dim);border-radius:6px;font-size:11.5px;padding:3px 9px;cursor:pointer}'+
        '.sum-copy:hover{border-color:var(--brass);color:var(--brass-hi)}'+
        '.sum-empty .sum-hint{margin-top:14px;font-size:11.5px;opacity:.75;line-height:1.7}';
      document.head.appendChild(st);
      modal=document.createElement('div'); modal.className='modal-bg'; modal.id='sumHelper';
      modal.innerHTML='<div class="modal" role="dialog" aria-labelledby="shT">'
        +'<h3 id="shT">✨ 用 AI 幫你做摘要</h3>'
        +'<p>不需要金鑰：複製 → 貼給 Claude／ChatGPT／Gemini → 把回覆貼回來，就會匯入這本書的摘要。</p>'
        +'<div class="sh-step"><span class="sh-n">1</span><span class="sh-t">這是什麼？</span>'
        +'<div class="sh-kind"><button type="button" data-k="paper">📑 論文（研究問題、方法、發現…）</button><button type="button" data-k="book">📚 書籍（依章節）</button></div>'
        +'<div class="sh-info" id="shInfo">正在擷取全文…</div>'
        +'<div class="sh-row"><button class="btn primary" type="button" id="shCopy" disabled>📋 複製提示詞＋全文</button><button class="btn" type="button" id="shTxt" disabled>⬇ 下載成 .txt</button></div></div>'
        +'<div class="sh-step"><span class="sh-n">2</span><span class="sh-t">貼給 AI</span>'
        +'<div class="sh-row sh-ai"><a href="https://claude.ai/new" target="_blank" rel="noopener">Claude</a><a href="https://chatgpt.com/" target="_blank" rel="noopener">ChatGPT</a><a href="https://gemini.google.com/app" target="_blank" rel="noopener">Gemini</a></div>'
        +'<div class="sh-info">打開任一個，在對話框貼上（電腦 Ctrl＋V／⌘V，手機長按→貼上）後送出。全文太長貼不進去時，改用「下載成 .txt」再把檔案上傳給 AI，並說「請依檔案裡的指示做」。</div>'
        +'<div class="sh-row" id="shGemRow" style="display:none"><button class="btn" type="button" id="shGem">⚡ 直接用我的 Gemini 金鑰自動完成</button></div></div>'
        +'<div class="sh-step"><span class="sh-n">3</span><span class="sh-t">把 AI 的回覆貼回來</span>'
        +'<textarea id="shReply" placeholder="把 AI 回覆的整段內容貼在這裡（以 { 開頭的 JSON）"></textarea>'
        +'<div class="sh-err" id="shErr" aria-live="polite"></div>'
        +'<div class="sh-info">已經有摘要檔（.json／.md）？<a href="#" id="shFile">直接匯入檔案</a></div></div>'
        +'<div class="actions"><button class="btn" type="button" id="shClose">關閉</button><button class="btn primary" type="button" id="shImport">匯入摘要</button></div>'
        +'</div>';
      document.body.appendChild(modal);
      const close=()=>{ modal.style.display='none'; };
      el('shClose').onclick=close;
      modal.addEventListener('click',e=>{ if(e.target===modal) close(); });
      modal.addEventListener('keydown',e=>{ if(e.key==='Escape') close(); });
      modal.querySelectorAll('[data-k]').forEach(b=>b.onclick=()=>{ kind=b.getAttribute('data-k'); syncKind(); });
      el('shCopy').onclick=()=>{ if(!ft) return; copyText(buildPrompt(kind,ft),'已複製！到 AI 的對話框貼上送出 👉'); };
      el('shTxt').onclick=()=>{
        if(!ft) return;
        const name=String(G(()=>document.getElementById('filename').textContent,'')||'全文').replace(/\.(pdf|epub|docx|pptx)$/i,'').replace(/[\\/:*?"<>|]+/g,' ').slice(0,70)+'_給AI做摘要.txt';
        const u=URL.createObjectURL(new Blob([buildPrompt(kind,ft)],{type:'text/plain;charset=utf-8'})), a=document.createElement('a'); a.href=u; a.download=name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(u),30000);
        say('已下載，把這個檔案上傳給 AI');
      };
      el('shFile').onclick=e=>{ e.preventDefault(); close(); el('summaryFileInput').click(); };
      el('shGem').onclick=()=>geminiGenerate();
      el('shImport').onclick=()=>{
        const err=el('shErr'); err.textContent='';
        const txt=el('shReply').value;
        let j; try{ j=parseReply(txt); }catch(e){ err.textContent=e.message; return; }
        if(!j){
          if(txt.trim().length>40&&confirm('看不出這是 JSON 格式（AI 可能沒照格式回覆）。\n要當作「純文字摘要」直接匯入嗎？\n\n（按「取消」可以請 AI：「請只輸出 JSON」再貼一次）')){
            curSummary={title:G(()=>document.getElementById('filename').textContent,'')||'摘要',source:'import',raw:txt.trim()}; summaryChapIdx=-1; saveSummaryForBook();
            try{ switchDrawerTab('summary'); }catch(e){} renderSummaryPanel(); close(); say('已匯入摘要 📄'); return;
          }
          err.textContent='看不出 JSON 格式。請確認貼上的是 AI 回覆的完整內容（從 { 到 }）。'; return;
        }
        importSummaryObject(j,'ai-paste'); el('shReply').value=''; close();
        say('已匯入摘要 📄');
      };
      return modal;
    }
    function syncKind(){ modal.querySelectorAll('[data-k]').forEach(b=>b.classList.toggle('on',b.getAttribute('data-k')===kind)); }
    function updateInfo(){
      const info=el('shInfo');
      if(!ft){ info.className='sh-info'; info.textContent='正在擷取全文…'; return; }
      const wan=(ft.chars/10000).toFixed(ft.chars<100000?1:0);
      if(ft.chars<200){ info.className='sh-info warn'; info.textContent=ft.empty>0&&G(()=>isScannedPdf,false)?'這是掃描版，還沒有文字。請先按上方「🔍 辨識文字」，辨識完再來做摘要。':'可擷取的文字太少，沒辦法做摘要。'; el('shCopy').disabled=true; el('shTxt').disabled=true; return; }
      info.className='sh-info'+(ft.chars>150000?' warn':'');
      info.textContent='已擷取 '+ft.pages+' 頁、約 '+wan+' 萬字。'+(ft.chars>150000?'全文很長，建議用「下載成 .txt」上傳給 AI（直接貼上可能超過長度上限）。':'');
      el('shCopy').disabled=false; el('shTxt').disabled=false;
    }
    async function openHelper(){
      let loaded=false; try{ loaded=docLoaded(); }catch(e){}
      if(!loaded){ say('請先開啟一本書或一篇論文'); return; }
      build(); modal.style.display='flex';
      el('shErr').textContent='';
      el('shGemRow').style.display=G(()=>lsGet('tr_gemini_key',''),'')?'':'none';
      const key=G(()=>fileKey,'')+'|'+G(()=>totalPages,0);
      if(key!==ftKey){
        ftKey=key; ft=null; kind=guessKind(); syncKind(); updateInfo();
        el('shCopy').disabled=true; el('shTxt').disabled=true;
        const mine=key;
        const r=await collectFullText((p,tp)=>{ if(mine===ftKey) el('shInfo').textContent='正在擷取全文… '+p+' / '+tp+' 頁'; });
        if(mine!==ftKey) return;
        ft=r;
      }
      syncKind(); updateInfo();
    }
    async function geminiGenerate(){
      const key=G(()=>lsGet('tr_gemini_key',''),''); if(!key){ say('請先在「翻譯設定」填入 Gemini 金鑰'); return; }
      if(!ft||ft.chars<200){ say('還沒擷取到全文'); return; }
      const btn=el('shGem'), err=el('shErr'); btn.disabled=true; const old=btn.textContent; btn.textContent='⏳ Gemini 正在閱讀全文…（約 30～90 秒）'; err.textContent='';
      try{
        const model=G(()=>lsGet('tr_gemini_model','gemini-2.5-flash'),'gemini-2.5-flash');
        const r=await fetch('https://generativelanguage.googleapis.com/v1beta/models/'+encodeURIComponent(model)+':generateContent?key='+encodeURIComponent(key),{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({contents:[{parts:[{text:buildPrompt(kind,{...ft,text:ft.text.slice(0,400000)})}]}],generationConfig:{temperature:0.3,responseMimeType:'application/json'}})});
        if(!r.ok) throw new Error('Gemini 回應 '+r.status+'（請確認金鑰與額度）');
        const j=await r.json();
        const out=(j&&j.candidates&&j.candidates[0]&&j.candidates[0].content&&j.candidates[0].content.parts||[]).map(p=>p.text||'').join('');
        const parsed=parseReply(out); if(!parsed) throw new Error('AI 回傳的格式無法解析，請再試一次或改用複製貼上');
        importSummaryObject(parsed,'ai'); modal.style.display='none'; say('AI 摘要已完成 ✨');
      }catch(e){ err.textContent='自動生成失敗：'+(e&&e.message||e); }
      finally{ btn.disabled=false; btn.textContent=old; }
    }
    window.generateSummaryAI=openHelper;          // 「✨ 用 AI 生成摘要」「↻ AI 重新生成」都改開小幫手
    window.openSummaryHelper=openHelper;
    window.__summaryHelper={buildPrompt,parseReply,collectFullText,guessKind,importSummaryObject,downloadSummary};

    /* ---- 摘要面板：調整空白狀態的文字、加上下載與複製按鈕 ---- */
    const origPanel=window.renderSummaryPanel;
    window.renderSummaryPanel=function(){
      const r=origPanel.apply(this,arguments);
      try{
        const box=el('summaryPanel'); if(!box) return r;
        const gen=el('sumGenBtn');
        if(gen){
          gen.textContent='✨ 用 AI 做摘要（不需金鑰）';
          const imp=el('sumImportBtn'); if(imp) imp.textContent='📂 匯入摘要檔（.json／.md）';
          const empty=box.querySelector('.sum-empty');
          if(empty){
            const hint=[...empty.children].find(x=>x.tagName==='DIV'&&!x.classList.contains('sum-actions'));
            if(hint){ hint.className='sum-hint'; hint.removeAttribute('style'); hint.textContent='小幫手會幫你把全文和提示詞準備好，貼給 Claude／ChatGPT／Gemini，再把回覆貼回來就完成。論文會整理成研究問題、方法、發現、限制、教學啟示與可引用的句子。'; }
          }
        }
        const del=el('sumDelBtn');
        if(del&&!el('sumDlBtn')){
          const dl=document.createElement('button'); dl.className='sum-chip'; dl.id='sumDlBtn'; dl.type='button'; dl.textContent='💾 下載'; dl.title='把摘要下載成檔案保存或分享（之後可再匯入）';
          dl.onclick=downloadSummary; del.insertAdjacentElement('beforebegin',dl);
          const rg=el('sumRegenBtn'); if(rg) rg.textContent='✨ 用 AI 重做';
        }
        box.querySelectorAll('.sum-copy[data-copy]').forEach(b=>{ b.onclick=e=>{ e.stopPropagation(); copyText(b.getAttribute('data-copy'),'已複製'); }; });
      }catch(e){}
      return r;
    };
  })();

  /* ---------- 26) 一鍵開啟資料夾：整個資料夾的書／論文一次匯入書庫，並放進同名的書庫資料夾 ----------
   * 電腦：選資料夾（含子資料夾）或把資料夾拖進視窗；iPhone／iPad 不能選資料夾，改成「一次選多個檔案」。
   * 只收 PDF／EPUB／DOCX／PPTX；已經在書庫的書不重複存。完成後書庫直接切到這個資料夾。 */
  (function(){
    if(typeof window.libPut!=='function'&&typeof libPut!=='function') return;
    const el=id=>document.getElementById(id);
    const OK=/\.(pdf|epub|docx|pptx)$/i;
    const isIOS=/iP(hone|ad|od)/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
    const say=m=>{ try{ toast(m); }catch(e){} };
    const mime={pdf:'application/pdf',epub:'application/epub+zip',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'};

    function textCover(name){
      const cv=document.createElement('canvas'); cv.width=200; cv.height=266; const ctx=cv.getContext('2d');
      ctx.fillStyle='#efe6d6'; ctx.fillRect(0,0,200,266); ctx.fillStyle='#d6a14a'; ctx.fillRect(0,0,200,8);
      ctx.fillStyle='#1a1300'; ctx.font='bold 13px Georgia,serif';
      const title=name.replace(/\.(pdf|docx|epub|pptx)$/i,''); const lines=[]; let line='';
      // 中文沒有空白，逐字換行；英文逐詞換行
      (title.match(/[A-Za-z0-9'’\-]+\s*|\s+|./g)||[]).forEach(w=>{ const t=line+w; if(ctx.measureText(t).width>168&&line){ lines.push(line.trim()); line=w.trimStart(); } else line=t; });
      if(line.trim()) lines.push(line.trim());
      lines.slice(0,7).forEach((l,i)=>ctx.fillText(l,16,100+i*18));
      ctx.fillStyle='#9c7a3a'; ctx.font='11px sans-serif';
      const ext=(name.match(/\.(\w+)$/)||[])[1]||''; ctx.fillText(ext.toLowerCase()==='pptx'?'PPTX 簡報':ext.toUpperCase(),16,246);
      return cv.toDataURL('image/jpeg',0.85);
    }
    async function pdfInfo(file){
      if(!window.pdfjsLib) return {pages:0,cover:textCover(file.name)};
      let doc=null;
      try{
        doc=await pdfjsLib.getDocument({data:await file.arrayBuffer()}).promise;
        const page=await doc.getPage(1); const v1=page.getViewport({scale:1}); const vp=page.getViewport({scale:200/v1.width});
        const cv=document.createElement('canvas'); cv.width=Math.floor(vp.width); cv.height=Math.floor(vp.height);
        await page.render({canvasContext:cv.getContext('2d',{alpha:false}),viewport:vp}).promise;
        return {pages:doc.numPages,cover:cv.toDataURL('image/jpeg',0.8)};
      }catch(e){ return {pages:0,cover:textCover(file.name)}; }
      finally{ try{ if(doc) doc.destroy(); }catch(e){} }
    }

    let busy=false;
    async function importFiles(items,folderName){
      // items: [{file, path}]
      if(busy){ say('上一批還在匯入中'); return; }
      const list=items.filter(x=>x.file&&OK.test(x.file.name)&&!/^\./.test(x.file.name)&&x.file.size>0);
      const skipped=items.length-list.length;
      if(!list.length){ say(items.length?'這個資料夾裡沒有 PDF、EPUB、Word 或 PowerPoint 檔案':'沒有選到檔案'); return; }
      list.sort((a,b)=>(a.path||a.file.name).localeCompare(b.path||b.file.name,'zh-Hant',{numeric:true}));
      folderName=String(folderName||'').replace(/\s+/g,' ').trim().slice(0,40);
      if(folderName){ const fl=shelfFolders(); if(!fl.includes(folderName)){ fl.push(folderName); setShelfFolders(fl); } }
      busy=true; let added=0, existed=0, failed=0;
      // 匯入的書排在「最近讀的那本」後面，首頁的「繼續閱讀」仍指向真正上次讀的書
      let base=Date.now(); try{ const all=await libAll()||[]; const mx=Math.max(0,...all.map(b=>b.lastOpened||0)); if(mx) base=mx-1; }catch(e){}
      try{
        for(let i=0;i<list.length;i++){
          const f=list[i].file;
          try{ showLoading('匯入資料夾「'+(folderName||'')+'」… '+(i+1)+' / '+list.length+'：'+f.name); }catch(e){}
          const id='pg_'+f.name+'_'+f.size;
          try{
            const old=await libGet(id).catch(()=>null);
            if(old){
              existed++;
              if(folderName&&!old.folder){ old.folder=folderName; await libPut(old); }
              continue;
            }
            const ext=f.name.split('.').pop().toLowerCase();
            const info=ext==='pdf'?await pdfInfo(f):{pages:0,cover:textCover(f.name)};
            let data=f; if(!data.type&&mime[ext]){ try{ data=new File([f],f.name,{type:mime[ext],lastModified:f.lastModified}); }catch(e){} }
            await libPut({id,name:f.name,size:f.size,pages:info.pages,cover:info.cover,scanned:false,ocrComplete:false,
              addedAt:Date.now(),lastOpened:base-i,data,folder:folderName||'',src:''});
            added++;
          }catch(e){ console.error(e); failed++; }
        }
      }finally{
        busy=false; try{ hideLoading(); }catch(e){}
      }
      try{ if(navigator.storage&&navigator.storage.persist) navigator.storage.persist().catch(()=>{}); }catch(e){}
      if(folderName) setShelfFolderCur(folderName);
      // 回到書庫畫面，直接看到這個資料夾
      try{ const empty=el('empty'); if(empty){ empty.style.display='flex'; } }catch(e){}
      try{ await renderShelf(); updateUsage(); syncElderUi(); }catch(e){}
      const bits=[]; if(added)bits.push('新增 '+added+' 本'); if(existed)bits.push(existed+' 本原本就在書庫'); if(failed)bits.push(failed+' 本失敗'); if(skipped)bits.push('略過 '+skipped+' 個非書籍檔案');
      say((folderName?'📁「'+folderName+'」：':'')+(bits.join('，')||'完成'));
    }
    window.importFilesToShelf=importFiles;

    /* ---- 選資料夾 ---- */
    let dirInput=null, multiInput=null;
    function mkInput(dir){
      const i=document.createElement('input'); i.type='file'; i.multiple=true;
      i.accept='.pdf,.epub,.docx,.pptx,application/pdf,application/epub+zip,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation';
      if(dir){ i.setAttribute('webkitdirectory',''); i.setAttribute('directory',''); i.removeAttribute('accept'); }
      i.style.cssText='position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';   // iOS 不接受隱藏的檔案輸入框
      document.body.appendChild(i); return i;
    }
    function pickFolder(){
      const canDir=!isIOS&&('webkitdirectory' in document.createElement('input'));
      if(canDir){
        if(!dirInput){
          dirInput=mkInput(true); dirInput.id='folderInput';
          dirInput.addEventListener('change',()=>{
            const files=[...(dirInput.files||[])]; dirInput.value='';
            if(!files.length) return;
            const top=((files[0].webkitRelativePath||'').split('/')[0])||'';
            importFiles(files.map(f=>({file:f,path:f.webkitRelativePath||f.name})),top);
          });
        }
        dirInput.click();
      }else{
        if(!multiInput){
          multiInput=mkInput(false); multiInput.id='multiFileInput';
          multiInput.addEventListener('change',()=>{
            const files=[...(multiInput.files||[])]; multiInput.value='';
            if(!files.length) return;
            const cur=(typeof shelfFolderForNewBook==='function')?shelfFolderForNewBook():'';
            let name=cur;
            if(!name&&files.length>1){
              const d=new Date(); name=(prompt('這 '+files.length+' 個檔案要放進哪個書庫資料夾？\n（留空＝不放資料夾）','新資料夾 '+(d.getMonth()+1)+'/'+d.getDate())||'').trim();
            }
            importFiles(files.map(f=>({file:f,path:f.name})),name);
          });
        }
        if(isIOS) say('iPhone／iPad 不能直接選資料夾：請在「檔案」裡按「選取」一次勾選多本');
        multiInput.click();
      }
    }
    window.pickFolderToShelf=pickFolder;

    /* ---- 把資料夾（或多個檔案）拖進視窗 ---- */
    function readAllEntries(dirEntry){
      return new Promise(res=>{
        const rd=dirEntry.createReader(), all=[];
        const next=()=>rd.readEntries(es=>{ if(!es.length) return res(all); all.push(...es); next(); },()=>res(all));
        next();
      });
    }
    async function walkEntry(entry,prefix,out){
      if(!entry) return;
      if(entry.isFile){ await new Promise(r=>entry.file(f=>{ out.push({file:f,path:prefix+f.name}); r(); },()=>r())); return; }
      if(entry.isDirectory){ const kids=await readAllEntries(entry); for(const k of kids) await walkEntry(k,prefix+entry.name+'/',out); }
    }
    window.addEventListener('drop',async e=>{
      const dt=e.dataTransfer; if(!dt) return;
      if([...(dt.types||[])].includes('text/x-shelf-book')) return;          // 書庫內部拖曳
      const entries=[...(dt.items||[])].filter(it=>it.kind==='file').map(it=>it.webkitGetAsEntry&&it.webkitGetAsEntry()).filter(Boolean);
      const hasDir=entries.some(en=>en.isDirectory);
      const files=[...(dt.files||[])].filter(f=>OK.test(f.name));
      if(!hasDir&&files.length<=1) return;                                   // 單一檔案：交給原本的開檔流程
      e.preventDefault(); e.stopImmediatePropagation();
      try{ const d=el('drop'); if(d) d.classList.remove('over'); }catch(_){}
      if(hasDir){
        const out=[]; for(const en of entries) await walkEntry(en,'',out);
        const dirs=entries.filter(en=>en.isDirectory);
        importFiles(out,dirs.length===1?dirs[0].name:((typeof shelfFolderForNewBook==='function')?shelfFolderForNewBook():''));
      }else{
        importFiles(files.map(f=>({file:f,path:f.name})),(typeof shelfFolderForNewBook==='function')?shelfFolderForNewBook():'');
      }
    },true);

    /* ---- 按鈕 ---- */
    function addButtons(){
      const ob2=el('openBtn2');
      if(ob2&&!el('folderBtn2')){
        const b=document.createElement('button'); b.className='btn'; b.id='folderBtn2'; b.type='button';
        b.title=isIOS?'一次匯入多個檔案到書庫':'選一個資料夾，裡面的書和論文一次全部匯入書庫（放進同名資料夾）';
        b.innerHTML='<span class="ico">🗂</span><span class="t">'+(isIOS?'匯入多本':'開啟資料夾')+'</span>'; b.onclick=pickFolder;
        ob2.insertAdjacentElement('beforebegin',b);
      }
      const ob3=el('openBtnFirstRun');
      if(ob3&&!el('folderBtnFirstRun')){
        const b=document.createElement('button'); b.className='btn open'; b.id='folderBtnFirstRun'; b.type='button'; b.style.marginLeft='10px';
        b.innerHTML='<span class="ico">🗂</span> '+(isIOS?'一次匯入多本':'開啟整個資料夾'); b.onclick=pickFolder;
        const after=el('urlBtnFirstRun')||ob3; after.insertAdjacentElement('afterend',b);
      }
    }
    function addTile(){
      const grid=el('mExtraGrid'); if(!grid||el('mFolderTile')) return;
      const t=document.createElement('button'); t.className='m-tile'; t.id='mFolderTile'; t.type='button';
      t.innerHTML='<span class="em">🗂</span>'+(isIOS?'一次匯入多本':'開啟資料夾');
      t.onclick=()=>{ const bg=el('mSheetBg'); if(bg) bg.click(); pickFolder(); };
      grid.appendChild(t);
    }
    function init(){
      addButtons();
      if(document.body.classList.contains('m-ui')){ const mb=el('mSheetBody'); if(mb) try{ new MutationObserver(()=>setTimeout(addTile,0)).observe(mb,{childList:true}); }catch(e){} }
    }
    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
  })();

  /* ---------- 27) Android／iPad 平板（7～11 吋）排版 ----------
   * 平板用觸控介面（body.m-ui），但螢幕比手機大很多：
   *  - 加上 body.m-tablet：選單面板置中、最寬 640px，不再整片拉滿
   *  - 沒有自己選過「單頁／雙頁」時自動調整：橫放看 EPUB／Word 用雙頁（像打開的書），直放用單頁；
   *    PDF 一律單頁（橫放雙頁會把論文縮得太小）。轉向時跟著換；手動選過就照你的選擇。 */
  (function(){
    if(!document.body.classList.contains('m-ui')) return;
    const minSide=Math.min(screen.width||innerWidth,screen.height||innerHeight);
    if(minSide<540) return;                                   // 手機
    document.body.classList.add('m-tablet');
    const st=document.createElement('style');
    st.textContent=
      'body.m-tablet .m-sheet{left:50%;right:auto;width:min(640px,100%);transform:translateX(-50%);border-radius:18px 18px 0 0}'+
      'body.m-tablet .m-topbar .m-title{font-size:15px}'+
      'body.m-tablet .shelf-grid{grid-template-columns:repeat(auto-fill,minmax(140px,1fr))}'+
      '@media (orientation:landscape) and (max-height:620px){body.m-tablet .m-sheet{max-height:86vh}}';
    document.head.appendChild(st);

    let auto=false; try{ auto=(localStorage.getItem('reader_view')||'')===''; }catch(e){}
    if(!auto) return;
    let mine=false;
    const origSet=window.setView;
    if(typeof origSet==='function') window.setView=function(){ if(!mine) auto=false; return origSet.apply(this,arguments); };
    const landscape=()=>innerWidth>innerHeight;
    // 簡報（.pptx）本身就是橫的，雙頁會縮太小，所以也用單頁
    const bookLike=name=>/\.(epub|docx)(_\d+)?$/i.test(String(name||''));
    function want(){ let k=''; try{ k=docType==='flow'?fileKey:''; }catch(e){} return landscape()&&bookLike(k)?'spread':'single'; }
    function apply(){
      if(!auto) return;
      let st; try{ st={loaded:docLoaded(),reading:reading,mode:viewMode,elder:elderMode}; }catch(e){ return; }
      if(!st.loaded||st.reading||st.elder||st.mode==='continuous') return;
      const w=want(); if(w===st.mode) return;
      // 不寫進 reader_view：這是自動調整，不是使用者的選擇
      try{
        viewMode=w;
        if(w==='spread'&&curPage%2===0&&curPage>1) curPage--;
        imgCache.clear();
        if(docType==='flow'&&flowRawBlocks.length) repaginateFlow(); else if(pdfDoc) paintBook(); else syncControls();
      }catch(e){}
    }
    const origOpen=window.openAnyFile;
    if(typeof origOpen==='function') window.openAnyFile=async function(file){
      // 開書前先決定好單頁／雙頁，避免先排一次版再重排（大本 EPUB 排版要好幾秒）
      try{ if(auto&&!elderMode&&viewMode!=='continuous') viewMode=landscape()&&bookLike(file&&file.name)?'spread':'single'; }catch(e){}
      const r=await origOpen.apply(this,arguments); try{ apply(); }catch(e){} return r; };
    let t=0, lastLand=landscape();
    window.addEventListener('resize',()=>{ clearTimeout(t); t=setTimeout(()=>{ const l=landscape(); if(l!==lastLand){ lastLand=l; apply(); } },450); });
    window.__tabletView={want,apply,isAuto:()=>auto};
  })();
})();
