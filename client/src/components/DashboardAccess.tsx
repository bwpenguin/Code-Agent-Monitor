/**
 * @file Checks dashboard credentials and renders a token form when required.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { checkDashboardAccess, dashboardToken, rememberDashboardToken } from "../lib/api";

type Access = "checking" | "authorized" | "token" | "unavailable";

export function DashboardAccess({ children }: { children: ReactNode }) {
  const { t } = useTranslation("dashboard");
  const [access, setAccess] = useState<Access>("checking");
  const [attempt, setAttempt] = useState(0);
  const [token, setToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<"invalid" | "unavailable" | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void checkDashboardAccess(dashboardToken(), controller.signal).then(
      (authorized) => {
        if (!controller.signal.aborted) setAccess(authorized ? "authorized" : "token");
      },
      () => {
        if (!controller.signal.aborted) setAccess("unavailable");
      }
    );
    return () => controller.abort();
  }, [attempt]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = token.trim();
    if (!candidate || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      if (await checkDashboardAccess(candidate)) {
        rememberDashboardToken(candidate);
        setToken("");
        setAccess("authorized");
      } else {
        setError("invalid");
      }
    } catch {
      setError("unavailable");
    } finally {
      setSubmitting(false);
    }
  }

  if (access === "authorized") return children;

  const form = access === "token";
  return (
    <main className="flex min-h-dvh items-center justify-center bg-surface-1 px-5 py-10 text-gray-100">
      <section aria-labelledby="dashboard-access-title" className="w-full max-w-sm card p-6 sm:p-8">
        <h1 id="dashboard-access-title" className="text-xl font-semibold">
          {form ? t("access.title") : t("access.dashboard")}
        </h1>
        {form ? (
          <form onSubmit={submit} className="mt-5 space-y-4">
            <p className="text-sm leading-relaxed text-gray-400">{t("access.instructions")}</p>
            <div>
              <label htmlFor="dashboard-token" className="mb-1.5 block text-sm font-medium">
                {t("access.token")}
              </label>
              <input
                id="dashboard-token"
                type="password"
                autoComplete="off"
                spellCheck={false}
                required
                value={token}
                disabled={submitting}
                aria-invalid={error === "invalid"}
                aria-describedby={error ? "dashboard-access-error" : undefined}
                onChange={(event) => {
                  setToken(event.target.value);
                  setError(null);
                }}
                className="input w-full"
              />
            </div>
            {error && (
              <p id="dashboard-access-error" role="alert" className="text-sm text-red-400">
                {t(error === "invalid" ? "access.invalid" : "access.unavailable")}
              </p>
            )}
            <button
              type="submit"
              disabled={!token.trim() || submitting}
              className="btn-primary w-full justify-center disabled:opacity-50"
            >
              {t(submitting ? "access.checking" : "access.connect")}
            </button>
          </form>
        ) : (
          <>
            <p role="status" className="mt-3 text-sm text-gray-400">
              {t(access === "checking" ? "access.checking" : "access.unavailable")}
            </p>
            {access === "unavailable" && (
              <button
                type="button"
                className="btn-primary mt-4"
                onClick={() => {
                  setAccess("checking");
                  setAttempt((value) => value + 1);
                }}
              >
                {t("access.retry")}
              </button>
            )}
          </>
        )}
      </section>
    </main>
  );
}
