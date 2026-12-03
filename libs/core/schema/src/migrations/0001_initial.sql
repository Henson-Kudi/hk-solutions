CREATE TABLE "core"."audit_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"sequence" bigint NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"details" jsonb NOT NULL,
	"request_id" text,
	"previous_hash" text NOT NULL,
	"hash" text NOT NULL,
	CONSTRAINT "audit_events_sequence_positive" CHECK ("core"."audit_events"."sequence" > 0),
	CONSTRAINT "audit_events_hash_format" CHECK ("core"."audit_events"."hash" ~ '^[0-9a-f]{64}$' and "core"."audit_events"."previous_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audit_events_actor_type" CHECK ("core"."audit_events"."actor_type" in ('user', 'service', 'system'))
);

ALTER TABLE "core"."audit_events" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."account_audit_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"sequence" bigint NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"details" jsonb NOT NULL,
	"request_id" text,
	"previous_hash" text NOT NULL,
	"hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_audit_events_sequence_positive" CHECK ("core"."account_audit_events"."sequence" > 0),
	CONSTRAINT "account_audit_events_hash_format" CHECK ("core"."account_audit_events"."hash" ~ '^[0-9a-f]{64}$' and "core"."account_audit_events"."previous_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "account_audit_events_actor_type" CHECK ("core"."account_audit_events"."actor_type" in ('user', 'service', 'system'))
);

CREATE TABLE "core"."files" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"purpose" text NOT NULL,
	"name" text NOT NULL,
	"content_type" text NOT NULL,
	"status" text NOT NULL,
	"size" bigint,
	"sha256" text,
	"object_key" text NOT NULL,
	"uploaded_at" timestamp (3) with time zone NOT NULL,
	"uploaded_by" uuid,
	CONSTRAINT "files_status" CHECK ("core"."files"."status" in ('pending', 'stored', 'deleted')),
	CONSTRAINT "files_stored_facts" CHECK (("core"."files"."status" = 'pending' and "core"."files"."size" is null and "core"."files"."sha256" is null) or ("core"."files"."status" <> 'pending' and "core"."files"."size" is not null and "core"."files"."size" >= 0 and "core"."files"."sha256" is not null and "core"."files"."sha256" ~ '^[0-9a-f]{64}$'))
);

ALTER TABLE "core"."files" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"locale" text NOT NULL,
	"status" text NOT NULL,
	"password_hash" text,
	"password_changed_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "users_status" CHECK ("core"."users"."status" in ('pending', 'active', 'suspended', 'deleted'))
);

CREATE TABLE "core"."user_identifiers" (
	"kind" text NOT NULL,
	"value" text NOT NULL,
	"user_id" uuid NOT NULL,
	"verified_at" timestamp (3) with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_identifiers_pk" PRIMARY KEY("kind","value"),
	CONSTRAINT "user_identifiers_kind" CHECK ("core"."user_identifiers"."kind" in ('phone', 'email'))
);

CREATE TABLE "core"."otp_challenges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"identifier_kind" text NOT NULL,
	"identifier_value" text NOT NULL,
	"purpose" text NOT NULL,
	"channel" text NOT NULL,
	"code_hash" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"consumed_at" timestamp (3) with time zone,
	CONSTRAINT "otp_challenges_attempts" CHECK ("core"."otp_challenges"."attempts" >= 0),
	CONSTRAINT "otp_challenges_kind" CHECK ("core"."otp_challenges"."identifier_kind" in ('phone', 'email')),
	CONSTRAINT "otp_challenges_purpose" CHECK ("core"."otp_challenges"."purpose" in ('verify_identifier', 'login', 'password_reset')),
	CONSTRAINT "otp_challenges_channel" CHECK ("core"."otp_challenges"."channel" in ('sms', 'whatsapp', 'email'))
);

CREATE TABLE "core"."sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"method" text NOT NULL,
	"device_name" text,
	"created_at" timestamp (3) with time zone NOT NULL,
	"last_used_at" timestamp (3) with time zone NOT NULL,
	"revoked_at" timestamp (3) with time zone,
	"revoke_reason" text,
	CONSTRAINT "sessions_method" CHECK ("core"."sessions"."method" in ('password', 'otp', 'passkey')),
	CONSTRAINT "sessions_revoke_reason" CHECK ("core"."sessions"."revoke_reason" is null or "core"."sessions"."revoke_reason" in ('signed_out', 'signed_out_everywhere', 'password_changed', 'reuse_detected')),
	CONSTRAINT "sessions_revoked_with_reason" CHECK (("core"."sessions"."revoked_at" is null) = ("core"."sessions"."revoke_reason" is null))
);

CREATE TABLE "core"."session_token_pairs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"parent_id" uuid,
	"access_hash" text NOT NULL,
	"refresh_hash" text NOT NULL,
	"issued_at" timestamp (3) with time zone NOT NULL,
	"access_expires_at" timestamp (3) with time zone NOT NULL,
	"refresh_expires_at" timestamp (3) with time zone NOT NULL,
	"rotated_at" timestamp (3) with time zone,
	CONSTRAINT "session_token_pairs_distinct_hashes" CHECK ("core"."session_token_pairs"."access_hash" <> "core"."session_token_pairs"."refresh_hash")
);

CREATE TABLE "core"."password_attempts" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"last_attempt_at" timestamp (3) with time zone,
	"locked_until" timestamp (3) with time zone,
	CONSTRAINT "password_attempts_count" CHECK ("core"."password_attempts"."count" >= 0)
);

CREATE TABLE "core"."passkeys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"credential_id" text NOT NULL,
	"public_key" text NOT NULL,
	"sign_count" bigint NOT NULL,
	"transports" text[] NOT NULL,
	"multi_device" boolean NOT NULL,
	"backed_up" boolean NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"last_used_at" timestamp (3) with time zone,
	CONSTRAINT "passkeys_sign_count" CHECK ("core"."passkeys"."sign_count" >= 0)
);

CREATE TABLE "core"."passkey_challenges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ceremony" text NOT NULL,
	"user_id" uuid,
	"challenge" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "passkey_challenges_ceremony" CHECK ("core"."passkey_challenges"."ceremony" in ('registration', 'authentication')),
	CONSTRAINT "passkey_challenges_user" CHECK (("core"."passkey_challenges"."ceremony" = 'registration') = ("core"."passkey_challenges"."user_id" is not null))
);

CREATE TABLE "core"."roles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"key" text,
	"name" text NOT NULL,
	"permissions" text[] NOT NULL,
	CONSTRAINT "roles_key" CHECK ("core"."roles"."key" is null or "core"."roles"."key" in ('owner', 'manager', 'accountant', 'cashier', 'storekeeper', 'hr_officer', 'viewer', 'external_accountant'))
);

ALTER TABLE "core"."roles" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."memberships" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"user_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"branch_ids" uuid[],
	"status" text NOT NULL,
	"joined_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "memberships_status" CHECK ("core"."memberships"."status" in ('active', 'suspended', 'removed')),
	CONSTRAINT "memberships_branches" CHECK ("core"."memberships"."branch_ids" is null or cardinality("core"."memberships"."branch_ids") > 0)
);

ALTER TABLE "core"."memberships" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."user_businesses" (
	"user_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"active" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_businesses_pk" PRIMARY KEY("user_id","business_id")
);

CREATE TABLE "core"."invites" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"identifier_kind" text NOT NULL,
	"identifier_value" text NOT NULL,
	"role_id" uuid NOT NULL,
	"branch_ids" uuid[],
	"status" text NOT NULL,
	"invited_by" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"invited_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"last_sent_at" timestamp (3) with time zone,
	"send_count" integer NOT NULL,
	"accepted_by" uuid,
	"accepted_at" timestamp (3) with time zone,
	CONSTRAINT "invites_status" CHECK ("core"."invites"."status" in ('pending', 'accepted', 'cancelled')),
	CONSTRAINT "invites_identifier_kind" CHECK ("core"."invites"."identifier_kind" in ('phone', 'email')),
	CONSTRAINT "invites_branches" CHECK ("core"."invites"."branch_ids" is null or cardinality("core"."invites"."branch_ids") > 0),
	CONSTRAINT "invites_send_count" CHECK ("core"."invites"."send_count" >= 1),
	CONSTRAINT "invites_accepted" CHECK (("core"."invites"."status" = 'accepted') = ("core"."invites"."accepted_by" is not null) and ("core"."invites"."status" = 'accepted') = ("core"."invites"."accepted_at" is not null))
);

ALTER TABLE "core"."invites" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."invite_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"invite_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "core"."member_pins" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"membership_id" uuid NOT NULL,
	"pin_hash" text NOT NULL,
	"pin_version" integer NOT NULL,
	"set_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "member_pins_version" CHECK ("core"."member_pins"."pin_version" >= 1)
);

ALTER TABLE "core"."member_pins" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."step_up_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"count" integer NOT NULL,
	"last_attempt_at" timestamp (3) with time zone,
	"locked_until" timestamp (3) with time zone,
	CONSTRAINT "step_up_attempts_kind" CHECK ("core"."step_up_attempts"."subject_kind" in ('device', 'member')),
	CONSTRAINT "step_up_attempts_count" CHECK ("core"."step_up_attempts"."count" >= 0),
	CONSTRAINT "step_up_attempts_subject" CHECK (char_length("core"."step_up_attempts"."subject_id") between 1 and 64)
);

