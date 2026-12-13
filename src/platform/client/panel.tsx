import * as React from "react";
import { Button, Modal } from "@deepseek-ai/dsh-client-ui-primitives";
import { fetchHealth, type HealthPayload } from "./api.ts";
import { t as tt } from "./strings.ts";
import { useCurrentSession, type SessionsHook } from "./useCurrentWorkspace.ts";
import { styles } from "./styles.ts";
import { degradeInfo, hostVersionMismatch } from "./degrade.ts";
import { HUB_VERSION } from "../../version.ts";
import { Banner, KitPreview, searchFlag } from "../../kit/index.ts";
import { SkillsTab } from "../../skills/client/index.tsx";
import { PromptsTab } from "../../prompts/client/index.tsx";
import { RegistryTab } from "../../mcp-registry/client/index.tsx";
import { PresetsTab } from "../../presets/client/index.tsx";
import type { PanelTab, TabProps } from "./tab-props.ts";

/** 标签定义（顺序即 UI 顺序）：0.9.0 起「提示词」在最左，也是默认打开的标签。 */
const TABS: Array<{ id: PanelTab; labelKey: string }> = [
  { id: "prompts", labelKey: "tab.prompts" },
  { id: "skills", labelKey: "tab.skills" },
  { id: "registry", labelKey: "tab.registry" },
  { id: "presets", labelKey: "tab.presets" },
];

/** 是否处于 kit 预览模式（只认 URL 参数，正式使用时永远为 false）。 */
export function kitPreviewEnabled(): boolean {
  try {
    return typeof location !== "undefined" && searchFlag(location.search, "hubKitPreview");
  } catch {
    return false;
  }
}

/** 标签栏（下划线式）。 */
function TabBar({ active, onSelect }: { active: PanelTab; onSelect: (tab: PanelTab) => void }): React.ReactElement {
  return (
    <div className={styles.tabBar} role="tablist" data-dsh-part="tab-bar">
      {TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          id={"capability-hub-tab-" + tab.id}
          aria-selected={active === tab.id}
          aria-controls={"capability-hub-panel-" + tab.id}
          data-testid={"capability-hub-tab-" + tab.id}
          data-active={active === tab.id ? "" : undefined}
          className={styles.tab}
          onClick={() => onSelect(tab.id)}
        >
          {tt(tab.labelKey)}
        </button>
      ))}
    </div>
  );
}

/**
 * 诊断模态框正文（「ⓘ」打开的）。
 *
 * 兼容性：根节点保留 data-testid="capability-hub-env" —— 阶段 C 的 DOM 证据脚本
 * 靠它取「环境事实」，现在它只在这个模态框打开时存在于 DOM 里。
 */
function DiagnosticsBody(props: {
  health: HealthPayload | undefined;
  error: string | undefined;
  loading: boolean;
  workspace: string | undefined;
}): React.ReactElement {
  const rows: Array<[string, string]> = [];
  const health = props.health;
  if (health !== undefined) {
    rows.push([tt("env.profile"), health.profileName]);
    rows.push([tt("env.home"), health.homeDir]);
    rows.push([tt("env.dshHome"), health.dshHome]);
    rows.push([tt("env.hubHome"), health.hubHome]);
    rows.push([tt("env.modules"), health.modules.map((m) => m.name + "=" + m.status).join("，")]);
  }
  rows.push([tt("env.workspace"), props.workspace ?? tt("env.workspaceNone")]);
  return (
    <div className={styles.diagBody} data-testid="capability-hub-env">
      {props.loading ? <p className={styles.muted}>{tt("env.loading")}</p> : null}
      {props.error !== undefined ? <p className={styles.error}>{tt("env.failed", { message: props.error })}</p> : null}
      <dl className={styles.kv}>
        {rows.flatMap(([label, value]) => [
          <dt key={"k-" + label} className={styles.kvKey}>
            {label}
          </dt>,
          <dd key={"v-" + label} className={styles.kvValue} title={value}>
            {value}
          </dd>,
        ])}
      </dl>
    </div>
  );
}

function TabBody({
  tab,
  props,
  getRemote,
}: {
  tab: PanelTab;
  props: TabProps;
  getRemote: () => unknown;
}): React.ReactElement {
  switch (tab) {
    case "skills":
      return <SkillsTab {...props} />;
    case "prompts":
      return <PromptsTab {...props} />;
    case "registry":
      return <RegistryTab active={props.active} getRemote={getRemote} />;
    case "presets":
      return <PresetsTab {...props} />;
  }
}

