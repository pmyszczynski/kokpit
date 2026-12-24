import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, within, waitFor } from "@testing-library/react";
import type { KokpitConfig, Service } from "@/config/schema";
import { pushMock, refreshMock, resetNavigationMock } from "@/test/mocks/navigation";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, refresh: refreshMock }),
}));

interface StubServiceFormProps {
  service: Service | null;
  existingGroups: string[];
  onSave: (service: Service) => void;
  onClose: () => void;
}

vi.mock("@/components/ServiceForm", () => ({
  default: ({ service, existingGroups, onSave, onClose }: StubServiceFormProps) => (
    <div data-testid="service-form-stub">
      <div data-testid="service-form-stub-props">
        {JSON.stringify({ service, existingGroups })}
      </div>
      <button onClick={() => onSave({ name: "NewSvc", url: "http://new.local" })}>
        StubSave
      </button>
      {service && (
        <button onClick={() => onSave({ ...service, name: "RenamedSvc" })}>
          StubRename
        </button>
      )}
      <button onClick={onClose}>StubClose</button>
    </div>
  ),
}));

vi.mock("@/components/SessionManager", () => ({
  default: () => <div data-testid="session-manager" />,
}));

import SettingsPanel from "@/components/SettingsPanel";

type LegacyServiceFixture = Service;

function makeConfig(
  overrides: Partial<Omit<KokpitConfig, "services" | "service_tiles">> & {
    services?: LegacyServiceFixture[];
  } = {}
): KokpitConfig {
  const legacyServices = overrides.services ?? [
    { name: "Jellyfin", url: "http://jellyfin.local", group: "Media" },
    { name: "Portainer", url: "http://portainer.local" },
  ];
  const services = legacyServices.map((service, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    name: service.name,
    ...(service.url ? { launch_url: service.url } : {}),
  }));
  const service_tiles = legacyServices.map((service, index) => ({
    id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    service_id: services[index].id,
    ...(service.group ? { group: service.group } : {}),
    ...(service.size ? { size: service.size } : {}),
    ...(service.footprint ? { footprint: service.footprint } : {}),
    ...(service.widget ? { widget: service.widget } : {}),
  }));
  return {
    schema_version: 2,
    auth: { enabled: true, session_ttl_hours: 24 },
    appearance: { theme: "dark", custom_css: "" },
    layout: { columns: 4, row_height: 120 },
    ...overrides,
    services,
    service_tiles,
  };
}

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: () => Promise.resolve(body) } as Response;
}

// Common reset/cleanup shared by every describe below; describes that need
// extra setup (fetch stubs, theme reset, fake timers) add their own
// beforeEach/afterEach on top of this one.
beforeEach(() => {
  resetNavigationMock();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SettingsPanel - tab switching", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ enabled: false, secret: "S", qrCode: "data:x" })));
  });

  it("shows the Appearance section by default", () => {
    render(<SettingsPanel config={makeConfig()} />);
    expect(screen.getByText("Appearance", { selector: "h2" })).toBeInTheDocument();
  });

  it("switches to the Layout section when the Layout tab is clicked", () => {
    render(<SettingsPanel config={makeConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Layout" }));
    expect(screen.getByText("Layout", { selector: "h2" })).toBeInTheDocument();
    expect(screen.queryByText("Appearance", { selector: "h2" })).not.toBeInTheDocument();
  });

  it("switches to the Services section when the Services tab is clicked", () => {
    render(<SettingsPanel config={makeConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    expect(screen.getByText("Services", { selector: "h2" })).toBeInTheDocument();
  });
});

describe("SettingsPanel - appearance tab", () => {
  beforeEach(() => {
    document.documentElement.dataset.theme = "";
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("selecting a theme updates document.documentElement.dataset.theme", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    render(<SettingsPanel config={makeConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "light" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(screen.getByRole("button", { name: "light" })).toHaveClass("theme-option--active");
  });

  it("updates the custom CSS textarea", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    render(<SettingsPanel config={makeConfig()} />);
    const textarea = screen.getByPlaceholderText(".service-tile { border-radius: 0; }");
    fireEvent.change(textarea, { target: { value: ".foo { color: red; }" } });
    expect(textarea).toHaveValue(".foo { color: red; }");
  });

  it("saves appearance settings, shows Saved, then reverts to idle after 2s", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} />);

    fireEvent.click(screen.getByRole("button", { name: "light" }));
    fireEvent.change(screen.getByPlaceholderText(".service-tile { border-radius: 0; }"), {
      target: { value: ".x{}" },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ appearance: { theme: "light", custom_css: ".x{}" } }),
      })
    );
    expect(screen.getByRole("button", { name: "Saved ✓" })).toBeInTheDocument();
    expect(refreshMock).toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("sends the page snapshot revision and advances it after a successful save", async () => {
    const response = (revision: string) => ({
      ok: true,
      status: 200,
      headers: new Headers({ "X-Config-Revision": revision }),
      json: () => Promise.resolve({}),
    }) as Response;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response("revision-after-first-save"))
      .mockResolvedValueOnce(response("revision-after-second-save"));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} initialRevision="initial-revision" />);

    const saveButton = screen.getByRole("button", { name: "Save" });
    await act(async () => { fireEvent.click(saveButton); });
    fireEvent.change(screen.getByPlaceholderText(".service-tile { border-radius: 0; }"), {
      target: { value: ".second-save {}" },
    });
    await act(async () => { fireEvent.click(saveButton); });

    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toEqual(
      expect.objectContaining({ "If-Match": "initial-revision", "X-Kokpit-Request": "1" })
    );
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toEqual(
      expect.objectContaining({ "If-Match": "revision-after-first-save" })
    );
  });

  it("omits If-Match when an embedded panel has no initial revision", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} />);

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });

    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).not.toHaveProperty("If-Match");
  });

  it("clamps out-of-range appearance numerics into their documented ranges before saving", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} />);

    // Typed/pasted values the browser doesn't enforce against min/max.
    fireEvent.change(screen.getByLabelText("Card blur (px)"), { target: { value: "999" } });
    fireEvent.change(screen.getByLabelText("Image blur (px)"), { target: { value: "250" } });
    fireEvent.change(screen.getByLabelText("Brightness (0–1)"), { target: { value: "9" } });
    fireEvent.change(screen.getByLabelText("Overlay opacity (0–1)"), { target: { value: "-3" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });

    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.appearance.card_blur).toBe(40); // 0–40
    expect(body.appearance.background.blur).toBe(100); // 0–100
    expect(body.appearance.background.brightness).toBe(1); // 0–1
    expect(body.appearance.background.opacity).toBe(0); // 0–1 (clamped up from -3)
  });

  it("omits blank/zero card_blur as unset but preserves a genuine background 0", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} />);

    // card_blur 0 means "opaque cards" (unset), NOT a sent numeric 0.
    fireEvent.change(screen.getByLabelText("Card blur (px)"), { target: { value: "0" } });
    // A background field of 0, by contrast, is a real value and must survive
    // as numeric 0 rather than being dropped as empty.
    fireEvent.change(screen.getByLabelText("Overlay opacity (0–1)"), { target: { value: "0" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });

    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.appearance).not.toHaveProperty("card_blur"); // 0 → unset (opaque)
    expect(body.appearance.background.opacity).toBe(0); // genuine 0 preserved
    expect(body.appearance.background).not.toHaveProperty("blur"); // blank → omitted
  });
});

