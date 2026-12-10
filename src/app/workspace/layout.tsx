import WorkspaceShell from "@/components/workspace/WorkspaceNav";

export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  return <WorkspaceShell>{children}</WorkspaceShell>;
}
