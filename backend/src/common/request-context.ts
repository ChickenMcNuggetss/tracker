import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export interface RequestWithId extends Request { requestId: string }

export function requestIdMiddleware(request: Request, response: Response, next: NextFunction): void {
  // An incoming value is correlation data only; it never becomes an authority token.
  const value = request.header('x-request-id');
  const requestId = value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value : randomUUID();
  (request as RequestWithId).requestId = requestId;
  response.setHeader('x-request-id', requestId);
  response.setHeader('Cache-Control', 'no-store');
  next();
}