describe("SettingsPanel - layout tab", () => {
  it("describes fixed application-owned geometry without override inputs", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    render(<SettingsPanel config={makeConfig({ layout: { columns: 6, row_height: 150 } })} />);
    fireEvent.click(screen.getByRole("button", { name: "Layout" }));
    expect(screen.getByText(/108 × 60 px units with an 8 px gap/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Columns")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Row height (px)")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });
});

describe("SettingsPanel - auth tab / TOTP", () => {
  it("treats a canonical zero idle timeout as persistent sign-in", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ enabled: false, secret: "S", qrCode: "d" })));
    render(<SettingsPanel config={makeConfig({ auth: { enabled: true, session_idle_timeout_hours: 0 } })} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Auth" })); });

    expect(screen.getByRole("checkbox", { name: "Stay signed in" })).toBeChecked();
    expect(screen.getByLabelText("Sign out after inactivity (hours)")).toBeDisabled();
  });

  it("hides signed-in device controls when authentication is effectively disabled", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ enabled: false, secret: "S", qrCode: "d" })));
    render(<SettingsPanel config={makeConfig({ auth: { enabled: false } })} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Auth" })); });

    expect(screen.queryByTestId("session-manager")).not.toBeInTheDocument();
  });

  it("normalizes the saved inactivity timeout to the server value", async () => {
    const fetchMock = vi.fn((url: string) => Promise.resolve(
      url === "/api/settings"
        ? jsonResponse({ auth: { enabled: true, session_idle_timeout_hours: 1 } })
        : jsonResponse({ enabled: false, secret: "S", qrCode: "d" })
    ));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig({ auth: { enabled: true, session_idle_timeout_hours: 2 } })} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Auth" })); });

    fireEvent.change(screen.getByLabelText("Sign out after inactivity (hours)"), { target: { value: "1.8" } });
    fireEvent.change(screen.getByLabelText("Current password", { selector: "#auth-policy-password" }), { target: { value: "mypassword" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });

    await waitFor(() => expect(screen.getByLabelText("Sign out after inactivity (hours)")).toHaveValue(1));
  });

  it("blocks a same-render policy edit while its save is pending", async () => {
    let resolveSettings!: (response: Response) => void;
    const settingsResponse = new Promise<Response>((resolve) => { resolveSettings = resolve; });
    const fetchMock = vi.fn((url: string) =>
      url === "/api/settings"
        ? settingsResponse
        : Promise.resolve(jsonResponse({ enabled: false, secret: "S", qrCode: "d" }))
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig({ auth: { enabled: true, session_idle_timeout_hours: 2 } })} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Auth" })); });

    const timeoutInput = screen.getByLabelText("Sign out after inactivity (hours)");
    fireEvent.change(timeoutInput, { target: { value: "1.8" } });
    fireEvent.change(screen.getByLabelText("Current password", { selector: "#auth-policy-password" }), { target: { value: "mypassword" } });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      // The ref guard runs before React can render disabled controls.
      fireEvent.change(timeoutInput, { target: { value: "9" } });
    });
    expect(timeoutInput).toBeDisabled();
    await act(async () => { resolveSettings(jsonResponse({ auth: { enabled: true, session_idle_timeout_hours: 1 } })); });

    await waitFor(() => expect(timeoutInput).toHaveValue(1));
  });

  it("saves the persistent session policy with a fresh password and clears it on success", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ enabled: false, secret: "S", qrCode: "d" }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Auth" })); });

    fireEvent.change(screen.getByLabelText("Current password", { selector: "#auth-policy-password" }), { target: { value: "mypassword" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });

    expect(fetchMock).toHaveBeenCalledWith("/api/settings", expect.objectContaining({
      method: "PATCH",
      headers: expect.objectContaining({ "X-Kokpit-Request": "1" }),
      body: JSON.stringify({ auth: { enabled: true, session_idle_timeout_hours: 0 }, auth_password: "mypassword" }),
    }));
    expect(screen.getByLabelText("Current password", { selector: "#auth-policy-password" })).toHaveValue("");
  });

  it("shows the backend policy error", async () => {
    const fetchMock = vi.fn((url: string) => Promise.resolve(
      url === "/api/settings" ? jsonResponse({ error: "Invalid password" }, false) : jsonResponse({ enabled: false, secret: "S", qrCode: "d" })
    ));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Auth" })); });

    fireEvent.change(screen.getByLabelText("Current password", { selector: "#auth-policy-password" }), { target: { value: "wrong" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid password");
  });

  it("shows the setup form when TOTP is not enabled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ enabled: false, secret: "SECRET123", qrCode: "data:image/png;base64,xx" }))
    );
    render(<SettingsPanel config={makeConfig()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Auth" }));
    });
    expect(screen.getByText("SECRET123")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enable 2FA" })).toBeInTheDocument();
  });

  it("shows the enabled state when TOTP is already enabled", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ enabled: true })));
    render(<SettingsPanel config={makeConfig()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Auth" }));
    });
    expect(screen.getByText(/2FA is/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disable 2FA" })).toBeInTheDocument();
  });

  it("enables 2FA after entering a 6-digit code", async () => {
    const fetchMock = vi.fn();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ enabled: false, secret: "SECRET123", qrCode: "data:x" })
    );
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    fetchMock.mockResolvedValueOnce(jsonResponse({ enabled: true }));
    vi.stubGlobal("fetch", fetchMock);

    render(<SettingsPanel config={makeConfig()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Auth" }));
    });

    fireEvent.change(screen.getByLabelText("Verification code"), {
      target: { value: "123456" },
    });
    fireEvent.change(screen.getByLabelText("Current password", { selector: "#totp-password" }), {
      target: { value: "mypassword" },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Enable 2FA" }));
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/auth/totp/setup",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ secret: "SECRET123", code: "123456", password: "mypassword" }),
      })
    );
    expect(screen.getByText(/2FA enabled successfully/)).toBeInTheDocument();
    expect(screen.getByText(/2FA is/)).toBeInTheDocument();
  });

  it("disables 2FA after confirming the current password and code", async () => {
    const fetchMock = vi.fn();
    fetchMock.mockResolvedValueOnce(jsonResponse({ enabled: true }));
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    fetchMock.mockResolvedValueOnce(jsonResponse({ enabled: false, secret: "S", qrCode: "d" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<SettingsPanel config={makeConfig()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Auth" }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Disable 2FA" }));
    fireEvent.change(screen.getByLabelText("Authenticator code"), {
      target: { value: "654321" },
    });
    expect(screen.getByRole("button", { name: "Confirm Disable" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Current password", { selector: "#totp-disable-password" }), {
      target: { value: "mypassword" },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm Disable" }));
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/auth/totp/setup",
      expect.objectContaining({
        method: "DELETE",
        body: JSON.stringify({ code: "654321", password: "mypassword" }),
      })
    );
    expect(screen.getByText("2FA disabled.")).toBeInTheDocument();
  });

  it("clears the password and authenticator code when disabling 2FA is cancelled", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ enabled: true })));
    render(<SettingsPanel config={makeConfig()} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Auth" })); });
    fireEvent.click(screen.getByRole("button", { name: "Disable 2FA" }));
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    fireEvent.change(screen.getByLabelText("Current password", { selector: "#totp-disable-password" }), {
      target: { value: "do-not-retain" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Disable 2FA" }));
    expect(screen.getByLabelText("Authenticator code")).toHaveValue("");
    expect(screen.getByLabelText("Current password", { selector: "#totp-disable-password" })).toHaveValue("");
    expect(screen.getByRole("button", { name: "Confirm Disable" })).toBeDisabled();
  });
});

