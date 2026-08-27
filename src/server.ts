import { createSchema, createYoga } from "graphql-yoga";
import { GraphQLError } from "graphql";
import { resolvers } from "./graphql/resolvers";
import { AppError } from "./lib/errors";

const port = Number(Bun.env.PORT ?? 4000);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535.");
}

const typeDefs = await Bun.file(
  new URL("./graphql/schema.graphql", import.meta.url),
).text();

const yoga = createYoga({
  schema: createSchema({ typeDefs, resolvers }),
  graphqlEndpoint: "/graphql",
  graphiql: true,
  maskedErrors: {
    maskError(error: unknown) {
      // Pass through domain-level GraphQLError and AppError instances
      if (error instanceof AppError || error instanceof GraphQLError) {
        return error;
      }

      // Log raw unexpected errors internally
      console.error("[Internal Server Error]", error);

      // Mask sensitive internals, SQL queries, credentials, and stack traces from clients
      return new GraphQLError("An unexpected server error occurred.", {
        extensions: {
          code: "INTERNAL_SERVER_ERROR",
        },
      });
    },
  },
});

const server = Bun.serve({
  port,
  fetch: yoga.fetch,
});

console.log(`GraphQL API listening on http://localhost:${server.port}/graphql`);
