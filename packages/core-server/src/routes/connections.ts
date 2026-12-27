import type { FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import type { ConnectionService, UseConnectionInput } from "../services/connection-service.js";
import { ErrorCodes, errorResponse } from "../errors.js";

/** The connection in use (Settings → Connections and setup). The connections
 *  themselves are the keys of /v1/anthropic-keys. */
export const connectionRoutes = fp(
  async (server: FastifyInstance, opts: { connectionService: ConnectionService }) => {
    server.get("/v1/connections", {
      schema: { summary: "The connection your default agent uses, and the models last used with each", tags: ["Profiles"] },
    }, async (request) => opts.connectionService.state(request.user!.id));

    server.put<{ Body: UseConnectionInput }>("/v1/connections/in-use", {
      schema: {
        summary: "Choose the connection and models of your default agent",
        tags: ["Profiles"],
        body: {
          type: "object",
          required: ["key_id"],
          properties: { key_id: { type: "string" }, model: { type: "string", maxLength: 300 }, small_model: { type: "string", nullable: true, maxLength: 300 } },
        },
      },
    }, async (request, reply) => {
      const state = await opts.connectionService.use(request.user!.id, request.user!.role, request.body);
      if (!state) return reply.code(404).send(errorResponse(ErrorCodes.NOT_FOUND, "Connection not found"));
      return state;
    });
  },
  { name: "connection-routes" },
);