describe("SettingsPanel - auth tab / recovery code", () => {
  it("generates a new recovery code after confirming the current password", async () => {
    const fetchMock = vi.fn();
    fetchMock.mockResolvedValueOnce(jsonResponse({ enabled: false, secret: "S", qrCode: "d" }));
    fetchMock.mockResolvedValueOnce(jsonResponse({ recoveryCode: "aaaaaaaa-bbbbbbbb-cccccccc-dddddddd" }));
    vi.stubGlobal("fetch", fetchMock);

    render(<SettingsPanel config={makeConfig()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Auth" }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Generate new recovery code" }));
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "mypassword" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/auth/recovery-code",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ password: "mypassword" }),
      })
    );
    expect(screen.getByText("aaaaaaaa-bbbbbbbb-cccccccc-dddddddd")).toBeInTheDocument();
  });

  it("shows an error message when the confirm password is wrong", async () => {
    const fetchMock = vi.fn();
    fetchMock.mockResolvedValueOnce(jsonResponse({ enabled: false, secret: "S", qrCode: "d" }));
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "Invalid password" }, false));
    vi.stubGlobal("fetch", fetchMock);

    render(<SettingsPanel config={makeConfig()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Auth" }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Generate new recovery code" }));
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrongpassword" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    });

    expect(screen.getByText("Invalid password")).toBeInTheDocument();
  });

  it("disables Confirm and ignores extra clicks while a regeneration request is in flight", async () => {
    let resolveRequest!: (value: Response) => void;
    const fetchMock = vi.fn();
    fetchMock.mockResolvedValueOnce(jsonResponse({ enabled: false, secret: "S", qrCode: "d" }));
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { resolveRequest = resolve; }));
    vi.stubGlobal("fetch", fetchMock);

    render(<SettingsPanel config={makeConfig()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Auth" }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Generate new recovery code" }));
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "mypassword" } });

    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await Promise.resolve();

    const pendingButton = screen.getByRole("button", { name: "Generating…" });
    expect(pendingButton).toBeDisabled();
    fireEvent.click(pendingButton);

    await act(async () => {
      resolveRequest(jsonResponse({ recoveryCode: "aaaaaaaa-bbbbbbbb-cccccccc-dddddddd" }));
      await Promise.resolve();
    });

    // Only one recovery-code request was ever sent, despite the extra click.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText("aaaaaaaa-bbbbbbbb-cccccccc-dddddddd")).toBeInTheDocument();
  });
});

