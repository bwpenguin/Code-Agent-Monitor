/**
 * @file Covers the dashboard token prompt and credential verification.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardAccess } from "../DashboardAccess";
import { checkDashboardAccess, dashboardToken, rememberDashboardToken } from "../../lib/api";

vi.mock("../../lib/api", () => ({
  checkDashboardAccess: vi.fn(),
  dashboardToken: vi.fn(),
  rememberDashboardToken: vi.fn(),
}));

describe("dashboard token entry", () => {
  const check = vi.mocked(checkDashboardAccess);
  const stored = vi.mocked(dashboardToken);
  const remember = vi.mocked(rememberDashboardToken);

  beforeEach(() => {
    vi.resetAllMocks();
    stored.mockReturnValue(null);
  });

  it("prompts for a token, keeps a rejected token unsaved, and opens the intended page after verification", async () => {
    check.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(
      <DashboardAccess>
        <p>Requested board</p>
      </DashboardAccess>
    );
    const input = await screen.findByLabelText("Access token");
    expect(input).toHaveAttribute("type", "password");
    expect(screen.queryByText("Requested board")).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: "incorrect" } });
    fireEvent.click(screen.getByRole("button", { name: "Open dashboard" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That token is invalid");
    expect(remember).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "  verified-fixture  " } });
    fireEvent.click(screen.getByRole("button", { name: "Open dashboard" }));
    expect(await screen.findByText("Requested board")).toBeInTheDocument();
    expect(check).toHaveBeenLastCalledWith("verified-fixture");
    expect(remember).toHaveBeenCalledOnce();
    expect(remember).toHaveBeenCalledWith("verified-fixture");
  });

  it("uses an existing credential on the initial check", async () => {
    stored.mockReturnValue("saved-fixture");
    check.mockResolvedValueOnce(true);
    render(
      <DashboardAccess>
        <p>Requested board</p>
      </DashboardAccess>
    );
    expect(await screen.findByText("Requested board")).toBeInTheDocument();
    expect(check).toHaveBeenCalledWith("saved-fixture", expect.any(AbortSignal));
    expect(screen.queryByLabelText("Access token")).not.toBeInTheDocument();
  });

  it("offers retry when the server cannot verify access", async () => {
    check.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(true);
    render(
      <DashboardAccess>
        <p>Requested board</p>
      </DashboardAccess>
    );
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.queryByLabelText("Access token")).not.toBeInTheDocument();
    fireEvent.click(retry);
    expect(await screen.findByText("Requested board")).toBeInTheDocument();
  });
});
