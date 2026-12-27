import SkillsPanel from "@/components/workspace/SkillsPanel";

export default function WorkspaceSkillsPage() {
  return (
    <div>
      <h1 className="text-xl font-bold text-[var(--color-duo-eel)]">我的技能档案（AI 预审）</h1>
      <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">写清你会什么，AI 帮你提炼技能标签并评定风险；高风险需先补证照才能接对应单。</p>
      <div className="mt-5">
        <SkillsPanel />
      </div>
    </div>
  );
}