describe("SettingsPanel - services tab", () => {
  it("renders the services table with existing services", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    render(<SettingsPanel config={makeConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    expect(screen.getByText("Jellyfin")).toBeInTheDocument();
    expect(screen.getByText("Portainer")).toBeInTheDocument();
    const rows = screen.getAllByRole("row");
    // header row + 2 service rows
    expect(rows).toHaveLength(3);
  });

  it("uses each tile identity for rows that reference the same service", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const config = makeConfig({
      services: [{ name: "Jellyfin", url: "http://jellyfin.local" }],
    });
    config.service_tiles = [
      {
        id: "10000000-0000-4000-8000-000000000001",
        service_id: config.services[0].id,
        group: "Media",
      },
      {
        id: "10000000-0000-4000-8000-000000000002",
        service_id: config.services[0].id,
        group: "Favorites",
      },
    ];

    render(<SettingsPanel config={config} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));

    expect(screen.getAllByText("Jellyfin")).toHaveLength(2);
    expect(consoleError.mock.calls.flat().join(" ")).not.toContain(
      "Encountered two children with the same key"
    );
  });

  it("opens the add-service form with no service and the right existing groups", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    render(<SettingsPanel config={makeConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Add Service" }));

    const props = JSON.parse(screen.getByTestId("service-form-stub-props").textContent!);
    expect(props.service).toBeNull();
    expect(props.existingGroups).toEqual(["Media"]);
  });

  it("opens the edit-service form with the selected service", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    render(<SettingsPanel config={makeConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    const row = screen.getByText("Jellyfin").closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Edit" }));

    const props = JSON.parse(screen.getByTestId("service-form-stub-props").textContent!);
    expect(props.service.name).toBe("Jellyfin");
  });

  it("adds a new service to state and saves it via PATCH", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Add Service" }));

    await act(async () => {
      fireEvent.click(screen.getByText("StubSave"));
    });

    expect(screen.getByText("NewSvc")).toBeInTheDocument();
    expect(screen.queryByTestId("service-form-stub")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings",
      expect.objectContaining({
        method: "PATCH",
        body: expect.stringContaining("NewSvc"),
      })
    );
  });

  it("retains a failed new-service form and retries without adding a duplicate", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ error: "Unavailable" }, false))
      .mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Add Service" }));

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "StubSave" })); });
    expect(screen.getByTestId("service-form-stub")).toBeInTheDocument();
    expect(screen.queryByText("NewSvc")).not.toBeInTheDocument();
    expect(screen.getAllByRole("row")).toHaveLength(3);

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "StubSave" })); });
    expect(screen.queryByTestId("service-form-stub")).not.toBeInTheDocument();
    expect(screen.getAllByText("NewSvc")).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      const payload = JSON.parse((init as RequestInit).body as string);
      expect(payload.services).toHaveLength(3);
      expect(payload.services.filter((service: { name: string }) => service.name === "NewSvc")).toHaveLength(1);
      expect(payload.service_tiles).toHaveLength(3);
    }
  });

  it("uses the server's refreshed credential reference after a service rename", async () => {
    const oldReference = "widget-secret-ref.old-name";
    const refreshedReference = "widget-secret-ref.renamed-service";
    const initialConfig = makeConfig({
      services: [
        {
          name: "Jellyfin",
          url: "http://jellyfin.local",
          widget: {
            type: "tautulli-activity",
            config: { api_key: oldReference },
          },
        },
        { name: "Portainer", url: "http://portainer.local" },
      ],
    });
    const refreshedConfig = makeConfig({
      services: [
        {
          name: "RenamedSvc",
          url: "http://jellyfin.local",
          widget: {
            type: "tautulli-activity",
            config: { api_key: refreshedReference },
          },
        },
        { name: "Portainer", url: "http://portainer.local" },
      ],
    });
    let resolveRename!: (response: Response) => void;
    const renameResponse = new Promise<Response>((resolve) => {
      resolveRename = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockReturnValueOnce(renameResponse)
      .mockResolvedValueOnce(jsonResponse(refreshedConfig));
    vi.stubGlobal("fetch", fetchMock);

    render(<SettingsPanel config={initialConfig} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    fireEvent.click(within(screen.getByText("Jellyfin").closest("tr")!).getByRole("button", { name: "Edit" }));

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "StubRename" }));
    });

    const pendingRow = screen.getByText("Jellyfin").closest("tr")!;
    expect(within(pendingRow).getByRole("button", { name: "Edit" })).toBeDisabled();
    expect(within(pendingRow).getByRole("button", { name: "Delete" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "+ Add Service" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Groups" })).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRename(jsonResponse(refreshedConfig));
      await renameResponse;
    });

    const refreshedRow = screen.getByText("RenamedSvc").closest("tr")!;
    const editButton = within(refreshedRow).getByRole("button", {
      name: "Edit",
    });
    expect(editButton).toBeEnabled();
    expect(screen.getByRole("button", { name: "Groups" })).toBeEnabled();
    fireEvent.click(editButton);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "StubRename" }));
    });

    const secondPayload = JSON.parse(
      (fetchMock.mock.calls[1][1] as RequestInit).body as string
    );
    expect(secondPayload.services[0].integration.config.api_key).toBe(
      refreshedReference
    );
  });

  it("deletes a service from state and saves via PATCH", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    const row = screen.getByText("Jellyfin").closest("tr")!;

    await act(async () => {
      fireEvent.click(within(row).getByRole("button", { name: "Delete" }));
    });

    expect(screen.queryByText("Jellyfin")).not.toBeInTheDocument();
    expect(screen.getByText("Portainer")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings",
      expect.objectContaining({ method: "PATCH" })
    );
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.services).toHaveLength(1);
    expect(body.services[0].name).toBe("Portainer");
  });

  it("closes the service form dialog when StubClose is triggered", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    render(<SettingsPanel config={makeConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Add Service" }));
    expect(screen.getByTestId("service-form-stub")).toBeInTheDocument();

    fireEvent.click(screen.getByText("StubClose"));
    expect(screen.queryByTestId("service-form-stub")).not.toBeInTheDocument();
  });

  it("shows the empty state when there are no services", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    render(<SettingsPanel config={makeConfig({ services: [] })} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    expect(screen.getByText("No services configured yet.")).toBeInTheDocument();
  });

  it("shows the exact footprint of each service", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    render(
      <SettingsPanel
        config={makeConfig({
          services: [
            {
              name: "Jellyfin",
              url: "http://j.local",
              widget: { type: "plex" },
              footprint: { columnSpan: 6, rowSpan: 2 },
            },
            { name: "Portainer", url: "http://p.local" },
          ],
        })}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    const jelly = screen.getByText("Jellyfin").closest("tr")!;
    expect(within(jelly).getByText("6×2")).toBeInTheDocument();
    const port = screen.getByText("Portainer").closest("tr")!;
    expect(within(port).getByText("3×1")).toBeInTheDocument();
  });

  it("reorders a service down and saves the new array order via PATCH", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Move Jellyfin down" }));
    });

    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.services.map((s: Service) => s.name)).toEqual(["Portainer", "Jellyfin"]);
  });

  it("disables the up arrow on the first row and the down arrow on the last row", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    render(<SettingsPanel config={makeConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    expect(screen.getByRole("button", { name: "Move Jellyfin up" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move Portainer down" })).toBeDisabled();
  });
});

describe("SettingsPanel - groups tab", () => {
  function groupsConfig() {
    return makeConfig({
      groups: [{ name: "Media" }, { name: "Infra" }],
      services: [
        { name: "Jellyfin", url: "http://j.local", group: "Media" },
        { name: "Loose", url: "http://l.local" },
        { name: "Undeclared", url: "http://u.local", group: "Downloads" },
      ],
      bookmarks: [
        {
          name: "Dev",
          placement: { group: "Media" },
          links: [{ name: "GH", url: "https://github.com" }],
        },
        {
          name: "Ops",
          links: [{ name: "Grafana", url: "https://grafana.com" }],
        },
      ],
    });
  }

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
  });

  function gotoGroups() {
    render(<SettingsPanel config={groupsConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Groups" }));
  }

  it("lists declared groups and undeclared referenced groups", () => {
    gotoGroups();
    expect(screen.getByLabelText("Group name for Media")).toHaveValue("Media");
    expect(screen.getByLabelText("Group name for Infra")).toHaveValue("Infra");
    // "Downloads" is referenced by a service but not declared.
    expect(screen.getByText("Downloads")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Declare" })).toBeInTheDocument();
  });

  it("blocks group edits after a conflict while Auth session controls remain available", async () => {
    const conflict = {
      ok: false,
      status: 409,
      headers: new Headers({ "X-Config-Revision": "external-revision" }),
      json: () => Promise.resolve({ code: "revision_mismatch" }),
    } as Response;
    const fetchMock = vi.fn((url: string) =>
      url === "/api/settings"
        ? Promise.resolve(conflict)
        : Promise.resolve(jsonResponse({ enabled: false, secret: "S", qrCode: "data:x" }))
    );
    vi.stubGlobal("fetch", fetchMock);
    gotoGroups();

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });

    expect(screen.getByLabelText("Group name for Media")).toBeDisabled();
    expect(screen.getByRole("button", { name: "+ Add group" })).toBeDisabled();
    const authTab = screen.getByRole("button", { name: "Auth" });
    expect(authTab).toBeEnabled();
    await act(async () => { fireEvent.click(authTab); });
    expect(screen.getByTestId("session-manager")).toBeInTheDocument();
    expect(screen.getByLabelText("Verification code")).toBeEnabled();
  });

  it("reorders declared groups and saves the new order", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    gotoGroups();
    fireEvent.click(screen.getByRole("button", { name: "Move Media down" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.groups.map((g: { name: string }) => g.name)).toEqual(["Infra", "Media"]);
  });

  it("declaring an undeclared group adds it and saves it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    gotoGroups();
    fireEvent.click(screen.getByRole("button", { name: "Declare" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.groups.map((g: { name: string }) => g.name)).toEqual([
      "Media",
      "Infra",
      "Downloads",
    ]);
    // A pure declare doesn't touch services/bookmarks.
    expect(body.services).toBeUndefined();
    expect(body.bookmarks).toBeUndefined();
  });

  it("renaming a group cascades into services and bookmark placements in one save", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    gotoGroups();
    const input = screen.getByLabelText("Group name for Media");
    fireEvent.change(input, { target: { value: "Movies" } });
    fireEvent.blur(input);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.groups[0].name).toBe("Movies");
    const jellyTile = body.service_tiles[0];
    expect(jellyTile.group).toBe("Movies");
    expect(body.bookmarks[0].placement.group).toBe("Movies");
  });

  it("locks service writes while a group cascade is saving", async () => {
    let resolveCascade!: (response: Response) => void;
    const cascadeResponse = new Promise<Response>((resolve) => {
      resolveCascade = resolve;
    });
    const fetchMock = vi.fn().mockReturnValueOnce(cascadeResponse);
    vi.stubGlobal("fetch", fetchMock);
    gotoGroups();

    const input = screen.getByLabelText("Group name for Media");
    fireEvent.change(input, { target: { value: "Movies" } });
    fireEvent.blur(input);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });

    const servicesTab = screen.getByRole("button", { name: "Services" });
    expect(servicesTab).toBeDisabled();
    fireEvent.click(servicesTab);
    expect(screen.getByText("Groups", { selector: "h2" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveCascade(jsonResponse({}));
      await cascadeResponse;
    });

    expect(servicesTab).toBeEnabled();
  });

  it("uses redacted service state returned by a successful group cascade", async () => {
    const initial = groupsConfig();
    initial.service_tiles[0] = {
      ...initial.service_tiles[0],
      widget: {
        type: "tautulli-activity",
        config: {
          url: "http://tautulli.local:8181",
          api_key: "literal-replacement",
        },
      },
    };
    const responseConfig = {
      ...initial,
      groups: [{ name: "Movies" }, { name: "Infra" }],
      service_tiles: initial.service_tiles.map((tile) =>
        tile.service_id === initial.services[0].id
          ? {
              ...tile,
              group: "Movies",
              widget: {
                ...tile.widget!,
                config: {
                  ...tile.widget!.config,
                  api_key: "server-redacted-reference",
                },
              },
            }
          : tile
      ),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(responseConfig))
    );
    render(<SettingsPanel config={initial} />);
    fireEvent.click(screen.getByRole("button", { name: "Groups" }));
    const input = screen.getByLabelText("Group name for Media");
    fireEvent.change(input, { target: { value: "Movies" } });
    fireEvent.blur(input);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });

    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    const row = screen.getByText("Jellyfin").closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Edit" }));
    const props = JSON.parse(
      screen.getByTestId("service-form-stub-props").textContent!
    );
    expect(props.service.widget.config.api_key).toBe(
      "server-redacted-reference"
    );
  });

  it("deleting a group clears members' group and bookmark placement references", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    gotoGroups();
    const mediaRow = screen.getByLabelText("Group name for Media").closest<HTMLElement>(".groups-row")!;
    fireEvent.click(within(mediaRow).getByRole("button", { name: "Delete" }));
    fireEvent.click(within(mediaRow).getByRole("button", { name: "Confirm" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.groups.map((g: { name: string }) => g.name)).toEqual(["Infra"]);
    const jellyTile = body.service_tiles[0];
    expect(jellyTile.group).toBeUndefined();
    expect(body.bookmarks[0].placement).toBeUndefined();
  });

  it("saves the ungrouped position via layout.ungrouped", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    gotoGroups();
    fireEvent.change(screen.getByLabelText("Ungrouped position"), {
      target: { value: "first" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.layout.ungrouped).toBe("first");
  });

  it("persists a per-group collapsed default without geometry", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    gotoGroups();
    const mediaRow = screen.getByLabelText("Group name for Media").closest<HTMLElement>(".groups-row")!;
    fireEvent.click(within(mediaRow).getByLabelText("Collapsed by default"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.groups[0]).toEqual({ name: "Media", collapsed: true });
  });

  it("does not expose per-group column controls", () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    render(<SettingsPanel config={groupsConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Groups" }));
    expect(screen.queryByLabelText("Columns for Media")).not.toBeInTheDocument();
  });

  it("does not leak an unsaved group rename into a Services-tab save", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={groupsConfig()} />);
    // Rename Media -> Movies on the Groups tab but DON'T save the Groups tab.
    fireEvent.click(screen.getByRole("button", { name: "Groups" }));
    const input = screen.getByLabelText("Group name for Media");
    fireEvent.change(input, { target: { value: "Movies" } });
    fireEvent.blur(input);
    // Switch to Services and trigger a services save (delete a service).
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    const looseRow = screen.getByText("Loose").closest("tr")!;
    await act(async () => {
      fireEvent.click(within(looseRow).getByRole("button", { name: "Delete" }));
    });
    const body = JSON.parse(
      (fetchMock.mock.calls.at(-1)![1] as RequestInit).body as string
    );
    // The Services PATCH must carry the ORIGINAL group name; the rename is still
    // an unsaved Groups draft. (Old eager-cascade behavior would leak "Movies".)
    const jelly = body.service_tiles.find((tile: { service_id: string }) =>
      tile.service_id === body.services.find((service: Service) => service.name === "Jellyfin")?.id
    );
    expect(jelly.group).toBe("Media");
    expect(body.groups).toBeUndefined();
  });

  it("does not leak an unsaved group delete into a Bookmarks-tab save", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={groupsConfig()} />);
    // Delete Media on the Groups tab but DON'T save the Groups tab.
    fireEvent.click(screen.getByRole("button", { name: "Groups" }));
    const mediaRow = screen
      .getByLabelText("Group name for Media")
      .closest<HTMLElement>(".groups-row")!;
    fireEvent.click(within(mediaRow).getByRole("button", { name: "Delete" }));
    fireEvent.click(within(mediaRow).getByRole("button", { name: "Confirm" }));
    // Trigger a bookmarks save by reordering (there's a single "Dev" so add one).
    fireEvent.click(screen.getByRole("button", { name: "Bookmarks" }));
    const devRow = screen.getByText("Dev").closest<HTMLElement>(".groups-row")!;
    await act(async () => {
      fireEvent.click(within(devRow).getByRole("button", { name: "Move Dev down" }));
    });
    const body = JSON.parse(
      (fetchMock.mock.calls.at(-1)![1] as RequestInit).body as string
    );
    // The bookmark placement must NOT be cleared — the delete is unsaved.
    const dev = body.bookmarks.find((b: { name: string }) => b.name === "Dev");
    expect(dev.placement.group).toBe("Media");
    expect(body.groups).toBeUndefined();
    expect(body.services).toBeUndefined();
  });

  it("applies a staged rename only once the Groups tab is saved, even after tab switches", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={groupsConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Groups" }));
    const input = screen.getByLabelText("Group name for Media");
    fireEvent.change(input, { target: { value: "Movies" } });
    fireEvent.blur(input);
    // Wander to another tab and back — the staged op must survive.
    fireEvent.click(screen.getByRole("button", { name: "Services" }));
    fireEvent.click(screen.getByRole("button", { name: "Groups" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    const body = JSON.parse(
      (fetchMock.mock.calls.at(-1)![1] as RequestInit).body as string
    );
    expect(body.groups[0].name).toBe("Movies");
    expect(
      body.service_tiles[0].group
    ).toBe("Movies");
    expect(body.bookmarks[0].placement.group).toBe("Movies");
  });

  it("no-ops a rename that would collide with another declared group", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={groupsConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Groups" }));
    const infra = screen.getByLabelText("Group name for Infra");
    // "media" collides case-insensitively with the existing "Media" group.
    fireEvent.change(infra, { target: { value: "media" } });
    fireEvent.blur(infra);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    const body = JSON.parse(
      (fetchMock.mock.calls.at(-1)![1] as RequestInit).body as string
    );
    // No duplicate created — the rename was rejected, groups unchanged.
    expect(body.groups.map((g: { name: string }) => g.name)).toEqual([
      "Media",
      "Infra",
    ]);
    // No cascade was staged, so services/bookmarks aren't in the payload.
    expect(body.services).toBeUndefined();
    expect(body.bookmarks).toBeUndefined();
  });

  it("allows a letter-case-only rename of the same group and cascades it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={groupsConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Groups" }));
    const media = screen.getByLabelText("Group name for Media");
    fireEvent.change(media, { target: { value: "media" } });
    fireEvent.blur(media);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });
    const body = JSON.parse(
      (fetchMock.mock.calls.at(-1)![1] as RequestInit).body as string
    );
    expect(body.groups[0].name).toBe("media");
    expect(
      body.service_tiles[0].group
    ).toBe("media");
    const dev = body.bookmarks.find((b: { name: string }) => b.name === "Dev");
    expect(dev.placement.group).toBe("media");
  });
});

