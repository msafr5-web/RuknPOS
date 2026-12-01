import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import { randomUUID } from 'crypto';

// أخطاء بصيغة RFC 9457 (docs/03-api.md §9)
export class ProblemException extends HttpException {
  constructor(status: number, code: string, title: string, detail?: string, extra: Record<string, unknown> = {}) {
    super({ status, code, title, detail, ...extra }, status);
  }
}

@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse();
    const req = ctx.getRequest();
    const traceId = randomUUID().replace(/-/g, '');

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: Record<string, unknown> = { code: 'INTERNAL_ERROR', title: 'خطأ داخلي' };

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const r = exception.getResponse();
      body = typeof r === 'object' && r !== null ? (r as Record<string, unknown>) : { code: 'HTTP_ERROR', title: String(r) };
    }

    res.status(status).type('application/problem+json').send({
      type: `https://docs.ruknpos.app/errors/${String(body.code ?? 'error').toLowerCase().replace(/_/g, '-')}`,
      title: body.title,
      status,
      code: body.code,
      detail: body.detail,
      ...Object.fromEntries(Object.entries(body).filter(([k]) => !['status', 'code', 'title', 'detail'].includes(k))),
      instance: req.url,
      trace_id: traceId,
    });
  }
}
