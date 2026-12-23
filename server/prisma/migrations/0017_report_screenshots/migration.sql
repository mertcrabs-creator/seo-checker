CREATE TABLE "report_screenshots" (
    "domain_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "image" TEXT,
    "error" TEXT,
    "captured_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "report_screenshots_pkey" PRIMARY KEY ("domain_id","url")
);
ALTER TABLE "report_screenshots" ADD CONSTRAINT "report_screenshots_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
