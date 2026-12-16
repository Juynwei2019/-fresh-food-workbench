# 鮮食工廠作業台｜關聯式資料庫規劃

**用途限定為設計討論。本專案不採用此資料庫。** 本文件以 [系統分析與規格](spec.md) 及 `fresh-food-workbench.html`（版本 `1b1a63b`）為對照。現有 HTML、瀏覽器帳號、localStorage、範例與發布方式均維持原狀。此處沒有建庫腳本、資料移轉或部署工作。

## 1. 範圍與讀法

假設另有一套單廠、多人共用的關聯式系統，以 PostgreSQL 型別說明。第 2 至 5 節涵蓋現有作業所需資料，另加入多人寫入所需的控制。第 6 節說明哪些結果可以查詢產生。第 7 節單列規格第 8 章尚未實作的食安擴充。客戶接單、採購、財務與跨廠調撥不在本次作業範圍。

| 要回答的問題 | 主要資料來源 |
| --- | --- |
| 某批白米在哪裡，還有多少？ | 批次、庫位、餘額及異動帳 |
| 一盒咖哩飯用到哪些供應商的原料？ | 實際完工、耗用批次、當次相關收貨，逐階回查半成品 |
| 雞腿肉有問題，哪些門市收到貨？ | 反向展開耗用，取得成品批次，再分列出貨與已簽收單 |
| 為何昨天判定遲到，今天修改時段後仍顯示遲到？ | 單據上的約定時段快照、實際事件時間與登錄時間 |
| 帳面與實盤為何不同？ | 盤點明細的前後數量、調整原因與過帳人 |

共規劃 **33 張核心表、13 張選配食安表與 5 個查詢檢視**。檢視不計入實體表數。

### 統一欄位約定

- 除標明主鍵（PK）的表外，每表有 `id UUID` 主鍵。箭頭表示外鍵（FK），預設連到目標主鍵。U 表示唯一限制，? 表示可空。主檔附建立、更新時間，交易經過帳表取得登錄人及時間。被交易引用的資料限制刪除，歷史單據保留原值。
- 代碼、批號、電話、統編及單號均為文字。狀態與類別採受限文字，開關為布林。日期用 DATE，時刻用 TIME，事件用 TIMESTAMPTZ，營業日一律由 Asia/Taipei 換算。所有快照在寫入後固定。
- 帳面量、異動、實盤、耗用與出貨採 BIGINT 最小單位。原料、包材、半成品倍率 10,000，成品倍率 1。倍率取自品項，已發生交易後禁止變更品類、基本單位與倍率。一般交易量須大於零，餘額與實盤可為零，差異及異動可帶正負號。每次合計先按單位與倍率換算，禁止將克與盒相加。
- 以資料庫唯一鍵、外鍵、檢查限制處理單列規則。跨表的類別一致、狀態轉換、完整過帳及防循環由交易程序與提交前約束共同檢查。

## 2. 帳號、主檔與到貨約定

| 表名 | 每列代表及主要欄位 | 關聯與限制 |
| --- | --- | --- |
| `users` | 操作帳號 username、display_name、password_hash、active、password_changed_at | U(username)。雜湊欄包含演算法、參數及隨機鹽。不得保存明碼或直接沿用本機帳密 |
| `roles` | 角色 code、name | U(code)，如資材、生產、出貨、品保、管理。功能授權以固定角色矩陣定義 |
| `user_roles` | user_id → users、role_id → roles、granted_at | PK(user_id, role_id)，多人多角色 |
| `audit_events` | actor_id? → users、occurred_at、action、entity_type、entity_key、changes、outcome | 登入、權限、主檔改動及補登的稽核事件。目標為文字識別，changes 用 JSONB，排除密碼、憑證與非必要個資 |
| `masters` | 共同身分 kind、code、active、incomplete | U(kind, code)，種類為供應商、產線、收貨對象。固定代碼不可重配。另設 U(id, kind) 供複合外鍵 |
| `master_names` | master_id、kind、name、is_current | (master_id, kind) → masters(id, kind)。同種類現名與歷史名共用 U(kind, lower(name))。每個身分恰一現名，恢復舊名時切換標記 |
| `suppliers` | PK master_id → masters、category?、tax_id?、registration?、contact?、phone?、emergency?、address? | 供應商專屬資料，registration 為食品業者登錄字號 |
| `customers` | PK master_id → masters、category?、store_code?、channel?、area?、address?、contact?、phone?、emergency? | 門市或其他收貨對象，按固定身分彙總 |
| `production_lines` | PK master_id → masters、area?、category?、manager?、shift?、capacity? | 代碼首字為大寫英文，限大寫英數 1 至 12 碼，排除 WH、PK、FG。產能保留含單位文字 |
| `arrival_rules` | master_id → masters、label、start_time、end_time、grace_min、travel_min | 僅供應商或收貨對象。U(master_id, lower(label))。起迄不同，寬限 0–720 分，車程 0–1440 分，供應商車程為 0 |
| `arrival_rule_days` | rule_id → arrival_rules、weekday | PK(rule_id, weekday)，0 為週日，至 6 為週六，每個時段至少一天 |
| `arrival_windows` | 單次約定 master_id → masters、label、starts_at、ends_at、grace_min、travel_min | 每筆快照只屬於一張收貨或出貨單，對象須一致。保留實際日期與跨日終點，無須讀回可變規則 |

