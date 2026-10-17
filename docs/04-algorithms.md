# 04 — خوارزميات العمليات الحرجة

> الشيفرة هنا Pseudocode بصيغة TypeScript لتوضيح المنطق. التنفيذ الحقيقي لمحرك التسعير وZATCA يكون في حزم مشتركة (`pricing-core`, `zatca-core`) بتنفيذين متطابقين (Dart للجهاز، TS للخادم) تحكمهما نفس اختبارات Golden.

**الفهرس**
1. [محرك التسعير والضريبة والخصومات ورسوم التبغ](#1-محرك-التسعير-والضريبة)
2. [مزامنة الأوفلاين](#2-مزامنة-الأوفلاين-offline-sync)
3. [حساب التكلفة والوصفات والتصنيع](#3-حساب-التكلفة-والوصفات-والتصنيع)
4. [إدارة السائقين والطلبات (Dispatch)](#4-إدارة-السائقين-والطلبات-dispatch)
5. [توليد الفاتورة الإلكترونية ZATCA](#5-توليد-الفاتورة-الإلكترونية-zatca)
6. [إغلاق الصندوق واليوم](#6-إغلاق-الصندوق-واليوم)

---

## 1. محرك التسعير والضريبة

### 1.1 المبادئ
- كل الحساب بـ **Decimal** (لا float). التقريب **Half-Up إلى منزلتين** عند حدود محددة فقط (السطر، ثم المستند).
- السعر في المنيو غالباً **شامل الضريبة** (`price_includes_tax = true`) — الإجمالي الذي يراه العميل يجب أن يساوي سعر المنيو بالضبط.
- الخصم يُدخله الكاشير **شاملاً الضريبة** (أسهل للكاشير: "خصم 10 ريال" = ينقص الإجمالي 10 ريال)، والمحرك يحوّله لصافٍ قبل الضريبة.

### 1.2 الخطوات
```ts
function priceOrder(order: Order, ctx: PricingContext): PricedOrder {
  // 1) السعر الأساسي لكل سطر: قائمة أسعار القناة → سعر الفرع → سعر الحجم/الوحدة → + الإضافات
  for (const l of order.lines) {
    l.gross = (resolvePrice(l, ctx) + sum(l.modifiers, m => m.price * m.qty)) * l.qty;   // كما في المنيو
  }

  // 2) العروض التلقائية (حسب الأولوية؛ غير القابلة للتجميع تأخذ الأفضل للعميل)
  applyPromotions(order, ctx.promotions);            // يملأ line.promoDiscountGross

  // 3) خصومات الطلب (يدوي، كوبون، خصم العميل الثابت، خصم الموظف) → توزيع نسبي على السطور
  const orderDiscGross = resolveOrderDiscounts(order); // بالمبلغ الشامل للضريبة
  allocateProRata(order.lines, orderDiscGross, l => l.gross - l.promoDiscountGross);  // أكبر باقي لضمان مجموع دقيق

  // 4) لكل سطر: فك الضريبة والرسوم من المبلغ الشامل
  for (const l of order.lines) {
    const payable = l.gross - l.promoDiscountGross - l.orderDiscountGross;           // ما سيدفعه العميل لهذا السطر
    const { net, fee, vat } = l.priceIncludesTax
        ? backSolve(payable, l.taxes)                                               // 1.3
        : forward(payable, l.taxes);
    Object.assign(l, { net, fee, vat, lineTotal: net + fee + vat,
                       discountExcl: round2(netOf(l.gross, l.taxes) - net) });
  }

  // 5) مستوى المستند: لكل فئة ضريبية (S/Z/E/O + النسبة)
  //    taxable = Σ (net + fee إن كان الرسم داخل الوعاء) ، vat = round2(taxable × rate)
  //    ثم مطابقة Σ line.vat مع vat المستند وترحيل فرق الهللة لأكبر سطر (انظر 1.4)
  return summarize(order);
}
```

### 1.3 فك الضريبة والرسوم من السعر الشامل (Back-solve)
لنسبة ضريبة `r`، ورسم بنسبة `f` وحد أدنى `m` (رسوم التبغ — القيم من الإعدادات):

```
بدون رسم:      net = round2(P / (1 + r))           vat = P − net
مع رسم نسبي:   net = P / ((1 + r)(1 + f))          ← إذا كان net × f ≥ m
مع الحد الأدنى: net = P / (1 + r) − m               ← إذا كان net × f < m   (fee = m)
               fee = max(net × f, m)  ثم  vat = P − net − fee     (الوعاء = net + fee)
```
- إذا كان الرسم **خارج** وعاء الضريبة (`is_vat_base_inclusive = false`): `vat = round2(net × r)` و `fee` يُضاف بعده، فتتغير المعادلات بنفس المنطق.
- `min_basis = per_line` يطبّق الحد الأدنى على كل سطر؛ `per_invoice` يجمع سطور التبغ أولاً ثم يطبّقه مرة واحدة ويوزّع الرسم نسبياً.
- الخصم على صنف تبغ يُخفض `net` ولكن **لا يُنزل الرسم تحت حده الأدنى** — لذا قد لا يساوي الخصم الفعلي ما أدخله الكاشير؛ الشاشة تُظهر الفرق بوضوح.

### 1.4 مطابقة التقريب
- كل سطر: `net` مقرّب لمنزلتين و `vat = payable − net − fee` (فيبقى السطر مطابقاً لسعر المنيو).
- المستند: `vat_doc = round2(Σtaxable × r)`. إذا اختلف عن `Σ line.vat` بهللات، يُعدَّل `vat` و`net` للسطر الأكبر بمقدار الفرق (يبقى الإجمالي ثابتاً).
- **بوابة القبول:** كل حالات Golden tests (أصناف شاملة/غير شاملة، خصومات، تبغ، كميات كسرية للموازين، مرتجع جزئي) تُمرَّر على **أداة التحقق الرسمية في ZATCA SDK** — لا يُعتمد أي إصدار من محرك التسعير بدون نجاحها.

### 1.5 باركود الموازين
```ts
function parseScaleBarcode(code: string, formats: ScaleFormat[]) {
  const f = formats.find(f => code.length === f.total_length && code.startsWith(f.prefix));
  if (!f) return null;                                     // ليس باركود ميزان → بحث عادي في item_units.barcode
  if (f.has_check_digit && !validEan13(code)) throw 'INVALID_CHECK_DIGIT';
  const plu   = code.substr(f.plu_start, f.plu_length);
  const value = Number(code.substr(f.value_start, f.value_length)) / 10 ** f.value_decimals;
  const item  = findItemByPlu(plu);
  return f.value_type === 'weight'
    ? { item, qty: value }                                  // كجم → السعر من المنيو
    : { item, qty: round3(value / priceOf(item)), fixedTotal: value };  // باركود سعر
}
```

---

## 2. مزامنة الأوفلاين (Offline Sync)

### 2.1 تصنيف البيانات — كل صنف له استراتيجية مختلفة
| الصنف | أمثلة | المصدر الموثوق | التعارض |
|------|------|---------------|--------|
| **A. بيانات أساسية** | الأصناف، الأسعار، الضرائب، المستخدمون، الصلاحيات | الخادم | لا تعارض: الجهاز يسحب فقط |
| **B. معاملات نهائية (Append-only)** | الفواتير، المدفوعات، حركات الصندوق، الهالك، أحداث الطلب | الجهاز الذي أنشأها | **مستحيل** — معرّفات UUIDv7 فريدة، والدمج = اتحاد مجموعات |
| **C. حالة مشتركة قابلة للتعديل** | الطلب المفتوح على طاولة يخدمها أكثر من جهاز، حالة الطاولة، توفر الصنف، بيانات العميل | مدمجة | قواعد دمج محددة (2.5) |

### 2.2 على الجهاز: كل عملية = معاملة محلية واحدة
```ts
async function execute(useCase) {
  await localDb.transaction(async tx => {
    const result = await useCase.apply(tx);                 // تعديل الجداول المحلية
    for (const op of result.ops) {
      await tx.insert('sync_ops', {
        op_id: uuidv7(), device_seq: await tx.nextSeq(),    // تسلسل رتيب لكل جهاز، بلا فجوات
        hlc: hlc.tick(), ...op, status: 'pending' });
    }
  });
  syncEngine.kick();                                        // محاولة فورية إن وُجد اتصال
}
```
- **HLC (Hybrid Logical Clock):** `physical_ms : counter : device_id` — يرتّب الأحداث عبر الأجهزة حتى مع انحراف الساعات، ويُحدَّث عند استقبال أي رسالة (`hlc.receive(remote)`).
- **انحراف الساعة:** كل رد من الخادم يحمل وقته؛ انحراف > 2 دقيقة → تنبيه للمدير (توقيت الفاتورة الضريبية يجب أن يكون صحيحاً)، و > 15 دقيقة → منع إصدار الفواتير حتى تُصحح الساعة.

### 2.3 الدفع (Push)
```ts
async function pushLoop() {
  while (true) {
    const batch = await localDb.pendingOps({ orderBy: 'device_seq', limit: 200 });
    if (!batch.length) return;
    const res = await api.post('/v1/sync/push', { device_id, ops: batch }).catch(backoff);
    for (const r of res.results) await localDb.markOp(r.op_id, r.status, r.server_state);
    if (res.missing_seq.length) await localDb.resetToPending(res.missing_seq);
  }
}
// backoff: 1s, 2s, 4s … حتى 60s مع jitter ±20%
```
**على الخادم — لكل عملية بالترتيب:**
```ts
async function applyOp(op) {
  return db.tx(async tx => {
    if (await tx.exists('integ.sync_ops', { op_id: op.op_id })) return previousResult(op);  // idempotent
    const last = await tx.lastSeq(op.device_id);
    if (op.device_seq > last + 1) return { status: 'deferred', missing: range(last + 1, op.device_seq) };
    const result = await handlers[op.type](tx, op);          // invoice.issue, order.line_add, ...
    await tx.insert('integ.sync_ops', { ...op, status: result.status, result });
    await tx.insert('integ.outbox', result.events);           // نفس المعاملة
    return result;
  });
}
```
الفاتورة الواردة من الجهاز (`invoice.issue`) يتحقق منها الخادم: `icv == egs.last_icv + 1` و `pih == egs.last_hash` وإعادة حساب الهاش من XML وإعادة حساب الإجماليات. أي فشل ← لا تُرفض الفاتورة (هي صادرة فعلاً للعميل) بل تُقبل وتُعلَّم `integrity_alert` وتُرسل لفريق الدعم — رفضها يُفقد السجل الضريبي.

### 2.4 السحب (Pull)
```ts
async function pull() {
  let cursor = localDb.meta('cursor');
  do {
    const { changes, next_cursor, has_more } = await api.get('/v1/sync/pull', { cursor });
    await localDb.transaction(tx => {
      for (const c of changes) c.deleted ? tx.delete(c.entity, c.id) : tx.upsert(c.entity, c.row);
      tx.setMeta('cursor', next_cursor);                     // في نفس المعاملة — لا ضياع ولا تكرار
    });
    cursor = next_cursor;
  } while (has_more);
}
```
- يُشغَّل عند الاتصال، وكل 30 ثانية، وفوراً عند إشعار WebSocket `sync.hint`.
- الحذف المنطقي (Tombstones) يُحتفظ به 30 يوماً؛ جهاز غاب أكثر من ذلك يعيد `bootstrap`.

### 2.5 دمج الطلب المفتوح بين جهازين (الصنف C)
الطلب المفتوح مُمثَّل كـ **سجل أحداث** (`order_events`) والحالة = إعادة تشغيل الأحداث مرتبة بـ HLC:

| نوع التغيير | قاعدة الدمج | لماذا |
|------------|-----------|------|
| إضافة سطر | اتحاد (كل سطر له `id` فريد) | الإضافتان صحيحتان، لا تضيع إحداهما |
| حذف سطر | الحذف يفوز (Tombstone) | إذا حذفه أحد، لا يعود |
| تغيير كمية/ملاحظة سطر | آخر كاتب يفوز بـ HLC **على مستوى الحقل** | تعارض نادر وغير مالي قبل الدفع |
| الطاولة، العميل، النادل | آخر كاتب يفوز بـ HLC | |
| الحالة | آلة حالات **رتيبة**: الحالة الأعلى تفوز (`open < fired < ready < closed`) ؛ `voided` نهائية | لا يعود طلب مغلق لمفتوح |
| إضافة بعد الإغلاق | **لا تُدمج في الفاتورة** — تُنشأ تلقائياً "طلب ملحق" على نفس الطاولة + تنبيه للكاشير | الفاتورة الضريبية صدرت ولا تُعدل |
| دفع من جهازين | الفاتورتان صحيحتان (كل جهاز سلسلة مستقلة) — الثانية تُكتشف كـ "دفع مزدوج" وتُعالج بإشعار دائن + استرداد بموافقة المدير | حالة نادرة جداً بوجود القفل (2.6) |

### 2.6 تقليل التعارض: قفل التعديل عبر الـ LAN
- داخل الفرع، الـ **Branch Hub** يمنح "عقد تعديل" (lease) على الطلب لمدة 60 ثانية تتجدد أثناء فتحه على الشاشة.
- الجهاز الآخر يرى الطلب "مفتوح على جهاز R02" ويستطيع الإضافة (اتحاد آمن) لكن لا يستطيع **الدفع** أو الحذف حتى ينتهي العقد أو يطلب تسليمه.
- عند انقطاع الـ LAN أيضاً: يعمل كل جهاز منفرداً بقواعد 2.5.

### 2.7 حماية البيانات قبل وصولها للسحابة
- كل جهاز POS يرسل عملياته للـ Hub أيضاً عبر الـ LAN (نسخة ثانية). إذا تلف جهاز قبل المزامنة، يرفع الـ Hub عملياته نيابة عنه (نفس `op_id` → لا تكرار).
- قاعدة SQLite مشفرة (SQLCipher) بمفتاح في Keystore الجهاز.

### 2.8 حدود التشغيل أوفلاين
| البند | السلوك |
|------|-------|
| فواتير مبسطة | مسموحة؛ تنبيه بعد 12 ساعة دون مزامنة (مهلة التبليغ 24 ساعة) |
| فواتير قياسية B2B | تُحفظ "بانتظار الاعتماد" ولا تُسلَّم للمشتري حتى الاعتماد |
| الدفع الإلكتروني | جهاز الشبكة مستقل؛ روابط الدفع (Tap/Moyasar) تتطلب اتصالاً |
| الكوبونات | تُقبل إذا `offline_allowed`؛ تجاوز حد الاستخدام يُكتشف عند المزامنة ويُبلَّغ عنه |
| البيع بالأجل | يعتمد على آخر رصيد محلي + المعلّق محلياً؛ إعداد لمنعه أوفلاين |
| منصات التوصيل | لا تصل الطلبات (تأتي عبر السحابة) — يُوقف استقبالها تلقائياً في المنصات عند فقد الفرع للاتصال > 3 دقائق |

---

## 3. حساب التكلفة والوصفات والتصنيع

### 3.1 متوسط التكلفة المرجح المستمر (Perpetual WAC) — لكل صنف في كل مخزن
```ts
function postInbound(bal: Balance, qty: Dec, unitCost: Dec): Move {   // شراء، استلام تحويل، إنتاج
  if (bal.qty >= 0) {
    bal.avg = (bal.qty * bal.avg + qty * unitCost) / (bal.qty + qty);
  } else {
    // مخزون سالب: بيع سبق الشراء (شائع مع الأوفلاين)
    const covered = min(qty, -bal.qty);                     // الجزء الذي يغطي السالب
    const revaluation = covered * (unitCost - bal.avg);     // فرق التكلفة المؤقتة
    emit('cost.revaluation', { amount: revaluation });       // قيد: تكلفة مبيعات ↔ مخزون
    bal.avg = unitCost;                                       // السالب أُغلق بالتكلفة الحقيقية
  }
  bal.qty += qty;
  return move(+qty, unitCost, { balance_qty_after: bal.qty, avg_cost_after: bal.avg });
}

function postOutbound(bal: Balance, qty: Dec): Move {          // بيع، صرف، هالك، تحويل صادر
  const cost = bal.avg > 0 ? bal.avg : (bal.last_cost ?? standardCost(item));  // لا تكلفة صفرية
  bal.qty -= qty;
  return move(-qty, cost, { is_provisional: bal.qty < 0 });
}
```
- **التكلفة الحقيقية للشراء** = (السعر − الخصم + نصيب السطر من مصاريف الشحن موزعة بالقيمة) ÷ الكمية بالوحدة الأساسية. ضريبة المدخلات القابلة للاسترداد **لا تدخل** في التكلفة.
- الحركات تُرحّل بترتيب **وصولها** للخادم (لا يُعاد حساب التاريخ بأثر رجعي) — هذا يجعل النظام بسيطاً وقابلاً للتدقيق، والفروقات الناتجة عن تأخر المزامنة تظهر صراحة كـ `cost.revaluation`.

### 3.2 تفجير الوصفة عند البيع (BOM Explosion)
```ts
function explode(itemId, sizeId, qty, at: Date, depth = 0): Consumption[] {
  if (depth > 6) throw 'RECIPE_TOO_DEEP';                    // الحلقات تُمنع عند الحفظ (3.4)
  const item = items[itemId];
  const recipe = activeRecipe(itemId, sizeId, at);           // النسخة السارية وقت البيع
  if (!recipe) return item.is_stock_tracked ? [{ itemId, qty }] : [];   // صنف جاهز (مثل علبة مشروب)

  const out: Consumption[] = [];
  for (const c of recipe.components) {
    const need = qty * (c.qty / recipe.yield_qty) * (1 + c.waste_pct);
    const comp = items[c.component_item_id];
    if (comp.item_type === 'semi_finished' && !comp.is_stock_tracked) {
      out.push(...explode(comp.id, null, need, at, depth + 1)); // يُحضّر عند الطلب → نزول للمواد الخام
    } else {
      out.push({ itemId: comp.id, qty: need });              // خام، أو شبه منتهٍ مُنتَج مسبقاً (له رصيد)
    }
  }
  return out;
}

function consumeForInvoiceLine(line: InvoiceLine) {
  let parts = explode(line.item_id, line.size_id, line.qty * line.unit_factor, line.issued_at);
  for (const m of line.modifiers) {                           // "حليب شوفان بدل العادي"
    if (m.replaces) parts = replaceComponent(parts, m.replaces, m.linked_item_id, m.linked_qty);
    else if (m.linked_item_id) parts.push(...explode(m.linked_item_id, null, m.linked_qty * line.qty, line.issued_at));
  }
  const merged = groupSum(parts, 'itemId');
  const wh = salesWarehouse(line.branch_id, line.item_id);    // المطبخ / البار حسب الإعداد
  const moves = StockLedger.post(merged.map(p => outbound(wh, p.itemId, p.qty, 'sale', line)));
  line.cost_amount = sum(moves, m => -m.value);               // تكلفة السطر الحقيقية
}
```
- الكومبو: يُفجَّر كل مكوّن مختار على حدة؛ الإيراد يُوزع على المكونات حسب `price_share` للتقارير.
- المرتجع (إشعار دائن مع `restock=true`): حركة واردة بنفس التكلفة التي خرجت بها (من `invoice_lines.unit_cost`) — لا بالمتوسط الحالي. بدون restock (طعام مُحضَّر) ← لا حركة، ويُسجل هالكاً إن لزم.
- سطر حُذف بعد إرساله للمطبخ مع `is_waste_on_void` ← نفس التفجير لكن بنوع حركة `waste`.

### 3.3 أمر الإنتاج (المنتجات شبه المنتهية)
```ts
function completeProduction(po: ProductionOrder) {
  const components = po.actual_components ?? scale(po.recipe.components, po.planned_qty / po.recipe.yield_qty);
  const consumed = StockLedger.post(components.map(c => outbound(po.warehouse_id, c.item_id, c.qty, 'production_consume', po)));
  const totalCost = sum(consumed, m => -m.value);
  const unitCost  = totalCost / po.actual_qty;               // الفاقد الفعلي يرفع تكلفة الوحدة تلقائياً
  StockLedger.post([inbound(po.output_warehouse_id, po.item_id, po.actual_qty, unitCost, 'production_output', po)]);
  emit('production.completed', { totalCost, unitCost, yieldVariance: po.actual_qty - po.planned_qty });
}
```

### 3.4 التحقق من الوصفة عند الحفظ
- منع الحلقات: DFS على رسم المكونات؛ وجود عقدة في المسار الحالي ← رفض (`RECIPE_CYCLE: صلصة ← صلصة أساس ← صلصة`).
- كل مكوّن يجب أن تكون وحدته قابلة للتحويل لوحدة الصنف الأساسية (نفس البُعد: كتلة/حجم/عدد) أو له معامل صريح في `item_units`.
- تعديل وصفة لها مبيعات ← **نسخة جديدة** (`version+1`, `valid_from = now`) لا تعديل في مكانها؛ التقارير التاريخية تبقى صحيحة.

### 3.5 التكلفة النظرية وانحراف التكلفة (Food Cost Variance)
```
التكلفة النظرية للصنف   = Σ مكونات الوصفة × متوسط تكلفة المكوّن الحالي   (تُحدَّث بحدث cost.updated)
نسبة تكلفة الطعام       = التكلفة النظرية ÷ سعر البيع الصافي

لكل مادة خام في فترة (بين جردين):
الاستهلاك الفعلي   = رصيد أول المدة + المشتريات + الوارد بالتحويل + الإنتاج − الصادر بالتحويل − رصيد آخر المدة (الجرد)
الاستهلاك النظري   = Σ ما فجّرته المبيعات + ما استهلكه الإنتاج
الهالك المسجل      = Σ حركات waste
الانحراف غير المبرر = الفعلي − النظري − الهالك المسجل        ← بالكمية وبالقيمة (× متوسط التكلفة)
```
هذا هو تقرير **"انحراف التكلفة"** و **"التكلفة الحقيقية"**: انحراف موجب كبير = سرقة، تقديم زائد عن الوصفة، أو هالك غير مسجل.

### 3.6 التحويل بين الفروع
- **بسعر التكلفة:** الصادر بمتوسط المرسل، والوارد بنفس التكلفة → متوسط المستلم يتأثر بها.
- **بسعر البيع:** الصادر بمتوسط المرسل (يخرج من دفاتره بتكلفته)، والوارد بسعر التحويل؛ الفرق "أرباح تحويلات داخلية" تُستبعد في التقرير الموحد للشركة.
- الاستلام الجزئي: `qty_sent − qty_received` يُسجَّل "فاقد نقل" على المرسل بعد موافقة.

---

## 4. إدارة السائقين والطلبات (Dispatch)

### 4.1 المدخلات
- **التوصيلات المعلقة:** موقع التسليم، `ready_at` المتوقع (من وقت التحضير)، `promised_at`.
- **السائقون المتاحون:** الموقع الحالي (أو الفرع إن كانوا فيه)، السعة `max_batch`، العهدة النقدية مقابل `cash_limit`، عدد طلبات اليوم.
- **مصفوفة أزمنة الطريق:** Google Distance Matrix مع كاش بمفتاح (geohash-7 للمصدر × geohash-7 للوجهة × شريحة الساعة) لمدة 15 دقيقة لتقليل التكلفة.

### 4.2 الخطوة 1 — تجميع الطلبات في دفعات (Batching)
```ts
function buildBatches(pending: Delivery[], cfg): Batch[] {
  const batches: Batch[] = [];
  for (const d of sortBy(pending, 'promised_at')) {
    let best: { b: Batch, extra: number } | null = null;
    for (const b of batches) {
      if (b.stops.length >= cfg.maxBatch) continue;
      if (Math.abs(d.ready_at - b.readyAt) > cfg.maxReadyGapMin) continue;      // لا ننتظر طلباً متأخراً كثيراً
      const route = bestRoute([...b.stops, d]);                                  // 4.3
      const extra = route.duration - b.route.duration;                           // التحويلة الإضافية
      if (extra > cfg.maxDetourMin) continue;
      if (!route.allOnTime) continue;                                            // كل الطلبات تبقى ضمن الموعد
      if (!best || extra < best.extra) best = { b, extra };
    }
    best ? insert(best.b, d) : batches.push(newBatch(d));
  }
  return batches;
}
// افتراضات قابلة للضبط لكل فرع: maxBatch = 3, maxReadyGapMin = 7, maxDetourMin = 8
```

### 4.3 ترتيب نقاط التوقف
- ≤ 4 نقاط: تجربة كل التباديل (4! = 24) واختيار أقل زمن يحقق المواعيد.
- أكثر: Nearest-neighbour ثم تحسين 2-opt.
- الزمن المتوقع = زمن الخريطة × معامل مُتعلَّم لكل فرع وساعة (متوسط متحرك أُسّي من الرحلات الفعلية) + 3 دقائق لكل تسليم.

### 4.4 الخطوة 2 — إسناد الدفعات للسائقين
```ts
function assign(batches: Batch[], drivers: Driver[]): Assignment[] {
  const eligible = drivers.filter(d => d.status === 'available' || willReturnSoon(d))
                          .filter(d => d.cash_custody < (d.cash_limit ?? Infinity));
  // مصفوفة تكلفة سائق × دفعة
  const cost = (d: Driver, b: Batch) =>
        etaToBranch(d)                                          // متى يصل للفرع
      + max(0, etaToBranch(d) - b.readyAt) * 0                  // الانتظار على الطلب لا يكلف
      + lateness(d, b) * W_LATE                                 // تأخر أي توصيلة عن promised_at (وزن عالٍ)
      + (d.ordersToday - avgOrdersToday) * W_FAIR               // العدالة بين السائقين
      + (d.cash_custody / (d.cash_limit ?? 1e9)) * W_CASH;      // تقليل تراكم النقد
  return hungarian(eligible, batches, cost);                    // حل أمثل؛ الأحجام صغيرة في الفرع
}
```

### 4.5 دورة التشغيل
- تُعاد الخوارزمية عند: `order.ready`، سائق أصبح متاحاً، توصيلة جديدة — مع **debounce 15 ثانية** لتجميع الأحداث.
- الوضع: `auto` (إسناد مباشر) أو `suggest` (اقتراح يؤكده المشرف). **الإسناد اليدوي يفوز دائماً** ولا تلغيه الخوارزمية.
- السائق يجب أن يقبل خلال 60 ثانية، وإلا يُعاد الإسناد ويُسجل الرفض.
- المسافة من الفرع > نصف قطر التوصيل أو خارج حدود الحي (`districts.zone`) ← تُرفض عند إنشاء الطلب.

### 4.6 تتبع الموقع
- التطبيق يسجل نقطة كل 10 ثوانٍ أثناء الرحلة (30 ثانية خارجها)، ويُرسل دفعات؛ يُخزن محلياً عند الانقطاع.
- الخادم: آخر موقع في Redis (`GEO`) للوحة الحية + الكتابة في `driver_locations` المقسّم.
- تنبيهات: سائق متوقف > 10 دقائق خارج نقطة تسليم، أو ابتعد عن المسار > 2 كم.

### 4.7 حساب السائق (التسوية)
```
المتوقع نقداً = Σ collected_amount للتوصيلات المسلّمة "نقداً" غير المسوّاة
الفرق        = المستلم فعلياً − المتوقع
              سالب → ذمة على السائق (عجز) بقيد، يُخصم من الراتب بموافقة
عمولة السائق = Σ (رسم ثابت لكل توصيلة + لكل كم) حسب إعداد الفرع
```
التسوية تُغلق التوصيلات المعنية، تُسجل حركة `driver_settlement` في صندوق الكاشير المستلم، وتُصفّر العهدة.

---

## 5. توليد الفاتورة الإلكترونية (ZATCA)

### 5.1 دورة حياة وحدة EGS (لكل جهاز)
```mermaid
stateDiagram-v2
  [*] --> new
  new --> csr_created: الجهاز يولّد مفتاح secp256k1 + CSR (المفتاح الخاص لا يغادر الجهاز)
  csr_created --> compliance: POST /compliance + OTP من بوابة فاتورة
  compliance --> compliance_passed: إرسال فواتير اختبار لكل نوع مفعّل (قياسية/مبسطة + إشعارات)
  compliance_passed --> production: POST /production/csids
  production --> production: تجديد قبل الانتهاء
  production --> expired
  production --> revoked
```

### 5.2 خطوات إصدار الفاتورة على الجهاز (معاملة محلية واحدة)
```ts
async function issueInvoice(order, kind: 'simplified' | 'standard', docType = '388') {
  return localDb.transaction(async tx => {
    const egs  = await tx.egs();                                   // ICV و آخر هاش لهذا الجهاز
    const icv  = egs.lastIcv + 1;
    const pih  = egs.lastHash ?? FIRST_PIH;
    const priced = priceOrder(order, ctx);                         // §1 — نفس المحرك المختبر

    // 1) بناء UBL 2.1 XML
    const xml = buildUbl({
      profileId: 'reporting:1.0',
      id: `${device.serial_prefix}-${pad(icv)}`, uuid: uuidv4(),
      issueDate, issueTime,                                       // بتوقيت الجهاز المتحقق منه (2.2)
      typeCode: docType,                                          // 388 فاتورة | 381 دائن | 383 مدين
      typeName: kind === 'standard' ? '0100000' : '0200000',
      currency: priced.currency, taxCurrency: 'SAR',
      icv, pih,                                                    // AdditionalDocumentReference ICV / PIH
      billingReference: order.originalInvoiceNo, reason: order.adjustmentReason,  // للإشعارات
      seller, buyer: kind === 'standard' ? buyerWithVatAndAddress : optionalBuyer,
      lines: priced.lines, taxTotals: priced.taxTotals, monetaryTotal: priced.totals,
    });

    // 2) الهاش: إزالة UBLExtensions و cac:Signature و مرجع QR ثم Canonicalization (C14N 1.1) ثم SHA-256
    const hashBytes = sha256(c14n11(stripForHash(xml)));
    const invoiceHash = base64(hashBytes);

    // 3) التوقيع: ECDSA-secp256k1 على الهاش بالمفتاح الخاص في Keystore + XAdES SignedProperties
    const signature = await keystore.signEcdsa(hashBytes);
    const signedXml = embedSignature(xml, { signature, certificate: egs.productionCsid,
                                            signingTime: now(), signedPropertiesHash });

    // 4) QR (TLV → Base64) ويُضاف للـ XML ويُطبع على الإيصال
    const qr = buildQr({ sellerName, vatNumber, timestamp: `${issueDate}T${issueTime}`,
                         total: priced.totals.payable, vat: priced.totals.vat,
                         invoiceHash, signature, publicKey: egs.publicKeyDer,
                         certSignature: kind === 'simplified' ? egs.csidCertSignature : undefined });

    // 5) حفظ ذرّي: الفاتورة + تقدم السلسلة + عملية مزامنة
    await tx.insertInvoice({ icv, pih, invoiceHash, qr, signedXml, ...priced });
    await tx.updateEgs({ lastIcv: icv, lastHash: invoiceHash });
    await tx.enqueueOp('invoice.issue', { ... });
    return { icv, invoiceHash, qr };
  });                                                            // فشل الطباعة لاحقاً لا يتراجع عن ICV
}

// قيمة PIH لأول فاتورة على الجهاز: Base64 لنص الـ hex الخاص بـ SHA-256("0")
const FIRST_PIH = 'NWZlY2ViNjZmZmM4NmYzOGQ5NTI3ODZjNmQ2OTZjNzljMmRiYzIzOWRkNGU5MWI0NjcyOWQ3M2EyN2ZiNTdlOQ==';
```

### 5.3 رمز QR بصيغة TLV
| Tag | القيمة | المرحلة |
|-----|-------|--------|
| 1 | اسم البائع | 1 و 2 |
| 2 | الرقم الضريبي للبائع | 1 و 2 |
| 3 | الطابع الزمني للفاتورة (ISO 8601) | 1 و 2 |
| 4 | إجمالي الفاتورة شامل الضريبة | 1 و 2 |
| 5 | إجمالي ضريبة القيمة المضافة | 1 و 2 |
| 6 | هاش الفاتورة (SHA-256) | 2 |
| 7 | توقيع ECDSA | 2 |
| 8 | المفتاح العام ECDSA | 2 |
| 9 | توقيع شهادة الختم من جهة ZATCA (للمبسطة) | 2 |

```ts
function tlv(tag: number, value: Uint8Array): Uint8Array {
  if (value.length > 255) throw new Error(`TLV tag ${tag} too long`);
  return Uint8Array.of(tag, value.length, ...value);
}
function buildQr(f): string {
  const enc = (s: string) => new TextEncoder().encode(s);          // UTF-8: الاسم العربي بعدد البايتات لا الحروف
  const parts = [
    tlv(1, enc(f.sellerName)), tlv(2, enc(f.vatNumber)), tlv(3, enc(f.timestamp)),
    tlv(4, enc(f.total.toFixed(2))), tlv(5, enc(f.vat.toFixed(2))),
    tlv(6, enc(f.invoiceHash)), tlv(7, enc(base64(f.signature))), tlv(8, f.publicKey),
  ];
  if (f.certSignature) parts.push(tlv(9, f.certSignature));
  return base64(concat(parts));
}
```
> **تنبيه دقة:** صيغة ترميز كل وسم (نص Base64 أم بايتات خام للوسوم 6–9)، وقواعد XML التفصيلية، تُطابق حرفياً مع **مواصفات ZATCA للبيانات والأمن (XML Implementation Standard + Security Features)** ونماذج الـ SDK الرسمي وقت التنفيذ، وتُقفل باختبارات Golden: فاتورة مولّدة عندنا يجب أن تنجح في أداة التحقق بالـ SDK قبل أي إصدار.

### 5.4 عامل التبليغ/الاعتماد (Worker على الخادم)
```ts
// يستهلك invoice.issued ؛ ترتيب صارم لكل جهاز (ICV تصاعدي) — partition key = device_id
async function submit(inv) {
  const mode = inv.zatca_kind === 'standard' ? 'clearance' : 'reporting';
  const res = await zatca[mode]({ invoiceHash: inv.invoice_hash, uuid: inv.uuid_zatca,
                                  invoice: base64(await storage.get(inv.xml_object_key)) },
                                 basicAuth(egs.production_csid, vault.get(egs.csid_secret_ref)));
  await db.insert('zatca.submissions', { ...res, attempt });
  switch (classify(res)) {
    case 'PASS':     return setStatus(inv, mode === 'clearance' ? 'cleared' : 'reported', res.clearedXml);
    case 'WARNING':  return setStatus(inv, 'warning'), notifyTenant(res.warnings);
    case 'ERROR':    return setStatus(inv, 'rejected'), openComplianceTicket(inv, res.errors);  // لا تعديل على الفاتورة
    case 'AUTH':     return suspendEgs(egs), alertUrgent();
    case 'RETRY':    return requeue(inv, backoff(attempt));          // 1د، 5د، 15د، 1س… مع jitter
  }
}
// مراقبة: فاتورة مبسطة pending > 12 ساعة ← تنبيه ؛ > 20 ساعة ← تصعيد
```

---

## 6. إغلاق الصندوق واليوم

### 6.1 إغلاق صندوق المستخدم
```
لكل طريقة دفع م:
  المتوقع[م] = (م == نقد ? العهدة الافتتاحية : 0)
             + Σ مدفوعات الجلسة بطريقة م − Σ المسترد بطريقة م
             + (م == نقد ? إيداعات − مصروفات − تحويلات للخزنة + تسويات السائقين المستلمة : 0)
  الفرق[م]   = المعدود[م] − المتوقع[م]
```
- **جرد أعمى:** الكاشير يُدخل المعدود قبل رؤية المتوقع (إلا بصلاحية `sales.cash.view_expected`)؛ إخفاء المبيعات عن الكاشير صلاحية مستقلة `reports.sales.view_totals`.
- تقرير الصندوق المطبوع: المتوقع، المعدود، الفرق لكل طريقة، عدد الفواتير، المرتجعات، الخصومات، الإلغاءات بعد الإرسال للمطبخ، فتح الدرج بدون بيع.

### 6.2 إغلاق اليوم
```ts
async function closeBusinessDay(day, mode: 'manual' | 'auto', user?) {
  if (mode === 'manual') require(user, day.seq > 1 || hasClosedToday(day.branch) ? 'sales.day.close_multiple' : 'sales.day.close');
  const openSessions = await sessions.open(day);
  if (openSessions.length) {
    if (mode === 'manual') throw 'CASH_SESSIONS_OPEN';
    for (const s of openSessions) await forceClose(s, { counted: null, flag: 'auto_closed_needs_review' });
  }
  const openOrders = await orders.open(day);
  if (openOrders.length && !branch.settings.carry_open_orders) throw 'OPEN_ORDERS';
  await orders.moveToNextDay(openOrders);                          // طلبات الطاولات المفتوحة تنتقل لليوم الجديد
  day.summary = await computeDaySummary(day);                      // لقطة مجمّدة لطباعة يوم سابق
  day.status = 'closed'; day.closed_at = now(); day.close_mode = mode;
  await openNextDay(day.branch, sameDate(now(), day.business_date) ? { seq: day.seq + 1 } : { seq: 1 });
  emit('day.closed', day);                                         // ترحيل ملخص اليوم، تقارير، إشعار المدير
}
// الإغلاق التلقائي: Scheduler لكل فرع على توقيته المحلي عند day_close_time
```
- **فواتير متأخرة الوصول** (جهاز كان أوفلاين وأصدر فواتير ضمن يوم أُغلق لاحقاً): تُنسب لليوم الذي كان مفتوحاً على الجهاز وقت إصدارها (`business_day_id` يأتي من الجهاز). ملخص ذلك اليوم يُعاد حسابه بقسم "تعديلات متأخرة" ظاهر، والطباعة اللاحقة تحمل علامة "محدّث بعد الإغلاق" — لا يُخفى أي فرق.
