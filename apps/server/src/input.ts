import { z } from "zod";

/** Something the sender got wrong, worded for them. Answered with a 400. */
export class InputError extends Error {}

const words = (key: string) => key.replace(/([a-z])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);

/** An error as a sentence. Zod's own message is a block of JSON, so this gives its first problem and the field it's in. */
export function errorText(e: unknown): string {
  if (!(e instanceof z.ZodError)) return e instanceof Error ? e.message : String(e);
  const { message, path } = e.issues[0];
  if (!path.length || message.endsWith(".")) return message; // a whole sentence stands on its own
  const field = path.map((p) => (typeof p === "number" ? String(p + 1) : words(String(p)))).join(" ");
  return `${field[0].toUpperCase()}${field.slice(1)}: ${message}`;
}

/** Check what was sent, throwing an InputError if it doesn't fit. */
export function readInput<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new InputError(errorText(r.error));
  return r.data;
}
