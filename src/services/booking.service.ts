import { GraphQLError } from "graphql";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import {
  AppError,
  resourceNotFoundError,
  bookingNotFoundError,
  invalidTimeRangeError,
  bookingConflictError,
  invalidInputError,
} from "../lib/errors";

// ──────────────────────────────────────────────
// UUID validation helper
// ──────────────────────────────────────────────

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertValidUuid(id: string): void {
  if (!UUID_REGEX.test(id)) {
    throw invalidInputError(`"${id}" is not a valid UUID.`);
  }
}

// ──────────────────────────────────────────────
// Error handling helper for database constraint violations
// ──────────────────────────────────────────────

/**
 * Catches database-level exclusion constraint violations (code 23P01 / P2002 / P2010)
 * and maps them to a clean GraphQL BOOKING_CONFLICT error.
 * Does not leak SQL internals, credentials, or raw query text to clients.
 */
function handleDatabaseConflictError(error: unknown, resourceName?: string): never {
  if (error instanceof GraphQLError) {
    throw error;
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (
      error.code === "P2002" ||
      error.message.includes("no_overlapping_confirmed_bookings") ||
      error.message.includes("exclusion constraint") ||
      error.message.includes("23P01")
    ) {
      throw bookingConflictError(
        `Booking conflict: ${resourceName ? `Resource "${resourceName}"` : "The resource"} is already booked for an overlapping time window.`,
        {
          constraint: "no_overlapping_confirmed_bookings",
        },
      );
    }
  }

  if (error instanceof Error) {
    if (
      error.message.includes("no_overlapping_confirmed_bookings") ||
      error.message.includes("exclusion constraint") ||
      error.message.includes("23P01")
    ) {
      throw bookingConflictError(
        `Booking conflict: ${resourceName ? `Resource "${resourceName}"` : "The resource"} is already booked for an overlapping time window.`,
        {
          constraint: "no_overlapping_confirmed_bookings",
        },
      );
    }
  }

  // Safe fallback for unexpected system errors without leaking database internals
  console.error("Unhandled Database Error:", error);
  throw new AppError(
    "An internal database error occurred while processing your request.",
    "INTERNAL_SERVER_ERROR",
  );
}

// ──────────────────────────────────────────────
// Cursor Pagination Helpers
// ──────────────────────────────────────────────

export interface DecodedCursor {
  startTime: Date;
  id: string;
}

export function encodeCursor(booking: { startTime: Date; id: string }): string {
  const payload = JSON.stringify({
    s: booking.startTime.toISOString(),
    i: booking.id,
  });
  return Buffer.from(payload, "utf8").toString("base64url");
}

export function decodeCursor(cursor: string): DecodedCursor {
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = JSON.parse(raw);
    if (!parsed.s || !parsed.i) {
      throw new Error("Missing cursor fields");
    }
    const startTime = new Date(parsed.s);
    if (isNaN(startTime.getTime())) {
      throw new Error("Invalid timestamp");
    }
    return {
      startTime,
      id: parsed.i,
    };
  } catch {
    throw invalidInputError(`Invalid cursor: "${cursor}".`);
  }
}

// ──────────────────────────────────────────────
// Service Types
// ──────────────────────────────────────────────

export interface IntervalInput {
  resourceId: string;
  startTime: Date | string;
  endTime: Date | string;
}

export interface CreateBookingInput extends IntervalInput {
  title: string;
}

export interface RescheduleBookingInput {
  id: string;
  startTime: Date | string;
  endTime: Date | string;
}

export interface GetBookingsInput {
  first?: number | null;
  after?: string | null;
  resourceId?: string | null;
  status?: "CONFIRMED" | "CANCELLED" | null;
}

// ──────────────────────────────────────────────
// Shared Validation & Query Helpers
// ──────────────────────────────────────────────

/**
 * Validates resourceId and [startTime, endTime) interval.
 * Returns the parsed Date objects and the validated Resource entity.
 */
async function validateBookingInterval(input: IntervalInput) {
  const { resourceId, startTime, endTime } = input;

  // 1. Validate UUID format
  assertValidUuid(resourceId);

  // 2. Validate resource existence
  const resource = await prisma.resource.findUnique({
    where: { id: resourceId },
  });

  if (!resource) {
    throw resourceNotFoundError(resourceId);
  }

  // 3. Parse and validate time range
  const parsedStart =
    startTime instanceof Date ? startTime : new Date(startTime);
  const parsedEnd = endTime instanceof Date ? endTime : new Date(endTime);

  if (isNaN(parsedStart.getTime()) || isNaN(parsedEnd.getTime())) {
    throw invalidInputError("Invalid date format for startTime or endTime.");
  }

  if (parsedStart >= parsedEnd) {
    throw invalidTimeRangeError("startTime must be strictly before endTime.");
  }

  return { resource, parsedStart, parsedEnd };
}