ALTER TABLE "core"."step_up_attempts" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."tenants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"business_count" integer NOT NULL,
	"opened_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenants_business_count" CHECK ("core"."tenants"."business_count" >= 1),
	CONSTRAINT "tenants_name" CHECK (char_length("core"."tenants"."name") between 2 and 80)
);

CREATE TABLE "core"."businesses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"legal_name" text,
	"country" text NOT NULL,
	"legal_form" text NOT NULL,
	"currency" text NOT NULL,
	"time_zone" text NOT NULL,
	"fiscal_year_start_month" integer NOT NULL,
	"accounting_basis" text NOT NULL,
	"registration" jsonb NOT NULL,
	"status" text NOT NULL,
	"setup_steps_done" text[] NOT NULL,
	"registered_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "businesses_own_row" CHECK ("core"."businesses"."id" = "core"."businesses"."business_id"),
	CONSTRAINT "businesses_status" CHECK ("core"."businesses"."status" in ('SETUP', 'ACTIVE')),
	CONSTRAINT "businesses_country" CHECK ("core"."businesses"."country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "businesses_currency" CHECK ("core"."businesses"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "businesses_time_zone" CHECK ("core"."businesses"."time_zone" ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)+$' and char_length("core"."businesses"."time_zone") <= 64),
	CONSTRAINT "businesses_fiscal_year" CHECK ("core"."businesses"."fiscal_year_start_month" between 1 and 12),
	CONSTRAINT "businesses_accounting_basis" CHECK ("core"."businesses"."accounting_basis" in ('accrual', 'cash')),
	CONSTRAINT "businesses_setup_steps" CHECK ("core"."businesses"."setup_steps_done" <@ array['chart', 'products']::text[]),
	CONSTRAINT "businesses_registration" CHECK (jsonb_typeof("core"."businesses"."registration") = 'object')
);

ALTER TABLE "core"."businesses" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."branches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"is_main" boolean NOT NULL,
	"status" text NOT NULL,
	"opened_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "branches_status" CHECK ("core"."branches"."status" in ('active', 'archived')),
	CONSTRAINT "branches_code" CHECK ("core"."branches"."code" ~ '^[A-Z0-9]{2,8}$'),
	CONSTRAINT "branches_name" CHECK (char_length("core"."branches"."name") between 2 and 60),
	CONSTRAINT "branches_main_open" CHECK (not "core"."branches"."is_main" or "core"."branches"."status" = 'active')
);

ALTER TABLE "core"."branches" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."warehouses" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"branch_id" uuid NOT NULL,
	"name" text NOT NULL,
	"code" text NOT NULL,
	"status" text NOT NULL,
	"opened_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "warehouses_status" CHECK ("core"."warehouses"."status" in ('active', 'archived')),
	CONSTRAINT "warehouses_code" CHECK ("core"."warehouses"."code" ~ '^[A-Z0-9]{2,8}$'),
	CONSTRAINT "warehouses_name" CHECK (char_length("core"."warehouses"."name") between 2 and 60)
);

ALTER TABLE "core"."warehouses" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."settings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"branch_id" uuid,
	"key" text NOT NULL,
	"values" jsonb NOT NULL,
	CONSTRAINT "settings_key" CHECK ("core"."settings"."key" ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$' and char_length("core"."settings"."key") <= 80),
	CONSTRAINT "settings_values" CHECK (jsonb_typeof("core"."settings"."values") = 'object')
);

ALTER TABLE "core"."settings" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"code" text NOT NULL,
	"name_en" text NOT NULL,
	"name_fr" text NOT NULL,
	"name_ar" text,
	"type" text NOT NULL,
	"subtype" text NOT NULL,
	"framework_class" text,
	"parent_id" uuid,
	"is_postable" boolean NOT NULL,
	"system_role" text,
	"locked" boolean NOT NULL,
	"branch_policy" text NOT NULL,
	"allowed_branch_ids" uuid[],
	"owner_branch_id" uuid,
	"currency" text,
	"status" text NOT NULL,
	CONSTRAINT "accounts_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "accounts_code" CHECK ("core"."accounts"."code" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$'),
	CONSTRAINT "accounts_names" CHECK (char_length("core"."accounts"."name_en") between 1 and 200 and char_length("core"."accounts"."name_fr") between 1 and 200 and ("core"."accounts"."name_ar" is null or char_length("core"."accounts"."name_ar") between 1 and 200)),
	CONSTRAINT "accounts_type" CHECK ("core"."accounts"."type" in ('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE')),
	CONSTRAINT "accounts_subtype" CHECK ("core"."accounts"."subtype" ~ '^[A-Z][A-Z0-9_]{0,39}$'),
	CONSTRAINT "accounts_status" CHECK ("core"."accounts"."status" in ('ACTIVE', 'ARCHIVED')),
	CONSTRAINT "accounts_branch_policy" CHECK ("core"."accounts"."branch_policy" in ('INHERIT', 'BRANCH_EXTENDABLE', 'BRANCH_RESTRICTED', 'HIDDEN_IN_BRANCHES')),
	CONSTRAINT "accounts_allowed_branches" CHECK (("core"."accounts"."branch_policy" = 'BRANCH_RESTRICTED') = ("core"."accounts"."allowed_branch_ids" is not null) and ("core"."accounts"."allowed_branch_ids" is null or cardinality("core"."accounts"."allowed_branch_ids") between 1 and 200)),
	CONSTRAINT "accounts_branch_owned" CHECK ("core"."accounts"."owner_branch_id" is null or "core"."accounts"."branch_policy" = 'INHERIT'),
	CONSTRAINT "accounts_currency" CHECK ("core"."accounts"."currency" is null or "core"."accounts"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "accounts_not_own_parent" CHECK ("core"."accounts"."parent_id" <> "core"."accounts"."id"),
	CONSTRAINT "accounts_archived_not_postable" CHECK ("core"."accounts"."status" = 'ACTIVE' or not "core"."accounts"."is_postable"),
	CONSTRAINT "accounts_role_usable" CHECK ("core"."accounts"."system_role" is null or ("core"."accounts"."is_postable" and "core"."accounts"."status" = 'ACTIVE' and "core"."accounts"."owner_branch_id" is null))
);

ALTER TABLE "core"."accounts" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."fiscal_years" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	CONSTRAINT "fiscal_years_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "fiscal_years_span" CHECK (extract(day from "core"."fiscal_years"."start_date") = 1 and "core"."fiscal_years"."end_date" = ("core"."fiscal_years"."start_date" + interval '1 year' - interval '1 day')::date)
);

ALTER TABLE "core"."fiscal_years" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."periods" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"fiscal_year_id" uuid NOT NULL,
	"index" integer NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "periods_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "periods_status" CHECK ("core"."periods"."status" in ('OPEN', 'SOFT_CLOSED', 'CLOSED')),
	CONSTRAINT "periods_index" CHECK ("core"."periods"."index" between 1 and 12),
	CONSTRAINT "periods_span" CHECK (extract(day from "core"."periods"."start_date") = 1 and "core"."periods"."end_date" = ("core"."periods"."start_date" + interval '1 month' - interval '1 day')::date)
);

ALTER TABLE "core"."periods" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."journals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"number" text NOT NULL,
	"journal_type" text NOT NULL,
	"posting_date" date NOT NULL,
	"document_date" date NOT NULL,
	"period_id" uuid NOT NULL,
	"source_product" text NOT NULL,
	"source_document_type" text NOT NULL,
	"source_document_id" text NOT NULL,
	"event_id" text NOT NULL,
	"currency" text NOT NULL,
	"exchange_rate" numeric(20, 10) NOT NULL,
	"reversal_of" uuid,
	CONSTRAINT "journals_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "journals_type" CHECK ("core"."journals"."journal_type" in ('SALES', 'PURCHASES', 'CASH', 'BANK', 'PAYROLL', 'INVENTORY', 'GENERAL', 'OPENING', 'CLOSING', 'FX')),
	CONSTRAINT "journals_currency" CHECK ("core"."journals"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "journals_rate" CHECK ("core"."journals"."exchange_rate" > 0),
	CONSTRAINT "journals_source" CHECK ("core"."journals"."source_product" <> '' and "core"."journals"."source_document_type" <> '' and "core"."journals"."source_document_id" <> '' and "core"."journals"."event_id" <> ''),
	CONSTRAINT "journals_not_own_reversal" CHECK ("core"."journals"."reversal_of" <> "core"."journals"."id")
);

ALTER TABLE "core"."journals" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."journal_lines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"journal_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"account_id" uuid NOT NULL,
	"debit" numeric(20, 4) NOT NULL,
	"credit" numeric(20, 4) NOT NULL,
	"amount_txn" numeric(20, 4) NOT NULL,
	"branch_id" uuid NOT NULL,
	"department_id" uuid,
	"project_id" uuid,
	"cost_center_id" uuid,
	"warehouse_id" uuid,
	"contact_id" uuid,
	"tax_code" text,
	"tax_base" numeric(20, 4),
	"payment_allocation_id" uuid,
	"memo" text,
	CONSTRAINT "journal_lines_one_side" CHECK ("core"."journal_lines"."debit" >= 0 and "core"."journal_lines"."credit" >= 0 and ("core"."journal_lines"."debit" > 0) <> ("core"."journal_lines"."credit" > 0)),
	CONSTRAINT "journal_lines_txn_sign" CHECK (("core"."journal_lines"."debit" > 0 and "core"."journal_lines"."amount_txn" >= 0) or ("core"."journal_lines"."credit" > 0 and "core"."journal_lines"."amount_txn" <= 0)),
	CONSTRAINT "journal_lines_line_no" CHECK ("core"."journal_lines"."line_no" >= 1),
	CONSTRAINT "journal_lines_memo" CHECK ("core"."journal_lines"."memo" is null or char_length("core"."journal_lines"."memo") <= 500)
);

