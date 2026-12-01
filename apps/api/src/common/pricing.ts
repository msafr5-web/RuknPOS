import { roundHalfUpDiv, roundToCents } from './money';

// محرك الضريبة (حسب docs/04-algorithms.md §1): السعر شامل الضريبة، ونفك الصافي منه.
// الخصومات والرسوم (التبغ) والعروض لم تُنفَّذ بعد.
export const VAT_RATE_PERCENT = 15n; // ضريبة القيمة المضافة السعودية القياسية؛ يُراجع مع المحاسب

export interface PricedAmounts {
  gross: bigint; // الشامل للضريبة، مقرّب لهللة
  net: bigint;   // الصافي قبل الضريبة
  vat: bigint;   // الضريبة = gross - net
}

// gross4 = سعر السطر الكلي بمقياس 4 منازل
export function priceInclusive(gross4: bigint): PricedAmounts {
  const gross = roundToCents(gross4);
  // net بالهللات = gross / (1 + r)، أي gross4 / (100 + r) كما في الاشتقاق في التوثيق
  const netCents = roundHalfUpDiv(gross, 100n + VAT_RATE_PERCENT);
  const net = netCents * 100n;
  return { gross, net, vat: gross - net };
}
