-- Assessment Reports (Native Migration from Assessment_dashboard) — ADDITIVE ONLY.
-- Phase 1: dedicated enum, table, check constraints, foreign keys, and indexes.

DO $$ BEGIN
  CREATE TYPE "assessment_report_status" AS ENUM ('draft', 'submitted', 'approved', 'rejected', 'sent');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "assessment_reports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "organisation_id" uuid NOT NULL REFERENCES "organisations"("id") ON DELETE CASCADE,
  "centre_id" uuid NOT NULL REFERENCES "centres"("id") ON DELETE CASCADE,
  "child_id" uuid NOT NULL REFERENCES "children"("id") ON DELETE CASCADE,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "author_name" varchar(255) NOT NULL,
  
  -- Academic metadata
  "subject" varchar(100) NOT NULL,
  "report_type" varchar(50) NOT NULL,
  "assessment_date" date NOT NULL,
  "assessment_score" integer,
  "working_level" varchar(50) NOT NULL,
  "homework_completion" varchar(50),
  "attendance_rating" varchar(50),
  "behaviour_engagement" varchar(50),
  
  -- Narrative fields
  "topics_covered" text,
  "strengths" text,
  "areas_for_improvement" text,
  "recommendations" text,
  "tutor_feedback" text,
  "additional_comments" text,
  "manager_comments" text,
  "rejection_reason" text,
  
  -- Attachments & audit trail
  "attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "status" "assessment_report_status" DEFAULT 'draft' NOT NULL,
  "submitted_at" timestamptz,
  "submitted_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "approved_at" timestamptz,
  "approved_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "rejected_at" timestamptz,
  "rejected_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "sent_at" timestamptz,
  "sent_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "legacy_firestore_id" varchar(128) UNIQUE,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  
  CONSTRAINT "assessment_reports_score_check" CHECK ("assessment_score" IS NULL OR ("assessment_score" >= 0 AND "assessment_score" <= 100))
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "assessment_reports_org_centre_status_idx" ON "assessment_reports" ("organisation_id", "centre_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assessment_reports_child_idx" ON "assessment_reports" ("child_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assessment_reports_created_by_idx" ON "assessment_reports" ("created_by");
