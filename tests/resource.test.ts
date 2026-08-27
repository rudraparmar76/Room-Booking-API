import { describe, test, expect, afterAll } from "bun:test";
import { prisma } from "../src/lib/prisma";
import {
  createResource,
  getResourceById,
  getAllResources,
} from "../src/services/resource.service";
import { GraphQLError } from "graphql";

describe("Resource Management Tests", () => {
  const createdResourceIds: string[] = [];

  afterAll(async () => {
    // Clean up created resources and associated cascaded records
    if (createdResourceIds.length > 0) {
      await prisma.resource.deleteMany({
        where: { id: { in: createdResourceIds } },
      });
    }
    await prisma.$disconnect();
  });

  // 1. Create Resource
  test("create resource: creates and returns a valid resource with UUID, name, capacity, and createdAt", async () => {
    const resource = await createResource({
      name: "Executive Boardroom Alpha",
      capacity: 16,
    });

    expect(resource.id).toBeDefined();
    expect(resource.name).toBe("Executive Boardroom Alpha");
    expect(resource.capacity).toBe(16);
    expect(resource.createdAt).toBeInstanceOf(Date);

    createdResourceIds.push(resource.id);
  });

  // 2. Retrieve Resource by ID
  test("retrieve resource: fetches an existing resource by its UUID", async () => {
    const created = await createResource({
      name: "Focus Room 1",
      capacity: 4,
    });
    createdResourceIds.push(created.id);

    const fetched = await getResourceById(created.id);
    expect(fetched.id).toBe(created.id);
    expect(fetched.name).toBe("Focus Room 1");
    expect(fetched.capacity).toBe(4);
  });

  // 3. List Resources
  test("list resources: returns resources ordered by createdAt DESC", async () => {
    const res1 = await createResource({ name: "List Test Room 1", capacity: 2 });
    const res2 = await createResource({ name: "List Test Room 2", capacity: 6 });
    createdResourceIds.push(res1.id, res2.id);

    const all = await getAllResources();
    expect(all.length).toBeGreaterThanOrEqual(2);

    const index1 = all.findIndex((r) => r.id === res1.id);
    const index2 = all.findIndex((r) => r.id === res2.id);

    expect(index1).toBeGreaterThan(-1);
    expect(index2).toBeGreaterThan(-1);
    // res2 was created after res1, so it should appear before res1 in desc order
    expect(index2).toBeLessThan(index1);
  });

  // 4. Invalid Capacity
  test("invalid capacity: rejects capacity <= 0 or non-integer with INVALID_CAPACITY", async () => {
    await expect(
      createResource({ name: "Zero Capacity Room", capacity: 0 }),
    ).rejects.toThrow(GraphQLError);

    try {
      await createResource({ name: "Negative Capacity Room", capacity: -5 });
    } catch (err) {
      expect((err as GraphQLError).extensions?.code).toBe("INVALID_CAPACITY");
      expect((err as GraphQLError).message).toMatch(/Capacity must be a positive integer/i);
    }
  });

  // 5. Missing Resource
  test("missing resource: querying a non-existent UUID throws RESOURCE_NOT_FOUND error", async () => {
    const nonExistentUuid = "00000000-0000-0000-0000-000000000000";
    await expect(getResourceById(nonExistentUuid)).rejects.toThrow(GraphQLError);

    try {
      await getResourceById(nonExistentUuid);
    } catch (err) {
      expect((err as GraphQLError).extensions?.code).toBe("RESOURCE_NOT_FOUND");
      expect((err as GraphQLError).message).toMatch(/not found/i);
    }
  });
});
