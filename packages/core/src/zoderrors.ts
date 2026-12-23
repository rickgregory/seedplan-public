import { z } from "zod";

const kind = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isNaN(v) ? "nan" : typeof v);

/** Short wording for the checks that don't set their own message, because the first problem is shown to the user as it is. */
z.config({
  customError: (issue) => {
    const missing = issue.input === undefined;
    switch (issue.code) {
      case "invalid_type":
        if (missing) return "Required";
        if (typeof issue.input === "number" && (issue.expected === "number" || issue.expected === "int") && !Number.isNaN(issue.input))
          return Number.isFinite(issue.input) ? "Expected integer, received float" : "Number must be finite";
        return `Expected ${issue.expected}, received ${kind(issue.input)}`;
      case "invalid_value":
        return missing ? "Required" : `Must be one of: ${issue.values.join(", ")}`;
      case "too_small":
        if (issue.origin === "string") return `String must contain at least ${issue.minimum} character(s)`;
        if (issue.origin === "array") return `Array must contain at least ${issue.minimum} element(s)`;
        return `Number must be greater than ${issue.inclusive ? "or equal to " : ""}${issue.minimum}`;
      case "too_big":
        if (issue.origin === "string") return `String must contain at most ${issue.maximum} character(s)`;
        if (issue.origin === "array") return `Array must contain at most ${issue.maximum} element(s)`;
        return `Number must be less than ${issue.inclusive ? "or equal to " : ""}${issue.maximum}`;
      case "invalid_format":
        return "Invalid format";
      default:
        return undefined; // zod's own wording
    }
  },
});
