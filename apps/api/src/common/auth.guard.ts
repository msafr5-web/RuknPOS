import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import { ProblemException } from './problem.filter';

// حماية مؤقتة بتوكن Bearer واحد من متغير البيئة API_TOKEN.
// تفشل مغلقة: إن لم يُضبط المتغير أو كان قصيراً، يُرفض كل طلب.
// يُستبدل لاحقاً بـ OIDC للوحة الإدارة وتوكنات الأجهزة (docs/03-api.md §1).
@Injectable()
export class ApiTokenGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const expected = process.env.API_TOKEN ?? '';
    if (expected.length < 32) {
      throw new ProblemException(503, 'AUTH_NOT_CONFIGURED', 'المصادقة غير مضبوطة', 'أضف API_TOKEN بطول 32 حرفاً على الأقل في إعدادات المشروع');
    }
    const req = context.switchToHttp().getRequest();
    const header: string = req.headers['authorization'] ?? '';
    const provided = header.startsWith('Bearer ') ? header.slice(7) : '';
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new ProblemException(401, 'UNAUTHORIZED', 'غير مصرّح', 'أرسل Authorization: Bearer <token>');
    }
    return true;
  }
}