describe("SettingsPanel - bookmarks tab", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({})));
    HTMLDialogElement.prototype.showModal = vi.fn().mockImplementation(function (
      this: HTMLDialogElement
    ) {
      this.open = true;
    });
    HTMLDialogElement.prototype.close = vi.fn().mockImplementation(function (
      this: HTMLDialogElement
    ) {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    });
  });

  function bookmarksConfig() {
    return makeConfig({
      bookmarks: [
        { name: "Dev", links: [{ name: "GH", url: "https://github.com" }] },
        { name: "Ops", links: [{ name: "Grafana", url: "https://grafana.com" }] },
      ],
    });
  }

  it("lists bookmark groups with style and link count", () => {
    render(<SettingsPanel config={bookmarksConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Bookmarks" }));
    const devRow = screen.getByText("Dev").closest<HTMLElement>(".groups-row")!;
    expect(within(devRow).getByText(/list · 1 link/)).toBeInTheDocument();
  });

  it("reorders bookmark groups and saves the new order", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={bookmarksConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Bookmarks" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Move Dev down" }));
    });
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.bookmarks.map((b: { name: string }) => b.name)).toEqual(["Ops", "Dev"]);
  });

  it("adds a new bookmark group through the dialog and saves it", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig({ bookmarks: [] })} />);
    fireEvent.click(screen.getByRole("button", { name: "Bookmarks" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Add bookmark group" }));

    fireEvent.change(screen.getByLabelText("Name *"), { target: { value: "Dev" } });
    fireEvent.change(screen.getByLabelText("Link 1 name"), { target: { value: "GitHub" } });
    fireEvent.change(screen.getByLabelText("Link 1 URL"), {
      target: { value: "https://github.com" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
    });

    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.bookmarks).toHaveLength(1);
    expect(body.bookmarks[0].name).toBe("Dev");
    expect(body.bookmarks[0].links[0]).toEqual({
      name: "GitHub",
      url: "https://github.com",
    });
  });

  it("retains a failed bookmark addition and retries the same name without duplication", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse({ error: "Unavailable" }, false))
      .mockResolvedValueOnce(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig({ bookmarks: [] })} />);
    fireEvent.click(screen.getByRole("button", { name: "Bookmarks" }));
    fireEvent.click(screen.getByRole("button", { name: "+ Add bookmark group" }));
    fireEvent.change(screen.getByLabelText("Name *"), { target: { value: "Dev" } });
    fireEvent.change(screen.getByLabelText("Link 1 name"), { target: { value: "GitHub" } });
    fireEvent.change(screen.getByLabelText("Link 1 URL"), { target: { value: "https://github.com" } });

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect(screen.getByLabelText("Name *")).toHaveValue("Dev");
    expect(screen.queryByText("Dev")).not.toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect(screen.queryByLabelText("Name *")).not.toBeInTheDocument();
    expect(screen.getByText("Dev")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls) {
      const payload = JSON.parse((init as RequestInit).body as string);
      expect(payload.bookmarks).toHaveLength(1);
      expect(payload.bookmarks[0].name).toBe("Dev");
    }
  });

  it("deletes a bookmark group after confirming and saves via PATCH", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={bookmarksConfig()} />);
    fireEvent.click(screen.getByRole("button", { name: "Bookmarks" }));
    const devRow = screen.getByText("Dev").closest<HTMLElement>(".groups-row")!;
    fireEvent.click(within(devRow).getByRole("button", { name: "Delete" }));
    await act(async () => {
      fireEvent.click(within(devRow).getByRole("button", { name: "Confirm" }));
    });
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body.bookmarks.map((b: { name: string }) => b.name)).toEqual(["Ops"]);
  });
});

