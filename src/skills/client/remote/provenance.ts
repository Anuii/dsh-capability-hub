import { formatDateTime } from "../format.ts";
import { t } from "../strings.ts";
import type { DataProvenance } from "../../contract/network.ts";

function nonEmpty(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function normalizeProvenance(raw: unknown): DataProvenance | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const { route, at, mirrorHost } = raw as Record<string, unknown>;
  if (route !== "direct" && route !== "mirror" && route !== "cache") return undefined;
  const host = nonEmpty(mirrorHost);
  return { route, at: nonEmpty(at), ...(host === "" ? {} : { mirrorHost: host }) };
}

export function provenanceNote(provenance: DataProvenance | undefined): string | undefined {
  if (provenance === undefined) return undefined;
  if (provenance.route === "cache") {
    const at = nonEmpty(provenance.at);
    // 时间缺失或解析不了就只说「缓存结果」，绝不显示「缓存于 不是时间」这种半句。
    const known = at !== "" && !Number.isNaN(Date.parse(at));
    return known
      ? t("skills.remote.provenance.cache", { time: formatDateTime(at) })
      : t("skills.remote.provenance.cacheNoTime");
  }
  if (provenance.route === "mirror") {
    const host = nonEmpty(provenance.mirrorHost);
    return host === "" ? t("skills.remote.provenance.mirrorNoHost") : t("skills.remote.provenance.mirror", { host });
  }
  // direct（或将来多出来的路）：刚联网取到，正常结果，不打扰。
  return undefined;
}
