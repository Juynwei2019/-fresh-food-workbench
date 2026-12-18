import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const html = readFileSync(new URL('../fresh-food-workbench.html', import.meta.url), 'utf8');
const source = html.split('<script>')[1].split('</script>')[0];
const context = vm.createContext({
 structuredClone,
 document: { addEventListener() {} },
 window: { addEventListener() {} },
 localStorage: { getItem: () => null },
});
vm.runInContext(source.replace(/\brender\(\);\s*$/, ''), context);
const run = code => vm.runInContext(code, context);
run(`
 const clock = Date.parse('2026-12-09T15:59:59+00:00');
 const tomorrow = clock+1000;
 const today = taiDate(clock);
 const argsFor = (code,line,qty,expiry=today) => ({code,line,qty,expiry});
 const make = (db,args,time=clock) => finish(db,args,calculate(db,args,taiDate(time)),time);
 const findLot = (db,batch) => db.lots.find(l=>l.batch===batch);
 const findJob = (db,batch) => db.jobs.find(j=>j.batch===batch);
`);

test('台灣午夜跨日，效期當天仍有效', () => {
 assert.equal(run('today'), '2026-12-09');
 assert.equal(run('taiDate(tomorrow)'), '2026-12-10');
 assert.equal(run('usable({expiry:today},today)'), true);
 assert.equal(run('usable({expiry:today},taiDate(tomorrow))'), false);
});
test('演練資料含三種過期品項與可出貨批次', () => {
 run('var db=seed(clock)');
 assert.equal(run("inventoryPositions(db).filter(r=>r.expiry<today).map(r=>item(db,r.code).type).sort().join()"), '半成品,原料,成品');
 assert.equal(run("available(db,findJob(db,'DEMO-FG-002'),today)"), 25);
 assert.equal(run("shipped(db,findJob(db,'DEMO-FG-001'))"), 100);
 assert.equal(run("finishedBalance(db,findJob(db,'DEMO-FG-EXPIRED'))"), 10);
});
test('白飯入庫後成品只扣白飯，400 g 餘量可追溯', () => {
 run('db=seed(clock)');
 assert.equal(run("lineQty(findLot(db,'DEMO-SF-001'),'A')/SCALE"), 400);
 assert.equal(run("lineQty(findLot(db,'DEMO-RM-001'),'A')/SCALE"), 8000);
 assert.equal(run("jobAncestors(db,findJob(db,'DEMO-FG-001')).map(j=>j.batch).join()"), 'DEMO-FG-001,DEMO-SF-001,DEMO-SF-002');
 assert.equal(run("calculate(db,argsFor('FG-001','A',100),today).rows.find(r=>r.code==='SF-RICE').gap/SCALE"), 9200);
 assert.equal(run("calculate(db,argsFor('FG-001','A',100),today).rows.find(r=>r.code==='PK-001').demand"), 102);
});
test('半成品試算支援小數、跨批 FEFO、產線隔離與扣料', () => {
 run(`
  db=seed(clock);
  var first=findLot(db,'DEMO-RM-001'), second=findLot(db,'DEMO-RM-002');
  issue(db,first.key,'A',1000*SCALE,clock);
  issue(db,second.key,'A',600*SCALE,clock);
  var rice=make(db,argsFor('SF-RICE','A',9600));
  var fg=make(db,argsFor('FG-001','A',100));
 `);
 assert.equal(run('rice.picks.map(p=>p.qty/SCALE).join()'), '9000,600');
 assert.equal(run("fg.picks.filter(p=>db.lots.find(l=>l.key===p.key).code==='SF-RICE').map(p=>p.qty/SCALE).join()"), '400,9200');
 assert.equal(run("lineQty(findLot(db,rice.batch),'A')/SCALE"), 400);
 assert.equal(run("calculate(db,argsFor('SF-RICE','C',0.1234),today).rows[0].demand"), 1234);
 assert.equal(run("calculate(db,argsFor('FG-001','C',1),today).shortages"), 2);
});
test('過期原料不可領料，過期半成品不納入扣料', () => {
 run('db=seed(clock)');
 assert.throws(()=>run("issue(db,findLot(db,'DEMO-RM-EXPIRED').key,'A',10000,clock)"),/已過期/);
 assert.equal(run("calculate(db,argsFor('FG-001','A',1),taiDate(tomorrow)).rows.find(r=>r.code==='SF-RICE').stock"), 0);
 assert.throws(()=>run("make(db,argsFor('FG-001','A',100))"),/不足/);
 assert.equal(run("lineQty(findLot(db,'DEMO-SF-001'),'A')"), 4000000);
});
test('出貨守衛檢查到期與超量，已出貨量與帳面分開', () => {
 run("db=seed(clock); var sale=ship(db,'DEMO-FG-002','驗收門市',20,clock)");
 assert.match(run('sale.id'), /^SHP-20261209-/);
 assert.throws(()=>run("ship(db,'DEMO-FG-002','驗收門市',6,clock)"),/最多可出貨 5/);
 assert.throws(()=>run("ship(db,'DEMO-FG-EXPIRED','驗收門市',1,clock)"),/已過期/);
 assert.equal(run("shipped(db,findJob(db,'DEMO-FG-002'))"), 45);
 assert.equal(run("finishedBalance(db,findJob(db,'DEMO-FG-002'))"), 5);
});
test('三種過期品項處置分別扣帳且可保留部分餘量', () => {
 run(`
  db=seed(clock);
  var pos = batch=>positionId(inventoryPositions(db).find(r=>r.batch===batch));
  var entry={qty:'1',operator:'品保',reason:'效期已過',action:'報廢'};
  dispose(db,pos('DEMO-RM-EXPIRED'),{...entry,action:'退貨'},clock);
  dispose(db,pos('DEMO-SF-EXPIRED'),entry,clock);
  dispose(db,pos('DEMO-FG-EXPIRED'),entry,clock);
 `);
 assert.equal(run("findLot(db,'DEMO-RM-EXPIRED').warehouse/SCALE"), 199);
 assert.equal(run("lineQty(findLot(db,'DEMO-SF-EXPIRED'),'A')/SCALE"), 9999);
 assert.equal(run("finishedBalance(db,findJob(db,'DEMO-FG-EXPIRED'))"), 9);
 assert.equal(run('db.disposals.length'), 3);
 assert.throws(()=>run("dispose(db,pos('DEMO-FG-EXPIRED'),{...entry,qty:'10'},clock)"),/最多可處置/);
 assert.throws(()=>run("dispose(db,pos('DEMO-SF-001'),entry,clock)"),/只有已過期/);
 assert.equal(run('db.disposals.length'), 3);
});
test('舊成品保留出貨歷史，補登前暫停出貨，補登後依效期放行', () => {
 run("db=seed(clock); var old=findJob(db,'DEMO-FG-002'); delete old.expiry");
 assert.equal(run('available(db,old,today)'), 0);
 assert.equal(run('finishedBalance(db,old)'), 25);
 assert.throws(()=>run("ship(db,old.batch,'驗收',1,clock)"),/尚未設定效期/);
 assert.throws(()=>run("registerLegacyExpiry(db,old.batch,'2025-01-01')"),/不得早於/);
 run('registerLegacyExpiry(db,old.batch,today)');
 assert.equal(run('available(db,old,today)'), 25);
 assert.equal(run('available(db,old,taiDate(tomorrow))'), 0);
 assert.throws(()=>run('registerLegacyExpiry(db,old.batch,today)'),/只有未設定/);
});
test('日期驗證拒絕不存在的日期與過期完工，未扣料', () => {
 run('db=seed(clock)');
 assert.equal(run("validDate('2026-02-30')"), false);
 assert.throws(()=>run("make(db,argsFor('SF-RICE','A',1,'2026-12-08'))"),/有效日期/);
 assert.equal(run("lineQty(findLot(db,'DEMO-RM-001'),'A')"), 80000000);
});
test('扣料預覽跨過午夜，保存時拒絕已到期分配且不扣帳', () => {
 run(`
  db=seed(clock);
  var order=argsFor('FG-001','A',2,taiDate(tomorrow));
  var beforeMidnight=calculate(db,order,today);
 `);
 assert.equal(run('beforeMidnight.shortages'), 0);
 assert.equal(run('calculate(db,order,taiDate(tomorrow)).shortages'), 1);
 assert.throws(()=>run('finish(db,order,beforeMidnight,tomorrow)'),/餘量或效期已變更/);
 assert.equal(run("lineQty(findLot(db,'DEMO-SF-001'),'A')/SCALE"), 400);
 assert.equal(run("lineQty(findLot(db,'DEMO-SF-002'),'A')/SCALE"), 100);
});
test('包材收貨及領料共用配號，依庫位管理效期及處置', () => {
 run(`
  db=base();
  var packaging={code:'PK-001',batch:'',vendor:'包材供應商',qty:500*SCALE,expiry:today};
  var packagingReceipt=receipt(db,packaging,clock);
  var packagingLot=db.lots[0];
  receipt(db,{...packaging,batch:packagingLot.batch,qty:100*SCALE},clock);
 `);
 assert.equal(run('packagingLot.batch'), 'LOT-20261209-001');
 assert.equal(run('packagingReceipt.id'), 'RCV-20261209-001');
 assert.equal(run('inventoryPositions(db)[0].location'), 'PK');
 assert.equal(run('packagingLot.warehouse/SCALE'), 600);
 assert.throws(()=>run("issue(db,packagingLot.key,'A',601*SCALE,clock)"),/包材庫餘量不足/);
 assert.equal(run("lineQty(packagingLot,'A')"), 0);
 assert.equal(run("issue(db,packagingLot.key,'A',100*SCALE,clock).id"), 'ISS-20261209-001');
 assert.equal(run("lineQty(packagingLot,'A')/SCALE"), 100);
 assert.equal(run('packagingLot.warehouse/SCALE'), 500);
 assert.throws(()=>run("issue(db,packagingLot.key,'B',10000,tomorrow)"),/批次已過期/);
 assert.throws(()=>run("receipt(db,{...packaging,batch:packagingLot.batch,expiry:taiDate(tomorrow)},clock)"),/效期必須一致/);
 run(`dispose(db,positionId(inventoryPositions(db)[0]),{qty:'50',operator:'品保',reason:'過期',action:'退貨'},tomorrow)`);
 assert.equal(run('packagingLot.warehouse/SCALE'), 450);
});
test('台灣出貨時間及預計送達驗證，失敗不扣庫存', () => {
 run("db=seed(clock); var batch2='DEMO-FG-002'; var stockBefore=finishedBalance(db,findJob(db,batch2))");
 assert.equal(run("parseTaipeiTime('2026-12-10T00:00','出貨時間')"), run('tomorrow'));
 assert.throws(()=>run("ship(db,batch2,'驗收',3,clock,{departure:'2026-12-10T00:00',eta:'2026-12-10T02:00'})"),/目前時間/);
 assert.throws(()=>run("ship(db,batch2,'驗收',3,clock,{departure:'2026-12-09T18:00',eta:'2026-12-09T17:59'})"),/不得早於實際出貨/);
 assert.throws(()=>run("ship(db,batch2,'驗收',3,clock,{eta:'2026-02-30T18:00'})"),/有效的預計送達/);
 assert.equal(run('finishedBalance(db,findJob(db,batch2))'), run('stockBefore'));
});
test('判定待送達、逾時、準時與延遲，簽收不再扣庫存', () => {
 run(`
  db=seed(clock);
  var schedule={departure:'2026-12-09T18:00',eta:'2026-12-09T19:00'};
  var deliveryOne=ship(db,batch2,'驗收',3,clock,schedule);
  var deliveryTwo=ship(db,batch2,'驗收',2,clock,schedule);
  var postShipBalance=finishedBalance(db,findJob(db,batch2));
 `);
 assert.equal(run('deliveryStatus(deliveryOne,deliveryOne.eta)'), '待送達');
 assert.equal(run('deliveryStatus(deliveryOne,clock)'), '逾時未確認');
 assert.throws(()=>run("confirmDelivery(db,deliveryOne.id,{arrived:'2026-12-09T17:59',signer:'簽收甲',note:''},clock)"),/實際送達時間/);
 assert.throws(()=>run("confirmDelivery(db,deliveryOne.id,{arrived:'2026-12-10T00:00',signer:'簽收甲',note:''},clock)"),/實際送達時間/);
 run("confirmDelivery(db,deliveryOne.id,{arrived:'2026-12-09T19:00',signer:'簽收甲',note:'後補'},clock)");
 run("confirmDelivery(db,deliveryTwo.id,{arrived:'2026-12-09T19:01',signer:'簽收乙',note:''},clock)");
 assert.equal(run('deliveryStatus(deliveryOne,clock)'), '準時送達');
 assert.equal(run('deliveryStatus(deliveryTwo,clock)'), '延遲送達');
 assert.equal(run('deliveryOne.delivery.confirmedAt'), run('clock'));
 assert.equal(run('deliveryOne.delivery.note'), '後補');
 assert.throws(()=>run("confirmDelivery(db,deliveryOne.id,{arrived:'',signer:'第二次',note:''},clock)"),/已確認送達/);
 assert.equal(run('finishedBalance(db,findJob(db,batch2))'), run('postShipBalance'));
});
test('舊出貨單可補登簽收，保留出貨時間及數量', () => {
 run("db=seed(clock); var legacy=ship(db,batch2,'驗收',1,clock)");
 assert.equal(run('deliveryStatus(legacy,clock)'), '未登錄送達');
 assert.equal(run('shipmentDeparture(legacy)'), run('clock'));
 run("confirmDelivery(db,legacy.id,{arrived:'',signer:'簽收人',note:''},clock)");
 assert.equal(run('deliveryStatus(legacy,clock)'), '已送達');
 assert.equal(run('legacy.qty'), 1);
});
test('七日演練含分日作業、歷史延遲送達及兩庫位包材', () => {
 run("db=seed(clock); var historicalJob=findJob(db,'DEMO-FG-003'); var historicalShipment=db.shipments.find(r=>r.batch===historicalJob.batch)");
 assert.equal(run("db.jobs.filter(j=>j.code==='FG-001').reduce((sum,j)=>sum+j.qty,0)"), 170);
 assert.equal(run('db.shipments.reduce((sum,r)=>sum+r.qty,0)'), 135);
 assert.equal(run("deliveryStatus(historicalShipment,clock)"), '延遲送達');
 assert.equal(run('historicalShipment.delivery.time-historicalShipment.eta'), 30*60000);
 assert.equal(run('finishedBalance(db,historicalJob)'), 0);
 assert.equal(run("new Set(db.receipts.map(r=>taiDate(r.time))).size"), 3);
 assert.equal(run("inventoryPositions(db).filter(r=>r.batch==='DEMO-PK-002').map(r=>r.location+':'+r.balance/SCALE).join()"), 'PK:100,C:20');
});
test('異常分析依庫位分列過期餘量，排除零餘量及仍有效的庫存', () => {
 run(`
  db=seed(clock);
  var packageLot=findLot(db,'DEMO-PK-002');
  packageLot.expiry=shiftDate(today,-2);
  delete findJob(db,'DEMO-FG-002').expiry;
  var anomalies=anomalyRecords(db,clock);
 `);
 assert.equal(run("anomalies.pending.filter(r=>r.batch==='DEMO-PK-002').map(r=>r.location+':'+r.qty+':'+r.elapsed).join()"), 'PK:100:2,C:20:2');
 assert.equal(run("anomalies.pending.filter(r=>r.kind==='missing').map(r=>r.batch+':'+r.qty).join()"), 'DEMO-FG-002:25');
 assert.equal(run("anomalies.pending.some(r=>r.batch==='DEMO-SF-001')"), false);
 run("dispose(db,anomalies.pending.find(r=>r.batch==='DEMO-PK-002'&&r.location==='C').target,{qty:'20',operator:'品保',reason:'過期',action:'報廢'},clock)");
 assert.equal(run("anomalyRecords(db,clock).pending.filter(r=>r.batch==='DEMO-PK-002').map(r=>r.location).join()"), 'PK');
});
test('逾時未確認與已確認延遲分開，無預計時間的舊單不納入', () => {
 run(`
  db=seed(clock);
  var overdue=db.shipments.find(r=>r.to==='松江門市');
  ship(db,'DEMO-FG-002','未設定預計送達',1,clock);
  var snapshot=JSON.stringify(db);
  anomalies=anomalyRecords(db,clock);
 `);
 assert.equal(run("anomalies.pending.filter(r=>r.kind==='overdue').map(r=>r.to).join()"), '松江門市');
 assert.equal(run("anomalies.history.map(r=>r.to+':'+r.elapsed/60000).join()"), '站前門市:30');
 assert.equal(run('JSON.stringify(db)'), run('snapshot'));
 run("confirmDelivery(db,overdue.id,{arrived:'',signer:'品保',note:''},clock)");
 assert.equal(run("anomalyRecords(db,clock).pending.some(r=>r.ref===overdue.id)"), false);
 assert.equal(run("anomalyRecords(db,clock).history.some(r=>r.ref===overdue.id)"), true);
});

