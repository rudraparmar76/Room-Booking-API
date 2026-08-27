import { prisma } from "../src/lib/prisma";

async function testExclusionConstraint() {
  console.log("Testing PostgreSQL Exclusion Constraint directly at DB level...\n");

  // Create a temporary test resource
  const testResource = await prisma.resource.create({
    data: {
      name: `Constraint Test Room - ${Date.now()}`,
      capacity: 8,
    },
  });
  const resourceId = testResource.id;

  try {
    // 1. Insert base booking: 10:00 - 11:00
    await prisma.booking.create({
      data: {
        resourceId,
        title: "Base Booking [10:00, 11:00)",
        startTime: new Date("2026-09-05T10:00:00Z"),
        endTime: new Date("2026-09-05T11:00:00Z"),
        status: "CONFIRMED",
      },
    });

    // 2. Direct overlapping insert (10:30 - 11:30)
    try {
      console.log("Attempting direct raw SQL insert of an overlapping CONFIRMED booking (10:30 - 11:30)...");
      await prisma.$executeRaw`
        INSERT INTO bookings (
          id, "resourceId", title, "startTime", "endTime", status, "createdAt", "updatedAt"
        ) VALUES (
          gen_random_uuid(),
          ${resourceId}::uuid,
          'Direct Overlap Attempt',
          '2026-09-05 10:30:00+00'::timestamptz,
          '2026-09-05 11:30:00+00'::timestamptz,
          'CONFIRMED'::"BookingStatus",
          NOW(),
          NOW()
        );
      `;
      console.error("❌ FAILURE: Database allowed overlapping confirmed booking!");
    } catch (err: unknown) {
      console.log("✅ SUCCESS: Database rejected overlapping confirmed booking via Exclusion Constraint!");
    }

    // 3. Direct back-to-back insert (11:00 - 12:00)
    try {
      console.log("\nAttempting direct raw SQL insert of back-to-back CONFIRMED booking (11:00 - 12:00)...");
      await prisma.$executeRaw`
        INSERT INTO bookings (
          id, "resourceId", title, "startTime", "endTime", status, "createdAt", "updatedAt"
        ) VALUES (
          gen_random_uuid(),
          ${resourceId}::uuid,
          'Direct Back-to-Back Success',
          '2026-09-05 11:00:00+00'::timestamptz,
          '2026-09-05 12:00:00+00'::timestamptz,
          'CONFIRMED'::"BookingStatus",
          NOW(),
          NOW()
        );
      `;
      console.log("✅ SUCCESS: Database allowed back-to-back booking [11:00, 12:00)!");
    } catch (err: unknown) {
      console.error("❌ FAILURE: Database rejected back-to-back booking:", err);
    }

    // 4. Direct cancelled overlapping insert (10:15 - 10:45)
    try {
      console.log("\nAttempting direct raw SQL insert of overlapping CANCELLED booking (10:15 - 10:45)...");
      await prisma.$executeRaw`
        INSERT INTO bookings (
          id, "resourceId", title, "startTime", "endTime", status, "createdAt", "updatedAt"
        ) VALUES (
          gen_random_uuid(),
          ${resourceId}::uuid,
          'Direct Cancelled Overlap Success',
          '2026-09-05 10:15:00+00'::timestamptz,
          '2026-09-05 10:45:00+00'::timestamptz,
          'CANCELLED'::"BookingStatus",
          NOW(),
          NOW()
        );
      `;
      console.log("✅ SUCCESS: Database allowed overlapping CANCELLED booking!");
    } catch (err: unknown) {
      console.error("❌ FAILURE: Database rejected cancelled booking:", err);
    }
  } finally {
    // Clean up test resource and cascaded bookings
    await prisma.booking.deleteMany({ where: { resourceId } });
    await prisma.resource.delete({ where: { id: resourceId } });
    await prisma.$disconnect();
  }
}

testExclusionConstraint();
