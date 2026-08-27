import { GraphQLError } from "graphql";

export type ErrorCode =
  | "RESOURCE_NOT_FOUND"
  | "BOOKING_NOT_FOUND"
  | "INVALID_TIME_RANGE"
  | "BOOKING_CONFLICT"
  | "INVALID_CAPACITY"
  | "INVALID_INPUT"
  | "INTERNAL_SERVER_ERROR";

/**
 * Standard Application Error for GraphQL responses.
 * Attaches a machine-readable code in `extensions.code` without leaking
 * database credentials, internal SQL, or stack traces.
 */
export class AppError extends GraphQLError {
  constructor(
    message: string,
    code: ErrorCode,
    extensions?: Record<string, unknown>,
  ) {
    super(message, {
      extensions: {
        code,
        ...extensions,
      },
    });
    this.name = "AppError";
  }
}

export function resourceNotFoundError(resourceId: string): AppError {
  return new AppError(
    `Resource with ID "${resourceId}" not found.`,
    "RESOURCE_NOT_FOUND",
    { resourceId },
  );
}

export function bookingNotFoundError(bookingId: string): AppError {
  return new AppError(
    `Booking with ID "${bookingId}" not found.`,
    "BOOKING_NOT_FOUND",
    { bookingId },
  );
}

export function invalidTimeRangeError(
  message = "startTime must be strictly before endTime.",
): AppError {
  return new AppError(message, "INVALID_TIME_RANGE");
}

export function bookingConflictError(
  message = "Booking conflict: The resource is already booked for an overlapping time window.",
  details?: Record<string, unknown>,
): AppError {
  return new AppError(message, "BOOKING_CONFLICT", details);
}

export function invalidCapacityError(
  message = "Capacity must be a positive integer.",
): AppError {
  return new AppError(message, "INVALID_CAPACITY");
}

export function invalidInputError(message: string): AppError {
  return new AppError(message, "INVALID_INPUT");
}
