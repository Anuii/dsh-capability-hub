/**
 * 「技能·远程」路由（PLAN §3.7）。全部相对路径不带前缀，键形如 "GET skills/sources"。
 *
 * 返回值的错误码与中文文案遵循 §3.1：BAD_REQUEST(400) / VALIDATION(422) /
 * NOT_FOUND(404) / CONFLICT(409) / UPSTREAM(502) / RATE_LIMITED(429) / INTERNAL(500)。
 */

import { parseRepoRef } from "./sourceurl.ts";
import { badRequest, validation } from "../../shared/errors.ts";
import { searchWithCache } from "./search-cache.ts";
import { optionalInput, optionalInputList, patchInput, recordOrEmpty, requireInput } from "../../shared/request.ts";
import { assertMirrorInput, normalizeMirror, readSettings, writeSettings } from "./settings.ts";
import { assertRepoShape } from "./repos.ts";
import { browseRepo } from "./browse.ts";
import type { RepoCatalog } from "./repo-catalog.ts";
import {
  installSkills,
  registerSource,
  unregisterSource,
  assertInstallTarget,
  type InstallDeps,
  type RegisterDeps,
} from "./install.ts";
import { applyUpdates, checkUpdates, type UpdateDeps } from "./updates.ts";
import { normalizeSkillsShResponse } from "./github.ts";
import type { GitHubClient } from "./github.ts";
import type { HubContext, RouteRequest, RouteTable } from "../../platform/contract/host.ts";
import type { MirrorTestResult, SearchResponse, SkillsRemoteSettings } from "../contract/remote.ts";

interface RoutesDeps extends InstallDeps {
  /** 仓库列表 + 发现（增改删的补扫规则都在里面） */
  catalog: RepoCatalog;
}

function resolveRepoInput(raw: string, explicitRef?: string): { repo: string; ref?: string; subPath?: string } {
  const parsed = parseRepoRef(raw);
  const repo = assertRepoShape(parsed.repo);
  const out: { repo: string; ref?: string; subPath?: string } = { repo };
  const ref = explicitRef !== undefined && explicitRef.trim() !== "" ? explicitRef.trim() : parsed.ref;
  if (ref !== undefined && ref !== "") out.ref = ref;
  if (parsed.subPath !== undefined && parsed.subPath !== "") out.subPath = parsed.subPath;
  return out;
}

function sourceRoutes(deps: RegisterDeps): RouteTable {
  return {
    "GET skills/sources": async (req) => {
      const workspace = req.query["workspace"];
      const [entries, ids] = await Promise.all([deps.sources.list(), deps.skills.listIds({ workspace })]);
      // 把 lock 条目里没有对应技能目录的悬空条目也标出来（UI 需要提示）
      return { entries: entries.map((entry) => ({ ...entry, orphan: !ids.has(entry.skillId) })) };
    },
    "POST skills/sources/register": async (req) => {
      const body = recordOrEmpty(req.body);
      const skillId = requireInput(body, "skillId", "技能 ID");
      const repoRaw = requireInput(body, "repo", "仓库");
      const explicitRef = optionalInput(body, "ref");
      const skillPath = optionalInput(body, "skillPath");
      const workspace = optionalInput(body, "workspace");
      const { repo, ref } = resolveRepoInput(repoRaw, explicitRef);
      const entry = await registerSource(deps, { skillId, repo, ref, skillPath, workspace });
      return { entry };
    },
    "POST skills/sources/unregister": async (req) => {
      const body = recordOrEmpty(req.body);
      const skillId = requireInput(body, "skillId", "技能 ID");
      const workspace = optionalInput(body, "workspace");
      await unregisterSource(deps, { skillId, workspace });
      return {};
    },
  };
}

