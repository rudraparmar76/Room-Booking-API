import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { prisma } from "../src/lib/prisma";
import { createResource } from "../src/services/resource.service";
import {
  createBooking,
  cancelBooking,
  deleteBooking,
  rescheduleBooking,
  checkAvailability,
} from "../src/services/booking.service";
import { GraphQLError } from "graphql";

describe("Booking Operations & Invariants Test Suite", () => {
  let primaryResourceId: string;
  let secondaryResourceId: string;

  beforeAll(async () => {
    const resA = await createResource({
      name: `Booking Suite Room A - ${Date.now()}`,
      capacity: 10,
    });
    const resB = await createResource({
      name: `Booking Suite Room B - ${Date.now()}`,
      capacity: 6,
    });
    primaryResourceId = resA.id;
    secondaryResourceId = resB.id;
  });

  afterAll(async () => {
    // Delete test resources (cascades to delete all bookings created during tests)
    if (primaryResourceId) {
      await prisma.booking.deleteMany({ where: { resourceId: primaryResourceId } });
      await prisma.resource.delete({ where: { id: primaryResourceId } });
    }
    if (secondaryResourceId) {
      await prisma.booking.deleteMany({ where: { resourceId: secondaryResourceId } });
      await prisma.resource.delete({ where: { id: secondaryResourceId } });
    }
    await prisma.$disconnect();
  });

  // ─────────────────────────────────────────────────────────────
  // 1. Bookings: Creation & Validations
  // ─────────────────────────────────────────────────────────────
  describe("Booking Creation & Validation", () => {
    test("create booking: successfully creates a CONFIRMED booking with valid parameters", async () => {
      const booking = await createBooking({
        resourceId: primaryResourceId,
        title: "Sprint Kickoff",
        startTime: new Date("2026-12-01T09:00:00.000Z"),
        endTime: new Date("2026-12-01T10:00:00.000Z"),
      });

      expect(booking.id).toBeDefined();
      expect(booking.title).toBe("Sprint Kickoff");
      expect(booking.status).toBe("CONFIRMED");
      expect(booking.resourceId).toBe(primaryResourceId);
    });

    test("invalid time range: rejects when startTime >= endTime with INVALID_TIME_RANGE", async () => {
      await expect(
        createBooking({
          resourceId: primaryResourceId,
          title: "Inverted Time Booking",
          startTime: new Date("2026-12-01T11:00:00.000Z"),
          endTime: new Date("2026-12-01T10:00:00.000Z"),
        }),
      ).rejects.toThrow(GraphQLError);

      try {
        await createBooking({
          resourceId: primaryResourceId,
          title: "Inverted Time Booking",
          startTime: new Date("2026-12-01T11:00:00.000Z"),
          endTime: new Date("2026-12-01T10:00:00.000Z"),
        });
      } catch (err) {
        expect((err as GraphQLError).extensions?.code).toBe("INVALID_TIME_RANGE");
      }
    });

    test("resource not found: throws RESOURCE_NOT_FOUND for non-existent resource ID", async () => {
      const nonExistentId = "00000000-0000-0000-0000-000000000000";
      await expect(
        createBooking({
          resourceId: nonExistentId,
          title: "Ghost Resource Booking",
          startTime: new Date("2026-12-01T14:00:00.000Z"),
          endTime: new Date("2026-12-01T15:00:00.000Z"),
        }),
      ).rejects.toThrow(GraphQLError);

      try {
        await createBooking({
          resourceId: nonExistentId,
          title: "Ghost Resource Booking",
          startTime: new Date("2026-12-01T14:00:00.000Z"),
          endTime: new Date("2026-12-01T15:00:00.000Z"),
        });
      } catch (err) {
        expect((err as GraphQLError).extensions?.code).toBe("RESOURCE_NOT_FOUND");
      }
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 2. Overlap Rejection Tests
  // ─────────────────────────────────────────────────────────────
  describe("Overlap Detection Invariants", () => {
    const baseStart = new Date("2026-12-02T10:00:00.000Z");
    const baseEnd = new Date("2026-12-02T12:00:00.000Z");

    beforeAll(async () => {
      // Anchor booking: 10:00 - 12:00
      await createBooking({
        resourceId: primaryResourceId,
        title: "Anchor Booking",
        startTime: baseStart,
        endTime: baseEnd,
      });
    });

    test("exact same time rejected: duplicate slot [10:00, 12:00) is blocked with BOOKING_CONFLICT", async () => {
      try {
        await createBooking({
          resourceId: primaryResourceId,
          title: "Exact Duplicate",
          startTime: baseStart,
          endTime: baseEnd,
        });
        expect.unreachable();
      } catch (err) {
        expect((err as GraphQLError).extensions?.code).toBe("BOOKING_CONFLICT");
      }
    });

    test("partial overlap rejected: head overlap [09:30, 10:30) and tail overlap [11:30, 12:30) are blocked with BOOKING_CONFLICT", async () => {
      // Head overlap
      try {
        await createBooking({
          resourceId: primaryResourceId,
          title: "Head Overlap",
          startTime: new Date("2026-12-02T09:30:00.000Z"),
          endTime: new Date("2026-12-02T10:30:00.000Z"),
        });
        expect.unreachable();
      } catch (err) {
        expect((err as GraphQLError).extensions?.code).toBe("BOOKING_CONFLICT");
      }

      // Tail overlap
      try {
        await createBooking({
          resourceId: primaryResourceId,
          title: "Tail Overlap",
          startTime: new Date("2026-12-02T11:30:00.000Z"),
          endTime: new Date("2026-12-02T12:30:00.000Z"),
        });
        expect.unreachable();
      } catch (err) {
        expect((err as GraphQLError).extensions?.code).toBe("BOOKING_CONFLICT");
      }
    });

    test("containing overlap rejected: inner sub-slot [10:30, 11:30) and outer enclosing slot [09:00, 13:00) are blocked with BOOKING_CONFLICT", async () => {
      // Inner inside existing
      try {
        await createBooking({
          resourceId: primaryResourceId,
          title: "Inner Sub-slot",
          startTime: new Date("2026-12-02T10:30:00.000Z"),
          endTime: new Date("2026-12-02T11:30:00.000Z"),
        });
        expect.unreachable();
      } catch (err) {
        expect((err as GraphQLError).extensions?.code).toBe("BOOKING_CONFLICT");
      }

      // Outer enclosing existing
      try {
        await createBooking({
          resourceId: primaryResourceId,
          title: "Outer Enclosure",
          startTime: new Date("2026-12-02T09:00:00.000Z"),
          endTime: new Date("2026-12-02T13:00:00.000Z"),
        });
        expect.unreachable();
      } catch (err) {
        expect((err as GraphQLError).extensions?.code).toBe("BOOKING_CONFLICT");
      }
    });

    test("back-to-back booking accepted: adjacent slots [08:00, 10:00) and [12:00, 14:00) are accepted", async () => {
      const preceding = await createBooking({
        resourceId: primaryResourceId,
        title: "Immediately Preceding [08:00, 10:00)",
        startTime: new Date("2026-12-02T08:00:00.000Z"),
        endTime: new Date("2026-12-02T10:00:00.000Z"),
      });

      const following = await createBooking({
        resourceId: primaryResourceId,
        title: "Immediately Following [12:00, 14:00)",
        startTime: new Date("2026-12-02T12:00:00.000Z"),
        endTime: new Date("2026-12-02T14:00:00.000Z"),
      });

      expect(preceding.status).toBe("CONFIRMED");
      expect(following.status).toBe("CONFIRMED");
    });

    test("completely separate booking accepted: slot [16:00, 17:00) is accepted", async () => {
      const separate = await createBooking({
        resourceId: primaryResourceId,
        title: "Completely Separate Slot",
        startTime: new Date("2026-12-02T16:00:00.000Z"),
        endTime: new Date("2026-12-02T17:00:00.000Z"),
      });

      expect(separate.status).toBe("CONFIRMED");
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 3. Cancellation Tests
  // ─────────────────────────────────────────────────────────────
  describe("Booking Cancellation", () => {
    test("cancelled booking does not block: cancelled booking frees up the time slot for new confirmed bookings", async () => {
      const slotStart = new Date("2026-12-03T10:00:00.000Z");
      const slotEnd = new Date("2026-12-03T11:00:00.000Z");

      const booking = await createBooking({
        resourceId: primaryResourceId,
        title: "Meeting to be Cancelled",
        startTime: slotStart,
        endTime: slotEnd,
      });

      const cancelled = await cancelBooking(booking.id);
      expect(cancelled.status).toBe("CANCELLED");

      // Now create a new booking in the exact same time slot
      const replacement = await createBooking({
        resourceId: primaryResourceId,
        title: "Replacement Booking",
        startTime: slotStart,
        endTime: slotEnd,
      });

      expect(replacement.status).toBe("CONFIRMED");
    });

    test("cancelling already cancelled booking: throws INVALID_INPUT", async () => {
      const booking = await createBooking({
        resourceId: primaryResourceId,
        title: "Double Cancel Target",
        startTime: new Date("2026-12-03T14:00:00.000Z"),
        endTime: new Date("2026-12-03T15:00:00.000Z"),
      });

      await cancelBooking(booking.id);

      try {
        await cancelBooking(booking.id);
        expect.unreachable();
      } catch (err) {
        expect((err as GraphQLError).extensions?.code).toBe("INVALID_INPUT");
        expect((err as GraphQLError).message).toMatch(/is already cancelled/i);
      }
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 4. Rescheduling Tests
  // ─────────────────────────────────────────────────────────────
  describe("Booking Rescheduling", () => {
    test("valid reschedule: moves a booking to a new available time window", async () => {
      const booking = await createBooking({
        resourceId: primaryResourceId,
        title: "Reschedule Candidate",
        startTime: new Date("2026-12-04T09:00:00.000Z"),
        endTime: new Date("2026-12-04T10:00:00.000Z"),
      });

      const rescheduled = await rescheduleBooking({
        id: booking.id,
        startTime: new Date("2026-12-04T11:00:00.000Z"),
        endTime: new Date("2026-12-04T12:00:00.000Z"),
      });

      expect(new Date(rescheduled.startTime).toISOString()).toBe(
        "2026-12-04T11:00:00.000Z",
      );
      expect(new Date(rescheduled.endTime).toISOString()).toBe(
        "2026-12-04T12:00:00.000Z",
      );
    });

    test("conflicting reschedule rejected: moving into an occupied slot throws BOOKING_CONFLICT", async () => {
      // Existing occupant at 14:00 - 15:00
      await createBooking({
        resourceId: primaryResourceId,
        title: "Existing Occupant",
        startTime: new Date("2026-12-04T14:00:00.000Z"),
        endTime: new Date("2026-12-04T15:00:00.000Z"),
      });

      // Target booking at 16:00 - 17:00
      const mover = await createBooking({
        resourceId: primaryResourceId,
        title: "Moving Booking",
        startTime: new Date("2026-12-04T16:00:00.000Z"),
        endTime: new Date("2026-12-04T17:00:00.000Z"),
      });

      // Attempt to reschedule mover into 14:30 - 15:30
      try {
        await rescheduleBooking({
          id: mover.id,
          startTime: new Date("2026-12-04T14:30:00.000Z"),
          endTime: new Date("2026-12-04T15:30:00.000Z"),
        });
        expect.unreachable();
      } catch (err) {
        expect((err as GraphQLError).extensions?.code).toBe("BOOKING_CONFLICT");
      }
    });

    test("rescheduling to the same time works: does not conflict with itself", async () => {
      const start = new Date("2026-12-04T18:00:00.000Z");
      const end = new Date("2026-12-04T19:00:00.000Z");

      const booking = await createBooking({
        resourceId: primaryResourceId,
        title: "Same Time Reschedule",
        startTime: start,
        endTime: end,
      });

      const updated = await rescheduleBooking({
        id: booking.id,
        startTime: start,
        endTime: end,
      });

      expect(updated.id).toBe(booking.id);
    });

    test("current booking excluded from conflict detection: slight shift [10:00, 11:00) -> [10:15, 11:15) succeeds", async () => {
      const booking = await createBooking({
        resourceId: secondaryResourceId,
        title: "Shift Target",
        startTime: new Date("2026-12-05T10:00:00.000Z"),
        endTime: new Date("2026-12-05T11:00:00.000Z"),
      });

      const shifted = await rescheduleBooking({
        id: booking.id,
        startTime: new Date("2026-12-05T10:15:00.000Z"),
        endTime: new Date("2026-12-05T11:15:00.000Z"),
      });

      expect(new Date(shifted.startTime).toISOString()).toBe(
        "2026-12-05T10:15:00.000Z",
      );
      expect(new Date(shifted.endTime).toISOString()).toBe(
        "2026-12-05T11:15:00.000Z",
      );
    });

    test("back-to-back reschedule works: moving to adjacent slot [11:15, 12:15) succeeds", async () => {
      const neighbor = await createBooking({
        resourceId: secondaryResourceId,
        title: "Neighbor",
        startTime: new Date("2026-12-05T14:00:00.000Z"),
        endTime: new Date("2026-12-05T15:00:00.000Z"),
      });

      const mover = await createBooking({
        resourceId: secondaryResourceId,
        title: "Mover to Adjacent",
        startTime: new Date("2026-12-05T16:00:00.000Z"),
        endTime: new Date("2026-12-05T17:00:00.000Z"),
      });

      // Move right up against neighbor [15:00, 16:00)
      const rescheduled = await rescheduleBooking({
        id: mover.id,
        startTime: new Date("2026-12-05T15:00:00.000Z"),
        endTime: new Date("2026-12-05T16:00:00.000Z"),
      });

      expect(new Date(rescheduled.startTime).toISOString()).toBe(
        "2026-12-05T15:00:00.000Z",
      );
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 5. Deletion Tests
  // ─────────────────────────────────────────────────────────────
  describe("Booking Deletion", () => {
    test("delete booking: permanently removes the booking record", async () => {
      const booking = await createBooking({
        resourceId: primaryResourceId,
        title: "Delete Target",
        startTime: new Date("2026-12-06T10:00:00.000Z"),
        endTime: new Date("2026-12-06T11:00:00.000Z"),
      });

      const success = await deleteBooking(booking.id);
      expect(success).toBe(true);

      const dbCheck = await prisma.booking.findUnique({
        where: { id: booking.id },
      });
      expect(dbCheck).toBeNull();
    });

    test("deleted booking no longer appears: subsequent deletion or cancellation attempts throw BOOKING_NOT_FOUND", async () => {
      const booking = await createBooking({
        resourceId: primaryResourceId,
        title: "Ephemeral Booking",
        startTime: new Date("2026-12-06T12:00:00.000Z"),
        endTime: new Date("2026-12-06T13:00:00.000Z"),
      });

      await deleteBooking(booking.id);

      try {
        await deleteBooking(booking.id);
        expect.unreachable();
      } catch (err) {
        expect((err as GraphQLError).extensions?.code).toBe("BOOKING_NOT_FOUND");
      }

      try {
        await cancelBooking(booking.id);
        expect.unreachable();
      } catch (err) {
        expect((err as GraphQLError).extensions?.code).toBe("BOOKING_NOT_FOUND");
      }
    });
  });

  // ─────────────────────────────────────────────────────────────
  // 6. Availability Queries
  // ─────────────────────────────────────────────────────────────
  describe("Availability Queries", () => {
    const slotStart = new Date("2026-12-07T10:00:00.000Z");
    const slotEnd = new Date("2026-12-07T11:00:00.000Z");

    test("available slot: returns true for an unbooked window", async () => {
      const isAvailable = await checkAvailability({
        resourceId: primaryResourceId,
        startTime: slotStart,
        endTime: slotEnd,
      });
      expect(isAvailable).toBe(true);
    });

    test("unavailable slot: returns false for a window overlapping with a CONFIRMED booking", async () => {
      await createBooking({
        resourceId: primaryResourceId,
        title: "Confirmed Blocker",
        startTime: slotStart,
        endTime: slotEnd,
      });

      const isAvailable = await checkAvailability({
        resourceId: primaryResourceId,
        startTime: new Date("2026-12-07T10:30:00.000Z"),
        endTime: new Date("2026-12-07T11:30:00.000Z"),
      });
      expect(isAvailable).toBe(false);
    });

    test("cancelled slot available: returns true for a window occupied only by a CANCELLED booking", async () => {
      const cancelStart = new Date("2026-12-07T14:00:00.000Z");
      const cancelEnd = new Date("2026-12-07T15:00:00.000Z");

      const booking = await createBooking({
        resourceId: primaryResourceId,
        title: "Will Be Cancelled For Availability Test",
        startTime: cancelStart,
        endTime: cancelEnd,
      });

      await cancelBooking(booking.id);

      const isAvailable = await checkAvailability({
        resourceId: primaryResourceId,
        startTime: cancelStart,
        endTime: cancelEnd,
      });
      expect(isAvailable).toBe(true);
    });
  });
});