function useHealth() {
  const [health, setHealth] = React.useState<HealthPayload | undefined>(undefined);
  const [error, setError] = React.useState<string | undefined>(undefined);
  const [loading, setLoading] = React.useState<boolean>(true);
  const refresh = React.useCallback((): void => {
    setLoading(true);
    setError(undefined);
    void fetchHealth().then(
      (payload) => {
        setHealth(payload);
        setLoading(false);
      },
      (failure: unknown) => {
        setError(failure instanceof Error ? failure.message : String(failure));
        setLoading(false);
      },
    );
  }, []);
  React.useEffect(() => refresh(), [refresh]);
  return { health, error, loading, refresh };
}

function Notices({ health, openDiagnostics }: { health: HealthPayload | undefined; openDiagnostics(): void }) {
  const degrade = degradeInfo(health);
  const staleHost = hostVersionMismatch(health, HUB_VERSION);
  return (
    <>
      {staleHost === undefined ? null : (
        <Banner tone="warn" testId="capability-hub-stale-host">
          {tt("env.staleHost", { client: HUB_VERSION, host: staleHost })}
        </Banner>
      )}
      {degrade === undefined ? null : (
        <Banner
          tone="warn"
          testId="capability-hub-degraded"
          action={{
            label: tt("env.viewDetails"),
            onClick: openDiagnostics,
            testId: "capability-hub-degraded-details",
          }}
        >
          {tt("env.degraded", { modules: degrade.degraded.join("、") })}
        </Banner>
      )}
    </>
  );
}

function TabPanels({
  tab,
  workspace,
  getRemote,
}: {
  tab: PanelTab;
  workspace: string | undefined;
  getRemote: () => unknown;
}) {
  if (kitPreviewEnabled()) return <KitPreview />;
  // 同时挂载、只切可见性，保留各页的筛选和滚动位置。
  return TABS.map((entry) => (
    <div
      key={entry.id}
      className={styles.tabPane}
      role="tabpanel"
      id={"capability-hub-panel-" + entry.id}
      aria-labelledby={"capability-hub-tab-" + entry.id}
      hidden={tab !== entry.id}
      data-testid={"capability-hub-panel-" + entry.id}
    >
      <TabBody tab={entry.id} getRemote={getRemote} props={{ workspace, active: tab === entry.id }} />
    </div>
  ));
}

function DiagnosticsModal(
  props: ReturnType<typeof useHealth> & { workspace: string | undefined; open: boolean; onClose(): void },
) {
  const { open, onClose, refresh, health, error, loading, workspace } = props;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={tt("env.title")}
      closeLabel={tt("action.close")}
      className={styles.diagModal}
      contentClassName={styles.diagContent}
      footer={
        <Button variant="outline" data-testid="capability-hub-refresh" onClick={refresh}>
          {tt("action.refresh")}
        </Button>
      }
    >
      <DiagnosticsBody health={health} error={error} loading={loading} workspace={workspace} />
    </Modal>
  );
}

export function CapabilityHubPage(props: Record<string, unknown> & { getRemote: () => unknown }): React.ReactElement {
  const useSessions = props.useSessions as SessionsHook | undefined;
  const current = useCurrentSession(useSessions);
  const [tab, setTab] = React.useState<PanelTab>("prompts");
  const [diagnosticsOpen, setDiagnosticsOpen] = React.useState(false);
  const diagnostics = useHealth();
  const closeDiagnostics = React.useCallback((): void => setDiagnosticsOpen(false), []);
  const openDiagnostics = React.useCallback((): void => setDiagnosticsOpen(true), []);

  return (
    <div className={styles.page} data-dsh-capability-hub-view="" data-testid="capability-hub-page">
      <header className={styles.header}>
        <div className={styles.headerBar}>
          <h2 className={styles.title}>{tt("panel.title")}</h2>
          <button
            type="button"
            className={styles.infoButton}
            data-testid="capability-hub-info"
            aria-label={tt("env.open")}
            title={tt("env.title")}
            onClick={openDiagnostics}
          >
            {"\u24d8"}
          </button>
        </div>
        <TabBar active={tab} onSelect={setTab} />
      </header>
      <div className={styles.content}>
        <Notices health={diagnostics.health} openDiagnostics={openDiagnostics} />
        <TabPanels tab={tab} workspace={current.workspace} getRemote={props.getRemote} />
        <DiagnosticsModal
          {...diagnostics}
          workspace={current.workspace}
          open={diagnosticsOpen}
          onClose={closeDiagnostics}
        />
      </div>
    </div>
  );
}
