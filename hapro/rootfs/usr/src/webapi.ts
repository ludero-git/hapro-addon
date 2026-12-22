import { serve } from "bun";
import { watchBackupDirectory } from "./webApiControllers/watchBackup";
import * as backupController from "./webApiControllers/backupController";
import * as updateController from "./webApiControllers/updateController";
import * as statisticController from "./webApiControllers/statisticController";
import * as infoController from "./webApiControllers/infoController";
import { getEmsStatus } from "./webApiControllers/emsStatusController";
import { handleInstallVirtualGrid, recoverVirtualGridBackup } from "./webApiControllers/virtualGridController";
import * as fileController from "./webApiControllers/fileController";
import * as maintenanceController from "./webApiControllers/maintenanceController";
import * as inventoryController from "./webApiControllers/inventoryController";
import { forwardGreenFluxEvent, getGreenFluxRegistry, getGreenFluxYamlInventory, initGreenFluxService } from "./webApiControllers/greenFluxController";
import { handleMcp } from "./webApiControllers/mcpController";
import { watchNotifications } from "./webApiControllers/watchInput";
import * as supportController from "./webApiControllers/supportController";
import { getApiUrl, getUuid } from "./webApiControllers/apiHelperService";
import { handleSshOpen, handleSshMessage, handleSshClose } from "./webApiControllers/sshController";

const PORT = 3000;
const DEBUG = Bun.env.DEBUG === "*" || Bun.env.BUN_DEBUG === "1";

["log", "info", "warn", "error", "debug"].forEach((level) => {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    if (level === "debug" && !DEBUG) return;
    original(`[${level.toUpperCase()}]`, ...args);
  };
});

const PATHS = {
  DEFAULT: "/",
  INFO: "/info",
  EMS_STATUS: "/ems-status",
  EMS_STATUS_REFRESH: "/ems-status/refresh",
  VIRTUAL_GRID_INSTALL: "/virtual-grid/install",
  IP: "/ip",
  USERS: "/users",
  INVENTORY: "/inventory",
  UPDATES: "/updates",
  UPDATES_RELOAD: "/updates/reload",
  UPDATES_RELOAD_STATUS: "/updates/reload/status",
  UPDATES_ICON: "/updates/:updateId/icon",
  UPDATES_SKIP: "/updates/:updateId/skip",
  UPDATES_CLEAR: "/updates/:updateId/clear",
  UPDATES_PERFORM: "/updates/:updateId",
  SYSTEMMONITOR_ENABLE: "/systemmonitor/enable",
  SYSTEMMONITOR_ENABLE_ENTITIES: "/systemmonitor/enable_entities",
  STATISTIC_HISTORY: "/statistic/history/:entityId",
  BACKUPS: "/backups",
  BACKUPS_CONFIG: "/backups/config",
  BACKUPS_EMERGENCY_KEY: "/backups/emergency_key",
  BACKUPS_INFO: "/backups/:backupId/info",
  BACKUPS_DOWNLOAD: "/backups/:backupId/download",
  BACKUPS_UPLOAD: "/backups/upload",
  BACKUPS_DELETE: "/backups/:backupId/delete",
  BACKUPS_RESTORE: "/backups/:backupId/restore",
  BACKUPS_STATUS: "/backups/:backupId/status",
  FILE_UPLOAD: "/file/upload",
  MAINTENANCE_HEALTH: "/maintenance/health",
  MAINTENANCE_RESTART_ADDON: "/maintenance/restart/addon",
  MAINTENANCE_RESTART_CORE: "/maintenance/restart/core",
  MAINTENANCE_RESTART_SUPERVISOR: "/maintenance/restart/supervisor",
  MAINTENANCE_REBOOT: "/maintenance/reboot",
  MAINTENANCE_LOGS_IDENTIFIERS: "/maintenance/logs/identifiers",
  MAINTENANCE_LOGS_BOOTS: "/maintenance/logs/boots",
  MAINTENANCE_LOGS: "/maintenance/logs/:identifier",
  SUPPORT: "/support",
  SSH: "/ssh",
};

