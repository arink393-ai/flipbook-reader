# 翻頁閱讀器

版本：2026.10.07.1。`index.html`、`reader-core.js`、`reader-enhance.js` 是唯一維護來源；GitHub Pages 直接提供這三份檔案。

## 支援格式

PDF（含掃描書 OCR）、Word（.docx）、EPUB、PowerPoint（.pptx）。簡報每張投影片從新的一頁開始，標題（或首句）列入目錄並編號；文字依投影片上的位置由上而下、由左而右；支援項目符號層級、表格、SmartArt 文字、較大的圖片與講者備註（標為「講者備註」並一同朗讀）；隱藏投影片、頁碼與多數投影片重複的頁尾會略過。舊版 .ppt 需先另存為 .pptx 或 PDF。

## 用網址開啟（論文／文章）

按「🔗 網址」貼上 arXiv 網址或編號、DOI、ERIC 編號（EJ／ED）、PDF 連結或一般網頁。瀏覽器只能直接下載允許跨站讀取的檔案，所以依序嘗試：原始檔（arXiv 等，保留圖表）→ DOI 經 OpenAlex 找開放取用 PDF、PubMed Central 論文用 Europe PMC 全文 → 透過 Jina Reader（`r.jina.ai`）取「文字版」轉成 EPUB（不含圖表）。這些服務只會收到使用者貼的網址或 DOI。開啟後一樣存進書庫並記住原始網址，可勾選同時下載到裝置。需要登入或付費的論文抓不到全文。

## 整頁翻譯與書庫資料夾

「🌐 整頁翻譯」在側邊（手機為下方面板）逐段列出目前頁面（雙頁時兩頁）的原文與中文，翻頁自動跟著換；PDF 依行距分段，翻譯來源沿用朗讀設定。書庫可建立資料夾分類：書卡右上角「⋯」可放進資料夾、下載到裝置、打開原始網址或移除；電腦上可把書卡拖到資料夾上。選著某個資料夾時新開的書會直接放進去；刪除資料夾不會刪書。

## 論文版面區塊（分欄）

PDF 朗讀與整頁翻譯會先用 `layoutBlocks()`（index.html）分析版面：同一高度的文字若在好幾行的同一位置都有大空隙，就當成欄間空隙切開；上下相鄰、左右重疊、字級相近的行接成區塊；區塊用 XY-cut 排閱讀順序（能左右切就先左右切，標題列與下方兩欄會合併後再切）。句子不跨區塊，所以並排的 Keywords 與 Abstract、雙欄論文的左右欄不會再被串成同一句。單一行裡的「1.」「a」等短標號不會被切開。

## 平板（Android 7～11 吋、iPad）

觸控裝置都用簡潔的觸控介面；螢幕短邊 ≥ 540px 時另加 `body.m-tablet`：選單置中（最寬 640px）、書庫卡片較大、書庫標題列的按鈕放不下時換到下一行。沒手動選過單頁／雙頁時：橫放看 EPUB／Word 自動雙頁（雙頁時頁面一律直式），直放單頁；PDF 與簡報維持單頁（橫放時符合寬度、上下捲動）。轉向時自動切換，手動選過就以使用者的選擇為準。整頁翻譯在平板直放時改為下方面板。`tests/ui-audit.cjs` 也檢查 7 吋直放與 10.5 吋橫放。

## 一鍵開啟資料夾

書庫「🗂 開啟資料夾」（首頁、手機 ☰ 選單也有）：選一個資料夾（含子資料夾）或直接把資料夾拖進視窗，裡面的 PDF／EPUB／DOCX／PPTX 一次存進書庫，並放進同名的書庫資料夾；其他檔案略過，已在書庫的書不重複存。iPhone／iPad 不能選資料夾，改為一次多選檔案。

## 摘要小幫手（論文／書籍）

