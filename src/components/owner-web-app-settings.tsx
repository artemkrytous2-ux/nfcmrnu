"use client";

import { useState } from "react";
import { DishPhoto } from "@/components/dish-photo";
import { panelBtnGhostClass, panelFieldClass } from "@/components/admin-ui";
import { menuPhotoUrl } from "@/lib/photos";

export type OwnerWebAppSettingsProps = {
  savedName: string;
  venueName: string;
  iconPath: string;
  storage: "ready" | "missing";
  onSaveName: (name: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  onSaveIcon: (file: File) => Promise<{ ok: true; path?: string } | { ok: false; message: string }>;
  onDeleteIcon: () => Promise<{ ok: true } | { ok: false; message: string }>;
};

/** Web / PWA name & icon settings (content only — parent owns section chrome). */
export function OwnerWebAppSettings({
  savedName,
  venueName,
  iconPath,
  storage,
  onSaveName,
  onSaveIcon,
  onDeleteIcon,
}: OwnerWebAppSettingsProps) {
  const [name, setName] = useState(savedName);
  const [nameSource, setNameSource] = useState(savedName);
  const [notice, setNotice] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const unavailable = storage === "missing";
  const previewName = name.trim() || venueName.trim() || "Приложение";
  const previewSrc = iconPath ? menuPhotoUrl(iconPath) : "/icons/icon-192.png";

  if (savedName !== nameSource) {
    setNameSource(savedName);
    setName(savedName);
  }

  const saveName = async () => {
    setBusy(true);
    const result = await onSaveName(name);
    setBusy(false);
    if (!result.ok) {
      setNotice({ tone: "error", text: result.message });
      return;
    }
    setNotice({ tone: "success", text: "Название приложения сохранено" });
  };

  const uploadIcon = async (file: File | undefined) => {
    if (!file || busy) return;
    setNotice(null);
    setBusy(true);
    const result = await onSaveIcon(file);
    setBusy(false);
    if (!result.ok) {
      setNotice({ tone: "error", text: result.message });
      return;
    }
    setNotice({ tone: "success", text: "Иконка сохранена" });
  };

  const removeIcon = async () => {
    if (busy) return;
    setNotice(null);
    setBusy(true);
    const result = await onDeleteIcon();
    setBusy(false);
    if (!result.ok) {
      setNotice({ tone: "error", text: result.message });
      return;
    }
    setNotice({
      tone: "success",
      text: "Иконка удалена. На экране будет стандартная иконка NFCMENU.",
    });
  };

  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-sm leading-6 text-muted">
        Название и иконка для экрана «Домой» этого заведения. Пустое название означает название
        заведения. Своя иконка обрезается по центру до квадрата. Пока её нет, используется
        стандартная иконка NFCMENU.
      </p>
      <div className="flex items-center gap-4 rounded-2xl border border-line bg-background p-4">
        <DishPhoto src={previewSrc} alt="" className="size-16 shrink-0 rounded-2xl" sizes="64px" />
        <div className="min-w-0">
          <p className="text-xs text-muted">На экране «Домой»</p>
          <p className="mt-1 truncate text-base font-medium">{previewName}</p>
        </div>
      </div>
      <div className="grid gap-2">
        <label className="text-sm" htmlFor="pwa-app-name">
          Название приложения
        </label>
        <input
          id="pwa-app-name"
          value={name}
          maxLength={40}
          disabled={unavailable || busy}
          onChange={(event) => {
            setName(event.target.value.slice(0, 40));
            setNotice(null);
          }}
          className={panelFieldClass}
          placeholder={venueName || "Название на экране"}
        />
        <p className="text-xs text-muted">{name.trim().length} из 40</p>
      </div>
      {unavailable ? (
        <p className="panel-danger-text text-sm" role="alert">
          Сохранение приложения пока недоступно. Обновление базы ещё не применено.
        </p>
      ) : null}
      {notice ? (
        <p
          className={`text-sm ${notice.tone === "error" ? "panel-danger-text" : "text-accent"}`}
          role={notice.tone === "error" ? "alert" : "status"}
        >
          {notice.text}
        </p>
      ) : null}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <button
          type="button"
          onClick={() => void saveName()}
          disabled={busy || unavailable || name.trim() === savedName}
          className="panel-btn panel-btn-primary"
        >
          {busy ? "Сохраняем…" : "Сохранить название"}
        </button>
        <IconPicker
          label={iconPath ? "Заменить иконку" : "Загрузить иконку"}
          busy={busy}
          disabled={unavailable}
          onFile={(file) => void uploadIcon(file)}
        />
        {iconPath ? (
          <button
            type="button"
            onClick={() => void removeIcon()}
            disabled={busy || unavailable}
            className={panelBtnGhostClass}
          >
            Удалить иконку
          </button>
        ) : null}
      </div>
    </div>
  );
}

function IconPicker({
  label,
  busy,
  onFile,
  disabled = false,
}: {
  label: string;
  busy: boolean;
  onFile: (file: File | undefined) => void;
  disabled?: boolean;
}) {
  const locked = busy || disabled;
  return (
    <label
      className={`inline-flex h-12 cursor-pointer items-center justify-center rounded-full bg-foreground px-6 text-sm font-medium text-background ${
        locked ? "pointer-events-none opacity-60" : ""
      }`}
    >
      {busy ? "Загружаем…" : label}
      <input
        type="file"
        accept="image/*"
        disabled={locked}
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.currentTarget.value = "";
          onFile(file);
        }}
      />
    </label>
  );
}
