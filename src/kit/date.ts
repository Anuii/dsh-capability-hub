/**
 * kit 的日期展示：界面各处统一用这一份（技能页、提示词页、MCP 页）。
 *
 * 纯函数、不碰 DOM / React，node:test 直接测（test/kit/date.test.ts）。
 */

/** ISO 时间 → 本地「YYYY-MM-DD HH:mm」（解析不了就原样返回）。 */
export function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (input: number): string => String(input).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
