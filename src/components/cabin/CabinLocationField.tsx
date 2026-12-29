"use client";

/**
 * UI 第 2 刀抽离：对话舱地点操作区（精确定位/门牌/地图选点/纯线上/常用地址）。
 * 状态仍由 AiDemandCabin 持有，本组件只收值+回调；data-testid 与文案逐字保留。
 * 纯线上场景隐藏定位/地图/常用地址等线下无关项（仅留状态行与纯线上开关）。
 */
import dynamic from "next/dynamic";
import { Map as MapIcon, MapPin, Monitor } from "lucide-react";
import { maskPublicArea } from "@/lib/demand/public-area";

const MapViewLazy = dynamic(() => import("@/components/shared/MapView"), {
  ssr: false,
  loading: () => <div className="flex h-full items-center justify-center rounded-2xl bg-[var(--color-duo-polar)] text-xs text-[var(--color-duo-wolf)]">地图加载中…（也可直接输入商圈）</div>,
});

export interface CabinSavedAddress {
  id: string;
  label: string;
  public_area: string;
}

interface CabinLocationFieldProps {
  onlineOnly: boolean;
  draftArea: string;
  exactAddress: string;
  onExactAddressChange: (v: string) => void;
  onLocate: () => void;
  mapOpen: boolean;
  onToggleMap: () => void;
  onToggleOnlineOnly: (v: boolean) => void;
  geoPoint: { lat: number; lng: number } | null;
  onGeoPoint: (p: { lat: number; lng: number }) => void;
  isAuthed?: boolean;
  addressBook: CabinSavedAddress[];
  onPickSaved: (id: string) => void;
  addrLabel: string;
  onAddrLabelChange: (v: string) => void;
  onSaveAddress: () => void;
  addrMsg?: string | null;
}

export default function CabinLocationField(props: CabinLocationFieldProps) {
  const { onlineOnly, draftArea, exactAddress, onExactAddressChange, onLocate, mapOpen, onToggleMap, onToggleOnlineOnly, geoPoint, onGeoPoint, isAuthed = true, addressBook, onPickSaved, addrLabel, onAddrLabelChange, onSaveAddress, addrMsg } = props;
  return (
    <div className="mt-2" data-testid="address-panel">
      <p className="text-xs text-[var(--color-duo-wolf)]">
        {onlineOnly ? "纯线上远程交付 · 不限距离" : `大厅只看脱敏商圈：${maskPublicArea(exactAddress || draftArea)} · 精确门牌仅成交后服务方可见`}
      </p>
      {!onlineOnly && (
        <input
          aria-label="精确门牌（仅成交后服务方可见）"
          data-testid="exact-address-input"
          value={exactAddress}
          onChange={(e) => onExactAddressChange(e.target.value)}
          placeholder="精确门牌（仅成交后服务方可见，如 幸福家园3号楼2单元802室）"
          className="mt-2 min-h-[48px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3.5 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
        />
      )}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {!onlineOnly && (
          <>
            <button
              type="button"
              onClick={() => void onLocate()}
              data-testid="locate-current-btn"
              className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-blue-mist)] px-3.5 text-xs font-bold text-[var(--color-duo-blue-ink)] hover:brightness-105"
            >
              <MapPin className="mr-1 inline size-4" aria-hidden="true" />一键当前定位
            </button>
            <button
              type="button"
              aria-pressed={mapOpen}
              onClick={onToggleMap}
              data-testid="map-pick-toggle"
              className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-3.5 text-xs font-bold text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)]"
            >
              <MapIcon className="mr-1 inline size-4" aria-hidden="true" />地图选点
            </button>
          </>
        )}
        <button
          type="button"
          role="switch"
          aria-checked={onlineOnly}
          onClick={() => onToggleOnlineOnly(!onlineOnly)}
          data-testid="online-only-toggle"
          className={`inline-flex min-h-[44px] items-center rounded-full px-3.5 text-xs font-bold shadow-sm ${
            onlineOnly
              ? "bg-[var(--color-duo-green)] text-neutral-900"
              : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
          }`}
        >
          <Monitor className="mr-1 inline size-4" aria-hidden="true" />纯线上远程交付{onlineOnly ? " ✓" : ""}
        </button>
      </div>
      {geoPoint && !onlineOnly && (
        <p className="mt-1.5 text-[11px] text-[var(--color-duo-wolf)]" data-testid="geo-point-readout">
          已选坐标 {geoPoint.lat.toFixed(4)}, {geoPoint.lng.toFixed(4)}（发布时随单落库算距离）
        </p>
      )}
      {mapOpen && !onlineOnly && (
        <div className="mt-2">
          <div className="h-[220px] overflow-hidden rounded-2xl border border-[var(--color-duo-swan)]">
            <MapViewLazy
              className="h-full w-full"
              focus={geoPoint ?? undefined}
              dots={geoPoint ? [{ id: "pick", position: geoPoint, hot: 1, category: "选点" }] : []}
              onMapClick={(p) => onGeoPoint(p)}
            />
          </div>
          <p className="mt-1 text-[11px] text-[var(--color-duo-wolf)]">点地图任意位置即设为服务地点；地图加载慢/失败时直接输入商圈名同样可用。</p>
        </div>
      )}
      {isAuthed && !onlineOnly && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {addressBook.length > 0 && (
            <select
              aria-label="选择常用地址"
              data-testid="saved-address-select"
              defaultValue=""
              onChange={(e) => onPickSaved(e.target.value)}
              className="min-h-[44px] rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs text-[var(--color-duo-eel)]"
            >
              <option value="" disabled>选择常用地址</option>
              {addressBook.map((a) => (
                <option key={a.id} value={a.id}>{a.label} · {a.public_area}</option>
              ))}
            </select>
          )}
          <input
            aria-label="常用地址备注名"
            value={addrLabel}
            onChange={(e) => onAddrLabelChange(e.target.value)}
            placeholder="备注名（家/公司…）"
            className="min-h-[44px] min-w-0 flex-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-base sm:max-w-44"
          />
          <button
            type="button"
            onClick={() => void onSaveAddress()}
            data-testid="save-address-btn"
            className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-3.5 text-xs font-bold text-neutral-900 shadow-sm hover:brightness-105"
          >
            存为常用地址
          </button>
        </div>
      )}
      {addrMsg && (
        <p className="mt-1.5 text-xs text-[var(--color-duo-blue-ink)]" role="status">{addrMsg}</p>
      )}
    </div>
  );
}
