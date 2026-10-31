import 'reflect-metadata';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { createOpenApiDocument } from './openapi';

async function generate(): Promise<void> {
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  await app.init();
  const document = createOpenApiDocument(app);
  const directory = join(process.cwd(), 'openapi');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'openapi.json'), `${JSON.stringify(document, null, 2)}\n`);
  await app.close();
}

void generate();
