import { redirect } from "next/navigation";
import { getAuthorizedRenderSnapshot } from "@/config/authorizedRender";
import { configRevision } from "@/config/revision";
import { pagesOf } from "@/config/pages";
import { getUserById } from "@/auth/users";
import { preferenceGroups, preferencesFor } from "@/auth/preferences";
import { ConfigurationSnapshotBoundary } from "@/components/ConfigurationSyncProvider";
import AccountPanel from "@/components/AccountPanel";
import SettingsPanel from "@/components/SettingsPanel";

export const dynamic = "force-dynamic";

export default async function Account() {
  const result = await getAuthorizedRenderSnapshot();
  if (result.state === "denied") redirect("/login");
  if (result.state !== "allowed") return <ConfigurationSnapshotBoundary revision={null}>{null}</ConfigurationSnapshotBoundary>;
  if (!result.access.id) redirect("/");
  const user = getUserById(result.access.id);
  if (!user || user.blocked || user.role !== result.access.role) redirect("/login");
  const {config,source} = result.snapshot;
  const revision = configRevision(source);
  const {values, revision: personal} = preferencesFor(user.id);
  const pages = pagesOf(config).map(({id,name}) => ({id,name}));
  return <ConfigurationSnapshotBoundary revision={revision}>
    <AccountPanel key={personal} username={user.username} role={user.role} pages={pages}
      revision={personal} values={values} groups={preferenceGroups(config,values)}>
      <SettingsPanel accountOnly showSessionManager initialRevision={revision} config={{
        schema_version: 2, layout: {}, auth:{enabled:true}, appearance:{theme:"dark"}, services:[], service_tiles:[],
      }}/>
    </AccountPanel>
  </ConfigurationSnapshotBoundary>;
}