test('盤點跨庫位過帳，盤空與盤盈保留原始完工數量',()=>{
 run(`{
  const db=seed(clock),rows=inventoryPositions(db);
  const fg=rows.find(r=>r.location==='FG'), original=fg.qty;
  const lines=rows.map(r=>({...r,actual:r===fg?r.balance+1:0}));
  assert(postCount(db,{operator:'甲',reason:'複盤',lines},clock)==='CNT-20261209-001');
  const after=inventoryPositions(db,true);
  assert(lines.every(l=>after.find(r=>positionId(r)===positionId(l)).balance===l.actual));
  assert(findJob(db,fg.batch).qty===original);
  assert(countValue(rows.find(r=>r.scale===SCALE),'0.0001')===1);
 }`);
});
test('盤點拒絕過時帳面量、缺原因及成品小數',()=>{
 run(`{
  const db=seed(clock),[a,b]=inventoryPositions(db);
  const before=JSON.stringify(db);
  const draft={operator:'乙',reason:'短少',lines:[{...a,actual:0},{...b,balance:0,actual:0}]};
  let errors=0;
  try {postCount(db,draft)} catch(e){if(e.message.includes('已變動')) errors++}
  try {postCount(db,{...draft,reason:'',lines:draft.lines.slice(0,1)})} catch(e){if(e.message.includes('差異原因')) errors++}
  try {countValue({scale:1},'1.5')} catch(e){errors++}
  assert(errors===3&&before===JSON.stringify(db));
 }`);
});

