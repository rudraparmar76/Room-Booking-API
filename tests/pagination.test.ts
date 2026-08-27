import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { prisma } from "../src/lib/prisma";
import { createResource } from "../src/services/resource.service";
import {
  createBooking,
  cancelBooking,
  getBookings,
  encodeCursor,
  decodeCursor,
} from "../src/services/booking.service";
import { GraphQLError } from "graphql";

describe("Cursor-Based Pagination & Keyset Navigation Tests", () => {
  let resourceAId: string;
  let resourceBId: string;

  beforeAll(async () => {
    // Create 2 test resources
    const resA = await createResource({
      name: `Pagination Room A - ${Date.now()}`,
      capacity: 10,
    });
    const resB = await createResource({
      name: `Pagination Room B - ${Date.now()}`,
      capacity: 20,
    });

    resourceAId = resA.id;
    resourceBId = resB.id;
  });

  afterAll(async () => {
    // Clean up
    if (resourceAId) {
      await prisma.booking.deleteMany({ where: { resourceId: resourceAId } });
      await prisma.resource.delete({ where: { id: resourceAId } });
    }
    if (resourceBId) {
      await prisma.booking.deleteMany({ where: { resourceId: resourceBId } });
      await prisma.resource.delete({ where: { id: resourceBId } });
    }
    await prisma.$disconnect();
  });

  // ─────────────────────────────────────────────────────────────
  // 1. Cursor Encoding & Decoding Unit Checks
  // ─────────────────────────────────────────────────────────────
  test("Cursor helper: encodes and decodes [startTime, id] accurately", () => {
    const booking = {
      startTime: new Date("2026-11-01T10:00:00.000Z"),
      id: "123e4567-e89b-12d3-a456-426614174000",
    };

    const cursor = encodeCursor(booking);
    expect(typeof cursor).toBe("string");

    const decoded = decodeCursor(cursor);
    expect(decoded.startTime.toISOString()).toBe("2026-11-01T10:00:00.000Z");
    expect(decoded.id).toBe(booking.id);
  });

  test("Cursor helper: invalid cursor throws INVALID_INPUT error", () => {
    expect(() => decodeCursor("invalid-base64-garbage")).toThrow(GraphQLError);
    try {
      decodeCursor("invalid-base64-garbage");
    } catch (err) {
      expect((err as GraphQLError).extensions?.code).toBe("INVALID_INPUT");
    }
  });

  // ─────────────────────────────────────────────────────────────
  // 2. Multi-Page Keyset Navigation Test
  // ─────────────────────────────────────────────────────────────
  test("Sequential pagination: fetches consecutive pages without skipping or duplicates", async () => {
    // Create 4 chronological bookings on Resource A
    const b1 = await createBooking({
      resourceId: resourceAId,
      title: "Slot 1 (09:00)",
      startTime: new Date("2026-11-01T09:00:00.000Z"),
      endTime: new Date("2026-11-01T10:00:00.000Z"),
    });

    const b2 = await createBooking({
      resourceId: resourceAId,
      title: "Slot 2 (10:00)",
      startTime: new Date("2026-11-01T10:00:00.000Z"),
      endTime: new Date("2026-11-01T11:00:00.000Z"),
    });

    const b3 = await createBooking({
      resourceId: resourceAId,
      title: "Slot 3 (11:00)",
      startTime: new Date("2026-11-01T11:00:00.000Z"),
      endTime: new Date("2026-11-01T12:00:00.000Z"),
    });

    const b4 = await createBooking({
      resourceId: resourceAId,
      title: "Slot 4 (12:00)",
      startTime: new Date("2026-11-01T12:00:00.000Z"),
      endTime: new Date("2026-11-01T13:00:00.000Z"),
    });

    // Page 1: first 2 items
    const page1 = await getBookings({
      resourceId: resourceAId,
      first: 2,
    });

    expect(page1.edges).toHaveLength(2);
    expect(page1.edges[0]?.node.id).toBe(b1.id);
    expect(page1.edges[1]?.node.id).toBe(b2.id);
    expect(page1.pageInfo.hasNextPage).toBe(true);
    expect(page1.pageInfo.endCursor).toBe(page1.edges[1]?.cursor ?? "");

    // Page 2: next 2 items using after = page1.endCursor
    const page2 = await getBookings({
      resourceId: resourceAId,
      first: 2,
      after: page1.pageInfo.endCursor,
    });

    expect(page2.edges).toHaveLength(2);
    expect(page2.edges[0]?.node.id).toBe(b3.id);
    expect(page2.edges[1]?.node.id).toBe(b4.id);
    expect(page2.pageInfo.hasNextPage).toBe(false);
    expect(page2.pageInfo.endCursor).toBe(page2.edges[1]?.cursor ?? "");

    // Page 3: request beyond the end
    const page3 = await getBookings({
      resourceId: resourceAId,
      first: 2,
      after: page2.pageInfo.endCursor,
    });

    expect(page3.edges).toHaveLength(0);
    expect(page3.pageInfo.hasNextPage).toBe(false);
    expect(page3.pageInfo.endCursor).toBeNull();
  });

  // ─────────────────────────────────────────────────────────────
  // 3. Identical startTime Tie-Breaker Test
  // ─────────────────────────────────────────────────────────────
  test("Tie-breaker handling: multiple bookings with exact same startTime are ordered deterministically by id", async () => {
    const commonStartTime = new Date("2026-11-02T14:00:00.000Z");
    const commonEndTime = new Date("2026-11-02T15:00:00.000Z");

    // Create 2 bookings with identical start times across two different resources
    const bookingResA = await createBooking({
      resourceId: resourceAId,
      title: "Room A 14:00 Sync",
      startTime: commonStartTime,
      endTime: commonEndTime,
    });

    const bookingResB = await createBooking({
      resourceId: resourceBId,
      title: "Room B 14:00 Sync",
      startTime: commonStartTime,
      endTime: commonEndTime,
    });

    // Deterministically sort the two expected winners by id ASC
    const [expectedFirst, expectedSecond] = [bookingResA, bookingResB].sort((a, b) =>
      a.id.localeCompare(b.id),
    );

    // Fetch page 1 (first: 1) starting just before commonStartTime
    const startCursor = encodeCursor({
      startTime: new Date("2026-11-02T13:59:59.000Z"),
      id: "00000000-0000-0000-0000-000000000000",
    });

    const page1 = await getBookings({
      first: 1,
      after: startCursor,
    });

    expect(page1.edges).toHaveLength(1);
    expect(page1.edges[0]?.node.id).toBe(expectedFirst!.id);
    expect(page1.pageInfo.hasNextPage).toBe(true);

    // Fetch page 2 using after = page1.endCursor (which has startTime: commonStartTime, id: expectedFirst.id)
    const page2 = await getBookings({
      first: 1,
      after: page1.pageInfo.endCursor,
    });

    expect(page2.edges).toHaveLength(1);
    // Because of the (startTime = commonStartTime AND id > expectedFirst.id) tie-breaker,
    // page2 MUST return expectedSecond
    expect(page2.edges[0]?.node.id).toBe(expectedSecond!.id);
  });

  // ─────────────────────────────────────────────────────────────
  // 4. Status Filtering (CONFIRMED vs CANCELLED)
  // ─────────────────────────────────────────────────────────────
  test("Filtering: filters bookings correctly by status", async () => {
    const bookingToCancel = await createBooking({
      resourceId: resourceBId,
      title: "Booking to be cancelled",
      startTime: new Date("2026-11-03T10:00:00.000Z"),
      endTime: new Date("2026-11-03T11:00:00.000Z"),
    });

    await cancelBooking(bookingToCancel.id);

    const cancelledResults = await getBookings({
      resourceId: resourceBId,
      status: "CANCELLED",
      first: 10,
    });

    const confirmedResults = await getBookings({
      resourceId: resourceBId,
      status: "CONFIRMED",
      first: 10,
    });

    expect(
      cancelledResults.edges.some((e) => e.node.id === bookingToCancel.id),
    ).toBe(true);
    expect(
      confirmedResults.edges.some((e) => e.node.id === bookingToCancel.id),
    ).toBe(false);
  });

  // ─────────────────────────────────────────────────────────────
  // 5. Input Validation
  // ─────────────────────────────────────────────────────────────
  test("Validation: invalid 'first' argument throws INVALID_INPUT", async () => {
    await expect(
      getBookings({
        first: 0,
      }),
    ).rejects.toThrow(/must be a positive integer/i);

    await expect(
      getBookings({
        first: -5,
      }),
    ).rejects.toThrow(/must be a positive integer/i);
  });
});
