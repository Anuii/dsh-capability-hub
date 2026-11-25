/**
 * 单服务器 JSON 编辑（D-C3；0.7.0 起修改服务器的唯一方式）。
 *
 * 只列显式设置过的字段（默认值不落盘），敏感值是遮罩后的 ***hidden***，原样提交即由服务端保留原值。
 * 状态与保存流程在 ./json-store.ts（无 React，可单测）：本文件只建仓库、订阅、按原结构渲染与转发。
 */

import * as React from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives";
import { Banner, useStoreState } from "../../kit/index.ts";
import { parseJsonServer } from "./json-model.ts";
import { createJsonEditorStore, jsonEditorApi, type JsonEditorStore } from "./json-store.ts";
import { styles } from "./styles.ts";
import { t } from "./strings.ts";
import type { FieldError, ServerView } from "../contract/config.ts";

export interface JsonEditorProps {
  originalName?: string;
  initialText: string;
  onSaved(server: ServerView, warnings: readonly string[]): void;
  onCancel(): void;
}

/** 宿主（或本地规则）给的逐字段错误。 */
function JsonErrorList(props: { errors: readonly FieldError[] }): React.ReactElement | null {
  if (props.errors.length === 0) return null;
  return (
    <Banner tone="danger" testId="mcp-json-errors">
      <span>{t("mcp.json.errors", { count: props.errors.length })}</span>
      <ul className={styles.jsonErrors}>
        {props.errors.map((error, index) => (
          <li key={index} className={styles.jsonErrorRow} data-testid={"mcp-json-error-" + String(index)}>
            <span className={styles.jsonErrorPath}>{error.path}</span>
            {"：" + error.message}
          </li>
        ))}
      </ul>
    </Banner>
  );
}

function JsonActions(props: {
  store: JsonEditorStore;
  busy: boolean;
  hint: string | undefined;
  onCancel(): void;
}): React.ReactElement {
  return (
    <div className={styles.actions}>
      <Button
        variant="primary"
        data-testid="mcp-json-save"
        {...(props.busy ? { disabled: true } : {})}
        onClick={() => void props.store.save()}
      >
        {props.busy ? t("mcp.saving") : t("mcp.json.save")}
      </Button>
      <Button data-testid="mcp-json-format" onClick={() => props.store.format()}>
        {t("mcp.json.format")}
      </Button>
      <Button data-testid="mcp-json-cancel" onClick={props.onCancel}>
        {t("mcp.cancel")}
      </Button>
      {props.hint === undefined ? null : <span className={styles.small}>{props.hint}</span>}
    </div>
  );
}

export function JsonEditor(props: JsonEditorProps): React.ReactElement {
  // 仓库只建一次：后续 props 变化（换了一份文本、原名变了）不能重置正在编辑的内容；
  // 回调与原名都经 ref 现取，保存时用的是那一刻的 originalName。
  const latest = React.useRef(props);
  latest.current = props;
  const store = React.useMemo(
    () =>
      createJsonEditorStore(
        jsonEditorApi,
        { onSaved: (server, warnings) => latest.current.onSaved(server, warnings) },
        latest.current.initialText,
        () => latest.current.originalName,
      ),
    [],
  );
  const { text, parseError, errors, formError, busy } = useStoreState(store.state);
  const parsed = React.useMemo(() => parseJsonServer(text), [text]);
  const hint = parsed.values === undefined ? t("mcp.json.parseError", { message: parsed.error ?? "" }) : undefined;

  return (
    <div className={styles.json} data-testid="mcp-json">
      <React.Fragment>
        <p className={styles.note}>{t("mcp.json.hint")}</p>
        <textarea
          className={styles.jsonTextarea}
          value={text}
          spellCheck={false}
          data-testid="mcp-json-textarea"
          onChange={(event: { target: { value: string } }) => store.edit(event.target.value)}
        />
        {parseError === undefined ? null : (
          <p className={styles.fieldError} data-testid="mcp-json-parse-error">
            {t("mcp.json.parseError", { message: parseError })}
          </p>
        )}
        <JsonErrorList errors={errors} />
        {formError === undefined ? null : (
          <Banner tone="danger" testId="mcp-json-form-error">
            {formError}
          </Banner>
        )}
        <JsonActions store={store} busy={busy} hint={hint} onCancel={props.onCancel} />
      </React.Fragment>
    </div>
  );
}
