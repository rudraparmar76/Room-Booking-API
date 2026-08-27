import { prisma } from "../src/lib/prisma";

async function testConnection() {
  console.log("Testing connection to Supabase PostgreSQL database...\n");
  try {
    // Attempt to connect and execute a simple raw SQL query
    await prisma.$connect();
    const result = await prisma.$queryRaw<Array<{ current_time: Date; database_name: string }>>`
      SELECT NOW() as current_time, current_database() as database_name;
    `;
    console.log("✅ Successfully connected to Supabase PostgreSQL database!");
    console.log("Database info:", result);
  } catch (error: unknown) {
    console.error("❌ Database connection failed.");
    if (error instanceof Error) {
      console.error("Error Message:", error.message);
    } else {
      console.error(error);
    }
  } finally {
    await prisma.$disconnect();
  }
}

testConnection();
