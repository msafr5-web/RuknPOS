# 02 — قاعدة البيانات (Database Schema)

> المخطط الكامل القابل للتنفيذ: [db/schema.sql](../db/schema.sql) — PostgreSQL 16+ (تم تحميله والتحقق منه على PostgreSQL 18: **108 جداول + قسم افتراضي، 104 سياسات RLS**).

---

## 1. تقسيم المخططات (Schemas)

| Schema | المحتوى | عدد الجداول |
|--------|---------|------------|
| `platform` | بيانات عامة بلا مستأجر: العملات، الدول، خطط الأسعار، كتالوج متجر التطبيقات | 4 |
| `iam` | المستأجرون، الاشتراكات، التطبيقات المفعّلة، المدن والأحياء، الفروع، المستخدمون، الأدوار والصلاحيات، الأجهزة، سجل موافقات المدير | 15 |
| `catalog` | الضرائب والرسوم، الوحدات، التصنيفات، الأصناف، الأحجام، الإضافات، الكومبو، القنوات (أقسام التوصيل)، قوائم الأسعار، المنيو، إيقاف الأصناف، محطات المطبخ وتوجيهها، باركود الموازين، طرق الدفع | 21 |
| `crm` | العملاء وعناوينهم، الموردون، المناديب والبائعون، الولاء، العروض، الكوبونات | 8 |
| `hr` | الموظفون، الحركات (سلف/مكافآت/خصومات)، مسير الرواتب | 4 |
| `sales` | الأيام التشغيلية، الصناديق وحركاتها، الصالة والطاولات والحجوزات، الطلبات وسطورها وأحداثها، الخصومات، المدفوعات، الفواتير وسطورها، الإرسال الإلكتروني، ذمم العملاء، جداول التقارير | 17 |
| `delivery` | السائقون، الورديات، الرحلات (دفعات)، التوصيلات، المواقع (مقسّم شهرياً)، تسويات السائقين | 6 |
| `inv` | المخازن، الوصفات ومكوناتها، الأرصدة، دفتر الحركات، المشتريات، سندات الصرف، طلبيات البضاعة، التحويلات، أوامر الإنتاج، الهالك، التعديلات، الجرد | 16 |
| `acc` | شجرة الحسابات، مراكز التكلفة، الفترات المالية، قواعد الترحيل، القيود وسطورها | 6 |
| `zatca` | وحدات EGS (شهادات الأجهزة)، سجل الإرسال لـ ZATCA | 2 |
| `integ` | Outbox، عمليات المزامنة، عملاء الـ API، Webhooks، الأحداث الواردة، الاستيراد، خريطة المعرفات، سجل التدقيق | 9 |

---

## 2. مخطط العلاقات (ERD) — المحاور الرئيسية

### 2.1 المستأجر والصلاحيات
```mermaid
erDiagram
  TENANTS ||--o{ SUBSCRIPTIONS : has
  PLANS ||--o{ SUBSCRIPTIONS : priced_by
  TENANTS ||--o{ TENANT_APPS : installs
  APPS ||--o{ TENANT_APPS : catalog
  TENANTS ||--o{ BRANCHES : owns
  BRANCHES ||--o{ DEVICES : has
  TENANTS ||--o{ USERS : employs
  USERS }o--o{ ROLES : user_roles
  ROLES }o--o{ PERMISSIONS : role_permissions
  USERS }o--o{ BRANCHES : user_branch_access
  DEVICES ||--|| EGS_UNITS : "ZATCA identity"
```

### 2.2 المبيعات والفوترة
```mermaid
erDiagram
  BUSINESS_DAYS ||--o{ CASH_SESSIONS : contains
  CASH_SESSIONS ||--o{ ORDERS : rings
  CASH_SESSIONS ||--o{ CASH_MOVEMENTS : records
  SALES_CHANNELS ||--o{ ORDERS : via
  ORDERS ||--|{ ORDER_LINES : has
  ORDERS ||--o{ ORDER_EVENTS : timeline
  ORDERS ||--o{ ORDER_DISCOUNTS : has
  ORDERS ||--o{ PAYMENTS : paid_by
  ORDERS ||--o{ INVOICES : "1..n (split bill)"
  INVOICES ||--|{ INVOICE_LINES : has
  INVOICES ||--o{ INVOICES : "credit/debit note of"
  INVOICES ||--o{ ZATCA_SUBMISSIONS : reported_in
  CUSTOMERS ||--o{ ORDERS : places
  CUSTOMERS ||--o{ CUSTOMER_ADDRESSES : has
  DINING_TABLES }o--o{ ORDERS : "table_ids[] (merge)"
  ORDERS ||--o| DELIVERIES : "if delivery"
  TRIPS ||--|{ DELIVERIES : batches
  DRIVERS ||--o{ TRIPS : drives
  DRIVERS ||--o{ DRIVER_SETTLEMENTS : settles
```

