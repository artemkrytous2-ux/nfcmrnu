/**
 * Derived superadmin inbox — one notification per open actionable record.
 * No parallel notification table: processed items leave the feed when their
 * source status changes (connection lead → processed, activation → activated/cancelled).
 */

export const SUPERADMIN_INBOX_FOCUS_EVENT = "nfcmenu-superadmin-inbox-focus";

export type SuperadminInboxKind = "connection_lead" | "activation_request";

export type SuperadminInboxItem = {
  /** Stable unique key for React / dedupe: kind:id */
  key: string;
  kind: SuperadminInboxKind;
  targetId: string;
  title: string;
  subtitle: string;
  createdAt: string;
};

export type SuperadminInboxFocusDetail = {
  kind: SuperadminInboxKind;
  targetId: string;
};

export function inboxItemKey(kind: SuperadminInboxKind, targetId: string) {
  return `${kind}:${targetId}`;
}

export function dispatchSuperadminInboxFocus(detail: SuperadminInboxFocusDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(SUPERADMIN_INBOX_FOCUS_EVENT, { detail }));
}

export function isActivationInboxStatus(status: string) {
  return status === "pending" || status === "processing" || status === "failed";
}