const server = serve({
  hostname: "127.0.0.1",
  port: PORT,
  websocket: {
    open(ws) { handleSshOpen(ws); },
    message(ws, message) { handleSshMessage(ws, message); },
    close(ws) { handleSshClose(ws); },
  },
  async fetch(req: Request) {
    try {
      const url = new URL(req.url);
      const path = url.pathname;
      if (path === '/mcp' || path === '/mcp/status') return await handleMcp(req);
      console.debug(`Request: ${req.method} ${path}`);

      // Handle SSH WebSocket upgrade
      if (path === PATHS.SSH) {
        if (server.upgrade(req, { data: { url: req.url } })) return undefined;
        return new Response("WebSocket upgrade required", { status: 426 });
      }
      if (["/greenflux/registry", "/greenflux/webhook", "/greenflux/yaml-inventory"].includes(path)) {
        const peer = server.requestIP(req)?.address || "";
        if (req.headers.get("host") !== "hapro-api"
          || !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer)) {
          return new Response(null, { status: 403 });
        }
        if (path === "/greenflux/yaml-inventory" && req.method === "GET") return getGreenFluxYamlInventory();
        if (path === "/greenflux/registry" && req.method === "GET") return getGreenFluxRegistry();
        if (path === "/greenflux/webhook" && req.method === "POST") return forwardGreenFluxEvent(req);
        return new Response(null, { status: 405 });
      }
      switch (true) {
        case matchPath(PATHS.DEFAULT, req):
          return await infoController.ping();
        case matchPath(PATHS.INFO, req):
          return await infoController.getInfo();
        case matchPath(PATHS.EMS_STATUS, req):
          return await getEmsStatus();
        case matchPath(PATHS.EMS_STATUS_REFRESH, req, "POST"):
          return await getEmsStatus(true);
        case matchPath(PATHS.VIRTUAL_GRID_INSTALL, req, "POST"):
          return await handleInstallVirtualGrid(req);
        case matchPath(PATHS.IP, req):
          return await infoController.getIp();
        case matchPath("/connection-modes", req, "POST"):
          if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(server.requestIP(req)?.address || ""))
            return new Response(null, { status: 403 });
          return await infoController.getConnectionModes(req);
        case matchPath(PATHS.USERS, req):
          return await infoController.getUsers();
        case matchPath(PATHS.INVENTORY, req):
          return await inventoryController.getInventory();
        case matchPath(PATHS.UPDATES_RELOAD_STATUS, req):
          return updateController.getReloadUpdatesStatus();
        case matchPath(PATHS.UPDATES_RELOAD, req, "POST"):
          return await updateController.reloadUpdates();
        case matchPath(PATHS.UPDATES, req):
          return await updateController.getUpdates();
        case matchPath(PATHS.UPDATES_ICON, req):
          return await updateController.getIconOfUpdate(
            extractPathParams(PATHS.UPDATES_ICON, path)["updateId"],
          );
        case matchPath(PATHS.UPDATES_SKIP, req, "POST"):
          return await updateController.skipUpdate(
            extractPathParams(PATHS.UPDATES_SKIP, path)["updateId"],
          );
        case matchPath(PATHS.UPDATES_CLEAR, req, "POST"):
          return await updateController.clearSkippedUpdate(
            extractPathParams(PATHS.UPDATES_CLEAR, path)["updateId"],
          );
        case matchPath(PATHS.UPDATES_PERFORM, req, "POST"):
          return await updateController.performUpdate(
            extractPathParams(PATHS.UPDATES_PERFORM, path)["updateId"],
          );
        case matchPath(PATHS.SYSTEMMONITOR_ENABLE, req, "POST"):
          return await statisticController.enableSystemMonitor();
        case matchPath(PATHS.SYSTEMMONITOR_ENABLE_ENTITIES, req, "POST"):
          return await statisticController.enableSystemMonitorEntities();
        case matchPath(PATHS.STATISTIC_HISTORY, req):
          return await statisticController.getStatisticHistory(
            extractPathParams(PATHS.STATISTIC_HISTORY, path)["entityId"],
          );
        case matchPath(PATHS.BACKUPS, req):
          return await backupController.getBackups();
        case matchPath(PATHS.BACKUPS_CONFIG, req):
          return await backupController.getBackupConfig();
        case matchPath(PATHS.BACKUPS_EMERGENCY_KEY, req):
          return await backupController.getBackupEmergencyKey();
        case matchPath(PATHS.BACKUPS_INFO, req):
          return await backupController.getBackupInfo(
            extractPathParams(PATHS.BACKUPS_INFO, path)["backupId"],
          );
        case matchPath(PATHS.BACKUPS_DOWNLOAD, req):
          return await backupController.downloadBackup(
            extractPathParams(PATHS.BACKUPS_DOWNLOAD, path)["backupId"],
          );
        case matchPath(PATHS.BACKUPS_UPLOAD, req, "POST"):
          return await backupController.uploadBackup(req);
        case matchPath(PATHS.BACKUPS_DELETE, req, "DELETE"):
          return await backupController.deleteBackup(
            extractPathParams(PATHS.BACKUPS_DELETE, path)["backupId"],
          );
        case matchPath(PATHS.BACKUPS_RESTORE, req, "POST"):
          return await backupController.restoreBackup(
            extractPathParams(PATHS.BACKUPS_RESTORE, path)["backupId"],
          );
        case matchPath(PATHS.BACKUPS_STATUS, req):
          return await backupController.backupStatus(
            extractPathParams(PATHS.BACKUPS_STATUS, path)["backupId"],
          );
        case matchPath(PATHS.FILE_UPLOAD, req, "POST"):
          return await fileController.updateFile(req);
        case matchPath(PATHS.MAINTENANCE_HEALTH, req):
          return await maintenanceController.getHealth();
        case matchPath(PATHS.MAINTENANCE_RESTART_ADDON, req, "POST"):
          return await maintenanceController.restartAddon();
        case matchPath(PATHS.MAINTENANCE_RESTART_CORE, req, "POST"):
          return await maintenanceController.restartCore();
        case matchPath(PATHS.MAINTENANCE_RESTART_SUPERVISOR, req, "POST"):
          return await maintenanceController.restartSupervisor();
        case matchPath(PATHS.MAINTENANCE_REBOOT, req, "POST"):
          return await maintenanceController.rebootHost();
        case matchPath(PATHS.MAINTENANCE_LOGS_IDENTIFIERS, req):
          return await maintenanceController.getLogIdentifiers();
        case matchPath(PATHS.MAINTENANCE_LOGS, req): {
          const { identifier } = extractPathParams(PATHS.MAINTENANCE_LOGS, path) as { identifier: string };
          const searchParams = new URL(req.url).searchParams;
          const cursor = searchParams.get("cursor");
          const numEntries = parseInt(searchParams.get("num_entries") ?? "100", 10);
          const boot = searchParams.get("boot");
          const follow = searchParams.get("follow") === "true";
          return await maintenanceController.getLogs(identifier, cursor, numEntries, boot, follow);
        }
        case matchPath(PATHS.SUPPORT, req, "POST"):
          return await supportController.handleSupportPush(req);
        default:
          return new Response(
            JSON.stringify({ StatusCode: 404, Message: "Not Found" }),
          );
      }
    } catch (error) {
      if (error instanceof Response) return error;
      console.error(error);
      return new Response(
        JSON.stringify({ StatusCode: 500, Message: "Internal Server Error" }),
      );
    }
  },
});

