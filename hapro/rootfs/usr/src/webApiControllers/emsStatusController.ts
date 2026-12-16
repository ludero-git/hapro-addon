import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseConfigEntries } from "./inventoryController";
import { initWebsocketService, sendSocket } from "./websocketService";

const DOMAIN = "ludero_virtual_grid";
const CONFIG_PATH = "/homeassistant";
const CACHE_MS = 5 * 60_000;
const SOURCE_TIMEOUT_MS = 4_000;
const SCAN_TIMEOUT_MS = 15_000;

type JsonObject = Record<string, unknown>;
type Issue = { code: string; entryId: string | null; path: string | null };
type NamedDevice = { id: string; name: string };
type Execution = { status: "error" | "ok" | "noTrace" | "unknown"; finishedAt: string | null };
type Automation = {
  entityId: string;
  name: string;
  kind: "automation" | "script";
  disabledReason: "registry" | "off" | null;
  stateUnavailable: boolean;
  execution: Execution;
};
type Entry = {
  entryId: string;
  title: string;
  slug: string | null;
  siteId: string | null;
  kind: "site" | "hub" | null;
  state: string | null;
  disabled: boolean | null;
  disabledBy: string | null;
  disabledDevices: NamedDevice[] | null;
  dashboards: { legacy: string[]; modern: string[] } | null;
  automations: Automation[] | null;
};

function object(value: unknown): JsonObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : null;
}

function records(value: unknown): JsonObject[] {
  if (!Array.isArray(value)) throw new Error("Expected list");
  return value.map(record);
}

function record(value: unknown): JsonObject {
  const result = object(value);
  if (!result) throw new Error("Expected object");
  return result;
}

