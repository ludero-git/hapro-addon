import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { inflateRawSync } from "node:zlib";
import { invalidateEmsStatusCache } from "./emsStatusController";

const DOMAIN = "ludero_virtual_grid";
const DEFAULT_CUSTOM_COMPONENTS_DIR = "/homeassistant/custom_components";
const DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_ZIP_BYTES = 100 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 5_000;

const VERSION_RE = /^v?\d+\.\d+\.\d+(?:(?:[.-]?(?:dev|a|alpha|b|beta|rc)\d*)|(?:[-+][0-9a-z.+-]+))?$/i;
const SHA256_RE = /^[a-f0-9]{64}$/i;

export type InstallVirtualGridInput = {
  version: string;
  sha256: string;
  downloadUrl: string;
};

export type InstallVirtualGridOptions = {
  customComponentsDir?: string;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  invalidateCache?: () => void;
  downloadTimeoutMs?: number;
  maxZipBytes?: number;
};

export class InstallError extends Error {
  readonly statusCode: number;
  readonly downloadStatus?: number;

  constructor(statusCode: number, message: string, downloadStatus?: number) {
    super(message);
    this.statusCode = statusCode;
    this.downloadStatus = downloadStatus;
  }
}

let installInProgress = false;

function normalizeVersion(value: string): string {
  return value.trim().replace(/^v/i, "");
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function recoverVirtualGridBackup(
  customComponentsDir = DEFAULT_CUSTOM_COMPONENTS_DIR,
): Promise<boolean> {
  const targetDir = join(customComponentsDir, DOMAIN);
  const backupDir = join(customComponentsDir, `.${DOMAIN}.bak`);
  if (!(await exists(targetDir)) && (await exists(backupDir))) {
    console.warn("Recovering Ludero Virtual Grid from previous backup directory.");
    await rename(backupDir, targetDir);
    return true;
  }
  return false;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

type ZipEntry = {
  name: string;
  isDirectory: boolean;
  compressionMethod: number;
  expectedCrc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

function sanitizeZipPath(rawName: string): string {
  if (!rawName || rawName.includes("\0") || rawName.includes("\\")) {
    throw new InstallError(422, "Archive contains an unsafe file path.");
  }
  if (rawName.startsWith("/") || /^[a-zA-Z]:/.test(rawName)) {
    throw new InstallError(422, "Archive contains an absolute file path.");
  }
  const normalized = rawName.replace(/\/+$/, "");
  if (!normalized) return "";
  const parts = normalized.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") {
      throw new InstallError(422, "Archive contains path traversal segments.");
    }
  }
  return parts.join("/");
}

function findEndOfCentralDirectory(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 65557);
  for (let offset = buf.length - 22; offset >= minOffset; offset--) {
    if (buf.readUInt32LE(offset) === 0x06054b50) {
      return offset;
    }
  }
  throw new InstallError(422, "Invalid ZIP archive: End of Central Directory not found.");
}

function parseZipEntries(buf: Buffer): ZipEntry[] {
  if (buf.length < 22) {
    throw new InstallError(422, "Invalid ZIP archive: file too small.");
  }
  const eocdOffset = findEndOfCentralDirectory(buf);
  const diskNumber = buf.readUInt16LE(eocdOffset + 4);
  const cdDisk = buf.readUInt16LE(eocdOffset + 6);
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdDisk !== 0) {
    throw new InstallError(422, "Multi-disk ZIP archives are not supported.");
  }
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new InstallError(422, "ZIP64 archives are not supported.");
  }
  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new InstallError(422, "ZIP archive contains too many entries.");
  }
  if (cdOffset + cdSize > buf.length) {
    throw new InstallError(422, "Invalid ZIP archive: Central Directory out of bounds.");
  }

  const entries: ZipEntry[] = [];
  let offset = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== 0x02014b50) {
      throw new InstallError(422, "Invalid ZIP archive: malformed Central Directory header.");
    }
    const flags = buf.readUInt16LE(offset + 8);
    const compressionMethod = buf.readUInt16LE(offset + 10);
    const expectedCrc32 = buf.readUInt32LE(offset + 16);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const externalAttr = buf.readUInt32LE(offset + 38);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);

    if (offset + 46 + nameLength + extraLength + commentLength > buf.length) {
      throw new InstallError(422, "Invalid ZIP archive: truncated entry metadata.");
    }
    if ((flags & 0x1) !== 0) {
      throw new InstallError(422, "Encrypted ZIP entries are not supported.");
    }
    if (compressionMethod !== 0 && compressionMethod !== 8) {
      throw new InstallError(422, `Unsupported ZIP compression method: ${compressionMethod}.`);
    }

    const unixType = (externalAttr >>> 16) & 0o170000;
    if (unixType === 0o120000) {
      throw new InstallError(422, "Archive contains a symlink, which is not permitted.");
    }

    const rawName = buf.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    const isDirectory = rawName.endsWith("/") || unixType === 0o040000;
    const sanitized = sanitizeZipPath(rawName);

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_UNCOMPRESSED_BYTES) {
      throw new InstallError(422, "ZIP archive exceeds maximum uncompressed size.");
    }

    if (sanitized) {
      entries.push({
        name: sanitized,
        isDirectory,
        compressionMethod,
        expectedCrc32,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });
    }

    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

