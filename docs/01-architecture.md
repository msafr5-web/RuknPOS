# 01 — التصميم المعماري الشامل (System Architecture)

> نظام **RuknPOS** — نقاط بيع سحابي (SaaS POS) للمطاعم والكافيهات، متعدد المستأجرين والفروع واللغات والعملات، يعمل أوفلاين أولاً ومتوافق مع ZATCA بمرحلتيها.

---

## 1. القرارات المعمارية الأساسية (ADR مختصرة)

| # | القرار | الاختيار | السبب |
|---|--------|---------|-------|
| ADR-01 | نمط الخادم | **Modular Monolith** (وحدات معزولة بحدود واضحة) قابل للتفكيك لاحقاً | فريق صغير-متوسط؛ معاملات ACID عبر المبيعات والمخزون والقيود؛ تفكيك خدمة فقط عند وجود ضغط حقيقي مرصود |
| ADR-02 | لغة الخادم | **TypeScript / NestJS** على Node 22 LTS | نفس اللغة مع لوحة الإدارة (Next.js)، نظام وحدات و DI جاهز، OpenAPI تلقائي |
| ADR-03 | قاعدة البيانات | **PostgreSQL 16** — مخطط مشترك + `tenant_id` + **Row Level Security** | عزل على مستوى المحرك لا الكود فقط؛ تكلفة تشغيل منخفضة؛ إمكانية نقل مستأجر كبير لقاعدة مستقلة (Silo) دون تغيير المخطط |
| ADR-04 | تطبيقات الأجهزة | **Flutter** (Android, iOS, Windows) + **SQLite (Drift)** محلياً | قاعدة كود واحدة لثلاث منصات + طابعات ESC/POS + أوفلاين حقيقي |
| ADR-05 | لوحة الإدارة | **Next.js 15** (App Router) + RTL كامل | تقارير ثقيلة، SSR، تعدد لغات |
| ADR-06 | الرسائل والأحداث | **Transactional Outbox** في Postgres → **NATS JetStream** | لا يضيع حدث إذا نجحت المعاملة؛ لا يُنشر حدث لمعاملة فشلت |
| ADR-07 | الكاش والوقت الحقيقي | **Redis 7** (كاش، أقفال موزعة، Rate-limit) + **WebSocket Gateway** (Socket.IO على Redis adapter) | KDS، شاشة الطلبات، تتبع السائقين لحظياً |
| ADR-08 | التقارير | قاعدة قراءة (Read Replica) + جداول تجميع يومية (`rpt_*`) تُحدَّث بالأحداث؛ ClickHouse اختياري عند تجاوز الحجم | التقارير لا تبطئ الكاشير |
| ADR-09 | الفوترة الإلكترونية | **التوقيع يتم على الجهاز** (كل جهاز = وحدة EGS بشهادة CSID مستقلة) | الفاتورة المبسطة تُصدر وتوقَّع أوفلاين وتُبلَّغ خلال 24 ساعة؛ سلسلة الهاش لكل جهاز لا تتعارض |
| ADR-10 | المعرّفات | **UUIDv7** يولّدها العميل | إنشاء أوفلاين بلا تصادم، ومرتبة زمنياً (فهرسة جيدة) |
| ADR-11 | المال | `numeric(18,4)` للمبالغ و `numeric(18,6)` للكميات والتكاليف — **ممنوع float** | دقة ضريبية ومحاسبية |
| ADR-12 | الاستضافة | Kubernetes على مزود داخل المملكة (متطلبات توطين البيانات) + نسخ احتياطي PITR | الامتثال لنظام حماية البيانات الشخصية (PDPL) |

---

## 2. المخطط العام (C4 — Container)

