-- CreateTable
CREATE TABLE "api_keys" (
    "provider" TEXT NOT NULL,
    "values_enc" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("provider")
);
