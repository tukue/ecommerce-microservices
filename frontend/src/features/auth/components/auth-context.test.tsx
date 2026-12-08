import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useSession } from "./auth-context";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function Probe() {
  const { loading, session, login } = useSession();
  return (
    <div>
      <span>{loading ? "loading" : (session?.email ?? "signed out")}</span>
      <button onClick={() => void login("new", "password")}>Sign in</button>
    </div>
  );
}
describe("AuthProvider", () => {
  it("loads an existing session", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ userId: "u", email: "u@example.com" }),
            { status: 200 },
          ),
        ),
    );
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    expect(screen.getByText("loading")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText("u@example.com")).toBeInTheDocument(),
    );
  });
  it("settles signed out after an expired session", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("{}", { status: 401 })),
    );
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText("signed out")).toBeInTheDocument(),
    );
  });
});

function sessionResponse(email = "u@example.com") {
  return new Response(JSON.stringify({ userId: email, email }), {
    status: 200,
  });
}

describe("session recovery when returning to a tab", () => {
  it("hides stale identity, coalesces activation events, and detects sign-out", async () => {
    let resolve!: (response: Response) => void;
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(sessionResponse())
      .mockImplementationOnce(
        () =>
          new Promise<Response>((done) => {
            resolve = done;
          }),
      );
    vi.stubGlobal("fetch", fetch);
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await screen.findByText("u@example.com");
    fireEvent.focus(window);
    fireEvent(document, new Event("visibilitychange"));
    expect(screen.queryByText("u@example.com")).not.toBeInTheDocument();
    expect(screen.getByText("loading")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
    await act(async () => resolve(new Response("{}", { status: 401 })));
    expect(screen.getByText("signed out")).toBeInTheDocument();
  });

  it("loads the new account when the shared session cookie changes", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(sessionResponse())
        .mockResolvedValueOnce(sessionResponse("other@example.com")),
    );
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await screen.findByText("u@example.com");
    fireEvent.focus(window);
    await screen.findByText("other@example.com");
    expect(screen.queryByText("u@example.com")).not.toBeInTheDocument();
  });

  it("clears stale identity on network failure and recovers on the next focus", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(sessionResponse())
      .mockRejectedValueOnce(new TypeError("Network unavailable"))
      .mockResolvedValueOnce(sessionResponse());
    vi.stubGlobal("fetch", fetch);
    const { unmount } = render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );
    await screen.findByText("u@example.com");
    fireEvent.focus(window);
    await screen.findByText("signed out");
    fireEvent.focus(window);
    await screen.findByText("u@example.com");
    unmount();
    fireEvent.focus(window);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});

it("ignores a stale session check after a newer sign-in", async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(sessionResponse())
      .mockImplementationOnce(
        () =>
          new Promise<Response>((done) => {
            resolve = done;
          }),
      )
      .mockResolvedValueOnce(sessionResponse("new@example.com")),
  );
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  await screen.findByText("u@example.com");
  fireEvent.focus(window);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  await screen.findByText("new@example.com");
  await act(async () => resolve(sessionResponse()));
  expect(screen.getByText("new@example.com")).toBeInTheDocument();
});

function TransitionProbe() {
  const { session, loading, logoutRetryable, login, logout } = useSession();
  return (
    <>
      <span>{loading ? "loading" : "idle"}</span>
      {logoutRetryable && <span>retry sign out</span>}
      <span>{session?.email ?? "signed out"}</span>
      <button onClick={() => void login("new", "password").catch(() => {})}>
        Sign in
      </button>
      <button onClick={() => void logout().catch(() => {})}>Sign out</button>
    </>
  );
}

describe("authentication transitions", () => {
  it.each([
    ["Sign in", true],
    ["Sign in", false],
    ["Sign out", true],
  ] as const)(
    "clears the old identity while %s is pending (success: %s)",
    async (action, succeeds) => {
      let resolve!: (response: Response) => void;
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(sessionResponse())
        .mockImplementationOnce(
          () =>
            new Promise<Response>((done) => {
              resolve = done;
            }),
        );
      vi.stubGlobal("fetch", fetch);
      render(
        <AuthProvider>
          <TransitionProbe />
        </AuthProvider>,
      );
      await screen.findByText("u@example.com");

      fireEvent.click(screen.getByRole("button", { name: action }));
      expect(screen.getByText("loading")).toBeInTheDocument();
      expect(screen.getByText("signed out")).toBeInTheDocument();
      expect(screen.queryByText("u@example.com")).not.toBeInTheDocument();
      fireEvent.focus(window);
      expect(fetch).toHaveBeenCalledTimes(2);

      await act(async () =>
        resolve(
          !succeeds
            ? new Response("{}", { status: 500 })
            : action === "Sign in"
              ? sessionResponse("new@example.com")
              : new Response(null, { status: 204 }),
        ),
      );
      expect(screen.getByText("idle")).toBeInTheDocument();
      expect(
        screen.getByText(
          succeeds && action === "Sign in" ? "new@example.com" : "signed out",
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText("u@example.com")).not.toBeInTheDocument();
    },
  );
});

it("invalidates an old session check between tab activations", async () => {
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("visible");
  let stale!: (response: Response) => void;
  let fresh!: (response: Response) => void;
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(sessionResponse())
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          stale = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          fresh = resolve;
        }),
    );
  vi.stubGlobal("fetch", fetch);
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  await screen.findByText("u@example.com");
  fireEvent.focus(window);
  visibility.mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  visibility.mockReturnValue("visible");
  fireEvent(document, new Event("visibilitychange"));
  fireEvent.focus(window);
  expect(fetch).toHaveBeenCalledTimes(3);
  await act(async () => stale(sessionResponse()));
  expect(screen.getByText("loading")).toBeInTheDocument();
  expect(screen.queryByText("u@example.com")).not.toBeInTheDocument();
  await act(async () => fresh(sessionResponse("other@example.com")));
  expect(screen.getByText("other@example.com")).toBeInTheDocument();
});

it.each(["u@example.com", "other@example.com"])(
  "revalidates the cookie after failed sign-out and allows retry for %s",
  async (owner) => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(sessionResponse())
      .mockRejectedValueOnce(new TypeError("Network unavailable"))
      .mockResolvedValueOnce(sessionResponse(owner))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    render(
      <AuthProvider>
        <TransitionProbe />
      </AuthProvider>,
    );
    await screen.findByText("u@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByText("loading")).toBeInTheDocument();
    expect(screen.getByText("signed out")).toBeInTheDocument();
    await screen.findByText("retry sign out");
    await screen.findByText(owner);
    expect(screen.getByText("idle")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByText("idle");
    expect(screen.getByText("signed out")).toBeInTheDocument();
    expect(screen.queryByText("retry sign out")).not.toBeInTheDocument();
  },
);

it("keeps sign-out retryable with identity hidden if revalidation also fails", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(sessionResponse())
    .mockRejectedValueOnce(new TypeError("Network unavailable"))
    .mockRejectedValueOnce(new TypeError("Still offline"))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  render(
    <AuthProvider>
      <TransitionProbe />
    </AuthProvider>,
  );
  await screen.findByText("u@example.com");
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await screen.findByText("retry sign out");
  await screen.findByText("idle");
  expect(screen.getByText("signed out")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  await screen.findByText("idle");
  expect(screen.queryByText("retry sign out")).not.toBeInTheDocument();
});
