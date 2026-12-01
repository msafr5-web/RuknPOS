import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiTokenGuard } from '../common/auth.guard';
import { randomUUID } from 'crypto';
import { Response } from 'express';
import { parseDecimal } from '../common/money';
import { ProblemException } from '../common/problem.filter';
import { Order, OrdersStore, OrderLine } from './orders.store';

interface CreateOrderBody {
  id?: string;
  branch_id?: string;
  order_type?: string;
  currency?: string;
  opened_at?: string;
  lines?: Array<{ id?: string; item_id: string; qty: string; unit_price: string; notes?: string }>;
}

interface AddLinesBody {
  lines: Array<{ id?: string; item_id: string; qty: string; unit_price: string; notes?: string }>;
}

const ORDER_TYPES = ['dine_in', 'takeaway', 'delivery', 'reservation'];

function validateLine(l: { item_id?: string; qty?: string; unit_price?: string }) {
  if (!l.item_id) throw new ProblemException(422, 'VALIDATION_FAILED', 'بيانات غير صالحة', 'item_id مطلوب');
  try {
    if (parseDecimal(l.qty ?? '') <= 0n) throw new Error();
    parseDecimal(l.unit_price ?? '');
  } catch {
    throw new ProblemException(422, 'VALIDATION_FAILED', 'بيانات غير صالحة', 'qty وunit_price يجب أن يكونا أرقاماً عشرية صالحة، وqty أكبر من صفر');
  }
}

@UseGuards(ApiTokenGuard)
@Controller('v1/sales/orders')
export class OrdersController {
  constructor(private readonly store: OrdersStore) {}

  // POST /v1/sales/orders — إنشاء طلب (Idempotency-Key إلزامي)
  @Post()
  create(
    @Body() body: CreateOrderBody,
    @Headers('idempotency-key') idemKey: string | undefined,
    @Headers('x-branch-id') branchHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!idemKey) throw new ProblemException(400, 'IDEMPOTENCY_KEY_REQUIRED', 'مفتاح Idempotency مطلوب', 'أرسل هيدر Idempotency-Key');

    const bodyHash = this.store.hashBody(body);
    const previous = this.store.findIdempotent(idemKey);
    if (previous) {
      if (previous.bodyHash !== bodyHash) {
        throw new ProblemException(409, 'IDEMPOTENCY_MISMATCH', 'مفتاح Idempotency مستخدم بجسم مختلف');
      }
      res.status(previous.status);
      return previous.response;
    }

    const orderType = body.order_type ?? 'dine_in';
    if (!ORDER_TYPES.includes(orderType)) {
      throw new ProblemException(422, 'VALIDATION_FAILED', 'بيانات غير صالحة', `order_type يجب أن يكون أحد: ${ORDER_TYPES.join(', ')}`);
    }
    const lines = body.lines ?? [];
    lines.forEach(validateLine);

    const id = body.id ?? randomUUID();
    if (this.store.get(id)) {
      throw new ProblemException(409, 'ORDER_EXISTS', 'الطلب موجود مسبقاً', `id=${id}`);
    }

    const order: Order = {
      id,
      branch_id: body.branch_id ?? branchHeader ?? null,
      order_type: orderType,
      status: 'open',
      currency: body.currency ?? 'SAR',
      lines: lines.map((l) => ({
        id: l.id ?? randomUUID(),
        item_id: l.item_id,
        qty: l.qty,
        unit_price: l.unit_price,
        line_total: '0.0000',
        net: '0.0000',
        vat: '0.0000',
        notes: l.notes,
      })),
      subtotal_excl: '0.0000',
      vat_total: '0.0000',
      grand_total: '0.0000',
      version: 1,
      opened_at: body.opened_at ?? new Date().toISOString(),
    };
    OrdersStore.recalc(order);
    this.store.save(order);

    res.status(201).setHeader('ETag', `"${order.version}"`);
    this.store.saveIdempotent(idemKey, { bodyHash, status: 201, response: order });
    return order;
  }

  // GET /v1/sales/orders?status=open
  @Get()
  list(@Query('status') status?: string, @Query('limit') limit = '50') {
    const n = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
    const data = this.store.list(status).slice(0, n);
    return { data, next_cursor: null };
  }

  // GET /v1/sales/orders/:id
  @Get(':id')
  get(@Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const order = this.store.get(id);
    if (!order) throw new ProblemException(404, 'ORDER_NOT_FOUND', 'الطلب غير موجود');
    res.setHeader('ETag', `"${order.version}"`);
    return order;
  }

  // POST /v1/sales/orders/:id/lines — يتطلب If-Match
  @Post(':id/lines')
  @HttpCode(200)
  addLines(
    @Param('id') id: string,
    @Body() body: AddLinesBody,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const order = this.store.get(id);
    if (!order) throw new ProblemException(404, 'ORDER_NOT_FOUND', 'الطلب غير موجود');
    if (!ifMatch) throw new ProblemException(428, 'PRECONDITION_REQUIRED', 'مطلوب If-Match', 'أرسل ETag الحالي للطلب');
    if (ifMatch !== `"${order.version}"`) {
      throw new ProblemException(412, 'VERSION_CONFLICT', 'الطلب عُدّل من جهاز آخر', 'أعد تحميل الطلب ثم حاول مجدداً');
    }
    if (order.status !== 'open') throw new ProblemException(409, 'ORDER_NOT_OPEN', 'الطلب غير مفتوح');

    const newLines = body.lines ?? [];
    if (newLines.length === 0) throw new ProblemException(422, 'VALIDATION_FAILED', 'بيانات غير صالحة', 'lines فارغة');
    newLines.forEach(validateLine);

    order.lines.push(
      ...newLines.map(
        (l): OrderLine => ({
          id: l.id ?? randomUUID(),
          item_id: l.item_id,
          qty: l.qty,
          unit_price: l.unit_price,
          line_total: '0.0000',
        net: '0.0000',
        vat: '0.0000',
          notes: l.notes,
        }),
      ),
    );
    OrdersStore.recalc(order);
    order.version += 1;
    this.store.save(order);
    res.setHeader('ETag', `"${order.version}"`);
    return order;
  }
}