function matchPath(route: string, req: Request, method: string = "GET") {
  const routeParts = route.split("/");
  const pathParts = new URL(req.url).pathname.split("/");
  if (
    routeParts.length !== pathParts.length ||
    !routeParts.every((part, index) =>
      part.startsWith(":") ? true : part === pathParts[index],
    )
  )
    return false;
  if (method && req.method !== method)
    throw new Response(
      JSON.stringify({ StatusCode: 405, Message: "Method Not Allowed" }),
    );
  return true;
}

function extractPathParams(route: string, path: string) {
  const routeParts = route.split("/");
  const pathParts = path.split("/");
  return routeParts.reduce((acc: Record<string, string>, part, index) => {
    if (part.startsWith(":")) {
      acc[part.slice(1)] = pathParts[index];
    }
    return acc;
  }, {});
}

console.debug(`Listening on http://localhost:${PORT} ...`);
recoverVirtualGridBackup().catch((err) => {
  console.error("Failed to check Virtual Grid backup recovery on startup:", err);
});

// Defer HA-dependent features until env vars are ready (setup-addon writes them)
async function waitForEnv() {
  while (true) {
    const uuid = await getUuid().catch(() => null);
    const apiUrl = await getApiUrl().catch(() => null);
    if (uuid && apiUrl) {
      console.log("UUID and API URL are ready, starting HA-dependent services.");
      watchBackupDirectory();
      watchNotifications();
      supportController.initSupportService();
      initGreenFluxService();
      return;
    }
    console.warn("Waiting for UUID and API URL to be set by setup-addon... retrying in 10s");
    await new Promise((r) => setTimeout(r, 10000));
  }
}

waitForEnv();
