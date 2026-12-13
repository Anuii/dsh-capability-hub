/** 目录是只读的，和官方连接器的用户配置、凭据完全分开。 */
export interface RegistryPage {
  items: RegistryItem[];
  nextCursor?: string;
}

export interface RegistryItem {
  name: string;
  title: string;
  version: string;
  description: string;
  repository?: string;
  options: InstallOption[];
  unavailable: string[];
}

export type InstallOption =
  | { kind: "HTTPS"; url: string; fields: Field[] }
  | { kind: "npm" | "PyPI" | "Docker"; target: string; fields: Field[]; args: Argument[] };

export interface Field {
  name: string;
  description: string;
  required: boolean;
  secret: boolean;
  initial: string;
  toggle?: boolean;
  bearer?: boolean;
}

export interface Argument {
  flag?: string;
  fixed?: string;
  input?: Field;
}

export interface ValueRow {
  key: string;
  value: string;
  secret: boolean;
}

/** 官方 connectors.saveServer 的新增表单，不持有已有服务器的 id 或凭据引用。 */
export interface ConnectorDraft {
  name: string;
  transport: "streamable-http" | "stdio";
  url: string;
  headers: ValueRow[];
  command: string;
  args: string[];
  env: ValueRow[];
  cwd: string;
  auth: "none";
  token: string;
  clientId: string;
  scope: string;
}
