/**
 * 粘贴 JSON（D-C2 的第一种添加方式）。
 *
 * 流程：文本框 → POST mcp/parse-json → 预览识别出的服务器（含同名冲突与非法名）→
 * 勾选 / 改名 → 逐个 POST mcp/servers/upsert → 逐条显示结果。
 *
 * 状态与保存流程在 ./json-paste-store.ts（无 React，可单测）；纯规则在 ./pure.ts。
 * 遮罩：粘贴走的是用户原文；但如果原文里带 ***hidden*** 占位符，新建时会被当成真实值
 * （宿主已知问题 FIX-2/3），这里给出显式警告，不静默提交。
 */

import * as React from "react";
import { Button, Checkbox, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { Banner, useStoreState } from "../../../kit/index.ts";
import { styles } from "../styles.ts";
import { t } from "../strings.ts";
import { blockedRows, placeholderNames, type PasteRow } from "./pure.ts";
import { createPasteStore, pasteApi, type PasteState, type PasteStore, type RowResult } from "./json-paste-store.ts";

export interface JsonPasteViewProps {
  /** 当前配置里的服务器名（同名冲突判定用）。 */
  existingNames: readonly string[];
  /** 有服务器保存成功时调用（外壳负责刷新列表与后台探测）。 */
  onSaved(names: readonly string[]): void;
  showToast(text: string, tone?: "success"): void;
}

interface PasteRowItemProps {
  row: PasteRow;
  checked: boolean;
  saving: boolean;
  result?: RowResult | undefined;
  onToggle(): void;
  onRename(name: string): void;
}

/** 这一行的状态：可保存 / 同名冲突 / 名称不合法。 */
function RowStatus(props: { row: PasteRow }): React.ReactElement {
  if (props.row.status === "new") {
    return (
      <span className={styles.small} data-testid={"mcp-paste-row-status-" + props.row.index}>
        {t("mcp.paste.statusNew")}
      </span>
    );
  }
  return (
    <span className={styles.warnItem} data-testid={"mcp-paste-row-status-" + props.row.index}>
      {props.row.status === "conflict" ? t("mcp.paste.statusConflict") : t("mcp.paste.statusInvalid")}
    </span>
  );
}

/** 预览里的一行：勾选 + 状态 + 建议名 + 改名 + 这一行的保存结果。 */
function PasteRowItem(props: PasteRowItemProps): React.ReactElement {
  const { row, result } = props;
  return (
    <li className={styles.pasteRow} data-testid={"mcp-paste-row-" + row.index}>
      <div className={styles.pasteRowHead}>
        {/* 宿主 Checkbox 不转发未知 props，testid 只能挂在外层 span 上 */}
        <span className={styles.control} data-testid={"mcp-paste-row-check-" + row.index}>
          <Checkbox
            checked={props.checked}
            disabled={props.saving}
            label={t("mcp.paste.selectRow", { name: row.name })}
            onChange={props.onToggle}
          />
        </span>
        <RowStatus row={row} />
        {row.status === "new" || row.suggestedName === undefined ? null : (
          <Button
            size="sm"
            variant="outline"
            data-testid={"mcp-paste-row-suggest-" + row.index}
            onClick={() => props.onRename(row.suggestedName as string)}
          >
            {t("mcp.paste.useSuggested", { name: row.suggestedName })}
          </Button>
        )}
      </div>
      <p className={styles.pasteRowSummary} data-testid={"mcp-paste-row-summary-" + row.index}>
        {row.summary}
      </p>
      <div className={styles.field}>
        <label className={styles.fieldLabel}>{t("mcp.paste.renameLabel")}</label>
        <Input
          data-testid={"mcp-paste-row-name-" + row.index}
          value={row.name}
          disabled={props.saving}
          onChange={(event: { target: { value: string } }) => props.onRename(event.target.value)}
        />
        <p className={styles.hint}>{t("mcp.paste.renameHint")}</p>
      </div>
      {result === undefined ? null : (
        <p
          className={result.ok ? styles.resultOk : styles.resultFail}
          data-testid={"mcp-paste-row-result-" + row.index}
        >
          {result.text}
        </p>
      )}
    </li>
  );
}

/** 粘贴框 + 解析/清空工具栏。 */
function PasteInput(props: { store: PasteStore; state: PasteState }): React.ReactElement {
  const { store, state } = props;
  const { rows, selected, parsing } = state;
  return (
    <React.Fragment>
      <p className={styles.intakeHint}>{t("mcp.paste.hint")}</p>
      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor="mcp-paste-textarea">
          {t("mcp.paste.textLabel")}
        </label>
        <textarea
          id="mcp-paste-textarea"
          data-testid="mcp-paste-textarea"
          className={styles.jsonTextarea}
          value={state.text}
          placeholder={t("mcp.paste.placeholder")}
          spellCheck={false}
          onChange={(event: { target: { value: string } }) => store.edit(event.target.value)}
        />
      </div>
      <div className={styles.intakeToolbar}>
        <Button variant="primary" data-testid="mcp-paste-parse" disabled={parsing} onClick={() => void store.parse()}>
          {parsing ? t("mcp.paste.parsing") : t("mcp.paste.parse")}
        </Button>
        <Button variant="outline" data-testid="mcp-paste-clear" onClick={() => store.clear()}>
          {t("mcp.paste.clear")}
        </Button>
        {rows === undefined || rows.length === 0 ? null : (
          <span className={styles.small} data-testid="mcp-paste-selected">
            {t("mcp.paste.found", { count: rows.length }) +
              " · " +
              t("mcp.paste.selected", { count: selected.length, total: rows.length })}
          </span>
        )}
      </div>
    </React.Fragment>
  );
}

/** 解析错误 / 遮罩占位符警告 / 服务端的解析提示。 */
function PasteNotices(props: { state: PasteState; placeholders: readonly string[] }): React.ReactElement {
  const { parseError, warnings } = props.state;
  return (
    <React.Fragment>
      {parseError === undefined ? null : (
        <Banner tone="danger" testId="mcp-paste-parse-error">
          <span>{t("mcp.paste.parseFailed")}</span>
          {parseError.split("\n").map((line, index) => (
            <p key={index} className={styles.small} data-testid={"mcp-paste-parse-error-line-" + index}>
              {line}
            </p>
          ))}
        </Banner>
      )}
      {props.placeholders.length === 0 ? null : (
        <Banner tone="warn" testId="mcp-paste-hidden-warning">
          {t("mcp.paste.hiddenWarning", { names: props.placeholders.join("、") })}
        </Banner>
      )}
      {warnings.length === 0 ? null : (
        <Banner tone="neutral" testId="mcp-paste-warnings">
          <span>{t("mcp.paste.warnings", { count: warnings.length })}</span>
          <ul className={styles.warnList}>
            {warnings.map((warning, index) => (
              <li key={index} className={styles.warnItem}>
                {t("mcp.paste.warningRow", { text: warning })}
              </li>
            ))}
          </ul>
        </Banner>
      )}
    </React.Fragment>
  );
}

/** 全选 / 取消全选 / 保存勾选的行 + 被拦住的行数。 */
function PasteSaveBar(props: {
  store: PasteStore;
  state: PasteState;
  blockedCount: number;
}): React.ReactElement | null {
  const { store, state } = props;
  if (state.rows === undefined || state.rows.length === 0) return null;
  const blocked = props.blockedCount;
  return (
    <React.Fragment>
      <div className={styles.intakeToolbar}>
        <Button
          size="sm"
          variant="outline"
          data-testid="mcp-paste-select-all"
          disabled={state.saving}
          onClick={() => store.selectAll()}
        >
          {t("mcp.paste.selectAll")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          data-testid="mcp-paste-clear-selection"
          disabled={state.saving}
          onClick={() => store.clearSelection()}
        >
          {t("mcp.paste.clearSelection")}
        </Button>
        <span className={styles.spacer} />
        <Button
          variant="primary"
          data-testid="mcp-paste-save"
          disabled={state.saving || state.selected.length === 0 || blocked > 0}
          onClick={() => void store.save()}
        >
          {state.saving ? t("mcp.paste.saving") : t("mcp.paste.save", { count: state.selected.length })}
        </Button>
      </div>
      {blocked === 0 ? null : (
        <p className={styles.warnItem} data-testid="mcp-paste-blocked">
          {t("mcp.paste.blocked", { count: blocked })}
        </p>
      )}
    </React.Fragment>
  );
}

export function JsonPasteView(props: JsonPasteViewProps): React.ReactElement {
  // 仓库只建一次（两个添加面板都常驻挂载），回调与现有的服务器名都经 ref 现取最新的 props。
  const latest = React.useRef(props);
  latest.current = props;
  const store = React.useMemo(
    () =>
      createPasteStore(
        pasteApi,
        {
          onSaved: (names) => latest.current.onSaved(names),
          notify: (text) => latest.current.showToast(text),
        },
        () => latest.current.existingNames,
      ),
    [],
  );
  const state = useStoreState(store.state);
  const list = state.rows ?? [];
  const blocked = blockedRows(list, state.selected);
  const placeholders = placeholderNames(list.map((row) => ({ ...row.server, serverName: row.name })));

  return (
    <div className={styles.intakeBody} data-testid="mcp-paste">
      <PasteInput store={store} state={state} />
      {state.rows !== undefined || state.parseError !== undefined ? null : (
        <p className={styles.intakeHint} data-testid="mcp-paste-empty">
          {t("mcp.paste.empty")}
        </p>
      )}
      <PasteNotices state={state} placeholders={placeholders} />
      {list.length === 0 ? null : (
        <ul className={styles.pasteRows} data-testid="mcp-paste-rows">
          {list.map((row) => (
            <PasteRowItem
              key={row.key}
              row={row}
              checked={state.selected.includes(row.index)}
              saving={state.saving}
              result={state.results[row.index]}
              onToggle={() => store.toggle(row.index)}
              onRename={(name: string) => store.rename(row.index, name)}
            />
          ))}
        </ul>
      )}
      <PasteSaveBar store={store} state={state} blockedCount={blocked.length} />
    </div>
  );
}
