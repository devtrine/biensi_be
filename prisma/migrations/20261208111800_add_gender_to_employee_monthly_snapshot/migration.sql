-- AlterTable
ALTER TABLE "employee_monthly_snapshots" ADD COLUMN IF NOT EXISTS "gender" VARCHAR(20);

-- Backfill gender snapshot eksisting dari tabel master employees agar periode lama langsung terisi
UPDATE "employee_monthly_snapshots" AS s
SET "gender" = e."gender"
FROM "employees" AS e
WHERE s."employee_id" = e."id"
  AND s."gender" IS NULL
  AND e."gender" IS NOT NULL;
