import type { Argument, Field, InstallOption, RegistryItem, RegistryPage } from "../contract/registry.ts";
import { recordOrEmpty as record } from "../../shared/request.ts";

type Row = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const sensitive = /token|pass(word|wd)?|secret|auth|api[-_]?key|credential|cookie|private[-_]?key/i;
const unsafe = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|\$\{/u;

function rows(value: unknown): Row[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 64) throw new Error("fields");
  return value.map(record);
}

function https(value: unknown): string {
  const raw = text(value);
  if (!raw.toLowerCase().startsWith("https://") || unsafe.test(raw) || /[{}\\]/.test(raw)) return "";
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/\.$/, "");
    if (
      url.username ||
      url.password ||
      url.hash ||
      !host.includes(".") ||
      /(?:\.\d+|\.local|\.localhost|\.internal)$/i.test(host)
    )
      return "";
    return url.href;
  } catch {
    return "";
  }
}

function field(row: Row, name: string): Field {
  const vars = Object.values(record(row.variables));
  const secret = row.isSecret === true || sensitive.test(name) || vars.some((v) => record(v).isSecret === true);
  const raw = text(row.value) || text(row.default);
  const template = /[{}]/.test(raw) || vars.length > 0;
  const initial = secret || template ? "" : raw;
  if (unsafe.test(initial)) throw new Error("field");
  return {
    name,
    description: text(row.description) || text(row.placeholder) || (template && !secret ? raw : ""),
    required: row.isRequired === true || template || (secret && !!raw),
    secret,
    initial,
  };
}

function fields(value: unknown, header: boolean): Field[] {
  const seen = new Set<string>();
  return rows(value).map((row) => {
    const name = text(row.name);
    const id = name.toUpperCase().replaceAll("-", "_");
    const valid = header ? /^[a-zA-Z0-9_-]+$/ : /^[a-zA-Z_][a-zA-Z0-9_]*$/;
    if (!valid.test(name) || /^(?:__jsexpr|__proto__|constructor|prototype)$/i.test(name) || seen.has(id))
      throw new Error("name");
    // 目录提供的是服务参数，不能借此更改启动器、包源或加载环境。
    if (
      !header &&
      /^(?:PATH$|PATHEXT$|COMSPEC$|SHELL$|BASH_ENV$|ENV$|NODE_|NPM_|PYTHON|PIP_|UV_|DOCKER_|LD_|DYLD_)/.test(id)
    )
      throw new Error("runtime env");
    seen.add(id);
    const input = field(row, name);
    // 只传格式提示，不把 Authorization 模板或其中的凭据传给前端。
    if (header && id === "AUTHORIZATION" && /^Bearer +\$?\{[^{}]+\}$/i.test(text(row.value))) input.bearer = true;
    return input;
  });
}

function argument(row: Row, index: number): Argument {
  const flag = row.type === "named" ? text(row.name) : undefined;
  if (flag === undefined ? row.type !== "positional" : !/^--?[a-zA-Z0-9_-]+$/.test(flag)) throw new Error("arg");
  const name = flag || text(row.valueHint) || "#" + String(index + 1);
  const input = field(row, name);
  // 命令行对本机其他进程可见，只允许非敏感、非模板参数。
  if (input.secret || unsafe.test(text(row.value)) || Object.keys(record(row.variables)).length) throw new Error("arg");
  if (
    flag &&
    (row.format === "boolean" || (!row.format && !row.valueHint && !row.default && !row.value && !row.description))
  ) {
    if (input.initial && !["true", "false"].includes(input.initial)) throw new Error("flag");
    return {
      flag,
      input: { ...input, toggle: true, initial: input.required || input.initial === "true" ? "true" : "" },
    };
  }
  if (text(row.value) && input.initial) return { flag, fixed: input.initial };
  return { flag, input };
}

