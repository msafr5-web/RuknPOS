// المبالغ: سلاسل عشرية بأربع منازل، بلا أرقام عائمة (docs/03-api.md §1)
const SCALE = 10000n;

export function parseDecimal(value: string): bigint {
  if (!/^-?\d+(\.\d{1,4})?$/.test(value)) {
    throw new Error(`invalid decimal: ${value}`);
  }
  const negative = value.startsWith('-');
  const [whole, frac = ''] = (negative ? value.slice(1) : value).split('.');
  const scaled = BigInt(whole) * SCALE + BigInt(frac.padEnd(4, '0'));
  return negative ? -scaled : scaled;
}

export function formatDecimal(scaled: bigint): string {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const whole = abs / SCALE;
  const frac = (abs % SCALE).toString().padStart(4, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

// ضرب مبلغ عشري في كمية عشرية؛ النتيجة بنفس المقياس (4 منازل)
export function mulDecimal(a: bigint, b: bigint): bigint {
  return (a * b) / SCALE;
}

// قسمة مع تقريب نصف لأعلى (a, b موجبان)
export function roundHalfUpDiv(a: bigint, b: bigint): bigint {
  return (2n * a + b) / (2n * b);
}

// تقريب المبلغ (بمقياس 4 منازل) إلى هللة واحدة (منزلتين)
export function roundToCents(scaled: bigint): bigint {
  return roundHalfUpDiv(scaled, 100n) * 100n;
}
