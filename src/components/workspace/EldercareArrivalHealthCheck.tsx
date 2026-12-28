"use client";

/**
 * 高龄陪伴/陪诊「到场健康初态互认」勾选条（第 5 刀）：
 * - 仅当订单属陪诊/照护类标识（eldercare-arrival 纯核分类）时渲染，非陪诊订单零感知返回 null；
 * - 必勾非侵入性初态确认（意识清醒、行动平稳），可选随手拍 1 张现场环境照（复用 uploadPhotoWithRetry）；
 * - 状态经 onChange 回抛父级：随到场推进请求体上行（eldercareHealthConfirmed / eldercareArrivalPhotoUrl）。
 */
import { useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import { ELDERCARE_HEALTH_CONFIRM_TEXT, isEldercareCompanionOrder } from "@/base/contracts/eldercare-arrival";
import { uploadPhotoWithRetry } from "@/lib/upload";

export interface EldercareArrivalHealthValue {
  confirmed: boolean;
  photoUrl: string | null;
}

export default function EldercareArrivalHealthCheck(props: {
  demandId: string;
  title?: string | null;
  category?: string | null;
  disabled?: boolean;
  onChange: (v: EldercareArrivalHealthValue) => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const elder = isEldercareCompanionOrder({ title: props.title, category: props.category });
  if (!elder) return null;

  const notify = (nextConfirmed: boolean, nextPhoto: string | null) => {
    setConfirmed(nextConfirmed);
    setPhotoUrl(nextPhoto);
    props.onChange({ confirmed: nextConfirmed, photoUrl: nextPhoto });
  };

  const onPickPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploading(true);
    setUploadErr("");
    try {
      const url = await uploadPhotoWithRetry(file, props.demandId);
      notify(confirmed, url);
    } catch {
      setUploadErr("现场照上传失败，可不传照片直接勾选确认到场。");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="mt-3 space-y-2 rounded-2xl bg-[var(--color-duo-blue-mist)] px-3.5 py-3" data-testid="eldercare-health-check">
      <p className="text-sm font-bold text-[var(--color-duo-eel)]">长辈到场健康初态互认（陪诊/照护单必勾）</p>
      <label className="flex min-h-[44px] cursor-pointer items-start gap-2 text-sm leading-6 text-[var(--color-duo-eel)]">
        <input
          type="checkbox"
          data-testid="eldercare-health-confirm"
          className="mt-1 size-5 shrink-0 accent-[var(--color-duo-green)]"
          checked={confirmed}
          disabled={props.disabled}
          onChange={(e) => notify(e.target.checked, photoUrl)}
        />
        <span>{ELDERCARE_HEALTH_CONFIRM_TEXT}</span>
      </label>
      {photoUrl ? (
        <div className="flex items-center gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element -- 现场留照预览 */}
          <img src={photoUrl} alt="到场现场照" className="h-16 w-16 rounded-xl object-cover" />
          <button
            type="button"
            data-testid="eldercare-photo-remove"
            disabled={props.disabled}
            onClick={() => notify(confirmed, null)}
            className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-sm font-bold text-[var(--color-duo-eel)] disabled:opacity-50"
          >
            <X className="size-4" aria-hidden="true" />移除照片
          </button>
        </div>
      ) : (
        <div>
          <button
            type="button"
            data-testid="eldercare-photo-btn"
            disabled={props.disabled || uploading}
            onClick={() => fileRef.current?.click()}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-eel)] disabled:opacity-50"
          >
            <Camera className="size-4" aria-hidden="true" />
            {uploading ? "上传中…" : "随手拍 1 张现场照（可选）"}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            aria-label="到场现场照"
            onChange={(e) => void onPickPhoto(e)}
          />
          {uploadErr && (
            <p className="mt-1 text-xs font-medium text-amber-800" role="alert">{uploadErr}</p>
          )}
        </div>
      )}
    </div>
  );
}