test('主檔轉換可重複執行並保留單據與庫存，停用限制涵蓋歷史名稱',()=>{
 run(`{
  const db=seed(clock);
  const lot=db.lots.find(l=>l.vendor&&!SUPPLIERS.includes(l.vendor))||db.lots.find(l=>l.vendor);
  db.shipments[0].to='自訂配送點';
  delete db.suppliers;delete db.productionLines;delete db.customers;
  const untouched=JSON.stringify([db.lots,db.receipts,db.jobs,db.shipments]);
  migrateMasters(db);
  const once=JSON.stringify(db);
  migrateMasters(db);
  assert(JSON.stringify(db)===once);
  const customer=masterByName(db.customers,'自訂配送點');
  assert(customer.incomplete);
  const renamed=saveMaster(db,'customers',customer.id,{name:'更名配送點'});
  assert(renamed.id===customer.id&&renamed.aliases.includes('自訂配送點'));
  renamed.active=false;
  migrateMasters(db);
  assert(db.customers.filter(r=>r.aliases.includes('自訂配送點')).length===1);
  let blocked=false;
  const job=db.jobs.find(j=>available(db,j,today)>0);
  try {ship(db,job.batch,'自訂配送點',1,clock)} catch(e) {blocked=e.message.includes('已停用')}
  assert(blocked&&JSON.stringify([db.lots,db.receipts,db.jobs,db.shipments])===untouched);
  const supplier=masterByName(db.suppliers,lot.vendor);
  const renamedSupplier=saveMaster(db,'suppliers',supplier.id,{name:'更名供應商'});
  renamedSupplier.active=false;
  const previous=JSON.stringify(db);
  blocked=false;
  try {receipt(db,{code:lot.code,vendor:lot.vendor,batch:lot.batch,expiry:lot.expiry,qty:SCALE},clock)}
  catch(e) {blocked=e.message.includes('已停用')}
  assert(blocked&&JSON.stringify(db)===previous);
  db.productionLines.find(r=>r.id==='A').active=false;
  blocked=false;
  try {issue(db,lot.key,'A',SCALE,clock)} catch(e) {blocked=e.message.includes('已停用')}
  assert(blocked);
 }`);
});