ALTER TABLE "core"."journal_lines" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."posting_exceptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"reason" text NOT NULL,
	"line" integer,
	"subject" text,
	"intent" text NOT NULL,
	"status" text NOT NULL,
	"journal_id" uuid,
	"attempts" integer NOT NULL,
	CONSTRAINT "posting_exceptions_status" CHECK ("core"."posting_exceptions"."status" in ('OPEN', 'RESOLVED')),
	CONSTRAINT "posting_exceptions_resolved" CHECK (("core"."posting_exceptions"."status" = 'RESOLVED') = ("core"."posting_exceptions"."journal_id" is not null)),
	CONSTRAINT "posting_exceptions_attempts" CHECK ("core"."posting_exceptions"."attempts" >= 1),
	CONSTRAINT "posting_exceptions_intent" CHECK (jsonb_typeof("core"."posting_exceptions"."intent"::jsonb) = 'object')
);

ALTER TABLE "core"."posting_exceptions" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."account_balances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"account_id" uuid NOT NULL,
	"period_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"currency" text NOT NULL,
	"contact_key" text DEFAULT '' NOT NULL,
	"debit" numeric(24, 4) NOT NULL,
	"credit" numeric(24, 4) NOT NULL,
	"amount_txn" numeric(24, 4) NOT NULL,
	CONSTRAINT "account_balances_contact_key" CHECK ("core"."account_balances"."contact_key" = '' or "core"."account_balances"."contact_key" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
	CONSTRAINT "account_balances_sides" CHECK ("core"."account_balances"."debit" >= 0 and "core"."account_balances"."credit" >= 0)
);

ALTER TABLE "core"."account_balances" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."journal_sequences" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"journal_type" text NOT NULL,
	"last_number" integer NOT NULL,
	CONSTRAINT "journal_sequences_last" CHECK ("core"."journal_sequences"."last_number" >= 1)
);

ALTER TABLE "core"."journal_sequences" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."contacts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"roles" text[] NOT NULL,
	"phones" jsonb NOT NULL,
	"phone_numbers" text[] NOT NULL,
	"emails" text[] NOT NULL,
	"address" text,
	"city" text,
	"tax_ids" jsonb NOT NULL,
	"tax_id_keys" text[] NOT NULL,
	"notes" text,
	"kyc" jsonb,
	"status" text NOT NULL,
	"field_times" jsonb NOT NULL,
	CONSTRAINT "contacts_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "contacts_kind" CHECK ("core"."contacts"."kind" in ('person', 'organisation')),
	CONSTRAINT "contacts_status" CHECK ("core"."contacts"."status" in ('ACTIVE', 'ARCHIVED')),
	CONSTRAINT "contacts_name" CHECK (char_length("core"."contacts"."name") between 1 and 200 and "core"."contacts"."name_key" <> ''),
	CONSTRAINT "contacts_roles" CHECK (cardinality("core"."contacts"."roles") between 1 and 3 and "core"."contacts"."roles" <@ array['customer', 'supplier', 'employee']),
	CONSTRAINT "contacts_phones" CHECK (jsonb_typeof("core"."contacts"."phones") = 'array'),
	CONSTRAINT "contacts_tax_ids" CHECK (jsonb_typeof("core"."contacts"."tax_ids") = 'array'),
	CONSTRAINT "contacts_kyc" CHECK ("core"."contacts"."kyc" is null or jsonb_typeof("core"."contacts"."kyc") = 'object'),
	CONSTRAINT "contacts_field_times" CHECK (jsonb_typeof("core"."contacts"."field_times") = 'object')
);

ALTER TABLE "core"."contacts" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."contact_accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"contact_id" uuid NOT NULL,
	"role" text NOT NULL,
	"number" text,
	"collective_account_id" uuid,
	CONSTRAINT "contact_accounts_role" CHECK ("core"."contact_accounts"."role" in ('customer', 'supplier')),
	CONSTRAINT "contact_accounts_number" CHECK ("core"."contact_accounts"."number" is null or "core"."contact_accounts"."number" ~ '^[A-Z0-9]{1,12}-[0-9]{5,}$')
);

ALTER TABLE "core"."contact_accounts" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."contact_account_sequences" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"role" text NOT NULL,
	"last_number" integer NOT NULL,
	CONSTRAINT "contact_account_sequences_role" CHECK ("core"."contact_account_sequences"."role" in ('customer', 'supplier')),
	CONSTRAINT "contact_account_sequences_last" CHECK ("core"."contact_account_sequences"."last_number" >= 1)
);

ALTER TABLE "core"."contact_account_sequences" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."contact_account_prefixes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"role" text NOT NULL,
	"prefix" text NOT NULL,
	CONSTRAINT "contact_account_prefixes_role" CHECK ("core"."contact_account_prefixes"."role" in ('customer', 'supplier')),
	CONSTRAINT "contact_account_prefixes_prefix" CHECK ("core"."contact_account_prefixes"."prefix" ~ '^[A-Z0-9]{1,12}$')
);

ALTER TABLE "core"."contact_account_prefixes" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."catalog_units" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"abbreviation" text,
	"kind" text NOT NULL,
	"fractional" boolean NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "catalog_units_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "catalog_units_kind" CHECK ("core"."catalog_units"."kind" in ('QUANTITY', 'WEIGHT', 'VOLUME', 'LENGTH', 'CUSTOM')),
	CONSTRAINT "catalog_units_status" CHECK ("core"."catalog_units"."status" in ('ACTIVE', 'ARCHIVED')),
	CONSTRAINT "catalog_units_name" CHECK (char_length("core"."catalog_units"."name") between 1 and 50 and "core"."catalog_units"."name_key" <> ''),
	CONSTRAINT "catalog_units_abbreviation" CHECK ("core"."catalog_units"."abbreviation" is null or char_length("core"."catalog_units"."abbreviation") between 1 and 10)
);

ALTER TABLE "core"."catalog_units" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."catalog_categories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"description" text,
	"parent_id" uuid,
	"status" text NOT NULL,
	CONSTRAINT "catalog_categories_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "catalog_categories_not_own_parent" CHECK ("core"."catalog_categories"."parent_id" is null or "core"."catalog_categories"."parent_id" <> "core"."catalog_categories"."id"),
	CONSTRAINT "catalog_categories_status" CHECK ("core"."catalog_categories"."status" in ('ACTIVE', 'ARCHIVED')),
	CONSTRAINT "catalog_categories_name" CHECK (char_length("core"."catalog_categories"."name") between 1 and 100 and "core"."catalog_categories"."name_key" <> '')
);

ALTER TABLE "core"."catalog_categories" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."catalog_brands" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"description" text,
	"status" text NOT NULL,
	CONSTRAINT "catalog_brands_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "catalog_brands_status" CHECK ("core"."catalog_brands"."status" in ('ACTIVE', 'ARCHIVED')),
	CONSTRAINT "catalog_brands_name" CHECK (char_length("core"."catalog_brands"."name") between 1 and 120 and "core"."catalog_brands"."name_key" <> '')
);

ALTER TABLE "core"."catalog_brands" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."catalog_models" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"brand_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "catalog_models_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "catalog_models_status" CHECK ("core"."catalog_models"."status" in ('ACTIVE', 'ARCHIVED')),
	CONSTRAINT "catalog_models_name" CHECK (char_length("core"."catalog_models"."name") between 1 and 120 and "core"."catalog_models"."name_key" <> '')
);

ALTER TABLE "core"."catalog_models" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."catalog_attributes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"display" text NOT NULL,
	"position" integer NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "catalog_attributes_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "catalog_attributes_display" CHECK ("core"."catalog_attributes"."display" in ('CHIPS', 'SWATCHES', 'DROPDOWN')),
	CONSTRAINT "catalog_attributes_position" CHECK ("core"."catalog_attributes"."position" >= 0),
	CONSTRAINT "catalog_attributes_status" CHECK ("core"."catalog_attributes"."status" in ('ACTIVE', 'ARCHIVED')),
	CONSTRAINT "catalog_attributes_name" CHECK (char_length("core"."catalog_attributes"."name") between 1 and 100 and "core"."catalog_attributes"."name_key" <> '')
);

