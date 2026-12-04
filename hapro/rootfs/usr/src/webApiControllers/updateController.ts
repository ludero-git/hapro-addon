import * as helpers from "./apiHelperService";
import { getCurrentFileVersion } from "./fileController";
import { initWebsocketService, sendSocket } from "./websocketService";

type UpdateRefreshState = "idle" | "checking" | "completed" | "failed";

let updateRefreshStatus: {
  state: UpdateRefreshState;
  started_at?: string;
  finished_at?: string;
  result?: unknown;
  error?: string;
} = { state: "idle" };
let updateRefreshPromise: Promise<void> | null = null;

async function getUpdates() {
  try {
    const template = `
  {% set entities = states.update | selectattr('state', 'equalto', 'on') | list %}
  {% set skippedentities = states.update | selectattr('state', 'equalto', 'off') | selectattr('attributes.skipped_version', 'defined') | rejectattr('attributes.skipped_version', 'none') | list %}
  {% set entities = entities + skippedentities %}
  [
  {% for entity in entities %}
  {
  "version_current": {{ entity.attributes.installed_version | default('') | string | to_json }},
  "version_latest": {{ entity.attributes.latest_version | default('') | string | to_json }},
  "name": {{ entity.name | replace(' Update', '') | to_json }},
  "identifier": {{ entity.entity_id | replace('update.', '') | to_json }},
  "icon": {{ entity.attributes.entity_picture | default('') | string | to_json }},
  "update_running": {{ (true if entity.attributes.in_progress | default(false) else false) | to_json }},
  "skipped": {{ (entity.attributes.skipped_version | default(none) is not none) | to_json }}
  }{% if not loop.last %},{% endif %}
  {% endfor %}
  ]
  `;
    const response = await helpers.doHaInternalApiRequest(`/template`, "POST", {
      template: template,
    });
    const fileUpdateStream = await getCurrentFileVersion();
    const fileUpdate = await fileUpdateStream.json();
    var listOfUpdates: any[] = [];
    try {
      if (Array.isArray(response)) {
        listOfUpdates = response;
      } else if (typeof response === "string") {
        const parsed = JSON.parse(response);
        listOfUpdates = Array.isArray(parsed) ? parsed : [];
      } else {
        listOfUpdates = [];
      }
    }
    catch (error) {
      console.error("Error parsing updates response:", error instanceof Error ? error.message : error, "Response content:", response);
      listOfUpdates = [];
    }
    listOfUpdates = listOfUpdates.filter((u: any) => u && u.identifier !== "hapro-files");
    listOfUpdates.push({
      version_current: fileUpdate?.data?.version || 0,
      version_latest: null,
      name: fileUpdate?.data?.partner_name || "unknown",
      identifier: "hapro-files"
    });
    return new Response(
      JSON.stringify({ StatusCode: 200, data: listOfUpdates })
    );
  } catch (error) {
    console.error(error);
    return new Response(
      JSON.stringify({ StatusCode: 500, Message: "Internal Server Error" })
    );
  }
}

async function reloadUpdates() {
  if (updateRefreshPromise) {
    return new Response(
      JSON.stringify({ StatusCode: 202, data: updateRefreshStatus }),
      { status: 202 },
    );
  }

  updateRefreshStatus = {
    state: "checking",
    started_at: new Date().toISOString(),
  };

  updateRefreshPromise = (async () => {
    try {
      const [system, community] = await Promise.allSettled([
        reloadSupervisorUpdates(),
        reloadCommunityUpdates(),
      ]);
      if (system.status === "rejected" || community.status === "rejected") {
        const errors = [system, community]
          .filter((result) => result.status === "rejected")
          .map((result) => result.reason instanceof Error ? result.reason.message : String(result.reason));
        throw new Error(errors.join("; "));
      }
      updateRefreshStatus = {
        state: "completed",
        started_at: updateRefreshStatus.started_at,
        finished_at: new Date().toISOString(),
        // Keep the existing status field for clients on both community APIs.
        result: { ...system.value, hacs: community.value },
      };
    } catch (error) {
      console.error("Error reloading updates:", error);
      updateRefreshStatus = {
        state: "failed",
        started_at: updateRefreshStatus.started_at,
        finished_at: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      updateRefreshPromise = null;
    }
  })();

  return new Response(
    JSON.stringify({ StatusCode: 202, data: updateRefreshStatus }),
    { status: 202 },
  );
}

async function reloadSupervisorUpdates() {
  const supervisor = await checkSupervisorUpdates("/reload_updates", true);
  if (!supervisor) {
    // Older Supervisor versions use one command to refresh both sources.
    const combined = await checkSupervisorUpdates("/refresh_updates");
    return { supervisor: combined, apps: combined };
  }
  const apps = await checkSupervisorUpdates("/store/reload", true)
    ?? await checkSupervisorUpdates("/addons/reload");
  return { supervisor, apps };
}

async function checkSupervisorUpdates(path: string, allowMissing = false) {
  const { status, ok, text } = await helpers.fetchSupervisorResponse(path, "POST");
  if (allowMissing && (status === 404 || status === 405)) {
    return null;
  }
  let response: { result?: string; message?: string } | null;
  try {
    response = JSON.parse(text);
  } catch {
    throw new Error(`${path}: Invalid Supervisor response (HTTP ${status})`);
  }
  if (!ok || response?.result !== "ok") {
    throw new Error(`${path}: ${response?.message ?? `Unexpected Supervisor response (HTTP ${status})`}`);
  }
  return response;
}

function getReloadUpdatesStatus() {
  return new Response(
    JSON.stringify({ StatusCode: 200, data: updateRefreshStatus }),
  );
}

async function reloadCommunityUpdates() {
  await initWebsocketService();
  for (const provider of ["marketplace", "hacs"]) {
    let repositories;
    try {
      repositories = await sendSocket(`${provider}/repositories/list`, {}, { quiet: true });
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "unknown_command") continue;
      if (provider === "marketplace" && code === "not_loaded") break;
      throw error;
    }

    if (!Array.isArray(repositories)) {
      throw new Error(`Unexpected ${provider} repositories response`);
    }
    const installed = repositories.filter((repository) => repository?.installed);
    const failed: { repository: string; error: string }[] = [];
    const batchSize = 4;
    for (let offset = 0; offset < installed.length; offset += batchSize) {
      const results = await Promise.all(installed.slice(offset, offset + batchSize).map(async (repository) => {
        const repositoryId = String(repository.id ?? repository.full_name ?? "");
        try {
          if (!repositoryId) throw new Error("Missing repository ID");
          await sendSocket(`${provider}/repository/refresh`, { repository: repositoryId });
          return null;
        } catch (error) {
          return {
            repository: repository.full_name ?? (repositoryId || "unknown"),
            error: error instanceof Error ? error.message : String(error),
          };
        }
      }));
      failed.push(...results.filter((result) => result !== null));
    }
    if (failed.length) console.warn(`${provider} update refresh failures:`, failed);
    return { available: true, provider, checked: installed.length, failed };
  }
  return { available: false, checked: 0, failed: [] };
}