function updateRoutes(deps: UpdateDeps): RouteTable {
  return {
    "POST skills/updates/check": async (req) => {
      const body = recordOrEmpty(req.body);
      const ids = optionalInputList(body, "ids");
      const workspace = optionalInput(body, "workspace");
      return checkUpdates(deps, { ids, workspace });
    },
    "POST skills/updates/apply": async (req) => {
      const body = recordOrEmpty(req.body);
      const ids = optionalInputList(body, "ids");
      if (ids === undefined || ids.length === 0) throw badRequest("请至少选择一个要更新的技能。");
      const workspace = optionalInput(body, "workspace");
      return applyUpdates(deps, { ids, workspace });
    },
  };
}

function mirrorInput(body: unknown): string {
  return patchInput(recordOrEmpty(body), "githubMirror") ?? "";
}

function settingsRoutes(ctx: HubContext, github: GitHubClient): RouteTable {
  return {
    "GET skills/settings": () => readSettings(ctx),
    "POST skills/settings": async (req): Promise<SkillsRemoteSettings> => {
      const mirror = assertMirrorInput(mirrorInput(req.body));
      // 即时生效：不必重建客户端
      github.setMirror(mirror);
      // **先保存**：探测只是「顺带」，任何探测失败都不影响保存成功（D-B19）
      const saved = await writeSettings(ctx, mirror === undefined ? {} : { mirror });
      if (mirror === undefined) return saved;
      try {
        const [direct, mirrorCapabilities] = await Promise.all([
          github.probeDirectStatus(),
          github.probeMirrorCapabilities(mirror),
        ]);
        // 探测结果写回设置（设置页下次打开就能看到「上次探测于 X」）
        return await writeSettings(ctx, { mirror, mirrorCapabilities, directStatus: direct });
      } catch (error) {
        ctx.logger.warn("保存镜像后探测失败（设置已保存）", (error as Error).message);
        return saved;
      }
    },
    "POST skills/settings/test-mirror": async (req): Promise<MirrorTestResult> => {
      // 自检不保存。地址不合法时把原因交给界面展示，不抛出保存时的校验错误。
      const normalized = normalizeMirror(mirrorInput(req.body));
      if ("error" in normalized) return { ok: false, message: normalized.error };
      if (normalized.mirror === undefined) {
        return { ok: false, message: "镜像地址是空的，请先填写（例如 https://ghfast.top/）。" };
      }
      const [test, direct, mirror] = await Promise.all([
        github.testMirror(normalized.mirror),
        github.probeDirectStatus(),
        github.probeMirrorCapabilities(normalized.mirror),
      ]);
      return { ...test, direct, mirror };
    },
  };
}

function catalogRoutes(catalog: RepoCatalog): RouteTable {
  return {
    "GET skills/repos": async () => ({ repos: await catalog.list() }),
    "POST skills/repos/add": async (req) => {
      const body = recordOrEmpty(req.body);
      const repoRaw = requireInput(body, "repo", "仓库");
      const explicitRef = optionalInput(body, "ref");
      const subPath = optionalInput(body, "subPath");
      const workspace = optionalInput(body, "workspace");
      const resolved = resolveRepoInput(repoRaw, explicitRef);
      return await catalog.add(
        { repo: resolved.repo, ref: resolved.ref, subPath: subPath ?? resolved.subPath },
        { workspace, signal: req.signal },
      );
    },
    "POST skills/repos/update": async (req) => {
      const body = recordOrEmpty(req.body);
      const repoRaw = requireInput(body, "repo", "仓库");
      const ref = patchInput(body, "ref");
      const subPath = patchInput(body, "subPath");
      const workspace = optionalInput(body, "workspace");
      if (ref === undefined && subPath === undefined) throw badRequest("请至少修改分支或子目录中的一项。");
      const resolved = resolveRepoInput(repoRaw);
      const patch: { ref?: string; subPath?: string } = {};
      if (ref !== undefined) patch.ref = ref;
      if (subPath !== undefined) patch.subPath = subPath;
      return await catalog.update(resolved.repo, patch, { workspace, signal: req.signal });
    },
    "POST skills/repos/remove": async (req) => {
      const body = recordOrEmpty(req.body);
      const repoRaw = requireInput(body, "repo", "仓库");
      const workspace = optionalInput(body, "workspace");
      const resolved = resolveRepoInput(repoRaw);
      return await catalog.remove(resolved.repo, { workspace });
    },
    "GET skills/discovery": ({ query }) => catalog.view(query["workspace"]),
    "POST skills/discovery/refresh": async (req) => {
      const body = recordOrEmpty(req.body);
      const only = optionalInputList(body, "repos");
      const workspace = optionalInput(body, "workspace");
      return await catalog.refresh({ repos: only, workspace, signal: req.signal });
    },
  };
}