ALTER TABLE "core"."catalog_attributes" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."catalog_attribute_values" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"attribute_id" uuid NOT NULL,
	"value" text NOT NULL,
	"value_key" text NOT NULL,
	"colour" text,
	"position" integer NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "catalog_attribute_values_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "catalog_attribute_values_colour" CHECK ("core"."catalog_attribute_values"."colour" is null or "core"."catalog_attribute_values"."colour" ~ '^#[0-9A-F]{6}$'),
	CONSTRAINT "catalog_attribute_values_position" CHECK ("core"."catalog_attribute_values"."position" >= 0),
	CONSTRAINT "catalog_attribute_values_status" CHECK ("core"."catalog_attribute_values"."status" in ('ACTIVE', 'ARCHIVED')),
	CONSTRAINT "catalog_attribute_values_value" CHECK (char_length("core"."catalog_attribute_values"."value") between 1 and 100 and "core"."catalog_attribute_values"."value_key" <> '')
);

ALTER TABLE "core"."catalog_attribute_values" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."catalog_attribute_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"category_id" uuid NOT NULL,
	"attribute_id" uuid NOT NULL,
	"required" boolean NOT NULL
);

ALTER TABLE "core"."catalog_attribute_links" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."catalog_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"description" text,
	"sku" text NOT NULL,
	"serial" text,
	"category_id" uuid,
	"brand_id" uuid,
	"model_id" uuid,
	"unit_id" text NOT NULL,
	"barcode" text,
	"price" text NOT NULL,
	"cost" text,
	"tax_code" text NOT NULL,
	"tracks_stock" boolean NOT NULL,
	"packagings" jsonb NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "catalog_items_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "catalog_items_kind" CHECK ("core"."catalog_items"."kind" in ('goods', 'service', 'kit')),
	CONSTRAINT "catalog_items_serial" CHECK ("core"."catalog_items"."serial" is null or ("core"."catalog_items"."serial" in ('IMEI', 'SERIAL_NUMBER', 'BARCODE') and "core"."catalog_items"."kind" = 'goods' and "core"."catalog_items"."tracks_stock")),
	CONSTRAINT "catalog_items_service_unstocked" CHECK ("core"."catalog_items"."kind" = 'goods' or not "core"."catalog_items"."tracks_stock"),
	CONSTRAINT "catalog_items_sku" CHECK ("core"."catalog_items"."sku" ~ '^[A-Z0-9_-]{1,40}$'),
	CONSTRAINT "catalog_items_price" CHECK (price ~ '^[0-9]{1,10}([.][0-9]{1,4})?$'),
	CONSTRAINT "catalog_items_cost" CHECK (cost is null or cost ~ '^[0-9]{1,10}([.][0-9]{1,4})?$'),
	CONSTRAINT "catalog_items_status" CHECK ("core"."catalog_items"."status" in ('ACTIVE', 'ARCHIVED')),
	CONSTRAINT "catalog_items_name" CHECK (char_length("core"."catalog_items"."name") between 1 and 200 and "core"."catalog_items"."name_key" <> ''),
	CONSTRAINT "catalog_items_packagings" CHECK (jsonb_typeof("core"."catalog_items"."packagings") = 'array')
);

ALTER TABLE "core"."catalog_items" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."catalog_variants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"item_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"values" jsonb NOT NULL,
	"combination" text,
	"barcode" text,
	"price" text,
	"cost" text,
	"status" text NOT NULL,
	CONSTRAINT "catalog_variants_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "catalog_variants_code" CHECK ("core"."catalog_variants"."code" ~ '^[A-Z0-9_-]{1,40}/[1-9][0-9]*$'),
	CONSTRAINT "catalog_variants_price" CHECK (price is null or price ~ '^[0-9]{1,10}([.][0-9]{1,4})?$'),
	CONSTRAINT "catalog_variants_cost" CHECK (cost is null or cost ~ '^[0-9]{1,10}([.][0-9]{1,4})?$'),
	CONSTRAINT "catalog_variants_status" CHECK ("core"."catalog_variants"."status" in ('ACTIVE', 'ARCHIVED')),
	CONSTRAINT "catalog_variants_name" CHECK (char_length("core"."catalog_variants"."name") between 1 and 200 and "core"."catalog_variants"."name_key" <> '')
);

ALTER TABLE "core"."catalog_variants" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."catalog_kit_parts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"kit_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"variant_id" uuid,
	"quantity" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "catalog_kit_parts_not_itself" CHECK ("core"."catalog_kit_parts"."kit_id" <> "core"."catalog_kit_parts"."item_id"),
	CONSTRAINT "catalog_kit_parts_quantity" CHECK ("core"."catalog_kit_parts"."quantity" ~ '^[0-9]{1,7}([.][0-9]{1,3})?$' and "core"."catalog_kit_parts"."quantity" !~ '^0+([.]0+)?$'),
	CONSTRAINT "catalog_kit_parts_position" CHECK ("core"."catalog_kit_parts"."position" >= 0)
);

ALTER TABLE "core"."catalog_kit_parts" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."catalog_barcodes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"barcode" text NOT NULL,
	"item_id" uuid NOT NULL,
	"packaging" text,
	"variant_id" uuid,
	CONSTRAINT "catalog_barcodes_one_owner" CHECK ("core"."catalog_barcodes"."packaging" is null or "core"."catalog_barcodes"."variant_id" is null),
	CONSTRAINT "catalog_barcodes_barcode" CHECK (char_length("core"."catalog_barcodes"."barcode") between 1 and 100)
);

ALTER TABLE "core"."catalog_barcodes" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."document_series" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"document_type" text NOT NULL,
	"branch_id" uuid,
	"format" text NOT NULL,
	"resets" text NOT NULL,
	CONSTRAINT "document_series_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "document_series_type" CHECK ("core"."document_series"."document_type" ~ '^[a-z][a-z_]*(\.[a-z][a-z_]*)+$'),
	CONSTRAINT "document_series_format" CHECK (char_length("core"."document_series"."format") between 1 and 40 and "core"."document_series"."format" ~ '\{#{3,10}\}'),
	CONSTRAINT "document_series_resets" CHECK ("core"."document_series"."resets" in ('never', 'yearly'))
);

ALTER TABLE "core"."document_series" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."document_counters" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"series_id" uuid NOT NULL,
	"period" text NOT NULL,
	"last_sequence" integer NOT NULL,
	CONSTRAINT "document_counters_period" CHECK ("core"."document_counters"."period" = '' or "core"."document_counters"."period" ~ '^[0-9]{4}$'),
	CONSTRAINT "document_counters_last" CHECK ("core"."document_counters"."last_sequence" >= 1)
);

ALTER TABLE "core"."document_counters" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."document_numbers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"document_type" text NOT NULL,
	"document_id" text NOT NULL,
	"number" text NOT NULL,
	"series_id" uuid NOT NULL,
	"period" text NOT NULL,
	"sequence" integer NOT NULL,
	"document_date" date NOT NULL,
	"branch_id" uuid,
	"status" text NOT NULL,
	"cancel_reason" text,
	CONSTRAINT "document_numbers_document" CHECK (char_length("core"."document_numbers"."document_id") between 1 and 64),
	CONSTRAINT "document_numbers_sequence" CHECK ("core"."document_numbers"."sequence" >= 1),
	CONSTRAINT "document_numbers_status" CHECK (("core"."document_numbers"."status" = 'ASSIGNED' and "core"."document_numbers"."cancel_reason" is null) or ("core"."document_numbers"."status" = 'CANCELLED' and "core"."document_numbers"."cancel_reason" is not null and char_length("core"."document_numbers"."cancel_reason") between 1 and 200))
);

ALTER TABLE "core"."document_numbers" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."document_devices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"device_key" text NOT NULL,
	"code" text NOT NULL,
	CONSTRAINT "document_devices_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "document_devices_code" CHECK ("core"."document_devices"."code" ~ '^D[0-9]{2,}$'),
	CONSTRAINT "document_devices_key" CHECK (char_length("core"."document_devices"."device_key") between 1 and 100)
);

ALTER TABLE "core"."document_devices" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."document_device_counters" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"device_id" uuid NOT NULL,
	"document_type" text NOT NULL,
	"last_sequence" integer NOT NULL,
	CONSTRAINT "document_device_counters_last" CHECK ("core"."document_device_counters"."last_sequence" >= 1)
);

ALTER TABLE "core"."document_device_counters" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."document_leases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"lease_key" text NOT NULL,
	"device_id" uuid NOT NULL,
	"document_type" text NOT NULL,
	"from_sequence" integer NOT NULL,
	"to_sequence" integer NOT NULL,
	CONSTRAINT "document_leases_block" CHECK ("core"."document_leases"."from_sequence" >= 1 and "core"."document_leases"."to_sequence" >= "core"."document_leases"."from_sequence")
);

ALTER TABLE "core"."document_leases" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."document_styles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"accent_colour" text NOT NULL,
	"logo_file_id" text,
	"footer" text,
	"payment_instructions" text,
	"receipt_paper" text NOT NULL,
	CONSTRAINT "document_styles_colour" CHECK ("core"."document_styles"."accent_colour" ~ '^#[0-9A-F]{6}$'),
	CONSTRAINT "document_styles_paper" CHECK ("core"."document_styles"."receipt_paper" in ('80mm', '58mm')),
	CONSTRAINT "document_styles_texts" CHECK (("core"."document_styles"."footer" is null or char_length("core"."document_styles"."footer") between 1 and 500) and ("core"."document_styles"."payment_instructions" is null or char_length("core"."document_styles"."payment_instructions") between 1 and 500) and ("core"."document_styles"."logo_file_id" is null or char_length("core"."document_styles"."logo_file_id") between 1 and 64))
);