目錄抽屜「📄 摘要」→「✨ 用 AI 做摘要」：自動擷取全文（PDF 加上「[第 N 頁]」標記），連同提示詞一鍵複製或下載成 .txt，貼給 Claude／ChatGPT／Gemini，再把回覆貼回來即匯入（不需金鑰；回覆可含 ``` 圍欄、前後說明文字或結尾逗號）。有 Gemini 金鑰時可在小幫手內一鍵自動完成。論文格式欄位：`type:"paper"`、`one_sentence`、`citation_apa`、`background`、`research_questions`、`method{}`、`key_findings`、`limitations`、`implications`、`key_terms`、`quotable[{quote,page,why}]`、`sections[{title,title_zh,page,key_points}]`；書籍沿用 `central_thesis`、`core_concepts`、`chapters`（可加 `page`）。摘要可「💾 下載」成 .json，匯回後內容相同。

## 本機單檔

`npm run build:standalone -- /absolute/path/閱讀器.html` 會把兩個本機 JS 內嵌成單一 HTML。第一次覆寫會保留 `.backup-before-2026.10.07` 備份。不要再分別修改網站與輸出檔。書庫/筆記仍在原瀏覽器的 IndexedDB/localStorage，並不隨 HTML 檔案跨裝置同步。

## 驗證

- `npm test`：語言分段、聲音排序、快取去重/釋放、文字錨點、MP3 完整音框裁切、Worker 額度及失敗流程。
- `node tests/browser-smoke.cjs`：需 Playwright、Chrome、JSZip；可用 `NODE_PATH` 指向已安裝套件。測試使用自製 EPUB 與模擬系統語音，不會把使用者書籍送至雲端。
- `node tests/ui-audit.cjs [真實書檔...]`：全面介面檢查（同 Playwright 需求）。在桌面 1440、筆電 1180、手機 390 三種尺寸下開啟每個檔案（另自動產生一本 EPUB），檢查執行錯誤、按鈕文字溢出、控制項跑出畫面、浮動元件蓋住頁面、翻頁速度、目錄、搜尋與朗讀標示；截圖與 report.json 輸出到 `test-results/audit/`（不進版控，書檔只在本機使用）。
- 瀏覽器測試不能取代手機實際鎖屏測試，亦不代表所有系統語音都具相同音質。

## 語音

「自動自然選聲」從裝置提供的聲音中選擇中英文，優先增強/自然聲音。手動指定聲音只影響同語言。手機自然語音由既有 Cloudflare Worker 代理 Google；正文中英夾雜與背景音軌皆分語言合成。

暫停/續播控制實際播放器；不使用定時 pause/resume。內建語音中斷或無回應會停止並提示，不當作完成而跳句。網路失敗時，本次前景朗讀改用內建，重新播放再嘗試雲端。內建語音無法保證背景持續播放。

音訊快取最多 12 筆，相同請求共用 Promise；切換設定使舊回應失效，播放中的 URL 等釋放後才回收。

## 部署 Worker

`wrangler deploy --config worker/wrangler.jsonc`。沿用 `reader-mobile-tts` 與 `DailyQuota`，不重建或輸出現有 `GOOGLE_TTS_API_KEY` Secret。預設每日全站上限仍為 100,000 字（UTC 重置），不是每位使用者 100,000 字。

Worker 只退款「未送到 Google」的文字，超時/部分失敗保守計入用量。這不是帳單保證：端點仍公開、不同聲音單價不同，Google Cloud 預算警示仍需保留。勿在前端加入 API key。

背景音軌以 MP3 音框的實際時長限制上限，最多指定分鐘數（若剩餘書籍較短會提早結束）。暫存 3 小時，支援 Range；Cache API 只在所在地資料中心有效，切換網路遇到音訊過期須重新準備。

## 筆記相容性

EPUB/Word 新劃記保存原文位置及選取文字，重新分頁不再依賴舊頁碼。既有劃記首次重排前按目前版面轉換，舊資料保留在 `_legacy_backup`，已在更早版本錯位的舊標記不能自動推知正確原文。掃描 PDF 原頁與 OCR 重排筆記分開保存，避免相互誤套。

## 技術依據

- [Google AudioConfig](https://docs.cloud.google.com/text-to-speech/docs/reference/rest/v1/AudioConfig)：MP3、語速與取樣率設定。
- [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)：音訊快取與 Range 支援，快取不是永久儲存。