function name(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function version(value: unknown, allowNumeric = false): string {
  const result = allowNumeric && typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? String(value) : name(value);
  if (!result || (!/^v?\d+\.\d+\.\d+(?:(?:[.-]?(?:dev|a|alpha|b|beta|rc)\d*)|(?:[-+][0-9a-z.+-]+))?$/i.test(result) &&
      !(allowNumeric && /^\d+$/.test(result)))) throw new Error("Version unavailable");
  return result;
}

function errorCode(error: unknown): string | null {
  return name(object(error)?.code);
}

function siteName(metadata: JsonObject | undefined, title: string): string {
  const site = object(metadata?.site);
  const devices = Array.isArray(metadata?.devices) ? metadata.devices : [];
  return name(site?.name) ?? name(devices.map(object).find((device) => device?.type === "site")?.name) ?? title;
}

function legacySlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function modernSlug(value: string): string {
  return legacySlug(value.normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
}

export type CachedEmsStatus<T> = ((refresh?: boolean) => Promise<T>) & {
  invalidate: () => void;
};

export function cacheEmsStatus<T>(collect: () => Promise<T>, now = Date.now): CachedEmsStatus<T> {
  let cached: { value: T; expiresAt: number } | undefined;
  let pending: Promise<T> | undefined;
  let generation = 0;
  const get = ((refresh = false) => {
    if (refresh) {
      cached = undefined;
      generation++;
    }
    if (cached && now() < cached.expiresAt) return Promise.resolve(cached.value);
    const currentGeneration = generation;
    pending ??= Promise.resolve().then(collect).then((value) => {
      if (generation === currentGeneration) {
        cached = { value, expiresAt: now() + CACHE_MS };
      }
      return value;
    }).finally(() => {
      pending = undefined;
    });
    return pending;
  }) as CachedEmsStatus<T>;
  get.invalidate = () => {
    cached = undefined;
    generation++;
  };
  return get;
}

async function bounded<T>(request: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("EMS status source timed out")), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

type Sources = {
  readText: (path: string) => Promise<string>;
  configExists: () => Promise<unknown>;
  supervisorVersion: () => Promise<unknown>;
  socket: (command: string, args: JsonObject, timeoutMs: number) => Promise<unknown>;
  now: () => number;
  packagePath: string;
};

export async function collectEmsStatus(sources: Sources) {
  const issues: Issue[] = [];
  const report = (code: string, entryId: string | null = null, path: string | null = null) =>
    issues.push({ code, entryId, path });
  const deadline = sources.now() + SCAN_TIMEOUT_MS;
  const request = (command: string, args: JsonObject = {}) => {
    const remaining = Math.min(SOURCE_TIMEOUT_MS, deadline - sources.now());
    if (remaining <= 0) return Promise.reject(new Error("EMS status scan timed out"));
    return bounded(sources.socket(command, args, remaining), remaining);
  };
  async function check<T>(code: string, read: () => Promise<T>, entryId: string | null = null): Promise<T | null> {
    try {
      return await read();
    } catch {
      report(code, entryId);
      return null;
    }
  }
  const readText = (path: string) => bounded(sources.readText(path), SOURCE_TIMEOUT_MS);
  const readJson = async (path: string) => record(JSON.parse(await readText(path)));

  const addon = check("addonVersion", async () => version(await bounded(sources.supervisorVersion(), SOURCE_TIMEOUT_MS)));
  const manifest = check("installedVersion", async () => {
    try {
      return await readJson(join(CONFIG_PATH, "custom_components", DOMAIN, "manifest.json"));
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
      await bounded(sources.configExists(), SOURCE_TIMEOUT_MS);
      return false as const;
    }
  });
  const packages = check("fileVersion", async () => {
    try {
      return version((await readJson(join(sources.packagePath, "version.json"))).version, true);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
  });
  const runtime = check("entryStates", async () =>
    records(await request("config_entries/get", { domain: DOMAIN }))
      .filter((entry) => entry.domain == null || entry.domain === DOMAIN));
  const stored = check("entryMetadata", async () =>
    parseConfigEntries(await readText(join(CONFIG_PATH, ".storage", "core.config_entries")))
      .filter((entry) => entry.domain === DOMAIN));
  const states = check("entityStates", async () => records(await request("get_states")));
  const entityRegistry = check("entityRegistry", async () => records(await request("config/entity_registry/list")));
  const deviceRegistry = check("deviceRegistry", async () => records(await request("config/device_registry/list")));

  const [liveEntries, storedEntries] = await Promise.all([runtime, stored]);
  const storedById = new Map(storedEntries?.map((entry) => [entry.entry_id, entry]));
  const dashboardNames = new Map<string, string>();
  const entries = (liveEntries ?? storedEntries)?.flatMap((entry): Entry[] => {
    if (entry.source === "ignore") return [];
    const entryId = name(entry.entry_id);
    const title = name(entry.title);
    if (!entryId || !title) {
      report("entryIdentity", entryId);
      return [];
    }
    const metadata = object(storedById.get(entryId)?.data);
    const displayName = siteName(metadata ?? undefined, title);
    if (metadata) dashboardNames.set(entryId, displayName);
    else report("entryMetadata", entryId);
    const state = liveEntries ? name(entry.state) : null;
    const disabledBy = entry.disabled_by !== undefined ? entry.disabled_by : storedById.get(entryId)?.disabled_by;
    const disabled = disabledBy === null || typeof disabledBy === "string" ? disabledBy !== null : null;
    if (state === null || disabled === null) report("entryStates", entryId);
    return [{
      entryId, title, slug: metadata ? name(modernSlug(displayName)) : null,
      siteId: title.toLowerCase().split(/\s+/).join("_"),
      kind: metadata ? (metadata.config_type === "hub" ? "hub" : "site") : null,
      state, disabled, disabledBy: name(disabledBy), disabledDevices: null, dashboards: null, automations: null,
    }];
  }) ?? null;

  const seenSlugs = new Set<string>();
  for (const entry of entries ?? []) {
    if (!dashboardNames.has(entry.entryId)) continue;
    if (!entry.slug || entries!.filter((candidate) => candidate.slug === entry.slug).length > 1) {
      report("entrySlug", entry.entryId);
      entry.slug = modernSlug(entry.title) + "_" + entry.entryId.toLowerCase();
    }
    if (seenSlugs.has(entry.slug)) entry.slug = entry.entryId.toLowerCase();
    seenSlugs.add(entry.slug);
  }

  const dashboards = entries?.length ? readDashboards(entries, dashboardNames, request, report) : Promise.resolve();
  const traces = entries?.length
    ? Promise.all((["automation", "script"] as const).map((domain) =>
      check(domain === "automation" ? "automationTraces" : "scriptTraces", async () =>
        records(await request("trace/list", { domain })))))
    : Promise.resolve([null, null] as const);

  const [addonVersion, manifestValue, fileVersion, allStates, allEntities, allDevices, [automationTraces, scriptTraces]] =
    await Promise.all([addon, manifest, packages, states, entityRegistry, deviceRegistry, traces, dashboards]);

  let vgInstalledVersion: string | null = null;
  if (manifestValue) {
    vgInstalledVersion = await check("installedVersion", async () => {
      if (manifestValue.domain !== DOMAIN) throw new Error("Unexpected manifest domain");
      return version(manifestValue.version);
    });
  }
  const installed = manifestValue === null ? null : manifestValue === false ? false : manifestValue.domain === DOMAIN ? true : null;
  const configured = entries?.length ? true
    : entries && !issues.some((issue) => issue.code === "entryIdentity") ? false : null;
  const stateById = new Map(allStates?.map((state) => [state.entity_id, state]));
  const registeredVersion = allEntities?.find((entity) =>
    entity.platform === DOMAIN && entity.unique_id === "integration_version");
  const versionState = stateById.get(registeredVersion?.entity_id ?? "sensor.integration_version");
  let vgRunningVersion: string | null = null;
  if (versionState || configured !== false && installed !== false) {
    vgRunningVersion = await check("runningVersion", async () => version(versionState?.state));
  }

  if (entries) {
    for (const entry of entries) {
      if (allDevices) {
        entry.disabledDevices = allDevices.flatMap((device) => {
          if (!Array.isArray(device.config_entries) || !device.config_entries.includes(entry.entryId)) return [];
          if (device.disabled_by === null) return [];
          const id = name(device.id);
          if (!id || typeof device.disabled_by !== "string") {
            report("deviceRegistry", entry.entryId);
            return [];
          }
          return [{ id, name: name(device.name_by_user) ?? name(device.name) ?? id }];
        }).sort((a, b) => a.name.localeCompare(b.name));
      }
    }
    readAutomations(entries, stateById, allEntities, allStates !== null, automationTraces, scriptTraces, report);
  }

  return { measuredAt: new Date(sources.now()).toISOString(), addonVersion, installed, configured,
    vgInstalledVersion, vgRunningVersion, fileVersion, entries, issues };
}

async function readDashboards(
  entries: Entry[],
  names: Map<string, string>,
  request: (command: string, args?: JsonObject) => Promise<unknown>,
  report: (code: string, entryId?: string | null, path?: string | null) => void,
) {
  const paths = new Set<string>(["lovelace"]);
  let defaultListed = false;
  try {
    for (const dashboard of records(await request("lovelace/dashboards/list"))) {
      const path = name(dashboard.url_path);
      if (path === "lovelace" || dashboard.url_path === null) defaultListed = true;
      if (path) paths.add(path);
      else if (dashboard.url_path !== null) report("dashboardList");
    }
  } catch {
    report("dashboardList");
  }
  for (const entry of entries) entry.dashboards = { legacy: [], modern: [] };
  const queue = [...paths];
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    let path: string | undefined;
    while ((path = queue.shift()) !== undefined) {
      const dashboardPath = "/" + path;
      try {
        const config = record(await request("lovelace/config", path === "lovelace" ? {} : { url_path: path }));
        if (config.views !== undefined && !Array.isArray(config.views)) throw new Error("Invalid dashboard views");
        const views = Array.isArray(config.views) ? config.views.map(record) : [];
        for (const [view, strategy] of [
          [null, object(config.strategy)] as const,
          ...views.map((view, index) => [name(view.path) ?? String(index), object(view.strategy)] as const),
        ]) {
          const type = name(strategy?.type)?.replace(/^custom:/, "");
          const legacy = type === "llm-virtual-grid-strategy";
          const hub = type === "ludero-ems-hub-strategy";
          if (!legacy && !hub && type !== "ludero-ems-strategy") continue;
          const strategyPath = view === null ? dashboardPath : dashboardPath + "/" + view;
          const entryId = name(strategy?.entry_id);
          const configEntryId = name(strategy?.config_entry_id);
          if (entryId && configEntryId && entryId !== configEntryId) {
            report("dashboardEntry", null, strategyPath);
            continue;
          }
          const explicitId = entryId ?? configEntryId;
          const normalize = legacy ? legacySlug : modernSlug;
          const configuredName = name(strategy?.site_name);
          const matches = explicitId
            ? entries.filter((entry) => entry.entryId === explicitId)
            : configuredName && normalize(configuredName)
              ? entries.filter((entry) => names.has(entry.entryId) &&
                normalize(names.get(entry.entryId)!) === normalize(configuredName))
              : [];
          if (matches.length !== 1) {
            if (matches.length > 1) {
              for (const match of matches) report("dashboardEntry", match.entryId, strategyPath);
            } else if (!explicitId) {
              report("dashboardEntry", null, strategyPath);
            }
            continue;
          }
          const [entry] = matches;
          if (entry.kind !== null && (entry.kind === "hub") !== hub) continue;
          entry.dashboards![legacy ? "legacy" : "modern"].push(strategyPath);
        }
      } catch (error) {
        if (path !== "lovelace" || defaultListed || errorCode(error) !== "config_not_found") {
          report("dashboardConfig", null, dashboardPath);
        }
      }
    }
  }));
  for (const entry of entries) {
    entry.dashboards!.legacy = [...new Set(entry.dashboards!.legacy)].sort();
    entry.dashboards!.modern = [...new Set(entry.dashboards!.modern)].sort();
  }
}

