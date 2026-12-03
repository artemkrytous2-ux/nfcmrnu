import type { ButtonHTMLAttributes, ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/** Shared class tokens for /admin and /superadmin (see globals.css `.panel-*`). */

export const panelShellClass =
  "panel-shell mx-auto w-full max-w-[1100px] overflow-x-hidden px-4 pt-[max(1.25rem,env(safe-area-inset-top))] pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-8";

export const panelShellWideClass =
  "panel-shell mx-auto grid w-full max-w-6xl gap-6 overflow-x-hidden px-4 py-6 sm:gap-6 sm:px-8 sm:py-10";

export const panelH1Class = "panel-h1";
export const panelLeadClass = "panel-lead";
export const panelEyebrowClass = "panel-eyebrow";
export const panelSectionTitleClass = "panel-section-title";
export const panelBodyClass = "panel-body";
export const panelMutedClass = "panel-muted";
export const panelLabelClass = "panel-label";
export const panelFieldClass = "panel-field";
export const panelTextareaClass = "panel-textarea";
export const panelSelectClass = "panel-field";
export const panelBtnPrimaryClass = "panel-btn panel-btn-primary";
export const panelBtnGhostClass = "panel-btn panel-btn-ghost";
export const panelBtnAccentOutlineClass = "panel-btn panel-btn-accent-outline";
export const panelBtnDangerClass = "panel-btn panel-btn-ghost panel-btn-danger";
export const panelChipClass = "panel-chip";
export const panelCardClass = "panel-card";
export const panelCardFlushClass = "panel-card panel-card-flush";
export const panelNestedClass = "panel-nested";
export const panelDangerTextClass = "panel-danger-text";
export const panelOkTextClass = "panel-ok-text";
export const panelCollapseTriggerClass = "panel-collapse-trigger";
export const panelCollapseBodyClass = "panel-collapse-body";

/** @deprecated alias — prefer panelFieldClass */
export const fieldClass = panelFieldClass;

export function PanelCard({
  children,
  className = "",
  flush = false,
}: {
  children: ReactNode;
  className?: string;
  flush?: boolean;
}) {
  return (
    <section className={`${flush ? panelCardFlushClass : panelCardClass} ${className}`.trim()}>
      {children}
    </section>
  );
}

export function PanelCollapseHeader({
  title,
  subtitle,
  open,
  onToggle,
  controlsId,
  trailing,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  open: boolean;
  onToggle: () => void;
  controlsId?: string;
  trailing?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controlsId}
      onClick={onToggle}
      className={panelCollapseTriggerClass}
    >
      <span className="min-w-0 flex-1 text-left">
        <span className="panel-section-title block">{title}</span>
        {subtitle ? <span className="panel-muted mt-1 block">{subtitle}</span> : null}
      </span>
      {trailing}
      <ChevronDown
        className={`size-5 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`}
        aria-hidden
      />
    </button>
  );
}

export function PanelNotice({
  tone,
  children,
  role,
}: {
  tone: "error" | "success" | "muted";
  children: ReactNode;
  role?: "alert" | "status";
}) {
  const className =
    tone === "error" ? panelDangerTextClass : tone === "success" ? panelOkTextClass : panelMutedClass;
  return (
    <p className={`${className} text-sm leading-6`} role={role}>
      {children}
    </p>
  );
}

export function PanelPrimaryButton({
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...props} className={`${panelBtnPrimaryClass} ${className}`.trim()} />;
}
