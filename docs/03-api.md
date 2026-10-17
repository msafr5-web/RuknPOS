# 03 — هيكل الـ APIs للعمليات الحساسة

> REST/JSON، موثّق بـ OpenAPI 3.1 (يُولَّد من الكود في `packages/contracts`). هذا المستند يحدد العقد والقواعد؛ لا يُكرر كل حقل من المخطط.

---

## 1. قواعد عامة (تنطبق على كل الـ endpoints)

| القاعدة | التفاصيل |
|--------|---------|
| المسار | `/v1/{module}/{resource}` — الإصدار في المسار؛ تغيير كاسر = `/v2` |
| المصادقة | لوحة الإدارة: `Bearer <JWT>` (OIDC). الأجهزة: `Bearer <device_token>` + هيدر `X-User-Pin-Session` لجلسة الكاشير. الخارجي: OAuth2 Client Credentials بنطاقات (`scopes`) |
| سياق المستأجر | يُستخرج من التوكن فقط (`tid`) — **لا يُقبل `tenant_id` من جسم الطلب أبداً** |
| الفرع | `X-Branch-Id` للعمليات الفرعية، ويُتحقق أنه ضمن `user_branch_access` |
| Idempotency | **إلزامي** لكل POST مالي: هيدر `Idempotency-Key: <uuid>` يُحفظ 7 أيام؛ نفس المفتاح + نفس الجسم = نفس الرد؛ نفس المفتاح + جسم مختلف = `409 IDEMPOTENCY_MISMATCH` |
| التزامن | الموارد القابلة للتعديل تُرجع `ETag: "<version>"`؛ التعديل يتطلب `If-Match` وإلا `428`؛ تعارض = `412 VERSION_CONFLICT` |
| المعرّفات | العميل يرسل `id` (UUIDv7) عند الإنشاء — يسمح بالإنشاء أوفلاين ثم الإرسال دون تكرار |
| المبالغ | سلاسل نصية عشرية `"115.0000"` لا أرقام float؛ والعملة صريحة |
| اللغة | `Accept-Language: ar|en` للرسائل والأسماء المترجمة |
| الترقيم | Cursor: `?limit=50&cursor=<opaque>` → `{ data: [], next_cursor }` |
| الأخطاء | RFC 9457 Problem Details (انظر §8) |
| حدود المعدل | لكل جهاز 120 طلب/ثانية بيع، لكل عميل API حسب `rate_limit_per_min`؛ `429` + `Retry-After` |

---

## 2. المبيعات (Sales)

### 2.1 الطلبات
| Method | Path | الصلاحية | الوصف |
|--------|------|---------|-------|
| POST | `/v1/sales/orders` | `sales.pos.create` | إنشاء طلب (سفري/محلي/توصيل/حجز) |
| GET | `/v1/sales/orders?status=open&table_id=` | `sales.orders.view` | الطلبات المفتوحة |
| GET | `/v1/sales/orders/{id}` | `sales.orders.view` | تفاصيل + ETag |
| POST | `/v1/sales/orders/{id}/lines` | `sales.pos.edit` | إضافة سطور |
| PATCH | `/v1/sales/orders/{id}/lines/{lineId}` | `sales.pos.edit` | تغيير الكمية/الملاحظة |
| POST | `/v1/sales/orders/{id}/lines/{lineId}/void` | `sales.pos.void_line` (+ `void_after_fire` إذا أُرسل للمطبخ) | حذف سطر مع السبب، وهل يُعتبر هالكاً |
| POST | `/v1/sales/orders/{id}/fire` | `sales.pos.edit` | إرسال للمطبخ (`{ course?: n, line_ids?: [] }`) — إنزال الطلبات المتأخرة |
| POST | `/v1/sales/orders/{id}/hold` · `/resume` | `sales.pos.hold` | تعليق واسترجاع |
| POST | `/v1/sales/orders/{id}/move-table` | `sales.tables.move` | `{ to_table_id, to_section_id }` تغيير القسم |
| POST | `/v1/sales/orders/merge` | `sales.tables.merge` | `{ target_order_id, source_order_ids[] }` دمج الطاولات |
| POST | `/v1/sales/orders/{id}/split` | `sales.pos.split` | `{ parts: [{ line_ids, qty_map }] }` تقسيم الحساب |
| POST | `/v1/sales/orders/{id}/discounts` | `sales.pos.discount` + سقف | `{ input_type: "pct"|"amount_incl_tax", value, reason, approver_pin? }` |
| POST | `/v1/sales/orders/{id}/coupon` | `sales.pos.coupon` | `{ code }` |
| POST | `/v1/sales/orders/{id}/pay` | `sales.pos.pay` | الدفع وإصدار الفاتورة (انظر 2.2) |
| POST | `/v1/sales/orders/{id}/cancel` | `sales.pos.cancel` | إلغاء طلب لم يُفوتر |