/**
 * Checks if any CONFIRMED booking overlaps with the half-open interval [startTime, endTime).
 * Formula: existing.startTime < requestedEndTime AND existing.endTime > requestedStartTime
 * Only CONFIRMED bookings block new bookings (CANCELLED bookings are ignored).
 */
export async function findConflictingBooking(
  resourceId: string,
  startTime: Date,
  endTime: Date,
  excludeBookingId?: string,
) {
  return prisma.booking.findFirst({
    where: {
      resourceId,
      status: "CONFIRMED",
      ...(excludeBookingId ? { id: { not: excludeBookingId } } : {}),
      startTime: {
        lt: endTime,
      },
      endTime: {
        gt: startTime,
      },
    },
  });
}

// ──────────────────────────────────────────────
// Query: Check Availability
// ──────────────────────────────────────────────

/**
 * Checks whether a given resource is available for the requested time range.
 * Returns true if available (no conflicting CONFIRMED booking), false otherwise.
 */
export async function checkAvailability(input: IntervalInput): Promise<boolean> {
  const { parsedStart, parsedEnd } = await validateBookingInterval(input);

  const conflicting = await findConflictingBooking(
    input.resourceId,
    parsedStart,
    parsedEnd,
  );

  return conflicting === null;
}

// ──────────────────────────────────────────────
// Query: Cursor-Based Paginated Bookings
// ──────────────────────────────────────────────

/**
 * Returns a paginated connection of bookings ordered by `startTime ASC, id ASC`.
 * Uses keyset pagination with a composite cursor [startTime, id] to guarantee
 * stable, deterministic pagination even when multiple bookings share the same startTime.
 */
export async function getBookings(input: GetBookingsInput) {
  const { first, after, resourceId, status } = input;

  const limit = first ?? 20;

  if (!Number.isInteger(limit) || limit < 1) {
    throw invalidInputError("Argument 'first' must be a positive integer.");
  }

  const where: Prisma.BookingWhereInput = {};

  if (resourceId) {
    assertValidUuid(resourceId);
    where.resourceId = resourceId;
  }

  if (status) {
    where.status = status;
  }

  if (after) {
    const { startTime: cursorStartTime, id: cursorId } = decodeCursor(after);
    where.OR = [
      {
        startTime: {
          gt: cursorStartTime,
        },
      },
      {
        startTime: cursorStartTime,
        id: {
          gt: cursorId,
        },
      },
    ];
  }

  // Fetch limit + 1 to detect if there is a next page
  const items = await prisma.booking.findMany({
    where,
    orderBy: [{ startTime: "asc" }, { id: "asc" }],
    take: limit + 1,
    include: {
      resource: true,
    },
  });

  const hasNextPage = items.length > limit;
  const nodes = hasNextPage ? items.slice(0, limit) : items;

  const edges = nodes.map((node) => ({
    cursor: encodeCursor(node),
    node,
  }));

  const endCursor = edges.length > 0 ? edges[edges.length - 1]!.cursor : null;

  return {
    edges,
    pageInfo: {
      hasNextPage,
      endCursor,
    },
  };
}

// ──────────────────────────────────────────────
// Mutation: Create Confirmed Booking (Concurrency-Safe)
// ──────────────────────────────────────────────

/**
 * Creates a CONFIRMED booking.
 * Combines fast-path application-level pre-check with guaranteed database-level
 * PostgreSQL EXCLUSION CONSTRAINT enforcement to eliminate race conditions.
 */
