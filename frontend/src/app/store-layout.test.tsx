import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";

import { AuthProvider } from "../features/auth";
import { StoreLayout } from "./store-layout";

vi.mock("../features/cart", () => ({ useCart: () => ({ itemCount: 0 }) }));
afterEach(() => vi.unstubAllGlobals());

it("keeps Sign out available when logout and identity revalidation both fail", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ userId: "u1", email: "a@example.com" })),
      )
      .mockRejectedValueOnce(new TypeError("Network unavailable"))
      .mockRejectedValueOnce(new TypeError("Still offline"))
      .mockResolvedValueOnce(new Response(null, { status: 204 })),
  );
  render(
    <AuthProvider>
      <MemoryRouter>
        <StoreLayout />
      </MemoryRouter>
    </AuthProvider>,
  );
  await screen.findByText("a@example.com");
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await screen.findByRole("alert");
  expect(screen.queryByText("a@example.com")).not.toBeInTheDocument();
  const retry = screen.getByRole("button", { name: "Sign out" });
  expect(retry).toBeEnabled();
  fireEvent.click(retry);
  await screen.findByRole("link", { name: "Sign in" });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
