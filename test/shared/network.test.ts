/**
 * shared/network.ts 的 normalizeProvenance：宿主给的 provenance 折成契约形状。
 *
 * 两个界面（技能搜索、MCP registry 搜索）共用这一份；形状不对时整条丢掉，
 * 界面上少一行小字，绝不崩、也不显示半句。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeProvenance } from "../../src/shared/network.ts";
import type { DataProvenance } from "../../src/shared/network.ts";

const AT = "2026-10-18T02:00:00.000Z";

test("三条路都归一化：direct / mirror / cache", () => {
  assert.deepEqual(normalizeProvenance({ route: "direct", at: AT }), { route: "direct", at: AT });
  assert.deepEqual(normalizeProvenance({ route: "cache", at: AT }), { route: "cache", at: AT });
  assert.deepEqual(normalizeProvenance({ route: "mirror", at: AT, mirrorHost: "ghfast.top" }), {
    route: "mirror",
    at: AT,
    mirrorHost: "ghfast.top",
  });
});

test("不是对象、未知 route 都整条丢掉", () => {
  assert.equal(normalizeProvenance(null), undefined);
  assert.equal(normalizeProvenance(undefined), undefined);
  assert.equal(normalizeProvenance("cache"), undefined);
  assert.equal(normalizeProvenance(42), undefined);
  assert.deepEqual(normalizeProvenance([]), undefined, "数组没有 route 字段");
  assert.equal(normalizeProvenance({ at: AT }), undefined);
  assert.equal(normalizeProvenance({ route: "卫星", at: AT }), undefined);
  assert.equal(normalizeProvenance({ route: "Cache", at: AT }), undefined, "route 区分大小写");
});

test("空白 at 留空串，脏字段不崩", () => {
  assert.deepEqual(normalizeProvenance({ route: "cache" }), { route: "cache", at: "" });
  assert.deepEqual(normalizeProvenance({ route: "cache", at: "   " }), { route: "cache", at: "" });
  assert.deepEqual(normalizeProvenance({ route: "cache", at: 42 }), { route: "cache", at: "" });
  assert.deepEqual(normalizeProvenance({ route: "direct", at: ` ${AT} ` }), { route: "direct", at: AT });
});

test("非法 mirrorHost 不带出来（空白 / 非字符串都不算主机名）", () => {
  const dirty: unknown[] = [
    { route: "mirror", at: AT, mirrorHost: "   " },
    { route: "mirror", at: AT, mirrorHost: 7 },
    { route: "mirror", at: AT },
    { route: "mirror", at: AT, mirrorHost: null },
  ];
  for (const raw of dirty) {
    assert.deepEqual(normalizeProvenance(raw), { route: "mirror", at: AT }, JSON.stringify(raw));
  }
  assert.deepEqual(normalizeProvenance({ route: "mirror", at: AT, mirrorHost: "  ghfast.top  " }), {
    route: "mirror",
    at: AT,
    mirrorHost: "ghfast.top",
  });
});

test("返回的就是契约形状（两个功能文件只是 re-export 同一份）", () => {
  const provenance: DataProvenance | undefined = normalizeProvenance({ route: "cache", at: AT });
  assert.equal(provenance?.route, "cache");
});
