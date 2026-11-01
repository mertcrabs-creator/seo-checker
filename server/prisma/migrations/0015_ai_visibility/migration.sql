-- AlterTable
ALTER TABLE "domains" ADD COLUMN     "ai_brand_terms" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "ai_prompts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domain_id" UUID NOT NULL,
    "prompt" TEXT NOT NULL,
    "country" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_checked_at" TIMESTAMPTZ(6),

    CONSTRAINT "ai_prompts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_prompt_results" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domain_id" UUID NOT NULL,
    "prompt_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ok',
    "error" TEXT,
    "answer" TEXT,
    "mentioned" BOOLEAN NOT NULL DEFAULT false,
    "mention_rank" INTEGER,
    "cited" BOOLEAN NOT NULL DEFAULT false,
    "sources" JSONB NOT NULL DEFAULT '[]',
    "brands" JSONB NOT NULL DEFAULT '[]',
    "checked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_prompt_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_prompts_domain_id_prompt_key" ON "ai_prompts"("domain_id", "prompt");

-- CreateIndex
CREATE INDEX "ai_prompt_results_domain_idx" ON "ai_prompt_results"("domain_id", "checked_at" DESC);

-- CreateIndex
CREATE INDEX "ai_prompt_results_prompt_idx" ON "ai_prompt_results"("prompt_id", "provider", "checked_at" DESC);

-- AddForeignKey
ALTER TABLE "ai_prompts" ADD CONSTRAINT "ai_prompts_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ai_prompt_results" ADD CONSTRAINT "ai_prompt_results_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "domains"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ai_prompt_results" ADD CONSTRAINT "ai_prompt_results_prompt_id_fkey" FOREIGN KEY ("prompt_id") REFERENCES "ai_prompts"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