```mermaid
flowchart TB
  subgraph Clients["العملاء والأجهزة"]
    POS["POS App<br/>Flutter · Android/iOS/Windows<br/>SQLite + Sync Engine + ZATCA Signer"]
    KDS["KDS App<br/>شاشة المطبخ"]
    CDS["CDS<br/>شاشة العميل (شاشة ثانية)"]
    QD["Queue Display<br/>حالة الطلبات + إعلانات"]
    DRV["Driver App<br/>Delivery Boy · GPS"]
    BO["Back Office<br/>Next.js"]
    EXT["أطراف خارجية<br/>Public API / Webhooks"]
  end

  subgraph Edge["الحافة"]
    CDN["CDN + WAF"]
    GW["API Gateway<br/>Auth · Rate-limit · Tenant resolve"]
    WS["Realtime Gateway<br/>WebSocket"]
  end

  subgraph Core["Core Platform — Modular Monolith (NestJS)"]
    direction LR
    M1["Identity & Tenancy"]
    M2["Subscription & Billing"]
    M3["Catalog & Menu"]
    M4["Sales / Orders"]
    M5["Delivery & Dispatch"]
    M6["Inventory & Recipes"]
    M7["Accounting / GL"]
    M8["Payroll"]
    M9["Promotions & Loyalty"]
    M10["Sync Service"]
    M11["App Store / Feature Flags"]
    M12["Reports"]
  end

  subgraph Workers["Workers (نفس الكود، عمليات منفصلة)"]
    W1["ZATCA Reporter/Clearance"]
    W2["Posting Engine<br/>(قيود آلية)"]
    W3["Cost Engine<br/>(WAC + وصفات)"]
    W4["Notifier<br/>SMS · Email · WhatsApp"]
    W5["Aggregator Connectors<br/>هنقرستيشن · جاهز · مرسول"]
    W6["Scheduler<br/>إغلاق اليوم التلقائي · الفوترة"]
    W7["Importer<br/>Foodics · Qoyod · CSV"]
  end

  subgraph Data["البيانات"]
    PG[("PostgreSQL 16<br/>Primary + Replica<br/>RLS per tenant")]
    RD[("Redis 7")]
    NATS[["NATS JetStream"]]
    S3[("Object Storage<br/>صور · XML فواتير · إعلانات")]
  end

  subgraph External["خدمات خارجية"]
    ZATCA["ZATCA Fatoora API"]
    PAY["Tap · Moyasar · HyperPay<br/>Apple Pay · mada"]
    AGG["منصات التوصيل"]
    MSG["SMS · SES · WhatsApp Cloud"]
    MAPS["Google Maps Platform"]
  end

  POS & KDS & CDS & QD & DRV & BO & EXT --> CDN --> GW
  POS & KDS & QD & DRV & BO <--> WS
  POS <-.->|"LAN (mDNS)"| KDS
  POS -.->|"شاشة ثانية / LAN"| CDS
  GW --> Core
  WS <--> RD
  Core --> PG
  Core --> RD
  Core -->|Outbox| NATS
  NATS --> Workers
  Workers --> PG
  W1 --> ZATCA
  M4 --> PAY
  W5 <--> AGG
  W4 --> MSG
  M5 --> MAPS
  Core --> S3
```

### 2.1 لماذا الأجهزة تتكلم مع بعضها محلياً (LAN)؟
المطبخ لا يجب أن يتوقف لانقطاع الإنترنت. داخل الفرع يعمل **POS الرئيسي (Branch Hub)** كخادم محلي خفيف:
- KDS وشاشة الطلبات وأجهزة الكاشير الأخرى تكتشفه عبر **mDNS** وتتصل به بـ WebSocket محلي.
- عند عودة الإنترنت يزامن الـ Hub والأجهزة مع السحابة كل على حدة (كل جهاز له سجل عمليات خاص).
- إذا سقط الـ Hub يُرقّى جهاز آخر تلقائياً (Leader election بسيط بأولوية ثابتة + heartbeat).

---

## 3. حدود الوحدات (Bounded Contexts) وملكية البيانات

| الوحدة | تملك الجداول | تنشر أحداث | تستهلك أحداث |
|--------|-------------|-----------|-------------|
| Identity & Tenancy | `tenants, branches, users, roles, permissions, devices` | `user.*`, `device.registered` | — |
| Subscription | `plans, subscriptions, platform_invoices, tenant_apps` | `subscription.changed`, `app.toggled` | `payment.succeeded` |
| Catalog | `items, item_units, modifiers, menus, price_lists` | `item.changed`, `item.availability_changed` | `aggregator.item_paused` |
| Sales | `orders, order_lines, payments, invoices, cash_sessions, business_days` | `order.*`, `invoice.issued`, `day.closed` | `delivery.*`, `payment.*` |
| Delivery | `deliveries, delivery_batches, drivers, driver_locations, driver_settlements` | `delivery.assigned/picked/delivered` | `order.ready` |
| Inventory | `stock_moves, stock_balances, recipes, production_orders, transfers, counts` | `stock.low`, `cost.updated` | `invoice.issued`, `invoice.voided` |
| Accounting | `accounts, journal_entries, journal_lines, fiscal_periods` | `period.closed` | كل الأحداث المالية |
| ZATCA | `egs_units, zatca_documents` | `zatca.reported/cleared/rejected` | `invoice.issued` |

