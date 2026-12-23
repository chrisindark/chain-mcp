import * as http from "node:http";
import * as https from "node:https";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { loadSpec } from "../src/spec-loader.js";

const TEST_KEY = Buffer.from(
  "LS0tLS1CRUdJTiBQUklWQVRFIEtFWS0tLS0tCk1JSUV2Z0lCQURBTkJna3Foa2lHOXcwQkFRRUZBQVNDQktnd2dnU2tBZ0VBQW9JQkFRQ2M5RHpXOS93NFFmWm0KZHUxS1JtYUtDa3o2VmltNW5YS01ya2NvSmMrQ2RDNGZkYnBxbEpTRGRDblVBSGtvcUorWWJIOGNxdEplUWk0KwpIUkxJMzA1RWV2Z2psSjh1bk5sMFB6NmZTSkFycjByL2ZpcHpBSG5KTEI2d3dKOXNCeVg5dHg2bnVTekFmSFVwCmVDQit2SGJ0SWE3K0FMbjI5QUJWVDFGL3puVEUwcmkvb09tbU5Vak5vSTh0eTNoeDN0NlcrU2xCTS9rd2p6TDYKdWtGNjRMdStuMkZvbmFscmhPV3NrdzhvTU1LL3JoL1lqdXhMZTBEMVJnZEszL3JUVm90OStDK25ySVphbEZYcAo1Tm5wcTlFN2Q0ZHkzVlR5c3l3V2pSWUJEQ0gzbzdBSG8xZHkvNkluNEhoQ25tOVNOVXBQNTVmNmdEZzh4dzBoCk90MmVuWHR2QWdNQkFBRUNnZ0VBT1JERUhoVEQ2MkJ3U2dqcmRabnJKajFnaDVSVVQxeGpqYXEvekdVUzhZZDAKVFpQc1YxdjJNMlZFNEFQY0NXQmx4bkdNTmN3VitKZHZZTDRKV21kMmVZZU1PTU9Nck5IeWJrV2dheUZpNmI4dQpNWDZaeUg1ZnlUajFYNlpwVUVtNUVtcEdCdzFZckJPVU5hT3JqT2pSQko2K2xUT0dhYmVGZDM4RFRzaXR3L0dYCnNqN0poRTVtWkJXNTBlRkpaQkc1UkJrTHpsaUFxT1Y5ZzEwek9TdTJkNExsenJUa2M5M3RFY0VvMkh2WmFNOEEKQnJ0WjE3YTIwM1VCVHJDUXNackhTNE1jb29UeXVQUGgrd2JvNm9tRWh1dHdQU0MvZmg4a2ZRckdqMXNkZHFrbQpLSVVaVmpoek1wWmo1bEhkcnBQRlVkeHc3UGpnNENGU2hlcGFqLzNZd1FLQmdRRFNqeC9WT1ppakpUSkVkeHZRCit5NDFCSUFZNVpiSzFNb2pURzJ5R243bUQ1bEFqTnlBVklXRlc0ZnNMVE5ZRnQwTGg4Y3pWaVg4UVdpeG8xUkEKMWNnMWpxYjMvU1lseXdTbzJ6a1VCWXFBckhjYUU4UGRvbWwrNzg2aGczbFF0dkgxQkhvMDhqVHcvckljdWZtTgpTTk5QaFI2dEhadUQxOGFiSnM1VDVSWUNWd0tCZ1FDKzA1RDdvenZMMWZDU0RrY3d5OG9XeTAyMEdRcjk5RGlDCkhQajlVcnBIeWl0VWlpamVERVYxTktnQ1dGTEpkRmNidTBjdDNBUFkyeG90c1Byb21EbzVnUVM0a3BJdWo1T0QKSURId3c2aDY0a2x6UUwrdmMxNnB0aDJFN1VvamNiTkUwR3Brc1AxNUM5cjF3eDBWUWZiNVVEN0VWNmNQSldzcQpid0U1bzBPUXFRS0JnUURMakhidWp4WmlxT08yVWhxKzVRTmZWM0ZxSUJDdEZoWXZGNFI0QjZzalJuTVZkdGIyCjdENkRrOStMVG9yekhtOGo1V2VKMWo4MFpCc01sdU10SmoyOG9LSUMzR09UWjNhaXNnSzB1MEtRYjZsWHVVSEEKc1hBZ3VUemM0SmRYa3ZQR3RFUmJpTVhyTDUwSnJqTjBCTEhhanNyLytiNU1MejBjNGQvV05JRVpVd0tCZ0NwYwpKSTczaVVxU1R6amMyb2pHZERIakozaVhKbzJCTFJvVS9HQ2ZnS0ozQ205VnpBU2VqTHliMTcvTmczTWMxRWxmCnBVbFUwYlhOelYzZkw1TjZWMUowaFd2RGZaZkFYMnA0TngzUEVSTldNQi9aZTdPaTFKeXZ4SlhCWnZlL1FhQkEKODUwdWZOWGwvOUVXWXRwWkxrM2h0azAzZCtvdzBEMDNMdnB3ZDRzaEFvR0JBS3pNQlVaUFlxd2lUUFZBRElxcQpEd3VkSE91dGJoZUZ1NEM0SmhDUUNDMjR5MmEyN0tmN0liN3BBTDZlMU9UdU40ZDlJeFJNd0lmMVhyOWp1emVrCno2cWVkT2pIaFVBajJGSmVZbHZVdk1UdHNCSzlqc0t0RURHeEQ4ZGtYL25PSWN2U0ZnWUsyTHE3bURXWXdkVEIKYXAwRU4wZGRLcy9MOHQ4ZkI4VTE0QWhpCi0tLS0tRU5EIFBSSVZBVEUgS0VZLS0tLS0=",
  "base64",
).toString("utf8");

