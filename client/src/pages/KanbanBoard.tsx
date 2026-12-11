/**
 * @file KanbanBoard.tsx
 * @description Monitored sessions grouped by agent provider or lifecycle status. The view toggle
 * is persisted in localStorage so the user's choice survives reloads. Each
 * column paginates client-side at COLUMN_PAGE_SIZE.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */
/*
 * GENERATED_MAINTAINER_REFERENCE:BEGIN
 *
 * AUTO-GENERATED MAINTAINER REFERENCE — DO NOT EDIT THIS BLOCK BY HAND.
 * It is derived from the current TypeScript AST and repository-area contracts.
 * Regenerate after structural edits so imports, exports, landmarks, and checks stay current.
 *
 * **Module:** client/src/pages/KanbanBoard.tsx
 * **Area:** client page
 * **Responsibility:**
 * Kanban-style board with two views: agents grouped by their AgentStatus
 * (working/waiting/completed/error) or sessions grouped by their SessionStatus
 * (active/completed/error/abandoned). The view toggle is persisted in localStorage so the user's
 * choice survives reloads. Each column paginates client-side at COLUMN_PAGE_SIZE.
 *
 * ## Architectural boundary
 * - Route-level orchestration belongs here: load scoped data, subscribe to live updates, and
 *   compose reusable components.
 * - Server authority remains on the API side; the page may explain or confirm actions but must not
 *   invent authorization rules.
 * - The global data-source scope must flow through shared API helpers so local, all-source, and
 *   selected-source views agree.
 *
 * ## Local dependency edges
 * - `../components/AgentCard` — repository-local contract consumed by this module; review its
 *   exports before changing assumptions here.
 * - `../components/EmptyState` — repository-local contract consumed by this module; review its
 *   exports before changing assumptions here.
 * - `../components/PaletteActionProvider` — repository-local contract consumed by this module;
 *   review its exports before changing assumptions here.
 * - `../components/SessionCard` — repository-local contract consumed by this module; review its
 *   exports before changing assumptions here.
 * - `../components/Skeleton` — repository-local contract consumed by this module; review its
 *   exports before changing assumptions here.
 * - `../hooks/usePageShortcuts` — repository-local contract consumed by this module; review its
 *   exports before changing assumptions here.
 * - `../lib/api` — repository-local contract consumed by this module; review its exports before
 *   changing assumptions here.
 * - `../lib/dataScope` — repository-local contract consumed by this module; review its exports
 *   before changing assumptions here.
 * - `../lib/eventBus` — repository-local contract consumed by this module; review its exports
 *   before changing assumptions here.
 * - `../lib/merge-by-id` — repository-local contract consumed by this module; review its exports
 *   before changing assumptions here.
 * - `../lib/remoteDataEvents` — repository-local contract consumed by this module; review its
 *   exports before changing assumptions here.
 * - `../lib/types` — repository-local contract consumed by this module; review its exports before
 *   changing assumptions here.
 *
 * ## Package dependency edges
 * - `lucide-react` — external package boundary; keep usage within the installed version and the
 *   repository's existing adapter patterns.
 * - `react` — external package boundary; keep usage within the installed version and the
 *   repository's existing adapter patterns.
 * - `react-i18next` — external package boundary; keep usage within the installed version and the
 *   repository's existing adapter patterns.
 *
 * ## Public surface
 * - `KanbanBoard` (function) — exported contract; search downstream imports and tests before
 *   changing its name, shape, or timing.
 *
 * ## Top-level implementation landmarks
 * - `AGENT_COLUMNS` (variable) — top-level declaration that helps orient code review and focused
 *   test selection.
 * - `AGENT_FETCH_STATUSES` (variable) — top-level declaration that helps orient code review and
 *   focused test selection.
 * - `BOARD_VIEWS` (variable) — top-level declaration that helps orient code review and focused test
 *   selection.
 * - `BoardView` (type) — top-level declaration that helps orient code review and focused test
 *   selection.
 * - `Column` (function) — top-level declaration that helps orient code review and focused test
 *   selection.
 * - `COLUMN_PAGE_SIZE` (variable) — top-level declaration that helps orient code review and focused
 *   test selection.
 * - `ColumnHelp` (function) — top-level declaration that helps orient code review and focused test
 *   selection.
 * - `ColumnProps` (interface) — top-level declaration that helps orient code review and focused
 *   test selection.
 * - `KanbanBoard` (function) — top-level declaration that helps orient code review and focused test
 *   selection.
 * - `SESSION_COLUMNS` (variable) — top-level declaration that helps orient code review and focused
 *   test selection.
 * - `VIEW_STORAGE_KEY` (variable) — top-level declaration that helps orient code review and focused
 *   test selection.
 * - `ViewToggle` (function) — top-level declaration that helps orient code review and focused test
 *   selection.
 * - `ViewToggleProps` (interface) — top-level declaration that helps orient code review and focused
 *   test selection.
 *
 * ## React and framework hooks
 * - `useCallback` — lifecycle/state dependency detected in this module; preserve dependency
 *   freshness and cleanup semantics.
 * - `useDataScope` — lifecycle/state dependency detected in this module; preserve dependency
 *   freshness and cleanup semantics.
 * - `useEffect` — lifecycle/state dependency detected in this module; preserve dependency freshness
 *   and cleanup semantics.
 * - `useMemo` — lifecycle/state dependency detected in this module; preserve dependency freshness
 *   and cleanup semantics.
 * - `usePaletteAction` — lifecycle/state dependency detected in this module; preserve dependency
 *   freshness and cleanup semantics.
 * - `useRef` — lifecycle/state dependency detected in this module; preserve dependency freshness
 *   and cleanup semantics.
 * - `useState` — lifecycle/state dependency detected in this module; preserve dependency freshness
 *   and cleanup semantics.
 * - `useSyncExternalStore` — lifecycle/state dependency detected in this module; preserve
 *   dependency freshness and cleanup semantics.
 * - `useTranslation` — lifecycle/state dependency detected in this module; preserve dependency
 *   freshness and cleanup semantics.
 * - `useUrlTab` — lifecycle/state dependency detected in this module; preserve dependency freshness
 *   and cleanup semantics.
 *
 * ## Translation namespaces
 * - `kanban` — visible copy resolves through this namespace; key and interpolation parity applies
 *   to every supported locale.
 *
 * ## Area invariants
 * - Represent loading, empty, partial, error, and refreshed states deliberately; a blank panel is
 *   not an error strategy.
 * - Cancel or ignore stale asynchronous work when parameters, source scope, or component lifetime
 *   changes.
 * - Merge WebSocket deltas without duplicating entities already returned by the REST snapshot.
 * - Keep query parameters and route state shareable when the surrounding router already exposes
 *   that state in URLs.
 * - Use translation keys for visible copy and preserve interpolation tokens across every supported
 *   locale.
 * - Keep expensive derivations memoized only when profiling or dependency stability justifies the
 *   extra contract.
 * - Preserve keyboard focus and useful headings when switching tabs, filters, drawers, or modal
 *   states.
 * - Do not make destructive requests without the confirmation and server-side gate required by the
 *   underlying API.
 * - Use canonical formatting helpers for timestamps, durations, token counts, costs, and provider
 *   labels.
 * - Keep page-level polling and event subscriptions bounded; cleanup must run on unmount and scope
 *   changes.
 *
 * ## Change-review checklist
 * - Read the file header and this generated index before changing code; both describe the intended
 *   ownership boundary.
 * - Trace every local import listed here to distinguish data contracts from presentation helpers
 *   and avoid circular dependencies.
 * - Search every exported symbol before changing its signature; callers may live in tests, route
 *   components, desktop code, or MCP wiring.
 * - Keep observable behavior stable unless the task explicitly requests a behavior change and
 *   includes regression coverage.
 * - Prefer the repository's existing helpers and types over parallel abstractions that encode the
 *   same contract twice.
 * - Keep failure behavior explicit: recoverable local failures should degrade visibly without
 *   hiding actionable diagnostics.
 * - Preserve deterministic ordering for lists, maps, serialized values, snapshots, and generated
 *   output where this module participates.
 * - Treat identifiers, API paths, event names, translation keys, and persisted field names as
 *   compatibility surfaces.
 * - Update the truthful file overview when the module's responsibility changes; never let the
 *   header become historical fiction.
 * - Run the narrowest relevant test first, then the area gate, then the full repository
 *   verification before merging.
 *
 * ## Focused validation
 * - Run `npm run typecheck:client` and resolve failures before widening the verification scope.
 * - Run `npm run test:client` and resolve failures before widening the verification scope.
 * - Run `npm run verify` and resolve failures before widening the verification scope.
 *
 * ## Reference maintenance
 * - Regenerate all tracked references with `node scripts/maintain-typescript-docs.ts --write` .
 * - Check this module without writing via
 *   `node scripts/maintain-typescript-docs.ts --check client/src/pages/KanbanBoard.tsx` .
 * - Prove existing-file edits are comments/trivia only with
 *   `node scripts/verify-typescript-comment-only.ts origin/master` .
 * - Review the regenerated diff: generated structure is evidence, not a substitute for
 *   understanding runtime behavior.
 *
 * GENERATED_MAINTAINER_REFERENCE:END
 */

