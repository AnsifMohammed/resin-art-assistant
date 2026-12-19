import { useMemo } from "react";
import { toast as sonner, type ExternalToast } from "sonner";
import { isDndActive } from "../../lib/dndState.ts";

/**
 * Toast API used by the older pages and RealtimeContext.
 * Rendered by the app-wide sonner <Toaster /> (see main.tsx), so every toast
 * shares the new design. Suppresses incoming alert toasts when DND is active
 * (notifications are still recorded in the bell list).
 */

export type ToastVariant = "success" | "error" | "info" | "warning";

export interface ToastOptions {
  title: string;
  description?: string;
  variant?: ToastVariant;
  /** ms; 0 = sticky. Default 4000 (errors 6000). */
  duration?: number;
  action?: { label: string; onClick: () => void };
  /** Explicit user-initiated action feedback bypasses DND suppression. */
  bypassDnd?: boolean;
}

type ToastId = string | number;

interface ToastApi {
  toast: (opts: ToastOptions) => ToastId;
  dismiss: (id: ToastId) => void;
}

function showToast(opts: ToastOptions): ToastId {
  if (!opts.bypassDnd && opts.variant !== "error" && isDndActive()) {
    return "suppressed-dnd";
  }
  const variant = opts.variant ?? "info";
  const duration = opts.duration ?? (variant === "error" ? 6000 : 4000);
  const options: ExternalToast = { duration: duration === 0 ? Number.POSITIVE_INFINITY : duration };
  if (opts.description) options.description = opts.description;
  if (opts.action) {
    const { label, onClick } = opts.action;
    options.action = { label, onClick: () => onClick() };
  }
  return sonner[variant](opts.title, options);
}

export function useToast(): ToastApi {
  return useMemo(() => ({ toast: showToast, dismiss: (id: ToastId) => void sonner.dismiss(id) }), []);
}
