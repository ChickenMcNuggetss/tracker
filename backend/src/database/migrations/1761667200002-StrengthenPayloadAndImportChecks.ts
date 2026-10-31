import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Validate existing data before replacing the original constraints. */
export class StrengthenPayloadAndImportChecks1761667200002 implements MigrationInterface {
  name = 'StrengthenPayloadAndImportChecks1761667200002';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE log_entries DROP CONSTRAINT log_entries_active_payload,
      ADD CONSTRAINT log_entries_active_payload CHECK (
        (deleted_at IS NULL AND flow_intensity IS NOT NULL AND flow_intensity IN ('none','light','medium','heavy')
          AND tracker_valid_symptoms(symptoms) AND mood IS NOT NULL AND mood IN ('happy','calm','sensitive','low','irritated')
          AND sexual_activity IS NOT NULL AND vaginal_discharge IS NOT NULL
          AND notes IS NOT NULL AND octet_length(notes) <= 16384)
        OR (deleted_at IS NOT NULL AND flow_intensity IS NULL AND symptoms IS NULL
          AND mood IS NULL AND sexual_activity IS NULL AND vaginal_discharge IS NULL
          AND notes IS NULL AND client_created_at IS NULL AND client_updated_at IS NULL)
      )`);
    await queryRunner.query(`ALTER TABLE imports DROP CONSTRAINT imports_completion,
      ADD CONSTRAINT imports_completion CHECK ((status = 'completed') = (completed_at IS NOT NULL)
        AND (status <> 'completed' OR (processed_item_count = expected_item_count
          AND conflict_item_count = 0 AND rejected_item_count = 0
          AND accepted_item_count + excluded_item_count = expected_item_count)))`);
  }

  async down(): Promise<void> {
    throw new Error('Destructive down migration is disabled; restore from a reviewed backup instead.');
  }
}