ALTER TABLE "core"."document_styles" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."document_shares" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"document_type" text NOT NULL,
	"document_id" text NOT NULL,
	"shared_by" uuid,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"opens" integer DEFAULT 0 NOT NULL,
	"last_opened_at" timestamp with time zone,
	CONSTRAINT "document_shares_opens" CHECK ("core"."document_shares"."opens" >= 0),
	CONSTRAINT "document_shares_document" CHECK (char_length("core"."document_shares"."document_id") between 1 and 64),
	CONSTRAINT "document_shares_revoked" CHECK ("core"."document_shares"."revoked_at" is not null or "core"."document_shares"."revoked_by" is null)
);

ALTER TABLE "core"."document_shares" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."document_share_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "core"."document_sends" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"request_id" text NOT NULL,
	"document_type" text NOT NULL,
	"document_id" text NOT NULL,
	"link_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"recipient" text,
	"status" text NOT NULL,
	"error_code" text,
	"provider_message_id" text,
	"sent_by" uuid,
	"settled_at" timestamp with time zone,
	CONSTRAINT "document_sends_channel" CHECK ("core"."document_sends"."channel" in ('own_whatsapp', 'own_email', 'whatsapp', 'email')),
	CONSTRAINT "document_sends_status" CHECK ("core"."document_sends"."status" in ('PREPARED', 'PENDING', 'ACCEPTED', 'FAILED', 'UNKNOWN')),
	CONSTRAINT "document_sends_settled" CHECK (("core"."document_sends"."status" = 'PENDING') = ("core"."document_sends"."settled_at" is null)),
	CONSTRAINT "document_sends_request" CHECK (char_length("core"."document_sends"."request_id") between 1 and 64 and char_length("core"."document_sends"."document_id") between 1 and 64),
	CONSTRAINT "document_sends_recipient" CHECK ("core"."document_sends"."recipient" is null or ("core"."document_sends"."recipient" like '%•%' and char_length("core"."document_sends"."recipient") <= 320))
);

ALTER TABLE "core"."document_sends" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."entitlement_claims" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"product" text NOT NULL,
	"source" text NOT NULL,
	"included" jsonb NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"reason" text,
	"granted_by" uuid,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	CONSTRAINT "entitlement_claims_source" CHECK ("core"."entitlement_claims"."source" in ('SUBSCRIPTION', 'TRIAL', 'GRANT')),
	CONSTRAINT "entitlement_claims_product" CHECK ("core"."entitlement_claims"."product" ~ '^[a-z][a-z_]{1,39}$'),
	CONSTRAINT "entitlement_claims_period" CHECK ("core"."entitlement_claims"."ends_at" > "core"."entitlement_claims"."starts_at"),
	CONSTRAINT "entitlement_claims_included" CHECK (jsonb_typeof("core"."entitlement_claims"."included") = 'object'),
	CONSTRAINT "entitlement_claims_grant" CHECK (("core"."entitlement_claims"."source" = 'GRANT') = ("core"."entitlement_claims"."reason" is not null and "core"."entitlement_claims"."granted_by" is not null)),
	CONSTRAINT "entitlement_claims_reason" CHECK ("core"."entitlement_claims"."reason" is null or char_length("core"."entitlement_claims"."reason") between 10 and 500),
	CONSTRAINT "entitlement_claims_revoked" CHECK ("core"."entitlement_claims"."revoked_at" is not null or "core"."entitlement_claims"."revoked_by" is null)
);

ALTER TABLE "core"."entitlement_claims" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."entitlement_policy" (
	"key" text PRIMARY KEY NOT NULL,
	"grace_days" integer NOT NULL,
	"read_only_days" integer NOT NULL,
	"version" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "entitlement_policy_key" CHECK ("core"."entitlement_policy"."key" = 'platform'),
	CONSTRAINT "entitlement_policy_days" CHECK ("core"."entitlement_policy"."grace_days" between 0 and 90 and "core"."entitlement_policy"."read_only_days" between 0 and 730),
	CONSTRAINT "entitlement_policy_version" CHECK ("core"."entitlement_policy"."version" >= 1)
);

CREATE TABLE "core"."billing_price_books" (
	"id" text PRIMARY KEY NOT NULL,
	"country" text NOT NULL,
	"tenant_id" uuid,
	"version" integer NOT NULL,
	"currency" text NOT NULL,
	"body" json NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_by" uuid,
	CONSTRAINT "billing_price_books_id" CHECK (char_length("core"."billing_price_books"."id") between 1 and 100),
	CONSTRAINT "billing_price_books_country" CHECK ("core"."billing_price_books"."country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "billing_price_books_currency" CHECK ("core"."billing_price_books"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "billing_price_books_version" CHECK ("core"."billing_price_books"."version" >= 1),
	CONSTRAINT "billing_price_books_body" CHECK (json_typeof("core"."billing_price_books"."body") = 'object'
          and "core"."billing_price_books"."body"->>'id' is not distinct from "core"."billing_price_books"."id"
          and "core"."billing_price_books"."body"->>'country' is not distinct from "core"."billing_price_books"."country"
          and "core"."billing_price_books"."body"->>'currency' is not distinct from "core"."billing_price_books"."currency"
          and "core"."billing_price_books"."body"->>'version' is not distinct from "core"."billing_price_books"."version"::text
          and "core"."billing_price_books"."body"->>'tenantId' is not distinct from "core"."billing_price_books"."tenant_id"::text)
);

CREATE TABLE "core"."billing_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"price_book_id" text NOT NULL,
	"price_book_version" integer NOT NULL,
	"products" json NOT NULL,
	"cycle" text NOT NULL,
	"anchor_day" integer NOT NULL,
	"period_starts_at" timestamp with time zone,
	"period_ends_at" timestamp with time zone,
	"pending" json NOT NULL,
	"cancelled" boolean NOT NULL,
	"trial_ends_at" timestamp with time zone,
	CONSTRAINT "billing_subscriptions_business_uq" UNIQUE("business_id"),
	CONSTRAINT "billing_subscriptions_cycle" CHECK ("core"."billing_subscriptions"."cycle" in ('monthly', 'yearly')),
	CONSTRAINT "billing_subscriptions_anchor_day" CHECK ("core"."billing_subscriptions"."anchor_day" between 1 and 31),
	CONSTRAINT "billing_subscriptions_price_book" CHECK (char_length("core"."billing_subscriptions"."price_book_id") between 1 and 100 and "core"."billing_subscriptions"."price_book_version" >= 1),
	CONSTRAINT "billing_subscriptions_period" CHECK (("core"."billing_subscriptions"."period_starts_at" is null and "core"."billing_subscriptions"."period_ends_at" is null)
          or ("core"."billing_subscriptions"."period_starts_at" is not null and "core"."billing_subscriptions"."period_ends_at" is not null
              and "core"."billing_subscriptions"."period_ends_at" > "core"."billing_subscriptions"."period_starts_at")),
	CONSTRAINT "billing_subscriptions_products" CHECK (json_typeof("core"."billing_subscriptions"."products") = 'array'),
	CONSTRAINT "billing_subscriptions_pending" CHECK (json_typeof("core"."billing_subscriptions"."pending") = 'object'
          and coalesce(json_typeof("core"."billing_subscriptions"."pending"->'removeProducts'), '') = 'array'),
	CONSTRAINT "billing_subscriptions_version" CHECK ("core"."billing_subscriptions"."version" >= 1)
);

ALTER TABLE "core"."billing_subscriptions" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."billing_charges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"kind" text NOT NULL,
	"currency" text NOT NULL,
	"amount" numeric(20, 4) NOT NULL,
	"credit_applied" numeric(20, 4) NOT NULL,
	"due" numeric(20, 4) NOT NULL,
	"status" text NOT NULL,
	"collection" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"terms" json NOT NULL,
	CONSTRAINT "billing_charges_business_id_uq" UNIQUE("business_id","id"),
	CONSTRAINT "billing_charges_kind" CHECK ("core"."billing_charges"."kind" in ('first', 'renewal', 'restart', 'addition')),
	CONSTRAINT "billing_charges_status" CHECK ("core"."billing_charges"."status" in ('OPEN', 'PAID', 'EXPIRED', 'CANCELLED')),
	CONSTRAINT "billing_charges_collection" CHECK ("core"."billing_charges"."collection" in ('manual', 'automatic')),
	CONSTRAINT "billing_charges_currency" CHECK ("core"."billing_charges"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "billing_charges_amounts" CHECK ("core"."billing_charges"."amount" >= 0 and "core"."billing_charges"."credit_applied" >= 0
          and "core"."billing_charges"."due" = "core"."billing_charges"."amount" - "core"."billing_charges"."credit_applied"
          and "core"."billing_charges"."due" >= 0),
	CONSTRAINT "billing_charges_expiry" CHECK ("core"."billing_charges"."expires_at" > "core"."billing_charges"."issued_at"),
	CONSTRAINT "billing_charges_paid" CHECK (("core"."billing_charges"."status" = 'PAID') = ("core"."billing_charges"."paid_at" is not null)),
	CONSTRAINT "billing_charges_terms" CHECK (json_typeof("core"."billing_charges"."terms") = 'object')
);

