import { prisma } from "../lib/prisma";
import {
  resourceNotFoundError,
  invalidCapacityError,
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
// Queries
// ──────────────────────────────────────────────

/** Return every resource (ordered by creation date, newest first). */
export async function getAllResources() {
  return prisma.resource.findMany({
    orderBy: { createdAt: "desc" },
  });
}

/** Return a single resource by UUID, or throw a GraphQL-friendly error. */
export async function getResourceById(id: string) {
  assertValidUuid(id);

  const resource = await prisma.resource.findUnique({ where: { id } });

  if (!resource) {
    throw resourceNotFoundError(id);
  }

  return resource;
}

// ──────────────────────────────────────────────
// Mutations
// ──────────────────────────────────────────────

interface CreateResourceInput {
  name: string;
  capacity: number;
}

/** Validate inputs, then insert a new resource row. */
export async function createResource(input: CreateResourceInput) {
  const trimmedName = input.name.trim();

  if (trimmedName.length === 0) {
    throw invalidInputError("Resource name cannot be empty.");
  }

  if (!Number.isInteger(input.capacity) || input.capacity < 1) {
    throw invalidCapacityError("Capacity must be a positive integer.");
  }

  return prisma.resource.create({
    data: {
      name: trimmedName,
      capacity: input.capacity,
    },
  });
}