每個 masters 身分恰有一筆對應種類的專屬資料。新交易核對啟用狀態，停用不影響舊單。時段按開始日星期選擇，結束早於開始即跨日。有規則時必須選當日適用時段。建議出貨區間等於約定起迄各減車程。多人角色與稽核屬假設設計，現行本機登入仍只保存單一帳號。登入狀態及訪客範例不入業務表。

## 3. 品項、配方與批次

| 表名 | 每列代表及主要欄位 | 關聯與限制 |
| --- | --- | --- |
| `units` | 基本單位 code、name | U(code)，如 g、盒、組 |
| `items` | code、name、kind、unit_id → units、scale、shelf_days?、active | U(lower(code))。四種品類，保存天數 1–3650 |
| `bom_versions` | parent_id → items、revision、standard_output、published_at、retired_at? | U(parent_id, revision)，母件限成品或半成品，同時最多一版生效，標準產出為正 |
| `bom_components` | bom_id → bom_versions、child_id → items、net_qty、loss_pct | PK(bom_id, child_id)，淨量為正，損耗率介於 0（含）與 100（不含） |
| `locations` | code、kind、line_id? → production_lines | U(code)，WH 原料庫、PK 包材庫、FG 成品庫，另每線一庫位，僅線邊必填且唯一關聯產線 |
| `lots` | item_id → items、batch_no、supplier_id? → suppliers、expires_on?、legacy_key?、identity_state | 外購批必有供應商，自製批不得有供應商。缺效期只允許舊成品，補登需稽核。舊鍵非空時唯一 |
| `lot_expiry_entries` | lot_id → lots、expires_on、entered_by → users、entered_at | U(lot_id)，舊成品首次補登與 lots 同步寫入，日期不得早於完工日 |

配方三個數量與比例欄位採 NUMERIC(28,8)。發布版至少一個子件，鎖定配方圖後檢查直接及間接循環，修改另建版本。子件需求為母件需求 ÷ 標準產出 × 子件淨量 ÷（1 − 損耗率 ÷ 100）。合併同品項後才進位。原料與半成品向上取到四位小數，包材向上取整供參考，完工不扣包材。半成品按實際批次供料，生產成品時不重扣其底層原料。

**批號識別**採兩組條件唯一索引。正常外購批用 (item_id, supplier_id, batch_no)，保留大小寫、前導零及符號，只去首尾空白。自製批用完整 batch_no 唯一。分次收貨共用批次且效期一致，供應商改名不換批。若舊鍵對應多筆同身分批次，以不同 UUID 保留並標為待核對，排除於正常外購唯一索引之外。存在歧義時鎖住該組合並拒絕追加收貨，不能任選一筆。查詢另用 lower(batch_no)，不可拿搜尋值當庫存鍵。

## 4. 單據與追溯關聯

