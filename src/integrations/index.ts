// Importing each integration registers its widget as a side effect.
// Add new integrations here as they are implemented.
import "./plex/widget";
import "./qbittorrent/statsWidget";
import "./qbittorrent/torrentsWidget";
import "./sonarr/calendarWidget";
import "./sonarr/queueWidget";
import "./sabnzbd/widget";
import "./tdarr/statsWidget";
import "./prowlarr/statsWidget";
import "./radarr/statsWidget";
import "./radarr/queueWidget";
import "./seerr/statsWidget";
import "./seerr/requestsWidget";
import "./immich/statsWidget";
import "./unraid/statsWidget";
import "./netdata/cpuWidget";
import "./netdata/ramWidget";
import "./netdata/netWidget";
import "./netdata/diskIoWidget";
import "./netdata/diskSpaceWidget";
import "./netdata/loadWidget";
import "./netdata/sensorWidget";
import "./docker/widget";
import "./tautulli/activityWidget";
import "./systemstats/widget";
import "./actualbudget/summaryWidget";
import "./actualbudget/categoriesWidget";
import "./actualbudget/accountsWidget";
import "./actualbudget/schedulesWidget";
import "./weather/widget";
import "./openweathermap/widget";
import "./rss/widget";
import "./calendar/widget";
import "./hermes/widget";
import "./kopia/widget";
import "./search/widget";

export type IntegrationStatus = "ok" | "error" | "unknown";
