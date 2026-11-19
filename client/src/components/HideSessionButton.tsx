/**
 * @file A close control that pauses dashboard monitoring for one session.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useState } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "../lib/api";
import { announceAction } from "../lib/appEvents";
import { eventBus } from "../lib/eventBus";

export function HideSessionButton({
  sessionId,
  onHidden,
}: {
  sessionId: string;
  onHidden?: () => void;
}) {
  const { t } = useTranslation("common");
  const [pending, setPending] = useState(false);

  return (
    <button
      type="button"
      className="rounded p-1 shrink-0 text-gray-500 hover:text-gray-100 hover:bg-surface-4 focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
      aria-label={t("hideSessionMonitoring")}
      title={t("hideSessionMonitoring")}
      disabled={pending}
      onClick={async (event) => {
        event.stopPropagation();
        setPending(true);
        try {
          const { session } = await api.sessions.hide(sessionId);
          onHidden?.();
          eventBus.publish({
            type: "session_updated",
            data: session,
            timestamp: new Date().toISOString(),
          });
        } catch {
          announceAction(t("hideSessionMonitoringFailed"));
        } finally {
          setPending(false);
        }
      }}
    >
      <X className="w-4 h-4" aria-hidden="true" />
    </button>
  );
}