| 表名 | 每列代表及主要欄位 | 關聯與限制 |
| --- | --- | --- |
| `number_counters` | series、business_date、scope_key、last_no | PK(series, business_date, scope_key)。一般單使用固定空字串範圍，完工使用品項與產線的固定識別組合 |
| `postings` | kind、document_no、posted_at、posted_by → users、request_id、payload_hash | U(document_no)、U(request_id)。每次庫存過帳一筆，恰有一筆同類業務主單。相同請求重送回傳原結果，內容不同拒絕 |
| `receipts` | PK posting_id → postings、lot_id → lots、supplier_name、qty、arrived_at?、window_id? → arrival_windows | 一單一外購批。供應商取批次，保留收貨當時名稱。實到留空預設過帳時間，舊單未知可空 |
| `issues` | PK posting_id → postings、lot_id → lots、line_id → production_lines、line_name、qty | 一單一原料或包材批，來源依品類，目的為該產線 |
| `jobs` | PK posting_id → postings、output_lot_id → lots、bom_id? → bom_versions、line_id → production_lines、line_name、qty | U(output_lot_id)。每張工單一次完工，單號取 postings。配方母件等於產出品，只有舊單無版本可空 |
| `job_picks` | job_id → jobs、input_lot_id → lots、qty | U(job_id, input_lot_id)。一列為該工單實耗的一批原料或半成品，來源須為同線 |
| `pick_receipts` | pick_id → job_picks、receipt_id → receipts | PK(pick_id, receipt_id)，同一批次且完工時已登錄的相關收貨。半成品改由來源工單回查 |
| `shipments` | PK posting_id → postings、lot_id → lots、customer_id → customers、customer_name、qty、departed_at、eta?、window_id? → arrival_windows | 一單一成品批及一對象，同批可多單。舊單可缺 ETA |
| `deliveries` | PK shipment_id → shipments、delivered_at、signer、note?、confirmed_at、confirmed_by → users | 每張出貨單最多簽收一次，不再扣庫存 |
| `stock_counts` | PK posting_id → postings、operator_name、reason? | 一張盤點單可跨庫位，有任一差異時必填原因 |
| `count_lines` | count_id → stock_counts、location_id → locations、lot_id → lots、book_qty、actual_qty、delta、item_code、batch_no、supplier_name?、scale | U(count_id, location_id, lot_id)。差異由實盤減帳面產生，保存盤點當時識別資料 |
| `disposals` | PK posting_id → postings、location_id → locations、lot_id → lots、action、qty、operator_name、reason | 過期原料庫及包材庫可退貨或報廢，線邊及成品庫只可報廢 |

所有指向業務主單的外鍵均連到其 posting_id。完工的產出批號存在 lots，工單號為 `WO-完工批號`。按實際過帳的台灣日期鎖定流水列後遞增，至少補三碼。自動收貨批號 LOT、收貨 RCV、領料 ISS、出貨 SHP、盤點 CNT、處置 DSP 各自使用 `前綴-YYYYMMDD-NNN`。自製批用 `品號-YYYYMMDD-產線-NNN`。預覽不占號。舊單保留原號，缺號僅用內部鍵識別，舊單例外允許 document_no 為空。

**實耗與收貨的差別**　假設白米同批收貨兩次，工單耗用 600 g，只寫一筆 600 g 的 job_picks，另寫兩筆 pick_receipts。完工後第三次收貨不回填前一工單。不可將兩張收貨單各算 600 g，也不能推定實際取自哪張單。

## 5. 庫存帳與交易邊界

| 表名 | 每列代表及主要欄位 | 關聯與限制 |
| --- | --- | --- |
| `stock_movements` | posting_id → postings、seq、location_id → locations、lot_id → lots、delta、balance_after | PK(posting_id, seq)。只追加，異動後不得負數。零異動僅限相符盤點 |
| `stock_balances` | location_id → locations、lot_id → lots、qty、version | PK(location_id, lot_id)。可由異動帳重建的即時餘額，保留零餘量列，供盤點與鎖定 |

| 過帳事件 | 同一交易內寫入的異動 |
| --- | --- |
| 收貨 | WH 或 PK 增加收貨量 |
| 領料 | 原庫減量、同批指定線等量增加，兩筆合計為零 |
| 完工 | 各實耗批於該線減量，半成品入該線，成品入 FG |
| 出貨 | FG 減量。送達確認只新增 deliveries |
| 盤點 | 每筆已填列寫入差異，零也留紀錄。空白略過，不新增庫位批次組合 |
| 處置 | 指定庫位與批次減量，不改歷史收貨或完工量 |

1. 伺服端依請求識別去重，按固定順序鎖定相關主檔、批次與餘額。完工採可序列化交易或鎖定整個產線品項範圍，避免新領入的早效批被漏掉。發生衝突時重新驗證。
2. 以最新資料重查啟用狀態、效期與餘額。到期當天有效，次日台灣零時起不可領用、投入或出貨。缺效期可用量為零。完工效期預設當日加保存天數減一，未設定以一天計，不能早於完工日。
3. 完工依效期、批號、供應商、批次 ID 排序跨批分配。缺料整筆失敗。若與預覽的批次或數量不同，回傳新舊分配，等待重新確認。盤點核對所有已填列的原餘額與版本，重複、消失、變動或全空都拒絕。
4. 在同一交易取號、建立單據與明細、寫異動、更新餘額及版本。任何一步失敗全數回滾。禁止直接改餘額。定期按庫位與批次比對異動總和及餘額，盤點差異只計一次。
5. 完工時間 ≤ 實際出貨 ≤ 出貨登錄，預計送達 ≥ 實際出貨。實際出貨 ≤ 實際送達 ≤ 確認登錄。以出貨單主鍵限制重複簽收。簽收與稽核在同一交易完成。