test('第二階段轉換為舊單據回填主檔代碼，保留原始資料且可重複執行',()=>{
 run(`{
  const db=seed(clock);
  delete db.suppliers;delete db.productionLines;delete db.customers;
  for(const lot of db.lots) delete lot.supplierId;
  for(const row of db.receipts) {delete row.supplierId;delete row.vendor;}
  for(const row of db.shipments) delete row.customerId;
  for(const row of [...db.jobs,...db.issues]) delete row.lineName;
  db.shipments[0].to='歷史門市';
  findLot(db,'DEMO-RM-001').lines.X1=SCALE;
  const historical=structuredClone([db.lots,db.receipts,db.issues,db.jobs,db.shipments]);
  migrateMasters(db);
  const lot=findLot(db,'DEMO-RM-001');
  assert(inventoryPositions(db).some(r=>r.key===lot.key&&r.location==='X1'&&r.balance===SCALE));
  assert(lot.supplierId===masterByName(db.suppliers,lot.vendor).id);
  assert(db.receipts.find(r=>r.key===lot.key).supplierId===lot.supplierId);
  assert(db.shipments[0].customerId===masterByName(db.customers,'歷史門市').id);
  const snapshot=JSON.stringify(db);
  migrateMasters(db);
  assert(JSON.stringify(db)===snapshot);
  const result=structuredClone([db.lots,db.receipts,db.issues,db.jobs,db.shipments]);
  for(const group of result) for(const row of group) {delete row.supplierId;delete row.customerId;}
  assert(JSON.stringify(result)===JSON.stringify(historical));
 }`);
});