function detectRootPrefix(entries: ZipEntry[]): string {
  const fileNames = entries.filter((entry) => !entry.isDirectory).map((entry) => entry.name);
  if (fileNames.length === 0) {
    throw new InstallError(422, "ZIP archive contains no files.");
  }

  const candidatePrefixes = [
    `custom_components/${DOMAIN}/`,
    `${DOMAIN}/`,
    "",
  ];

  for (const prefix of candidatePrefixes) {
    const manifestPath = `${prefix}manifest.json`;
    if (fileNames.includes(manifestPath) && fileNames.every((name) => name.startsWith(prefix))) {
      return prefix;
    }
  }

  throw new InstallError(422, "ZIP archive does not have a valid Virtual Grid root structure.");
}

async function extractZipSafely(zipPath: string, stagingDir: string): Promise<void> {
  const buf = await readFile(zipPath);
  const entries = parseZipEntries(buf);
  const rootPrefix = detectRootPrefix(entries);
  const resolvedStaging = resolve(stagingDir);

  await mkdir(resolvedStaging, { recursive: true });

  for (const entry of entries) {
    if (entry.isDirectory && rootPrefix.startsWith(`${entry.name}/`)) {
      continue;
    }
    if (!entry.name.startsWith(rootPrefix)) {
      throw new InstallError(422, "ZIP archive contains files outside the integration root.");
    }
    const relativePath = entry.name.slice(rootPrefix.length);
    if (!relativePath) continue;

    const targetPath = resolve(resolvedStaging, relativePath);
    if (targetPath !== resolvedStaging && !targetPath.startsWith(resolvedStaging + sep)) {
      throw new InstallError(422, "Resolved archive path escapes staging directory.");
    }

    if (entry.isDirectory) {
      await mkdir(targetPath, { recursive: true });
      continue;
    }

    const lh = entry.localHeaderOffset;
    if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
      throw new InstallError(422, "Invalid ZIP archive: malformed local file header.");
    }
    const lhNameLen = buf.readUInt16LE(lh + 26);
    const lhExtraLen = buf.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > buf.length) {
      throw new InstallError(422, "Invalid ZIP archive: truncated file data.");
    }

    const compressed = buf.subarray(dataStart, dataEnd);
    const content = entry.compressionMethod === 0
      ? compressed
      : inflateRawSync(compressed, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });

    if (content.length !== entry.uncompressedSize) {
      throw new InstallError(422, "ZIP entry uncompressed size mismatch.");
    }
    if (crc32(content) !== entry.expectedCrc32) {
      throw new InstallError(422, "ZIP entry CRC-32 checksum mismatch.");
    }

    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, content);
  }
}

async function downloadAndHashZip(
  downloadUrl: string,
  zipPath: string,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  timeoutMs: number,
  maxZipBytes: number,
): Promise<string> {
  let response: Response;
  try {
    response = await fetchImpl(downloadUrl, {
      method: "GET",
      headers: {},
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new InstallError(
      502,
      `Failed to download release archive: ${error instanceof Error ? error.message : "network error"}`,
    );
  }

  if (!response.ok) {
    throw new InstallError(
      502,
      `Release archive download failed with HTTP ${response.status}.`,
      response.status,
    );
  }

  if (!response.body) {
    throw new InstallError(502, "Release archive response contained an empty body.");
  }

  const hash = createHash("sha256");
  const writer = createWriteStream(zipPath);
  const reader = response.body.getReader();
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxZipBytes) {
        throw new InstallError(413, "Release archive exceeds maximum allowed size.");
      }
      hash.update(value);
      if (!writer.write(value)) {
        await new Promise<void>((resolveWrite, rejectWrite) => {
          writer.once("drain", resolveWrite);
          writer.once("error", rejectWrite);
        });
      }
    }
    await new Promise<void>((resolveEnd, rejectEnd) => {
      writer.end(() => resolveEnd());
      writer.once("error", rejectEnd);
    });
  } catch (error) {
    writer.destroy();
    await rm(zipPath, { force: true }).catch(() => { });
    throw error;
  }

  return hash.digest("hex");
}

function validateInput(body: unknown): InstallVirtualGridInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new InstallError(400, "Request body must be a JSON object.");
  }
  const record = body as Record<string, unknown>;
  const version = typeof record.version === "string" ? record.version.trim() : "";
  const sha256 = typeof record.sha256 === "string" ? record.sha256.trim().toLowerCase() : "";
  const downloadUrl = typeof record.downloadUrl === "string" ? record.downloadUrl.trim() : "";

  if (!version || !VERSION_RE.test(version)) {
    throw new InstallError(400, "Invalid or missing 'version' (expected AwesomeVersion/PEP 440 format).");
  }
  if (!sha256 || !SHA256_RE.test(sha256)) {
    throw new InstallError(400, "Invalid or missing 'sha256' (expected 64-character hex string).");
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(downloadUrl);
  } catch {
    throw new InstallError(400, "Invalid or missing 'downloadUrl'.");
  }
  if (parsedUrl.protocol !== "https:") {
    throw new InstallError(400, "'downloadUrl' must use HTTPS.");
  }

  return { version, sha256, downloadUrl };
}