## 6. 查詢、索引與不必落表的結果

### 6.1 追溯路徑

```mermaid
erDiagram
  suppliers o|--o{ lots : supplies
  items ||--o{ lots : identifies
  lots ||--o{ receipts : received
  receipts ||--o{ pick_receipts : related
  job_picks ||--o{ pick_receipts : snapshot
  lots ||--o{ job_picks : consumed
  jobs ||--|{ job_picks : uses
  lots ||--o| jobs : produced_by
  lots ||--o{ shipments : shipped
  customers ||--o{ shipments : receives
  shipments ||--o| deliveries : confirmed
  locations ||--o{ stock_balances : holds
  lots ||--o{ stock_balances : stored
```

- **查成品來源**　從 lots 找 jobs.output_lot_id，逐筆讀取 job_picks。原料連到 pick_receipts 及 receipts，半成品再以其批次找上一張工單。顯示實際投入，不套用最新版配方。
- **查原料流向**　由 job_picks.input_lot_id 取得工單及產出批，遇半成品繼續往下，最後連到 shipments、customers、deliveries。保留每條途徑供明細展開，彙總前依成品批 ID、出貨單 ID 分別去重。兩張相同數量的單仍須各計一次。
- **查門市**　按 customer_id 找出貨單，再回查各批來源。歷史名稱可搜尋，單據顯示原名。已出貨和已確認送達分列。已出清仍可從單據查詢。關鍵字只用來列候選，選定批次 ID 後再展開。
- **防止錯誤遞迴**　投入自製批須已完工且不可為本次產出。逐路徑記錄已訪批次，發現迴圈即停止該路徑並列為資料異常。

### 6.2 建議檢視與索引

| 查詢檢視（不另存交易） | 計算方式 | 主要索引 |
| --- | --- | --- |
| `v_available_stock` | 帳面量與有效可用量分列。剩 0–7 日標即期，過期或缺效期且有餘量列待處理 | lots(item_id, expires_on, batch_no)、stock_balances(lot_id, location_id)、各庫位正餘量條件索引 |
| `v_stock_history` | 由庫位、批次及過帳單主鍵查原單，跨庫移轉分列 | stock_movements(location_id, lot_id, posting_id)、postings(posted_at) |
| `v_trace_edges` | 每筆實耗串接投入與產出批次，支援雙向遞迴 | job_picks(input_lot_id, job_id)、jobs 唯一產出鍵、receipts(lot_id)、pick_receipts(receipt_id) |
| `v_delivery_status` | 按分鐘比較實際送達或現在時間與時段結束加寬限。等於期限仍準時。無時段用 ETA，兩者皆無只列確認狀態 | shipments(customer_id, departed_at)、shipments(lot_id)、deliveries(delivered_at) |
| `v_exceptions` | 合併過期、缺效期、逾時未確認及延遲送達。近七日依實際送達的台灣日期統計 | lots(expires_on)、arrival_windows(ends_at)、shipments(eta) |

完整批號查詢使用 lower(batch_no) 表達式索引，含任意片段的關鍵字搜尋可按資料量另評估 trigram 索引。其他外鍵依反查頻率補索引。看板、追溯圖、試算缺口、CSV、盤點草稿與頁面篩選不設獨立表。包材有收領紀錄，現行完工沒有包材實耗，不能用領入產線推定某成品批使用了哪一批餐盒。

## 7. 選配食安擴充

下表對應規格第 8.1 至 8.3 節的延伸構想，**不屬於現行功能**。若另案採用，先決定是否必須追到單次收貨。只在 lots 增加「合格」開關無法處理同批分次驗收。