test('主檔選項過時或舊批次歸屬不明時拒絕過帳',()=>{
 run(`{
  const db=seed(clock),lot=findLot(db,'DEMO-RM-001');
  const supplier=masterByName(db.suppliers,lot.vendor);
  const availableJob=db.jobs.find(job=>available(db,job,today)>0);
  const customer=masterByName(db.customers,STORES[0]);
  customer.active=false;
  const line=db.productionLines.find(line=>line.id==='A');
  const args=argsFor('SF-RICE','A',1);
  const calc=calculate(db,args,today);
  line.active=false;
  const receiptEntry={code:lot.code,batch:lot.batch,qty:SCALE,expiry:lot.expiry,supplierId:supplier.id};
  const duplicated={...lot,key:lotKey(lot.code,lot.batch,'供應商舊名'),vendor:'供應商舊名',lines:{}};
  db.lots.push(duplicated);
  const before=JSON.stringify(db);
  const rejections=[
   [()=>receipt(db,receiptEntry,clock),'多筆舊庫存'],
   [()=>receipt(db,{...receiptEntry,supplierId:'SUP-GONE'},clock),'有效的供應商'],
   [()=>issue(db,lot.key,'A',SCALE,clock),'已停用'],
   [()=>finish(db,args,calc,clock),'已停用'],
   [()=>ship(db,availableJob.batch,'',1,clock,undefined,customer.id),'已停用']
  ];
  for(const [action,hint] of rejections) {
   let error='';
   try {action()} catch(e) {error=e.message;}
   assert(error.includes(hint));
  }
  assert(JSON.stringify(db)===before);
 }`);
});

