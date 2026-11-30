import { ArgumentsHost, Catch, HttpException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';

/** Logs every server-side failure (5xx / unexpected) with route and user, then lets Nest respond as usual. */
@Catch()
export class AllExceptionsFilter extends BaseExceptionFilter {
  private readonly log = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost) {
    const req = host.switchToHttp().getRequest<{ method?: string; originalUrl?: string; user?: { sub?: string; role?: string } }>();
    const status = exception instanceof HttpException ? exception.getStatus() : 500;
    if (status >= 500) {
      const err = exception instanceof Error ? exception : new Error(String(exception));
      this.log.error(`${req?.method} ${(req?.originalUrl || '').split('?')[0]} → ${status} (user ${req?.user?.sub ?? 'anon'}/${req?.user?.role ?? '-'}): ${err.message}`, err.stack);
    }
    super.catch(exception, host);
  }
}
