import { Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiBody, ApiCookieAuth, ApiHeader, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { SyncReadService } from './sync-read.service';
import { SyncPushService } from './sync-push.service';
import { SyncMetrics } from './sync-metrics';

@ApiTags('sync')
@ApiCookieAuth()
@Controller('sync')
export class SyncController {
  constructor(private readonly sync: SyncReadService, private readonly pushService: SyncPushService, private readonly metrics: SyncMetrics) {}
  @Get('state') @ApiOperation({ summary: 'Get account sync state without advancing the pull cursor' })
  @ApiResponse({ status: 200, schema: { $ref: '#/components/schemas/SyncState' } })
  state(@Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.metrics.measure('state', () => this.sync.state(req, res)); }

  @Get('pull') @ApiOperation({ summary: 'Read a bounded current-state range' })
  @ApiHeader({ name: 'X-Sync-Protocol-Version', required: true, schema: { type: 'string', enum: ['1'] } })
  @ApiHeader({ name: 'X-Sync-Schema-Version', required: true, schema: { type: 'string', enum: ['1'] } })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({ status: 200, schema: { $ref: '#/components/schemas/PullPage' } })
  pull(@Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.metrics.measure('pull', () => this.sync.pull(req, res)); }

  @Post('push') @HttpCode(200) @ApiOperation({ summary: 'Commit a batch of account-scoped mutations' })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiBody({ schema: { $ref: '#/components/schemas/PushEnvelope' } })
  @ApiResponse({ status: 200, schema: { $ref: '#/components/schemas/PushResponse' } })
  push(@Req() req: Request, @Res({ passthrough: true }) res: Response) { return this.metrics.measure('push', () => this.pushService.push(req, res)); }
}