### 2.3 المخزون والتكلفة
```mermaid
erDiagram
  ITEMS ||--o{ ITEM_UNITS : "multi-unit"
  ITEMS ||--o{ RECIPES : "versioned BOM"
  RECIPES ||--|{ RECIPE_COMPONENTS : uses
  RECIPE_COMPONENTS }o--|| ITEMS : "raw / semi-finished"
  WAREHOUSES ||--o{ STOCK_BALANCES : holds
  WAREHOUSES ||--o{ STOCK_MOVES : ledger
  PURCHASE_INVOICES ||--|{ PURCHASE_INVOICE_LINES : has
  STOCK_REQUESTS ||--o{ TRANSFERS : fulfilled_by
  TRANSFERS ||--|{ TRANSFER_LINES : has
  PRODUCTION_ORDERS }o--|| RECIPES : follows
  STOCK_COUNTS ||--|{ STOCK_COUNT_LINES : has
```

### 2.4 المحاسبة
```mermaid
erDiagram
  ACCOUNTS ||--o{ ACCOUNTS : parent
  JOURNAL_ENTRIES ||--|{ JOURNAL_LINES : "balanced (trigger)"
  JOURNAL_LINES }o--|| ACCOUNTS : posts_to
  POSTING_RULES }o--|| ACCOUNTS : maps
  FISCAL_PERIODS ||--o{ JOURNAL_ENTRIES : "date within"
```

---

## 3. قواعد التصميم المطبقة في المخطط

### 3.1 العزل (RLS)
- كل جدول فيه `tenant_id` تُفعّل عليه `ENABLE` + `FORCE ROW LEVEL SECURITY` آلياً (حلقة في آخر الملف) بسياسة القراءة والكتابة معاً (`USING` + `WITH CHECK`).
- **تم التحقق فعلياً:** مستأجر B لا يرى بيانات A، ولا يستطيع إدراج سطر يحمل `tenant_id` لـ A، واتصال بلا `app.tenant_id` لا يرى شيئاً.
- التطبيق يتصل بدور `app_rw` (`NOBYPASSRLS`) وليس مالك الجداول. الهجرات تعمل بدور منفصل.

### 3.2 الطلب ≠ الفاتورة
| `sales.orders` | `sales.invoices` |
|---|---|
| تذكرة تشغيلية قابلة للتعديل (إضافة/حذف سطور، نقل طاولة، دمج) | مستند ضريبي **غير قابل للتعديل** (Trigger يمنع تعديل الرقم/الهاش/الإجمالي ويمنع الحذف) |
| تُقفل للتعديل بـ `locked_by_device` + `version` (Optimistic) | التصحيح فقط بإشعار دائن/مدين (`doc_type = credit_note/debit_note` + `original_invoice_id`) |
| طلب واحد → عدة فواتير (تقسيم الحساب) | لكل فاتورة `icv` + `pih` + `invoice_hash` ضمن سلسلة جهازها |

### 3.3 دفاتر أستاذ لا تُعدَّل (Append-only)
`inv.stock_moves`, `crm.loyalty_ledger`, `sales.invoice_lines`, `integ.audit_logs` — Trigger يرفض `UPDATE/DELETE`. الأرصدة (`stock_balances`, `customers.loyalty_balance`, `drivers.cash_custody`) **كاش محسوب** يمكن إعادة بنائه من الدفتر في أي وقت.

### 3.4 توازن القيود
`CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED` على `acc.journal_lines`: عند الـ COMMIT يُرفض أي قيد مجموع مدينه ≠ دائنه (بعملة الأساس). **تم التحقق:** قيد 100/90 رُفض، وقيد 100/100 قُبل.
والترحيل الآلي idempotent: `UNIQUE (tenant_id, source_type, source_id, kind)` — نفس الفاتورة لا تُرحَّل مرتين حتى لو وصل الحدث مرتين.

### 3.5 المزامنة
- كل جدول بيانات أساسية أو تشغيلية مشتركة بين الأجهزة فيه `row_version bigint` يُحدَّث من تسلسل عام (`integ.row_version_seq`) عبر Trigger، مع فهرس `(tenant_id, row_version)`.
- السحب: `WHERE tenant_id = ? AND row_version > :cursor ORDER BY row_version LIMIT n`.
- الدفع: `integ.sync_ops` بمفتاح `op_id` (idempotency) و `UNIQUE (device_id, device_seq)` لاكتشاف الفجوات.

