/**
 * @file Verifies provider lanes, status lanes, and hide/resume behavior on the Kanban page.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { eventBus } from "../../lib/eventBus";
import type { Session } from "../../lib/types";
import { KanbanBoard } from "../KanbanBoard";

const { list, hide, hideColumn } = vi.hoisted(() => ({
  list: vi.fn(),
  hide: vi.fn(),
  hideColumn: vi.fn(),
}));
vi.mock("../../lib/api", () => ({ api: { sessions: { list, hide, hideColumn } } }));

const started = "2026-11-18T09:00:00.000Z";
const base = { cwd: null, model: null, ended_at: null, metadata: null, started_at: started };
const running: Session = {
  ...base,
  id: "h1",
  name: "Hermes running",
  provider: "hermes",
  status: "active",
};
const sessions: Session[] = [
  running,
  { ...base, id: "h2", name: "Hermes completed", provider: "hermes", status: "completed" },
  { ...base, id: "w1", name: "WorkBuddy finished", provider: "workbuddy", status: "completed" },
  {
    ...base,
    id: "ag1",
    name: "Antigravity desktop session",
    provider: "antigravity",
    status: "completed",
  },
  {
    ...base,
    id: "d1",
    name: "DSH waiting",
    provider: "dsh",
    status: "active",
    awaiting_input_since: started,
    awaiting_reason: "notification",
  },
];

it("places all sessions of an agent together and returns a hidden session after new activity", async () => {
  let hidden = false;
  list.mockImplementation(async ({ status, monitoring }) => {
    expect(monitoring).toBe(true);
    const rows = sessions.filter(
      (session) => session.status === status && (!hidden || session.id !== "h1")
    );
    return { sessions: rows, total: rows.length };
  });
  hide.mockImplementation(async (id) => {
    expect(id).toBe("h1");
    hidden = true;
    return { session: { ...running, monitor_hidden: true } };
  });

  render(
    <MemoryRouter initialEntries={["/kanban?view=agents"]}>
      <KanbanBoard />
    </MemoryRouter>
  );
  const hermes = await screen.findByRole("region", { name: "Hermes" });
  expect(within(hermes).getByText("Hermes running")).toBeInTheDocument();
  expect(within(hermes).getByText("Hermes completed")).toBeInTheDocument();
  expect(within(hermes).getAllByRole("img", { name: "Hermes" })).toHaveLength(2);
  expect(
    within(screen.getByRole("region", { name: "Antigravity" })).getByText(
      "Antigravity desktop session"
    )
  ).toBeInTheDocument();
  expect(
    within(screen.getByRole("region", { name: "WorkBuddy" })).getByText("WorkBuddy finished")
  ).toBeInTheDocument();
  expect(
    within(screen.getByRole("region", { name: "DSH" })).getByText("DSH waiting")
  ).toBeInTheDocument();

  fireEvent.click(
    within(hermes).getAllByRole("button", { name: "Hide session until it has new activity" })[0]!
  );
  await waitFor(() => expect(screen.queryByText("Hermes running")).not.toBeInTheDocument());
  expect(screen.getByText("Hermes completed")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("tab", { name: "Session status" }));
  expect(
    within(screen.getByRole("region", { name: "Waiting" })).getByText("DSH waiting")
  ).toBeInTheDocument();
  const completed = within(screen.getByRole("region", { name: "Completed" }));
  expect(completed.getByText("Hermes completed")).toBeInTheDocument();
  expect(completed.getByRole("img", { name: "Hermes" })).toBeInTheDocument();
  expect(completed.getByRole("img", { name: "WorkBuddy" })).toBeInTheDocument();
  expect(completed.getByRole("img", { name: "Antigravity" })).toBeInTheDocument();
  expect(screen.getByRole("region", { name: "Abandoned" })).toBeInTheDocument();
  expect(screen.queryByText("Hermes running")).not.toBeInTheDocument();

  hidden = false;
  act(() => {
    eventBus.publish({ type: "session_updated", data: running, timestamp: started });
  });
  expect(
    await within(screen.getByRole("region", { name: "Active" })).findByText("Hermes running")
  ).toBeInTheDocument();
});

it("reorders columns by dragging a column header and remembers the order", async () => {
  list.mockImplementation(async ({ status }) => ({
    sessions: sessions.filter((session) => session.status === status),
    total: sessions.filter((session) => session.status === status).length,
  }));

  const { unmount } = render(
    <MemoryRouter initialEntries={["/kanban?view=agents"]}>
      <KanbanBoard />
    </MemoryRouter>
  );
  await screen.findByRole("region", { name: "Hermes" });
  const order = () =>
    screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"));
  expect(order()).toEqual(["Hermes", "WorkBuddy", "Antigravity", "DSH"]);

  const drag = (from: string, to: string) => {
    const source = within(screen.getByRole("region", { name: from })).getByTitle(
      "Drag to reorder columns"
    );
    const target = screen.getByRole("region", { name: to });
    fireEvent.dragStart(source, { dataTransfer: { setData: vi.fn(), effectAllowed: "" } });
    fireEvent.drop(target, { dataTransfer: { dropEffect: "" } });
  };

  drag("DSH", "Hermes");
  expect(order()).toEqual(["DSH", "Hermes", "WorkBuddy", "Antigravity"]);
  expect(localStorage.getItem("kanban-column-order-agents")).toBe(
    JSON.stringify([
      "dsh",
      "hermes",
      "workbuddy",
      "antigravity",
      "claude",
      "cursor",
      "codex",
      "codebuddy",
    ])
  );

  // The order survives a reload.
  unmount();
  render(
    <MemoryRouter initialEntries={["/kanban?view=agents"]}>
      <KanbanBoard />
    </MemoryRouter>
  );
  await screen.findByRole("region", { name: "DSH" });
  expect(order()).toEqual(["DSH", "Hermes", "WorkBuddy", "Antigravity"]);
  expect(screen.queryByRole("region", { name: "Claude Code" })).not.toBeInTheDocument();

  // The Sessions board has its own order.
  fireEvent.click(screen.getByRole("tab", { name: "Session status" }));
  drag("Abandoned", "Active");
  expect(order()).toEqual(["Abandoned", "Active", "Waiting", "Completed", "Error"]);
  expect(localStorage.getItem("kanban-column-order-sessions")).toBe(
    JSON.stringify(["abandoned", "active", "waiting", "completed", "error"])
  );
});

it("clears sessions beyond the first page in either board view", async () => {
  const hermes = Array.from({ length: 12 }, (_, i) => ({ ...running, id: "hermes-" + i }));
  let rows: Session[] = [...hermes, ...sessions.filter((session) => session.provider === "dsh")];
  list.mockImplementation(async ({ status }) => ({
    sessions: rows.filter((session) => session.status === status),
    total: rows.filter((session) => session.status === status).length,
  }));
  hideColumn.mockImplementation(async (filter) => {
    const matches = rows.filter(
      (session) =>
        filter.provider === session.provider ||
        (filter.status === "waiting" && session.awaiting_input_since)
    );
    const hiddenIds = matches.map((session) => session.id);
    rows = rows.filter((session) => !hiddenIds.includes(session.id));
    return { hidden_ids: hiddenIds };
  });

  render(
    <MemoryRouter initialEntries={["/kanban?view=agents"]}>
      <KanbanBoard />
    </MemoryRouter>
  );
  const column = await screen.findByRole("region", { name: "Hermes" });
  expect(within(column).getByText("Show more (2 remaining)")).toBeInTheDocument();
  fireEvent.click(
    within(column).getByRole("button", { name: "Clear all sessions in Hermes until new activity" })
  );
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Hermes" })).not.toBeInTheDocument()
  );
  expect(hideColumn).toHaveBeenCalledWith({ provider: "hermes" });
  expect(screen.getByText("DSH waiting")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("tab", { name: "Session status" }));
  const waiting = screen.getByRole("region", { name: "Waiting" });
  expect(within(waiting).getByText("DSH waiting")).toBeInTheDocument();
  fireEvent.click(
    within(waiting).getByRole("button", {
      name: "Clear all sessions in Waiting until new activity",
    })
  );
  await waitFor(() => expect(screen.queryByText("DSH waiting")).not.toBeInTheDocument());
  expect(hideColumn).toHaveBeenLastCalledWith({ status: "waiting" });
});