async function getIconOfUpdate(updateIdentifier) {
  try {
    const template = `
  {% set entity = states.update | selectattr('entity_id', 'search', 'update.${updateIdentifier}', ignorecase=True) | first %}
  {{ entity.attributes.entity_picture }}
  `;
    const response = await helpers.doHaInternalApiRequest(`/template`, "POST", {
      template: template,
    });
    if (typeof response !== "string")
      return new Response(
        JSON.stringify({ StatusCode: 404, Message: "Not Found" })
      );
    var icon = response;
    const baseUrl = "http://localhost:8123";
    if (!icon.includes("https")) {
      icon = `${baseUrl}${icon}`;
    }
    const imageResponse = await fetch(icon);
    if (!imageResponse.ok)
      return new Response("Failed to fetch icon", { status: 500 });

    const contentType =
      imageResponse.headers.get("Content-Type") || "image/png";

    const imageData = await imageResponse.arrayBuffer();
    return new Response(imageData, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=86400",
      },
    });
  } catch (error) {
    console.error(error);
    return new Response(
      JSON.stringify({ StatusCode: 500, Message: "Internal Server Error" })
    );
  }
}

async function performUpdate(updateIdentifier) {
  const idleTimeout = 3000;

  async function withTimeout(promise, timeout) {
    let timerId: ReturnType<typeof setTimeout>;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timerId = setTimeout(() => reject(new Error("Request timed out")), timeout);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timerId!));
  }
  try {
    const updateResult = await withTimeout(
      helpers.doHaInternalApiRequest(`/services/update/install`, "POST", {
        entity_id: `update.${updateIdentifier}`,
      }),
      idleTimeout
    );
    if (updateResult.includes("400 Bad Request") || updateResult.length === 0)
      return new Response(
        JSON.stringify({ StatusCode: 400, Message: "Bad Request" })
      );
    return new Response(
      JSON.stringify({ StatusCode: 200, result: updateResult })
    );
  } catch (error) {
    if (error.message === "Request timed out") {
      return new Response(
        JSON.stringify({ StatusCode: 200, Message: "Update in progress" })
      );
    }
    return new Response(
      JSON.stringify({ StatusCode: 500, Message: "Internal Server Error" })
    );
  }
}

async function skipUpdate(updateIdentifier) {
  try {
    const updateResult = await helpers.doHaInternalApiRequest(
      `/services/update/skip`,
      "POST",
      { entity_id: `update.${updateIdentifier}` }
    );
    if (updateResult.includes("400 Bad Request") || updateResult.length === 0)
      return new Response(
        JSON.stringify({ StatusCode: 400, Message: "Bad Request" })
      );
    return new Response(
      JSON.stringify({ StatusCode: 200, result: updateResult })
    );
  } catch (error) {
    console.error(error);
    return new Response(
      JSON.stringify({ StatusCode: 500, Message: "Internal Server Error" })
    );
  }
}

async function clearSkippedUpdate(updateIdentifier) {
  try {
    const updateResult = await helpers.doHaInternalApiRequest(
      `/services/update/clear_skipped`,
      "POST",
      { entity_id: `update.${updateIdentifier}` }
    );
    if (updateResult.includes("400 Bad Request") || updateResult.length === 0)
      return new Response(
        JSON.stringify({ StatusCode: 400, Message: "Bad Request" })
      );
    return new Response(
      JSON.stringify({ StatusCode: 200, result: updateResult })
    );
  } catch (error) {
    console.error(error);
    return new Response(
      JSON.stringify({ StatusCode: 500, Message: "Internal Server Error" })
    );
  }
}

export {
  getUpdates,
  reloadUpdates,
  getReloadUpdatesStatus,
  getIconOfUpdate,
  performUpdate,
  skipUpdate,
  clearSkippedUpdate,
};