const TEST_CERT = Buffer.from(
  "LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCk1JSUM2RENDQWRDZ0F3SUJBZ0lVY0Iwejh1UEJlbDdTS0lIOGdFTHpNUTBEeDhZd0RRWUpLb1pJaHZjTkFRRUwKQlFBd0ZERVNNQkFHQTFVRUF3d0piRzlqWVd4b2IzTjBNQjRYRFRJMk1UQXlOekV4TVRneU5sb1hEVE0yTVRBeQpOREV4TVRneU5sb3dGREVTTUJBR0ExVUVBd3dKYkc5allXeG9iM04wTUlJQklqQU5CZ2txaGtpRzl3MEJBUUVGCkFBT0NBUThBTUlJQkNnS0NBUUVBblBRODF2ZjhPRUgyWm5idFNrWm1pZ3BNK2xZcHVaMXlqSzVIS0NYUGduUXUKSDNXNmFwU1VnM1FwMUFCNUtLaWZtR3gvSEtyU1hrSXVQaDBTeU45T1JIcjRJNVNmTHB6WmREOCtuMGlRSzY5SwovMzRxY3dCNXlTd2VzTUNmYkFjbC9iY2VwN2tzd0h4MUtYZ2dmcngyN1NHdS9nQzU5dlFBVlU5UmY4NTB4Tks0CnY2RHBwalZJemFDUExjdDRjZDdlbHZrcFFUUDVNSTh5K3JwQmV1Qzd2cDloYUoycGE0VGxySk1QS0REQ3Y2NGYKMkk3c1MzdEE5VVlIU3QvNjAxYUxmZmd2cDZ5R1dwUlY2ZVRaNmF2Uk8zZUhjdDFVOHJNc0ZvMFdBUXdoOTZPdwpCNk5YY3YraUorQjRRcDV2VWpWS1QrZVgrb0E0UE1jTklUcmRucDE3YndJREFRQUJvekl3TURBZEJnTlZIUTRFCkZnUVVHS3A3bnY4czFsLytjcDlmeGhQV3RvVG1WTnd3RHdZRFZSMFRBUUgvQkFVd0F3RUIvekFOQmdrcWhraUcKOXcwQkFRc0ZBQU9DQVFFQVVkWERZT3ZEaWNmck5KWHFYMFoyai9SN25sb0c0OGtIMXI3ZDZTb1hwZFh2R0w2dAo5cUlFam53K1J4Y2pneTloVnRMdXhUS2tUeW9hRlVpK3dvYzN2NHBuUnl6cmtSeEMrd1pCUDVRY3JwaE5lcXFsCi9MSDdyVkd1cUk1Q3RXVm9zTFhlUFg5SXE1Z3A0UnoxTER0REFMbDV6SGZpMlJXYktBWC9PK2w1Mks0K2VRT0wKKzdJUzVLaWo1RHY4aC8yRnc4bGZjUTJubVBaakduOTNSVm1yYkhJU0NXN0RzVm5OS0tpd0NjYlFTN0wzNVhlVgordlV4dU1KQzRGMnlnQ1IrZDdYWnUzUjlKVkpEWTZSUDBhak5XSVBuRUN2V2drWHh5WmEwR3NXOXN2Tm9RU3FnCkRGM2RhRXhtbm8yZ0puTnNWWnd0OWt4bjdOTE80U0phZXJvRXBBPT0KLS0tLS1FTkQgQ0VSVElGSUNBVEUtLS0tLQ==",
  "base64",
).toString("utf8");

