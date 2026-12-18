-- The company stamp of the document style (ADR 0114, ADR 0117): a stored
-- image of core/files, like the logo. Empty for every style there is.

ALTER TABLE "core"."document_styles" ADD COLUMN "stamp_file_id" text;

ALTER TABLE "core"."document_styles" ADD CONSTRAINT "document_styles_stamp" CHECK ("core"."document_styles"."stamp_file_id" is null or char_length("core"."document_styles"."stamp_file_id") between 1 and 64);