test('到貨規則依開始日套用，跨午夜及寬限以台灣時間判定',()=>{
 run(`{
  const rules=normalizeArrivalRules([{label:'夜配',days:[3],start:'23:30',end:'00:15',grace:'10',travel:'30'}],'customers');
  const master={arrivalRules:rules},date='2026-12-09',slot=JSON.stringify(rules[0]);
  const window=chooseArrivalWindow(master,date,slot);
  assert(arrivalRulesOn(master,'2026-12-10').length===0);
  assert(taiMinute(window.end)==='2026-12-10T00:15');
  assert(taiMinute(windowDeadline(window))==='2026-12-10T00:25');
  assert(arrivalStatus(window,window.start-60000,'到貨')==='提前到貨');
  assert(arrivalStatus(window,windowDeadline(window)+59000,'到貨')==='準時到貨');
  assert(arrivalStatus(window,windowDeadline(window)+60000,'到貨')==='延遲到貨');
  assert(suggestedArrival(window,window.start-1800000)===window.start);
  let rejected=0;
  for(const rule of [{...rules[0],days:[]},{...rules[0],end:'23:30'},{...rules[0],grace:'1.5'}]) {
   try {normalizeArrivalRules([rule],'customers')} catch(e) {rejected++}
  }
  try {chooseArrivalWindow(master,'2026-12-10',slot)} catch(e) {rejected++}
  assert(rejected===4);
 }`);
});

