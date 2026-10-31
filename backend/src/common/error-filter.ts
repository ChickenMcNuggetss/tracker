import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { RequestWithId } from './request-context';

export interface ApiErrorDetails {
  mutationId?: string;
  expectedRevision?: string | null;
  currentRevision?: string | null;
  fields?: string[];
}

export class ApiException extends HttpException {
  constructor(readonly code: string, status: number, readonly safeDetails?: ApiErrorDetails) {
    super(code, status);
  }
}

@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const request = host.switchToHttp().getRequest<Request>();
    const status = exception instanceof HttpException ? exception.getStatus() :
      typeof exception === 'object' && exception !== null && 'status' in exception &&
      [400, 413, 415].includes(Number(exception.status)) ? Number(exception.status) : HttpStatus.INTERNAL_SERVER_ERROR;
    const code = exception instanceof ApiException ? exception.code :
      status === 400 || status === 422 ? 'VALIDATION_FAILED' :
      status === 401 ? 'AUTH_REQUIRED' : status === 403 ? 'FORBIDDEN' :
      status === 404 ? 'NOT_FOUND' : status === 409 ? 'CONFLICT' :
      status === 413 ? 'PAYLOAD_TOO_LARGE' : status === 415 ? 'UNSUPPORTED_ENCODING' :
      status === 426 ? 'CLIENT_UPGRADE_REQUIRED' : status === 503 ? 'SERVICE_UNAVAILABLE' :
      status === 429 ? 'RATE_LIMITED' : 'INTERNAL_ERROR';
    const retryable = [408, 429, 500, 502, 503, 504].includes(status);
    response.status(status).json({ error: {
      code,
      message: status >= 500 ? 'The service is temporarily unavailable.' : 'The request could not be processed.',
      requestId: (request as RequestWithId).requestId,
      retryable,
      ...(exception instanceof ApiException && exception.safeDetails ? { details: {
        ...(exception.safeDetails.mutationId !== undefined ? { mutationId: exception.safeDetails.mutationId } : {}),
        ...(exception.safeDetails.expectedRevision !== undefined ? { expectedRevision: exception.safeDetails.expectedRevision } : {}),
        ...(exception.safeDetails.currentRevision !== undefined ? { currentRevision: exception.safeDetails.currentRevision } : {}),
        ...(exception.safeDetails.fields !== undefined ? { fields: exception.safeDetails.fields } : {}),
      } } : {}),
    } });
  }
}
