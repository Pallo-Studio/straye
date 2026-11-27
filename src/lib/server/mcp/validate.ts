// Checks a tool call's arguments against the tool's input schema before anything runs: a
// call that breaks the schema is refused whole, with every issue and its path, rather than half run with guessed
// values (create_tokens used to turn "bad name" into --bad-name). Covers the JSON Schema the tool definitions use.

type Schema = {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  propertyNames?: Schema;
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  description?: string;
};

export type Issue = { code: string; path: (string | number)[]; message: string };

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function typeMatches(expected: string, actual: string): boolean {
  return expected === actual || (expected === "number" && actual === "integer");
}

function check(schema: Schema, value: unknown, path: (string | number)[], issues: Issue[]) {
  if (schema.anyOf) {
    const branches = schema.anyOf.map((branch) => {
      const found: Issue[] = [];
      check(branch, value, path, found);
      return found;
    });
    if (branches.some((found) => found.length === 0)) return;
    // The one branch of the value's type explains best; otherwise say none fit.
    const actual = typeOf(value);
    const typed = schema.anyOf.flatMap((branch, i) =>
      !branch.type || [branch.type].flat().some((expected) => typeMatches(expected, actual)) ? [i] : [],
    );
    if (typed.length === 1) issues.push(...(branches[typed[0] as number] ?? []));
    else issues.push({ code: "invalid_union", path, message: "Invalid input" });
    return;
  }
  if (schema.const !== undefined && value !== schema.const) {
    issues.push({ code: "invalid_value", path, message: `Invalid input: expected ${JSON.stringify(schema.const)}` });
    return;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    issues.push({
      code: "invalid_value",
      path,
      message: `Invalid option: expected one of ${schema.enum.map((option) => JSON.stringify(option)).join("|")}`,
    });
    return;
  }
  const actual = typeOf(value);
  if (schema.type && ![schema.type].flat().some((expected) => typeMatches(expected, actual))) {
    issues.push({
      code: "invalid_type",
      path,
      message: `Invalid input: expected ${[schema.type].flat().join(" or ")}, received ${value === undefined ? "undefined" : actual}`,
    });
    return;
  }
  if (actual === "string") {
    const text = value as string;
    if (schema.minLength !== undefined && text.length < schema.minLength)
      issues.push({
        code: "too_small",
        path,
        message: `Too small: expected string to have >=${schema.minLength} characters`,
      });
    if (schema.maxLength !== undefined && text.length > schema.maxLength)
      issues.push({
        code: "too_big",
        path,
        message: `Too big: expected string to have <=${schema.maxLength} characters`,
      });
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(text))
      issues.push({
        code: "invalid_format",
        path,
        message: `Invalid string: must match pattern /${schema.pattern}/${schema.description ? ` (${schema.description})` : ""}`,
      });
  }
  if (actual === "number" || actual === "integer") {
    const number = value as number;
    if (schema.minimum !== undefined && number < schema.minimum)
      issues.push({ code: "too_small", path, message: `Too small: expected number to be >=${schema.minimum}` });
    if (schema.maximum !== undefined && number > schema.maximum)
      issues.push({ code: "too_big", path, message: `Too big: expected number to be <=${schema.maximum}` });
    if (schema.exclusiveMinimum !== undefined && number <= schema.exclusiveMinimum)
      issues.push({ code: "too_small", path, message: `Too small: expected number to be >${schema.exclusiveMinimum}` });
    if (schema.exclusiveMaximum !== undefined && number >= schema.exclusiveMaximum)
      issues.push({ code: "too_big", path, message: `Too big: expected number to be <${schema.exclusiveMaximum}` });
  }
  if (actual === "array") {
    const list = value as unknown[];
    if (schema.minItems !== undefined && list.length < schema.minItems)
      issues.push({ code: "too_small", path, message: `Too small: expected array to have >=${schema.minItems} items` });
    if (schema.maxItems !== undefined && list.length > schema.maxItems)
      issues.push({ code: "too_big", path, message: `Too big: expected array to have <=${schema.maxItems} items` });
    if (schema.items) {
      const items = schema.items;
      for (const [i, item] of list.entries()) check(items, item, [...path, i], issues);
    }
  }
  if (actual === "object") {
    const object = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (object[key] === undefined)
        issues.push({
          code: "invalid_type",
          path: [...path, key],
          message: "Invalid input: expected a value, received undefined",
        });
    }
    const unknown: string[] = [];
    for (const [key, item] of Object.entries(object)) {
      if (item === undefined) continue;
      if (schema.propertyNames) check(schema.propertyNames, key, [...path, key], issues);
      const property = schema.properties?.[key];
      if (property) check(property, item, [...path, key], issues);
      else if (schema.additionalProperties === false) unknown.push(key);
      else if (schema.additionalProperties && typeof schema.additionalProperties === "object")
        check(schema.additionalProperties, item, [...path, key], issues);
    }
    if (unknown.length)
      issues.push({
        code: "unrecognized_keys",
        path,
        message: `Unrecognized key${unknown.length > 1 ? "s" : ""}: ${unknown.map((key) => `"${key}"`).join(", ")}`,
      });
  }
}

/** Every way `args` breaks `schema`, empty when it fits. */
export function validateArgs(schema: unknown, args: unknown): Issue[] {
  const issues: Issue[] = [];
  check(schema as Schema, args, [], issues);
  return issues;
}

/** The refusal text for a call that breaks its schema: the tool and every issue as JSON. */
export function invalidArgsMessage(tool: string, issues: Issue[]): string {
  return `Invalid arguments for tool ${tool}: ${JSON.stringify(issues, null, 2)}`;
}
