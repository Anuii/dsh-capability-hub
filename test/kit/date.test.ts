/**
 * kit/date.ts：界面各处共用的日期展示（唯一实现，技能页与提示词页只是兼容性 re-export）。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { formatDateTime } from "../../src/kit/date.ts";

test("有效 ISO → 本地「YYYY-MM-DD HH:mm」", () => {
  const at = new Date(2026, 0, 2, 3, 4, 5);
  assert.equal(formatDateTime(at.toISOString()), "2026-01-02 03:04", "月/日/时/分都补零，秒不显示");
  assert.match(formatDateTime("2026-10-16T12:34:00Z"), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(formatDateTime(new Date(2026, 11, 31, 23, 59).toISOString()), "2026-12-31 23:59", "年末不越界");
});

test("非法日期原样返回（绝不显示 NaN 或半句时间）", () => {
  assert.equal(formatDateTime("不是时间"), "不是时间");
  assert.equal(formatDateTime(""), "");
  assert.equal(formatDateTime("2026-13-45T99:99:99Z"), "2026-13-45T99:99:99Z");
});
