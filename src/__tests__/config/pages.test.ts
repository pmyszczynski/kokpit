import { describe, expect, it } from "vitest";
import { copyPage, pagePatch, pagesOf, pageSlice, removePage, selectPage } from "@/config/pages";
import { KokpitConfigSchema, PagesSchema } from "@/config/schema";
import { renameGroupPatch } from "@/config/groupCascade";
import { WIDGET_CONFIG_REFERENCE_PREFIX } from "@/widgets/secretReference";

const home = { id: "home", name: "Home" };
const media = { id: "media", name: "Media", groups: [{ name: "TV" }], default: true };
const service = { id: "10000000-0000-4000-8000-000000000001", name: "Library" };
const tile = { id: "20000000-0000-4000-8000-000000000001", service_id: service.id, group: "TV" };
const base = KokpitConfigSchema.parse({schema_version:2, services:[service], groups:media.groups,
  service_tiles:[tile], bookmarks:[{name:"Links",links:[],placement:{group:"TV"}}]});
const draft = { ...base, pages:[home,media] };

describe("dashboard pages", () => {
  it("uses the original configuration for implicit Home and resolves stale links", () => {
    expect(pageSlice(base,selectPage(pagesOf(base)))).toBe(base);
    expect(selectPage(draft.pages,"gone")).toBe(media);
    expect(selectPage(draft.pages,"home")).toBe(home);
    expect(pageSlice(draft,media).service_tiles).toEqual([]);
  });
  it("rejects ambiguous declarations and dangling placements", () => {
    for (const pages of [[], [media], [home,home], [home,{...media,name:" HOME "}],
      [{...home,default:true},media], [home,{...media,id:"../x"}]]) {
      expect(PagesSchema.safeParse(pages).success).toBe(false);
    }
    for (const patch of [{service_tiles:[{...tile,page:"other"}]},
      {bookmarks:[{name:"Links",links:[],page:"other"}]}]) {
      expect(KokpitConfigSchema.safeParse({...draft,...patch}).success).toBe(false);
    }
  });
  it("copies placements independently, scopes group edits and keeps catalog records after removal", () => {
    const next = {...draft, ...copyPage(draft,home)};
    const copy = next.pages.at(-1)!;
    expect(next.service_tiles[1].id).not.toEqual(tile.id);
    expect(next.service_tiles[1].service_id).toEqual(tile.service_id);
    const {groups,bookmarks,service_tiles} = pageSlice(next,copy);
    const changed = pagePatch(next,copy.id,renameGroupPatch({groups:groups!,bookmarks:bookmarks!,service_tiles},"TV","New"));
    const result = KokpitConfigSchema.parse({...next,...changed});
    expect(pageSlice(result,copy).service_tiles[0].group).toBe("New");
    expect(pageSlice(result,home).service_tiles[0].group).toBe("TV");
    expect(pageSlice(result,home).bookmarks).toEqual(base.bookmarks);
    expect(pageSlice(result,copy).bookmarks?.[0].placement?.group).toBe("New");
    expect({...result,...removePage(result,copy.id)}).toEqual(draft);
    expect(() => removePage(result,"home")).toThrow();
  });
  it("refuses to rebind an opaque widget reference to another tile ID", () => {
    const widget = {type:"unregistered",config:{key:WIDGET_CONFIG_REFERENCE_PREFIX+"placeholder"}};
    expect(() => copyPage({...draft,service_tiles:[{...tile,widget}]},home)).toThrow(/protected/);
  });
});