function latestRuns(traces: JsonObject[] | null): Map<string, Execution> | null {
  if (!traces) return null;
  const latest = new Map<string, Execution>();
  for (const trace of traces) {
    const id = name(trace.item_id);
    const finishedAt = name(object(trace.timestamp)?.finish);
    const failed = !!name(trace.error) || trace.script_execution === "error";
    if (!id || !finishedAt || !Number.isFinite(Date.parse(finishedAt)) || trace.not_triggered === true ||
        (!failed && trace.script_execution !== "finished")) continue;
    const previous = latest.get(id)?.finishedAt;
    if (previous && Date.parse(previous) >= Date.parse(finishedAt)) continue;
    latest.set(id, { status: failed ? "error" : "ok", finishedAt });
  }
  return latest;
}

function readAutomations(
  entries: Entry[],
  states: Map<unknown, JsonObject>,
  registry: JsonObject[] | null,
  hasStates: boolean,
  automationTraces: JsonObject[] | null,
  scriptTraces: JsonObject[] | null,
  report: (code: string, entryId?: string | null) => void,
) {
  if (!registry && !hasStates) return;
  for (const entry of entries) entry.automations = [];
  const registryById = new Map(registry?.map((entity) => [entity.entity_id, entity]));
  const entityIds = new Set([...registryById.keys(), ...states.keys()]);
  const runs = { automation: latestRuns(automationTraces), script: latestRuns(scriptTraces) };
  const unavailableEntries = new Set<string>();
  for (const value of entityIds) {
    const entityId = name(value);
    if (!entityId) continue;
    const [kind, objectId] = entityId.split(".", 2);
    if (kind !== "automation" && kind !== "script") continue;
    const registered = registryById.get(value);
    const state = states.get(value);
    const attributes = object(state?.attributes);
    const runtimeId = name(attributes?.id);
    const registeredId = name(registered?.unique_id);
    const entity = runtimeId && registeredId && runtimeId !== registeredId ? undefined : registered;
    const itemId = runtimeId ?? registeredId ?? (kind === "script" ? name(objectId) : null);
    const key = (itemId ?? objectId ?? "").toLowerCase();
    const matches = entries.filter((entry) => entry.siteId && key.startsWith(entry.siteId + "_"));
    if (matches.length > 1) {
      for (const entry of matches) report("automationEntry", entry.entryId);
      continue;
    }
    if (matches.length !== 1) continue;
    const [entry] = matches;
    const disabledReason = name(entity?.disabled_by) ? "registry" : kind === "automation" && state?.state === "off" ? "off" : null;
    const stateUnavailable = !disabledReason && (!state || state.state === "unavailable" || state.state === "unknown");
    if (stateUnavailable) unavailableEntries.add(entry.entryId);
    const domainRuns = runs[kind];
    const execution = (itemId ? domainRuns?.get(itemId) : undefined) ??
      { status: domainRuns ? "noTrace" : "unknown", finishedAt: null };
    entry.automations!.push({
      entityId, name: name(entity?.name) ?? name(attributes?.friendly_name) ?? name(entity?.original_name) ?? entityId,
      kind, disabledReason, stateUnavailable, execution,
    });
  }
  for (const entryId of unavailableEntries) report("automationState", entryId);
  for (const entry of entries) entry.automations!.sort((a, b) => a.entityId.localeCompare(b.entityId));
}

const snapshot = cacheEmsStatus(() => collectEmsStatus({
  readText: (path) => readFile(path, "utf-8"),
  configExists: () => stat(CONFIG_PATH),
  supervisorVersion: async () => {
    const response = await fetch("http://supervisor/addons/self/info", {
      headers: { Authorization: "Bearer " + Bun.env.SUPERVISOR_TOKEN },
      signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error("Supervisor version unavailable");
    return object(record(await response.json()).data)?.version;
  },
  socket: async (command, args, timeoutMs) => {
    await bounded(initWebsocketService(), timeoutMs);
    return await sendSocket(command, args, { timeoutMs, quiet: true });
  },
  now: Date.now,
  packagePath: Bun.env.HAPRO_CONFIG_FILES_PATH || "/homeassistant/hapro-files",
}));

export function invalidateEmsStatusCache(): void {
  snapshot.invalidate();
}

export async function getEmsStatus(refresh = false): Promise<Response> {
  return Response.json({ StatusCode: 200, data: await snapshot(refresh) });
}
