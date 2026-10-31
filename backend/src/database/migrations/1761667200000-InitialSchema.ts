import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Additive foundation. Down migration deliberately refuses to delete account data. */
export class InitialSchema1761667200000 implements MigrationInterface {
  name = 'InitialSchema1761667200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE users (
        id uuid PRIMARY KEY,
        email text NOT NULL,
        normalized_email text NOT NULL UNIQUE,
        password_hash text NOT NULL,
        email_verified_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        disabled_at timestamptz,
        CONSTRAINT users_email_length CHECK (char_length(email) BETWEEN 3 AND 254),
        CONSTRAINT users_normalized_email CHECK (normalized_email = lower(btrim(email))),
        CONSTRAINT users_password_hash CHECK (char_length(password_hash) > 0)
      )`);
    await queryRunner.query(`
      CREATE TABLE devices (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        installation_id uuid NOT NULL,
        label varchar(80) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz NOT NULL DEFAULT now(),
        revoked_at timestamptz,
        PRIMARY KEY (user_id, installation_id),
        CONSTRAINT devices_label_nonempty CHECK (char_length(btrim(label)) > 0)
      )`);
    await queryRunner.query('CREATE INDEX devices_seen_idx ON devices (user_id, last_seen_at)');
    await queryRunner.query(`
      CREATE TABLE sessions (
        id uuid PRIMARY KEY,
        user_id uuid REFERENCES users(id) ON DELETE CASCADE,
        installation_id uuid,
        verifier_hash bytea NOT NULL,
        csrf_nonce bytea NOT NULL,
        csrf_token_hash bytea NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz NOT NULL DEFAULT now(),
        idle_expires_at timestamptz NOT NULL,
        absolute_expires_at timestamptz NOT NULL,
        revoked_at timestamptz,
        device_label varchar(80) NOT NULL,
        CONSTRAINT sessions_device_fk FOREIGN KEY (user_id, installation_id)
          REFERENCES devices(user_id, installation_id),
        CONSTRAINT sessions_auth_pair CHECK ((user_id IS NULL) = (installation_id IS NULL)),
        CONSTRAINT sessions_hash_lengths CHECK (octet_length(verifier_hash) = 32 AND octet_length(csrf_nonce) >= 16 AND octet_length(csrf_token_hash) = 32),
        CONSTRAINT sessions_expiry CHECK (idle_expires_at > created_at AND absolute_expires_at > created_at AND idle_expires_at <= absolute_expires_at)
      )`);
    await queryRunner.query('CREATE INDEX sessions_owner_idx ON sessions (user_id, revoked_at)');
    await queryRunner.query('CREATE INDEX sessions_idle_expiry_idx ON sessions (idle_expires_at)');
    await queryRunner.query('CREATE INDEX sessions_absolute_expiry_idx ON sessions (absolute_expires_at)');
    await queryRunner.query(`
      CREATE TABLE account_tokens (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        purpose text NOT NULL,
        token_hash bytea NOT NULL UNIQUE,
        created_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        consumed_at timestamptz,
        CONSTRAINT account_tokens_purpose CHECK (purpose IN ('reset', 'verify_email')),
        CONSTRAINT account_tokens_hash CHECK (octet_length(token_hash) = 32),
        CONSTRAINT account_tokens_expiry CHECK (expires_at > created_at)
      )`);
    await queryRunner.query('CREATE INDEX account_tokens_owner_idx ON account_tokens (user_id, purpose)');
    await queryRunner.query('CREATE INDEX account_tokens_expiry_idx ON account_tokens (expires_at)');
    await queryRunner.query(`
      CREATE TABLE account_sync_state (
        user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        epoch uuid NOT NULL,
        current_revision bigint NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT account_sync_revision_nonnegative CHECK (current_revision >= 0)
      )`);
    await queryRunner.query(`
      CREATE TABLE period_days (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date_key date NOT NULL,
        revision bigint NOT NULL,
        server_created_at timestamptz NOT NULL DEFAULT now(),
        server_updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz,
        last_device_id uuid NOT NULL,
        client_created_at timestamptz,
        client_updated_at timestamptz,
        PRIMARY KEY (user_id, date_key),
        CONSTRAINT period_days_device_fk FOREIGN KEY (user_id, last_device_id)
          REFERENCES devices(user_id, installation_id),
        CONSTRAINT period_days_revision CHECK (revision > 0),
        CONSTRAINT period_days_date_range CHECK (date_key BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
        CONSTRAINT period_days_tombstone_provenance CHECK (deleted_at IS NULL OR (client_created_at IS NULL AND client_updated_at IS NULL))
      )`);
    await queryRunner.query('CREATE UNIQUE INDEX period_days_revision_idx ON period_days (user_id, revision)');
    await queryRunner.query(`
      CREATE FUNCTION tracker_valid_symptoms(symptom_values text[]) RETURNS boolean
      LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
        SELECT symptom_values IS NOT NULL
          AND symptom_values <@ ARRAY['cramps','headache','bloating','acne','tender','fatigue']::text[]
          AND cardinality(symptom_values) = (SELECT count(DISTINCT item) FROM unnest(symptom_values) AS item)
      $$`);
    await queryRunner.query(`
      CREATE TABLE log_entries (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        date_key date NOT NULL,
        revision bigint NOT NULL,
        server_created_at timestamptz NOT NULL DEFAULT now(),
        server_updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz,
        last_device_id uuid NOT NULL,
        client_created_at timestamptz,
        client_updated_at timestamptz,
        flow_intensity text,
        symptoms text[],
        mood text,
        sexual_activity boolean,
        vaginal_discharge boolean,
        notes text,
        PRIMARY KEY (user_id, date_key),
        CONSTRAINT log_entries_device_fk FOREIGN KEY (user_id, last_device_id)
          REFERENCES devices(user_id, installation_id),
        CONSTRAINT log_entries_revision CHECK (revision > 0),
        CONSTRAINT log_entries_date_range CHECK (date_key BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
        CONSTRAINT log_entries_active_payload CHECK (
          (deleted_at IS NULL AND flow_intensity IS NOT NULL AND flow_intensity IN ('none','light','medium','heavy')
            AND tracker_valid_symptoms(symptoms)
            AND mood IS NOT NULL AND mood IN ('happy','calm','sensitive','low','irritated')
            AND sexual_activity IS NOT NULL AND vaginal_discharge IS NOT NULL
            AND notes IS NOT NULL AND octet_length(notes) <= 16384)
          OR (deleted_at IS NOT NULL AND flow_intensity IS NULL AND symptoms IS NULL
            AND mood IS NULL AND sexual_activity IS NULL AND vaginal_discharge IS NULL
            AND notes IS NULL AND client_created_at IS NULL AND client_updated_at IS NULL)
        )
      )`);
    await queryRunner.query('CREATE UNIQUE INDEX log_entries_revision_idx ON log_entries (user_id, revision)');
    await queryRunner.query(`
      CREATE TABLE cycle_settings (
        user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        entity_id text NOT NULL DEFAULT 'default',
        cycle_length integer,
        period_length integer,
        revision bigint NOT NULL,
        server_created_at timestamptz NOT NULL DEFAULT now(),
        server_updated_at timestamptz NOT NULL DEFAULT now(),
        deleted_at timestamptz,
        last_device_id uuid NOT NULL,
        client_updated_at timestamptz,
        CONSTRAINT cycle_settings_device_fk FOREIGN KEY (user_id, last_device_id)
          REFERENCES devices(user_id, installation_id),
        CONSTRAINT cycle_settings_key CHECK (entity_id = 'default'),
        CONSTRAINT cycle_settings_revision CHECK (revision > 0),
        CONSTRAINT cycle_settings_active_payload CHECK (
          (deleted_at IS NULL AND cycle_length IS NOT NULL AND period_length IS NOT NULL
            AND cycle_length > 0 AND period_length > 0)
          OR (deleted_at IS NOT NULL AND cycle_length IS NULL AND period_length IS NULL AND client_updated_at IS NULL)
        )
      )`);
    await queryRunner.query('CREATE UNIQUE INDEX cycle_settings_revision_idx ON cycle_settings (user_id, revision)');
    await queryRunner.query(`
      CREATE TABLE imports (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        id uuid NOT NULL,
        installation_id uuid NOT NULL,
        manifest_hash bytea NOT NULL,
        source_schema_version integer NOT NULL,
        expected_item_count integer NOT NULL,
        processed_item_count integer NOT NULL DEFAULT 0,
        accepted_item_count integer NOT NULL DEFAULT 0,
        conflict_item_count integer NOT NULL DEFAULT 0,
        rejected_item_count integer NOT NULL DEFAULT 0,
        excluded_item_count integer NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'pending',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        completed_at timestamptz,
        PRIMARY KEY (user_id, id),
        CONSTRAINT imports_device_fk FOREIGN KEY (user_id, installation_id)
          REFERENCES devices(user_id, installation_id),
        CONSTRAINT imports_hash CHECK (octet_length(manifest_hash) = 32),
        CONSTRAINT imports_schema_version CHECK (source_schema_version > 0),
        CONSTRAINT imports_counts CHECK (
          expected_item_count BETWEEN 0 AND 100000
          AND accepted_item_count >= 0 AND conflict_item_count >= 0
          AND rejected_item_count >= 0 AND excluded_item_count >= 0
          AND processed_item_count = accepted_item_count + conflict_item_count + rejected_item_count + excluded_item_count
          AND processed_item_count <= expected_item_count),
        CONSTRAINT imports_status CHECK (status IN ('pending','running','needs_review','completed')),
        CONSTRAINT imports_completion CHECK ((status = 'completed') = (completed_at IS NOT NULL)
          AND (status <> 'completed' OR (processed_item_count = expected_item_count AND conflict_item_count = 0
            AND rejected_item_count = 0 AND accepted_item_count + excluded_item_count = expected_item_count)))
      )`);
    await queryRunner.query('CREATE INDEX imports_device_status_idx ON imports (user_id, installation_id, status)');
    await queryRunner.query(`
      CREATE TABLE mutation_receipts (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        mutation_id uuid NOT NULL,
        installation_id uuid NOT NULL,
        request_hash bytea NOT NULL,
        kind text NOT NULL,
        entity_id text NOT NULL,
        operation text NOT NULL,
        outcome text NOT NULL,
        result_revision bigint,
        error_code text,
        invalid_fields text[],
        import_id uuid,
        import_item_id uuid,
        resolves_mutation_id uuid,
        disposition text,
        resolved_by_mutation_id uuid,
        disposition_reason text,
        disposed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, mutation_id),
        CONSTRAINT mutation_receipts_device_fk FOREIGN KEY (user_id, installation_id)
          REFERENCES devices(user_id, installation_id),
        CONSTRAINT mutation_receipts_import_fk FOREIGN KEY (user_id, import_id)
          REFERENCES imports(user_id, id),
        CONSTRAINT mutation_receipts_resolves_fk FOREIGN KEY (user_id, resolves_mutation_id)
          REFERENCES mutation_receipts(user_id, mutation_id),
        CONSTRAINT mutation_receipts_resolved_by_fk FOREIGN KEY (user_id, resolved_by_mutation_id)
          REFERENCES mutation_receipts(user_id, mutation_id),
        CONSTRAINT mutation_receipts_hash CHECK (octet_length(request_hash) = 32),
        CONSTRAINT mutation_receipts_kind_key CHECK (
          (kind IN ('periodDay','logEntry') AND entity_id ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
          OR (kind = 'cycleSettings' AND entity_id = 'default')),
        CONSTRAINT mutation_receipts_operation CHECK (operation IN ('create','update','delete','restore')),
        CONSTRAINT mutation_receipts_outcome CHECK (outcome IN ('applied','noop','conflict','rejected')),
        CONSTRAINT mutation_receipts_revision CHECK (result_revision IS NULL OR result_revision > 0),
        CONSTRAINT mutation_receipts_import_item CHECK ((import_id IS NULL) = (import_item_id IS NULL)),
        CONSTRAINT mutation_receipts_disposition CHECK (disposition IN ('accepted','excluded') OR disposition IS NULL),
        CONSTRAINT mutation_receipts_disposed_at CHECK ((disposition IS NULL) = (disposed_at IS NULL)),
        CONSTRAINT mutation_receipts_accepted CHECK (
          disposition IS DISTINCT FROM 'accepted' OR outcome IN ('applied','noop') OR resolved_by_mutation_id IS NOT NULL),
        CONSTRAINT mutation_receipts_resolution_not_self CHECK (
          resolves_mutation_id IS DISTINCT FROM mutation_id AND resolved_by_mutation_id IS DISTINCT FROM mutation_id)
      )`);
    await queryRunner.query('CREATE INDEX mutation_receipts_device_idx ON mutation_receipts (user_id, installation_id, created_at)');
    await queryRunner.query('CREATE UNIQUE INDEX mutation_receipts_import_item_idx ON mutation_receipts (user_id, import_id, import_item_id) WHERE import_item_id IS NOT NULL');
    await queryRunner.query(`
      CREATE TABLE rate_limit_buckets (
        scope text NOT NULL,
        key_hash bytea NOT NULL,
        window_start timestamptz NOT NULL,
        count integer NOT NULL,
        expires_at timestamptz NOT NULL,
        PRIMARY KEY (scope, key_hash, window_start),
        CONSTRAINT rate_limit_hash CHECK (octet_length(key_hash) = 32),
        CONSTRAINT rate_limit_count CHECK (count > 0),
        CONSTRAINT rate_limit_expiry CHECK (expires_at > window_start)
      )`);
    await queryRunner.query('CREATE INDEX rate_limit_expiry_idx ON rate_limit_buckets (expires_at)');
  }

  async down(): Promise<void> {
    throw new Error('Destructive down migration is disabled; restore from a reviewed backup instead.');
  }
}