/* =============================================================================
 * MODULE_GUIDE — extended in-file reference (comments only; safe to read, never executed)
 * =============================================================================
 * **Path:** `/Users/davidnguyen/WebstormProjects/Claude-Code-Agent-Monitor/client/src/pages/KanbanBoard.tsx`
 * **Purpose:** Dashboard module consumed by the React client, MCP tools, or desktop shell depending on deployment mode.
 *
 * ## Design constraints
 * - Local-first: no telemetry leaves the machine unless the user configures webhooks.
 * - Fail-safe hooks path on the server must never block Claude Code; UI mirrors that
 *   philosophy by degrading gracefully (empty states, stale badges, reconnect loops).
 * - Destructive flows stay behind explicit confirmation modals and server-side gates.
 * - Internationalization: user-visible strings belong in i18n JSON, not literals here.
 *
 * ## Remote data & SSH
 * Remote Data Sources let operators aggregate multiple machines. SSH entries describe
 * how to reach a peer dashboard; the global data scope (`dataScope.ts`) narrows every
 * scoped GET via `?sources=`. Health checks and import history surface in Settings.
 *
 * ## Observability
 * Prometheus scrapes `GET /api/metrics` (see `monitoring/`). Grafana ships four
 * provisioned boards (overview, sessions, tools, alerts). Native npm scripts and
 * Docker Compose profiles are documented in `monitoring/README.md`.
 *
 * ## Internal dependencies
 * - `../lib/api`
 * - `../lib/eventBus`
 * - `../components/AgentCard`
 * - `../components/SessionCard`
 * - `../components/EmptyState`
 * - `../components/Skeleton`
 * - `../lib/types`
 *
 * ## Public surface
 * - `KanbanBoard` — exported API; see TSDoc on the symbol for behavior.
 *
 * ## Testing pointers
 * - Prefer colocated `__tests__` with Vitest + Testing Library for UI.
 * - Server contract changes require `npm run test:server` and OpenAPI sync.
 * - MCP edits: `npm run mcp:typecheck` and `npm run mcp:build`.
 *
 * ## Related docs
 * - `ARCHITECTURE.md` — hooks → API → SQLite → WebSocket → UI pipeline.
 * - `docs/API.md` — REST reference.
 * - `.claude/skills/file-headers/` — mandatory `@author` header policy.
 * ============================================================================= */
