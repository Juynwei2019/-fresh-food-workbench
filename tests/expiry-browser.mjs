// Run with a local HTTP server and a dedicated Chromium debugging profile.
const browser = process.env.CHROME_DEBUG_URL || 'http://127.0.0.1:9337';
const url = process.env.WORKBENCH_TEST_URL || 'http://127.0.0.1:8179/fresh-food-workbench.html';
const tab = await fetch(browser+'/json/new?about:blank',{method:'PUT'}).then(r=>r.json());
const ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
let id=0;
const pending=new Map();
ws.onmessage=event=>{
 const message=JSON.parse(event.data);
 const resolve=pending.get(message.id);
 if(resolve) {pending.delete(message.id);resolve(message);}
};
function cdp(method,params={}) {
 return new Promise(resolve=>{
  const key=++id;
  pending.set(key,resolve);
  ws.send(JSON.stringify({id:key,method,params}));
 });
}
async function scenario() {
 const checks=[];
 const check=(ok,name)=>{if(!ok)throw Error(name);checks.push(name);};
 const click=selector=>document.querySelector(selector).click();
 const nav=page=>click('nav [data-go="'+page+'"]');
 const set=(form,name,value)=>{
  const element=$(form).elements[name];
  element.value=value;
  element.dispatchEvent(new Event(element.tagName==='SELECT'||['date','datetime-local'].includes(element.type)?'change':'input',{bubbles:true}));
  if(element.tagName==='SELECT') element.dispatchEvent(new Event('input',{bubbles:true}));
 };
 const wait=()=>new Promise(resolve=>setTimeout(resolve,60));
 const submit=async form=>{$(form).requestSubmit();await wait();};
 const before=localStorage.getItem(KEY);
 if(localStorage.getItem(ACCOUNT_KEY)!==null) throw Error('請使用獨立的空白測試設定檔。');
 const login=async password=>{
  set('loginForm','username','測試員');
  set('loginForm','password',password);
  if($('loginForm').elements.repeat) set('loginForm','repeat',password);
  await submit('loginForm');
  for(let i=0;busy&&i<100;i++) await wait();
 };
 try {
  render();
  check($('workbench').hidden&&$('loginForm').elements.repeat,'首次使用建立帳號');
  click('#login [data-mode]');
  check($('mainNav').textContent.includes('作業首頁')&&demonstration,'登入前可開啟完整範例');
  click('[data-mode]');
  check($('workbench').hidden&&!signedInUser&&before===localStorage.getItem(KEY),'訪客離開範例後返回登入');
  await login('test-login-123');
  check(!$('workbench').hidden&&!localStorage.getItem(ACCOUNT_KEY).includes('test-login-123'),'建立帳號並登入，密碼未以明文儲存');
  click('[data-logout]');
  await login('wrong-password');
  check($('workbench').hidden&&$('loginError').textContent.includes('錯誤'),'登出後錯誤密碼遭拒絕');
  check(document.documentElement.scrollWidth===document.documentElement.clientWidth,'登入介面無水平溢出');
  await login('test-login-123');
  check(!demonstration&&signedInUser==='測試員'&&before===localStorage.getItem(KEY),'正確帳密進入一般模式並保留原資料');
 } finally {
  localStorage.removeItem(ACCOUNT_KEY);
 }
 // Use a private normal-mode fixture and advance the clock without waiting a production minute.
 const realNow=Date.now;
 try {
  let now=Date.parse('2026-12-09T01:00:00Z');
  Date.now=()=>now;
  localStorage.setItem(KEY,JSON.stringify(seed(now)));
  nav('items');click('[data-item="FG-001"]');
  set('itemForm','minutes','1');await submit('itemForm');
  nav('plan');
  check($('workForm').elements.minutes.value==='1','帶入品項標準加工時間');
  set('planForm','qty','3');
  await submit('workForm');
  check($('workPreview').textContent.includes('預留批次')&&document.documentElement.scrollWidth===document.documentElement.clientWidth,'排程預覽完整且無水平溢出');
  click('[data-reserve-work]');await wait();
  const workId=data.schedules[0].id;
  const workAction=async action=>{click('[data-work-action="'+action+'"]');await wait();};
  check($('page').textContent.includes(workId)&&readNormal().schedules.length===1,'排程已預留並保存');
  nav('plan');click('[data-work-tab="plan"]');
  check($('planResult').textContent.includes('還缺'),'其他試算排除預留量');
  nav('board');click('[data-work-tab="list"]');
  await workAction('開工');
  const picked=data.schedules[0].picks[0].key;
  const balance=()=>data.lots.find(l=>l.key===picked).lines.A;
  const after=balance();
  check(data.schedules[0].state==='running'&&document.querySelector('progress'),'看板進入排程、開工扣料及倒數');
  now+=30000;await workAction('暫停');
  now+=60000;tickWork();
  check(document.querySelector('progress').value===50,'暫停時凍結加工進度');
  await workAction('恢復');
  now+=30000;
  nav('home');nav('plan');click('[data-work-tab="list"]');
  check($('page').textContent.includes('待確認完工')&&document.documentElement.scrollWidth===document.documentElement.clientWidth,'重讀已保存排程仍需確認，手機無水平溢出');
  await workAction('確認完工');
  check(page==='jobs'&&data.jobs.at(-1).order===workId&&after===balance()&&$('page').textContent.includes('製造排程與加工歷程'),'確認工單只入庫一次且保留加工歷程');
  click('#message [data-trace]');
  check($('traceSelected').textContent.includes(workId),'批號追溯可見原排程工單');
  nav('plan');set('planForm','code','SF-RICE');set('planForm','qty','1000');
  await submit('workForm');click('[data-reserve-work]');await wait();
  const cancel=document.querySelector('.cancel-work');
  cancel.elements.reason.value='改單';cancel.requestSubmit();await wait();
  check(data.schedules.at(-1).state==='cancelled'&&reservations(data,'A').size===0,'取消半成品工單解除預留');
 } finally {
  Date.now=realNow;
  if(before===null) localStorage.removeItem(KEY);else localStorage.setItem(KEY,before);
  sync();
 }
 click('[data-mode]');
 nav('jobs');
 const jobRows=()=>document.querySelectorAll('#jobResults > details');
 const jobFilter=(name,value)=>set('jobFilters',name,value);
 const batchB=data.jobs.find(j=>j.batch==='DEMO-FG-002');
 const jobDay=taiDate(batchB.time);
 check(jobRows().length===data.jobs.length&&document.documentElement.scrollWidth===document.documentElement.clientWidth,'完工紀錄預設完整顯示且無水平溢出');
 jobFilter('type','半成品');
 check(jobRows().length===data.jobs.filter(j=>item(data,j.code).type==='半成品').length,'完工紀錄可單查半成品');
 jobFilter('type','成品');
 jobFilter('query','demo-fg-00');
 jobFilter('ready','yes');
 check(jobRows().length===1&&jobRows()[0].textContent.includes(batchB.batch),'批號片段忽略大小寫，可排除已出清成品');
 jobFilter('query',batchB.order);
 jobFilter('line','B');
 jobFilter('from',jobDay);
 jobFilter('to',jobDay);
 check(jobRows().length===1&&jobRows()[0].textContent.includes(batchB.batch),'工單、產線、完工日期含首尾日可合併篩選');
 jobFilter('line','A');
 check(!jobRows().length&&$('jobResults').textContent.includes('沒有符合'),'查無符合完工紀錄時提示');
 jobFilter('to',shiftDate(jobDay,-1));
 check($('jobResults').textContent.includes('不能晚於')&&$('jobFilters').elements.query.value===batchB.order,'日期反向提示並保留輸入');
 click('[data-clear-jobs]');
 check(jobRows().length===data.jobs.length&&!$('jobFilters').elements.query.value,'清除篩選還原所有紀錄');
 jobFilter('query',batchB.batch);
 click('#jobResults summary');
 click('#jobResults [data-ship]');
 check(shipBatch===batchB.batch&&page==='ship','篩選後展開明細並帶入正確批次出貨');
 nav('home');
 click('[data-demo-work]');
 check($('workForm').elements.minutes.value==='1'&&$('planForm').elements.qty.value==='3','首頁可帶入一分鐘排程演練');
 await submit('workForm');
 check(!!document.querySelector('[data-reserve-work]'),'排程演練有足夠原料可預留');
 nav('home');
 click('[data-demo-plan]');
 check($('planForm').elements.code.value==='FG-001'&&$('planForm').elements.qty.value==='100','範例首頁可直接開始 100 盒試算');
 nav('home');
 click('#page [data-batch="DEMO-RM-HIST-CHICKEN"]');
 check($('traceSelected').textContent.includes('夜間收貨')&&$('traceSelected').textContent.includes('延遲到貨'),'完整範例可追查跨夜收貨及延遲結果');
 nav('home');
 click('#page [data-board-delivery="待送達"]');
 check($('deliveryRows').textContent.includes('站前夜配')&&$('deliveryRows').textContent.includes('待送達'),'完整範例可查看待確認的站前夜配');
 nav('home');
 click('#page [data-batch="DEMO-FG-003"]');
 check($('traceSelected').textContent.includes('延遲送達')&&$('traceSelected').textContent.includes('站前門市')&&$('traceSelected').textContent.includes('站前夜配'),'範例首頁可查歷史延遲送達與約定時段');
 nav('home');
 click('#page [data-batch="DEMO-PK-002"]');
 check($('traceSelected').textContent.includes('C 線 20 組')&&$('traceSelected').textContent.includes('包材庫帳面量 100 組'),'範例包材分列倉庫與 C 線');
 nav('home');
 click('#page [data-go="quality"]');
 check($('qualityRows')&&document.querySelector('nav [data-go="quality"]').hasAttribute('aria-current')&&
  !document.querySelector('nav [data-go="stock"],nav [data-go="rawStock"]'),'首頁及導覽共用單一庫存管理入口');
 const warehouseRows=() => [...$('qualityRows').querySelectorAll('tbody tr')];
 const filters=name=>document.querySelector('[data-warehouse-filter][name="'+name+'"]');
 const filter=(name,value)=>{
  const control=filters(name);control.value=value;control.dispatchEvent(new Event('change',{bubbles:true}));
 };
 const rawLookup=batch=>{
  const query=$('qualityQuery');
  query.value=batch;query.dispatchEvent(new Event('input',{bubbles:true}));
  return warehouseRows();
 };
 const expiredRaw=rawLookup('demo-rm-expired');
 check(expiredRaw.length===1&&expiredRaw[0].cells[5].textContent==='200 g'&&expiredRaw[0].cells[6].textContent==='0 g',
  '庫存管理可按批號搜尋，過期原料帳面 200 g、可用 0 g');
 click('#qualityRows [data-trace]');
 check($('traceForm').elements.batch.value==='DEMO-RM-EXPIRED','庫存管理可直接查批號');
 nav('receive');
 check(!$('qualityRows')&&$('receiptsLookup'),'收貨頁保留登錄與收貨紀錄');
 click('#page [data-inventory-preset="materials"]');
 check(filters('location').value==='materials'&&warehouseRows().every(row=>['原料庫','包材庫'].includes(row.cells[2].textContent)),
  '收貨捷徑預選原料庫與包材庫');
 nav('receive');
 set('receiveForm','code','PK-001');set('receiveForm','supplier',masterByName(data.suppliers,'日和食品').id);
 set('receiveForm','batch','UI-PK-001');set('receiveForm','expiry',taiDate());set('receiveForm','qty','25');
 await submit('receiveForm');
 check($('message').textContent.includes('RCV-')&&$('receiptsLookup').textContent.includes('UI-PK-001'),'同一收貨頁可登錄包材並顯示收貨單');
 nav('quality');
 const packageRow=[...$('qualityRows').querySelectorAll('tbody tr')].find(row=>row.cells[0].textContent.includes('UI-PK-001'));
 check(packageRow?.cells[2].textContent==='包材庫'&&packageRow.cells[5].textContent==='25 組','包材庫顯示 25 組帳面量');
 packageRow.querySelector('[data-trace]').click();
 check($('page').textContent.includes('包材庫帳面量')&&$('page').textContent.includes('RCV-'),'包材批次可回查收貨單');
 nav('quality');
 const stockedPackage=rawLookup('ui-pk-001');
 check(stockedPackage.length===1&&stockedPackage[0].textContent.includes('包材庫')&&stockedPackage[0].cells[6].textContent==='25 組','庫存管理可查包材及可用量');
 nav('issue');
 set('issueForm','code','PK-001');set('issueForm','line','B');
 const packagingBatch=[...$('issueForm').elements.key.options].find(option=>option.textContent.includes('UI-PK-001'));
 check(packagingBatch,'領料入線可選包材批次');
 set('issueForm','key',packagingBatch.value);set('issueForm','qty','26');await submit('issueForm');
 check($('message').textContent.includes('包材庫餘量不足')&&$('issueForm').elements.qty.value==='26','包材超領被擋下，保留數量');
 set('issueForm','qty','7');await submit('issueForm');
 check($('message').textContent.includes('ISS-')&&$('issuesLookup').textContent.includes('UI-PK-001'),'包材領入 B 線並產生領料紀錄');
 nav('quality');
 const splitPackage=rawLookup('ui-pk-001');
 const balanceAt=location=>splitPackage.find(row=>row.cells[2].textContent===location)?.cells[5].textContent;
 check(balanceAt('包材庫')==='18 組','包材庫從 25 組正確扣至 18 組');
 check(balanceAt('B 線')==='7 組'&&splitPackage.length===2,'同一包材批次分列包材庫與 B 線餘量');
 splitPackage.find(row=>row.cells[2].textContent==='B 線').querySelector('[data-inventory-history]').click();
 check($('inventoryHistoryTitle').textContent.includes('B 線')&&$('inventoryHistoryTitle').closest('section').textContent.includes('+7 組'),
  '指定庫位可查看領料入線異動');
 click('[data-inventory-history=""]');
 check(!$('inventoryHistoryTitle'),'庫位異動可收合');
 nav('board');
 click('[data-board-line="B"]');
 check(filters('location').value==='B'&&warehouseRows().every(row=>row.cells[2].textContent==='B 線'),'看板的線邊庫存捷徑預選 B 線');
 nav('board');
 check($('boardResults').textContent.includes('170 盒')&&$('boardResults').textContent.includes('135 盒'),'看板 170 盒完工、135 盒出貨');
 const actionCards=()=>[...document.querySelectorAll('.board-actions .board-stat')].map(card=>card.querySelector('strong').textContent).join('|');
 check(actionCards().startsWith('1 筆|1 筆|1 批|'),'看板以實際狀態區分逾時、待送達與待出貨');
 const period=$('boardPeriod');
 period.value='today';period.dispatchEvent(new Event('change',{bubbles:true}));
 check(actionCards().startsWith('1 筆|1 筆|1 批|')&&!$('boardResults').textContent.includes('170 盒'),'期間只影響統計，不隱藏目前待辦');
 period.value='all';period.dispatchEvent(new Event('change',{bubbles:true}));
 const trend=[...document.querySelectorAll('#boardResults section')].find(el=>el.querySelector('h2')?.textContent==='近 7 天作業量');
 const trendRows=[...trend.querySelectorAll('tbody tr')];
 check(trendRows.length===7&&trendRows[4].cells[4].textContent==='1'&&trendRows[5].cells[4].textContent==='3','七日趨勢按台灣出貨日期區分兩天');
 click('[data-board-pending]');
 check(document.activeElement.id==='boardPendingTitle'&&$('boardPendingTitle').textContent.includes('1 批'),'待出貨捷徑定位到可出貨批次');
 const priority=[...document.querySelectorAll('[data-board-shipment]')];
 check(priority.length===2&&priority[0].closest('tr').textContent.includes('松江門市')&&
  !priority.some(el=>el.closest('tr').textContent.includes('中山門市')),'優先清單依預計送達排序並排除已簽收');
 click('.board-actions [data-board-delivery="待送達"]');
 check($('deliveryRows').textContent.includes('站前門市')&&!$('deliveryRows').textContent.includes('松江門市'),'待送達捷徑帶入正確篩選');
 nav('board');click('[data-board-shipment]');
 check($('deliveryTitle').textContent.includes('松江門市')&&Boolean($('deliveryForm')),'優先清單可直接開啟指定出貨單的送達確認');
 const deliveryStatusFilter=document.querySelector('[data-delivery-filter][name="status"]');
 deliveryStatusFilter.value='';deliveryStatusFilter.dispatchEvent(new Event('change',{bubbles:true}));
 click('[data-delivery-id=""]');
 nav('board');
 click('[data-warehouse-alerts]');
 check(filters('status').value==='alerts'&&warehouseRows().every(row=>row.cells[4].textContent!=='有效'),'看板直達倉庫效期提醒');
 filter('type','半成品');filter('location','A');filter('status','已過期未處置');
 const expired=warehouseRows();
 check(expired.length===1&&expired[0].cells[0].textContent.includes('DEMO-SF-EXPIRED')&&expired[0].cells[5].textContent==='10,000 g'&&expired[0].cells[6].textContent==='0 g',
  '半成品依庫位和效期篩選，列出帳面 10,000 g 與可用 0 g');
 filter('type','成品');filter('location','FG');filter('status','');
 check(warehouseRows().length===2&&warehouseRows().some(row=>row.cells[0].textContent.includes('DEMO-FG-002')),'成品庫同時列出可出貨及過期批次');
 filter('type','');filter('location','');filter('status','');
 check($('qualityRows').querySelectorAll('[data-quality-target]').length===3,'三類過期批次各一');
 click('#qualityRows [data-quality-target]');
 set('disposalForm','qty','1');set('disposalForm','operator','王品保');set('disposalForm','reason','逾期演練');
 await submit('disposalForm');
 check($('page').textContent.includes('王品保')&&$('message').textContent.includes('DSP-'),'處置入帳與人員留存');
 nav('ship');
 check($('shipChoose').textContent.includes('DEMO-FG-002')&&!$('shipChoose').textContent.includes('DEMO-FG-EXPIRED'),'過期成品不在待出貨選單');
 const deliveryFilter=(name,value)=>{
  const control=document.querySelector('[data-delivery-filter][name="'+name+'"]');
  control.value=value;control.dispatchEvent(new Event('change',{bubbles:true}));
 };
 const tracking=()=>$('deliveryRows').textContent;
 check(['準時送達','延遲送達','逾時未確認','待送達'].every(status=>tracking().includes(status)),'演練可查四種送達狀態');
 deliveryFilter('status','逾時未確認');
 check(tracking().includes('松江門市')&&!tracking().includes('中山門市'),'送達追蹤依逾時狀態篩選');
 deliveryFilter('store','中山門市');
 check(!tracking().includes('松江門市'),'門市與狀態可合併篩選');
 deliveryFilter('store','');deliveryFilter('status','');
 deliveryFilter('date',taiDate());
 check(!tracking().includes('DEMO-FG-001'),'可按台灣出貨日期篩選');
 deliveryFilter('date','');
 nav('trace');
 const traceSearch=async(mode,keyword)=>{
  set('traceForm','mode',mode);set('traceForm','code','');set('traceForm','batch',keyword);
  await submit('traceForm');
 };
 const traceRows=()=>[...document.querySelectorAll('[data-trace-select]')].filter(el=>!el.closest('#traceSelected'));
 await traceSearch('all','');
 check(traceRows().length===data.jobs.length+data.lots.filter(l=>!l.source).length&&!$('traceSelected'),'空白關鍵字列出所有批號，半成品不重複');
 await traceSearch('all','咖哩飯');
 check(traceRows().length===4&&!$('traceSelected'),'品名關鍵字列出所有匹配成品並等待選批');
 await traceSearch('fg','demo-fg-00');
 check(traceRows().length===3,'批號片段不分大小寫');
 traceRows().find(el=>el.dataset.traceId==='DEMO-FG-001').click();
 check($('traceGraphTitle').textContent.includes('DEMO-FG-001')&&document.querySelector('.trace-layout').textContent.includes('DEMO-SF-001')&&
  document.querySelector('.trace-layout').textContent.includes('DEMO-RM-001')&&document.querySelector('.trace-layout').textContent.includes('中山門市'),
  '成品圖連結半成品、原料批次及出貨門市');
 document.querySelector('.trace-layout [data-trace-id="DEMO-SF-001"]').click();
 check($('traceGraphTitle').textContent.includes('DEMO-SF-001'),'點選圖內半成品改看該批');
 await traceSearch('rm','安心肉品');
 check(traceRows().length===1,'可用供應商關鍵字查找原料');
 traceRows()[0].click();
 const graph=document.querySelector('.trace-layout');
 check(graph.textContent.includes('DEMO-FG-001')&&graph.textContent.includes('中山門市')&&graph.textContent.includes('RCV-'),'原料圖從收貨連到成品及門市');
 check(document.documentElement.scrollWidth===document.documentElement.clientWidth,'追溯圖無水平溢出');
 receipt(data,{code:'RM-003',batch:'DEMO-RM-003',vendor:'另一家供應商',qty:SCALE,expiry:taiDate()});
 await traceSearch('rm','demo-rm-003');
 check(traceRows().length===2,'同批號不同供應商分列');
 traceRows().find(el=>el.closest('tr').textContent.includes('另一家供應商')).click();
 check($('traceSelected').textContent.includes('另一家供應商')&&!$('traceSelected').textContent.includes('中山門市'),
  '同批號可精確選擇供應商且不混入其他批次流向');
 await traceSearch('all','沒有這個批號');
 check(traceRows().length===0&&!$('traceSelected')&&$('page').textContent.includes('找不到符合條件'),'無結果時清除上一張追溯圖');
 click('[data-trace-tab="store"]');
 const searchStores=async keyword=>{set('traceStoreForm','keyword',keyword);await submit('traceStoreForm');};
 check(document.querySelectorAll('[data-trace-store]').length===3,'門市追蹤列出有出貨的三家門市');
 const pickStore=name=>{const picker=$('traceStorePicker');picker.value=name;picker.dispatchEvent(new Event('change',{bubbles:true}));};
 check([...$('traceStorePicker').options].slice(1).map(option=>option.value).sort().join()===STORES.slice().sort().join(),'下拉選單列出三家預設門市');
 pickStore('中山門市');
 check($('traceStoreTitle').textContent.includes('中山門市')&&$('traceStoreTitle').closest('section').textContent.includes('60 盒'),
  '下拉選取後立即顯示該門市出貨紀錄');
 pickStore('');
 check(!$('traceStoreTitle'),'下拉清空後移除門市出貨明細');
 await searchStores('中山');
 check(document.querySelectorAll('[data-trace-store]').length===1,'可按門市名稱片段搜尋');
 click('[data-trace-store="中山門市"]');
 const storeDetails=()=>$('traceStoreTitle').closest('section');
 check(storeDetails().textContent.includes('60 盒')&&storeDetails().textContent.includes('DEMO-FG-001')&&
  !storeDetails().textContent.includes('松江門市'),'門市明細顯示該門市的出貨批號與數量');
 storeDetails().querySelector('[data-trace-select]').click();
 check($('traceGraphTitle').textContent.includes('DEMO-FG-001'),'從門市出貨可開啟批次追溯圖');
 click('.trace-layout [data-trace-store="松江門市"]');
 check($('traceStoreTitle').textContent.includes('松江門市')&&storeDetails().textContent.includes('40 盒'),'從圖中的出貨節點可切到另一家門市');
 ship(data,'DEMO-FG-002','臺北測試取貨點',1);
 await searchStores('臺北測試');
 check([...$('traceStorePicker').options].some(option=>option.value==='臺北測試取貨點'),'自訂出貨對象納入下拉選單');
 pickStore('臺北測試取貨點');
 check(storeDetails().textContent.includes('1 盒')&&storeDetails().textContent.includes('DEMO-FG-002'),'自訂收貨對象可追蹤實際出貨');
 check(document.documentElement.scrollWidth===document.documentElement.clientWidth,'門市出貨明細無水平溢出');
 await searchStores('不存在的門市');
 check(!$('traceStoreTitle')&&$('page').textContent.includes('找不到符合條件'),'門市無結果時清除舊明細');
 nav('plan');
 check($('planResult').textContent.includes('9,200 g'),'成品試算顯示白飯缺口');
 click('[data-make-semi="SF-RICE"]');
 set('planForm','qty','9600');
 click('[data-replenish="RM-001"]');
 check($('issueForm').elements.qty.value==='1000','補料依批次餘量預填 1,000 g');
 await submit('issueForm');
 check($('planResult').textContent.includes('600 g'),'少量補料後回試算，缺 600 g');
 click('[data-replenish="RM-001"]');await submit('issueForm');
 click('[data-preview]');click('[data-finish]');await wait();
 check($('message').textContent.includes('半成品已入線邊庫存'),'半成品完工入庫成功');
 nav('plan');set('planForm','code','FG-001');set('planForm','qty','100');
 click('[data-preview]');click('[data-finish]');await wait();
 check($('message').textContent.includes('完工已儲存'),'成品扣半成品後完工成功');
 click('#message [data-ship]');
 set('shipForm','store',masterByName(data.customers,'中山門市').id);set('shipForm','qty','20');
 set('shipForm','eta',taiMinute(Date.now()-3600000));await submit('shipForm');
 check($('message').textContent.includes('不得早於')&&$('shipMetrics').textContent.includes('100 盒'),'預計送達早於出貨，拒絕過帳');
 const eta=taiMinute(Date.now()+3600000);
 set('shipForm','eta',eta);await submit('shipForm');
 check($('shipMetrics').textContent.includes('80 盒'),'出貨 20 盒後剩 80 盒');
 const shipment=data.shipments.at(-1);
 check(shipment.eta===parseTaipeiTime(eta,'驗證時間')&&shipment.departedAt===shipment.time&&tracking().includes(shipment.id),'保存台灣出貨與預計送達時間');
 set('shipForm','store',masterByName(data.customers,'站前門市').id);set('shipForm','qty','81');set('shipForm','eta',eta);await submit('shipForm');
 check($('message').textContent.includes('最多可出貨 80 盒')&&$('shipForm').elements.qty.value==='81','超量不出貨且保留欄位');
 click('[data-delivery-id="'+shipment.id+'"]');
 set('deliveryForm','signer','林店員');set('deliveryForm','arrived',taiMinute(Date.now()+7200000));
 await submit('deliveryForm');
 check($('message').textContent.includes('目前時間')&&$('deliveryForm').elements.signer.value==='林店員','未來送達時間被阻擋並保留簽收人');
 set('deliveryForm','arrived','');set('deliveryForm','note','電話回報');
 await submit('deliveryForm');
 check($('message').textContent.includes('準時送達')&&$('deliveryTitle').closest('section').textContent.includes('林店員'),'確認送達後顯示簽收人與準時狀態');
 check(available(data,data.jobs.find(j=>j.batch===shipment.batch))===80&&$('shipForm').elements.qty.value==='81','送達確認不重複扣帳，且保留出貨表單');
 check(document.documentElement.scrollWidth===document.documentElement.clientWidth,'送達追蹤無水平溢出');
 nav('trace');click('[data-trace-tab="store"]');pickStore('中山門市');
 check(storeDetails().textContent.includes(shipment.id)&&storeDetails().textContent.includes('林店員')&&storeDetails().textContent.includes('準時送達'),'門市追蹤同步顯示簽收與送達狀態');
 nav('quality');
 filter('location','WH');
 check(rawLookup('demo-rm-001').length===0,'預設排除領完而無餘量的原料庫批次');
 filter('balance','all');
 const issuedRaw=rawLookup('demo-rm-001');
 check(issuedRaw.length===1&&issuedRaw[0].cells[5].textContent==='0 g','可查到已領完批次的零餘量');
 issuedRaw[0].querySelector('[data-inventory-history]').click();
 const emptiedHistory=$('inventoryHistoryTitle').closest('section').textContent;
 check(emptiedHistory.includes('收貨')&&emptiedHistory.includes('領出至 A 線'),'零餘量批次仍可查收貨與領料異動');
 check(document.documentElement.scrollWidth===document.documentElement.clientWidth,'庫存管理無水平溢出');
 nav('quality');
 check(document.documentElement.scrollWidth===document.documentElement.clientWidth,'視窗無水平溢出');
 nav('board');click('#boardResults [data-board-section="anomalies"]');
 check(document.querySelector('nav [data-go="board"]').getAttribute('aria-current')==='page'&&
  !document.querySelector('nav [data-go="anomalies"]'),'營運總覽與異常分析共用營運看板導覽入口');
 click('[data-board-section="overview"]');
 check(Boolean($('boardResults'))&&!$('anomalyRows')&&$('boardPeriod').value==='all','切回營運總覽保留統計期間');
 click('[data-board-section="anomalies"]');
 const anomalyText=()=>$('anomalyRows').textContent;
 const anomalySelect=(name,value)=>{
  const control=document.querySelector('[data-anomaly-filter][name="'+name+'"]');
  control.value=value;control.dispatchEvent(new Event('change',{bubbles:true}));
 };
 const anomalySearch=value=>{
  const input=$('anomalyKeyword');input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));
 };
 check(anomalyText().includes('出貨逾時未確認')&&anomalyText().includes('過期庫存未處置')&&
  !anomalyText().includes('已確認延遲送達'),'看板進入異常分析預設只列待處理事項');
 anomalySelect('location','A');anomalySearch('DEMO-SF-EXPIRED');
 check(anomalyText().includes('A 線')&&anomalyText().includes('10,000 g')&&anomalyText().includes('過期 1 天')&&
  !anomalyText().includes('松江門市'),'可按庫位與批號找出過期半成品及影響量');
 anomalySelect('location','');anomalySearch('');
 const legacyJob=data.jobs.find(job=>job.batch==='DEMO-FG-002'), formerExpiry=legacyJob.expiry;
 delete legacyJob.expiry;
 click('[data-refresh-anomalies]');
 anomalySelect('kind','missing');
 check(anomalyText().includes('DEMO-FG-002')&&anomalyText().includes('成品缺效期'),'有餘量成品缺效期會列入異常');
 click('#anomalyRows [data-quality-target]');
 check(Boolean($('legacyExpiryForm'))&&filters('location').value==='FG','缺效期捷徑開啟成品庫補登');
 set('legacyExpiryForm','expiry',formerExpiry);await submit('legacyExpiryForm');
 nav('board');
 check(!anomalyText().includes('DEMO-FG-002'),'補登效期後從待處理移除');
 anomalySelect('kind','expired');anomalySearch('DEMO-RM-EXPIRED');
 const expiredLot=data.lots.find(lot=>lot.batch==='DEMO-RM-EXPIRED');
 click('#anomalyRows [data-quality-target]');
 set('disposalForm','qty',String(expiredLot.warehouse/SCALE));set('disposalForm','operator','測試品保');
 set('disposalForm','reason','逾期演練結案');await submit('disposalForm');
 nav('board');
 check(!anomalyText().includes('DEMO-RM-EXPIRED'),'全數處置後不再列為過期異常');
 anomalySelect('kind','overdue');anomalySearch('');anomalySelect('store','松江門市');
 click('#anomalyRows [data-board-shipment]');
 check($('deliveryTitle').textContent.includes('松江門市')&&Boolean($('deliveryForm')),'逾時異常捷徑可開啟指定出貨單的送達確認');
 set('deliveryForm','signer','松江店員');await submit('deliveryForm');
 nav('board');
 check(!anomalyText().includes('松江門市'),'確認送達後從逾時待處理移除');
 click('[data-anomaly-tab="history"]');
 check(anomalyText().includes('站前門市')&&anomalyText().includes('松江門市')&&anomalyText().includes('延遲 30 分鐘')&&
  anomalyText().includes('近 7 天各門市延遲次數'),'歷史列實際延遲與七日門市統計');
 anomalySelect('store','站前門市');
 check(anomalyText().includes('DEMO-FG-003')&&!anomalyText().includes('松江門市'),'歷史異常支援門市篩選');
 click('[data-board-section="overview"]');click('[data-board-section="anomalies"]');
 check(document.querySelector('[data-anomaly-tab="history"]').getAttribute('aria-pressed')==='true'&&
  document.querySelector('[data-anomaly-filter][name="store"]').value==='站前門市',
  '切換看板檢視保留歷史分頁及門市篩選');
 check(document.documentElement.scrollWidth===document.documentElement.clientWidth,'異常分析無水平溢出');
 click('[data-mode]');click('[data-mode]');
 click('#page [data-go="count"]');
 check(document.querySelector('nav [data-go="count"][aria-current]')&&$('page').textContent.includes('選擇盤點範圍'),'首頁與導覽提供盤點入口');
 nav('count');
 rawLookup('demo-rm-expired');
 click('[data-count-start]');
 set('countForm','actual0','199.5');
 set('countForm','operator','陳員');
 await submit('countForm');
 check($('message').textContent.includes('差異原因')&&$('diff0').textContent.includes('盤虧 0.5'),'盤點差異及原因驗證');
 set('countForm','reason','複盤');
 await submit('countForm');
 check(document.documentElement.scrollWidth===document.documentElement.clientWidth,'盤點預覽無水平溢出');
 set('countForm','actual0','201');
 check(!document.querySelector('[data-count-post]'),'更改數量後須重新預覽');
 await submit('countForm');
 click('[data-count-post]');await wait();
 check($('message').textContent.includes('CNT-')&&warehouseRows()[0].cells[5].textContent==='201 g'&&warehouseRows()[0].cells[6].textContent==='0 g','過期盤盈仍不可用');
 click('#qualityRows [data-inventory-history]');
 check($('page').textContent.includes('盤點 · 陳員'),'庫存異動包含盤點');
 nav('masters');
 check($('masterRows').textContent.includes('台灣良米'),'基本資料顯示既有供應商');
 click('[data-master-edit="new"]');
 set('masterForm','name','台灣良米');
 await submit('masterForm');
 check($('message').textContent.includes('已由其他主檔使用')&&$('masterForm').elements.name.value==='台灣良米','重複名稱不儲存並保留表單');
 set('masterForm','name','測試供應商');await submit('masterForm');
 const supplier=data.suppliers.find(r=>r.name==='測試供應商');
 click('[data-master-edit="'+supplier.id+'"]');
 set('masterForm','name','更新供應商');await submit('masterForm');
 click('[data-master-edit="'+supplier.id+'"]');
 click('[data-master-toggle="'+supplier.id+'"]');await wait();
 check($('masterRows').textContent.includes('停用')&&$('masterRows').textContent.includes('測試供應商'),'供應商更名保留歷史名稱，並可停用');
 click('[data-master-kind="productionLines"]');
 click('[data-master-edit="new"]');set('masterForm','code','D');
 set('masterForm','name','測試產線');await submit('masterForm');
 check($('masterRows').textContent.includes('測試產線'),'可新增產線主檔');
 click('[data-master-kind="customers"]');
 click('[data-master-edit="new"]');set('masterForm','name','測試收貨點');await submit('masterForm');
 const query=$('masterQuery');query.value='測試收貨點';query.dispatchEvent(new Event('input',{bubbles:true}));
 check($('masterRows').querySelectorAll('tbody tr').length===1,'可新增及搜尋收貨對象');
 check(document.documentElement.scrollWidth===document.documentElement.clientWidth,'主檔畫面無水平溢出');

 nav('receive');
 check(![...$('receiveForm').elements.supplier.options].some(option=>option.value===supplier.id),'停用供應商從收貨選單移除');
 const known=masterByName(data.suppliers,'台灣良米');
 const riceLot=data.lots.find(lot=>lot.batch==='DEMO-RM-001');
 const riceBalance=riceLot.warehouse;
 await commit(db=>saveMaster(db,'suppliers',known.id,{name:'台灣良米新版'}));
 const receiveMaterial=async (code,batch,qty)=>{
  nav('receive');set('receiveForm','code',code);set('receiveForm','supplier',known.id);
  set('receiveForm','batch',batch);set('receiveForm','expiry',batch==='DEMO-RM-001'?riceLot.expiry:taiDate());set('receiveForm','qty',qty);
  await submit('receiveForm');
  if(!$('message').textContent.includes('RCV-')) throw Error($('message').textContent);
 };
 await receiveMaterial('RM-001',riceLot.batch,'96');
 check(data.lots.find(lot=>lot.key===riceLot.key).warehouse===riceBalance+96*SCALE&&
  data.receipts.at(-1).vendor==='台灣良米新版'&&data.receipts.at(-1).key===riceLot.key,'更名後收貨仍沿用原批次與帳面量');
 await receiveMaterial('RM-002','UI-D-CURRY','40');
 await receiveMaterial('RM-003','UI-D-CHICKEN','70');
 for(const [code,batch,qty] of [['RM-001',riceLot.batch,'96'],['RM-002','UI-D-CURRY','40'],['RM-003','UI-D-CHICKEN','70']]) {
  nav('issue');set('issueForm','code',code);set('issueForm','line','D');
  const option=[...$('issueForm').elements.key.options].find(row=>row.textContent.includes(batch));
  set('issueForm','key',option.value);set('issueForm','qty',qty);await submit('issueForm');
  if(data.issues.at(-1)?.line!=='D') throw Error($('message').textContent);
 }
 check(data.issues.at(-1).lineName==='測試產線','D 線領料單保存作業當時的產線名稱');
 nav('quality');filter('location','D');
 check(warehouseRows().length===3&&warehouseRows().every(row=>row.cells[2].textContent.includes('測試產線')),'庫存管理可篩選新增產線');
 for(const [code,qty] of [['SF-RICE','96'],['SF-CURRY','1'],['FG-001','1']]) {
  nav('plan');set('planForm','line','D');set('planForm','code',code);set('planForm','qty',qty);
  await submit('planForm');click('[data-preview]');click('[data-finish]');await wait();
  if(data.jobs.at(-1)?.code!==code||data.jobs.at(-1)?.line!=='D') throw Error($('message').textContent);
 }
 const newJob=data.jobs.at(-1);
 check(newJob.batch.includes('-D-')&&newJob.lineName==='測試產線','D 線半成品與成品可完工並按代碼配號');
 const buyer=masterByName(data.customers,'測試收貨點');
 nav('ship');
 $('shipChoose').value=newJob.batch;$('shipChoose').dispatchEvent(new Event('change',{bubbles:true}));
 set('shipForm','store',buyer.id);set('shipForm','qty','1');
 set('shipForm','eta',taiMinute(Date.now()+3600000));await submit('shipForm');
 const newShipment=data.shipments.at(-1);
 check(newShipment.customerId===buyer.id&&newShipment.to==='測試收貨點'&&available(data,newJob)===0,'可選新收貨對象並以固定代碼出貨扣帳');
 await commit(db=>{
  saveMaster(db,'customers',buyer.id,{name:'測試收貨點新版'});
  db.productionLines.find(r=>r.id==='D').active=false;
 });
 nav('trace');click('[data-trace-tab="store"]');pickStore('測試收貨點新版');
 check(storeDetails().textContent.includes(newShipment.id)&&storeDetails().textContent.includes('測試收貨點'),'更名後門市追蹤可查原出貨單與原名稱');
 nav('issue');
 check(![...$('issueForm').elements.line.options].some(option=>option.value==='D'),'停用產線移出領料選單');
 nav('quality');filter('location','D');filter('balance','all');
 check(warehouseRows().length>=3,'停用產線及其歷史庫位仍可查詢');

 click('[data-mode]');
 check(localStorage.getItem(KEY)===before,'範例資料隔離');
 click('[data-mode]');
 const addRule=(title,start,end,grace,travel)=>{
  click('[data-add-arrival-rule]');
  const row=document.querySelector('#masterArrivalRules [data-arrival-rule]:last-child');
  for(const [key,value] of Object.entries({windowLabel:title,windowStart:start,windowEnd:end,windowGrace:grace,windowTravel:travel})) {
   const field=row.querySelector('[name="'+key+'"]');if(field) field.value=value;
  }
  for(const day of row.querySelectorAll('[name="windowDay"]')) day.checked=true;
 };
 const scheduledSupplier=masterByName(data.suppliers,'台灣良米');
 nav('masters');click('[data-master-edit="'+scheduledSupplier.id+'"]');
 addRule('夜間到貨','23:30','00:15','10');
 addRule('白天到貨','10:00','11:00','0');
 check(document.documentElement.scrollWidth===document.documentElement.clientWidth,'時段主檔編輯無水平溢出');
 await submit('masterForm');
 check(data.suppliers.find(r=>r.id===scheduledSupplier.id).arrivalRules.length===2,'同一供應商可儲存兩個到貨時段');
 nav('receive');
 set('receiveForm','supplier',scheduledSupplier.id);
 const yesterday=shiftDate(taiDate(),-2);
 set('receiveForm','arrivalDate',yesterday);
 const slot=[...$('receiveForm').elements.arrivalSlot.options].find(option=>option.textContent.includes('夜間到貨'));
 set('receiveForm','arrivalSlot',slot.value);
 set('receiveForm','actualArrival',shiftDate(yesterday,1)+'T00:26');
 set('receiveForm','code','RM-001');set('receiveForm','batch','UI-WINDOW-RM');
 set('receiveForm','expiry',taiDate());set('receiveForm','qty','1');
 await submit('receiveForm');
 check($('receiptsLookup').textContent.includes('夜間到貨')&&$('receiptsLookup').textContent.includes('延遲到貨'),'跨午夜收貨依次日時段與寬限判定延遲');
 const customer=masterByName(data.customers,'中山門市');
 nav('masters');click('[data-master-kind="customers"]');click('[data-master-edit="'+customer.id+'"]');
 addRule('早配送達','10:00','11:00','15','60');await submit('masterForm');
 nav('ship');$('shipChoose').value='DEMO-FG-002';
 $('shipChoose').dispatchEvent(new Event('change',{bubbles:true}));
 set('shipForm','store',customer.id);
 const nextDay=shiftDate(taiDate(),1);
 set('shipForm','arrivalDate',nextDay);
 click('[data-use-arrival-eta]');
 check($('shipForm').elements.eta.value===nextDay+'T10:00','出貨依收貨時段與預估車程提供建議送達');
 set('shipForm','qty','1');await submit('shipForm');
 const timedShipment=data.shipments.at(-1);
 check(timedShipment.arrivalWindow.label==='早配送達'&&$('shipHistory').textContent.includes('早配送達'),'出貨明細可查約定到貨時段');
 click('[data-mode]');
 check(localStorage.getItem(KEY)===before,'第三階段範例資料隔離');
 try {
  const legacy=seed();
  delete legacy.suppliers;delete legacy.productionLines;delete legacy.customers;
  for(const lot of legacy.lots) delete lot.supplierId;
  for(const row of legacy.receipts) {delete row.supplierId;delete row.vendor;}
  for(const row of legacy.shipments) delete row.customerId;
  const raw=JSON.stringify(legacy);
  localStorage.setItem(KEY,raw);
  nav('receive');
  check(localStorage.getItem(KEY)===raw&&data.lots.find(lot=>lot.vendor)?.supplierId,'開啟舊資料先補主檔關聯，保留原儲存內容');
  const supplier=masterByName(data.suppliers,'台灣良米');
  set('receiveForm','supplier',supplier.id);set('receiveForm','code','RM-001');
  set('receiveForm','batch','UI-MIGRATION');set('receiveForm','expiry',taiDate());set('receiveForm','qty','1');
  await submit('receiveForm');
  const stored=JSON.parse(localStorage.getItem(KEY));
  sync();
  check(stored.shipments[0].customerId&&stored.receipts.at(-1).supplierId===supplier.id&&
   data.lots.find(lot=>lot.batch==='UI-MIGRATION')?.warehouse===SCALE,'首次成功過帳保存轉換，重新讀取可核對單據與新批次');
 } finally {
  if(before===null) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY,before);
  sync();
 }
 return checks;
}
try {
 for(const width of [1440,390]) {
  await cdp('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width===390});
  await cdp('Page.navigate',{url});
  await new Promise(resolve=>setTimeout(resolve,500));
  const {result}=await cdp('Runtime.evaluate',{expression:'('+scenario.toString()+')()',awaitPromise:true,returnByValue:true});
  if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
  console.log(width+' px · '+result.result.value.length+' 項通過');
  for(const check of result.result.value) console.log('  '+check);
 }
} finally {
 ws.close();
 await fetch(browser+'/json/close/'+tab.id);
}
