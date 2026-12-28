import net from "node:net";
import tls from "node:tls";

const DEFAULT_TIMEOUT_MS = 2_000;

function respCommand(args: readonly string[]): string {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    out += `$${Buffer.byteLength(arg, "utf8")}\r\n${arg}\r\n`;
  }
  return out;
}

/**
 * Lightweight Redis PING probe over a TCP or TLS socket so the containerized
 * API can verify its Redis dependency without pulling a full Redis client
 * into Vercel serverless builds. Supports `redis://`, `rediss://`, AUTH
 * username/password, and a numeric database index in the URL path.
 */
export async function pingRedisUrl(
  redisUrl: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(redisUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
    return false;
  }
  const host = parsed.hostname;
  const port = parsed.port ? Number(parsed.port) : 6379;
  if (!host || !Number.isInteger(port) || port < 1 || port > 65_535) {
    return false;
  }

  let username: string | undefined;
  let password: string | undefined;
  try {
    username = parsed.username
      ? decodeURIComponent(parsed.username)
      : undefined;
    password = parsed.password
      ? decodeURIComponent(parsed.password)
      : undefined;
  } catch {
    return false;
  }
  const databasePath = parsed.pathname.replace(/^\/+/, "");
  if (databasePath && !/^\d+$/.test(databasePath)) {
    return false;
  }

  const commands: string[] = [];
  if (password !== undefined) {
    commands.push(
      respCommand(
        username !== undefined
          ? ["AUTH", username, password]
          : ["AUTH", password],
      ),
    );
  }
  if (databasePath && databasePath !== "0") {
    commands.push(respCommand(["SELECT", databasePath]));
  }
  commands.push(respCommand(["PING"]));

  return await new Promise<boolean>((resolve) => {
    let settled = false;
    let buffer = "";
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };

    const socket: net.Socket =
      parsed.protocol === "rediss:"
        ? tls.connect({ host, port, servername: host })
        : net.createConnection({ host, port });
    socket.setTimeout(timeoutMs);
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
    const onReady = () => {
      socket.write(commands.join(""));
    };
    if (parsed.protocol === "rediss:") {
      socket.once("secureConnect", onReady);
    } else {
      socket.once("connect", onReady);
    }
    const expectedReplies = commands.length;
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const segments = buffer.split("\r\n");
      if (segments.at(-1) !== "") {
        return;
      }
      const lines = segments.slice(0, -1).filter(Boolean);
      if (lines.some((line) => line.startsWith("-"))) {
        finish(false);
        return;
      }
      if (lines.length >= expectedReplies) {
        finish(lines.at(-1) === "+PONG");
      }
    });
  });
}
