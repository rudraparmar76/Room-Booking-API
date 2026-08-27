import { GraphQLScalarType, Kind, GraphQLError } from "graphql";
import {
  getAllResources,
  getResourceById,
  createResource,
} from "../services/resource.service";
import {
  createBooking,
  checkAvailability,
  rescheduleBooking,
  cancelBooking,
  deleteBooking,
  getBookings,
  type CreateBookingInput,
  type IntervalInput,
  type RescheduleBookingInput,
  type GetBookingsInput,
} from "../services/booking.service";

const DateTimeScalar = new GraphQLScalarType({
  name: "DateTime",
  description: "DateTime ISO-8601 scalar type",
  serialize(value: unknown): string {
    if (value instanceof Date) {
      return value.toISOString();
    }
    if (typeof value === "string" || typeof value === "number") {
      const date = new Date(value);
      if (!isNaN(date.getTime())) {
        return date.toISOString();
      }
    }
    throw new GraphQLError(`Cannot serialize value to DateTime: ${value}`);
  },
  parseValue(value: unknown): Date {
    if (typeof value === "string" || typeof value === "number") {
      const date = new Date(value);
      if (!isNaN(date.getTime())) {
        return date;
      }
      throw new GraphQLError(`Invalid DateTime value: "${value}"`);
    }
    throw new GraphQLError(`Cannot parse value to DateTime: ${value}`);
  },
  parseLiteral(ast): Date {
    if (ast.kind === Kind.STRING) {
      const date = new Date(ast.value);
      if (!isNaN(date.getTime())) {
        return date;
      }
      throw new GraphQLError(`Invalid DateTime literal: "${ast.value}"`);
    }
    throw new GraphQLError(`Cannot parse AST kind "${ast.kind}" to DateTime.`);
  },
});

export const resolvers = {
  DateTime: DateTimeScalar,

  Query: {
    health: (): string => "Room Booking API is healthy.",

    resources: () => getAllResources(),

    resource: (_: unknown, args: { id: string }) => getResourceById(args.id),

    availability: (_: unknown, args: IntervalInput) =>
      checkAvailability(args),

    bookings: (_: unknown, args: GetBookingsInput) => getBookings(args),
  },

  Mutation: {
    createResource: (
      _: unknown,
      args: { name: string; capacity: number },
    ) => createResource(args),

    createBooking: (
      _: unknown,
      args: CreateBookingInput,
    ) => createBooking(args),

    rescheduleBooking: (
      _: unknown,
      args: RescheduleBookingInput,
    ) => rescheduleBooking(args),

    cancelBooking: (
      _: unknown,
      args: { id: string },
    ) => cancelBooking(args.id),

    deleteBooking: (
      _: unknown,
      args: { id: string },
    ) => deleteBooking(args.id),
  },

  Booking: {
    resource: (parent: {
      resourceId: string;
      resource?: {
        id: string;
        name: string;
        capacity: number;
        createdAt: Date;
      };
    }) => {
      if (parent.resource) {
        return parent.resource;
      }
      return getResourceById(parent.resourceId);
    },
  },
};
