import { Controller, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { ApiBody, ApiCookieAuth, ApiHeader, ApiOperation, ApiParam, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ImportService } from './import.service';
import { SyncMetrics } from '../sync/sync-metrics';

@ApiTags('imports') @ApiCookieAuth() @Controller('imports')
export class ImportController {
  constructor(private readonly imports: ImportService, private readonly metrics: SyncMetrics) {}
  @Post() @HttpCode(200) @ApiHeader({ name:'X-CSRF-Token',required:true })
  @ApiOperation({summary:'Register or resume an immutable import'})
  @ApiBody({schema:{type:'object',additionalProperties:false,required:['importId','manifestHash','sourceSchemaVersion','expectedItemCount'],properties:{importId:{type:'string',format:'uuid'},manifestHash:{type:'string',pattern:'^[0-9a-f]{64}$'},sourceSchemaVersion:{type:'integer',minimum:1},expectedItemCount:{type:'integer',minimum:0,maximum:100000}}}})
  @ApiResponse({status:200,schema:{$ref:'#/components/schemas/ImportStatus'}})
  create(@Req() req:Request,@Res({passthrough:true}) res:Response) { return this.metrics.measure('import_create', () => this.imports.create(req,res)); }
  @Get(':importId') @ApiParam({name:'importId',format:'uuid'}) @ApiResponse({status:200,schema:{$ref:'#/components/schemas/ImportStatus'}})
  get(@Req() req:Request,@Res({passthrough:true}) res:Response,@Param('importId') importId:string) { return this.metrics.measure('import_get', () => this.imports.get(req,res,importId)); }
  @Post(':importId/complete') @HttpCode(200) @ApiHeader({name:'X-CSRF-Token',required:true}) @ApiParam({name:'importId',format:'uuid'})
  @ApiBody({schema:{type:'object',additionalProperties:false,required:['exclusions'],properties:{exclusions:{type:'array',maxItems:100,items:{type:'object',additionalProperties:false,required:['mutationId','reasonCode'],properties:{mutationId:{type:'string',format:'uuid'},reasonCode:{type:'string',pattern:'^[A-Z][A-Z0-9_]{0,63}$'}}}}}}})
  @ApiResponse({status:200,schema:{$ref:'#/components/schemas/ImportStatus'}})
  @ApiResponse({status:409,description:'IMPORT_MANIFEST_MISMATCH is non-retryable: previously committed batches remain, but the import is not completed. The manifest hash for this import ID cannot be changed.'})
  complete(@Req() req:Request,@Res({passthrough:true}) res:Response,@Param('importId') importId:string) { return this.metrics.measure('import_complete', () => this.imports.complete(req,res,importId)); }
}
