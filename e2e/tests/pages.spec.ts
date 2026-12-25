import { test, expect } from "@playwright/test";
import { schemaV2Fixtures } from "../helpers/schema-v2";

const fixture = { ...schemaV2Fixtures([{name:"Movies", group:"Watch"}, {name:"Router"}]),
  groups:[{name:"Watch"}], bookmarks:[], pages:[{id:"home",name:"Home"}] };

test.beforeEach(async ({request}) => {
  await request.get("/");
  expect((await request.patch("/api/settings",{data:fixture})).ok()).toBe(true);
});
test.afterEach(async ({request}) => {
  expect((await request.patch("/api/settings",{data:fixture})).ok()).toBe(true);
});

test("page editor moves, orders and copies tiles and persists direct links", async ({page,request}) => {
  await page.goto("/");
  const button = (name:string) => page.getByRole("button",{name,exact:true});
  await button("Edit dashboard").click();
  await button("+ New page").click();
  await page.getByLabel("Page name").fill("home");
  await button("Create page").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("unique");
  await page.getByLabel("Page name").fill("Media");
  await page.getByLabel("Icon",{exact:true}).fill("🎬");
  await button("Create page").click();
  await button("Manage pages").click();
  await button("Media").dragTo(button("Home"));
  await expect(page.locator(".page-tabs button").first()).toHaveAccessibleName("Media");
  await button("Move page right").click();
  await button("Move page left").click();
  await button("Set as start page").click();
  await button("Home").click();
  await page.locator(".page-manager summary").click();
  await page.getByLabel("Move Movies").selectOption({label:"Media"});
  await button("Media").click();
  await expect(page.locator(".service-tile")).toHaveCount(1);
  await button("Duplicate page").click();
  await button("Edit page").click();
  await page.getByLabel("Page name").fill("Cinema");
  await button("Apply").click();
  await button("Save & exit").click();
  await expect(page.getByRole("link",{name:"Media"})).toHaveAttribute("aria-current","page");
  await expect(page.locator(".service-tile")).toContainText("Movies");
  const saved = await (await request.get("/api/settings")).json();
  expect(saved.pages.map((p:{name:string}) => p.name)).toEqual(["Media","Home","Cinema"]);
  expect(saved.services).toHaveLength(2);
  expect(saved.service_tiles).toHaveLength(3);
  await page.getByRole("link",{name:"Home",exact:true}).click();
  await expect(page.locator(".service-tile")).toHaveCount(1);
  await expect(page.locator(".service-tile")).toContainText("Router");
  await page.goto("/?page=home&page=home");
  await expect(page.locator(".service-tile")).toHaveCount(1);
  await expect(page.locator(".service-tile")).toContainText("Router");
  await page.getByRole("link",{name:"Cinema"}).click();
  await expect(page.locator(".service-tile")).toContainText("Movies");
  await button("Edit dashboard").click();
  await button("Manage pages").click();
  await button("Delete page").click();
  await button("Confirm deletion").click();
  await button("Save & exit").click();
  await expect(page.getByRole("link",{name:"Cinema"})).toHaveCount(0);
  await expect(page.getByRole("link",{name:"Media"})).toHaveAttribute("aria-current","page");
});

test("mobile tabs display only the chosen page and discard retains saved layout", async ({page, request}) => {
  await page.setViewportSize({width:390,height:844});
  expect((await request.patch("/api/settings",{data:{
    pages:[...fixture.pages,{id:"network",name:"Network"}],
    service_tiles:[fixture.service_tiles[0],{...fixture.service_tiles[1],page:"network"}],
  }})).ok()).toBe(true);
  await page.goto("/?page=network");
  await expect(page.locator(".service-tile")).toContainText("Router");
  await page.getByRole("button",{name:"Edit dashboard"}).click();
  await page.getByRole("button",{name:"Manage pages"}).click();
  await page.getByRole("button",{name:"Duplicate page"}).click();
  await page.locator(".edit-bar").getByText("Discard").click();
  await expect(page.getByRole("link",{name:"Network copy"})).toHaveCount(0);
  await page.goto("/?page=missing");
  await expect(page.locator(".service-tile")).toContainText("Movies");
});
