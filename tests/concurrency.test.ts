import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { prisma } from "../src/lib/prisma";
import { createResource } from "../src/services/resource.service";
import {
  createBooking,
  cancelBooking,
} from "../src/services/booking.service";
import { GraphQLError } from "graphql";

describe("Database-Backed Concurrency & Overlap Invariant Tests", () => {
  let testResourceId: string;
  let testResourceName: string;

  beforeAll(async () => {
    // Create a dedicated resource for this test suite
    testResourceName = `Concurrency Test Room - ${Date.now()}`;
    const resource = await createResource({
      name: testResourceName,
      capacity: 8,
    });
    testResourceId = resource.id;
  });

  afterAll(async () => {
    // Clean up test bookings and resource
    if (testResourceId) {
      await prisma.booking.deleteMany({
        where: { resourceId: testResourceId },
      });
      await prisma.resource.delete({
        where: { id: testResourceId },
      });
    }
    await prisma.$disconnect();
  });

  // ─────────────────────────────────────────────────────────────
  // 1. Core Concurrency Test: 2 Simultaneous Overlapping Requests
  // ─────────────────────────────────────────────────────────────
  test("Concurrent booking requests: exactly one succeeds and the other fails with conflict", async () => {
    const startTime = new Date("2026-10-01T10:00:00.000Z");
    const endTime = new Date("2026-10-01T11:00:00.000Z");

    // Launch two simultaneous creation operations without intentional serialization
    const [result1, result2] = await Promise.allSettled([
      createBooking({
        resourceId: testResourceId,
        title: "Concurrent User 1",
        startTime,
        endTime,
      }),
      createBooking({
        resourceId: testResourceId,
        title: "Concurrent User 2",
        startTime,
        endTime,
      }),
    ]);

    const results = [result1, result2];
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    // 1. Exactly one request must succeed
    expect(fulfilled).toHaveLength(1);

    // 2. Exactly one request must fail
    expect(rejected).toHaveLength(1);

    // 3. The failure must be a booking conflict error
    const failureReason = (rejected[0] as PromiseRejectedResult).reason;
    expect(failureReason).toBeInstanceOf(GraphQLError);
    expect(failureReason.extensions?.code).toBe("BOOKING_CONFLICT");
    expect(failureReason.message).toMatch(/Booking conflict/i);

    // 4. Query database directly: only ONE confirmed booking must exist
    const bookingsInDb = await prisma.booking.findMany({
      where: {
        resourceId: testResourceId,
        status: "CONFIRMED",
        startTime,
        endTime,
      },
    });

    expect(bookingsInDb).toHaveLength(1);
    expect(bookingsInDb[0]?.id).toBe(
      (fulfilled[0] as PromiseFulfilledResult<{ id: string }>).value.id,
    );
  });

  // ─────────────────────────────────────────────────────────────
  // 2. High-Concurrency Stress Test (5 Simultaneous Contenders)
  // ─────────────────────────────────────────────────────────────
  test("High concurrency race: 5 simultaneous requests for the same slot result in exactly 1 winner", async () => {
    const startTime = new Date("2026-10-01T12:00:00.000Z");
    const endTime = new Date("2026-10-01T13:00:00.000Z");

    const requests = Array.from({ length: 5 }, (_, i) =>
      createBooking({
        resourceId: testResourceId,
        title: `Racer #${i + 1}`,
        startTime,
        endTime,
      }),
    );

    const outcomes = await Promise.allSettled(requests);
    const winners = outcomes.filter((o) => o.status === "fulfilled");
    const losers = outcomes.filter((o) => o.status === "rejected");

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(4);

    for (const loser of losers) {
      const reason = (loser as PromiseRejectedResult).reason;
      expect(reason.extensions?.code).toBe("BOOKING_CONFLICT");
    }

    const bookingsInDb = await prisma.booking.findMany({
      where: {
        resourceId: testResourceId,
        status: "CONFIRMED",
        startTime,
        endTime,
      },
    });
    expect(bookingsInDb).toHaveLength(1);
  });

  // ─────────────────────────────────────────────────────────────
  // 3. Exact Overlap Test
  // ─────────────────────────────────────────────────────────────
  test("Exact overlap: duplicate time slot [14:00, 15:00) is rejected", async () => {
    const startTime = new Date("2026-10-02T14:00:00.000Z");
    const endTime = new Date("2026-10-02T15:00:00.000Z");

    const first = await createBooking({
      resourceId: testResourceId,
      title: "First Booking",
      startTime,
      endTime,
    });
    expect(first.id).toBeDefined();

    // Attempt second booking with identical start and end
    await expect(
      createBooking({
        resourceId: testResourceId,
        title: "Exact Duplicate Attempt",
        startTime,
        endTime,
      }),
    ).rejects.toThrow(/Booking conflict/i);
  });

  // ─────────────────────────────────────────────────────────────
  // 4. Partial Overlap Tests (Head & Tail)
  // ─────────────────────────────────────────────────────────────
  test("Partial overlap: start inside existing or end inside existing is rejected", async () => {
    // Base booking: 16:00 to 18:00
    await createBooking({
      resourceId: testResourceId,
      title: "Base Window",
      startTime: new Date("2026-10-02T16:00:00.000Z"),
      endTime: new Date("2026-10-02T18:00:00.000Z"),
    });

    // Test A: Starts before base and ends inside base (15:30 to 16:30)
    await expect(
      createBooking({
        resourceId: testResourceId,
        title: "Overlap Start",
        startTime: new Date("2026-10-02T15:30:00.000Z"),
        endTime: new Date("2026-10-02T16:30:00.000Z"),
      }),
    ).rejects.toThrow(/Booking conflict/i);

    // Test B: Starts inside base and ends after base (17:30 to 18:30)
    await expect(
      createBooking({
        resourceId: testResourceId,
        title: "Overlap End",
        startTime: new Date("2026-10-02T17:30:00.000Z"),
        endTime: new Date("2026-10-02T18:30:00.000Z"),
      }),
    ).rejects.toThrow(/Booking conflict/i);
  });

  // ─────────────────────────────────────────────────────────────
  // 5. Enclosure / Containment Tests
  // ─────────────────────────────────────────────────────────────
  test("Containment: outer containing inner OR inner contained in outer are rejected", async () => {
    // Booking: 10:00 to 12:00
    await createBooking({
      resourceId: testResourceId,
      title: "Outer Window",
      startTime: new Date("2026-10-03T10:00:00.000Z"),
      endTime: new Date("2026-10-03T12:00:00.000Z"),
    });

    // Inner booking inside outer (10:30 to 11:30)
    await expect(
      createBooking({
        resourceId: testResourceId,
        title: "Inner Sub-Slot",
        startTime: new Date("2026-10-03T10:30:00.000Z"),
        endTime: new Date("2026-10-03T11:30:00.000Z"),
      }),
    ).rejects.toThrow(/Booking conflict/i);

    // Outer booking enclosing an existing slot
    // Base: 14:00 to 15:00
    await createBooking({
      resourceId: testResourceId,
      title: "Small Middle Slot",
      startTime: new Date("2026-10-03T14:00:00.000Z"),
      endTime: new Date("2026-10-03T15:00:00.000Z"),
    });

    // Attempting large wrapper: 13:00 to 16:00
    await expect(
      createBooking({
        resourceId: testResourceId,
        title: "Large Wrapper Slot",
        startTime: new Date("2026-10-03T13:00:00.000Z"),
        endTime: new Date("2026-10-03T16:00:00.000Z"),
      }),
    ).rejects.toThrow(/Booking conflict/i);
  });

  // ─────────────────────────────────────────────────────────────
  // 6. Back-to-Back Bookings (Adjacent Half-Open Intervals)
  // ─────────────────────────────────────────────────────────────
  test("Back-to-back: adjacent bookings [10:00, 11:00) and [11:00, 12:00) both succeed", async () => {
    const first = await createBooking({
      resourceId: testResourceId,
      title: "Meeting 1",
      startTime: new Date("2026-10-04T10:00:00.000Z"),
      endTime: new Date("2026-10-04T11:00:00.000Z"),
    });

    const second = await createBooking({
      resourceId: testResourceId,
      title: "Meeting 2 (Directly Following)",
      startTime: new Date("2026-10-04T11:00:00.000Z"),
      endTime: new Date("2026-10-04T12:00:00.000Z"),
    });

    const third = await createBooking({
      resourceId: testResourceId,
      title: "Meeting 0 (Directly Preceding)",
      startTime: new Date("2026-10-04T09:00:00.000Z"),
      endTime: new Date("2026-10-04T10:00:00.000Z"),
    });

    expect(first.status).toBe("CONFIRMED");
    expect(second.status).toBe("CONFIRMED");
    expect(third.status).toBe("CONFIRMED");

    // All three should exist simultaneously in the database
    const count = await prisma.booking.count({
      where: {
        id: { in: [first.id, second.id, third.id] },
        status: "CONFIRMED",
      },
    });
    expect(count).toBe(3);
  });

  // ─────────────────────────────────────────────────────────────
  // 7. Cancelled Booking Reuse
  // ─────────────────────────────────────────────────────────────
  test("Cancelled booking reuse: cancelled bookings release the slot for new confirmed bookings", async () => {
    const startTime = new Date("2026-10-05T10:00:00.000Z");
    const endTime = new Date("2026-10-05T11:00:00.000Z");

    // 1. Create booking
    const original = await createBooking({
      resourceId: testResourceId,
      title: "Original Booking to Cancel",
      startTime,
      endTime,
    });
    expect(original.status).toBe("CONFIRMED");

    // 2. Cancel booking
    const cancelled = await cancelBooking(original.id);
    expect(cancelled.status).toBe("CANCELLED");

    // 3. Create a new booking for the exact same slot
    const replacement = await createBooking({
      resourceId: testResourceId,
      title: "New Booking in Same Slot",
      startTime,
      endTime,
    });
    expect(replacement.status).toBe("CONFIRMED");
    expect(replacement.id).not.toBe(original.id);

    // 4. Verify both exist in DB with appropriate statuses
    const dbOriginal = await prisma.booking.findUnique({
      where: { id: original.id },
    });
    const dbReplacement = await prisma.booking.findUnique({
      where: { id: replacement.id },
    });

    expect(dbOriginal?.status).toBe("CANCELLED");
    expect(dbReplacement?.status).toBe("CONFIRMED");
  });
});
