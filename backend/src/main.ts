import 'reflect-metadata';
import express from 'express';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { ApiErrorFilter } from './common/error-filter';
import { requestIdMiddleware } from './common/request-context';
import { validateEnvironment } from './config/environment';

async function bootstrap(): Promise<void> {
  const environment = validateEnvironment();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  app.disable('x-powered-by');
  app.setGlobalPrefix(environment.apiPrefix.slice(1));
  app.use(requestIdMiddleware);
  app.enableCors({ origin: environment.appOrigin, credentials: true, methods: ['GET', 'POST', 'DELETE', 'OPTIONS'], allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Request-Id', 'X-Sync-Protocol-Version', 'X-Sync-Schema-Version'] });
  app.use((request: express.Request, response: express.Response, next: express.NextFunction) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (request.headers['content-encoding'] && request.headers['content-encoding'] !== 'identity') {
      response.status(415).json({ error: { code: 'UNSUPPORTED_ENCODING', message: 'Unsupported request encoding.',
        requestId: (request as express.Request & { requestId: string }).requestId, retryable: false } });
      return;
    }
    next();
  });
  app.use(['/api/v1/auth', '/api/v1/account'], (request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (!environment.authEnabled) { response.status(404).json({ error: { code: 'NOT_FOUND', message: 'The request could not be processed.', requestId: (request as express.Request & { requestId: string }).requestId, retryable: false } }); return; }
    next();
  });
  app.use(['/api/v1/sync', '/api/v1/imports'], (request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (!environment.syncApiEnabled) { response.status(404).json({ error: { code: 'NOT_FOUND', message: 'The request could not be processed.', requestId: (request as express.Request & { requestId: string }).requestId, retryable: false } }); return; }
    next();
  });
  app.use('/api/v1/auth', express.json({ limit: '16kb', strict: true, inflate: false }));
  app.use('/api/v1/account', express.json({ limit: '16kb', strict: true, inflate: false }));
  app.use(express.json({ limit: environment.syncMaxRequestBytes, strict: true, inflate: false }));
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true,
    transform: false, forbidUnknownValues: true, validationError: { target: false, value: false } }));
  app.useGlobalFilters(new ApiErrorFilter());
  if (environment.trustedProxyCidrs.length) {
    app.set('trust proxy', environment.trustedProxyCidrs);
  }
  await app.listen(environment.port);
}

void bootstrap();
