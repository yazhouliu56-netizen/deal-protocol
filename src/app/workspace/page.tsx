import WorkspaceHome from "@/components/workspace/WorkspaceHome";

/** 兼容路由：正式首页 `/` 与本页共用 WorkspaceHome（4A 接管，书签/深链全有效）。 */
export default function WorkspacePage() {
  return <WorkspaceHome />;
}
