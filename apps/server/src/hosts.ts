/** Where the server may send requests on the user's behalf (AI provider, ntfy). Takes `URL.hostname`, so IPv4 forms are already normalised. */
const clean = (hostname: string) => hostname.toLowerCase().replace(/\.$/, "");
const ipv4 = (h: string): [number, number] | null => {
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  return m ? [+m[1], +m[2]] : null;
};

export function isLoopbackHost(hostname: string): boolean {
  const h = clean(hostname);
  return h === "localhost" || h.endsWith(".localhost") || h === "[::1]" || ipv4(h)?.[0] === 127;
}

/** Never a real service: unspecified, link-local and cloud-metadata addresses, and IPv4 addresses disguised as IPv6. */
export function isBlockedHost(hostname: string): boolean {
  const h = clean(hostname);
  if (h === "[::]" || h.startsWith("[::ffff:") || h === "[fd00:ec2::254]" || h === "metadata.google.internal" || /^\[fe[89ab][0-9a-f]:/.test(h)) return true;
  const ip = ipv4(h);
  return !!ip && (ip[0] === 0 || (ip[0] === 169 && ip[1] === 254));
}

/** On the home network or a Tailscale network, where plain http:// is acceptable. */
export function isPrivateHost(hostname: string): boolean {
  const h = clean(hostname);
  if (/\.(local|lan|home|internal|home\.arpa|ts\.net)$/.test(h) || /^[a-z][a-z0-9-]{0,62}$/.test(h)) return true;
  if (/^\[f[cd][0-9a-f]{2}:/.test(h)) return true; // IPv6 unique local, which includes Tailscale's
  const ip = ipv4(h);
  if (!ip) return false;
  const [a, b] = ip;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127); // the last is Tailscale
}