const SAMPLE_SPEC = `
openapi: "3.1.0"
info:
  title: Pet Catalog API
  version: "1.0.0"
servers:
  - url: https://api.petstore.test/v1
paths:
  /pets:
    get:
      operationId: listPets
      summary: List all pets
      responses:
        "200":
          description: A list of pets
          content:
            application/json:
              schema:
                type: array
                items:
                  type: object
                  properties:
                    id:
                      type: string
`;

describe("spec-loader (RM-07)", () => {
  let tempDir: string;
  let specPath: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "chainmcp-spec-loader-test-"));
    specPath = join(tempDir, "openapi.yaml");
    await writeFile(specPath, SAMPLE_SPEC, "utf8");
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("file path loads and reports sourceKind: 'file'", async () => {
    const loaded = await loadSpec({ source: specPath });
    expect(loaded.sourceKind).toBe("file");
    expect(loaded.resolvedSource).toBe(specPath);
    expect(loaded.bytes).toBeGreaterThan(0);
    expect(loaded.content).toContain("Pet Catalog API");
  });

  it("https URL to a local test server loads", async () => {
    const server = https.createServer(
      { key: TEST_KEY, cert: TEST_CERT },
      (req, res) => {
        void req;
        res.writeHead(200, { "content-type": "application/yaml" });
        res.end(SAMPLE_SPEC);
      },
    );

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;

    try {
      const loaded = await loadSpec({
        source: `https://127.0.0.1:${port}/spec.yaml`,
        rejectUnauthorized: false,
      });

      expect(loaded.sourceKind).toBe("url");
      expect(loaded.resolvedSource).toBe(`https://127.0.0.1:${port}/spec.yaml`);
      expect(loaded.bytes).toBeGreaterThan(0);
      expect(loaded.content).toContain("Pet Catalog API");
      expect(loaded.contentType).toBe("application/yaml");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("http URL to loopback without opt-in is rejected with a clear error", async () => {
    const server = http.createServer((req, res) => {
      void req;
      res.writeHead(200, { "content-type": "application/yaml" });
      res.end(SAMPLE_SPEC);
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;

    try {
      await expect(
        loadSpec({ source: `http://127.0.0.1:${port}/spec.yaml` }),
      ).rejects.toThrow(/Plain HTTP is disabled/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("http URL to loopback with opt-in loads", async () => {
    const server = http.createServer((req, res) => {
      void req;
      res.writeHead(200, { "content-type": "application/yaml" });
      res.end(SAMPLE_SPEC);
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;

    try {
      const loaded = await loadSpec({
        source: `http://127.0.0.1:${port}/spec.yaml`,
        allowHttp: true,
      });

      expect(loaded.sourceKind).toBe("url");
      expect(loaded.resolvedSource).toBe(`http://127.0.0.1:${port}/spec.yaml`);
      expect(loaded.bytes).toBeGreaterThan(0);
      expect(loaded.content).toContain("Pet Catalog API");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("public URL resolving to 127.0.0.1 is blocked (SSRF guard)", async () => {
    await expect(
      loadSpec({
        source: "https://api.example.com/openapi.yaml",
        resolver: async () => ["127.0.0.1"],
      }),
    ).rejects.toThrow(/Security error.*loopback address.*SSRF protection/);
  });

  it("URL resolving to 169.254.169.254 is blocked (SSRF guard)", async () => {
    await expect(
      loadSpec({
        source: "https://metadata.example.com/spec.yaml",
        resolver: async () => ["169.254.169.254"],
      }),
    ).rejects.toThrow(/Security error.*metadata address.*SSRF protection/);
  });

  it("response larger than cap is aborted and error names the cap", async () => {
    const server = http.createServer((req, res) => {
      void req;
      res.writeHead(200, { "content-type": "application/yaml" });
      res.write("a".repeat(200));
      res.end();
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;

    try {
      await expect(
        loadSpec({
          source: `http://127.0.0.1:${port}/spec.yaml`,
          allowHttp: true,
          maxBytes: 100,
        }),
      ).rejects.toThrow(/limit of 100 bytes/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("redirect chain of 4 is rejected at maxRedirects", async () => {
    let redirectStep = 0;
    const server = http.createServer((req, res) => {
      redirectStep++;
      if (req.url === "/final") {
        res.writeHead(200, { "content-type": "application/yaml" });
        res.end(SAMPLE_SPEC);
      } else {
        res.writeHead(302, { location: `/hop-${redirectStep}` });
        res.end();
      }
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;

    try {
      await expect(
        loadSpec({
          source: `http://127.0.0.1:${port}/start`,
          allowHttp: true,
          maxRedirects: 3,
        }),
      ).rejects.toThrow(/Exceeded maximum redirect limit of 3/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("HTTPS to HTTP redirect is rejected", async () => {
    const httpServer = http.createServer((req, res) => {
      void req;
      res.writeHead(200, { "content-type": "application/yaml" });
      res.end(SAMPLE_SPEC);
    });
    await new Promise<void>((resolve) =>
      httpServer.listen(0, "127.0.0.1", resolve),
    );
    const httpPort = (httpServer.address() as { port: number }).port;

    const httpsServer = https.createServer(
      { key: TEST_KEY, cert: TEST_CERT },
      (req, res) => {
        void req;
        res.writeHead(302, {
          location: `http://127.0.0.1:${httpPort}/spec.yaml`,
        });
        res.end();
      },
    );
    await new Promise<void>((resolve) =>
      httpsServer.listen(0, "127.0.0.1", resolve),
    );
    const httpsPort = (httpsServer.address() as { port: number }).port;

    try {
      await expect(
        loadSpec({
          source: `https://127.0.0.1:${httpsPort}/start`,
          allowHttp: true,
          rejectUnauthorized: false,
        }),
      ).rejects.toThrow(
        /Insecure redirect: HTTPS to HTTP downgrade is not permitted/,
      );
    } finally {
      await Promise.all([
        new Promise<void>((resolve) => httpServer.close(() => resolve())),
        new Promise<void>((resolve) => httpsServer.close(() => resolve())),
      ]);
    }
  });

  it("text/html response is rejected", async () => {
    const server = http.createServer((req, res) => {
      void req;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<html><body>Not an OpenAPI spec</body></html>");
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;

    try {
      await expect(
        loadSpec({
          source: `http://127.0.0.1:${port}/spec.html`,
          allowHttp: true,
        }),
      ).rejects.toThrow(/Unsupported content type 'text\/html'/);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("timeout is aborted within bounds", async () => {
    const server = http.createServer(() => {
      // Deliberately do not respond to trigger timeout
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;

    try {
      const start = Date.now();
      await expect(
        loadSpec({
          source: `http://127.0.0.1:${port}/spec.yaml`,
          allowHttp: true,
          timeoutMs: 80,
        }),
      ).rejects.toThrow(/Request timed out after 80ms/);
      const elapsed = Date.now() - start;
      expect(elapsed).toBeLessThan(1000);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("caller abort after the request starts rejects the load", async () => {
    const server = http.createServer(() => {
      // Deliberately never respond so the caller signal is what settles it.
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as { port: number }).port;
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 20);

    try {
      await expect(
        loadSpec({
          source: `http://127.0.0.1:${port}/spec.yaml`,
          allowHttp: true,
          timeoutMs: 5_000,
          signal: controller.signal,
        }),
      ).rejects.toThrow(/Request was aborted/);
    } finally {
      clearTimeout(abortTimer);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
