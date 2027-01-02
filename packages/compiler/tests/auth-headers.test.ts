import { describe, expect, it } from "vitest";

import { compileOpenApi, type CompileOptions } from "../src/index.js";

function doc(
  paths: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  return {
    openapi: "3.1.0",
    info: { title: "Auth Headers API", version: "1.0.0" },
    paths,
    ...extra,
  };
}

function compile(document: unknown, options?: CompileOptions) {
  return compileOpenApi(JSON.stringify(document), options);
}

function toolWithId(result: ReturnType<typeof compile>, operationId: string) {
  const tool = result.tools.find(
    (candidate) => candidate.operationId === operationId,
  );
  if (!tool) throw new Error(`expected tool for ${operationId}`);
  return tool;
}

describe("credential header normalization", () => {
  it("maps optional auth headers to existing schemes, strips them from inputs, and keeps ordinary headers", () => {
    const result = compile(
      doc(
        {
          "/items": {
            get: {
              operationId: "listItems",
              parameters: [
                {
                  name: "Authorization",
                  in: "header",
                  schema: { type: "string" },
                },
                { name: "X-API-Key", in: "header", schema: { type: "string" } },
                {
                  name: "Idempotency-Key",
                  in: "header",
                  schema: { type: "string" },
                },
                {
                  name: "Anthropic-Version",
                  in: "header",
                  schema: { type: "string" },
                },
              ],
              responses: { "200": { description: "ok" } },
            },
          },
        },
        {
          components: {
            securitySchemes: {
              BearerAuth: { type: "http", scheme: "bearer" },
              ApiKeyAuth: { type: "apiKey", in: "header", name: "X-API-Key" },
            },
          },
        },
      ),
    );

    expect(result.ok).toBe(true);
    const tool = toolWithId(result, "listItems");
    expect(Object.keys(tool.inputSchema.properties ?? {})).toEqual([
      "Anthropic-Version",
      "Idempotency-Key",
    ]);
    expect(tool.parameters.map((parameter) => parameter.name)).toEqual([
      "Anthropic-Version",
      "Idempotency-Key",
    ]);
    expect(
      tool.authentication.alternatives.map((alternative) =>
        alternative.schemes.map((scheme) => scheme.name),
      ),
    ).toEqual([["ApiKeyAuth"], ["BearerAuth"], []]);
    expect(tool.authentication.allowsAnonymous).toBe(true);
    expect(
      result.diagnostics.filter(
        (diagnostic) =>
          diagnostic.severity === "warning" &&
          diagnostic.code === "PARAMETER_UNSUPPORTED",
      ),
    ).toHaveLength(2);
  });

  it("synthesizes schemes for undeclared credential headers and preserves required vs optional semantics", () => {
    const result = compile(
      doc({
        "/secure": {
          get: {
            operationId: "getSecure",
            parameters: [
              {
                name: "X-API-Key",
                in: "header",
                required: true,
                schema: { type: "string" },
              },
              {
                name: "Authorization",
                in: "header",
                required: true,
                schema: { type: "string" },
              },
              {
                name: "X-Goog-Api-Key",
                in: "header",
                schema: { type: "string" },
              },
            ],
            responses: { "200": { description: "ok" } },
          },
        },
        "/optional": {
          get: {
            operationId: "getOptional",
            parameters: [
              { name: "X-Admin-Key", in: "header", schema: { type: "string" } },
            ],
            responses: { "200": { description: "ok" } },
          },
        },
      }),
    );

    expect(result.ok).toBe(true);
    const secure = toolWithId(result, "getSecure");
    expect(Object.keys(secure.inputSchema.properties ?? {})).toEqual([]);
    expect(result.securitySchemes["X-API-Key"]).toMatchObject({
      type: "apiKey",
      parameterName: "X-API-Key",
      parameterLocation: "header",
    });
    expect(result.securitySchemes.Authorization).toMatchObject({
      type: "http",
      scheme: "bearer",
    });
    expect(result.securitySchemes["X-Goog-Api-Key"]).toMatchObject({
      type: "apiKey",
      parameterName: "X-Goog-Api-Key",
      parameterLocation: "header",
    });
    expect(secure.security).toEqual([{ Authorization: [], "X-API-Key": [] }]);
    expect(secure.authentication.allowsAnonymous).toBe(false);

    const optional = toolWithId(result, "getOptional");
    expect(result.securitySchemes["X-Admin-Key"]).toMatchObject({
      type: "apiKey",
      parameterName: "X-Admin-Key",
      parameterLocation: "header",
    });
    expect(optional.authentication).toMatchObject({ allowsAnonymous: true });
    expect(optional.authentication.alternatives).toHaveLength(2);
  });

  it("leaves explicit operation security unchanged while stripping matching headers", () => {
    const result = compile(
      doc(
        {
          "/explicit": {
            get: {
              operationId: "getExplicit",
              security: [{ BearerAuth: [] }],
              parameters: [
                {
                  name: "Authorization",
                  in: "header",
                  schema: { type: "string" },
                },
              ],
              responses: { "200": { description: "ok" } },
            },
          },
          "/anonymous": {
            get: {
              operationId: "getAnonymous",
              security: [],
              parameters: [
                {
                  name: "Authorization",
                  in: "header",
                  schema: { type: "string" },
                },
              ],
              responses: { "200": { description: "ok" } },
            },
          },
        },
        {
          components: {
            securitySchemes: { BearerAuth: { type: "http", scheme: "bearer" } },
          },
        },
      ),
    );

    expect(result.ok).toBe(true);
    expect(result.tools).toHaveLength(2);
    expect(toolWithId(result, "getExplicit").security).toEqual([
      { BearerAuth: [] },
    ]);
    expect(toolWithId(result, "getAnonymous").security).toEqual([]);
    expect(
      Object.keys(
        toolWithId(result, "getAnonymous").inputSchema.properties ?? {},
      ),
    ).toEqual([]);
  });

  it("supports strip and reject policies and keeps transport headers hard errors", () => {
    const document = doc(
      {
        "/auth": {
          get: {
            operationId: "getAuth",
            parameters: [
              {
                name: "Authorization",
                in: "header",
                required: true,
                schema: { type: "string" },
              },
            ],
            responses: { "200": { description: "ok" } },
          },
        },
      },
      {
        components: {
          securitySchemes: { BearerAuth: { type: "http", scheme: "bearer" } },
        },
      },
    );

    const stripped = compile(document, { authHeaderPolicy: "strip" });
    expect(stripped.ok).toBe(true);
    const strippedTool = toolWithId(stripped, "getAuth");
    expect(strippedTool.security).toEqual([]);
    expect(strippedTool.authentication.alternatives).toEqual([]);
    expect(
      stripped.diagnostics.some(
        (diagnostic) =>
          diagnostic.severity === "warning" &&
          diagnostic.message.includes("authHeaderPolicy: strip"),
      ),
    ).toBe(true);

    const rejected = compile(document, { authHeaderPolicy: "reject" });
    expect(rejected.ok).toBe(false);
    expect(rejected.tools).toHaveLength(0);
    expect(
      rejected.diagnostics.some(
        (diagnostic) =>
          diagnostic.severity === "error" &&
          diagnostic.code === "PARAMETER_UNSUPPORTED",
      ),
    ).toBe(true);

    const transport = compile(
      doc({
        "/bad": {
          get: {
            operationId: "getBad",
            parameters: [
              {
                name: "Content-Length",
                in: "header",
                schema: { type: "integer" },
              },
            ],
            responses: { "200": { description: "ok" } },
          },
        },
      }),
    );
    expect(transport.ok).toBe(false);
    expect(transport.tools).toHaveLength(0);
    expect(
      transport.diagnostics.some(
        (diagnostic) =>
          diagnostic.severity === "error" &&
          diagnostic.code === "PARAMETER_UNSUPPORTED",
      ),
    ).toBe(true);
  });

  it("applies mapping consistently in permissive mode and rejects invalid option values", () => {
    const result = compile(
      doc({
        "/auth": {
          get: {
            operationId: "getAuthPermissive",
            parameters: [
              {
                name: "Authorization",
                in: "header",
                required: true,
                schema: { type: "string" },
              },
            ],
            responses: { "200": { description: "ok" } },
          },
        },
      }),
      { strict: false },
    );
    expect(result.ok).toBe(true);
    expect(result.tools).toHaveLength(1);
    expect(result.tools[0]?.security).toEqual([{ Authorization: [] }]);
    expect(() => compile({}, { authHeaderPolicy: "invalid" as never })).toThrow(
      /authHeaderPolicy/,
    );
  });
});
