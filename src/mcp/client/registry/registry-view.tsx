/**
 * 从 Official Registry 搜索并一键添加服务器（0.9.0 的第二种添加方式，另一种是粘贴 JSON）。
 *
 * 三个状态面，全部在这一个视图里：
 *   1. 搜索态：输入框（回车也搜索）+「搜索」；registry 的 search 实测很慢（10–60 秒），
 *      所以请求期间按钮显示「加载中…」并禁用，旁边一行「正在搜索…」，失败显示宿主给的中文错误 +「重试」；
 *   2. 结果态：每行 = 展示名 + 等宽「registry 名 · 版本」+ 接入方式标记 +「需要填 N 个变量」，点行进预览；
 *   3. 预览态：调详情 → 能生成时给「服务器名（默认宿主建议名）+ 逐个环境变量 + 只读 JSON + 保存」，
 *      不能生成时只说明原因（**没有保存按钮**）。
 *
 * 状态与保存流程在 ./registry-store.ts（无 React，可单测）；纯逻辑在 ./pure.ts。
 * 保存仍走既有的 POST mcp/servers/upsert（data.ts 的 upsertServer），服务器名用输入框的值覆盖宿主建议名。
 * 网络只经 data.ts 的接口封装，本文件里不出现 fetch。
 */

import * as React from "react";
import { Button, Input } from "@deepseek-ai/dsh-client-ui-primitives";
import { Badge, Banner, ListGroup, ListRow, ListSurface, useStoreState } from "../../../kit/index.ts";
import { styles } from "../styles.ts";
import { t } from "../strings.ts";
import {
  envFieldViews,
  nameIssueText,
  previewConfigText,
  provenanceNote,
  registryRowView,
  saveGate,
  serverNameIssue,
  type EnvFieldView,
  type SaveGate,
} from "./pure.ts";
import {
  createRegistryStore,
  generatable,
  registryApi,
  type RegistryState,
  type RegistryStore,
} from "./registry-store.ts";
import type { RegistryItem } from "../../contract/registry.ts";

export interface RegistrySearchViewProps {
  /** 当前配置里的服务器名（重名判定用）。 */
  existingNames: readonly string[];
  /** 保存成功时调用（外壳负责刷新列表与汇总提示）。 */
  onSaved(names: readonly string[]): void;
  showToast(text: string, tone?: "success"): void;
}

export function RegistrySearchView(props: RegistrySearchViewProps): React.ReactElement {
  // 仓库只建一次（两个添加面板都常驻挂载），回调与现有的服务器名都经 ref 现取最新的 props。
  const latest = React.useRef(props);
  latest.current = props;
  const store = React.useMemo(
    () =>
      createRegistryStore(
        registryApi,
        {
          onSaved: (names) => latest.current.onSaved(names),
          notify: (text) => latest.current.showToast(text),
        },
        () => latest.current.existingNames,
      ),
    [],
  );
  const state = useStoreState(store.state);

  const item = state.preview;
  if (item !== undefined) {
    return <RegistryPreview store={store} state={state} item={item} existingNames={props.existingNames} />;
  }
  return <RegistryResults store={store} state={state} />;
}

/* ---------------- 预览态 ---------------- */

function PreviewHead(props: { item: RegistryItem }): React.ReactElement {
  const row = registryRowView(props.item);
  return (
    <React.Fragment>
      <div className={styles.registryHead}>
        <p className={styles.registryTitle} data-testid="mcp-registry-heading">
          {row.heading}
        </p>
        <p className={styles.registryMono} data-testid="mcp-registry-name-plain">
          {props.item.name}
        </p>
        <p className={styles.small} data-testid="mcp-registry-meta">
          {t("mcp.registry.version", { version: props.item.version }) +
            (row.kindLabels.length === 0 ? "" : " · " + row.kindLabels.join(" · "))}
        </p>
      </div>
      {row.description === undefined ? null : (
        <p className={styles.intakeHint} data-testid="mcp-registry-description">
          {row.description}
        </p>
      )}
    </React.Fragment>
  );
}