/* -----------------------------------------------------------------------------
 * EXPORT CATALOG — quick index of symbols defined below (documentation only).
 * -----------------------------------------------------------------------------
 * **KanbanBoard**
 *   Part of this module's public contract. Downstream imports should treat
 *   the signature and return type as stable unless release notes say otherwise.
 *   When behavior changes, update the `@file` overview and relevant tests.
 *
 * ----------------------------------------------------------------------------- */

import { useRef, useEffect, useState, useCallback, useMemo, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Columns3, ChevronDown, HelpCircle, ListX } from "lucide-react";
import { api } from "../lib/api";
import { announceAction } from "../lib/appEvents";
import { useUrlTab } from "../hooks/usePageShortcuts";
import { usePaletteAction } from "../components/PaletteActionProvider";
import { useDataScope } from "../lib/dataScope";
import { eventBus } from "../lib/eventBus";
import { isRemoteDataRefreshMessage } from "../lib/remoteDataEvents";
import { mergeFreshestById } from "../lib/merge-by-id";
import { SessionCard } from "../components/SessionCard";
import { EmptyState } from "../components/EmptyState";
import { CardSkeleton } from "../components/Skeleton";
import { SESSION_STATUS_CONFIG, effectiveSessionStatus } from "../lib/types";
import type { EffectiveSessionStatus, Session, WSMessage } from "../lib/types";
import { LIFECYCLE_PROVIDER_IDS, providerLabel } from "../lib/session-providers";

