import type { ConnectorDraft, Field, InstallOption, ValueRow } from "../contract/registry.ts";

// 官方连接器将大小写、连字符和下划线归一化后派生凭据名。
const identity = (name: string) => name.toUpperCase().replaceAll("-", "_");
const taken = (name: string, names: readonly string[]) => names.some((other) => identity(other) === identity(name));

export function suggestName(full: string, names: readonly string[]): string {
  const base =
    (full.split("/").at(-1) ?? "")
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32) || "server";
  let candidate = base;
  for (let n = 2; taken(candidate, names); n++) {
    const suffix = "-" + n;
    candidate = base.slice(0, 32 - suffix.length) + suffix;
  }
  return candidate;
}

export function inputs(option: InstallOption): Field[] {
  if (option.kind === "HTTPS") return option.fields;
  return [...option.fields, ...option.args.flatMap((arg) => (arg.input ? [arg.input] : []))];
}

function commandFor(option: Exclude<InstallOption, { kind: "HTTPS" }>, env: ValueRow[], values: string[]) {
  const target = option.target;
  let index = option.fields.length;
  const parameters: string[] = [];
  for (const arg of option.args) {
    const value = arg.fixed ?? values[index++];
    if (!value) continue;
    if (arg.flag) parameters.push(arg.flag);
    if (!arg.input?.toggle) parameters.push(value);
  }
  switch (option.kind) {
    case "npm":
      return { command: "npx", args: ["-y", target, ...parameters] };
    case "PyPI":
      return { command: "uvx", args: [target, ...parameters] };
    case "Docker":
      return {
        command: "docker",
        args: ["run", "-i", "--rm", ...env.flatMap((row) => ["-e", row.key]), target, ...parameters],
      };
  }
}

export function prepare(option: InstallOption, name: string, values: string[], names: readonly string[]) {
  const fields = inputs(option);
  const data = fields.map((_, i) => values[i] ?? "");
  const env = option.fields.flatMap((f, i) => (data[i] ? [{ key: f.name, value: data[i], secret: f.secret }] : []));
  const remote = option.kind === "HTTPS";
  const draft: ConnectorDraft = {
    name,
    cwd: "",
    token: "",
    clientId: "",
    scope: "",
    auth: "none",
    transport: remote ? "streamable-http" : "stdio",
    url: remote ? option.url : "",
    headers: remote ? env : [],
    env: remote ? [] : env,
    ...(remote ? { command: "", args: [] } : commandFor(option, env, data)),
  };
  const preview = remote
    ? draft.url
    : [
        draft.command,
        ...draft.args.map((arg) => (/^[a-zA-Z0-9_@.\/:=+-]+$/.test(arg) ? arg : JSON.stringify(arg))),
      ].join(" ");
  function validate() {
    if (!/^[a-zA-Z0-9_-]{1,32}$/.test(name)) return "name" as const;
    if (taken(name, names)) return "duplicate" as const;
    if (fields.some((f, i) => f.required && !data[i].trim())) return "required" as const;
    if (data.some((v) => /[\u0000-\u001f\u007f]|\$\{/.test(v))) return "invalid" as const;
    if (fields.some((f, i) => f.bearer && data[i] && !/^Bearer +\S+$/i.test(data[i]))) return "bearer" as const;
  }
  return { draft, preview, error: validate() };
}