/** 详情在途 / 失败（带重试）/ 不支持 / 需要人看一眼的说明。 */
function PreviewNotices(props: { store: RegistryStore; state: RegistryState; item: RegistryItem }): React.ReactElement {
  const { state, item } = props;
  const detail = state.detail;
  return (
    <React.Fragment>
      {state.detailLoading ? (
        <p className={styles.intakeHint} data-testid="mcp-registry-detail-loading">
          {t("mcp.registry.detailLoading")}
        </p>
      ) : null}
      {state.detailError === undefined ? null : (
        <Banner
          tone="danger"
          testId="mcp-registry-detail-error"
          action={{
            label: t("mcp.registry.retry"),
            onClick: () => void props.store.openPreview(item),
            testId: "mcp-registry-detail-retry",
          }}
        >
          {t("mcp.registry.detailFailed", { message: state.detailError })}
        </Banner>
      )}
      {detail !== undefined && detail.unsupported !== undefined ? (
        <Banner tone="warn" testId="mcp-registry-unsupported">
          {t("mcp.registry.unsupported", { message: detail.unsupported })}
        </Banner>
      ) : null}
      {detail === undefined || detail.notes.length === 0 ? null : (
        <div className={styles.stack} data-testid="mcp-registry-notes">
          <p className={styles.fieldLabel}>{t("mcp.registry.notes")}</p>
          <ul className={styles.warnList}>
            {detail.notes.map((note, index) => (
              <li key={index} className={styles.warnItem} data-testid={"mcp-registry-note-" + index}>
                {note}
              </li>
            ))}
          </ul>
        </div>
      )}
    </React.Fragment>
  );
}

