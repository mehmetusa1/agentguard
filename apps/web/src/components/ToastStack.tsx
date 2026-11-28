"use client";

import { useEffect, useRef } from "react";
import { CheckCircle2, AlertTriangle, ShieldAlert, X } from "lucide-react";

export interface ToastMessage {
  id: string;
  tone: "success" | "warning" | "danger" | "info";
  title: string;
  detail?: string;
}

interface ToastStackProps {
  toast: ToastMessage | null;
  onDismiss: () => void;
}

export function ToastStack({ toast, onDismiss }: ToastStackProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = popoverRef.current;
    if (!el) return;

    if (toast) {
      try {
        if ("showPopover" in el && !el.matches(":popover-open")) {
          el.showPopover();
        }
      } catch {
        // Fallback when Popover API is unavailable
      }

      const nav = document as Document & {
        ariaNotify?: (msg: string, opts?: { priority?: string }) => void;
      };
      if (typeof nav.ariaNotify === "function") {
        nav.ariaNotify(`${toast.title}${toast.detail ? ". " + toast.detail : ""}`);
      }

      const timer = setTimeout(() => {
        if (document.activeElement && el.contains(document.activeElement)) {
          return;
        }
        onDismiss();
      }, 6500);
      return () => clearTimeout(timer);
    } else {
      try {
        if ("hidePopover" in el && el.matches(":popover-open")) {
          el.hidePopover();
        }
      } catch {
        // Ignore
      }
    }
  }, [toast, onDismiss]);

  const toneStyles = {
    success: "border-[#047857] bg-white text-[#064e3b]",
    warning: "border-[#b45309] bg-white text-[#78350f]",
    danger: "border-[#c81e1e] bg-[#c81e1e] text-white",
    info: "border-[#0042a6] bg-[#0042a6] text-white",
  };

  return (
    <div role="region" aria-label="Bildirimler">
      <p className="sr-only-region">Ekran okuyucu bildirimleri</p>
      <div className="sr-only-region" aria-live="assertive">
        {toast ? `${toast.title} ${toast.detail ?? ""}` : ""}
      </div>

      <div
        ref={popoverRef}
        id="agentguard-toast"
        {...({ popover: "manual" } as Record<string, string>)}
        className="ag-toast"
      >
        {toast && (
          <div
            className={`flex items-start gap-3 border-2 p-4 shadow-xl ${toneStyles[toast.tone]}`}
          >
            <div className="mt-0.5 shrink-0">
              {toast.tone === "success" && <CheckCircle2 className="h-5 w-5 text-[#047857]" />}
              {toast.tone === "warning" && <AlertTriangle className="h-5 w-5 text-[#b45309]" />}
              {toast.tone === "danger" && <ShieldAlert className="h-5 w-5 text-white" />}
              {toast.tone === "info" && <CheckCircle2 className="h-5 w-5 text-white" />}
            </div>
            <div className="min-w-0 flex-1 text-sm">
              <p className="font-bold tracking-tight leading-snug">{toast.title}</p>
              {toast.detail && (
                <p className="mt-1 text-xs opacity-90 leading-relaxed">{toast.detail}</p>
              )}
            </div>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Bildirimi kapat"
              className="shrink-0 p-1 opacity-75 transition hover:opacity-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
