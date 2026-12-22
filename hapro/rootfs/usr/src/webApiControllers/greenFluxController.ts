import { lstat } from "node:fs/promises";
import { addConnectListener, sendSocket, subscribeToEvent } from "./websocketService";

type CoreRegistration = {
  entry_id: string;
  webhook_id: string;
  api_url: string;
  charger_ids: string[];
};

type EventEnvelope = { type: string; timestamp?: string; data?: Record<string, unknown>[] };

const deliveryTypes = new Set(["stations", "notification", "metervalues", "session", "location", "heartbeat"]);
let entries: CoreRegistration[] = [];
let lastRead = 0;
let reading: Promise<CoreRegistration[]> | undefined;

function postLocalWebhook(webhookId: string, body: EventEnvelope) {
  const haPort = Bun.env.HA_PORT || "8123";
  return fetch(`http://127.0.0.1:${haPort}/api/webhook/${webhookId}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
}

function requestCore(path: string, method: "GET" | "POST", body?: EventEnvelope) {
  return fetch(`http://supervisor/core/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${Bun.env.SUPERVISOR_TOKEN}`,
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(2500),
  });
}

function isRegistration(value: unknown): value is CoreRegistration {
  if (!value || typeof value !== "object") return false;
  const entry = value as CoreRegistration;
  return typeof entry.entry_id === "string" && typeof entry.api_url === "string"
    && typeof entry.webhook_id === "string" && /^[a-f0-9]{64}$/.test(entry.webhook_id)
    && Array.isArray(entry.charger_ids) && entry.charger_ids.every((id) => typeof id === "string");
}

async function loadRegistry(): Promise<CoreRegistration[]> {
  const started = Date.now();
  const response = await requestCore("/greenflux/registry", "GET");
  if (response.status === 404) {
    // Core can answer before the custom integration has registered its view.
    const core = await requestCore("/config", "GET");
    const config = core.ok
      ? await core.json() as { state?: string; safe_mode?: boolean; recovery_mode?: boolean }
      : null;
    if (config?.state?.toUpperCase() !== "RUNNING" || config.safe_mode || config.recovery_mode) {
      throw new Error("Home Assistant cannot provide a complete registry");
    }
    entries = [];
  } else {
    if (!response.ok) throw new Error("GreenFlux registry unavailable");
    const body = await response.json() as { entries?: unknown[] };
    if (!Array.isArray(body.entries) || !body.entries.every(isRegistration)) {
      throw new Error("Invalid GreenFlux registry");
    }
    entries = body.entries;
  }
  lastRead = started;
  return entries;
}

function readRegistry(): Promise<CoreRegistration[]> {
  if (Date.now() - lastRead < 3000) return Promise.resolve(entries);
  return reading ??= loadRegistry().finally(() => { reading = undefined; });
}

function refreshRegistry(): void {
  lastRead = 0;
  void readRegistry().catch(() => {
    console.debug("GreenFlux registry will be refreshed on the next inventory request");
  });
}

export function initGreenFluxService(): void {
  addConnectListener(() => {
    void sendSocket("subscribe_events", { event_type: "greenflux_registry_changed" }, { quiet: true })
      .then(refreshRegistry)
      .catch(() => { console.debug("GreenFlux registry event subscription unavailable"); });
  });
  subscribeToEvent("greenflux_registry_changed", refreshRegistry);
}

export async function getGreenFluxRegistry(): Promise<Response> {
  try {
    const registry = await readRegistry();
    return Response.json({
      entries: registry.map(({ entry_id, webhook_id, api_url, charger_ids }) => ({
        entry_id, api_url, charger_ids,
        generation: Bun.CryptoHasher.hash("sha256", webhook_id, "hex"),
      })),
    });
  } catch {
    return Response.json({ entries: [] }, { status: 503 });
  }
}

function isEvent(value: unknown): value is EventEnvelope {
  if (!value || typeof value !== "object") return false;
  const event = value as EventEnvelope;
  return deliveryTypes.has(event.type)
    && (event.type === "heartbeat" || (
      Array.isArray(event.data) && event.data.length <= 10000
      && event.data.every((item) => item && typeof item === "object" && !Array.isArray(item))
    ));
}

export async function forwardGreenFluxEvent(req: Request): Promise<Response> {
  let payload: { entry_id?: string; generation?: string; event?: unknown };
  try {
    payload = await req.json();
  } catch {
    return Response.json({ delivered: false }, { status: 400 });
  }
  if (!payload || typeof payload.entry_id !== "string" || typeof payload.generation !== "string"
    || !isEvent(payload.event)) {
    return Response.json({ delivered: false }, { status: 400 });
  }
  try {
    const registry = await readRegistry();
    const entry = registry.find((item) => item.entry_id === payload.entry_id
      && Bun.CryptoHasher.hash("sha256", item.webhook_id, "hex") === payload.generation);
    if (!entry) return Response.json({ delivered: false }, { status: 409 });

    const response = await postLocalWebhook(entry.webhook_id, payload.event);
    const result = response.ok ? await response.json().catch(() => null) as { accepted?: boolean } | null : null;
    const delivered = result?.accepted === true;
    if (!delivered) lastRead = 0;
    return Response.json({ delivered }, { status: delivered ? 200 : 502 });
  } catch {
    lastRead = 0;
    return Response.json({ delivered: false }, { status: 502 });
  }
}


function stripYamlComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

/** Inventory references without returning configuration contents. */
export async function getGreenFluxYamlInventory(): Promise<Response> {
  const paths: string[] = [];
  let inspected = 0;
  let truncated = false;
  const glob = new Bun.Glob("**/*.{yaml,yml}");
  for await (const path of glob.scan({ cwd: "/homeassistant", followSymlinks: false })) {
    const normalized = path.replaceAll("\\", "/");
    if (normalized.startsWith("custom_components/") || normalized.startsWith(".")) continue;
    if (++inspected > 10000 || paths.length >= 1000) {
      truncated = true;
      break;
    }
    const absolute = `/homeassistant/${path}`;
    try {
      const file = await lstat(absolute);
      if (!file.isFile()) continue;
      if (file.size > 2_000_000) {
        truncated = true;
        continue;
      }
      const content = await Bun.file(absolute).text();
      if (content.split(/\r?\n/).some((line) => /greenflux\.com/i.test(stripYamlComment(line)))) {
        paths.push(path);
      }
    } catch {
      truncated = true;
    }
  }
  return Response.json({ paths: paths.sort(), truncated });
}