ALTER TABLE "core"."billing_charges" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."billing_credit_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"currency" text NOT NULL,
	"amount" numeric(20, 4) NOT NULL,
	"reason" text NOT NULL,
	"charge_id" uuid,
	"payment_id" text,
	"at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "billing_credit_entries_currency" CHECK ("core"."billing_credit_entries"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "billing_credit_entries_reason" CHECK ("core"."billing_credit_entries"."reason" in ('payment_credited', 'credit_applied', 'credit_returned')),
	CONSTRAINT "billing_credit_entries_sign" CHECK ("core"."billing_credit_entries"."amount" <> 0 and ("core"."billing_credit_entries"."reason" = 'credit_applied') = ("core"."billing_credit_entries"."amount" < 0)),
	CONSTRAINT "billing_credit_entries_payment" CHECK (("core"."billing_credit_entries"."reason" = 'payment_credited') = ("core"."billing_credit_entries"."payment_id" is not null))
);

ALTER TABLE "core"."billing_credit_entries" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."billing_payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"payment_id" text NOT NULL,
	"charge_id" uuid NOT NULL,
	"amount" numeric(20, 4) NOT NULL,
	"currency" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"outcome" text NOT NULL,
	"reason" text,
	CONSTRAINT "billing_payments_payment_uq" UNIQUE("business_id","payment_id"),
	CONSTRAINT "billing_payments_payment_id" CHECK (char_length("core"."billing_payments"."payment_id") between 1 and 200),
	CONSTRAINT "billing_payments_amount" CHECK ("core"."billing_payments"."amount" > 0),
	CONSTRAINT "billing_payments_currency" CHECK ("core"."billing_payments"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "billing_payments_outcome" CHECK ("core"."billing_payments"."outcome" in ('paid', 'credited')),
	CONSTRAINT "billing_payments_reason" CHECK (("core"."billing_payments"."outcome" = 'credited') = ("core"."billing_payments"."reason" is not null)
          and ("core"."billing_payments"."reason" is null or "core"."billing_payments"."reason" in ('expired', 'amount_mismatch', 'not_open')))
);

ALTER TABLE "core"."billing_payments" ENABLE ROW LEVEL SECURITY;

CREATE TABLE "core"."outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"topic" text NOT NULL,
	"payload" jsonb NOT NULL,
	"tenant_id" uuid,
	"business_id" uuid,
	"headers" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL
);

CREATE TABLE "core"."inbox" (
	"consumer" text NOT NULL,
	"event_id" uuid NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbox_consumer_event_id_pk" PRIMARY KEY("consumer","event_id")
);

CREATE TABLE "core"."idempotency_keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"key" text NOT NULL,
	"operation" text NOT NULL,
	"request_hash" text NOT NULL,
	"status" text NOT NULL,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"response_status" integer,
	"response_body" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL
);