export async function installVirtualGrid(
  input: InstallVirtualGridInput,
  options: InstallVirtualGridOptions = {},
): Promise<{ version: string; sha256: string }> {
  if (installInProgress) {
    throw new InstallError(409, "A Virtual Grid installation is already in progress.");
  }

  installInProgress = true;
  const customComponentsDir = options.customComponentsDir ?? DEFAULT_CUSTOM_COMPONENTS_DIR;
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const invalidateCache = options.invalidateCache ?? invalidateEmsStatusCache;
  const timeoutMs = options.downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const maxZipBytes = options.maxZipBytes ?? MAX_ZIP_BYTES;

  const targetDir = join(customComponentsDir, DOMAIN);
  const zipPath = join(customComponentsDir, `.${DOMAIN}.zip`);
  const stagingDir = join(customComponentsDir, `.${DOMAIN}.staging`);
  const backupDir = join(customComponentsDir, `.${DOMAIN}.bak`);

  try {
    await mkdir(customComponentsDir, { recursive: true });
    await recoverVirtualGridBackup(customComponentsDir);

    await rm(zipPath, { force: true });
    await rm(stagingDir, { recursive: true, force: true });

    const computedSha256 = await downloadAndHashZip(
      input.downloadUrl,
      zipPath,
      fetchImpl,
      timeoutMs,
      maxZipBytes,
    );

    if (computedSha256 !== input.sha256.toLowerCase()) {
      throw new InstallError(422, "Downloaded archive SHA-256 checksum mismatch.");
    }

    await extractZipSafely(zipPath, stagingDir);

    const manifestPath = join(stagingDir, "manifest.json");
    let manifest: Record<string, unknown>;
    try {
      const parsed = JSON.parse(await readFile(manifestPath, "utf-8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Manifest is not an object");
      }
      manifest = parsed as Record<string, unknown>;
    } catch {
      throw new InstallError(422, "Extracted archive has a missing or invalid manifest.json.");
    }

    if (manifest.domain !== DOMAIN) {
      throw new InstallError(422, `Unexpected manifest domain: ${String(manifest.domain)}.`);
    }
    const manifestVersion = typeof manifest.version === "string" ? manifest.version.trim() : "";
    if (!manifestVersion || normalizeVersion(manifestVersion) !== normalizeVersion(input.version)) {
      throw new InstallError(
        422,
        `Manifest version (${manifestVersion || "missing"}) does not match expected version (${input.version}).`,
      );
    }

    const templatesPath = join(stagingDir, "package_templates");
    let templatesStat;
    try {
      templatesStat = await stat(templatesPath);
    } catch {
      throw new InstallError(422, "Extracted archive is missing the package_templates directory.");
    }
    if (!templatesStat.isDirectory()) {
      throw new InstallError(422, "package_templates in archive is not a directory.");
    }

    const hadExisting = await exists(targetDir);
    if (hadExisting) {
      await rm(backupDir, { recursive: true, force: true });
      await rename(targetDir, backupDir);
    }

    try {
      await rename(stagingDir, targetDir);
    } catch (swapError) {
      if (hadExisting && (await exists(backupDir)) && !(await exists(targetDir))) {
        await rename(backupDir, targetDir).catch((restoreErr) => {
          console.error("Failed to restore Virtual Grid backup after swap error:", restoreErr);
        });
      }
      throw swapError;
    }

    if (hadExisting) {
      await rm(backupDir, { recursive: true, force: true }).catch(() => { });
    }
    await rm(zipPath, { force: true }).catch(() => { });

    invalidateCache();
    console.info(`Virtual Grid v${manifestVersion} installed successfully.`);
    return { version: manifestVersion, sha256: computedSha256 };
  } finally {
    await rm(zipPath, { force: true }).catch(() => { });
    await rm(stagingDir, { recursive: true, force: true }).catch(() => { });
    installInProgress = false;
  }
}

export async function handleInstallVirtualGrid(req: Request): Promise<Response> {
  try {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      throw new InstallError(400, "Invalid JSON request body.");
    }
    const input = validateInput(body);
    const result = await installVirtualGrid(input);
    return Response.json({ StatusCode: 200, data: result }, { status: 200 });
  } catch (error) {
    if (error instanceof InstallError) {
      console.error(`Virtual Grid install failed (${error.statusCode}): ${error.message}`);
      return Response.json(
        {
          StatusCode: error.statusCode,
          Message: error.message,
          ...(error.downloadStatus !== undefined ? { downloadStatus: error.downloadStatus } : {}),
        },
        { status: error.statusCode },
      );
    }
    console.error("Unexpected error during Virtual Grid install:", error instanceof Error ? error.message : error);
    return Response.json(
      { StatusCode: 500, Message: "Internal Server Error" },
      { status: 500 },
    );
  }
}
