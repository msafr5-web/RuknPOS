import { Controller, Get, Header } from '@nestjs/common';

const ENDPOINTS = [
  ['POST', '/v1/sales/orders', 'إنشاء طلب (Idempotency-Key مطلوب)'],
  ['GET', '/v1/sales/orders?status=open', 'قائمة الطلبات'],
  ['GET', '/v1/sales/orders/{id}', 'تفاصيل طلب مع ETag'],
  ['POST', '/v1/sales/orders/{id}/lines', 'إضافة سطور (If-Match مطلوب)'],
  ['GET', '/health', 'فحص الحالة'],
];

@Controller()
export class AppController {
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  root() {
    const rows = ENDPOINTS.map(([m, p, d]) => `<tr><td>${m}</td><td><code>${p}</code></td><td>${d}</td></tr>`).join('');
    return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>RuknPOS API</title>
<style>body{font-family:system-ui,sans-serif;max-width:800px;margin:40px auto;padding:0 16px;color:#222}table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:8px;text-align:right}code{direction:ltr;display:inline-block}</style>
</head><body><h1>RuknPOS API</h1><p>واجهات مرحلة أولى من <code>docs/03-api.md</code>. التخزين في الذاكرة مؤقتاً. واجهات الطلبات تتطلب Authorization: Bearer بتوكن من إعداد API_TOKEN. الضريبة 15% شاملة للسعر، والخصومات والرسوم لم تُنفَّذ بعد.</p>
<table><tr><th>الطريقة</th><th>المسار</th><th>الوصف</th></tr>${rows}</table></body></html>`;
  }

  @Get('health')
  health() {
    return { status: 'ok' };
  }
}
