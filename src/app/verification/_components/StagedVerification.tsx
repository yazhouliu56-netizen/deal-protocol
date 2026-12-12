"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/base/platform/toast";
import { Button } from "@/components/ui/button";
import { uploadPhotoWithRetry } from "@/lib/upload";
import { validateIdCardNumber } from "@/base/safe/verification";
import { Check, ChevronRight, Loader2, ShieldCheck, Upload, X } from "lucide-react";

export interface StageState {
  phoneDone: boolean;
  idDone: boolean;
  faceDone: boolean;
  approved: boolean;
  /** 8A 脱敏回显（已通过步的摘要，绝不回明文）。 */
  maskedName?: string | null;
  maskedIdNumber?: string | null;
}

/**
 * 三步渐进实名（P2-b 只做实名 · 用户裁决：分步骤引导，一上全量劝退）。
 * 每步独立提交（手机去登录页 SMS／身份证件／人脸照），服务端分件校验、
 * 齐活系统直批；证书为可选加分项（旧单表能力保留）。各步 403/400 原样吐司。
 */
export default function StagedVerification({
  stage,
  onChanged,
  nextPath,
}: {
  stage: StageState;
  onChanged: () => void;
  /** 模块1 全链路回跳：实名通过后页面据此返回原操作页（已消毒的站内路径）。 */
  nextPath?: string | null;
}) {
  const router = useRouter();
  const [realName, setRealName] = useState("");
  const [idNumber, setIdNumber] = useState("");
  const [faceFile, setFaceFile] = useState<File | null>(null);
  const [certFiles, setCertFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const faceInputRef = useRef<HTMLInputElement>(null);
  const certInputRef = useRef<HTMLInputElement>(null);

  const post = async (body: Record<string, unknown>, okMsg: string): Promise<boolean> => {
    try {
      const res = await fetch("/api/verification/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        toast(data?.error || "提交失败", "error");
        return false;
      }
      toast(okMsg, "success");
      onChanged();
      router.refresh();
      return true;
    } catch {
      toast("网络错误，请稍后重试", "error");
      return false;
    }
  };

  const idCheck = idNumber.trim() ? validateIdCardNumber(idNumber) : null;

  const submitId = async () => {
    if (!realName.trim() || !idNumber.trim()) {
      toast("请填写真实姓名和身份证号", "error");
      return;
    }
    const chk = validateIdCardNumber(idNumber);
    if (!chk.valid) {
      toast(chk.reason ?? "身份证号不正确", "error");
      return;
    }
    setBusy("id");
    try {
      await post({ realName: realName.trim(), idNumber: idNumber.trim() }, "身份证件已提交核验");
    } finally {
      setBusy(null);
    }
  };

  const submitFace = async () => {
    if (!faceFile) {
      toast("请先拍摄/上传一张正脸照片", "error");
      return;
    }
    setBusy("face");
    try {
      const url = await uploadPhotoWithRetry(faceFile, "verification", 3);
      await post({ faceImageUrl: url }, "人脸照片已提交核验");
      setFaceFile(null);
    } catch {
      toast("人脸照片上传失败，请重试", "error");
    } finally {
      setBusy(null);
    }
  };

  const submitCerts = async () => {
    if (certFiles.length === 0) {
      toast("请先选择证书图片", "error");
      return;
    }
    setBusy("cert");
    try {
      const urls: string[] = [];
      for (const f of certFiles) {
        urls.push(await uploadPhotoWithRetry(f, "verification", 3));
      }
      await post({ certificates: urls }, "技能证书已提交");
      setCertFiles([]);
    } catch {
      toast("证书上传失败，请重试", "error");
    } finally {
      setBusy(null);
    }
  };

  const steps = [
    { key: "phone", label: "手机验证", done: stage.phoneDone },
    { key: "id", label: "身份证件", done: stage.idDone },
    { key: "face", label: "人脸采集", done: stage.faceDone },
  ];

  return (
    <div className="space-y-4">
      {/* 进度头：三步缺哪补哪 */}
      <div className="flex items-center gap-2" data-testid="verify-progress">
        {steps.map((s, i) => (
          <div key={s.key} className="flex flex-1 items-center gap-2">
            <span
              data-testid={`verify-step-${s.key}`}
              data-done={s.done}
              className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-black ${
                s.done ? "bg-[var(--color-duo-green)] text-white" : "bg-[var(--color-duo-swan)] text-[var(--color-duo-wolf)]"
              }`}
            >
              {s.done ? <Check className="size-3.5" /> : i + 1}
            </span>
            <span className="text-xs font-bold text-[var(--color-duo-wolf)]">{s.label}</span>
            {i < steps.length - 1 && <span className="h-0.5 flex-1 rounded bg-[var(--color-duo-swan)]" />}
          </div>
        ))}
      </div>

      {/* 第一步：手机（SMS 登录即验证；本页只读态＋跳转） */}
      <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5" data-testid="verify-card-phone">
        <h3 className="text-sm font-bold text-[var(--color-duo-eel)]">
          第一步 · 手机验证 {stage.phoneDone && <span className="text-[var(--color-duo-green-ink)]">✓</span>}
        </h3>
        <p className="mt-1 text-xs text-[var(--color-duo-wolf)]">
          {stage.phoneDone ? "手机号已验证通过" : "用短信验证码登录一次即完成验证"}
        </p>
        {!stage.phoneDone && (
          <Button
            onClick={() =>
              router.push(
                nextPath
                  ? `/login?next=${encodeURIComponent(`/verification?next=${encodeURIComponent(nextPath)}`)}`
                  : "/login",
              )
            }
            className="mt-3 min-h-[44px] rounded-2xl bg-[var(--color-duo-green)] px-4 font-bold text-neutral-900 hover:brightness-105"
            data-testid="verify-phone-go"
          >
            去验证手机 <ChevronRight className="ml-1 size-4" />
          </Button>
        )}
      </section>

      {/* 第二步：身份证件 */}
      <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5" data-testid="verify-card-id">
        <h3 className="text-sm font-bold text-[var(--color-duo-eel)]">
          第二步 · 身份证件 {stage.idDone && <span className="text-[var(--color-duo-green-ink)]">✓</span>}
        </h3>
        {stage.idDone && (stage.maskedName || stage.maskedIdNumber) && (
          <p className="mt-2 rounded-xl bg-[var(--color-duo-polar)] px-3 py-2 text-xs text-[var(--color-duo-wolf)]" data-testid="verify-id-summary">
            已提交：{stage.maskedName ?? "—"} · 身份证 {stage.maskedIdNumber ?? "****"}
            （重新填写并提交可更新）
          </p>
        )}
        <div className="mt-3 space-y-3">
          <input
            type="text"
            value={realName}
            onChange={(e) => setRealName(e.target.value)}
            placeholder="与身份证一致的姓名"
            aria-label="真实姓名"
            className="w-full rounded-xl border border-[var(--color-duo-swan)] bg-white px-4 py-2.5 text-base focus:border-[var(--color-duo-blue)] focus:outline-none"
          />
          <input
            type="text"
            value={idNumber}
            onChange={(e) => setIdNumber(e.target.value)}
            placeholder="18位公民身份证号码"
            maxLength={18}
            aria-label="身份证号"
            aria-invalid={!!idCheck && !idCheck.valid}
            className={`w-full rounded-xl border bg-white px-4 py-2.5 text-base focus:outline-none ${
              idCheck && !idCheck.valid
                ? "border-[var(--color-duo-red)] focus:border-[var(--color-duo-red)]"
                : "border-[var(--color-duo-swan)] focus:border-[var(--color-duo-blue)]"
            }`}
          />
          {idCheck && !idCheck.valid && (
            <p className="text-xs font-bold text-[var(--color-duo-red-dark)]" role="alert" data-testid="verify-id-error">
              {idCheck.reason}
            </p>
          )}
          <Button
            onClick={submitId}
            disabled={busy !== null}
            data-testid="verify-id-submit"
            className="min-h-[48px] w-full rounded-2xl bg-[var(--color-duo-green)] font-bold text-neutral-900 shadow-sm hover:brightness-105 disabled:opacity-50"
          >
            {busy === "id" ? (<><Loader2 className="mr-2 size-4 animate-spin" />核验中...</>) : stage.idDone ? "重新核验身份证件" : "提交身份证件核验"}
          </Button>
        </div>
      </section>

      {/* 第三步：人脸采集 */}
      <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5" data-testid="verify-card-face">
        <h3 className="text-sm font-bold text-[var(--color-duo-eel)]">
          第三步 · 人脸采集 {stage.faceDone && <span className="text-[var(--color-duo-green-ink)]">✓</span>}
        </h3>
        <p className="mt-1 text-xs text-[var(--color-duo-wolf)]">正对镜头光线充足处拍摄（活体厂商接入前为照片采集＋自动核验）</p>
        <div className="mt-3 flex items-center gap-3">
          <Button variant="outline" onClick={() => faceInputRef.current?.click()} className="min-h-[44px] rounded-2xl" data-testid="verify-face-pick">
            <Upload className="mr-1 size-4" /> {faceFile ? faceFile.name : "选择正脸照片"}
          </Button>
          <input
            ref={faceInputRef}
            type="file"
            accept="image/*"
            aria-label="选择人脸照片文件"
            onChange={(e) => setFaceFile(e.target.files?.[0] ?? null)}
            className="hidden"
          />
          {faceFile && (
            <button type="button" onClick={() => setFaceFile(null)} aria-label="移除人脸照片" className="text-[var(--color-duo-hare)]">
              <X className="size-4" />
            </button>
          )}
        </div>
        <Button
          onClick={submitFace}
          disabled={busy !== null}
          data-testid="verify-face-submit"
          className="mt-3 min-h-[48px] w-full rounded-2xl bg-[var(--color-duo-green)] font-bold text-neutral-900 shadow-sm hover:brightness-105 disabled:opacity-50"
        >
          {busy === "face" ? (<><Loader2 className="mr-2 size-4 animate-spin" />核验中...</>) : stage.faceDone ? "重新核验人脸" : "提交人脸核验"}
        </Button>
      </section>

      {/* 选填加分卡：与主三步视觉剥离，明确不影响实名认证通过 */}
      <section className="rounded-2xl border-2 border-dashed border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-5" data-testid="verify-card-cert">
        <h3 className="text-sm font-bold text-[var(--color-duo-eel)]">
          选填加分 · 专业资质证书{" "}
          <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-[var(--color-duo-blue-ink)]">选填</span>
        </h3>
        <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
          仅接高敏持证需求时补充，不影响实名认证通过；完成上面三步即可通过实名。
        </p>
        <div className="mt-3 flex items-center gap-3">
          <Button variant="outline" onClick={() => certInputRef.current?.click()} className="min-h-[44px] rounded-2xl" data-testid="verify-cert-pick">
            <Upload className="mr-1 size-4" /> 已选 {certFiles.length} 张
          </Button>
          <input
            ref={certInputRef}
            type="file"
            accept="image/*"
            multiple
            aria-label="选择证书图片文件"
            onChange={(e) => setCertFiles(Array.from(e.target.files || []))}
            className="hidden"
          />
        </div>
        <Button
          onClick={submitCerts}
          disabled={busy !== null}
          data-testid="verify-cert-submit"
          className="mt-3 min-h-[48px] w-full rounded-2xl border border-[var(--color-duo-blue)] bg-white font-bold text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)] disabled:opacity-50"
        >
          {busy === "cert" ? (<><Loader2 className="mr-2 size-4 animate-spin" />上传中...</>) : "提交技能证书"}
        </Button>
      </section>

      {stage.approved && (
        <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-green-ink)]" data-testid="verify-all-done">
          <ShieldCheck className="size-4" /> 三件齐活，系统已自动通过
        </p>
      )}
    </div>
  );
}
