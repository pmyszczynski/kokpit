import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import CollapsibleGroup, {
  GroupOwner,
  GROUP_COLLAPSE_STORAGE_PREFIX,
  migrateGroupCollapseKey,
} from "@/components/CollapsibleGroup";

const storageKey = (name: string) => GROUP_COLLAPSE_STORAGE_PREFIX + name;

it.each([
  ["home", storageKey("Media")],
  ["media", 'kokpit.group-collapsed.v2:[null,"media"]:Media'],
])("copies the legacy %s value once into the signed-in preference", (pageId, key) => {
  window.localStorage.setItem(key,"true");
  const section = <GroupOwner.Provider value="one">
    <CollapsibleGroup name="Media" pageId={pageId}>Tiles</CollapsibleGroup>
  </GroupOwner.Provider>;
  const view = render(section);
  expect(screen.getByRole("button",{name:"Media"})).toHaveAttribute("aria-expanded","false");
  view.unmount();
  window.localStorage.removeItem(key);
  render(section);
  expect(screen.getByRole("button",{name:"Media"})).toHaveAttribute("aria-expanded","false");
  window.localStorage.clear();
});

it("isolates collapse state by signed-in account and dashboard page", () => {
  const section = (owner:string,pageId:string) => <GroupOwner.Provider value={owner}>
    <CollapsibleGroup name="Media" pageId={pageId}>Tiles</CollapsibleGroup>
  </GroupOwner.Provider>;
  const view = render(section("one","home"));
  const button = () => screen.getByRole("button",{name:"Media"});
  fireEvent.click(button());
  expect(button()).toHaveAttribute("aria-expanded","false");
  view.rerender(section("two","home"));
  expect(button()).toHaveAttribute("aria-expanded","true");
  view.rerender(section("one","work"));
  expect(button()).toHaveAttribute("aria-expanded","true");
  view.rerender(section("one","home"));
  expect(button()).toHaveAttribute("aria-expanded","false");
  window.localStorage.clear();
});

it("keeps a colon in a Home group distinct from another page", () => {
  const view = render(<CollapsibleGroup name="foo:bar">Home</CollapsibleGroup>);
  fireEvent.click(screen.getByRole("button",{name:"foo:bar"}));
  view.rerender(<CollapsibleGroup pageId="foo" name="bar">Work</CollapsibleGroup>);
  expect(screen.getByRole("button",{name:"bar"})).toHaveAttribute("aria-expanded","true");
  window.localStorage.clear();
});

describe("migrateGroupCollapseKey", () => {
  afterEach(() => window.localStorage.clear());

  it("moves a stored preference to the new key", () => {
    window.localStorage.setItem(storageKey("Media"), "true");
    migrateGroupCollapseKey("Media", "Streaming");
    expect(window.localStorage.getItem(storageKey("Media"))).toBeNull();
    expect(window.localStorage.getItem(storageKey("Streaming"))).toBe("true");
  });

  it("no-ops when nothing is stored or the names are equal", () => {
    migrateGroupCollapseKey("Media", "Streaming");
    expect(window.localStorage.getItem(storageKey("Streaming"))).toBeNull();

    window.localStorage.setItem(storageKey("Media"), "false");
    migrateGroupCollapseKey("Media", "Media");
    expect(window.localStorage.getItem(storageKey("Media"))).toBe("false");
  });
});

describe("CollapsibleGroup", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("renders the group name and its children", () => {
    render(
      <CollapsibleGroup name="Media">
        <div data-testid="tiles">tiles</div>
      </CollapsibleGroup>
    );
    expect(screen.getByRole("heading", { name: "Media" })).toBeInTheDocument();
    expect(screen.getByTestId("tiles")).toBeInTheDocument();
  });

  it("is expanded by default", () => {
    const { container } = render(
      <CollapsibleGroup name="Media">tiles</CollapsibleGroup>
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-expanded", "true");
    expect(
      container.querySelector(".service-group--collapsed")
    ).toBeNull();
  });

  it("uses the YAML default when nothing is stored", () => {
    const { container } = render(
      <CollapsibleGroup name="Media" defaultCollapsed>
        tiles
      </CollapsibleGroup>
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-expanded", "false");
    expect(
      container.querySelector(".service-group--collapsed")
    ).not.toBeNull();
  });

  it("prefers the stored per-device state over the YAML default", () => {
    window.localStorage.setItem(storageKey("Media"), "true");
    render(
      <CollapsibleGroup name="Media" defaultCollapsed={false}>
        tiles
      </CollapsibleGroup>
    );
    // localStorage is read in an effect (flushed by RTL's act-wrapped render).
    expect(screen.getByRole("button")).toHaveAttribute("aria-expanded", "false");
  });

  it("stored 'false' re-expands a group whose YAML default is collapsed", () => {
    window.localStorage.setItem(storageKey("Media"), "false");
    render(
      <CollapsibleGroup name="Media" defaultCollapsed>
        tiles
      </CollapsibleGroup>
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-expanded", "true");
  });

  it("toggling collapses the group and persists the choice per group name", () => {
    const { container } = render(
      <CollapsibleGroup name="Media">tiles</CollapsibleGroup>
    );
    const button = screen.getByRole("button");

    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(
      container.querySelector(".service-group--collapsed")
    ).not.toBeNull();
    expect(window.localStorage.getItem(storageKey("Media"))).toBe("true");

    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(window.localStorage.getItem(storageKey("Media"))).toBe("false");
  });

  it("namespaces stored state per group name", () => {
    render(<CollapsibleGroup name="Media">tiles</CollapsibleGroup>);
    fireEvent.click(screen.getByRole("button"));
    expect(window.localStorage.getItem(storageKey("Media"))).toBe("true");
    expect(window.localStorage.getItem(storageKey("Other"))).toBeNull();
  });
});