/** Board views in render order — also the order `1`/`2` and `[`/`]` address them. */
const BOARD_VIEWS = ["agents", "sessions"] as const;
/** Which board is shown: agents or sessions. */
type BoardView = (typeof BOARD_VIEWS)[number];

const PROVIDER_COLUMNS = ["claude", "cursor", "codex", ...LIFECYCLE_PROVIDER_IDS] as const;
const BOARD_REQUEST_LIMIT = 10000;

/**
 * Columns of the Sessions board, in display order. The waiting column is derived on the client from
 * active sessions that are waiting for input.
 */
const SESSION_COLUMNS: EffectiveSessionStatus[] = [
  "active",
  "waiting",
  "completed",
  "error",
  "abandoned",
];
/** Cards shown per column before a "show more" button; each click reveals this many more. */
const COLUMN_PAGE_SIZE = 10;
/** localStorage key mirroring the last chosen board, used when the URL does not name one. */
const VIEW_STORAGE_KEY = "kanban-board-view";
/** localStorage keys holding the user's column order, one per board. */
const COLUMN_ORDER_KEYS: Record<BoardView, string> = {
  agents: "kanban-column-order-agents",
  sessions: "kanban-column-order-sessions",
};

/** Read a stored column order; anything unreadable or malformed falls back to the default order. */
function readColumnOrder(view: BoardView): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(COLUMN_ORDER_KEYS[view]) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((key): key is string => typeof key === "string")
      : [];
  } catch {
    return [];
  }
}