**قاعدة صارمة:** لا تقرأ وحدة جداول وحدة أخرى مباشرة في الكتابة؛ تتواصل عبر واجهة داخلية (Service Interface) أو حدث. القراءة للتقارير مسموحة عبر Views.

---

## 4. تعدد المستأجرين (Multi-Tenancy)

```mermaid
flowchart LR
  R["Request<br/>JWT: tid, uid, bid, did"] --> G["Gateway<br/>تحقق التوقيع + حالة الاشتراك"]
  G --> TX["بداية معاملة DB"]
  TX --> S["SET LOCAL app.tenant_id = :tid<br/>SET LOCAL app.branch_ids = :allowed"]
  S --> Q["الاستعلامات<br/>RLS تضيف شرط tenant_id تلقائياً"]
```

1. **العزل:** كل جدول تشغيلي فيه `tenant_id NOT NULL` وسياسة RLS:
   `USING (tenant_id = current_setting('app.tenant_id')::uuid)`. مستخدم قاعدة البيانات للتطبيق **ليس** مالك الجداول (`NOBYPASSRLS`)، فحتى لو نسي مطور الشرط لا تتسرب بيانات.
2. **الفروع:** صلاحية المستخدم على الفروع (`user_branch_access`) تُحقن في `app.branch_ids`، وجداول الفروع لها سياسة إضافية.
3. **Silo للمستأجرين الكبار:** نفس المخطط في قاعدة مستقلة؛ جدول `platform.tenant_routing` يحدد الـ DSN. الكود لا يتغير.
4. **اللغات:** الحقول القابلة للترجمة `jsonb` بالشكل `{"ar":"...","en":"..."}` + لغة افتراضية للمستأجر؛ واجهات الأجهزة تأخذ اللغة من إعداد المستخدم. الفاتورة الضريبية تُطبع ثنائية اللغة إلزامياً.
5. **العملات:** لكل مستأجر `base_currency` (SAR). لكل مستند `currency_code` + `exchange_rate` إلى عملة الأساس، والقيود المحاسبية تُسجّل بالعملتين. الفاتورة الضريبية في السعودية تُصدر وتُحسب ضريبتها بالريال دائماً (حقل `TaxCurrencyCode=SAR`).

---

## 5. الاشتراكات والصلاحيات ومتجر التطبيقات

```mermaid
flowchart LR
  Plan["Plan<br/>Basic · Pro · Enterprise"] -->|يحدد| Lim["Limits<br/>فروع · أجهزة · مستخدمين"]
  Plan -->|يتضمن| Feat["Features"]
  App["App Store Item<br/>KDS · Delivery · Loyalty · Payroll · Aggregators"] -->|اشتراك إضافي| Feat
  Feat --> FF["Feature Gate<br/>(Gateway + UI)"]
  Role["Role"] -->|perm: screen.action| Perm["Permission"]
  User --> Role
  User -->|فلتر| Branches["Branch Access"]
  FF & Perm & Branches --> Decision{"مسموح؟"}
```

- **الصلاحية = Feature مفعّل للمستأجر ∧ Permission في دور المستخدم ∧ الفرع ضمن نطاقه.**
- الصلاحيات بصيغة `module.screen.action` (مثال: `sales.pos.discount`, `sales.day.close_multiple`, `reports.sales.view_totals`) — دقة على مستوى كل شاشة وكل زر حساس.
- صلاحيات بسقف رقمي: `max_discount_pct`, `max_refund_amount` — ما فوقه يتطلب **موافقة مدير** (PIN/بطاقة مدير على نفس الجهاز، تُسجل في `approval_logs`).
- **الفوترة التلقائية:** Worker يومي يُصدر فاتورة الاشتراك، يخصم عبر بطاقة محفوظة (Tap/Moyasar tokenization)، فترة سماح 7 أيام ثم وضع "قراءة فقط" — **لا يُوقف البيع فجأة** أبداً أثناء وردية مفتوحة.