test('新單據保留時段快照，舊單仍依 ETA，過期時段表單不寫入',()=>{
 run(`{
  const db=seed(clock),date='2026-12-09',now=parseTaipeiTime('2026-12-09T15:00','測試時間');
  const customer=masterByName(db.customers,STORES[0]);
  const supplier=masterByName(db.suppliers,SUPPLIERS[0]);
  const rule={label:'午間',days:[3],start:'15:00',end:'15:30',grace:'10',travel:'15'};
  customer.arrivalRules=normalizeArrivalRules([rule],'customers');
  supplier.arrivalRules=normalizeArrivalRules([rule],'suppliers');
  const r=receipt(db,{code:'RM-001',supplierId:supplier.id,batch:'ARRIVAL-TEST',expiry:date,qty:SCALE,
   arrivalDate:date,arrivalSlot:JSON.stringify(supplier.arrivalRules[0]),actualArrival:'2026-12-09T14:58'},now);
  assert(arrivalStatus(r.arrivalWindow,r.arrivedAt,'到貨')==='提前到貨');
  const job=db.jobs.find(j=>available(db,j,date)>0);
  const time=parseTaipeiTime('2026-12-09T23:59','測試時間');
  const scheduled={departure:'',eta:'2026-12-10T00:20',arrivalDate:date,arrivalSlot:JSON.stringify(customer.arrivalRules[0])};
  customer.arrivalRules=normalizeArrivalRules([{...rule,start:'23:45',end:'00:30'}],'customers');
  const before=JSON.stringify(db);
  let rejected=false;
  try {ship(db,job.batch,'',1,time,scheduled,customer.id)} catch(e) {rejected=e.message.includes('時段')}
  assert(rejected&&JSON.stringify(db)===before);
  scheduled.arrivalSlot=JSON.stringify(customer.arrivalRules[0]);
  const shipment=ship(db,job.batch,'',1,time,scheduled,customer.id);
  assert(deliveryStatus(shipment,windowDeadline(shipment.arrivalWindow)+60000)==='逾時未確認');
  const arrival=parseTaipeiTime('2026-12-10T00:40','測試時間');
  customer.arrivalRules=[];
  confirmDelivery(db,shipment.id,{arrived:taiMinute(arrival),signer:'測試員',note:''},arrival);
  assert(deliveryStatus(shipment)==='準時送達'&&shipment.eta<shipment.delivery.time);
  assert(deliveryStatus({eta:1,delivery:{time:2}})==='延遲送達');
 }`);
});

test('完整範例的跨夜收貨與站前夜配可追溯，保留原成品庫存',()=>{
 run(`{
  for(const clock of [Date.parse('2026-12-09T16:00:00Z'),Date.parse('2026-12-10T15:59:59Z')]) {
   const db=seed(clock);
   const chicken=findLot(db,'DEMO-RM-HIST-CHICKEN');
   const r=db.receipts.find(r=>r.key===chicken.key);
   const delayed=db.shipments.find(s=>s.batch==='DEMO-FG-003');
   const pending=db.shipments.find(s=>s.batch==='DEMO-FG-002');
   assert(taiDate(r.arrivalWindow.start)!==taiDate(r.arrivedAt));
   assert(r.arrivedAt-windowDeadline(r.arrivalWindow)===MINUTE);
   assert(delayed.delivery.time-deliveryDeadline(delayed)===30*MINUTE);
   assert(deliveryStatus(pending,clock)==='待送達');
   assert(available(db,findJob(db,'DEMO-FG-002'),taiDate(clock))===25);
   assert(jobAncestors(db,findJob(db,'DEMO-FG-003')).some(j=>j.picks.some(p=>p.key===chicken.key)));
  }
 }`);
});