/** Group monitored sessions by provider or by their effective lifecycle status. */
export function KanbanBoard() {
  const { t } = useTranslation("kanban");
  const [dataScope] = useDataScope();
  // URL-backed so the palette and shared links can open either board directly;
  // `kanban-board-view` still mirrors the last choice for an unqualified visit.
  const [view, setViewState] = useUrlTab(BOARD_VIEWS, "agents", {
    param: "view",
    storageKey: VIEW_STORAGE_KEY,
  });
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const requestSequence = useRef(0);
  const [expanded, setExpanded] = useState<Record<string, number>>({});
  /** User-chosen column order per board; keys not listed keep their default order, after the listed ones. */
  const [columnOrder, setColumnOrder] = useState<Record<BoardView, string[]>>(() => ({
    agents: readColumnOrder("agents"),
    sessions: readColumnOrder("sessions"),
  }));
  /** Column being dragged, kept in a ref so the drop handler never depends on dataTransfer. */
  const draggingColumn = useRef<string | null>(null);

  /** Switch boards and reset each column's "show more" pagination. */
  const setView = useCallback(
    (next: BoardView) => {
      setViewState(next);
      setExpanded({}); // reset per-column pagination when switching views
    },
    [setViewState]
  );

  const load = useCallback(async () => {
    const sequence = ++requestSequence.current;
    try {
      const results = await Promise.all(
        SESSION_COLUMNS.filter((status) => status !== "waiting").map(async (status) => {
          const params = { status, limit: BOARD_REQUEST_LIMIT, monitoring: true };
          const first = await api.sessions.list({
            ...params,
            include_transient: status === "active",
          });
          const pages = [first.sessions];
          for (
            let offset = BOARD_REQUEST_LIMIT;
            offset < first.total;
            offset += BOARD_REQUEST_LIMIT
          ) {
            const page = await api.sessions.list({ ...params, offset });
            pages.push(page.sessions);
          }
          return pages.flat();
        })
      );
      if (sequence === requestSequence.current) {
        setSessions(mergeFreshestById(...results));
      }
    } catch (error) {
      console.warn("Kanban refresh failed", error);
    } finally {
      if (sequence === requestSequence.current) setLoading(false);
    }
  }, [dataScope]);

  usePaletteAction("page.refresh", () => {
    void load();
  });

  useEffect(() => {
    setLoading(true);
    void load();
    return () => {
      requestSequence.current++;
    };
  }, [load]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    function schedule() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(load, 300);
    }
    const unsubscribe = eventBus.subscribe((msg: WSMessage) => {
      if (
        isRemoteDataRefreshMessage(msg) ||
        msg.type === "session_created" ||
        msg.type === "session_updated" ||
        msg.type === "monitoring.updated" ||
        msg.type === "new_event"
      ) {
        schedule();
      }
    });
    const unsubscribeConnection = eventBus.onConnection(() => {
      if (eventBus.connected) schedule();
    });
    return () => {
      unsubscribe();
      unsubscribeConnection();
      if (timer) clearTimeout(timer);
    };
  }, [load]);

  const columns = useMemo(() => {
    const byActivity = [...sessions].sort(
      (a, b) =>
        Date.parse(b.last_activity || b.started_at) - Date.parse(a.last_activity || a.started_at)
    );
    const ordered =
      view === "agents"
        ? PROVIDER_COLUMNS.map((provider) => ({
            key: provider,
            filter: { provider },
            label: provider === "claude" ? "Claude Code" : providerLabel(provider),
            color: "text-gray-200",
            dot: "",
            pulse: false,
            help: undefined,
            items: byActivity.filter((session) => (session.provider ?? "claude") === provider),
          })).filter((column) => column.items.length || loading)
        : SESSION_COLUMNS.map((status) => {
            const config = SESSION_STATUS_CONFIG[status];
            return {
              key: status,
              filter: { status },
              label: t(config.labelKey),
              color: config.color,
              dot: config.dot,
              pulse: status === "active" || status === "waiting",
              help: t(`tooltip.session.${status}`),
              items: byActivity.filter((session) => effectiveSessionStatus(session) === status),
            };
          });
    // Sort is stable, so columns the user never moved keep their default relative order.
    const rank = new Map<string, number>(columnOrder[view].map((key, index) => [key, index]));
    return ordered.sort(
      (a, b) =>
        (rank.get(a.key) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.key) ?? Number.MAX_SAFE_INTEGER)
    );
  }, [columnOrder, loading, sessions, t, view]);

  /** Move the dragged column to the drop target's position and remember the new order. */
  const reorderColumns = useCallback(
    (fromKey: string, toKey: string) => {
      draggingColumn.current = null;
      if (fromKey === toKey) return;
      const moved: string[] = columns.map((column) => column.key).filter((key) => key !== fromKey);
      moved.splice(moved.indexOf(toKey), 0, fromKey);
      // Columns hidden right now (empty agent lanes) keep their place at the end of the stored order.
      const hidden = [
        ...columnOrder[view],
        ...(view === "agents" ? PROVIDER_COLUMNS : SESSION_COLUMNS),
      ]
        .filter((key) => !moved.includes(key))
        .filter((key, index, all) => all.indexOf(key) === index);
      const next = [...moved, ...hidden];
      setColumnOrder((prev) => ({ ...prev, [view]: next }));
      try {
        localStorage.setItem(COLUMN_ORDER_KEYS[view], JSON.stringify(next));
      } catch {
        // A full or blocked localStorage only costs the order on the next reload.
      }
    },
    [columnOrder, columns, view]
  );
  const total = sessions.length;
  const subtitle = t("sessionCount", { count: total });

  const wsConnected = useSyncExternalStore(eventBus.onConnection, () => eventBus.connected);

  const Header = (
    <div className="flex flex-wrap items-center justify-between gap-3 mb-8">
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-9 h-9 rounded-xl bg-accent/15 flex items-center justify-center flex-shrink-0">
          <Columns3 className="w-4.5 h-4.5 text-accent" />
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-lg font-semibold text-gray-100 truncate">{t("title")}</h1>
            {wsConnected ? (
              <span className="flex items-center gap-1.5 text-[11px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse-dot" />
                {t("common:live")}
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-[11px] text-gray-400 bg-gray-500/10 border border-gray-500/20 px-2 py-0.5 rounded-full">
                <span className="w-1.5 h-1.5 rounded-full bg-gray-400" />
                {t("common:offline")}
              </span>
            )}
          </div>
          <p className="text-xs text-gray-500 truncate">{subtitle}</p>
        </div>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <ViewToggle view={view} onChange={setView} />
        <button onClick={load} className="btn-ghost flex-shrink-0">
          <RefreshCw className="w-4 h-4" /> {t("common:refresh")}
        </button>
      </div>
    </div>
  );

  if (!loading && total === 0) {
    return (
      <div className="animate-fade-in flex flex-col min-h-[60vh]">
        {Header}
        <div className="flex-1 flex items-center justify-center">
          <EmptyState
            icon={Columns3}
            title={t("noSessions")}
            description={t("noSessionsDesc")}
            action={
              <button onClick={load} className="btn-primary">
                <RefreshCw className="w-4 h-4" /> {t("common:refresh")}
              </button>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="animate-fade-in">
      {Header}

      <div className="flex gap-4 min-h-[600px] overflow-x-auto pb-4 -mx-8 px-8">
        {columns.map(({ key, filter, label, color, dot, pulse, help, items }) => {
          const limit = expanded[key] || COLUMN_PAGE_SIZE;
          return (
            <Column
              key={key}
              columnKey={key}
              onDragStartColumn={(dragged) => {
                draggingColumn.current = dragged;
              }}
              onDropColumn={(target) => {
                if (draggingColumn.current) reorderColumns(draggingColumn.current, target);
              }}
              onDragEndColumn={() => {
                draggingColumn.current = null;
              }}
              label={label}
              color={color}
              dotClass={dot}
              pulse={pulse}
              count={items.length}
              emptyLabel={t("noSessionsInColumn")}
              tooltip={help}
              canClear={!loading && items.length > 0}
              onClear={async () => {
                const { hidden_ids } = await api.sessions.hideColumn(filter);
                const hidden = new Set(hidden_ids);
                requestSequence.current++;
                setSessions((rows) => rows.filter((row) => !hidden.has(row.id)));
                eventBus.publish({
                  type: "monitoring.updated",
                  data: { hidden_count: hidden.size },
                  timestamp: new Date().toISOString(),
                });
              }}
              remaining={Math.max(0, items.length - limit)}
              onShowMore={() =>
                setExpanded((prev) => ({ ...prev, [key]: limit + COLUMN_PAGE_SIZE }))
              }
            >
              {loading && items.length === 0
                ? Array.from({ length: 3 }, (_, index) => <CardSkeleton key={index} />)
                : items.slice(0, limit).map((session) => (
                    <SessionCard
                      key={session.id}
                      session={session}
                      statusDisplay={view === "sessions" ? "dot" : "badge"}
                      onHidden={() => {
                        requestSequence.current++;
                        setSessions((rows) => rows.filter((row) => row.id !== session.id));
                      }}
                    />
                  ))}
            </Column>
          );
        })}
      </div>
    </div>
  );
}

/** Props for {@link ViewToggle}. */
interface ViewToggleProps {
  /** Board currently shown. */
  view: BoardView;
  /** Called with the board the user picks. */
  onChange: (next: BoardView) => void;
}

/** Segmented control switching between the Agents and Sessions boards. */
function ViewToggle({ view, onChange }: ViewToggleProps) {
  const { t } = useTranslation("kanban");
  const baseClass =
    "px-3 py-1.5 text-xs font-medium transition-colors first:rounded-l-lg last:rounded-r-lg";
  const activeClass = "bg-accent/15 text-accent";
  const inactiveClass = "text-gray-400 hover:text-gray-200 hover:bg-surface-3";

  return (
    <div
      role="tablist"
      aria-label={t("viewToggle.agents") + " / " + t("viewToggle.sessions")}
      className="inline-flex border border-border rounded-lg overflow-hidden bg-surface-2"
    >
      <button
        type="button"
        role="tab"
        aria-selected={view === "agents"}
        onClick={() => onChange("agents")}
        className={`${baseClass} ${view === "agents" ? activeClass : inactiveClass}`}
      >
        {t("viewToggle.agents")}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === "sessions"}
        onClick={() => onChange("sessions")}
        className={`${baseClass} border-l border-border ${
          view === "sessions" ? activeClass : inactiveClass
        }`}
      >
        {t("viewToggle.sessions")}
      </button>
    </div>
  );
}

