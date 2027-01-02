import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { pingRedisUrl } from "../src/readiness.js";

type ReplyFn = (args: string[], socket: net.Socket) => string | undefined;

interface ServerEntry {
  server: net.Server;
  sockets: Set<net.Socket>;
}

interface FakeRedisServer {
  port: number;
  received: string[];
  close: () => Promise<void>;
}

const activeServers: ServerEntry[] = [];

function parseCommands(buffer: string): {
  commands: string[][];
  rest: string;
} {
  const commands: string[][] = [];
  let index = 0;
  while (buffer[index] === "*") {
    const headerEnd = buffer.indexOf("\r\n", index);
    if (headerEnd === -1) break;
    const count = Number(buffer.slice(index + 1, headerEnd));
    const args: string[] = [];
    let cursor = headerEnd + 2;
    let complete = true;
    for (let i = 0; i < count; i += 1) {
      if (buffer[cursor] !== "$") {
        complete = false;
        break;
      }
      const lengthEnd = buffer.indexOf("\r\n", cursor);
      if (lengthEnd === -1) {
        complete = false;
        break;
      }
      const length = Number(buffer.slice(cursor + 1, lengthEnd));
      const start = lengthEnd + 2;
      if (!Number.isInteger(length) || buffer.length < start + length + 2) {
        complete = false;
        break;
      }
      args.push(buffer.slice(start, start + length));
      cursor = start + length + 2;
    }
    if (!complete) break;
    commands.push(args);
    index = cursor;
  }
  return { commands, rest: buffer.slice(index) };
}

function okOrPong(args: string[]): string {
  return args[0] === "PING" ? "+PONG\r\n" : "+OK\r\n";
}

async function stopServer(entry: ServerEntry): Promise<void> {
  for (const socket of entry.sockets) socket.destroy();
  entry.sockets.clear();
  if (!entry.server.listening) return;
  await new Promise<void>((resolve) => entry.server.close(() => resolve()));
}

async function startFakeRedis(
  reply: ReplyFn,
  closeAfterReply = false,
): Promise<FakeRedisServer> {
  const received: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let buffer = "";
    socket.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      received.push(text);
      buffer += text;
      const parsed = parseCommands(buffer);
      buffer = parsed.rest;
      for (const command of parsed.commands) {
        const response = reply(command, socket);
        if (response !== undefined && !socket.destroyed) {
          socket.write(response);
          if (closeAfterReply) socket.end();
        }
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("fake Redis server did not bind to a TCP port");
  }
  const entry: ServerEntry = { server, sockets };
  activeServers.push(entry);
  return {
    port: address.port,
    received,
    close: () => stopServer(entry),
  };
}

afterEach(async () => {
  for (const entry of activeServers.splice(0)) {
    await stopServer(entry);
  }
});

describe("pingRedisUrl", () => {
  it("sends a bare PING and resolves true on +PONG", async () => {
    const server = await startFakeRedis(okOrPong);
    const ok = await pingRedisUrl(`redis://127.0.0.1:${server.port}`);
    expect(ok).toBe(true);
    expect(server.received.length).toBeGreaterThan(0);
    expect(server.received.join("")).toBe("*1\r\n$4\r\nPING\r\n");
  });

  it("authenticates with a password before PING", async () => {
    const server = await startFakeRedis(okOrPong);
    const ok = await pingRedisUrl(`redis://:s3cr3t@127.0.0.1:${server.port}`);
    expect(ok).toBe(true);
    const commands = parseCommands(server.received.join("")).commands;
    expect(commands).toEqual([["AUTH", "s3cr3t"], ["PING"]]);
    expect(server.received.join("")).toBe(
      "*2\r\n$4\r\nAUTH\r\n$6\r\ns3cr3t\r\n*1\r\n$4\r\nPING\r\n",
    );
  });

  it("sends username/password AUTH and SELECT only for non-zero db", async () => {
    const server = await startFakeRedis(okOrPong);
    const ok = await pingRedisUrl(
      `redis://app:p%40ss@127.0.0.1:${server.port}/3`,
    );
    expect(ok).toBe(true);
    const args = parseCommands(server.received.join("")).commands;
    expect(args).toEqual([["AUTH", "app", "p@ss"], ["SELECT", "3"], ["PING"]]);

    const zeroServer = await startFakeRedis(okOrPong);
    const zeroOk = await pingRedisUrl(`redis://127.0.0.1:${zeroServer.port}/0`);
    expect(zeroOk).toBe(true);
    const zeroArgs = parseCommands(zeroServer.received.join("")).commands;
    expect(zeroArgs).toEqual([["PING"]]);
  });

  it("resolves false when AUTH returns a Redis error reply", async () => {
    const server = await startFakeRedis((args) =>
      args[0] === "AUTH"
        ? "-WRONGPASS invalid username-password pair\r\n"
        : "+PONG\r\n",
    );
    const ok = await pingRedisUrl(`redis://:wrong@127.0.0.1:${server.port}`);
    expect(ok).toBe(false);
  });

  it("resolves false when PING returns a non-PONG reply", async () => {
    const server = await startFakeRedis(() => "+OK\r\n");
    const ok = await pingRedisUrl(`redis://127.0.0.1:${server.port}`);
    expect(ok).toBe(false);
  });

  it("resolves false when the server never replies", async () => {
    const server = await startFakeRedis(() => undefined);
    const started = Date.now();
    const ok = await pingRedisUrl(`redis://127.0.0.1:${server.port}`, 100);
    expect(ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(2_000);
  }, 5_000);

  it("resolves false when the connection is refused", async () => {
    const server = await startFakeRedis(() => undefined);
    const port = server.port;
    await server.close();
    const ok = await pingRedisUrl(`redis://127.0.0.1:${port}`, 1_000);
    expect(ok).toBe(false);
  });

  it("resolves false for invalid URLs and closed rediss ports", async () => {
    const invalidUrls = [
      "http://127.0.0.1:6379",
      "redis://127.0.0.1:99999",
      "redis://127.0.0.1:0",
      "redis://127.0.0.1/notadb",
      "not a url",
      "",
    ];
    for (const url of invalidUrls) {
      await expect(pingRedisUrl(url)).resolves.toBe(false);
    }
    const server = await startFakeRedis(() => undefined);
    const port = server.port;
    await server.close();
    await expect(
      pingRedisUrl(`rediss://127.0.0.1:${port}`, 1_000),
    ).resolves.toBe(false);
  });
});