| 表名 | 主要欄位與關聯 | 判定或用途 |
| --- | --- | --- |
| `supplier_item_specs` | supplier_id → suppliers、item_id → items、revision、temperature_zone、min_c、max_c、min_days、required_docs、valid_from、valid_to? | U(供應商, 品項, 版本)，驗收條件生效區間不得重疊 |
| `supplier_certificates` | supplier_id → suppliers、certificate_no、type、issued_on、expires_on、evidence_ref | 依證書效期提醒 |
| `supplier_reviews` | supplier_id → suppliers、reviewed_on、grade、reviewer_id → users、note | 保留各次評鑑 |
| `inbound_appointments` | supplier_id → suppliers、item_id → items、starts_at、ends_at、expected_qty、status | 一筆預約一個品項，收貨單可選填 appointment_id 指向本表。按約定日列出預計到貨及尚未到貨量 |
| `receipt_inspections` | receipt_id → receipts、spec_id → supplier_item_specs、vehicle_c、item_c、clean_ok、package_ok、appearance_ok、odor_ok、docs_ok、result、inspector_id → users、checked_at | 每次驗收或複驗一筆，保留當時標準版本及實測值 |
| `stock_segments` | lot_id → lots、receipt_id? → receipts、job_id? → jobs | 每筆外購收貨或自製完工形成一個來源，兩者必選其一且各自唯一，來源批次一致 |
| `quality_decisions` | posting_id → postings、segment_id → stock_segments、location_id → locations、inspection_id? → receipt_inspections、from_status、to_status、qty、reason、approved_by → users | 待驗、隔離、放行、不合格按量轉移。退貨或報廢另連原處置單，避免重扣 |
| `line_item_permissions` | line_id → production_lines、item_id → items、active | PK(line_id, item_id)，限制允許生產的品項 |
| `line_safety_specs` | line_id → production_lines、revision、zone、allergens、min_c、max_c、clean_interval_min、changeover_required | U(產線, 版本)，界定生熟區、過敏原與清潔條件 |
| `line_checks` | spec_id → line_safety_specs、check_type、measured_c?、result、state_after、checked_by → users、checked_at、note | 清潔、設備、開線及封鎖事件。最新有效狀態決定能否作業 |
| `customer_item_specs` | customer_id → customers、item_id → items、revision、route、temperature_zone、min_c、max_c、min_days、signature_required、temp_required、split_allowed、valid_from、valid_to? | U(收貨對象, 品項, 版本)，出貨單另引用當時有效版本 |
| `delivery_inspections` | shipment_id → deliveries、accepted_qty、rejected_qty、item_c?、package_ok、reject_reason?、result、checked_at | 每次簽收的驗收結果，非負且合計不得超過出貨量，差額待釐清 |
| `rejection_actions` | inspection_id → delivery_inspections、qty、action、reason、handled_by → users、handled_at、posting_id? → postings | 累計處理量不超過拒收量，退回實物另作隔離入帳，不自動恢復可售量 |

若啟用上述分量管控，須把餘額主鍵改為「庫位、來源段、品質狀態」，異動、盤點列、耗用分配及處置都要保存同一粒度。原批次餘額改由加總取得，不能同時維護兩套總量。品質轉移在同一過帳內一減一增，增列品質轉移與拒收回庫的過帳種類。只有已放行、未過期數量可用，盤盈不能解除隔離。歷史上只有批次資訊時不推造驗收或分配紀錄。

## 8. 設計驗收情境

以下為假設資料庫的驗收條件，尚未建庫或執行測試。

| 情境 | 預期結果 |
| --- | --- |
| 兩家供應商交付同品號同批號，甲商改名再交一次 | 兩個批次，甲商兩張收貨單保留各自名稱。若效期不同則拒絕追加 |
| A 線 100 盒需白米 9,600 g、餐盒 102 組，原有 8,000 g | 領 1,000 g 後仍缺 600 g，再領足可完工。白米合計扣 96,000,000 記帳單位，餐盒不扣 |
| 同一原料經半成品及直接投料進入同一成品 | 可展開兩條路徑，成品批數和各出貨單只計一次 |
| 100 盒先出 20，再出 81，或兩人同時各搶最後 80 盒 | 超量單拒絕，兩筆競爭最多成功一筆。餘額不為負，出清後仍可查單 |
| 盤點預覽後有一列被領用，另一列已填零 | 整單拒絕，零值列也不能先過帳。重新核對後重送同一成功請求不重複扣庫 |
| 約定週五 23:00 至次日 01:00，寬限 10 分鐘 | 週六 01:10 準時，01:11 延遲。更改主檔不影響原判定 |
| 食安擴充下同批兩次各收 500 g，僅一筆放行 | 帳面 1,000 g、可用 500 g，隔離部分不可被領用 |