async function searchSkills(
  { ctx, github, sources, now }: InstallDeps,
  query: RouteRequest["query"],
): Promise<SearchResponse> {
  const q = (query["q"] ?? "").trim();
  if (q.length < 2) throw badRequest("搜索关键词至少需要 2 个字符。");
  const limitText = query["limit"];
  let limit = 20;
  if (limitText !== undefined && limitText !== "") {
    const parsed = Number.parseInt(limitText, 10);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 100) {
      throw validation("limit 必须是 1-100 之间的整数。", [{ path: "limit", message: "超出范围" }]);
    }
    limit = parsed;
  }
  return searchWithCache({
    ctx,
    query: q,
    now,
    load: async () => {
      const payload = await github.searchSkillsSh(q, limit, 0);
      // 已知来源里能找到同名技能时，顺手补上 skillPath（便于 UI 直接跳安装）
      const known = new Map(
        (await sources.list()).map((entry) => [
          `${entry.repo.toLowerCase()}|${entry.skillId.toLowerCase()}`,
          entry.skillPath,
        ]),
      );
      return normalizeSkillsShResponse(payload, {
        skillPathLookup: (repo, skillId) => known.get(`${repo.toLowerCase()}|${skillId.toLowerCase()}`),
      });
    },
  });
}

export function createSkillsRemoteRoutes({ catalog, ...deps }: RoutesDeps): RouteTable {
  const { ctx, github, skills, sources, fingerprints, now } = deps;
  return {
    ...sourceRoutes(deps),
    ...updateRoutes({ github, skills, sources, fingerprints, logger: ctx.logger, now }),
    ...settingsRoutes(ctx, github),
    ...catalogRoutes(catalog),
    "POST skills/repo/browse": async (req) => {
      const body = recordOrEmpty(req.body);
      const repoRaw = requireInput(body, "repo", "仓库");
      const explicitRef = optionalInput(body, "ref");
      const workspace = optionalInput(body, "workspace");
      const resolved = resolveRepoInput(repoRaw, explicitRef);
      return browseRepo(deps, { ...resolved, workspace, signal: req.signal });
    },
    "GET skills/search": ({ query }) => searchSkills(deps, query),
    "POST skills/install": async (req) => {
      const body = recordOrEmpty(req.body);
      const repoRaw = requireInput(body, "repo", "仓库");
      const explicitRef = optionalInput(body, "ref");
      const targetRaw = requireInput(body, "target", "安装目标");
      const workspace = optionalInput(body, "workspace");
      const skillPaths = optionalInputList(body, "skillPaths");
      if (skillPaths === undefined || skillPaths.length === 0) throw badRequest("请至少选择一个要安装的技能。");
      const { repo, ref } = resolveRepoInput(repoRaw, explicitRef);
      const target = assertInstallTarget(targetRaw);
      const results = await installSkills(deps, { repo, ref, skillPaths, target, workspace });
      return { results };
    },
    "GET skills/github-auth": async () => {
      const auth = await github.auth();
      const payload: { mode: string; rateLimitRemaining?: number } = { mode: auth.mode };
      // FIX-6（D-3）：主动查一次剩余额度（GET /rate_limit 不消耗配额）。
      // 查不到（网络失败 / HTTP 错误 / 响应不合法）就省略这个字段，不报错。
      const probed = await github.rateLimit();
      if (probed?.remaining !== undefined) payload.rateLimitRemaining = probed.remaining;
      return payload;
    },
  };
}
