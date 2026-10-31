import { Controller, Get, HttpException, HttpStatus } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { DatabaseService } from '../database/database.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly database: DatabaseService) {}

  @Get('live')
  @ApiOperation({ summary: 'Process liveness; no database dependency' })
  @ApiResponse({ status: 200, schema: { example: { status: 'ok' } } })
  live(): { status: 'ok' } { return { status: 'ok' }; }

  @Get('ready')
  @ApiOperation({ summary: 'Database and schema readiness' })
  @ApiResponse({ status: 200, schema: { example: { status: 'ok' } } })
  @ApiResponse({ status: 503, description: 'Database or required schema unavailable' })
  async ready(): Promise<{ status: 'ok' }> {
    if (!(await this.database.ready())) throw new HttpException('Unavailable', HttpStatus.SERVICE_UNAVAILABLE);
    return { status: 'ok' };
  }
}
