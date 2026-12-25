import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import AccountPanel from "@/components/AccountPanel";

const navigation = vi.hoisted(() => ({push:vi.fn(),refresh:vi.fn()}));
vi.mock("next/navigation",() => ({useRouter:() => navigation}));
const props = {
  username:"sam",pages:[{id:"home",name:"Home"},{id:"work",name:"Work"}],
  groups:[{name:"Home",tiles:[{id:"one",name:"Gallery"},{id:"two",name:"Reader"}]}],
  revision:"version",values:{},
};
afterEach(() => {vi.unstubAllGlobals();vi.clearAllMocks();});
describe("account UI", () => {
  it("limits a viewer to personal panels and sends only their layout overrides",async () => {
    const post=vi.fn().mockResolvedValue({ok:true});
    vi.stubGlobal("fetch",post);
    render(<AccountPanel {...props} role="viewer">Manage my own devices</AccountPanel>);
    expect(screen.queryByText("Users")).toBeNull();
    fireEvent.change(screen.getByLabelText("Start page"),{target:{value:"work"}});
    fireEvent.click(screen.getByLabelText("Move Reader up"));
    fireEvent.click(screen.getByLabelText("Gallery"));
    fireEvent.click(screen.getByText("Save my layout"));
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith("/"));
    expect(post).toHaveBeenCalledWith("/api/preferences",expect.objectContaining({
      headers:expect.objectContaining({"If-Match":"version"}),
      body:JSON.stringify({start:"work",order:["two","one"],hidden:["one"]}),
    }));
    fireEvent.click(screen.getByText("Security"));
    expect(screen.getByText("Manage my own devices")).toBeInTheDocument();
  });
  it("keeps local edits while refreshing shared placements", async () => {
    const post = vi.fn().mockResolvedValue({ok:true});
    vi.stubGlobal("fetch",post);
    const view = render(<AccountPanel {...props} role="viewer">Security</AccountPanel>);
    fireEvent.change(screen.getByLabelText("Start page"),{target:{value:"work"}});
    fireEvent.click(screen.getByLabelText("Move Reader up"));
    fireEvent.click(screen.getByLabelText("Gallery"));
    const groups = [{name:"Home",tiles:[{id:"one",name:"Photos"},{id:"two",name:"Reader"},{id:"three",name:"New"}]}];
    view.rerender(<AccountPanel {...props} groups={groups} role="viewer">Security</AccountPanel>);
    expect(screen.getByLabelText("Photos")).not.toBeChecked();
    expect(screen.getByLabelText("Move Reader up")).toBeDisabled();
    expect(screen.getByLabelText("New")).toBeChecked();
    fireEvent.click(screen.getByText("Save my layout"));
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith("/"));
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({start:"work",order:["two","one","three"],hidden:["one"]});
  });
  it("protects the active administrator and lets them invite viewers by default",async () => {
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue({ok:true,json:async () => ({
      users:[{id:"id",username:"sam",role:"admin",self:true,blocked:false,sessions:[]}],invitations:[],
    })}));
    render(<AccountPanel {...props} role="admin">Manage my own devices</AccountPanel>);
    await screen.findByText("sam (you)");
    expect(screen.queryByText("Delete user")).toBeNull();
    expect(screen.queryByText("Block")).toBeNull();
    expect(screen.getByLabelText("Role")).toHaveValue("viewer");
    const dialog = document.querySelector("dialog")!;
    dialog.showModal = () => {dialog.open=true;};
    dialog.close = () => {dialog.open=false;};
    fireEvent.change(screen.getByLabelText("Username"),{target:{value:"new-user"}});
    fireEvent.click(screen.getByText("Create invitation"));
    expect(screen.getByRole("dialog")).toHaveTextContent("Invite new-user as Viewer?");
    const confirmation=crypto.randomUUID();
    fireEvent.change(screen.getByLabelText("Administrator password"),{target:{value:confirmation}});
    fireEvent.click(screen.getByText("Confirm"));
    await screen.findByText("Changes saved.");
    expect(fetch).toHaveBeenCalledWith("/api/users",expect.objectContaining({
      method:"POST",body:JSON.stringify({action:"invite",username:"new-user",role:"viewer",password:confirmation}),
    }));
  });
});
