const {chromium}=require('playwright'),JSZip=require('jszip'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {pathToFileURL}=require('node:url');
(async()=>{
  const root=path.resolve(__dirname,'..');fs.mkdirSync(path.join(root,'test-results'),{recursive:true});
  const browser=await chromium.launch({headless:true,channel:'chrome'});
  try{
    const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:1});
    const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{
      try{localStorage.setItem('reader_coach_v1','1');}catch(e){}   // skip the one-time gesture guide (it intercepts taps)
      const voices=[{name:'Samantha enhanced',lang:'en-US',voiceURI:'en'},{name:'Meijia',lang:'zh-TW',voiceURI:'zh'}];
      window.__speechCalls=[];window.__resumeCount=0;
      const synth=new EventTarget();synth.getVoices=()=>voices;synth.speaking=false;synth.paused=false;
      synth.speak=u=>{window.__utterance=u;synth.speaking=true;window.__speechCalls.push({text:u.text,lang:u.lang,voice:u.voice?.name});setTimeout(()=>u.onstart?.(),0);};
      synth.pause=()=>{synth.paused=true;};synth.resume=()=>{synth.paused=false;window.__resumeCount++;};
      synth.cancel=()=>{synth.speaking=false;};
      window.__finishSpeech=()=>{synth.speaking=false;window.__utterance?.onend?.();};
      Object.defineProperty(window,'speechSynthesis',{value:synth});
      window.SpeechSynthesisUtterance=class{constructor(text){this.text=text;}};
    });
    await page.goto(pathToFileURL(process.argv[2]||path.join(root,'index.html')).href);await page.waitForFunction(()=>typeof ReaderCore!=='undefined'&&document.getElementById('s2tToggle'));
    assert.equal(await page.locator('#bgReadToggle').isVisible(),false);assert.deepEqual(errors,[]);console.log('PASS initial mobile page, no runtime errors');
    const zip=new JSZip();zip.file('mimetype','application/epub+zip');
    zip.file('META-INF/container.xml','<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>');
    zip.file('book.opf','<package><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>');
    const paras=Array.from({length:40},(_,i)=>'<p>第 '+i+' 段。這是測試閱讀器的原創內容，調整字級後仍應保留劃記。Hello world, this is a bilingual reader. Reading should pause when requested and resume without skipping any text. 今天我們一起閱讀，再慢慢休息。</p>').join('');
    zip.file('chapter.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>閱讀測試書</h1>'+paras+'</body></html>');
    await page.locator('#fileInput').setInputFiles({name:'reader-test.epub',mimeType:'application/epub+zip',buffer:await zip.generateAsync({type:'nodebuffer'})});
    await page.waitForFunction(()=>document.body.classList.contains('has-doc')&&document.getElementById('loading').style.display==='none');
    assert.deepEqual(errors,[]);console.log('PASS EPUB import through file input');
    const before=await page.evaluate(async()=>{
      viewMode='single';setFlowFontScale(1);await repaginateFlow();curPage=4;await paintBook();
      const sp=book.querySelector('.textLayer span'),range=document.createRange();range.selectNodeContents(sp);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);
      annotateSelection('h','yellow');toggleBookmark();
      const a=Object.values(annotations).flat()[0];return {id:a.id,quote:a.quote,anchor:a.anchor,bookmark:flowBookmarkAnchors[0],pages:totalPages};
    });
    assert.ok(before.anchor&&before.quote);
    const after=await page.evaluate(async before=>{
      setFlowFontScale(2);await repaginateFlow();
      const a=Object.values(annotations).flat().find(a=>a.id===before.id);
      let marked='';for(let p=1;p<=totalPages;p++){const leaf=renderFlowLeaf(p,'single');marked+=[...leaf.querySelectorAll('mark.anno-fragment')].filter(m=>m.dataset.annoId===a.id).map(m=>m.textContent).join('');}
      curPage=flowPageForOffset(a.anchor.start);await paintBook();
      return {anchor:a.anchor,quote:a.quote,marked,bookmark:flowBookmarkAnchors[0],bookmarkPage:[...bookmarks][0],expectedPage:flowPageForOffset(before.bookmark),pages:totalPages};
    },before);
    console.log('Reflow evidence',JSON.stringify({before,after}));
    assert.deepEqual(after.anchor,before.anchor);assert.equal(after.quote,before.quote);assert.equal(after.marked.replace(/\s/g,''),before.quote.replace(/\s/g,''));assert.equal(after.bookmark,before.bookmark);assert.equal(after.bookmarkPage,after.expectedPage);assert.ok(after.pages>before.pages);
    console.log('PASS highlight and bookmark survive font reflow');
    await page.screenshot({path:path.join(root,'test-results/mobile-reading.png')});
    await page.evaluate(()=>{speakSelection('你好 Hello，中文 Good night.');});
    for(let n=1;n<=4;n++){await page.waitForFunction(n=>window.__speechCalls.length>=n,n);await page.evaluate(()=>window.__finishSpeech());}
    await page.waitForFunction(()=>!reading);
    const langs=await page.evaluate(()=>__speechCalls.map(x=>x.lang));assert.deepEqual(langs,['zh-TW','en-US','zh-TW','en-US']);console.log('PASS mixed-language selection switches all four runs');
    await page.evaluate(()=>{speakSelection('Pause this sentence.');});await page.waitForFunction(()=>reading&&activeSpeechTask);
    await page.evaluate(()=>pauseReading());const resumed=await page.evaluate(()=>__resumeCount);
    await page.waitForTimeout(11000);assert.equal(await page.evaluate(()=>paused),true);assert.equal(await page.evaluate(()=>__resumeCount),resumed);
    await page.evaluate(()=>{resumeReading();__finishSpeech();});await page.waitForFunction(()=>!reading);console.log('PASS pause remains paused beyond the previous 10-second keepalive');
    await page.evaluate(()=>{startReading();});await page.waitForFunction(()=>!!activeSpeechTask);
    const failedIndex=await page.evaluate(()=>sIdx);await page.evaluate(()=>__utterance.onerror({error:'synthesis-failed'}));await page.waitForFunction(()=>!reading);
    assert.equal(await page.evaluate(()=>sIdx),failedIndex);console.log('PASS system voice error stops instead of skipping the sentence');
    let requests=0;await page.route('https://reader-test.invalid/**',route=>{requests++;return route.fulfill({status:503,contentType:'application/json',body:'{"error":"offline test"}'});});
    await page.evaluate(()=>{engine='mobile';lsSet('tts_mobile_worker','https://reader-test.invalid');startReading();});
    await page.waitForFunction(()=>mobileFallbackActive&&!!activeSpeechTask);assert.equal(await page.evaluate(()=>engine),'mobile');
    await page.waitForTimeout(300);const requestCount=requests;
    await page.evaluate(()=>__finishSpeech());await page.waitForTimeout(400);assert.equal(requests,requestCount);
    await page.evaluate(()=>{stopReading();engine='builtin';lsSet('tts_mobile_worker',MOBILE_TTS_WORKER_DEFAULT);});console.log('PASS cloud outage uses bilingual builtin fallback without repeated failing requests');
    assert.equal(await page.evaluate(()=>{
      engine='builtin';reading=true;backgroundSleep=true;paused=false;let didPause=false,didPlay=false;
      curAudio={pause(){didPause=true;},play(){didPlay=true;return Promise.resolve();}};
      pauseReading();resumeReading();const ok=didPause&&didPlay;curAudio=null;backgroundSleep=false;stopReading();return ok;
    }),true);console.log('PASS background audio control is independent of selected engine');
    await page.evaluate(()=>{setElderMode(true);$('shelfBtn').click();});
    await page.waitForFunction(()=>document.getElementById('continueMeta').textContent.includes('共 '+totalPages+' 頁'));
    assert.equal(await page.locator('#bgReadToggle').isVisible(),false);assert.equal(await page.locator('#s2tToggle').isVisible(),false);assert.equal(await page.locator('#elderControls').isVisible(),false);
    await page.screenshot({path:path.join(root,'test-results/mobile-home.png')});assert.deepEqual(errors,[]);console.log('PASS home has no reader-control overlap; no runtime errors');
    // 網址開啟：辨識各種輸入、Markdown 文字版轉段落、轉出的 EPUB 能被閱讀器打開（不連網）
    const parsed=await page.evaluate(()=>['https://arxiv.org/abs/1706.03762v7','arXiv:2101.00001','10.3390/educsci13010021','https://doi.org/10.1000/xyz123.','EJ1172284','https://eric.ed.gov/?id=ED600000','example.com/paper.pdf','hello world']
      .map(s=>{const r=__urlImport.parseInput(s);return r?r.kind+':'+(r.id||r.doi||r.url):'null';}));
    assert.deepEqual(parsed,['arxiv:1706.03762v7','arxiv:2101.00001','doi:10.3390/educsci13010021','doi:10.1000/xyz123','eric:EJ1172284','eric:ED600000','url:https://example.com/paper.pdf','null']);
    const md=await page.evaluate(()=>__urlImport.mdToBlocks('# Title\n\n*   [Home](https://x)\n\n2.1. Method details\n\nSome **bold** text with a [link](https://y).\n\n> 19\n\n- item one').map(b=>b.t+':'+b.x));
    assert.deepEqual(md,['h1:Title','h3:2.1. Method details','p:Some bold text with a link.','li:item one']);
    const epubPages=await page.evaluate(async()=>{const buf=await __urlImport.buildEpub('URL smoke test',['來源：test'],[{t:'h2',x:'Introduction'},{t:'p',x:'Hello world. '.repeat(40)},{t:'li',x:'one'}]);
      await openAnyFile(new File([buf],'URL smoke test.epub',{type:'application/epub+zip'}));return {pages:totalPages,type:docType,toc:flowToc.length};});
    assert.equal(epubPages.type,'flow');assert.ok(epubPages.pages>=1);console.log('PASS URL import parsing and generated EPUB opens');
    // 書庫資料夾：建立、放進、篩選、刪除資料夾不刪書
    const folders=await page.evaluate(async()=>{for(let i=0;i<50&&!(await libAll()).some(b=>b.name==='URL smoke test.epub');i++)await new Promise(r=>setTimeout(r,100));setElderMode(false);setShelfFolders(['論文']);const all=await libAll();await moveBookToFolder(all[0].id,'論文');setShelfFolderCur('論文');await renderShelf();
      const inFolder=document.querySelectorAll('#shelfGrid .bookcard').length,chips=[...document.querySelectorAll('#folderBar .fchip')].map(c=>c.textContent.replace(/\s+/g,' ').trim());
      setShelfFolders([]);setShelfFolderCur('');const r=await libGet(all[0].id);r.folder='';await libPut(r);await renderShelf();
      return {inFolder,chips,total:all.length,after:document.querySelectorAll('#shelfGrid .bookcard').length};});
    assert.equal(folders.inFolder,1);assert.ok(folders.chips.some(c=>c.startsWith('📁 論文 1')));assert.equal(folders.after,folders.total);
    assert.deepEqual(errors,[]);console.log('PASS shelf folders filter books and keep them when the folder is removed');
    // 摘要小幫手：容錯解析 AI 回覆（圍欄、前後文字、結尾逗號）、論文格式顯示、下載後可原樣匯回
    const paper=await page.evaluate(()=>{
      const reply='以下是摘要\n```json\n{"type":"paper","title":"Test Paper","authors":["A. B."],"year":"2024","one_sentence":"一句話","research_questions":["RQ1"],"method":{"participants":"30 位學生"},"key_findings":["發現一",],"quotable":[{"quote":"Exact words.","page":2}],"sections":[{"title":"Method","title_zh":"方法","key_points":["重點"]}],}\n```\n謝謝';
      const j=__summaryHelper.parseReply(reply);__summaryHelper.importSummaryObject(j,'test');
      const html=document.getElementById('summaryPanel').innerText;const saved=JSON.parse(JSON.stringify(curSummary));
      curSummary=normalizeSummary(saved);renderSummaryPanel();const again=document.getElementById('summaryPanel').innerText;
      const prompt=__summaryHelper.buildPrompt('paper',{text:'[第 1 頁]\nHello',isPdf:true});
      return {type:saved.type,hasRQ:html.includes('研究問題')&&html.includes('RQ1'),hasQuote:html.includes('Exact words.'),chips:document.querySelectorAll('#summaryPanel .sum-chip[data-chap]').length,same:html===again,prompt:prompt.includes('"quotable"')&&prompt.endsWith('Hello'),gen:typeof generateSummaryAI==='function'&&generateSummaryAI===openSummaryHelper};});
    assert.deepEqual(paper,{type:'paper',hasRQ:true,hasQuote:true,chips:2,same:true,prompt:true,gen:true});
    await page.evaluate(()=>{lsRemove(summaryKey());curSummary=null;});
    assert.deepEqual(errors,[]);console.log('PASS summary helper parses AI replies and renders paper summaries');
    // 一鍵開啟資料夾：只收書籍檔、放進同名資料夾、重複匯入不重複存、刪除資料夾後書還在
    const batch=await page.evaluate(async()=>{
      const mk=(n,b)=>({file:new File([b],n),path:'課程講義/'+n});
      const items=[mk('x1.pdf',new Uint8Array([37,80,68,70])),mk('x2.epub',new Uint8Array([80,75,3,4])),mk('notes.txt','hi'),mk('.hidden.pdf',new Uint8Array([1]))];
      const before=(await libAll()).length;await importFilesToShelf(items,'課程講義');
      const mid=(await libAll()).length;await importFilesToShelf(items,'課程講義');const again=(await libAll()).length;
      const inFolder=(await libAll()).filter(b=>b.folder==='課程講義').length,cur=shelfFolderCur;
      for(const b of await libAll())if(b.folder==='課程講義')await libDel(b.id);setShelfFolders(shelfFolders().filter(f=>f!=='課程講義'));setShelfFolderCur('');await renderShelf();
      return {added:mid-before,again:again-mid,inFolder,cur,btn:!!document.getElementById('folderBtn2')};});
    assert.deepEqual(batch,{added:2,again:0,inFolder:2,cur:'課程講義',btn:true});
    assert.deepEqual(errors,[]);console.log('PASS folder import adds books into a same-named shelf folder');
    // 版面區塊：左右兩欄同高度的行不能混在一起；單欄文字裡偶爾的大字距不能被當成分欄
    const lay=await page.evaluate(()=>{
      const it=(left,top,t,w)=>({left,top,width:w||180,fs:12,t});
      const two=[it(0,0,'Keywords:',60),it(260,0,'Abstract text line one'),it(0,16,'Multimodal communication'),it(260,16,'line two of abstract'),it(0,32,'Audio-slide presentation'),it(260,32,'line three of abstract'),it(260,48,'line four')];
      const order=layoutBlocks(two).map(b=>b.lines.map(l=>l.items.map(x=>x.t).join(' ')).join(' / '));
      const one=[it(0,0,'A single column line',150),it(175,0,'continues here',150),it(0,16,'next line of the same paragraph',330),it(0,32,'third line',330)];
      return {order,single:layoutBlocks(one).length};});
    assert.deepEqual(lay.order,['Keywords: / Multimodal communication / Audio-slide presentation','Abstract text line one / line two of abstract / line three of abstract / line four']);
    assert.equal(lay.single,1);
    assert.deepEqual(errors,[]);console.log('PASS layout blocks keep side-by-side columns apart');
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
