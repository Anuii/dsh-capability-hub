/**
 * 网络访问的公共类型与归一化（0.10.0，D-B19）：宿主与界面都用，不知道任何功能。
 *
 * 背景：使用者要求「镜像存在时，网络问题应当无感」——直连失败自动退镜像、都没有时用缓存并标注，
 * 而不是把网络错误直接摆到界面上。
 *
 * 界面侧原先有两份一模一样的 normalizeProvenance（技能页与 MCP 页），现在只留这里这一份；
 * 两个功能文件各留一个兼容性 re-export，调用点不用改。
 */

/** 一条请求实际走的路：直连，或经 GitHub 镜像（镜像请求永不携带令牌）。 */
export type NetworkRoute = "direct" | "mirror";

/** 镜像能力探测结果：同一个镜像对「下载类地址」与「api.github.com」的支持并不一致。 */
export interface MirrorCapabilities {
  /** 是否配置了镜像（未配置时其余字段无意义） */
  configured: boolean;
  /** 下载类地址是否可用（raw.githubusercontent.com / github.com 的 archive 形式） */
  downloads?: boolean;
  /** api.github.com 是否可用（无令牌探测：部分镜像会代 API，部分直接 403） */
  api?: boolean;
  /** 探测时刻（ISO） */
  probedAt?: string;
  /** 整条镜像不可用时的中文原因 */
  error?: string;
}

/** 直连状态（设置页显示「可用 / 403 / 超时」）。 */
export interface DirectStatus {
  ok: boolean;
  /** HTTP 状态码；网络层失败（超时 / DNS / 连接被拒）时没有 */
  status?: number;
  /** 失败时的中文原因 */
  message?: string;
  /** 探测时刻（ISO） */
  checkedAt: string;
}

/** 一块数据是怎么来的：刚刚联网取的（直连或镜像），还是来自缓存。 */
export interface DataProvenance {
  route: NetworkRoute | "cache";
  /** 取到数据的时刻；route = "cache" 时是写入缓存的时刻（ISO） */
  at: string;
  /** 经镜像时的镜像主机名（界面展示用，例如 ghfast.top） */
  mirrorHost?: string;
}

const PROVENANCE_ROUTES: readonly string[] = ["direct", "mirror", "cache"];

function nonEmptyText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 宿主给的 provenance → 契约形状（D-B19）。
 *
 * 形状不对（不是对象、route 不认识）就整条丢掉：按「没标来源」处理，绝不让界面崩。
 * at 缺失时留空串（cache 那一行退化成「缓存结果」），mirrorHost 只在非空时带上。
 */
export function normalizeProvenance(raw: unknown): DataProvenance | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  const route = record["route"];
  if (typeof route !== "string" || !PROVENANCE_ROUTES.includes(route)) return undefined;
  const provenance: DataProvenance = { route: route as DataProvenance["route"], at: nonEmptyText(record["at"]) };
  const host = nonEmptyText(record["mirrorHost"]);
  if (host !== "") provenance.mirrorHost = host;
  return provenance;
}