function PreviewEnvFields(props: {
  store: RegistryStore;
  state: RegistryState;
  fields: readonly EnvFieldView[];
}): React.ReactElement | null {
  if (props.fields.length === 0) return null;
  return (
    <div className={styles.stack} data-testid="mcp-registry-env">
      <p className={styles.fieldLabel}>{t("mcp.registry.envTitle")}</p>
      {props.fields.map((field) => (
        <div className={styles.field} key={field.key}>
          <label className={styles.fieldLabel} htmlFor={"mcp-registry-env-" + field.key}>
            {field.required
              ? field.key + " · " + t("mcp.registry.envRequired")
              : field.key + " · " + t("mcp.registry.envOptional")}
          </label>
          <Input
            id={"mcp-registry-env-" + field.key}
            data-testid={"mcp-registry-env-" + field.key}
            value={field.value}
            placeholder={field.placeholder}
            disabled={props.state.saving}
            onChange={(event: { target: { value: string } }) => props.store.editEnv(field.key, event.target.value)}
          />
          {!field.missing ? null : (
            <p className={styles.fieldError} data-testid={"mcp-registry-env-error-" + field.key}>
              {t("mcp.registry.envMissingOne")}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

/** 保存按钮 + 必填变量的汇总拦截提示 + 这一条保存的结果。 */
function PreviewSaveBar(props: {
  store: RegistryStore;
  state: RegistryState;
  gate: SaveGate;
  saved: boolean;
}): React.ReactElement {
  const { state, gate } = props;
  return (
    <React.Fragment>
      <div className={styles.intakeToolbar}>
        <Button
          variant="primary"
          data-testid="mcp-registry-save"
          disabled={state.saving || props.saved || !gate.ok}
          onClick={() => void props.store.save()}
        >
          {state.saving ? t("mcp.registry.saving") : t("mcp.registry.save")}
        </Button>
        {gate.missingEnv.length === 0 ? null : (
          <span className={styles.fieldError} data-testid="mcp-registry-blocked">
            {t("mcp.registry.envMissing", { names: gate.missingEnv.join("、") })}
          </span>
        )}
      </div>
      {state.saveResult === undefined ? null : (
        <p className={state.saveResult.ok ? styles.resultOk : styles.resultFail} data-testid="mcp-registry-save-result">
          {state.saveResult.text}
        </p>
      )}
    </React.Fragment>
  );
}

/** 能一键生成时才出现：服务器名、环境变量、只读 JSON 与保存。 */
function PreviewForm(props: {
  store: RegistryStore;
  state: RegistryState;
  item: RegistryItem;
  existingNames: readonly string[];
}): React.ReactElement | null {
  const { store, state, item, existingNames } = props;
  const detail = state.detail;
  if (!generatable(detail) || detail === undefined) return null;
  const gate = saveGate({ detail, name: state.nameDraft, existingNames, envValues: state.envValues });
  const nameIssue = serverNameIssue(state.nameDraft, existingNames);
  const saved = state.savedName !== undefined && state.savedName === state.nameDraft;
  const fields = envFieldViews(item, detail.raw, state.envValues);
  return (
    <React.Fragment>
      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor="mcp-registry-name">
          {t("mcp.registry.nameLabel")}
        </label>
        <Input
          id="mcp-registry-name"
          data-testid="mcp-registry-name"
          value={state.nameDraft}
          disabled={state.saving}
          onChange={(event: { target: { value: string } }) => store.editName(event.target.value)}
        />
        {nameIssue === undefined || saved ? (
          <p className={styles.hint}>{t("mcp.registry.nameHint")}</p>
        ) : (
          <p className={styles.fieldError} data-testid="mcp-registry-name-error">
            {nameIssueText(nameIssue, state.nameDraft)}
          </p>
        )}
      </div>
      <PreviewEnvFields store={store} state={state} fields={fields} />
      <div className={styles.field}>
        <p className={styles.fieldLabel}>{t("mcp.registry.configTitle")}</p>
        {/* 只读：这是将要提交的落盘形态（白名单字段 + 界面上的名字与环境变量） */}
        <pre className={styles.jsonPreview} data-testid="mcp-registry-config">
          {previewConfigText(detail, state.nameDraft, state.envValues)}
        </pre>
      </div>
      <PreviewSaveBar store={store} state={state} gate={gate} saved={saved} />
    </React.Fragment>
  );
}

function RegistryPreview(props: {
  store: RegistryStore;
  state: RegistryState;
  item: RegistryItem;
  existingNames: readonly string[];
}): React.ReactElement {
  return (
    <div className={styles.intakeBody} data-testid="mcp-registry-preview">
      <div className={styles.intakeToolbar}>
        <Button size="sm" variant="outline" data-testid="mcp-registry-back" onClick={() => props.store.backToResults()}>
          {t("mcp.registry.back")}
        </Button>
      </div>
      <PreviewHead item={props.item} />
      <PreviewNotices store={props.store} state={props.state} item={props.item} />
      <PreviewForm store={props.store} state={props.state} item={props.item} existingNames={props.existingNames} />
    </div>
  );
}

/* ---------------- 搜索态 ---------------- */

function RegistrySearchBar(props: { store: RegistryStore; state: RegistryState }): React.ReactElement {
  const { store, state } = props;
  return (
    <React.Fragment>
      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor="mcp-registry-query">
          {t("mcp.registry.queryLabel")}
        </label>
        <Input
          id="mcp-registry-query"
          data-testid="mcp-registry-query"
          value={state.query}
          placeholder={t("mcp.registry.placeholder")}
          disabled={state.searching}
          onChange={(event: { target: { value: string } }) => store.editQuery(event.target.value)}
          onKeyDown={(event: { key: string; preventDefault(): void }) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void store.search(state.query);
          }}
        />
      </div>
      <div className={styles.intakeToolbar}>
        <Button
          variant="primary"
          data-testid="mcp-registry-search"
          disabled={state.searching}
          onClick={() => void store.search(state.query)}
        >
          {state.searching ? t("mcp.registry.loading") : t("mcp.registry.search")}
        </Button>
        {state.searching ? (
          <span className={styles.small} data-testid="mcp-registry-searching">
            {t("mcp.registry.searching")}
          </span>
        ) : null}
      </div>
    </React.Fragment>
  );
}

/** D-B19：来源标注。缓存时给一个「重试」——联网失败但拿到缓存也照样显示结果，不弹错误横幅。 */
function ProvenanceRow(props: { store: RegistryStore; state: RegistryState }): React.ReactElement | null {
  const { store, state } = props;
  const text = provenanceNote(state.provenance);
  if (text === undefined) return null;
  return (
    <div className={styles.intakeToolbar} data-testid="mcp-registry-provenance-row">
      <span className={styles.small} data-testid="mcp-registry-provenance">
        {text}
      </span>
      {state.provenance?.route !== "cache" ? null : (
        <Button
          size="sm"
          variant="ghost"
          data-testid="mcp-registry-provenance-retry"
          disabled={state.searching || state.moreLoading}
          onClick={() => void store.search(state.lastQuery ?? state.query)}
        >
          {t("mcp.registry.retry")}
        </Button>
      )}
    </div>
  );
}

/** 命中列表：条数 + 来源标注 + 每一行。 */
function RegistryResultList(props: { store: RegistryStore; state: RegistryState }): React.ReactElement | null {
  const { store, state } = props;
  const list = state.items ?? [];
  if (list.length === 0) return null;
  return (
    <React.Fragment>
      <p className={styles.small} data-testid="mcp-registry-count">
        {t("mcp.registry.results", { count: list.length })}
      </p>
      <ProvenanceRow store={store} state={state} />
      <div className={styles.registryResults} data-testid="mcp-registry-results-scroll">
        <ListSurface testId="mcp-registry-results">
          <ListGroup>
            {list.map((item, index) => {
              const row = registryRowView(item);
              return (
                <ListRow
                  key={item.name + "-" + String(index)}
                  testId={"mcp-registry-row-" + index}
                  title={row.heading}
                  subtitle={row.name + " · " + row.version}
                  subtitleMono
                  badges={row.kindLabels.map((label, badgeIndex) => (
                    <Badge key={badgeIndex} tone="neutral">
                      {label}
                    </Badge>
                  ))}
                  {...(row.needsEnv === undefined
                    ? {}
                    : { note: { text: row.needsEnv, testId: "mcp-registry-row-env-" + index } })}
                  onOpen={() => void store.openPreview(item)}
                />
              );
            })}
          </ListGroup>
        </ListSurface>
      </div>
    </React.Fragment>
  );
}

function RegistryResults(props: { store: RegistryStore; state: RegistryState }): React.ReactElement {
  const { store, state } = props;
  const list = state.items ?? [];
  return (
    <div className={styles.intakeBody} data-testid="mcp-registry">
      <p className={styles.intakeHint}>{t("mcp.registry.hint")}</p>
      <RegistrySearchBar store={store} state={state} />
      {state.searchError === undefined ? null : (
        <Banner
          tone="danger"
          testId="mcp-registry-search-error"
          action={{
            label: t("mcp.registry.retry"),
            onClick: () => void store.search(state.lastQuery ?? state.query, state.retryCursor),
            testId: "mcp-registry-search-retry",
          }}
        >
          {t("mcp.registry.searchFailed", { message: state.searchError })}
        </Banner>
      )}
      {state.items !== undefined && list.length === 0 && state.searchError === undefined ? (
        <p className={styles.intakeHint} data-testid="mcp-registry-empty">
          {t("mcp.registry.empty")}
        </p>
      ) : null}
      <RegistryResultList store={store} state={state} />
      {state.nextCursor === undefined ? null : (
        <div className={styles.intakeToolbar}>
          <Button
            size="sm"
            variant="outline"
            data-testid="mcp-registry-more"
            disabled={state.moreLoading}
            onClick={() => void store.search(state.lastQuery ?? state.query, state.nextCursor)}
          >
            {state.moreLoading ? t("mcp.registry.loading") : t("mcp.registry.more")}
          </Button>
        </div>
      )}
    </div>
  );
}