run(`
 function scheduleFixture() {
  const db=seed(clock);
  const args={code:'SF-RICE',line:'A',qty:1000,operator:'測試員',plannedAt:clock-59000,minutes:2};
  const w=reserveWork(db,args,workPlan(db,args,clock),'甲',clock);
  const lot=findLot(db,'DEMO-RM-001');
  const act=(action,time=clock,reason='')=>changeWork(db,w.id,action,w.events.length,'乙',reason,time);
  return {db,w,lot,args,act};
 }
`);
test('排程預留不改帳面，試算與直接完工不能占用預留量，取消釋放',()=>{
 run(`{
  const {db,w,lot,args,act}=scheduleFixture();
  assert(w.id==='WO-20261209-001'&&lot.lines.A===8000*SCALE,'工單及帳面');
  const large={...args,qty:8000,expiry:today};
  const calc=calculate(db,large,today);
  assert(calc.rows[0].gap===1000*SCALE,'預留缺口');
  let rejected=false;
  try {finish(db,large,calc,clock)} catch(e){rejected=true;}
  assert(rejected,'避免重複用料');
  act('取消',clock,'改單');
  assert(!calculate(db,large,today).shortages&&lot.lines.A===8000*SCALE,'解除預留');
 }`);
});
test('同線衝突、實盤低於預留、配方異動及過期均攔截',()=>{
 for(const [command,error] of [
  ['workPlan(db,args,clock)',/重疊/],
  [`postCount(db,{operator:'甲',reason:'盤虧',lines:[{...lot,location:'A',scale:SCALE,balance:lot.lines.A,actual:0}]},clock)`,/預留/],
  ["item(db,args.code).output=2;act('開工')",/配方/],
  ["lot.expiry=today;act('開工',tomorrow)",/效期/],
  ["act('取消')",/原因/],
  ["workPlan(db,{...args,minutes:0},clock)",/正整數/],
  ["workPlan(db,{...args,plannedAt:clock-60000},clock)",/已過/]
 ]) assert.throws(()=>run(`{const {db,lot,args,act}=scheduleFixture();${command}}`),error);
});
test('加工跨午夜、暫停及還原後可確認一次，半成品入線邊，保留開工時收貨關聯',()=>{
 run(`{
  const {db,w,lot,act}=scheduleFixture();
  act('開工');
  assert(lot.lines.A===7000*SCALE&&reservations(db,'A').size===0,'開工扣料');
  act('暫停',clock+10000);
  act('恢復',clock+70000);
  db.receipts.push({key:lot.key,id:'LATER'});
  const restored=JSON.parse(JSON.stringify(db)),saved=restored.schedules[0];
  assert(workDue(saved)===clock+180000&&workStatus(saved,clock+179999)==='生產中','暫停不計時');
  assert(workStatus(saved,clock+180000)==='待確認完工'&&workStatus(saved,clock+1080000)==='逾時未確認','倒數之後待確認');
  const complete=t=>changeWork(restored,w.id,'確認完工',4,'乙','',t);
  for(const offset of [179999,180000,181000]){
   let done=false;
   try { complete(clock+offset);done=true; } catch(e) {}
   assert(done===(offset===180000),'提前或重複不得入庫');
  }
  const job=restored.jobs.at(-1);
  assert(job.batch==='SF-RICE-20261210-A-001'&&job.order===w.id&&job.expiry===taiDate(tomorrow),'完工配號');
  assert(!job.picks[0].receipts.includes('LATER')&&findLot(restored,job.batch).lines.A===1000*SCALE&&findLot(restored,lot.batch).lines.A===7000*SCALE,'扣料一次');
 }`);
});
test('加工中不可直接完工或重複開工，取消在製品不回庫',()=>{
 run(`{
  const {db,w,lot,args,act}=scheduleFixture();
  const count=db.jobs.length;
  act('開工');
  let blocked=0;
  try {finish(db,{...args,expiry:today},calculate(db,args,today),clock);} catch(e){blocked++;}
  try {changeWork(db,w.id,'開工',1,'甲','',clock);} catch(e){blocked++;}
  act('取消',clock,'全批報廢');
  assert(blocked===2&&db.jobs.length===count&&lot.lines.A===7000*SCALE&&w.state==='cancelled','報廢處理');
 }`);
});
