// Local save of a GPX file into the iCloud Drive folder "Hiking routes" (D9).
// Runs only inside the Vite dev server on this Mac (apply: "serve"). The page posts the file;
// this code writes it. iCloud then syncs it to the iPhone (Files → iCloud Drive → Hiking routes).
//
// Who can call it: only a page served by this dev server, from this Mac.
//   - The client address must be loopback.
//   - The Host header must be this server (stops DNS rebinding).
//   - The Origin header must be this server (stops other web sites).
// Inputs: the body must be a GPX document of at most 5 MB; the file name is cleaned.
// It never overwrites: an existing name gets " (2)", " (3)", ...
// Plain JavaScript (with save-gpx.d.mts) so the page's type check needs no Node types.
import { access, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const ROUTE = "/api/save-gpx";
export const FOLDER_LABEL = "iCloud Drive → Hiking routes";
export const ICLOUD_DIR = join(homedir(), "Library", "Mobile Documents", "com~apple~CloudDocs", "Hiking routes");
export const MAX_BYTES = 5 * 1024 * 1024;

// A safe file name: letters, digits, space and . _ ( ) - only; no path; ends in ".gpx".
export function cleanFileName(raw) {
  const base = String(raw ?? "")
    .normalize("NFC")
    .replace(/\.gpx$/i, "")
    .replace(/[^\p{L}\p{N} ._()-]/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[ .]+|[ .]+$/g, "");
  // Cut by characters, not UTF-16 units, so a character is never split in half.
  const cut = Array.from(base).slice(0, 80).join("").replace(/[ .]+$/, "");
  return `${cut || "Hiking route"}.gpx`;
}

export function looksLikeGpx(text) {
  return /^\s*<\?xml[^>]*\?>\s*<gpx[\s>]/.test(text) && /<\/gpx>\s*$/.test(text);
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

// True only for a request from this Mac, to this server, from a page of this server.
export function isOwnPage(remoteAddress, host, origin, port) {
  const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
  return LOOPBACK.has(remoteAddress ?? "") && hosts.includes(host ?? "") && origin === `http://${host}`;
}

const exists = (p) => access(p).then(() => true, () => false);

// Writes without overwriting. Returns the file name used.
// iCloud can replace an older file on this Mac with a placeholder ".<name>.icloud";
// that name counts as taken too, so iCloud never has to settle a clash.
// Makes only the last folder. When its parent (iCloud Drive) is missing, it throws NoICloud,
// so a computer without iCloud Drive never gets a folder that does not sync.
export class NoICloud extends Error {}
export async function writeNew(dir, name, text) {
  await mkdir(dir).catch((e) => {
    if (e?.code === "ENOENT") throw new NoICloud("no iCloud Drive folder");
    if (e?.code !== "EEXIST") throw e;
  });
  const stem = name.slice(0, -4);
  for (let n = 1; n <= 99; n++) {
    const file = n === 1 ? name : `${stem} (${n}).gpx`;
    if (await exists(join(dir, `.${file}.icloud`))) continue;
    try {
      await writeFile(join(dir, file), text, { flag: "wx" });
      return file;
    } catch (e) {
      if (e?.code !== "EEXIST") throw e;
    }
  }
  throw new Error("too many files with this name");
}

function reply(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

export function saveGpxPlugin(dir = ICLOUD_DIR) {
  return {
    name: "sghp-save-gpx",
    apply: "serve",
    configureServer(server) {
      const port = server.config.server.port;
      server.middlewares.use(ROUTE, (req, res) => {
        if (req.method !== "POST") return reply(res, 405, { error: "POST only" });
        if (!isOwnPage(req.socket.remoteAddress, req.headers.host, req.headers.origin, port)) {
          return reply(res, 403, { error: "Only the planner page on this Mac can save." });
        }
        if (!String(req.headers["content-type"] ?? "").startsWith("application/gpx+xml")) {
          return reply(res, 415, { error: "Send a GPX file." });
        }
        const chunks = [];
        let size = 0, tooBig = false;
        req.on("data", (c) => {
          if (tooBig) return;
          size += c.length;
          if (size > MAX_BYTES) { tooBig = true; return; }
          chunks.push(c);
        });
        req.on("end", async () => {
          if (tooBig) return reply(res, 413, { error: "The file is larger than 5 MB." });
          const text = Buffer.concat(chunks).toString("utf8");
          if (!looksLikeGpx(text)) return reply(res, 400, { error: "This is not a GPX file." });
          const url = new URL(req.url ?? "", "http://localhost");
          try {
            const file = await writeNew(dir, cleanFileName(url.searchParams.get("name")), text);
            server.config.logger.info(`GPX saved to ${FOLDER_LABEL} (${size} bytes)`);
            reply(res, 200, { file, folder: FOLDER_LABEL });
          } catch (e) {
            if (e instanceof NoICloud) return reply(res, 500, { error: "iCloud Drive is not on this computer." });
            reply(res, 500, { error: "Could not write the file." });
          }
        });
      });
    },
  };
}