ALTER TABLE "core"."user_identifiers" ADD CONSTRAINT "user_identifiers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."session_token_pairs" ADD CONSTRAINT "session_token_pairs_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "core"."sessions"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."password_attempts" ADD CONSTRAINT "password_attempts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."passkeys" ADD CONSTRAINT "passkeys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."accounts" ADD CONSTRAINT "accounts_parent_fk" FOREIGN KEY ("business_id","parent_id") REFERENCES "core"."accounts"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."periods" ADD CONSTRAINT "periods_fiscal_year_fk" FOREIGN KEY ("business_id","fiscal_year_id") REFERENCES "core"."fiscal_years"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."journals" ADD CONSTRAINT "journals_period_fk" FOREIGN KEY ("business_id","period_id") REFERENCES "core"."periods"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."journals" ADD CONSTRAINT "journals_reversal_fk" FOREIGN KEY ("business_id","reversal_of") REFERENCES "core"."journals"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."journal_lines" ADD CONSTRAINT "journal_lines_journal_fk" FOREIGN KEY ("business_id","journal_id") REFERENCES "core"."journals"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."posting_exceptions" ADD CONSTRAINT "posting_exceptions_journal_fk" FOREIGN KEY ("business_id","journal_id") REFERENCES "core"."journals"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."account_balances" ADD CONSTRAINT "account_balances_period_fk" FOREIGN KEY ("business_id","period_id") REFERENCES "core"."periods"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."contact_accounts" ADD CONSTRAINT "contact_accounts_contact_fk" FOREIGN KEY ("business_id","contact_id") REFERENCES "core"."contacts"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."catalog_categories" ADD CONSTRAINT "catalog_categories_parent_fk" FOREIGN KEY ("business_id","parent_id") REFERENCES "core"."catalog_categories"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."catalog_models" ADD CONSTRAINT "catalog_models_brand_fk" FOREIGN KEY ("business_id","brand_id") REFERENCES "core"."catalog_brands"("business_id","id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."catalog_attribute_values" ADD CONSTRAINT "catalog_attribute_values_attribute_fk" FOREIGN KEY ("business_id","attribute_id") REFERENCES "core"."catalog_attributes"("business_id","id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."catalog_attribute_links" ADD CONSTRAINT "catalog_attribute_links_attribute_fk" FOREIGN KEY ("business_id","attribute_id") REFERENCES "core"."catalog_attributes"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."catalog_attribute_links" ADD CONSTRAINT "catalog_attribute_links_category_fk" FOREIGN KEY ("business_id","category_id") REFERENCES "core"."catalog_categories"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."catalog_items" ADD CONSTRAINT "catalog_items_category_fk" FOREIGN KEY ("business_id","category_id") REFERENCES "core"."catalog_categories"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."catalog_items" ADD CONSTRAINT "catalog_items_brand_fk" FOREIGN KEY ("business_id","brand_id") REFERENCES "core"."catalog_brands"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."catalog_items" ADD CONSTRAINT "catalog_items_model_fk" FOREIGN KEY ("business_id","model_id") REFERENCES "core"."catalog_models"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."catalog_variants" ADD CONSTRAINT "catalog_variants_item_fk" FOREIGN KEY ("business_id","item_id") REFERENCES "core"."catalog_items"("business_id","id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."catalog_kit_parts" ADD CONSTRAINT "catalog_kit_parts_kit_fk" FOREIGN KEY ("business_id","kit_id") REFERENCES "core"."catalog_items"("business_id","id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."catalog_kit_parts" ADD CONSTRAINT "catalog_kit_parts_item_fk" FOREIGN KEY ("business_id","item_id") REFERENCES "core"."catalog_items"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."catalog_kit_parts" ADD CONSTRAINT "catalog_kit_parts_variant_fk" FOREIGN KEY ("business_id","variant_id") REFERENCES "core"."catalog_variants"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."catalog_barcodes" ADD CONSTRAINT "catalog_barcodes_item_fk" FOREIGN KEY ("business_id","item_id") REFERENCES "core"."catalog_items"("business_id","id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."catalog_barcodes" ADD CONSTRAINT "catalog_barcodes_variant_fk" FOREIGN KEY ("business_id","variant_id") REFERENCES "core"."catalog_variants"("business_id","id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "core"."document_counters" ADD CONSTRAINT "document_counters_series_fk" FOREIGN KEY ("business_id","series_id") REFERENCES "core"."document_series"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."document_numbers" ADD CONSTRAINT "document_numbers_series_fk" FOREIGN KEY ("business_id","series_id") REFERENCES "core"."document_series"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."document_device_counters" ADD CONSTRAINT "document_device_counters_device_fk" FOREIGN KEY ("business_id","device_id") REFERENCES "core"."document_devices"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."document_leases" ADD CONSTRAINT "document_leases_device_fk" FOREIGN KEY ("business_id","device_id") REFERENCES "core"."document_devices"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."billing_credit_entries" ADD CONSTRAINT "billing_credit_entries_charge_fk" FOREIGN KEY ("business_id","charge_id") REFERENCES "core"."billing_charges"("business_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "core"."billing_payments" ADD CONSTRAINT "billing_payments_charge_fk" FOREIGN KEY ("business_id","charge_id") REFERENCES "core"."billing_charges"("business_id","id") ON DELETE no action ON UPDATE no action;

CREATE UNIQUE INDEX "audit_events_business_sequence_uq" ON "core"."audit_events" USING btree ("business_id","sequence");

CREATE INDEX "audit_events_tenant_business_idx" ON "core"."audit_events" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "account_audit_events_user_sequence_uq" ON "core"."account_audit_events" USING btree ("user_id","sequence");

CREATE UNIQUE INDEX "files_object_key_uq" ON "core"."files" USING btree ("object_key");

CREATE INDEX "files_tenant_business_idx" ON "core"."files" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "user_identifiers_user_kind_uq" ON "core"."user_identifiers" USING btree ("user_id","kind");

CREATE INDEX "otp_challenges_lookup_idx" ON "core"."otp_challenges" USING btree ("identifier_kind","identifier_value","purpose","created_at");

CREATE INDEX "sessions_user_idx" ON "core"."sessions" USING btree ("user_id","last_used_at");

CREATE UNIQUE INDEX "session_token_pairs_access_uq" ON "core"."session_token_pairs" USING btree ("access_hash");

CREATE UNIQUE INDEX "session_token_pairs_refresh_uq" ON "core"."session_token_pairs" USING btree ("refresh_hash");

CREATE INDEX "session_token_pairs_session_idx" ON "core"."session_token_pairs" USING btree ("session_id");

CREATE INDEX "session_token_pairs_parent_idx" ON "core"."session_token_pairs" USING btree ("parent_id");

CREATE UNIQUE INDEX "passkeys_credential_uq" ON "core"."passkeys" USING btree ("credential_id");

CREATE INDEX "passkeys_user_idx" ON "core"."passkeys" USING btree ("user_id","created_at");

CREATE INDEX "passkey_challenges_expiry_idx" ON "core"."passkey_challenges" USING btree ("expires_at");

CREATE UNIQUE INDEX "roles_business_key_uq" ON "core"."roles" USING btree ("business_id","key") WHERE "core"."roles"."key" is not null;

CREATE UNIQUE INDEX "roles_business_name_uq" ON "core"."roles" USING btree ("business_id",lower("name"));

CREATE INDEX "roles_tenant_business_idx" ON "core"."roles" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "memberships_business_user_uq" ON "core"."memberships" USING btree ("business_id","user_id");

CREATE INDEX "memberships_business_role_idx" ON "core"."memberships" USING btree ("business_id","role_id");

CREATE INDEX "memberships_tenant_business_idx" ON "core"."memberships" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "invites_business_pending_uq" ON "core"."invites" USING btree ("business_id","identifier_kind","identifier_value") WHERE "core"."invites"."status" = 'pending';

CREATE INDEX "invites_business_invited_at_idx" ON "core"."invites" USING btree ("business_id","invited_at");

CREATE INDEX "invites_tenant_business_idx" ON "core"."invites" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "invite_tokens_invite_uq" ON "core"."invite_tokens" USING btree ("invite_id");

CREATE UNIQUE INDEX "member_pins_business_membership_uq" ON "core"."member_pins" USING btree ("business_id","membership_id");

CREATE INDEX "member_pins_tenant_business_idx" ON "core"."member_pins" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "step_up_attempts_subject_uq" ON "core"."step_up_attempts" USING btree ("business_id","subject_kind","subject_id");

CREATE INDEX "step_up_attempts_tenant_business_idx" ON "core"."step_up_attempts" USING btree ("tenant_id","business_id");

CREATE INDEX "tenants_owner_idx" ON "core"."tenants" USING btree ("owner_user_id");

CREATE INDEX "businesses_tenant_business_idx" ON "core"."businesses" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "branches_business_name_uq" ON "core"."branches" USING btree ("business_id",lower("name"));

CREATE UNIQUE INDEX "branches_business_code_uq" ON "core"."branches" USING btree ("business_id","code");

CREATE UNIQUE INDEX "branches_business_main_uq" ON "core"."branches" USING btree ("business_id") WHERE "core"."branches"."is_main";

CREATE INDEX "branches_tenant_business_idx" ON "core"."branches" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "warehouses_business_name_uq" ON "core"."warehouses" USING btree ("business_id",lower("name"));

CREATE UNIQUE INDEX "warehouses_business_code_uq" ON "core"."warehouses" USING btree ("business_id","code");

CREATE INDEX "warehouses_business_branch_idx" ON "core"."warehouses" USING btree ("business_id","branch_id");

CREATE INDEX "warehouses_tenant_business_idx" ON "core"."warehouses" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "settings_business_layer_uq" ON "core"."settings" USING btree ("business_id","key") WHERE "core"."settings"."branch_id" is null;

CREATE UNIQUE INDEX "settings_branch_layer_uq" ON "core"."settings" USING btree ("business_id","key","branch_id") WHERE "core"."settings"."branch_id" is not null;

CREATE INDEX "settings_tenant_business_idx" ON "core"."settings" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "accounts_business_code_uq" ON "core"."accounts" USING btree ("business_id","code");

CREATE UNIQUE INDEX "accounts_business_role_uq" ON "core"."accounts" USING btree ("business_id","system_role") WHERE "core"."accounts"."system_role" is not null;

CREATE INDEX "accounts_parent_idx" ON "core"."accounts" USING btree ("business_id","parent_id");

CREATE INDEX "accounts_tenant_business_idx" ON "core"."accounts" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "fiscal_years_business_start_uq" ON "core"."fiscal_years" USING btree ("business_id","start_date");

CREATE INDEX "fiscal_years_tenant_business_idx" ON "core"."fiscal_years" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "periods_business_start_uq" ON "core"."periods" USING btree ("business_id","start_date");

CREATE UNIQUE INDEX "periods_year_index_uq" ON "core"."periods" USING btree ("business_id","fiscal_year_id","index");

CREATE INDEX "periods_tenant_business_idx" ON "core"."periods" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "journals_business_event_uq" ON "core"."journals" USING btree ("business_id","event_id");

CREATE UNIQUE INDEX "journals_business_number_uq" ON "core"."journals" USING btree ("business_id","number");

CREATE UNIQUE INDEX "journals_business_reversal_uq" ON "core"."journals" USING btree ("business_id","reversal_of") WHERE "core"."journals"."reversal_of" is not null;

CREATE INDEX "journals_posting_date_idx" ON "core"."journals" USING btree ("business_id","posting_date");

CREATE INDEX "journals_tenant_business_idx" ON "core"."journals" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "journal_lines_journal_line_uq" ON "core"."journal_lines" USING btree ("business_id","journal_id","line_no");

CREATE INDEX "journal_lines_account_idx" ON "core"."journal_lines" USING btree ("business_id","account_id");

CREATE INDEX "journal_lines_tenant_business_idx" ON "core"."journal_lines" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "posting_exceptions_business_event_uq" ON "core"."posting_exceptions" USING btree ("business_id","event_id");

CREATE INDEX "posting_exceptions_open_idx" ON "core"."posting_exceptions" USING btree ("business_id","created_at") WHERE "core"."posting_exceptions"."status" = 'OPEN';

CREATE INDEX "posting_exceptions_tenant_business_idx" ON "core"."posting_exceptions" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "account_balances_key_uq" ON "core"."account_balances" USING btree ("business_id","account_id","period_id","branch_id","currency","contact_key");

CREATE INDEX "account_balances_tenant_business_idx" ON "core"."account_balances" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "journal_sequences_business_type_uq" ON "core"."journal_sequences" USING btree ("business_id","journal_type");

CREATE INDEX "journal_sequences_tenant_business_idx" ON "core"."journal_sequences" USING btree ("tenant_id","business_id");

CREATE INDEX "contacts_name_idx" ON "core"."contacts" USING btree ("business_id","name_key","id");

CREATE INDEX "contacts_phones_idx" ON "core"."contacts" USING gin ("phone_numbers");

CREATE INDEX "contacts_emails_idx" ON "core"."contacts" USING gin ("emails");

CREATE INDEX "contacts_tax_ids_idx" ON "core"."contacts" USING gin ("tax_id_keys");

CREATE INDEX "contacts_tenant_business_idx" ON "core"."contacts" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "contact_accounts_contact_role_uq" ON "core"."contact_accounts" USING btree ("business_id","contact_id","role");

CREATE UNIQUE INDEX "contact_accounts_number_uq" ON "core"."contact_accounts" USING btree ("business_id","number") WHERE "core"."contact_accounts"."number" is not null;

CREATE INDEX "contact_accounts_tenant_business_idx" ON "core"."contact_accounts" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "contact_account_sequences_role_uq" ON "core"."contact_account_sequences" USING btree ("business_id","role");

CREATE INDEX "contact_account_sequences_tenant_business_idx" ON "core"."contact_account_sequences" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "contact_account_prefixes_role_uq" ON "core"."contact_account_prefixes" USING btree ("business_id","role");

CREATE INDEX "contact_account_prefixes_tenant_business_idx" ON "core"."contact_account_prefixes" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "catalog_units_name_uq" ON "core"."catalog_units" USING btree ("business_id","name_key");

CREATE INDEX "catalog_units_tenant_business_idx" ON "core"."catalog_units" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "catalog_categories_name_uq" ON "core"."catalog_categories" USING btree ("business_id",coalesce("parent_id", '00000000-0000-0000-0000-000000000000'::uuid),"name_key");

CREATE INDEX "catalog_categories_parent_idx" ON "core"."catalog_categories" USING btree ("business_id","parent_id");

CREATE INDEX "catalog_categories_tenant_business_idx" ON "core"."catalog_categories" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "catalog_brands_name_uq" ON "core"."catalog_brands" USING btree ("business_id","name_key");

CREATE INDEX "catalog_brands_tenant_business_idx" ON "core"."catalog_brands" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "catalog_models_name_uq" ON "core"."catalog_models" USING btree ("business_id","brand_id","name_key");

CREATE INDEX "catalog_models_tenant_business_idx" ON "core"."catalog_models" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "catalog_attributes_name_uq" ON "core"."catalog_attributes" USING btree ("business_id","name_key");

CREATE INDEX "catalog_attributes_tenant_business_idx" ON "core"."catalog_attributes" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "catalog_attribute_values_value_uq" ON "core"."catalog_attribute_values" USING btree ("business_id","attribute_id","value_key");

CREATE INDEX "catalog_attribute_values_tenant_business_idx" ON "core"."catalog_attribute_values" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "catalog_attribute_links_pair_uq" ON "core"."catalog_attribute_links" USING btree ("business_id","category_id","attribute_id");

CREATE INDEX "catalog_attribute_links_tenant_business_idx" ON "core"."catalog_attribute_links" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "catalog_items_sku_uq" ON "core"."catalog_items" USING btree ("business_id","sku");

CREATE INDEX "catalog_items_name_idx" ON "core"."catalog_items" USING btree ("business_id","name_key","id");

CREATE INDEX "catalog_items_tenant_business_idx" ON "core"."catalog_items" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "catalog_variants_code_uq" ON "core"."catalog_variants" USING btree ("business_id","code");

CREATE UNIQUE INDEX "catalog_variants_name_uq" ON "core"."catalog_variants" USING btree ("business_id","item_id","name_key");

CREATE UNIQUE INDEX "catalog_variants_combination_uq" ON "core"."catalog_variants" USING btree ("business_id","item_id","combination");

CREATE INDEX "catalog_variants_tenant_business_idx" ON "core"."catalog_variants" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "catalog_kit_parts_part_uq" ON "core"."catalog_kit_parts" USING btree ("business_id","kit_id","item_id",coalesce("variant_id", '00000000-0000-0000-0000-000000000000'::uuid));

CREATE INDEX "catalog_kit_parts_item_idx" ON "core"."catalog_kit_parts" USING btree ("business_id","item_id");

CREATE INDEX "catalog_kit_parts_tenant_business_idx" ON "core"."catalog_kit_parts" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "catalog_barcodes_uq" ON "core"."catalog_barcodes" USING btree ("business_id","barcode");

CREATE INDEX "catalog_barcodes_item_idx" ON "core"."catalog_barcodes" USING btree ("business_id","item_id");

CREATE INDEX "catalog_barcodes_tenant_business_idx" ON "core"."catalog_barcodes" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "document_series_business_type_uq" ON "core"."document_series" USING btree ("business_id","document_type") WHERE "core"."document_series"."branch_id" is null;

CREATE UNIQUE INDEX "document_series_branch_type_uq" ON "core"."document_series" USING btree ("business_id","branch_id","document_type") WHERE "core"."document_series"."branch_id" is not null;

CREATE INDEX "document_series_tenant_business_idx" ON "core"."document_series" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "document_counters_series_period_uq" ON "core"."document_counters" USING btree ("business_id","series_id","period");

CREATE INDEX "document_counters_tenant_business_idx" ON "core"."document_counters" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "document_numbers_document_uq" ON "core"."document_numbers" USING btree ("business_id","document_type","document_id");

CREATE UNIQUE INDEX "document_numbers_number_uq" ON "core"."document_numbers" USING btree ("business_id","document_type","number");

CREATE UNIQUE INDEX "document_numbers_sequence_uq" ON "core"."document_numbers" USING btree ("business_id","series_id","period","sequence");

CREATE INDEX "document_numbers_tenant_business_idx" ON "core"."document_numbers" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "document_devices_key_uq" ON "core"."document_devices" USING btree ("business_id","device_key");

CREATE UNIQUE INDEX "document_devices_code_uq" ON "core"."document_devices" USING btree ("business_id","code");

CREATE INDEX "document_devices_tenant_business_idx" ON "core"."document_devices" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "document_device_counters_device_type_uq" ON "core"."document_device_counters" USING btree ("business_id","device_id","document_type");

CREATE INDEX "document_device_counters_tenant_business_idx" ON "core"."document_device_counters" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "document_leases_key_uq" ON "core"."document_leases" USING btree ("business_id","lease_key");

CREATE INDEX "document_leases_tenant_business_idx" ON "core"."document_leases" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "document_styles_business_uq" ON "core"."document_styles" USING btree ("business_id");

CREATE INDEX "document_styles_tenant_business_idx" ON "core"."document_styles" USING btree ("tenant_id","business_id");

CREATE INDEX "document_shares_document_idx" ON "core"."document_shares" USING btree ("business_id","document_type","document_id");

CREATE INDEX "document_shares_tenant_business_idx" ON "core"."document_shares" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "document_sends_request_uq" ON "core"."document_sends" USING btree ("business_id","request_id");

CREATE INDEX "document_sends_document_idx" ON "core"."document_sends" USING btree ("business_id","document_type","document_id");

CREATE INDEX "document_sends_tenant_business_idx" ON "core"."document_sends" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "entitlement_claims_trial_uq" ON "core"."entitlement_claims" USING btree ("business_id","product") WHERE "core"."entitlement_claims"."source" = 'TRIAL';

CREATE UNIQUE INDEX "entitlement_claims_subscription_uq" ON "core"."entitlement_claims" USING btree ("business_id","product") WHERE "core"."entitlement_claims"."source" = 'SUBSCRIPTION';

CREATE INDEX "entitlement_claims_business_idx" ON "core"."entitlement_claims" USING btree ("business_id","starts_at");

CREATE INDEX "entitlement_claims_tenant_business_idx" ON "core"."entitlement_claims" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "billing_price_books_public_uq" ON "core"."billing_price_books" USING btree ("country","version") WHERE "core"."billing_price_books"."tenant_id" is null;

CREATE UNIQUE INDEX "billing_price_books_tenant_uq" ON "core"."billing_price_books" USING btree ("country","tenant_id","version") WHERE "core"."billing_price_books"."tenant_id" is not null;

CREATE INDEX "billing_subscriptions_tenant_business_idx" ON "core"."billing_subscriptions" USING btree ("tenant_id","business_id");

CREATE UNIQUE INDEX "billing_charges_open_period_uq" ON "core"."billing_charges" USING btree ("business_id") WHERE "core"."billing_charges"."status" = 'OPEN' and "core"."billing_charges"."kind" <> 'addition';

CREATE UNIQUE INDEX "billing_charges_open_addition_uq" ON "core"."billing_charges" USING btree ("business_id") WHERE "core"."billing_charges"."status" = 'OPEN' and "core"."billing_charges"."kind" = 'addition';

CREATE INDEX "billing_charges_business_idx" ON "core"."billing_charges" USING btree ("business_id","issued_at");

CREATE INDEX "billing_charges_tenant_business_idx" ON "core"."billing_charges" USING btree ("tenant_id","business_id");

CREATE INDEX "billing_credit_entries_business_idx" ON "core"."billing_credit_entries" USING btree ("business_id","currency","at");

CREATE INDEX "billing_credit_entries_tenant_business_idx" ON "core"."billing_credit_entries" USING btree ("tenant_id","business_id");

CREATE INDEX "billing_payments_tenant_business_idx" ON "core"."billing_payments" USING btree ("tenant_id","business_id");

CREATE INDEX "outbox_pending_idx" ON "core"."outbox" USING btree ("next_attempt_at","id") WHERE "core"."outbox"."published_at" is null;

CREATE UNIQUE INDEX "idempotency_keys_scope_key_uq" ON "core"."idempotency_keys" USING btree ("scope","key");

CREATE INDEX "idempotency_keys_expires_idx" ON "core"."idempotency_keys" USING btree ("expires_at");

CREATE POLICY "tenant_isolation" ON "core"."audit_events" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."files" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."roles" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."memberships" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."invites" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."member_pins" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."step_up_attempts" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."businesses" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."branches" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."warehouses" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."settings" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."accounts" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."fiscal_years" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."periods" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."journals" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."journal_lines" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."posting_exceptions" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."account_balances" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."journal_sequences" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."contacts" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."contact_accounts" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."contact_account_sequences" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."contact_account_prefixes" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."catalog_units" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."catalog_categories" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."catalog_brands" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."catalog_models" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."catalog_attributes" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."catalog_attribute_values" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."catalog_attribute_links" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."catalog_items" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."catalog_variants" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."catalog_kit_parts" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."catalog_barcodes" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."document_series" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."document_counters" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."document_numbers" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."document_devices" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."document_device_counters" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."document_leases" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."document_styles" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."document_shares" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."document_sends" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."entitlement_claims" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."billing_subscriptions" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."billing_charges" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."billing_credit_entries" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

CREATE POLICY "tenant_isolation" ON "core"."billing_payments" AS PERMISSIVE FOR ALL TO public USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid and business_id = nullif(current_setting('app.business_id', true), '')::uuid);

revoke update, delete, truncate on table core.audit_events from hk_core_app;

revoke update, delete, truncate on table core.account_audit_events from hk_core_app;

revoke update, delete, truncate on table core.journals from hk_core_app;

revoke update, delete, truncate on table core.journal_lines from hk_core_app;

create or replace function core.ledger_journal_balanced() returns trigger
language plpgsql as $$
declare
  journal uuid;
  line_count integer;
  debits numeric;
  credits numeric;
begin
  if tg_table_name = 'journals' then
    journal := new.id;
  else
    journal := new.journal_id;
  end if;
  select count(*), coalesce(sum(debit), 0), coalesce(sum(credit), 0)
    into line_count, debits, credits
    from core.journal_lines
    where journal_id = journal;
  if line_count < 2 or debits <> credits then
    raise exception 'journal % does not balance', journal
      using errcode = '23514', constraint = 'journals_balanced';
  end if;
  return null;
end;
$$;

create constraint trigger journals_balanced
  after insert on core.journals
  deferrable initially deferred
  for each row execute function core.ledger_journal_balanced();

create constraint trigger journal_lines_balanced
  after insert on core.journal_lines
  deferrable initially deferred
  for each row execute function core.ledger_journal_balanced();

revoke insert, update, delete, truncate on table core.__migrations from hk_core_app;
