-- AlterTable
ALTER TABLE "domains" ADD COLUMN     "gsc_ai_error" TEXT,
ADD COLUMN     "gsc_ai_synced_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "gsc_ai_daily" (
    "domain_id" UUID NOT NULL,
    "dimension" TEXT NOT NULL,
    "search_type" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "key" TEXT NOT NULL DEFAULT '',
    "clicks" INTEGER NOT NULL,
    "impressions" INTEGER NOT NULL,

    CONSTRAINT "gsc_ai_daily_pkey" PRIMARY KEY ("domain_id","dimension","search_type","date","key")
);

-- AddForeignKey
ALTER TABLE "gsc_ai_daily" ADD CONSTRAINT "gsc_ai_daily_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
