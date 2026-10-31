import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Keep idempotency identity and manifest identity fixed after first insertion. */
export class ImmutableImportAndReceipts1761667200001 implements MigrationInterface {
  name = 'ImmutableImportAndReceipts1761667200001';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION tracker_guard_import_identity() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF (OLD.user_id, OLD.id, OLD.installation_id, OLD.manifest_hash,
            OLD.source_schema_version, OLD.expected_item_count, OLD.created_at)
          IS DISTINCT FROM
           (NEW.user_id, NEW.id, NEW.installation_id, NEW.manifest_hash,
            NEW.source_schema_version, NEW.expected_item_count, NEW.created_at) THEN
          RAISE EXCEPTION 'Import manifest identity is immutable' USING ERRCODE = '23514';
        END IF;
        IF OLD.status = 'completed' AND
          (OLD.status, OLD.processed_item_count, OLD.accepted_item_count,
           OLD.conflict_item_count, OLD.rejected_item_count, OLD.excluded_item_count,
           OLD.completed_at) IS DISTINCT FROM
          (NEW.status, NEW.processed_item_count, NEW.accepted_item_count,
           NEW.conflict_item_count, NEW.rejected_item_count, NEW.excluded_item_count,
           NEW.completed_at) THEN
          RAISE EXCEPTION 'Completed import disposition is immutable' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END
      $$`);
    await queryRunner.query(`
      CREATE TRIGGER imports_immutable_identity BEFORE UPDATE ON imports
      FOR EACH ROW EXECUTE FUNCTION tracker_guard_import_identity()`);
    await queryRunner.query(`
      CREATE FUNCTION tracker_guard_receipt_identity() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF (OLD.user_id, OLD.mutation_id, OLD.installation_id, OLD.request_hash,
            OLD.kind, OLD.entity_id, OLD.operation, OLD.outcome, OLD.result_revision,
            OLD.error_code, OLD.invalid_fields, OLD.import_id, OLD.import_item_id,
            OLD.resolves_mutation_id, OLD.created_at) IS DISTINCT FROM
           (NEW.user_id, NEW.mutation_id, NEW.installation_id, NEW.request_hash,
            NEW.kind, NEW.entity_id, NEW.operation, NEW.outcome, NEW.result_revision,
            NEW.error_code, NEW.invalid_fields, NEW.import_id, NEW.import_item_id,
            NEW.resolves_mutation_id, NEW.created_at) THEN
          RAISE EXCEPTION 'Mutation receipt identity is immutable' USING ERRCODE = '23514';
        END IF;
        IF OLD.disposition IS NOT NULL AND
          (OLD.disposition, OLD.resolved_by_mutation_id, OLD.disposition_reason,
           OLD.disposed_at) IS DISTINCT FROM
          (NEW.disposition, NEW.resolved_by_mutation_id, NEW.disposition_reason,
           NEW.disposed_at) THEN
          RAISE EXCEPTION 'Final receipt disposition is immutable' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END
      $$`);
    await queryRunner.query(`
      CREATE TRIGGER mutation_receipts_immutable_identity BEFORE UPDATE ON mutation_receipts
      FOR EACH ROW EXECUTE FUNCTION tracker_guard_receipt_identity()`);
  }

  async down(): Promise<void> {
    throw new Error('Destructive down migration is disabled; restore from a reviewed backup instead.');
  }
}
