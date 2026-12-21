type Choice = { value: string; label: string };
type Field = {
  name: string;
  title: string;
  description?: string;
  type: "string" | "number" | "integer" | "boolean";
  required: boolean;
  choices?: Choice[];
  min?: number;
  max?: number;
  initial: string;
};

export type McpElicitation = {
  serverName: string;
  message: string;
} & (
  | { mode: "form"; fields: Field[] }
  | { mode: "url"; url: string }
  | { mode: "unsupported"; reason: string }
);

type Content = Record<string, string | number | boolean>;
export type McpReply = {
  action: "accept" | "decline" | "cancel";
  content: Content | null;
  _meta: null;
};

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, allowed: string[]) {
  return Object.keys(value).every((key) => allowed.includes(key));
}

export function safeElicitationUrl(value: unknown) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value) || /[\s\\]/.test(value))
    return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

function parseChoices(raw: Record<string, unknown>): Choice[] | null {
  const choices: Choice[] = [];
  if ("oneOf" in raw) {
    if (!Array.isArray(raw.oneOf) || "enum" in raw || "enumNames" in raw) return null;
    for (const option of raw.oneOf) {
      if (
        !object(option) ||
        !onlyKeys(option, ["const", "title"]) ||
        typeof option.const !== "string" ||
        typeof option.title !== "string"
      )
        return null;
      choices.push({ value: option.const, label: option.title });
    }
  } else {
    const names = raw.enumNames;
    if (
      !Array.isArray(raw.enum) ||
      (names !== undefined && (!Array.isArray(names) || names.length !== raw.enum.length))
    )
      return null;
    for (const [i, value] of raw.enum.entries()) {
      const label = Array.isArray(names) ? names[i] : value;
      if (typeof value !== "string" || typeof label !== "string") return null;
      choices.push({ value, label });
    }
  }
  if (
    !choices.length ||
    choices.some((choice) => !choice.value || !choice.label) ||
    new Set(choices.map((choice) => choice.value)).size !== choices.length
  )
    return null;
  return choices;
}

function parseField(name: string, raw: unknown, required: boolean): Field | null {
  if (!object(raw) || !name) return null;
  const { type } = raw;
  if (type !== "string" && type !== "boolean" && type !== "integer" && type !== "number")
    return null;
  const field: Field = {
    name,
    type,
    required,
    title: typeof raw.title === "string" && raw.title ? raw.title : name,
    description: typeof raw.description === "string" ? raw.description : undefined,
    initial: "",
  };
  const allowed = ["type", "title", "description", "default"];
  if (type === "boolean") {
    field.choices = [
      { value: "true", label: "Yes" },
      { value: "false", label: "No" },
    ];
  } else if (type === "string" && ("enum" in raw || "oneOf" in raw)) {
    allowed.push("enum", "enumNames", "oneOf");
    const choices = parseChoices(raw);
    if (!choices) return null;
    field.choices = choices;
  } else {
    const [lower, upper] = type === "string" ? ["minLength", "maxLength"] : ["minimum", "maximum"];
    allowed.push(lower, upper);
    for (const bound of [lower, upper]) {
      const value = raw[bound];
      if (value === undefined) continue;
      if (typeof value !== "number" || !Number.isFinite(value)) return null;
      if (type === "string" && (!Number.isSafeInteger(value) || value < 0)) return null;
      field[bound === lower ? "min" : "max"] = value;
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) return null;
  }
  if (!onlyKeys(raw, allowed)) return null;
  if (raw.default !== undefined) {
    if (typeof raw.default !== (type === "integer" ? "number" : type)) return null;
    field.initial = String(raw.default);
  }
  return field;
}

export function parseMcpElicitation(params: Record<string, unknown>): McpElicitation {
  const serverName = params.serverName ?? params.server_name;
  const info = {
    serverName: typeof serverName === "string" ? serverName : "",
    message: typeof params.message === "string" ? params.message : "",
  };
  const unsupported = (reason: string): McpElicitation => ({
    ...info,
    mode: "unsupported",
    reason,
  });
  if (!info.serverName.trim()) return unsupported("Missing MCP server name.");
  if (params.mode === "url") {
    const url = safeElicitationUrl(params.url);
    return url ? { ...info, mode: "url", url } : unsupported("Unsafe or invalid URL.");
  }
  if (params.mode !== "form") return unsupported("Unsupported MCP request mode.");
  const schema = params.requestedSchema ?? params.requested_schema;
  if (
    !object(schema) ||
    schema.type !== "object" ||
    !object(schema.properties) ||
    !onlyKeys(schema, ["$schema", "type", "properties", "required"])
  ) {
    return unsupported("Unsupported MCP form schema.");
  }
  const required = schema.required ?? [];
  if (
    !Array.isArray(required) ||
    required.some(
      (name) =>
        typeof name !== "string" || !Object.prototype.hasOwnProperty.call(schema.properties, name),
    )
  ) {
    return unsupported("Invalid required fields.");
  }
  const fields: Field[] = [];
  for (const [name, raw] of Object.entries(schema.properties)) {
    const field = parseField(name, raw, required.includes(name));
    if (!field) return unsupported(`Unsupported field or constraint for “${name}”.`);
    fields.push(field);
  }
  return { ...info, mode: "form", fields };
}

export function validateMcpForm(fields: Field[], values: Record<string, string>) {
  const content: Content = Object.create(null);
  for (const field of fields) {
    const { name, title, type, required, choices, min, max } = field;
    const raw = values[name];
    if (!raw || (required && !raw.trim())) {
      if (required) return { error: `Enter a value for ${title}.` };
      continue;
    }
    if (choices && !choices.some((choice) => choice.value === raw)) {
      return { error: `Choose a valid option for ${title}.` };
    }
    if (type === "boolean") {
      content[name] = raw === "true";
      continue;
    }
    const numeric = type !== "string";
    const size = numeric ? Number(raw) : Array.from(raw).length;
    if (
      numeric &&
      (!/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) ||
        !Number.isFinite(size) ||
        (type === "integer" && !Number.isSafeInteger(size)))
    ) {
      return { error: `Enter a valid ${type} for ${title}.` };
    }
    if (min !== undefined && size < min)
      return { error: `${title} requires at least ${min}${numeric ? "" : " characters"}.` };
    if (max !== undefined && size > max)
      return { error: `${title} allows at most ${max}${numeric ? "" : " characters"}.` };
    content[name] = numeric ? size : raw;
  }
  return { content };
}
