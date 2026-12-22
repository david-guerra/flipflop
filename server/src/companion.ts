import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { ZodError } from "zod";
import { CircuitSimulator, initSync } from "../../engine/pkg/engine.js";
import wasm from "../../engine/pkg/engine_bg.wasm";
import { COMPANION_HOST, COMPANION_PORT, COMPANION_URL, LEFT_OUT_PATH, WORKSPACE_HEADER, type WorkspaceInfo } from "./companion-protocol";
import { MAX_CIRCUIT_BYTES } from "../../format/checks";
import { openWorkspace, WorkspaceError } from "./circuit-workspace";

const PAGES_ORIGIN = "https://david-guerra.github.io";

function allowedOrigin(origin: string) {
  if (origin === PAGES_ORIGIN) return true;
  try {
    const url = new URL(origin);
    return url.origin === origin && (url.protocol === "http:" || url.protocol === "https:")
      && (url.hostname === "localhost" || url.hostname === COMPANION_HOST || url.hostname === "[::1]");
  } catch {
    return false;
  }
}

function reply(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(data));
}

async function json(request: IncomingMessage) {
  if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    throw new WorkspaceError(415, "Send the circuit as application/json.");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > MAX_CIRCUIT_BYTES) {
      request.resume();
      throw new WorkspaceError(413, "The circuit exceeds the companion’s size limit.");
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new WorkspaceError(400, "The request does not contain valid JSON.");
  }
}

export async function startCompanion(workspacePath: string) {
  const directory = await realpath(workspacePath);
  const folder = await stat(directory, { bigint: true });
  if (!folder.isDirectory()) throw new Error("Choose a directory for the circuit workspace.");
  const identity: WorkspaceInfo = {
    workspaceId: createHash("sha256").update(`${folder.dev}:${folder.ino}`).digest("hex"),
    placementCounts: true,
  };

  async function checkDirectory() {
    const current = await stat(directory, { bigint: true }).catch(() => undefined);
    if (current?.dev !== folder.dev || current.ino !== folder.ino) {
      throw new WorkspaceError(409, "The circuit workspace folder changed. Restart the companion and reconnect.");
    }
  }

  initSync({ module: wasm });
  const workspace = openWorkspace(directory, checkDirectory, {
    flat: (netlist) => new CircuitSimulator(JSON.stringify(netlist)).free(),
    resolved: (hierarchy) => CircuitSimulator.from_resolved(JSON.stringify(hierarchy)).free(),
    inspect: (hierarchy) => JSON.parse(CircuitSimulator.inspect_hierarchy(JSON.stringify(hierarchy))) as string[],
  });
  const code = randomBytes(24).toString("base64url");
  const bearer = Buffer.from(`Bearer ${code}`);

  function checkWorkspace(request: IncomingMessage) {
    const workspaceId = request.headers[WORKSPACE_HEADER.toLowerCase()];
    if (workspaceId === undefined) {
      if (request.headers.origin) throw new WorkspaceError(400, "Reload the editor to update it before saving.");
      return;
    }
    if (workspaceId !== identity.workspaceId) {
      throw new WorkspaceError(409, "This draft belongs to a different circuit workspace.");
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (request.headers.host !== `${COMPANION_HOST}:${COMPANION_PORT}`) {
      throw new WorkspaceError(403, "Use the companion’s loopback address.");
    }
    const { origin } = request.headers;
    response.setHeader("Vary", "Origin");
    if (origin) {
      if (!allowedOrigin(origin)) throw new WorkspaceError(403, "This origin cannot connect to the companion.");
      response.setHeader("Access-Control-Allow-Origin", origin);
    }
    if (request.method === "OPTIONS" && origin) {
      response.writeHead(204, {
        "Access-Control-Allow-Methods": "GET, POST, PUT",
        "Access-Control-Allow-Headers": `Authorization, Content-Type, ${WORKSPACE_HEADER}`,
      }).end();
      return;
    }

    const authorization = Buffer.from(request.headers.authorization ?? "");
    if (authorization.length !== bearer.length || !timingSafeEqual(authorization, bearer)) {
      throw new WorkspaceError(401, "Enter the pairing code printed by the running companion.");
    }
    if (request.url === "/workspace" && request.method === "GET") {
      await checkDirectory();
      return reply(response, 200, identity);
    }
    if (request.method === "GET" && (request.url === "/subcircuits" || request.url?.startsWith("/subcircuits?"))) {
      const rootId = new URLSearchParams(request.url.split("?")[1]).get("rootId") ?? undefined;
      return reply(response, 200, await workspace.listSubcircuits(rootId));
    }
    if (request.url === "/subcircuits/resolve" && request.method === "POST") {
      return reply(response, 200, await workspace.resolveSubcircuits(await json(request)));
    }
    if (request.url === "/circuits" && request.method === "GET") return reply(response, 200, await workspace.list());
    if (request.url === LEFT_OUT_PATH && request.method === "GET") return reply(response, 200, await workspace.listLeftOut());
    if (request.url === "/circuits" && request.method === "POST") {
      checkWorkspace(request);
      const { saved } = await workspace.save(await json(request));
      return reply(response, 201, saved);
    }
    const resolvedId = /^\/circuits\/([a-f0-9-]+)\/resolved$/i.exec(request.url ?? "")?.[1];
    if (resolvedId && request.method === "GET") return reply(response, 200, await workspace.readResolved(resolvedId));
    const id = /^\/circuits\/([a-f0-9-]+)$/i.exec(request.url ?? "")?.[1];
    if (id && request.method === "GET") return reply(response, 200, await workspace.read(id));
    if (id && request.method === "PUT") {
      checkWorkspace(request);
      const result = await workspace.save(await json(request), id);
      if (result.saved) return reply(response, 200, result.saved);
      return reply(response, 409, {
        error: "Save conflict. The saved circuit has changed. Your draft is still open.",
        currentRevision: result.conflict,
      });
    }
    throw new WorkspaceError(404, "The companion route was not found.");
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      if (error instanceof WorkspaceError) reply(response, error.status, { error: error.message });
      else if (error instanceof ZodError) reply(response, 400, { error: error.issues[0]?.message });
      else {
        console.error(error);
        reply(response, 500, { error: "The companion could not access the circuit workspace." });
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(COMPANION_PORT, COMPANION_HOST, resolve);
  });
  console.log(`Circuit workspace: ${directory}\nCompanion: ${COMPANION_URL}\nPairing code: ${code}`);
}