describe("SettingsPanel - configuration restore", () => {
  it("keeps a visible section when authentication is switched off while Backups is open", () => {
    const config = makeConfig();
    const { rerender } = render(<SettingsPanel config={config} showSessionManager />);
    fireEvent.click(screen.getByRole("button", { name: "Backups" }));
    expect(screen.getByText("Configuration backups")).toBeInTheDocument();
    rerender(<SettingsPanel config={config} showSessionManager={false} />);
    expect(screen.queryByRole("button", { name: "Backups" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Appearance" })).toBeVisible();
  });

  it("retires the pre-import editor and keeps the receipt when the new revision arrives", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ filename: "rollback.yaml" }));
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<SettingsPanel config={makeConfig()} initialRevision="before" />);
    fireEvent.click(screen.getByRole("button", { name: "Backups" }));
    const restore = screen.getByRole("button", { name: "Restore settings" });
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "temporary" } });
    const text = "schema_version: 2";
    const file = { size: text.length, arrayBuffer: async () => new TextEncoder().encode(text).buffer };
    fireEvent.change(screen.getByLabelText("Settings YAML file"), { target: { files: [file] } });
    expect(restore).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Replace the current/ }));
    fireEvent.click(restore);
    expect(await screen.findByText("Settings restored")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/settings/backup", expect.objectContaining({
      headers: expect.objectContaining({ "If-Match": "before" }),
    }));
    expect(refreshMock).toHaveBeenCalled();
    rerender(<SettingsPanel config={makeConfig({ services: [] })} initialRevision="after" />);
    expect(screen.getByText(/rollback.yaml/)).toBeInTheDocument();
    expect(screen.queryByText(/changed on disk/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open dashboard" }));
    expect(pushMock).toHaveBeenCalledWith("/");
  });
});

