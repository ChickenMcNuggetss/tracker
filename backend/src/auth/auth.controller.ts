import { Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiBody, ApiCookieAuth, ApiHeader, ApiOperation, ApiParam, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';

const email: SchemaObject = { type: 'string', format: 'email', maxLength: 254, description: 'Trimmed and lowercased by the server.' };
const password: SchemaObject = { type: 'string', format: 'password', minLength: 15, maxLength: 128, description: 'At most 512 UTF-8 bytes; never trimmed.' };
const uuid: SchemaObject = { type: 'string', format: 'uuid' };
const date: SchemaObject = { type: 'string', format: 'date-time' };
const nullableDate: SchemaObject = { oneOf: [date, { enum: [null] }] };
const object = (required: string[], properties: Record<string, SchemaObject>): SchemaObject => ({ type: 'object', additionalProperties: false, required, properties });
const generic = object(['message'], { message: { type: 'string' } });
const expiry = { idleExpiresAt: date, absoluteExpiresAt: date };
const metadata = object(['user', 'session'], {
  user: object(['id', 'email', 'emailVerifiedAt'], { id: uuid, email, emailVerifiedAt: nullableDate }),
  session: object(['id', 'installationId', 'idleExpiresAt', 'absoluteExpiresAt'], { id: uuid, installationId: uuid, ...expiry }),
});
const sessionItem = object(['id', 'deviceLabel', 'current', 'createdAt', 'lastSeenAt', 'idleExpiresAt', 'absoluteExpiresAt', 'revokedAt'], {
  id: uuid, deviceLabel: { type: 'string' }, current: { type: 'boolean' }, createdAt: date, lastSeenAt: date, ...expiry, revokedAt: nullableDate,
});
const csrfHeader = () => ApiHeader({ name: 'X-CSRF-Token', required: true, description: 'Token from GET /auth/csrf for the current cookie.' });
const emptyBody = () => ApiBody({ required: true, schema: object([], {}) });

@Controller()
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get('auth/csrf') @ApiOperation({ summary: 'Get a session-bound CSRF token' })
  @ApiResponse({ status: 200, schema: object(['csrfToken'], { csrfToken: { type: 'string' } }) })
  csrf(@Req() req: Request, @Res({ passthrough:true }) res: Response) { return this.auth.getCsrf(req,res); }

  @Post('auth/register') @HttpCode(202) @csrfHeader()
  @ApiBody({ schema: object(['email', 'password'], { email, password }) }) @ApiResponse({ status: 202, schema: generic })
  register(@Req() req: Request,@Res({ passthrough:true }) res: Response) { return this.auth.register(req,res); }

  @Post('auth/login') @HttpCode(200) @csrfHeader()
  @ApiBody({ schema: object(['email', 'password', 'installationId', 'deviceLabel'], { email, password: { type: 'string', format: 'password', maxLength: 128 }, installationId: uuid, deviceLabel: { type: 'string', minLength: 1, maxLength: 80 } }) })
  @ApiResponse({ status: 200, schema: metadata })
  login(@Req() req: Request,@Res({ passthrough:true }) res: Response) { return this.auth.login(req,res); }

  @Get('auth/me') @ApiCookieAuth() @ApiResponse({ status: 200, schema: metadata })
  me(@Req() req: Request) { return this.auth.me(req); }

  @Post('auth/session/renew') @HttpCode(200) @ApiCookieAuth() @csrfHeader() @emptyBody()
  @ApiResponse({ status: 200, schema: object(['idleExpiresAt', 'absoluteExpiresAt'], expiry) })
  renew(@Req() req: Request) { return this.auth.renew(req); }

  @Post('auth/logout') @HttpCode(204) @ApiCookieAuth() @csrfHeader() @emptyBody() @ApiResponse({ status: 204, description: 'Session revoked and cookie cleared.' })
  logout(@Req() req: Request,@Res({ passthrough:true }) res: Response) { return this.auth.logout(req,res); }

  @Get('auth/sessions') @ApiCookieAuth() @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiResponse({ status: 200, schema: object(['items', 'nextCursor'], { items: { type: 'array', items: sessionItem }, nextCursor: { oneOf: [{ type: 'string' }, { enum: [null] }] } }) })
  sessions(@Req() req: Request) { return this.auth.sessions(req); }

  @Delete('auth/sessions/:sessionId') @HttpCode(204) @ApiCookieAuth() @csrfHeader() @emptyBody()
  @ApiParam({ name: 'sessionId', type: String, format: 'uuid' }) @ApiResponse({ status: 204, description: 'Owned session revoked.' })
  revoke(@Req() req: Request,@Res({ passthrough:true }) res: Response,@Param('sessionId') id: string) { return this.auth.revoke(req,res,id); }

  @Post('auth/password-reset/request') @HttpCode(202) @csrfHeader()
  @ApiResponse({ status: 404, description: 'Password reset is unavailable when mail is disabled.' })
  @ApiBody({ schema: object(['email'], { email }) }) @ApiResponse({ status: 202, schema: generic })
  requestReset(@Req() req: Request,@Res({ passthrough:true }) res: Response) { return this.auth.requestReset(req,res); }

  @Post('auth/password-reset/confirm') @HttpCode(204) @csrfHeader()
  @ApiResponse({ status: 404, description: 'Password reset is unavailable when mail is disabled.' })
  @ApiBody({ schema: object(['token', 'newPassword'], { token: { type: 'string' }, newPassword: password }) })
  @ApiResponse({ status: 204, description: 'Password changed and all sessions revoked.' })
  confirmReset(@Req() req: Request,@Res({ passthrough:true }) res: Response) { return this.auth.confirmReset(req,res); }

  @Delete('account') @HttpCode(204) @ApiCookieAuth() @csrfHeader()
  @ApiBody({ schema: object(['currentPassword', 'confirmation'], { currentPassword: { type: 'string', format: 'password', maxLength: 128 }, confirmation: { type: 'string', enum: ['DELETE'] } }) })
  @ApiResponse({ status: 204, description: 'Account deleted.' })
  deleteAccount(@Req() req: Request,@Res({ passthrough:true }) res: Response) { return this.auth.deleteAccount(req,res); }
}
