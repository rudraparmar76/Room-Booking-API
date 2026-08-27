-- Enable btree_gist extension to allow '=' operator on UUID with GiST index
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Convert timestamp columns to TIMESTAMPTZ so tstzrange function is immutable
ALTER TABLE "resources"
  ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMPTZ(3);

ALTER TABLE "bookings"
  ALTER COLUMN "startTime" SET DATA TYPE TIMESTAMPTZ(3),
  ALTER COLUMN "endTime" SET DATA TYPE TIMESTAMPTZ(3),
  ALTER COLUMN "createdAt" SET DATA TYPE TIMESTAMPTZ(3),
  ALTER COLUMN "updatedAt" SET DATA TYPE TIMESTAMPTZ(3);

-- Add PostgreSQL EXCLUSION CONSTRAINT to prevent overlapping CONFIRMED bookings for the same resource
ALTER TABLE "bookings"
ADD CONSTRAINT "no_overlapping_confirmed_bookings"
EXCLUDE USING gist (
  "resourceId" WITH =,
  tstzrange("startTime", "endTime", '[)') WITH &&
)
WHERE (status = 'CONFIRMED');