/** Props for {@link Column}. */
interface ColumnProps {
  /** Stable column id (provider or status), carried through the drag. */
  columnKey: string;
  /** Records which column a header drag started on. */
  onDragStartColumn: (key: string) => void;
  /** Called with this column's key when a dragged column is dropped on it. */
  onDropColumn: (targetKey: string) => void;
  /** Called when a header drag ends without a drop, so a cancelled drag leaves nothing pending. */
  onDragEndColumn: () => void;
  label: string;
  /** Accent color class for the column header. */
  color: string;
  /** Class for the status dot in the header. */
  dotClass: string;
  /** Whether the status dot pulses (live statuses such as working). */
  pulse: boolean;
  /** Total cards in the column, shown in the header. */
  count: number;
  /** Text shown when the column has no cards. */
  emptyLabel: string;
  /** Multi-line description rendered in a tooltip when the user hovers
   *  the column's help icon. Pass an empty string to suppress the icon. */
  tooltip?: string;
  canClear: boolean;
  onClear: () => Promise<void>;
  /** Cards not yet revealed; the "show more" button is hidden at 0. */
  remaining: number;
  /** Reveals the next page of cards. */
  onShowMore: () => void;
  /** The visible cards. */
  children: React.ReactNode;
}

/**
 * One Kanban column: header with status dot, title, count, and an optional help tooltip, then the
 * cards, an empty message, and a "show more" button when more cards remain.
 */