describe("SettingsPanel - automatic backups", () => {
  const schedule = { enabled: true, interval_hours: 12, keep: 7, directory: "hourly" };
  const last = Date.UTC(2026, 8, 24, 2, 45);

  it("hydrates YAML controls, validates drafts and displays the saved schedule until commit", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ last, next: last + 43200000, due: false, error: null }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} backupSchedule={schedule} initialRevision="original" />);
    fireEvent.click(screen.getByRole("button", { name: "Backups" }));
    expect(await screen.findByText("Active")).toBeVisible();
    expect(document.querySelector("time")).toHaveAttribute("datetime", new Date(last).toISOString());
    const toggle = screen.getByRole("switch", { name: "Enable automatic backups" });
    expect(toggle).toBeChecked();
    const hours = screen.getByLabelText("Interval (hours)");
    expect(hours).toHaveValue(12);
    const save = screen.getByRole("button", { name: "Save schedule" });
    fireEvent.change(hours, { target: { value: "1.5" } });
    fireEvent.change(screen.getByLabelText("Copies per type"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Subfolder"), { target: { value: "../data" } });
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "example" } });
    expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(3);
    expect(save).toBeDisabled();
    expect(screen.getByRole("button", { name: "Export settings.yaml" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(hours).toHaveValue(12);
    expect(screen.getByLabelText("Current password")).toHaveValue("");
    fireEvent.click(toggle);
    expect(save).toBeDisabled();
    expect(screen.getByText("Active")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "example" } });
    const updated = { ...schedule, enabled: false };
    fetchMock.mockResolvedValueOnce(Response.json({ schedule: updated }, { headers: { "X-Config-Revision": "new" } }));
    fireEvent.click(save);
    expect(await screen.findByText("Schedule saved to settings.yaml.")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith("/api/settings/backup", expect.objectContaining({
      method: "POST", headers: expect.objectContaining({ "If-Match": "original" }),
      body: JSON.stringify({ action: "schedule", password: "example", schedule: updated }),
    }));
    expect(await screen.findByText("Not scheduled")).toBeVisible();
    expect(screen.getByLabelText("Current password")).toHaveValue("");
    expect(fetchMock).toHaveBeenLastCalledWith("/api/settings/backup", expect.objectContaining({
      method: "GET", headers: expect.objectContaining({ "If-Match": "new" }),
    }));
    expect(refreshMock).toHaveBeenCalled();
  });

  it("keeps the saved schedule across another write until server props catch up", async () => {
    const updated = { ...schedule, keep: 17 };
    const fetchMock = vi.fn().mockImplementation((_url, init) => {
      if (init?.method === "PATCH") return Promise.resolve(Response.json({}, { headers: { "X-Config-Revision": "third" } }));
      if (init?.method === "POST") return Promise.resolve(Response.json({ schedule: updated }, {
        headers: { "X-Config-Revision": "second" },
      }));
      return Promise.resolve(jsonResponse({ last, next: last + 43200000, due: false, error: null }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<SettingsPanel config={makeConfig()} backupSchedule={schedule} initialRevision="first" />);
    const tab = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    tab("Backups");
    fireEvent.change(screen.getByLabelText("Copies per type"), { target: { value: "17" } });
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "example" } });
    tab("Save schedule");
    expect(await screen.findByText("Schedule saved to settings.yaml.")).toBeVisible();
    tab("Appearance");
    tab("light");
    tab("Save");
    expect(await screen.findByText("Saved ✓")).toBeVisible();
    tab("Backups");
    expect(screen.getByLabelText("Copies per type")).toHaveValue(17);
    expect(fetchMock).toHaveBeenLastCalledWith("/api/settings/backup", expect.objectContaining({
      headers: expect.objectContaining({ "If-Match": "third" }),
    }));
    rerender(<SettingsPanel config={makeConfig()} backupSchedule={{ ...schedule, keep: 20 }} initialRevision="external" />);
    await waitFor(() => expect(screen.getByLabelText("Copies per type")).toHaveValue(20));
  });

  it("keeps status refresh available when an appearance draft blocks writes", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ last, next: last + 43200000, due: false, error: null }));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} backupSchedule={schedule} initialRevision="original" />);
    fireEvent.click(screen.getByRole("button", { name: "light" }));
    fireEvent.click(screen.getByRole("button", { name: "Backups" }));
    expect(await screen.findByText("Active")).toBeVisible();
    expect(screen.getByRole("switch")).toBeDisabled();
    expect(screen.getByLabelText("Current password")).toBeDisabled();
    fetchMock.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/settings/backup", expect.objectContaining({ method: "GET" })));
  });

  it("recovers from a status read failure and keeps the draft after rejected credentials", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error("sensitive path"))
      .mockResolvedValueOnce(jsonResponse({ last: null, next: null, due: true, error: null }))
      .mockResolvedValueOnce(jsonResponse({ error: "Invalid password" }, false));
    vi.stubGlobal("fetch", fetchMock);
    render(<SettingsPanel config={makeConfig()} backupSchedule={schedule} initialRevision="original" />);
    fireEvent.click(screen.getByRole("button", { name: "Backups" }));
    expect(await screen.findByText(/Could not read the schedule/)).toBeVisible();
    expect(screen.queryByText(/sensitive path/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
    expect(await screen.findByText("Next scheduler check")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Subfolder"), { target: { value: "new-folder" } });
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Save schedule" }));
    expect(await screen.findByText("Invalid password")).toBeVisible();
    expect(screen.getByLabelText("Subfolder")).toHaveValue("new-folder");
    expect(screen.getByLabelText("Current password")).toHaveValue("");
  });
});