---

## 6. بنية تطبيق الـ POS (Offline-First)

```mermaid
flowchart TB
  UI["UI Layer<br/>Flutter · Bloc"] --> UC["Use Cases<br/>CreateOrder · Pay · CloseShift"]
  UC --> LDB[("SQLite<br/>Master data + Transactions")]
  UC --> OUT[("Outbox<br/>sync_ops")]
  UC --> SIG["ZATCA Signer<br/>ECDSA secp256k1 · Hash Chain · QR"]
  SIG --> KS["Secure Key Store<br/>Android Keystore · iOS Keychain · Windows DPAPI"]
  UC --> HW["Hardware Layer<br/>ESC/POS 80/57 · Cash drawer · Scale · Scanner · CDS"]
  SE["Sync Engine"] --> OUT
  SE <-->|"push ops / pull changes"| API["Sync API"]
  SE <-->|LAN| HUB["Branch Hub"]
```

- **كل عملية بيع تكتمل محلياً 100%** (حفظ + توقيع + طباعة + فتح الدرج) دون أي استدعاء شبكة.
- الدفع الإلكتروني (شبكة/مدى) يتم عبر **جهاز الدفع (SoftPOS أو Terminal)** الذي له اتصاله الخاص، فلا يعتمد على إنترنت الـ POS.
- تفاصيل خوارزمية المزامنة في [04-algorithms.md](04-algorithms.md#2-مزامنة-الأوفلاين-offline-sync).

### البيع المباشر بدون شاشة POS
للأنشطة الأخرى (مثل منافذ التذاكر أو البيع السريع): واجهة **Quick Sale** ضمن Back Office أو عبر API `POST /v1/sales/direct-invoices` تُصدر فاتورة بنفس محرك التسعير والضريبة، ويوقّعها جهاز EGS افتراضي سحابي مخصص للفرع.

---

## 7. شاشات المطبخ والعميل والطلبات

| الشاشة | مصدر البيانات | التوجيه |
|--------|---------------|--------|
| **KDS** | حدث `order.lines_fired` عبر LAN Hub (أوفلاين) أو WebSocket | قاعدة `kitchen_routes`: (صنف أو تصنيف) → محطة (Station). المحطة لها طابعة و/أو شاشة. الأولوية: الصنف ثم التصنيف ثم المحطة الافتراضية |
| **CDS** | نفس جهاز الـ POS (شاشة ثانية HDMI/USB) أو جهاز تابع عبر LAN | يعرض السطر الحالي، الإجمالي شامل الضريبة، رمز QR للدفع أثناء الدفع، إعلانات عند الخمول |
| **Queue Display** | حدث `order.status_changed` | عمودان: قيد التحضير / جاهز للاستلام (برقم الطلب أو اسم العميل) + Playlist إعلانات (صور/فيديو) من Object Storage مع كاش محلي |

إيقاف صنف من KDS أو POS → حدث `item.availability_changed` → يصل لكل الأجهزة + **Aggregator Connectors** توقفه في هنقرستيشن/جاهز/مرسول عبر واجهاتها.

---

## 8. التوصيل والسائقين

```mermaid
sequenceDiagram
  participant AGG as منصة توصيل / POS
  participant S as Sales
  participant K as KDS
  participant D as Dispatch
  participant DA as Driver App
  participant C as العميل
  AGG->>S: طلب جديد (Webhook أو POS)
  S->>K: إرسال للمطبخ
  K-->>S: order.ready
  S->>D: delivery.requested
  D->>D: خوارزمية الإسناد والتجميع (Batch)
  D->>DA: إسناد دفعة طلبات + مسار مقترح
  loop كل 10-15 ثانية
    DA->>D: موقع GPS
    D-->>S: تحديث لوحة المتابعة (خريطة)
  end
  DA->>D: تم التسليم + طريقة التحصيل
  D->>S: delivery.delivered
  Note over D: عهدة السائق تزيد بالمبلغ النقدي المحصّل<br/>وتُسوى في شاشة حساب السائقين
```

- تطبيق السائق: قائمة الطلبات المسندة، الملاحة (Google Maps deep link)، الاتصال بالعميل، تأكيد التحصيل (نقد/شبكة/مدفوع مسبقاً)، يعمل أوفلاين ويزامن.
- تفاصيل خوارزمية الإسناد في [04-algorithms.md](04-algorithms.md#4-إدارة-السائقين-والطلبات-dispatch).

---

## 9. الامتثال الضريبي ZATCA (نظرة معمارية)

| | فاتورة مبسطة (B2C) | فاتورة ضريبية قياسية (B2B) |
|---|---|---|
| التوقيع | على الجهاز (EGS) | على الجهاز أو السحابة |
| الإرسال لـ ZATCA | **Reporting** خلال 24 ساعة من الإصدار | **Clearance** قبل تسليمها للمشتري |
| أوفلاين | مسموح (تُوقّع وتُطبع وتُبلّغ لاحقاً) | **لا تُسلَّم للمشتري** قبل الاعتماد؛ تُحفظ كمعلّقة وتُعتمد فور الاتصال |
| QR | يولّده الجهاز (وسوم 1–9) | يُضاف من رد ZATCA بعد الاعتماد |

- كل جهاز POS = **وحدة EGS** بشهادة CSID خاصة، عداد `ICV` خاص، وسلسلة `PIH` خاصة.
- التفاصيل الكاملة (TLV، الهاش، التوقيع، دورة حياة الشهادة) في [04-algorithms.md](04-algorithms.md#5-توليد-الفاتورة-الإلكترونية-zatca) وواجهاتها في [03-api.md](03-api.md#6-zatca).

---

## 10. الأمن والموثوقية والمراقبة

| المجال | الإجراء |
|-------|---------|
| المصادقة | OAuth2/OIDC للوحة الإدارة؛ للأجهزة: **Device Token** طويل الأمد مرتبط بالجهاز (mTLS اختياري) + دخول الكاشير بـ PIN محلي |
| الأسرار | مفاتيح ZATCA الخاصة لا تغادر الجهاز؛ مفاتيح بوابات الدفع في Vault/KMS مشفرة لكل مستأجر |
| الدفع | لا تُخزن بيانات بطاقات (PCI-DSS SAQ-A): Tokenization عبر البوابة فقط |
| التدقيق | `audit_logs` غير قابل للتعديل (append-only + hash chain) لكل عملية حساسة: حذف سطر بعد الإرسال للمطبخ، خصم، مرتجع، فتح درج بدون بيع، إغلاق يوم |
| النسخ الاحتياطي | PITR مستمر (WAL) + نسخة يومية خارج المنطقة؛ RPO ≤ 5 دقائق، RTO ≤ ساعة |
| المراقبة | OpenTelemetry (traces) + Prometheus/Grafana + تنبيهات: فواتير غير مُبلغة > 12 ساعة، أجهزة لم تزامن > ساعة، رفض ZATCA |
| الأداء المستهدف | إصدار فاتورة على الجهاز < 300ms؛ API p95 < 200ms؛ تحديث KDS < 1 ثانية على LAN |

---

## 11. هيكل المستودع المقترح

```
RuknPOS/
├── apps/
│   ├── api/               # NestJS modular monolith + workers
│   ├── backoffice/        # Next.js
│   ├── pos/               # Flutter (POS + KDS + CDS + Queue كـ flavors)
│   └── driver/            # Flutter
├── packages/
│   ├── contracts/         # OpenAPI + أنواع مشتركة + أحداث (JSON Schema)
│   ├── zatca-core/        # منطق TLV/Hash/XML (منفذ بـ Dart و TS مع اختبارات متطابقة)
│   └── pricing-core/      # محرك التسعير والضريبة (نفس الاختبارات على الجهاز والخادم)
├── db/
│   ├── schema.sql         # المخطط الكامل
│   └── migrations/
└── docs/
```

> **محرك التسعير والضريبة يجب أن يعطي نفس النتيجة على الجهاز والخادم حتى آخر هللة.** لذلك له حزمة اختبارات مرجعية (Golden tests) مشتركة تُشغّل على التنفيذين.
