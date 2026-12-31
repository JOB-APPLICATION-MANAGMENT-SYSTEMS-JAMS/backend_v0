/**
 * Fetching an address somebody else chose (a pasted job link, a company website).
 *
 * The API runs inside a private network, so a link to 169.254.169.254 or to
 * localhost must never be followed. Names are checked at connection time, through
 * the socket's own lookup: checking first and connecting afterwards would let a
 * name that changes its answer in between slip through.
 */
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { Readable } from "node:stream";
import zlib from "node:zlib";
import { config } from "./config";

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [["::", 128], ["::1", 128], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const)
  blocked.addSubnet(address, prefix, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (!family) return false;
  // BlockList matches IPv4-mapped IPv6 (::ffff:10.0.0.1) against the IPv4 rules itself
  return !blocked.check(address, family === 6 ? "ipv6" : "ipv4");
}

export class BlockedAddress extends Error {
  constructor(host: string) {
    super(`${host} is not a public address`);
  }
}

/** Drop-in for `dns.lookup` that refuses a name with any private answer. */
const publicLookup: net.LookupFunction = (hostname, options, done) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return done(error, "", 0);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) return done(new BlockedAddress(hostname), "", 0);
    if (options.all) return (done as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, addresses);
    done(null, addresses[0].address, addresses[0].family);
  });
};

/** For connections other libraries open (a person's own mail server). */
export async function assertPublicHost(host: string): Promise<void> {
  if (!config.hosted) return;
  const addresses = net.isIP(host) ? [host] : (await dns.promises.lookup(host, { all: true })).map((a) => a.address);
  if (!addresses.length || addresses.some((a) => !isPublicAddress(a))) throw new BlockedAddress(host);
}

export interface PublicResponse {
  status: number;
  url: string;
  contentType: string;
  text: string;
}

interface Options {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
}

function once(url: URL, { headers = {}, timeoutMs = 8_000, maxBytes = 3_000_000 }: Options): Promise<PublicResponse & { location?: string }> {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).request(
      url,
      { headers: { ...headers, "Accept-Encoding": "gzip, deflate, br" }, lookup: publicLookup, signal: AbortSignal.timeout(timeoutMs) },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        const meta = { status, url: url.href, contentType: String(response.headers["content-type"] ?? "") };
        if (status >= 300 && status < 400 && location) {
          response.resume();
          return resolve({ ...meta, text: "", location });
        }
        const encoding = String(response.headers["content-encoding"] ?? "").toLowerCase();
        const decoder = encoding === "gzip" || encoding === "x-gzip" ? zlib.createGunzip() : encoding === "deflate" ? zlib.createInflate() : encoding === "br" ? zlib.createBrotliDecompress() : null;
        const body: Readable = decoder ? response.pipe(decoder) : response;
        const chunks: Buffer[] = [];
        let size = 0;
        const finish = () => resolve({ ...meta, text: Buffer.concat(chunks).toString("utf8") });
        body.on("data", (chunk: Buffer) => {
          size += chunk.length;
          chunks.push(chunk);
          // counted after decompression, so a tiny archive cannot unpack into gigabytes
          if (size >= maxBytes) {
            finish();
            request.destroy();
          }
        });
        body.on("end", finish);
        body.on("error", reject);
        response.on("error", reject);
      }
    );
    request.on("error", reject);
    request.end();
  });
}

/** GET a public page as text. Redirects are followed by hand so that each hop is checked. */
export async function fetchPublic(input: string, options: Options = {}): Promise<PublicResponse> {
  let url = new URL(input);
  for (let hop = 0; hop < 6; hop++) {
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new BlockedAddress(url.protocol);
    if (url.username || url.password) throw new BlockedAddress(url.hostname);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    // a literal address never reaches the lookup
    if (net.isIP(host) && !isPublicAddress(host)) throw new BlockedAddress(host);
    const response = await once(url, options);
    if (!response.location) return response;
    url = new URL(response.location, url);
  }
  throw new Error("Too many redirects");
}