**مثال — إنشاء طلب توصيل:**
```http
POST /v1/sales/orders
Idempotency-Key: 0192f1c8-7a2e-7c3d-9b1a-5e2f8c4d6a10
X-Branch-Id: 0192e0aa-...

{
  "id": "0192f1c8-7a2e-7000-8000-000000000001",
  "channel_id": "…own_delivery…",
  "order_type": "delivery",
  "customer": { "id": "…" },                      // أو { "phone": "+9665…", "name": "…" } لإنشاء سريع
  "address": { "id": "…" },                       // أو عنوان جديد يُضاف لسجل العميل
  "lines": [
    { "id": "…", "item_id": "…", "size_id": "…", "qty": "2",
      "modifiers": [{ "modifier_id": "…", "qty": 1 }], "notes": "بدون سكر" }
  ],
  "scheduled_for": null,
  "sales_rep_id": null,
  "opened_at": "2026-10-17T13:02:11+03:00"
}
```
**الرد `201`:** الطلب محسوباً بالكامل من محرك التسعير (`subtotal_excl, discount_total, fee_total, vat_total, grand_total` + `lines[].tax_breakdown`) + `ETag`.

### 2.2 الدفع وإصدار الفاتورة (العملية الأكثر حساسية)
```http
POST /v1/sales/orders/{id}/pay
Idempotency-Key: …
If-Match: "7"

{
  "invoice": {
    "id": "…uuidv7…",
    "zatca_kind": "simplified",                    // "standard" للـ B2B (يتطلب عميل بـ VAT + عنوان)
    "line_ids": null                                // null = كل الطلب، أو جزء للتقسيم
  },
  "payments": [
    { "id": "…", "payment_method_id": "…cash…", "amount": "50.0000", "tendered": "100.0000" },
    { "id": "…", "payment_method_id": "…mada…", "amount": "65.0000",
      "terminal": { "auth_code": "123456", "card_scheme": "mada", "last4": "4242", "rrn": "…" } }
  ],
  "loyalty": { "redeem_points": "0", "customer_id": "…" },
  "deliver_receipt": [{ "channel": "whatsapp", "to": "+9665…" }],
  "print": { "copies": 1, "paper_width": 80 }
}
```
**التحقق على الخادم (بالترتيب، داخل معاملة واحدة):**
1. `If-Match` = نسخة الطلب الحالية؛ الطلب ليس `closed/voided`.
2. إعادة حساب الإجماليات بمحرك التسعير ومقارنتها بما يتوقعه العميل (`expected_total` اختياري) — اختلاف = `422 TOTAL_MISMATCH` (يعني أن الجهاز يملك بيانات أسعار قديمة).
3. Σ المدفوعات ≥ الإجمالي (أو الباقي آجل إن كان للعميل `credit_limit` يكفي ← `payment_status=credit`).
4. الصندوق (`cash_session`) مفتوح، واليوم التشغيلي مفتوح.
5. B2B: العميل لديه رقم ضريبي صالح (15 رقماً يبدأ وينتهي بـ 3) وعنوان وطني.
6. إصدار الفاتورة: ترقيم الجهاز، ICV، PIH، XML، الهاش، التوقيع، QR (انظر [04 §5](04-algorithms.md#5-توليد-الفاتورة-الإلكترونية-zatca)).
7. كتابة: `invoices`, `invoice_lines`, `payments`, تحديث الطلب، `outbox(invoice.issued)`.
8. COMMIT ← ثم (غير متزامن): الترحيل المحاسبي، خصم المخزون، الولاء، الإرسال لـ ZATCA، الإيصال الإلكتروني.

**الرد `201`:**
```json
{
  "invoice": { "id": "…", "invoice_no": "R01-000123", "icv": 123, "zatca_kind": "simplified",
               "grand_total": "115.0000", "vat_total": "15.0000",
               "qr_tlv_base64": "AQ…", "zatca_status": "pending" },
  "change_due": "50.0000",
  "order": { "id": "…", "status": "closed", "version": 8 }
}
```

> **ملاحظة أوفلاين:** في التشغيل الطبيعي **الجهاز** هو من يُصدر الفاتورة ويوقّعها محلياً، ثم يرسلها عبر `/v1/sync/push` كعملية `invoice.issue` تحمل XML الموقّع جاهزاً. الخادم يتحقق (الهاش، تسلسل ICV، PIH، الإجماليات) ويقبلها كما هي — **لا يُعيد ترقيمها ولا توقيعها**. endpoint `/pay` الأعلى يُستخدم لأجهزة EGS السحابية (البيع المباشر، الكشك، الويب).

### 2.3 المرتجعات والإشعارات
| Method | Path | الوصف |
|--------|------|-------|
| POST | `/v1/sales/invoices/{id}/credit-notes` | `{ id, reason, lines: [{ invoice_line_id, qty }], refund_payments: [...], restock: true }` — مرتجع كلي/جزئي (`doc_type=credit_note`, نوع 381) |
| POST | `/v1/sales/invoices/{id}/debit-notes` | إشعار مدين (383) |
| POST | `/v1/sales/invoices/{id}/reprint` | `{ copies, paper_width: 57|80 }` — يزيد `printed_count` ويطبع "نسخة" |
| POST | `/v1/sales/invoices/{id}/send` | `{ channel: sms|email|whatsapp, to }` |
| GET | `/v1/sales/invoices/{id}/xml` · `/pdf` | المستند الإلكتروني |

### 2.4 الصندوق والوردية واليوم
| Method | Path | الصلاحية | الوصف |
|--------|------|---------|-------|
| POST | `/v1/sales/cash-sessions` | `sales.cash.open` | فتح صندوق للمستخدم على الجهاز `{ opening_float }` |
| POST | `/v1/sales/cash-sessions/{id}/movements` | `sales.cash.pay_in_out` | إيداع/صرف/فتح درج بدون بيع |
| POST | `/v1/sales/cash-sessions/{id}/close` | `sales.cash.close` | `{ counted: { method_id: amount }, denominations }` — **جرد أعمى**: الكاشير لا يرى المتوقع قبل الإدخال إلا بصلاحية `sales.cash.view_expected` |
| GET | `/v1/sales/cash-sessions/{id}/report` | `sales.cash.report` | تقرير الصندوق: المستحق من البرنامج مقابل المستلم من الكاشير والفرق لكل طريقة دفع |
| POST | `/v1/sales/business-days/{id}/close` | `sales.day.close` (+ `close_multiple` إن كان ليس الأول اليوم) | يرفض إذا وُجدت صناديق مفتوحة أو طلبات معلّقة (أو يُرحّلها لليوم التالي حسب الإعداد `carry_open_orders`) |
| GET | `/v1/sales/business-days?date=` · `/{id}/report` | `sales.day.report` | طباعة يوم سابق مغلق (من `summary` المجمّد) |

### 2.5 الحجوزات (Scheduled orders)
`POST /v1/sales/orders` بـ `status: "scheduled"`, `scheduled_for`, `schedule_expires_at`, و `payments` بنوع `deposit` (دفعة مقدمة) أو بدون (آجل).
`PATCH /v1/sales/orders/{id}` للتعديل في أي وقت قبل التحضير. الـ Scheduler يُطلق `order.schedule_due` قبل الموعد بـ `prep_minutes` ويُرسل للمطبخ، و `order.schedule_expired` عند الانتهاء دون استلام (سياسة الدفعة المقدمة من الإعدادات).

---

## 3. التوصيل والسائقين

| Method | Path | الوصف |
|--------|------|-------|
| GET | `/v1/delivery/board?branch_id=` | لوحة المتابعة: كل التوصيلات بحالتها + السائقين ومواقعهم (WebSocket: `delivery.board.{branch}`) |
| POST | `/v1/delivery/dispatch/suggest` | `{ delivery_ids? }` → مقترح الإسناد والتجميع (انظر 04 §4) |
| POST | `/v1/delivery/trips` | `{ driver_id, delivery_ids[], route? }` إسناد يدوي أو تأكيد المقترح |
| POST | `/v1/delivery/trips/{id}/reassign` | نقل الرحلة لسائق آخر |
| **Driver App** | | |
| POST | `/v1/driver/shift/start` · `/end` | |
| POST | `/v1/driver/locations` | دفعة نقاط `{ points: [{ t, lat, lng, speed, heading, acc }] }` (تُخزن محلياً وتُرسل كل 10–15 ث) |
| POST | `/v1/driver/trips/{id}/accept` · `/pickup` | |
| POST | `/v1/driver/deliveries/{id}/arrived` · `/delivered` · `/failed` | `delivered`: `{ collected_amount, method_id, proof }` |
| **شاشة حساب السائقين** | | |
| GET | `/v1/delivery/drivers/{id}/custody` | الطلبات المسلّمة غير المسوّاة + المبلغ المتوقع |
| POST | `/v1/delivery/drivers/{id}/settlements` | `{ delivery_ids[], received_cash, cash_session_id }` → إنهاء الطلبات وتسجيل الفرق |

---

## 4. المخزون

| Method | Path | الوصف |
|--------|------|-------|
| GET | `/v1/inventory/stock?warehouse_id=&item_id=&below_min=true` | الاستعلام الفوري + حد الطلب، بوحدة يختارها المستخدم |
| GET | `/v1/inventory/items/{id}/moves?from=&to=` | حركة صنف |
| POST | `/v1/inventory/adjustments` | `kind: opening | qty | cost` (الأرصدة الافتتاحية = opening) |
| POST | `/v1/inventory/purchase-invoices` → `/{id}/post` | مسودة ثم ترحيل (الترحيل يُنشئ الحركات والقيد ذرّياً) |
| POST | `/v1/inventory/purchase-invoices/{id}/returns` | مرتجع مشتريات |
| POST | `/v1/inventory/supplier-payments` | سند صرف مع توزيع على الفواتير |
| POST | `/v1/inventory/stock-requests` → `/{id}/approve` | طلبية بضاعة |
| POST | `/v1/inventory/transfers` → `/{id}/ship` → `/{id}/receive` | `pricing_basis: cost | sale_price`؛ الاستلام الجزئي يسجل الفرق كـ "فاقد نقل" |
| POST | `/v1/inventory/production-orders` → `/{id}/complete` | `{ actual_qty, actual_components? }` |
| POST | `/v1/inventory/waste` | هالك/تالف |
| POST | `/v1/inventory/counts` → `/{id}/lines` (PUT دفعات) → `/{id}/post` | الجرد: snapshot ثم إدخال (أكثر من وحدة) ثم ترحيل الفروقات |
| GET | `/v1/inventory/recipes/{item_id}/cost` | تكلفة الوصفة الحالية مفصلة لكل مكون (نظرية) |

**قاعدة:** كل endpoint يغيّر الكميات **لا يكتب في `stock_balances` مباشرة** — يستدعي `StockLedger.post(moves[])` الوحيد المسموح له، والذي يقفل الصفوف المعنية بـ `SELECT … FOR UPDATE` بترتيب ثابت (`warehouse_id, item_id`) لتفادي Deadlock.

---

## 5. الحسابات

| Method | Path | الوصف |
|--------|------|-------|
| GET/POST | `/v1/accounting/accounts` | شجرة الحسابات (لا حذف لحساب عليه حركات — تعطيل فقط) |
| POST | `/v1/accounting/journal-entries` | قيد يدوي (مسودة) `{ entry_date, lines: [{ account_id, debit|credit, cost_center_id, party }] }` |
| POST | `/v1/accounting/journal-entries/{id}/post` | ترحيل (يرفض إن الفترة مغلقة أو غير متوازن) |
| POST | `/v1/accounting/journal-entries/{id}/reverse` | عكس (القيود المرحّلة لا تُعدّل) |
| POST | `/v1/accounting/periods/{id}/close` | إغلاق فترة |
| GET | `/v1/accounting/reports/{report}` | `ledger`, `trial-balance`, `income-statement`, `balance-sheet`, `cash-flow`, `vat-return`, `vat-sales`, `vat-purchases` — بـ `?from&to&branch_ids&compare_to` و `?format=json|xlsx|pdf` |
| POST | `/v1/hr/payroll-runs` → `/{id}/approve` → `/{id}/post` | مسير الرواتب (يحسب السلف والخصومات والمكافآت تلقائياً من `employee_transactions`) |

**نموذج الإقرار الضريبي** (`vat-return`) يُبنى من سطور الفواتير بتصنيفها (`S/Z/E/O`) وفق خانات نموذج ZATCA: المبيعات الخاضعة للنسبة الأساسية، المبيعات للمواطنين (الخدمات الصحية/التعليم)، الصفرية، الصادرات، المعفاة، ثم المشتريات بنفس التصنيف، والتعديلات من الإشعارات الدائنة/المدينة في نفس الفترة.

---

## 6. ZATCA

### 6.1 الواجهات الداخلية (لدينا)
| Method | Path | الوصف |
|--------|------|-------|
| POST | `/v1/zatca/egs-units` | تسجيل جهاز كوحدة EGS: الجهاز يولّد زوج مفاتيح secp256k1 محلياً ويرسل **CSR فقط** |
| POST | `/v1/zatca/egs-units/{id}/onboard` | `{ otp }` (من بوابة فاتورة) → Compliance CSID → فحوص الامتثال → Production CSID |
| POST | `/v1/zatca/egs-units/{id}/renew` | تجديد الشهادة قبل انتهائها |
| GET | `/v1/zatca/egs-units/{id}/status` | حالة الشهادة، آخر ICV، الفواتير المعلقة |
| GET | `/v1/zatca/documents?status=rejected|pending&older_than=12h` | مراقبة الامتثال |
| POST | `/v1/zatca/documents/{invoice_id}/retry` | إعادة الإرسال (لنفس XML — لا يُعاد التوقيع) |

### 6.2 واجهات ZATCA الخارجية التي نستدعيها (Fatoora)
| الغرض | Endpoint (نسبي لبيئة sandbox/simulation/core) | المصادقة |
|-------|---------|---------|
| Compliance CSID | `POST /compliance` (CSR + هيدر `OTP`) | — |
| فحص الامتثال | `POST /compliance/invoices` | Basic: `binarySecurityToken:secret` من الـ Compliance CSID |
| Production CSID | `POST /production/csids` (`compliance_request_id`) | Basic بالـ Compliance CSID |
| تجديد | `PATCH /production/csids` (CSR جديد + `OTP`) | Basic بالـ Production CSID |
| تبليغ (مبسطة) | `POST /invoices/reporting/single` | Basic بالـ Production CSID |
| اعتماد (قياسية) | `POST /invoices/clearance/single` (هيدر `Clearance-Status: 1`) | Basic بالـ Production CSID |

جسم التبليغ/الاعتماد: `{ "invoiceHash": "<base64>", "uuid": "<uuid>", "invoice": "<base64 of signed XML>" }` مع هيدر `Accept-Version: V2`.

> عناوين البيئات وتفاصيل الحقول تُؤخذ من وثائق بوابة مطوري فاتورة السارية وقت التنفيذ وتُحفظ في الإعدادات، لا في الكود.

**معالجة الردود:**
| الرد | الإجراء |
|-----|--------|
| `200` + `PASS` | `reported` / `cleared` (القياسية: نحفظ XML المختوم العائد ونطبعه للعميل) |
| `202` + `WARNING` | مقبولة مع تحذيرات → `warning` + تنبيه للمستأجر لإصلاح السبب في الفواتير القادمة |
| `400` + `ERROR` | `rejected` → **لا تُعدّل الفاتورة**؛ يُصدر إشعار دائن لها وفاتورة جديدة صحيحة بعد إصلاح السبب |
| `401` | الشهادة منتهية/ملغاة → إيقاف إرسال الجهاز وتنبيه عاجل |
| `429` / `5xx` / مهلة | إعادة محاولة بتراجع أسّي مع jitter (1د، 5د، 15د، ساعة…) ضمن مهلة الـ 24 ساعة |

---

## 7. المزامنة (Sync API) — للأجهزة

| Method | Path | الوصف |
|--------|------|-------|
| GET | `/v1/sync/bootstrap` | لقطة كاملة مضغوطة (NDJSON+gzip) للبيانات الأساسية عند تثبيت جهاز جديد + `cursor` |
| GET | `/v1/sync/pull?cursor=&entities=` | التغييرات منذ `cursor` (row_version) بدفعات، تشمل الحذف كـ tombstones |
| POST | `/v1/sync/push` | دفعة عمليات من الـ Outbox المحلي |

```json
// POST /v1/sync/push
{
  "device_id": "…",
  "ops": [
    { "op_id": "…", "device_seq": 1042, "hlc": "1729159331000:0003:R01",
      "type": "invoice.issue", "entity": "invoice", "entity_id": "…",
      "payload": { "invoice": {…}, "lines": [...], "payments": [...], "signed_xml_b64": "…" } },
    { "op_id": "…", "device_seq": 1043, "type": "order.line_add", "entity": "order", "entity_id": "…",
      "base_version": 6, "payload": {…} }
  ]
}
// 200
{
  "results": [
    { "op_id": "…", "status": "applied" },
    { "op_id": "…", "status": "conflict_resolved", "server_state": {…} }
  ],
  "ack_seq": 1043,
  "missing_seq": []          // فجوة في device_seq → يُعيد الجهاز إرسالها
}
```

---

## 8. الواجهات العامة والـ Webhooks والاستيراد

| Method | Path | Scope |
|--------|------|-------|
| GET | `/public/v1/menu?branch_id=&channel=` | `menu:read` |
| POST | `/public/v1/orders` | `orders:write` — لتطبيقات الطلب الخارجية (نفس عقد 2.1) |
| GET | `/public/v1/orders/{id}` | `orders:read` |
| PATCH | `/public/v1/items/{id}/availability` | `menu:write` |
| GET | `/public/v1/invoices?from=&to=` | `invoices:read` — للمحاسبين وأنظمة ERP |
| GET | `/public/v1/stock` | `inventory:read` |
| POST | `/v1/integrations/aggregators/{code}/webhook` | توقيع المنصة — يُخزن في `inbound_events` (dedupe) ثم يُعالج |
| POST | `/v1/integrations/payments/{gateway}/webhook` | Tap / Moyasar / HyperPay — التحقق من التوقيع + مطابقة المبلغ قبل التحديث |
| POST | `/v1/imports` | `{ source: foodics|qoyod|csv|xlsx, entities[], files[] }` → `dry_run` افتراضياً |
| GET | `/v1/imports/{id}` · POST `/{id}/mapping` · POST `/{id}/commit` · POST `/{id}/rollback` | |

**Webhooks الصادرة:** `order.created`, `order.status_changed`, `invoice.issued`, `invoice.zatca_status_changed`, `item.availability_changed`, `stock.low` — موقّعة بـ `X-Signature: sha256=<HMAC(body)>` + `X-Event-Id` + `X-Timestamp` (رفض أي رسالة أقدم من 5 دقائق)، إعادة محاولة 24 ساعة ثم `dead`.

---

## 9. شكل الأخطاء

```json
HTTP/1.1 422 Unprocessable Content
Content-Type: application/problem+json

{
  "type": "https://docs.ruknpos.app/errors/discount-limit-exceeded",
  "title": "الخصم يتجاوز الحد المسموح",
  "status": 422,
  "code": "DISCOUNT_LIMIT_EXCEEDED",
  "detail": "الحد الأقصى لصلاحيتك 10%، المطلوب 25%",
  "requires_approval": { "permission": "sales.pos.discount", "limit": "10" },
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736"
}
```

| Code | HTTP | المعنى |
|------|------|-------|
| `VERSION_CONFLICT` | 412 | الطلب عُدّل من جهاز آخر — أعد التحميل |
| `ORDER_LOCKED` | 423 | جهاز آخر يحمل قفل التعديل (يُرجع `locked_by` و `expires_at`) |
| `TOTAL_MISMATCH` | 422 | أسعار الجهاز قديمة — زامن |
| `DAY_CLOSED` / `CASH_SESSION_CLOSED` | 409 | |
| `INSUFFICIENT_PERMISSION` / `REQUIRES_APPROVAL` | 403 | |
| `B2B_BUYER_INCOMPLETE` | 422 | فاتورة قياسية بلا رقم ضريبي/عنوان |
| `FEATURE_NOT_ENABLED` | 402 | التطبيق غير مفعّل في الاشتراك |
| `SUBSCRIPTION_READ_ONLY` | 402 | |
| `IDEMPOTENCY_MISMATCH` | 409 | |