export async function createBooking(input: CreateBookingInput) {
  const { resourceId, title, startTime, endTime } = input;

  // 1. Validate title
  const trimmedTitle = title.trim();
  if (trimmedTitle.length === 0) {
    throw invalidInputError("Booking title cannot be empty.");
  }

  // 2. Validate resource and interval
  const { resource, parsedStart, parsedEnd } = await validateBookingInterval({
    resourceId,
    startTime,
    endTime,
  });

  // 3. Fast-path application-level overlap check
  const conflictingBooking = await findConflictingBooking(
    resourceId,
    parsedStart,
    parsedEnd,
  );

  if (conflictingBooking) {
    throw bookingConflictError(
      `Booking conflict: Resource "${resource.name}" is already booked from ${conflictingBooking.startTime.toISOString()} to ${conflictingBooking.endTime.toISOString()}.`,
      {
        conflictingBookingId: conflictingBooking.id,
      },
    );
  }

  // 4. Persist booking with database-level exclusion constraint safety
  try {
    return await prisma.booking.create({
      data: {
        resourceId,
        title: trimmedTitle,
        startTime: parsedStart,
        endTime: parsedEnd,
        status: "CONFIRMED",
      },
      include: {
        resource: true,
      },
    });
  } catch (error) {
    handleDatabaseConflictError(error, resource.name);
  }
}

// ──────────────────────────────────────────────
// Mutation: Reschedule Booking (Concurrency-Safe)
// ──────────────────────────────────────────────

/**
 * Reschedules a CONFIRMED booking to a new time window [startTime, endTime).
 * Concurrency-safe via PostgreSQL EXCLUSION CONSTRAINT.
 */
export async function rescheduleBooking(input: RescheduleBookingInput) {
  const { id, startTime, endTime } = input;

  // 1. Validate UUID format
  assertValidUuid(id);

  // 2. Find existing booking
  const existing = await prisma.booking.findUnique({
    where: { id },
    include: { resource: true },
  });

  if (!existing) {
    throw bookingNotFoundError(id);
  }

  // 3. Ensure booking is CONFIRMED
  if (existing.status !== "CONFIRMED") {
    throw invalidInputError(
      `Cannot reschedule a booking with status "${existing.status}". Only CONFIRMED bookings can be rescheduled.`,
    );
  }

  // 4. Parse and validate requested new time range
  const parsedStart =
    startTime instanceof Date ? startTime : new Date(startTime);
  const parsedEnd = endTime instanceof Date ? endTime : new Date(endTime);

  if (isNaN(parsedStart.getTime()) || isNaN(parsedEnd.getTime())) {
    throw invalidInputError("Invalid date format for startTime or endTime.");
  }

  if (parsedStart >= parsedEnd) {
    throw invalidTimeRangeError("startTime must be strictly before endTime.");
  }

  // 5. Check for conflicts EXCLUDING current booking ID (fast-path)
  const conflictingBooking = await findConflictingBooking(
    existing.resourceId,
    parsedStart,
    parsedEnd,
    id,
  );

  if (conflictingBooking) {
    throw bookingConflictError(
      `Booking conflict: Resource "${existing.resource.name}" is already booked from ${conflictingBooking.startTime.toISOString()} to ${conflictingBooking.endTime.toISOString()}.`,
      {
        conflictingBookingId: conflictingBooking.id,
      },
    );
  }

  // 6. Update booking with database-level exclusion constraint safety
  try {
    return await prisma.booking.update({
      where: { id },
      data: {
        startTime: parsedStart,
        endTime: parsedEnd,
      },
      include: {
        resource: true,
      },
    });
  } catch (error) {
    handleDatabaseConflictError(error, existing.resource.name);
  }
}

// ──────────────────────────────────────────────
// Mutation: Cancel Booking (Status Transition)
// ──────────────────────────────────────────────

/**
 * Changes a booking's status to CANCELLED and updates updatedAt.
 * Preserves the audit history of the booking while freeing up the slot.
 */
export async function cancelBooking(id: string) {
  assertValidUuid(id);

  const existing = await prisma.booking.findUnique({
    where: { id },
  });

  if (!existing) {
    throw bookingNotFoundError(id);
  }

  if (existing.status === "CANCELLED") {
    throw invalidInputError(`Booking with ID "${id}" is already cancelled.`);
  }

  return prisma.booking.update({
    where: { id },
    data: {
      status: "CANCELLED",
    },
    include: {
      resource: true,
    },
  });
}

// ──────────────────────────────────────────────
// Mutation: Delete Booking (Hard Delete)
// ──────────────────────────────────────────────

/**
 * Permanently removes the booking record from the database.
 */
export async function deleteBooking(id: string): Promise<boolean> {
  assertValidUuid(id);

  const existing = await prisma.booking.findUnique({
    where: { id },
  });

  if (!existing) {
    throw bookingNotFoundError(id);
  }

  await prisma.booking.delete({
    where: { id },
  });

  return true;
}