// 只识别与内置启动方式等价的声明，不把目录的运行器和运行参数拼进命令。
function standardRuntime(pkg: Row) {
  const runtime =
    pkg.registryType === "npm"
      ? "npx"
      : pkg.registryType === "pypi"
        ? "uvx"
        : pkg.registryType === "oci"
          ? "docker"
          : undefined;
  if (!runtime || (pkg.runtimeHint !== undefined && pkg.runtimeHint !== runtime)) return false;
  const args = rows(pkg.runtimeArguments);
  if (!args.length) return true;
  return (
    runtime === "npx" &&
    args.length === 1 &&
    args[0].type === "positional" &&
    ["-y", "--yes"].includes(text(args[0].value))
  );
}

function packageOption(pkg: Row): InstallOption | undefined {
  if (record(pkg.transport).type !== "stdio" || !standardRuntime(pkg)) return;
  const id = text(pkg.identifier);
  const v = text(pkg.version);
  const args = rows(pkg.packageArguments).map(argument);
  const env = fields(pkg.environmentVariables, false);
  const registry = text(pkg.registryBaseUrl).replace(/\/+$/, "");
  if (
    pkg.registryType === "npm" &&
    (!registry || registry === "https://registry.npmjs.org") &&
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(id) &&
    /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(v)
  ) {
    return { kind: "npm", target: id + "@" + v, fields: env, args };
  }
  if (
    pkg.registryType === "pypi" &&
    (!registry || registry === "https://pypi.org" || registry === "https://pypi.org/simple") &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id) &&
    /^\d[\w.+-]*$/.test(v)
  ) {
    return { kind: "PyPI", target: id + "==" + v, fields: env, args };
  }
  if (
    pkg.registryType === "oci" &&
    !registry &&
    /^(?:[a-z0-9][a-z0-9._-]*\/)*[a-z0-9][a-z0-9._-]*(?::[\w.-]+|@sha256:[a-f0-9]{64})?$/.test(id)
  ) {
    const target = /[:@]/.test(id) ? id : /^\w[\w.-]*$/.test(v) ? id + ":" + v : "";
    if (target) return { kind: "Docker", target, fields: env, args };
  }
}

function option(raw: Row, remote: boolean): InstallOption | undefined {
  if (!remote) return packageOption(raw);
  const url = https(raw.url);
  if (raw.type === "streamable-http" && url) return { kind: "HTTPS", url, fields: fields(raw.headers, true) };
}

function itemOf(wrapper: Row): RegistryItem[] {
  const meta = record(record(wrapper._meta)["io.modelcontextprotocol.registry/official"]);
  if (meta.isLatest === false || (meta.status && meta.status !== "active")) return [];
  const server = record(wrapper.server);
  const name = text(server.name);
  if (!name || unsafe.test(name) || !text(server.version)) return [];
  const options: InstallOption[] = [];
  const unavailable = new Set<string>();
  for (const remote of [true, false]) {
    const sources = remote ? server.remotes : server.packages;
    if (!Array.isArray(sources)) continue;
    for (const source of sources.slice(0, 20)) {
      const row = record(source);
      try {
        const choice = option(row, remote);
        if (choice) {
          options.push(choice);
          continue;
        }
      } catch {
        /* 不丢弃同一条目中其他可用的安装方式。 */
      }
      unavailable.add(text(remote ? row.type : row.registryType) || "?");
    }
  }
  return [
    {
      name,
      title: text(server.title) || name,
      version: text(server.version),
      description: text(server.description),
      repository: https(record(server.repository).url) || undefined,
      options,
      unavailable: [...unavailable],
    },
  ];
}

export function registryPage(raw: unknown): RegistryPage {
  const { servers, metadata } = record(raw);
  if (!Array.isArray(servers)) throw new Error("servers");
  const nextCursor = text(record(metadata).nextCursor);
  return { items: servers.slice(0, 20).flatMap((row) => itemOf(record(row))), nextCursor: nextCursor || undefined };
}
