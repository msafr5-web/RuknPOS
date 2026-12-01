import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { formatDecimal, mulDecimal, parseDecimal } from '../common/money';
import { priceInclusive } from '../common/pricing';

export interface OrderLine {
  id: string;
  item_id: string;
  qty: string;
  unit_price: string;
  net: string;
  vat: string;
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
  subtotal_excl: string;
  vat_total: string;
  grand_total: string;
  version: number;
  opened_at: string;
}

interface IdempotencyEntry {
  bodyHash: string;
  status: number;
  response: unknown;
}

// تخزين في الذاكرة فقط: يُفقد عند إعادة تشغيل الخادم. يُستبدل بقاعدة بيانات.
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
    let vat = 0n;
    let grand = 0n;
    for (const line of order.lines) {
      const raw = mulDecimal(parseDecimal(line.unit_price), parseDecimal(line.qty));
      const p = priceInclusive(raw);
      line.line_total = formatDecimal(p.gross);
      line.net = formatDecimal(p.net);
      line.vat = formatDecimal(p.vat);
      subtotal += p.net;
      vat += p.vat;
      grand += p.gross;
    }
    order.subtotal_excl = formatDecimal(subtotal);
    order.vat_total = formatDecimal(vat);
    order.grand_total = formatDecimal(grand);
  }
}
