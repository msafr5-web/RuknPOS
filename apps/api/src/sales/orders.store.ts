import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { formatDecimal, mulDecimal, parseDecimal } from '../common/money';

export interface OrderLine {
  id: string;
  item_id: string;
  qty: string;
  unit_price: string;
  line_total: string;
  notes?: string;
}

export interface Order {
  id: string;
  branch_id: string | null;
  order_type: string;
  status: 'open' | 'cancelled';
  currency: string;
  lines: OrderLine[];
  subtotal: string;
  version: number;
  opened_at: string;
}

interface IdempotencyEntry {
  bodyHash: string;
  status: number;
  response: unknown;
}

// تخزين في الذاكرة فقط: يُفقد عند إعادة تشغيل الخادم. ليس قاعدة بيانات حقيقية بعد.
@Injectable()
export class OrdersStore {
  private orders = new Map<string, Order>();
  private idempotency = new Map<string, IdempotencyEntry>();

  hashBody(body: unknown): string {
    return createHash('sha256').update(JSON.stringify(body ?? null)).digest('hex');
  }

  findIdempotent(key: string): IdempotencyEntry | undefined {
    return this.idempotency.get(key);
  }

  saveIdempotent(key: string, entry: IdempotencyEntry) {
    this.idempotency.set(key, entry);
  }

  list(status?: string): Order[] {
    return [...this.orders.values()].filter((o) => !status || o.status === status);
  }

  get(id: string): Order | undefined {
    return this.orders.get(id);
  }

  save(order: Order) {
    this.orders.set(order.id, order);
  }

  static recalc(order: Order) {
    let subtotal = 0n;
    for (const line of order.lines) {
      line.line_total = formatDecimal(mulDecimal(parseDecimal(line.unit_price), parseDecimal(line.qty)));
      subtotal += parseDecimal(line.line_total);
    }
    order.subtotal = formatDecimal(subtotal);
  }
}