function Column({
  columnKey,
  onDragStartColumn,
  onDropColumn,
  onDragEndColumn,
  label,
  color,
  dotClass,
  pulse,
  count,
  emptyLabel,
  tooltip,
  canClear,
  onClear,
  remaining,
  onShowMore,
  children,
}: ColumnProps) {
  const { t } = useTranslation("kanban");
  const [clearing, setClearing] = useState(false);
  const clearTitle = t("clearColumnTitle", { column: label });
  const childrenArray = Array.isArray(children) ? children : children ? [children] : [];
  const hasChildren = childrenArray.length > 0;

  return (
    <section
      aria-label={label}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }}
      onDrop={(event) => {
        event.preventDefault();
        onDropColumn(columnKey);
      }}
      className="bg-surface-1 rounded-xl border border-border p-3 flex flex-col flex-shrink-0 w-72"
    >
      <div
        draggable
        title={t("dragColumn")}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          // Chrome only starts a drag when some data is set; the ref is the real source of truth.
          event.dataTransfer.setData("text/plain", columnKey);
          onDragStartColumn(columnKey);
        }}
        onDragEnd={onDragEndColumn}
        className="flex items-center gap-2 mb-4 px-1 cursor-grab active:cursor-grabbing"
      >
        {dotClass && (
          <span
            className={`w-2 h-2 rounded-full ${dotClass} ${pulse ? "animate-pulse-dot" : ""}`}
          />
        )}
        <h2 className={`text-xs font-semibold ${color}`}>{label}</h2>
        {tooltip && <ColumnHelp text={tooltip} />}
        <span className="ml-auto text-[11px] text-gray-600 bg-surface-3 px-2 py-0.5 rounded-full">
          {count}
        </span>
        <button
          type="button"
          title={clearTitle}
          aria-label={clearTitle}
          disabled={!canClear || clearing}
          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[11px] text-gray-400 hover:bg-surface-4 hover:text-gray-100 focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40"
          onClick={async () => {
            setClearing(true);
            try {
              await onClear();
            } catch {
              announceAction(t("clearColumnFailed"));
            } finally {
              setClearing(false);
            }
          }}
        >
          <ListX className="h-3.5 w-3.5" aria-hidden="true" />
          {t("clearColumn")}
        </button>
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto">
        {hasChildren ? (
          <>
            {children}
            {remaining > 0 && (
              <button
                onClick={onShowMore}
                className="w-full py-2 text-[11px] text-gray-500 hover:text-gray-300 flex items-center justify-center gap-1 transition-colors"
              >
                <ChevronDown className="w-3 h-3" />
                {t("common:showMore", { count: remaining })}
              </button>
            )}
          </>
        ) : (
          <div className="flex items-center justify-center h-24 text-xs text-gray-600">
            {emptyLabel}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * Help icon + tooltip for a Kanban column header. Hover or focus shows a
 * multi-line description explaining what the column lists and what the
 * status means in lifecycle terms. Keyboard-focusable for accessibility.
 */
function ColumnHelp({ text }: { text: string }) {
  const [show, setShow] = useState(false);
  // Anchor positioning to the column header so the tooltip stays in-page on
  // the leftmost columns (where a centered tooltip would clip on narrow
  // viewports). We always anchor left-aligned to the trigger.
  const triggerRef = useRef<HTMLSpanElement>(null);

  return (
    <span
      ref={triggerRef}
      className="relative inline-flex items-center cursor-help"
      tabIndex={0}
      role="img"
      aria-label={text}
      onMouseEnter={() => setShow(true)}
      onMouseLeave={() => setShow(false)}
      onFocus={() => setShow(true)}
      onBlur={() => setShow(false)}
    >
      <HelpCircle className="w-3 h-3 text-gray-500 hover:text-gray-300 transition-colors" />
      {show && (
        <span
          role="tooltip"
          className="absolute left-0 top-full mt-1.5 w-64 px-3 py-2 text-[11px] leading-relaxed text-gray-200 bg-surface-3 border border-border rounded-md shadow-xl z-50 pointer-events-none whitespace-pre-line"
        >
          {text}
        </span>
      )}
    </span>
  );
}