### 3.6 الوحدات المتعددة
- لكل صنف `base_unit_id` = وحدة المخزون والتكلفة.
- `catalog.item_units` تعرّف بقية الوحدات بمعامل `factor` (كم وحدة أساس في وحدة واحدة) + باركود خاص بكل وحدة + أعلام: وحدة بيع / شراء / جرد.
- كل سطر حركة يحفظ `unit_factor` وقت العملية (snapshot) — تغيير المعامل لاحقاً لا يفسد التاريخ.
- الجرد بأكثر من وحدة: `stock_count_lines.counted = [{item_unit_id, qty}]` و `counted_qty = Σ qty × factor`.

### 3.7 الضرائب والرسوم
- `catalog.taxes.kind`: `vat` أو `fee`. رسوم التبغ سطر `fee` بنسبة (`rate`) و**حد أدنى** (`min_amount`, `min_basis`) — القيم تُدخل من الإعدادات وليست ثابتة في الكود.
- `apply_order` يحدد ترتيب الحساب (الرسم قبل الضريبة)، و `is_vat_base_inclusive` يحدد هل الرسم يدخل في وعاء ضريبة القيمة المضافة.
- **تنبيه امتثال:** نسبة رسوم التبغ وحدها الأدنى وطريقة دخولها في وعاء الضريبة يجب اعتمادها من المستشار الضريبي/اللائحة البلدية السارية قبل الإطلاق؛ المخطط يدعم أي قيمة.
- `zatca_category` (S/Z/E/O) و `exemption_reason_code` لازمة لـ XML الفاتورة.

### 3.8 العروض (`crm.promotions.rules`)
```jsonc
// fixed_price — عرض ثابت: برجر + بطاطس + مشروب = 25
{ "bundle": [{"item_ids":["…"],"qty":1},{"category_id":"…","qty":1}], "price_incl_tax": 25 }
// variable_price — متغير السعر
{ "targets": {"category_ids":["…"]}, "discount": {"type":"pct","value":20}, "max_qty": 5 }
// bogo — اشترِ صنف واحصل على آخر
{ "buy": {"item_ids":["…"],"qty":2}, "get": {"item_ids":["…"],"qty":1,"discount_pct":100},
  "cheapest_free": true, "repeat": true }
// order_discount
{ "min_subtotal_incl": 100, "discount": {"type":"amount_incl_tax","value":15} }
```

### 3.9 التقسيم والأرشفة
- `delivery.driver_locations` مقسّم بالشهر (`PARTITION BY RANGE`) — يُدار بـ pg_partman ويُحذف بعد 90 يوماً.
- عند تجاوز ~50 مليون فاتورة: تقسيم `sales.invoices` و `inv.stock_moves` بالسنة.

---

## 4. القيود المحاسبية الآلية (Posting Map)

| الحدث | مدين | دائن |
|-------|------|------|
| **فاتورة بيع** | النقدية / وسيط الشبكة / ذمم المنصة / ذمم العميل (حسب طريقة الدفع) — الخصم المسموح به (إن فُصل) | المبيعات (صافي) — ضريبة مخرجات — رسوم التبغ المستحقة — رسوم التوصيل |
| **تكلفة المبيعات** | تكلفة المبيعات (COGS) | المخزون (مخزن البيع) |
| **إشعار دائن (مرتجع)** | عكس قيدي المبيعات والتكلفة | |
| **وجبة موظف** | مصروف وجبات الموظفين | المخزون |
| **فاتورة مشتريات** | المخزون (+ مصاريف الشحن المحمّلة) — ضريبة مدخلات | ذمم المورد |
| **سند صرف لمورد** | ذمم المورد | النقدية / البنك |
| **تحويل بسعر التكلفة (بين فروع)** | مخزون الفرع المستلم | مخزون الفرع المرسل |
| **تحويل بسعر البيع** | ذمم/جاري الفرع المستلم | مخزون المرسل + أرباح تحويلات داخلية (تُستبعد في التقارير الموحدة) |
| **إنتاج** | مخزون المنتج شبه المنتهي | مخزون المواد الخام |
| **هالك / تالف** | مصروف الهالك | المخزون |
| **فروقات الجرد** | فروقات جرد (مصروف) أو المخزون | المخزون أو إيراد فروقات |
| **تسوية سائق** | النقدية (الصندوق) — عجز السائق (ذمم موظف) | عهدة السائقين |
| **تسوية منصة توصيل** | البنك + عمولة المنصة (مصروف) + ضريبة مدخلات العمولة | ذمم المنصة |
| **مسير الرواتب** | الرواتب والبدلات — حصة المنشأة في التأمينات | رواتب مستحقة — التأمينات المستحقة — سلف الموظفين (استرداد) |

> الحسابات الفعلية لكل دور تأتي من `acc.posting_rules` (قابلة للتخصيص لكل فرع وقناة)، وتُزرع شجرة حسابات افتراضية متوافقة مع SOCPA عند إنشاء المستأجر.
