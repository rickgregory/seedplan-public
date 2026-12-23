import type { FastifyInstance } from "fastify";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

const zip = promisify(gzip);
/** Below this, the saving isn't worth the work. */
const MIN_BYTES = 1024;
const acceptsGzip = (header: string) => header.split(",").some((part) => {
  const [coding, ...params] = part.trim().split(";").map((x) => x.trim());
  return coding === "gzip" && !params.some((p) => /^q=0(\.0*)?$/.test(p));
});

/**
 * Gzips text responses (the plan is ~300 KB of JSON and shrinks to ~15 KB). Done here rather than only in nginx so
 * that an ordinary deploy gets it, with no change to the web server's configuration.
 */
export function compressResponses(app: FastifyInstance) {
  app.addHook("onSend", async (req, reply, payload) => {
    if (typeof payload !== "string" || Buffer.byteLength(payload) < MIN_BYTES || reply.getHeader("content-encoding")) return payload;
    const vary = reply.getHeader("vary");
    reply.header("vary", vary ? `${vary}, Accept-Encoding` : "Accept-Encoding");
    if (!acceptsGzip(String(req.headers["accept-encoding"] ?? ""))) return payload;
    const body = await zip(payload);
    reply.header("content-encoding", "gzip").header("content-length", body.length);
    return body;
  });
}
