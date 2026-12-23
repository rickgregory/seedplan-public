import { afterAll, afterEach } from "vitest";

// Tests get made-up data, never the internet, where a slow reply could fail them at random. The app carries on when a
// request fails, so refusing one isn't enough: the attempt is noted here and fails the test.
const real = globalThis.fetch, refused: string[] = [];
const local = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
  if (local(url.hostname)) return real(input, init);
  refused.push(url.hostname);
  throw new Error(`Tests can't use the internet (${url.hostname})`);
};

const check = () => {
  const hosts = [...new Set(refused.splice(0))];
  if (hosts.length) throw new Error(`This test tried to reach ${hosts.join(", ")}. Give it made-up data instead: tests can't use the internet.`);
};
afterEach(check);
afterAll(check); // anything that started after the last test ended
