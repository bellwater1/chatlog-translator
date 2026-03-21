import { BrowserWindow, app, clipboard, dialog, globalShortcut, ipcMain, screen } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type OverlayBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type OverlayPreferences = {
  visible: boolean;
  translationEnabled: boolean;
  theme: "1" | "2";
  fontSize: number;
  opacity: number;
  messageCount: number;
  showOnlyWhenEsoRunning: boolean;
  savedBounds: OverlayBounds | null;
  chatLogPath: string;
  translationProvider: "azure" | "deepl";
  azureApiKey: string;
  azureApiRegion: string;
  deeplApiKey: string;
  deeplApiEndpoint: string;
  enabledChannels: string[];
};

type ChatLogEntry = {
  timestamp: string;
  time: string;
  channelId: number;
  channel: string;
  speaker: string;
  original: string;
  translated: string;
};

type DictionaryItem = {
  source: string;
  target: string;
  type: string;
  role: "abbreviation" | "proper_noun" | "game_term" | "pattern" | "expression_fix";
};

type ChatLogStatus = {
  state: "idle" | "watching" | "connected" | "error";
  label: string;
};

const overlayState = {
  visible: false,
  translationEnabled: false,
  theme: "1" as "1" | "2",
  fontSize: 12,
  opacity: 56,
  messageCount: 3,
  showOnlyWhenEsoRunning: true,
  chatLogPath: "",
  translationProvider: "azure" as "azure" | "deepl",
  azureApiKey: "",
  azureApiRegion: "",
  deeplApiKey: "",
  deeplApiEndpoint: "https://api-free.deepl.com",
  dictionaryItems: [
    { source: "WTT", target: "교환 구함", type: "채팅", role: "abbreviation" },
    { source: "trial", target: "트라이얼", type: "전투", role: "game_term" },
    { source: "LF tank", target: "탱커 구함", type: "모집", role: "pattern" }
  ] as DictionaryItem[],
  enabledChannels: ["파티", "귓속말", "이벤트", "NPC"],
  editMode: false,
  savedBounds: null as OverlayBounds | null,
  draftBounds: null as OverlayBounds | null
};

let mainWindow: BrowserWindow | null = null;
let overlayWindow: BrowserWindow | null = null;
let writerWindow: BrowserWindow | null = null;
let chatLogWatcherPath: string | null = null;
let chatLogWatcherTimer: NodeJS.Timeout | null = null;
let esoProcessWatcherTimer: NodeJS.Timeout | null = null;
let chatLogOffset = 0;
let chatLogEntries: ChatLogEntry[] = [];
let esoRunning = false;
let chatLogStatus: ChatLogStatus = {
  state: "idle",
  label: "ChatLog 대기 중"
};
let translationStatusLabel = "번역 대기 중";
const translationCache = new Map<string, string>();

const MAX_CHATLOG_ENTRIES = 80;
const INITIAL_TRANSLATION_COUNT = 5;
const WRITER_WINDOW_SHORTCUT = "CommandOrControl+Enter";

function getSettingsPath() {
  return path.join(app.getPath("userData"), "overlay-settings.json");
}

function getTranslatedLogPath() {
  return path.join(app.getPath("userData"), "translated-chatlog.txt");
}

function getErrorLogPath() {
  return path.join(app.getPath("userData"), "error.log");
}

function getDictionaryPath() {
  return path.join(app.getPath("userData"), "dictionary.json");
}

function getBundledGlossaryPath() {
  return path.join(app.getAppPath(), "resources", "esokr-glossary.json");
}

function getAppIconPath() {
  const candidates = [
    path.join(app.getAppPath(), "build", "icon.png"),
    path.join(process.resourcesPath, "build", "icon.png"),
    path.join(process.resourcesPath, "app.asar.unpacked", "build", "icon.png"),
    path.join(path.dirname(app.getPath("exe")), "resources", "build", "icon.png")
  ];

  return candidates.find((candidate) => fs.existsSync(candidate));
}

function normalizeDictionaryRole(role: unknown): DictionaryItem["role"] | null {
  switch (role) {
    case "abbreviation":
    case "proper_noun":
    case "game_term":
    case "pattern":
    case "expression_fix":
      return role;
    case "replace":
    case "약어":
    case "abbr":
      return "abbreviation";
    case "preprocess":
    case "고유명사":
    case "proper noun":
      return "proper_noun";
    case "게임 용어":
    case "term":
      return "game_term";
    case "패턴":
    case "rule":
      return "pattern";
    case "postprocess":
    case "표현 보정":
    case "expression fix":
      return "expression_fix";
    default:
      return null;
  }
}

function normalizeDictionaryItems(items: unknown): DictionaryItem[] {
  if (!Array.isArray(items)) {
    return [];
  }

  return items.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }

    const record = item as Record<string, unknown>;
    const role = normalizeDictionaryRole(record.role);

    if (
      typeof record.source !== "string" ||
      typeof record.target !== "string" ||
      typeof record.type !== "string" ||
      !role
    ) {
      return [];
    }

    return [
      {
        source: record.source,
        target: record.target,
        type: record.type,
        role
      }
    ];
  });
}

function mergeDictionaryItems(...groups: DictionaryItem[][]) {
  const merged = new Map<string, DictionaryItem>();

  groups.flat().forEach((item) => {
    const key = `${item.source.trim().toLowerCase()}\u0000${item.target.trim()}\u0000${item.role}`;
    if (!merged.has(key)) {
      merged.set(key, item);
    }
  });

  return [...merged.values()];
}

function stringifyErrorPayload(payload: unknown) {
  if (payload instanceof Error) {
    return {
      message: payload.message,
      stack: payload.stack
    };
  }

  if (typeof payload === "object" && payload !== null) {
    try {
      return JSON.parse(JSON.stringify(payload));
    } catch {
      return { value: String(payload) };
    }
  }

  return { value: String(payload) };
}

function appendErrorLog(scope: string, payload: unknown) {
  try {
    const line = JSON.stringify({
      timestamp: new Date().toISOString(),
      scope,
      ...stringifyErrorPayload(payload)
    });

    fs.appendFileSync(getErrorLogPath(), `${line}\n`, "utf8");
  } catch (error) {
    console.error("Failed to write error log:", error);
  }
}

function setChatLogStatus(nextStatus: ChatLogStatus) {
  chatLogStatus = nextStatus;
  mainWindow?.webContents.send("chatlog:status", {
    ...chatLogStatus,
    label: `${chatLogStatus.label} · ${translationStatusLabel}`
  });
}

function setTranslationStatusLabel(nextLabel: string) {
  translationStatusLabel = nextLabel;
  mainWindow?.webContents.send("chatlog:status", {
    ...chatLogStatus,
    label: `${chatLogStatus.label} · ${translationStatusLabel}`
  });
}

function saveDictionaryFile() {
  fs.writeFileSync(
    getDictionaryPath(),
    JSON.stringify({ items: overlayState.dictionaryItems }, null, 2),
    "utf8"
  );
}

function loadBundledGlossaryFile() {
  try {
    const glossaryPath = getBundledGlossaryPath();
    if (!fs.existsSync(glossaryPath)) {
      return [];
    }

    const raw = fs.readFileSync(glossaryPath, "utf8");
    const parsed = JSON.parse(raw) as { items?: DictionaryItem[] };
    return normalizeDictionaryItems(parsed.items);
  } catch (error) {
    console.error("Failed to load bundled glossary file:", error);
    return [];
  }
}

function loadDictionaryFile() {
  try {
    const dictionaryPath = getDictionaryPath();
    const bundledItems = loadBundledGlossaryFile();
    const defaultItems = mergeDictionaryItems(overlayState.dictionaryItems, bundledItems);

    if (!fs.existsSync(dictionaryPath)) {
      overlayState.dictionaryItems = defaultItems;
      saveDictionaryFile();
      return;
    }

    const raw = fs.readFileSync(dictionaryPath, "utf8");
    const parsed = JSON.parse(raw) as { items?: DictionaryItem[] };
    const userItems = normalizeDictionaryItems(parsed.items);
    const mergedItems = mergeDictionaryItems(userItems, defaultItems);
    overlayState.dictionaryItems = mergedItems;

    if (mergedItems.length !== userItems.length) {
      saveDictionaryFile();
    }
  } catch (error) {
    console.error("Failed to load dictionary file:", error);
  }
}

function clampFontSize(fontSize: number) {
  return Math.max(9, Math.min(15, Math.round(fontSize)));
}

function clampOpacity(opacity: number) {
  return Math.max(0, Math.min(100, Math.round(opacity)));
}

function clampMessageCount(messageCount: number) {
  return Math.max(1, Math.min(10, Math.round(messageCount)));
}

function isOverlayBounds(value: unknown): value is OverlayBounds {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  return ["x", "y", "width", "height"].every(
    (key) => typeof candidate[key] === "number" && Number.isFinite(candidate[key] as number)
  );
}

function formatTime(timestamp: string) {
  const match = timestamp.match(/T(\d{2}:\d{2})/);
  return match ? match[1] : timestamp;
}

function normalizeChannelLabel(channel: string) {
  switch (channel) {
    case "Party":
      return "파티";
    case "Whisper":
      return "귓속말";
    case "General":
      return "일반";
    case "Zone":
      return "존";
    case "Event":
      return "이벤트";
    case "Guild":
      return "길드";
    case "Officer":
      return "오피서";
    default:
      return channel;
  }
}

function mapChannel(channelId: number) {
  if (channelId === 0 || channelId === 1 || channelId === 6) {
    return "일반";
  }

  if (channelId === 2 || channelId === 4) {
    return "귓속말";
  }

  if (channelId === 3) {
    return "파티";
  }

  if (channelId === 7 || channelId === 8 || channelId === 9 || channelId === 10) {
    return "NPC";
  }

  if (channelId === 11) {
    return "이벤트";
  }

  if (channelId >= 31 && channelId <= 34) {
    return "존";
  }

  if (channelId >= 12 && channelId <= 16) {
    return "길드";
  }

  if (channelId >= 17 && channelId <= 21) {
    return "오피서";
  }

  if (channelId >= 22 && channelId <= 30) {
    return "User";
  }

  return `채널 ${channelId}`;
}

function isChannelEnabled(channel: string) {
  return overlayState.enabledChannels.includes(channel);
}

function parseChatLogLine(line: string): ChatLogEntry | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }

  const spaceIndex = trimmed.indexOf(" ");
  if (spaceIndex === -1) {
    return null;
  }

  const timestamp = trimmed.slice(0, spaceIndex);
  const payload = trimmed.slice(spaceIndex + 1);
  const firstComma = payload.indexOf(",");
  const secondComma = payload.indexOf(",", firstComma + 1);

  if (firstComma === -1 || secondComma === -1) {
    return null;
  }

  const channelId = Number(payload.slice(0, firstComma));
  const channel = mapChannel(channelId);
  const speaker = payload.slice(firstComma + 1, secondComma).trim();
  const original = payload.slice(secondComma + 1).trim();

  if (!Number.isFinite(channelId) || !original) {
    return null;
  }

  if (!isChannelEnabled(channel)) {
    return null;
  }

  return {
    timestamp,
    time: formatTime(timestamp),
    channelId,
    channel,
    speaker,
    original,
    translated: original
  };
}

function stripEsoMarkup(text: string) {
  return text
    .replace(/\|H\d:[^|]*\|h([^|]*)\|h/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildDictionaryPattern(source: string, role: DictionaryItem["role"]) {
  const escaped = escapeRegExp(source.trim());

  if (!escaped) {
    return null;
  }

  const hasWordChars = /[A-Za-z0-9]/.test(source);
  const hasWhitespace = /\s/.test(source);

  if (role === "proper_noun" || role === "abbreviation" || role === "game_term") {
    if (hasWordChars) {
      return new RegExp(`(^|[^A-Za-z0-9])(${escaped})(?=[^A-Za-z0-9]|$)`, "gi");
    }
    return new RegExp(escaped, "g");
  }

  if (role === "pattern") {
    if (hasWhitespace && hasWordChars) {
      return new RegExp(`(^|[^A-Za-z0-9])(${escaped})(?=[^A-Za-z0-9]|$)`, "gi");
    }
    return hasWordChars
      ? new RegExp(`(^|[^A-Za-z0-9])(${escaped})(?=[^A-Za-z0-9]|$)`, "gi")
      : new RegExp(escaped, "g");
  }

  return hasWhitespace ? new RegExp(escaped, "gi") : new RegExp(escaped, "gi");
}

function applyDictionary(text: string, roles: Array<DictionaryItem["role"]>) {
  return overlayState.dictionaryItems.reduce((current, item) => {
    const source = item.source.trim();
    const target = item.target.trim();

    if (!source || !target || !roles.includes(item.role)) {
      return current;
    }

    const pattern = buildDictionaryPattern(source, item.role);
    if (!pattern) {
      return current;
    }

    if (pattern.source.startsWith("(^|[^A-Za-z0-9])(")) {
      return current.replace(pattern, (_match, prefix) => `${prefix}${target}`);
    }

    return current.replace(pattern, target);
  }, text);
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function canTranslate() {
  return (
    overlayState.translationEnabled &&
    canUseTranslationProvider()
  );
}

function canUseTranslationProvider() {
  if (overlayState.translationProvider === "azure") {
    return (
      overlayState.azureApiKey.trim().length > 0 &&
      overlayState.azureApiRegion.trim().length > 0
    );
  }

  if (overlayState.translationProvider === "deepl") {
    return (
      overlayState.deeplApiKey.trim().length > 0 &&
      overlayState.deeplApiEndpoint.trim().length > 0
    );
  }

  return false;
}

function getDeepLApiBase() {
  return overlayState.deeplApiEndpoint.trim().replace(/\/+$/, "");
}

async function translateWithAzure(text: string) {
  const normalizedText = stripEsoMarkup(text);
  if (!normalizedText) {
    return text;
  }

  const cacheKey = `azure:${normalizedText}`;
  const cached = translationCache.get(cacheKey);
  if (cached) {
    console.info("[translator] cache hit", {
      provider: "azure",
      length: normalizedText.length,
      preview: normalizedText.slice(0, 80)
    });
    return cached;
  }

  console.info("[translator] request", {
    provider: "azure",
    mode: "single",
    length: normalizedText.length,
    preview: normalizedText.slice(0, 80)
  });

  const response = await fetch(
    "https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&from=en&to=ko",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Ocp-Apim-Subscription-Key": overlayState.azureApiKey.trim(),
        "Ocp-Apim-Subscription-Region": overlayState.azureApiRegion.trim()
      },
      body: JSON.stringify([{ text: normalizedText }])
    }
  );

  console.info("[translator] response", {
    provider: "azure",
    mode: "single",
    status: response.status,
    ok: response.ok,
    length: normalizedText.length
  });

  if (!response.ok) {
    console.error("[translator] request failed", {
      provider: "azure",
      mode: "single",
      status: response.status,
      preview: normalizedText.slice(0, 80)
    });
    appendErrorLog("translator.azure.single", {
      status: response.status,
      preview: normalizedText.slice(0, 160)
    });
    throw new Error(`Azure Translator request failed: ${response.status}`);
  }

  const data = (await response.json()) as Array<{
    translations?: Array<{ text?: string }>;
  }>;

  const translated =
    data[0]?.translations?.[0]?.text?.trim() || normalizedText;

  translationCache.set(cacheKey, translated);
  return translated;
}

async function translateWithAzureDirection(text: string, from: "en" | "ko", to: "en" | "ko") {
  const normalizedText = stripEsoMarkup(text);
  if (!normalizedText) {
    return text;
  }

  const cacheKey = `azure:${from}:${to}:${normalizedText}`;
  const cached = translationCache.get(cacheKey);
  if (cached) {
    console.info("[translator] cache hit", {
      provider: "azure",
      direction: `${from}->${to}`,
      length: normalizedText.length,
      preview: normalizedText.slice(0, 80)
    });
    return cached;
  }

  console.info("[translator] request", {
    provider: "azure",
    direction: `${from}->${to}`,
    mode: "single",
    length: normalizedText.length,
    preview: normalizedText.slice(0, 80)
  });

  const response = await fetch(
    `https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&from=${from}&to=${to}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Ocp-Apim-Subscription-Key": overlayState.azureApiKey.trim(),
        "Ocp-Apim-Subscription-Region": overlayState.azureApiRegion.trim()
      },
      body: JSON.stringify([{ text: normalizedText }])
    }
  );

  console.info("[translator] response", {
    provider: "azure",
    direction: `${from}->${to}`,
    mode: "single",
    status: response.status,
    ok: response.ok,
    length: normalizedText.length
  });

  if (!response.ok) {
    console.error("[translator] request failed", {
      provider: "azure",
      direction: `${from}->${to}`,
      mode: "single",
      status: response.status,
      preview: normalizedText.slice(0, 80)
    });
    appendErrorLog("translator.azure.direction", {
      from,
      to,
      status: response.status,
      preview: normalizedText.slice(0, 160)
    });
    throw new Error(`Azure Translator request failed: ${response.status}`);
  }

  const data = (await response.json()) as Array<{
    translations?: Array<{ text?: string }>;
  }>;

  const translated = data[0]?.translations?.[0]?.text?.trim() || normalizedText;
  translationCache.set(cacheKey, translated);
  return translated;
}

async function translateWithDeepLDirection(text: string, from: "en" | "ko", to: "en" | "ko") {
  const normalizedText = stripEsoMarkup(text);
  if (!normalizedText) {
    return text;
  }

  const cacheKey = `deepl:${from}:${to}:${normalizedText}`;
  const cached = translationCache.get(cacheKey);
  if (cached) {
    console.info("[translator] cache hit", {
      provider: "deepl",
      direction: `${from}->${to}`,
      length: normalizedText.length,
      preview: normalizedText.slice(0, 80)
    });
    return cached;
  }

  console.info("[translator] request", {
    provider: "deepl",
    direction: `${from}->${to}`,
    mode: "single",
    length: normalizedText.length,
    preview: normalizedText.slice(0, 80)
  });

  const response = await fetch(`${getDeepLApiBase()}/v2/translate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `DeepL-Auth-Key ${overlayState.deeplApiKey.trim()}`
    },
    body: JSON.stringify({
      text: [normalizedText],
      source_lang: from.toUpperCase(),
      target_lang: to.toUpperCase()
    })
  });

  console.info("[translator] response", {
    provider: "deepl",
    direction: `${from}->${to}`,
    mode: "single",
    status: response.status,
    ok: response.ok,
    length: normalizedText.length
  });

  if (!response.ok) {
    console.error("[translator] request failed", {
      provider: "deepl",
      direction: `${from}->${to}`,
      mode: "single",
      status: response.status,
      preview: normalizedText.slice(0, 80)
    });
    appendErrorLog("translator.deepl.direction", {
      from,
      to,
      status: response.status,
      preview: normalizedText.slice(0, 160)
    });
    throw new Error(`DeepL request failed: ${response.status}`);
  }

  const data = (await response.json()) as {
    translations?: Array<{ text?: string }>;
  };

  const translated = data.translations?.[0]?.text?.trim() || normalizedText;
  translationCache.set(cacheKey, translated);
  return translated;
}

async function translateBatchWithAzure(texts: string[]) {
  const normalizedTexts = texts.map((text) =>
    applyDictionary(stripEsoMarkup(text), ["abbreviation", "proper_noun", "pattern"])
  );
  const translatedResults = [...normalizedTexts];
  const uncachedTexts: string[] = [];
  const uncachedIndexes: number[] = [];

  normalizedTexts.forEach((text, index) => {
    if (!text) {
      return;
    }

    const cached = translationCache.get(`azure:${text}`);
    if (cached) {
      translatedResults[index] = cached;
      return;
    }

    uncachedTexts.push(text);
    uncachedIndexes.push(index);
  });

  if (uncachedTexts.length === 0) {
    return translatedResults;
  }

  console.info("[translator] request", {
    provider: "azure",
    mode: "batch",
    count: uncachedTexts.length,
    previews: uncachedTexts.slice(0, 3).map((text) => text.slice(0, 60))
  });

  const response = await fetch(
    "https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&from=en&to=ko",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Ocp-Apim-Subscription-Key": overlayState.azureApiKey.trim(),
        "Ocp-Apim-Subscription-Region": overlayState.azureApiRegion.trim()
      },
      body: JSON.stringify(uncachedTexts.map((text) => ({ text })))
    }
  );

  console.info("[translator] response", {
    provider: "azure",
    mode: "batch",
    status: response.status,
    ok: response.ok,
    count: uncachedTexts.length
  });

  if (!response.ok) {
    console.error("[translator] request failed", {
      provider: "azure",
      mode: "batch",
      status: response.status,
      count: uncachedTexts.length,
      previews: uncachedTexts.slice(0, 3).map((text) => text.slice(0, 60))
    });
    appendErrorLog("translator.azure.batch", {
      status: response.status,
      count: uncachedTexts.length,
      previews: uncachedTexts.slice(0, 5).map((text) => text.slice(0, 160))
    });
    throw new Error(`Azure Translator request failed: ${response.status}`);
  }

  const data = (await response.json()) as Array<{
    translations?: Array<{ text?: string }>;
  }>;

  uncachedTexts.forEach((text, batchIndex) => {
    const translated = data[batchIndex]?.translations?.[0]?.text?.trim() || text;
    const postprocessed = applyDictionary(translated, ["game_term", "expression_fix"]);
    translationCache.set(`azure:${text}`, postprocessed);
    translatedResults[uncachedIndexes[batchIndex]] = postprocessed;
  });

  return translatedResults;
}

async function translateBatchWithDeepL(texts: string[]) {
  const normalizedTexts = texts.map((text) =>
    applyDictionary(stripEsoMarkup(text), ["abbreviation", "proper_noun", "pattern"])
  );
  const translatedResults = [...normalizedTexts];
  const uncachedTexts: string[] = [];
  const uncachedIndexes: number[] = [];

  normalizedTexts.forEach((text, index) => {
    if (!text) {
      return;
    }

    const cached = translationCache.get(`deepl:en:ko:${text}`);
    if (cached) {
      translatedResults[index] = cached;
      return;
    }

    uncachedTexts.push(text);
    uncachedIndexes.push(index);
  });

  if (uncachedTexts.length === 0) {
    return translatedResults;
  }

  console.info("[translator] request", {
    provider: "deepl",
    mode: "batch",
    count: uncachedTexts.length,
    previews: uncachedTexts.slice(0, 3).map((text) => text.slice(0, 60))
  });

  const response = await fetch(`${getDeepLApiBase()}/v2/translate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `DeepL-Auth-Key ${overlayState.deeplApiKey.trim()}`
    },
    body: JSON.stringify({
      text: uncachedTexts,
      source_lang: "EN",
      target_lang: "KO"
    })
  });

  console.info("[translator] response", {
    provider: "deepl",
    mode: "batch",
    status: response.status,
    ok: response.ok,
    count: uncachedTexts.length
  });

  if (!response.ok) {
    console.error("[translator] request failed", {
      provider: "deepl",
      mode: "batch",
      status: response.status,
      count: uncachedTexts.length,
      previews: uncachedTexts.slice(0, 3).map((text) => text.slice(0, 60))
    });
    appendErrorLog("translator.deepl.batch", {
      status: response.status,
      count: uncachedTexts.length,
      previews: uncachedTexts.slice(0, 5).map((text) => text.slice(0, 160))
    });
    throw new Error(`DeepL request failed: ${response.status}`);
  }

  const data = (await response.json()) as {
    translations?: Array<{ text?: string }>;
  };

  uncachedTexts.forEach((text, batchIndex) => {
    const translated = data.translations?.[batchIndex]?.text?.trim() || text;
    const postprocessed = applyDictionary(translated, ["game_term", "expression_fix"]);
    translationCache.set(`deepl:en:ko:${text}`, postprocessed);
    translatedResults[uncachedIndexes[batchIndex]] = postprocessed;
  });

  return translatedResults;
}

async function translateText(text: string) {
  if (!canTranslate()) {
    return applyDictionary(stripEsoMarkup(text), [
      "abbreviation",
      "proper_noun",
      "game_term",
      "pattern",
      "expression_fix"
    ]);
  }

  if (overlayState.translationProvider === "azure") {
    const preprocessed = applyDictionary(stripEsoMarkup(text), [
      "abbreviation",
      "proper_noun",
      "pattern"
    ]);
    const translated = await translateWithAzure(preprocessed);
    return applyDictionary(translated, ["game_term", "expression_fix"]);
  }

  if (overlayState.translationProvider === "deepl") {
    const preprocessed = applyDictionary(stripEsoMarkup(text), [
      "abbreviation",
      "proper_noun",
      "pattern"
    ]);
    const translated = await translateWithDeepLDirection(preprocessed, "en", "ko");
    return applyDictionary(translated, ["game_term", "expression_fix"]);
  }

  return applyDictionary(stripEsoMarkup(text), [
    "abbreviation",
    "proper_noun",
    "game_term",
    "pattern",
    "expression_fix"
  ]);
}

async function translateEntries(entries: ChatLogEntry[]) {
  try {
    if (!overlayState.translationEnabled) {
      setTranslationStatusLabel("번역 OFF");
    } else if (!canTranslate()) {
      setTranslationStatusLabel("번역 설정 필요");
    } else {
      setTranslationStatusLabel("번역 중");
    }

      if (overlayState.translationProvider === "azure" && canTranslate()) {
      const batchSize = 10;
      const translatedEntries: ChatLogEntry[] = [];

      for (let index = 0; index < entries.length; index += batchSize) {
        const batch = entries.slice(index, index + batchSize);
        const translatedTexts = await translateBatchWithAzure(
          batch.map((entry) => entry.original)
        );

        translatedEntries.push(
          ...batch.map((entry, batchIndex) => ({
            ...entry,
            translated:
              translatedTexts[batchIndex] ||
              applyDictionary(stripEsoMarkup(entry.original), [
                "abbreviation",
                "proper_noun",
                "game_term",
                "pattern",
                "expression_fix"
              ])
          }))
        );
      }

        setTranslationStatusLabel("번역 준비 완료");
        return translatedEntries;
      }

      if (overlayState.translationProvider === "deepl" && canTranslate()) {
        const batchSize = 10;
        const translatedEntries: ChatLogEntry[] = [];

        for (let index = 0; index < entries.length; index += batchSize) {
          const batch = entries.slice(index, index + batchSize);
          const translatedTexts = await translateBatchWithDeepL(
            batch.map((entry) => entry.original)
          );

          translatedEntries.push(
            ...batch.map((entry, batchIndex) => ({
              ...entry,
              translated:
                translatedTexts[batchIndex] ||
                applyDictionary(stripEsoMarkup(entry.original), [
                  "abbreviation",
                  "proper_noun",
                  "game_term",
                  "pattern",
                  "expression_fix"
                ])
            }))
          );
        }

        setTranslationStatusLabel("번역 준비 완료");
        return translatedEntries;
      }

    const fallbackEntries = await Promise.all(
      entries.map(async (entry) => ({
        ...entry,
        translated: await translateText(entry.original)
      }))
    );

    if (!overlayState.translationEnabled) {
      setTranslationStatusLabel("번역 OFF");
    } else if (!canTranslate()) {
      setTranslationStatusLabel("번역 설정 필요");
    } else {
      setTranslationStatusLabel("번역 준비 완료");
    }

    return fallbackEntries;
  } catch (error) {
    console.error("Failed to translate chat log entries:", error);
    appendErrorLog("translator.entries", error);
    setTranslationStatusLabel("번역 오류");
    return entries.map((entry) => ({
      ...entry,
      translated: applyDictionary(stripEsoMarkup(entry.original), [
        "abbreviation",
        "proper_noun",
        "game_term",
        "pattern",
        "expression_fix"
      ])
    }));
  }
}

function setChatLogEntries(entries: ChatLogEntry[]) {
  chatLogEntries = entries.slice(-MAX_CHATLOG_ENTRIES);
  mainWindow?.webContents.send("chatlog:entries", chatLogEntries);
  saveTranslatedEntriesToFile(chatLogEntries);
  setChatLogStatus({
    state: entries.length > 0 ? "connected" : "watching",
    label: entries.length > 0 ? `ChatLog 파싱 ${entries.length}건` : "ChatLog 감시 중"
  });
  refreshOverlayWindow();
}

function saveTranslatedEntriesToFile(entries: ChatLogEntry[]) {
  const content = entries
    .map(
      (entry) =>
        `${entry.timestamp} [${entry.channel}] ${entry.speaker || "System"} : ${
          entry.translated ||
          applyDictionary(stripEsoMarkup(entry.original), [
            "abbreviation",
            "proper_noun",
            "game_term",
            "pattern",
            "expression_fix"
          ])
        }`
    )
    .join("\n");

  fs.writeFileSync(getTranslatedLogPath(), content, "utf8");
}

async function appendChatLogEntries(entries: ChatLogEntry[]) {
  if (entries.length === 0) {
    return;
  }

  const translatedEntries = await translateEntries(entries);
  setChatLogEntries([...chatLogEntries, ...translatedEntries]);
}

async function loadChatLogSnapshot(filePath: string) {
  if (!filePath || !fs.existsSync(filePath)) {
    chatLogOffset = 0;
    setChatLogEntries([]);
    setChatLogStatus({
      state: filePath ? "error" : "idle",
      label: filePath ? "ChatLog 파일 없음" : "ChatLog 미설정"
    });
    return;
  }

  const content = fs.readFileSync(filePath, "utf8");
  const stats = fs.statSync(filePath);
  const entries = content
    .split(/\r?\n/)
    .map((line) => parseChatLogLine(line))
    .filter((entry): entry is ChatLogEntry => entry !== null);

  chatLogOffset = stats.size;
  const normalizedEntries = entries.map((entry) => ({
    ...entry,
    translated: applyDictionary(stripEsoMarkup(entry.original), [
      "abbreviation",
      "proper_noun",
      "game_term",
      "pattern",
      "expression_fix"
    ])
  }));
  const latestEntries = normalizedEntries.slice(-INITIAL_TRANSLATION_COUNT);
  const translatedLatestEntries = await translateEntries(latestEntries);

  normalizedEntries.splice(
    normalizedEntries.length - translatedLatestEntries.length,
    translatedLatestEntries.length,
    ...translatedLatestEntries
  );

  setChatLogEntries(normalizedEntries);
}

async function readAppendedChatLog(filePath: string) {
  if (!filePath || !fs.existsSync(filePath)) {
    chatLogOffset = 0;
    setChatLogEntries([]);
    setChatLogStatus({
      state: filePath ? "error" : "idle",
      label: filePath ? "ChatLog 파일 없음" : "ChatLog 미설정"
    });
    return;
  }

  const stats = fs.statSync(filePath);
  if (stats.size < chatLogOffset) {
    await loadChatLogSnapshot(filePath);
    return;
  }

  if (stats.size === chatLogOffset) {
    return;
  }

  const fd = fs.openSync(filePath, "r");
  try {
    const length = stats.size - chatLogOffset;
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, chatLogOffset);
    chatLogOffset = stats.size;

    const entries = buffer
      .toString("utf8")
      .split(/\r?\n/)
      .map((line) => parseChatLogLine(line))
      .filter((entry): entry is ChatLogEntry => entry !== null);

    await appendChatLogEntries(entries);
  } finally {
    fs.closeSync(fd);
  }
}

function stopChatLogWatcher() {
  if (chatLogWatcherTimer) {
    clearInterval(chatLogWatcherTimer);
    chatLogWatcherTimer = null;
  }
  chatLogWatcherPath = null;
}

function startChatLogWatcher(filePath: string) {
  stopChatLogWatcher();

  if (!filePath) {
    setChatLogEntries([]);
    setChatLogStatus({ state: "idle", label: "ChatLog 대기 중" });
    return;
  }

  chatLogWatcherPath = filePath;
  setChatLogStatus({ state: "watching", label: "ChatLog 연결 중" });
  void loadChatLogSnapshot(filePath).catch((error) => {
    setChatLogStatus({ state: "error", label: "ChatLog 파싱 오류" });
    console.error("Failed to load chat log snapshot:", error);
  });

  chatLogWatcherTimer = setInterval(() => {
    if (chatLogWatcherPath) {
      void readAppendedChatLog(chatLogWatcherPath).catch((error) => {
        setChatLogStatus({ state: "error", label: "ChatLog 파싱 오류" });
        console.error("Failed to read appended chat log:", error);
      });
    }
  }, 1200);
}

function saveOverlayPreferences() {
  const preferences: OverlayPreferences = {
    visible: overlayState.visible,
    translationEnabled: overlayState.translationEnabled,
    theme: overlayState.theme,
    fontSize: overlayState.fontSize,
    opacity: overlayState.opacity,
    messageCount: overlayState.messageCount,
    showOnlyWhenEsoRunning: overlayState.showOnlyWhenEsoRunning,
      savedBounds: overlayState.savedBounds,
      chatLogPath: overlayState.chatLogPath,
      translationProvider: overlayState.translationProvider,
      azureApiKey: overlayState.azureApiKey,
      azureApiRegion: overlayState.azureApiRegion,
      deeplApiKey: overlayState.deeplApiKey,
      deeplApiEndpoint: overlayState.deeplApiEndpoint,
      enabledChannels: overlayState.enabledChannels
    };

  fs.writeFileSync(getSettingsPath(), JSON.stringify(preferences, null, 2), "utf8");
}

function loadOverlayPreferences() {
  try {
    const settingsPath = getSettingsPath();
    if (!fs.existsSync(settingsPath)) {
      return;
    }

    const raw = fs.readFileSync(settingsPath, "utf8");
    const parsed = JSON.parse(raw) as Partial<OverlayPreferences>;

    overlayState.visible = Boolean(parsed.visible);
    overlayState.translationEnabled = Boolean(parsed.translationEnabled);
    overlayState.theme = parsed.theme === "2" ? "2" : "1";
    translationStatusLabel = overlayState.translationEnabled ? "번역 준비 완료" : "번역 OFF";
    overlayState.fontSize = clampFontSize(
      typeof parsed.fontSize === "number" ? parsed.fontSize : overlayState.fontSize
    );
    overlayState.opacity = clampOpacity(
      typeof parsed.opacity === "number" ? parsed.opacity : overlayState.opacity
    );
    overlayState.messageCount = clampMessageCount(
      typeof parsed.messageCount === "number" ? parsed.messageCount : overlayState.messageCount
    );
    overlayState.showOnlyWhenEsoRunning =
      typeof parsed.showOnlyWhenEsoRunning === "boolean"
        ? parsed.showOnlyWhenEsoRunning
        : overlayState.showOnlyWhenEsoRunning;
    overlayState.savedBounds = isOverlayBounds(parsed.savedBounds) ? parsed.savedBounds : null;
    overlayState.chatLogPath =
      typeof parsed.chatLogPath === "string" ? parsed.chatLogPath : overlayState.chatLogPath;
      overlayState.translationProvider = parsed.translationProvider === "deepl" ? "deepl" : "azure";
      overlayState.azureApiKey =
        typeof parsed.azureApiKey === "string"
          ? parsed.azureApiKey
          : typeof (parsed as { apiKey?: unknown }).apiKey === "string"
            ? ((parsed as { apiKey?: string }).apiKey ?? "")
            : overlayState.azureApiKey;
      overlayState.azureApiRegion =
        typeof parsed.azureApiRegion === "string"
          ? parsed.azureApiRegion
          : typeof (parsed as { apiRegion?: unknown }).apiRegion === "string"
            ? ((parsed as { apiRegion?: string }).apiRegion ?? "")
            : overlayState.azureApiRegion;
      overlayState.deeplApiKey =
        typeof parsed.deeplApiKey === "string" ? parsed.deeplApiKey : overlayState.deeplApiKey;
      overlayState.deeplApiEndpoint =
        typeof parsed.deeplApiEndpoint === "string" && parsed.deeplApiEndpoint.trim().length > 0
          ? parsed.deeplApiEndpoint
          : overlayState.deeplApiEndpoint;
    overlayState.enabledChannels = Array.isArray(parsed.enabledChannels)
      ? parsed.enabledChannels
          .filter((value): value is string => typeof value === "string")
          .map((value) => normalizeChannelLabel(value))
      : overlayState.enabledChannels;
  } catch (error) {
    console.error("Failed to load overlay preferences:", error);
  }
}

function setChatLogPath(chatLogPath: string) {
  overlayState.chatLogPath = chatLogPath.trim();
  saveOverlayPreferences();
  startChatLogWatcher(overlayState.chatLogPath);
  return overlayState.chatLogPath;
}

function setTranslationEnabled(translationEnabled: boolean) {
  overlayState.translationEnabled = translationEnabled;
  setTranslationStatusLabel(translationEnabled ? "번역 준비 완료" : "번역 OFF");
  saveOverlayPreferences();
  return overlayState.translationEnabled;
}

function setTheme(theme: "1" | "2") {
  overlayState.theme = theme === "2" ? "2" : "1";
  saveOverlayPreferences();
  return overlayState.theme;
}

function setEnabledChannels(enabledChannels: string[]) {
  overlayState.enabledChannels = enabledChannels;
  saveOverlayPreferences();
  return overlayState.enabledChannels;
}

function setDictionaryItems(dictionaryItems: DictionaryItem[]) {
  overlayState.dictionaryItems = dictionaryItems
    .map((item) => ({
      source: item.source.trim(),
      target: item.target.trim(),
      type: item.type.trim(),
      role: item.role
    }))
    .filter((item) => item.source && item.target && item.type && item.role);

  translationCache.clear();
  saveDictionaryFile();
  void loadChatLogSnapshot(overlayState.chatLogPath).catch((error) => {
    console.error("Failed to reload chat log snapshot after dictionary update:", error);
  });
  return overlayState.dictionaryItems;
}

function setApiSettings(settings: {
  translationProvider: "azure" | "deepl";
  azureApiKey: string;
  azureApiRegion: string;
  deeplApiKey: string;
  deeplApiEndpoint: string;
}) {
  overlayState.translationProvider = settings.translationProvider;
  overlayState.azureApiKey = settings.azureApiKey.trim();
  overlayState.azureApiRegion = settings.azureApiRegion.trim();
  overlayState.deeplApiKey = settings.deeplApiKey.trim();
  overlayState.deeplApiEndpoint = settings.deeplApiEndpoint.trim() || "https://api-free.deepl.com";
  translationCache.clear();
  saveOverlayPreferences();
  void loadChatLogSnapshot(overlayState.chatLogPath).catch((error) => {
    console.error("Failed to reload chat log snapshot:", error);
  });
  return getOverlayPreferences();
}

async function testApiSettings(settings: {
  translationProvider: "azure" | "deepl";
  azureApiKey: string;
  azureApiRegion: string;
  deeplApiKey: string;
  deeplApiEndpoint: string;
}) {
  if (settings.translationProvider === "deepl") {
    if (!settings.deeplApiKey.trim() || !settings.deeplApiEndpoint.trim()) {
      return {
        ok: false,
        message: "DeepL API Key와 Endpoint를 모두 입력해주세요."
      };
    }
  }

  if (
    settings.translationProvider === "azure" &&
    (!settings.azureApiKey.trim() || !settings.azureApiRegion.trim())
  ) {
    return {
      ok: false,
      message: "API Key와 Region을 모두 입력해주세요."
    };
  }

  const previousProvider = overlayState.translationProvider;
  const previousAzureApiKey = overlayState.azureApiKey;
  const previousAzureApiRegion = overlayState.azureApiRegion;
  const previousDeeplApiKey = overlayState.deeplApiKey;
  const previousDeeplApiEndpoint = overlayState.deeplApiEndpoint;

  overlayState.translationProvider = settings.translationProvider;
  overlayState.azureApiKey = settings.azureApiKey.trim();
  overlayState.azureApiRegion = settings.azureApiRegion.trim();
  overlayState.deeplApiKey = settings.deeplApiKey.trim();
  overlayState.deeplApiEndpoint = settings.deeplApiEndpoint.trim() || "https://api-free.deepl.com";

  try {
      const translated =
        settings.translationProvider === "azure"
          ? await translateWithAzure("Hello from ESO")
          : await translateWithDeepLDirection("Hello from ESO", "en", "ko");
      return {
        ok: true,
        message: translated ? "API 연결 테스트에 성공했습니다." : "API 응답은 왔지만 번역 결과가 비어 있습니다."
    };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? `API 연결 테스트 실패: ${error.message}`
          : "API 연결 테스트에 실패했습니다."
    };
    } finally {
      overlayState.translationProvider = previousProvider;
      overlayState.azureApiKey = previousAzureApiKey;
      overlayState.azureApiRegion = previousAzureApiRegion;
      overlayState.deeplApiKey = previousDeeplApiKey;
      overlayState.deeplApiEndpoint = previousDeeplApiEndpoint;
    }
}

async function chooseChatLogPath() {
  const result = await dialog.showOpenDialog({
    title: "ChatLog 파일 선택",
    properties: ["openFile"],
    defaultPath: overlayState.chatLogPath || undefined,
    filters: [
      { name: "Log Files", extensions: ["log", "txt"] },
      { name: "All Files", extensions: ["*"] }
    ]
  });

  if (result.canceled || result.filePaths.length === 0) {
    return overlayState.chatLogPath;
  }

  return setChatLogPath(result.filePaths[0]);
}

function getDefaultOverlayBounds(): OverlayBounds {
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.workAreaSize;
  const mainBounds = mainWindow?.getBounds();
  const overlayWidth = 392;
  const overlayHeight = 200;
  const x = mainBounds
    ? Math.min(mainBounds.x + mainBounds.width + 12, width - overlayWidth - 12)
    : width - overlayWidth - 28;
  const y = mainBounds
    ? Math.min(mainBounds.y, height - overlayHeight - 12)
    : 80;

  return { x, y, width: overlayWidth, height: overlayHeight };
}

function getOverlayBounds(): OverlayBounds {
  return overlayState.draftBounds ?? overlayState.savedBounds ?? getDefaultOverlayBounds();
}

function getWriterWindowBounds() {
  const mainBounds = mainWindow?.getBounds();
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.workAreaSize;
  const writerWidth = 320;
  const writerHeight = 180;

  if (mainBounds) {
    const x = Math.min(mainBounds.x + mainBounds.width + 12, width - writerWidth - 12);
    const y = Math.min(mainBounds.y + 40, height - writerHeight - 12);
    return { x, y, width: writerWidth, height: writerHeight };
  }

  return {
    x: width - writerWidth - 36,
    y: 120,
    width: writerWidth,
    height: writerHeight
  };
}

async function translateOutboundAndCopy(text: string) {
  const normalizedText = text.trim();
  if (!normalizedText) {
    return {
      ok: false,
      translated: "",
      message: "번역할 한국어 채팅을 입력해주세요."
    };
  }

  if (!canUseTranslationProvider()) {
    return {
      ok: false,
      translated: "",
      message: "먼저 API 설정을 완료해주세요."
    };
  }

  try {
      const translated =
        overlayState.translationProvider === "azure"
          ? await translateWithAzureDirection(normalizedText, "ko", "en")
          : await translateWithDeepLDirection(normalizedText, "ko", "en");
      clipboard.writeText(translated);
      return {
      ok: true,
      translated,
      message: "영어 번역문을 클립보드에 복사했습니다."
    };
  } catch (error) {
    appendErrorLog("translator.outbound", error);
    return {
      ok: false,
      translated: "",
      message:
        error instanceof Error
          ? `채팅 번역 실패: ${error.message}`
          : "채팅 번역에 실패했습니다."
    };
  }
}

function getWriterWindowHtml() {
  return `<!doctype html>
  <html lang="ko">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>채팅 번역</title>
      <style>
        :root {
          color-scheme: dark;
        }
        * {
          box-sizing: border-box;
        }
        html, body {
          margin: 0;
          width: 100%;
          height: 100%;
          background: transparent;
          font-family: "Segoe UI", "Noto Sans KR", sans-serif;
        }
        body {
          padding: 0;
          overflow: hidden;
        }
        .writer-shell {
          width: 100%;
          height: 100%;
          display: flex;
          flex-direction: column;
          gap: 7px;
          padding: 10px;
          border-radius: 12px;
          border: 1px solid rgba(197, 106, 83, 0.32);
          background: rgba(32, 12, 16, 0.96);
          color: #f7e4d7;
          box-shadow: 0 18px 40px rgba(0, 0, 0, 0.36);
        }
        .writer-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          -webkit-app-region: drag;
        }
        .writer-title strong {
          font-size: 11px;
        }
        .writer-close {
          width: 22px;
          height: 22px;
          border: 1px solid rgba(197, 106, 83, 0.3);
          border-radius: 999px;
          background: rgba(61, 20, 28, 0.92);
          color: #f7e4d7;
          font: inherit;
          font-size: 12px;
          line-height: 1;
          padding: 0;
          cursor: pointer;
          -webkit-app-region: no-drag;
        }
        .writer-input {
          width: 100%;
          height: 30px;
          border: 1px solid rgba(197, 106, 83, 0.22);
          border-radius: 999px;
          background: rgba(19, 8, 10, 0.86);
          color: #fbeee6;
          padding: 0 10px;
          font: inherit;
          font-size: 10px;
          outline: none;
        }
        .writer-input::placeholder {
          color: #bb9487;
        }
        .writer-actions {
          display: flex;
          justify-content: flex-end;
          gap: 6px;
        }
        .writer-button {
          border: 1px solid rgba(197, 106, 83, 0.3);
          border-radius: 999px;
          background: rgba(61, 20, 28, 0.92);
          color: #f7e4d7;
          font: inherit;
          padding: 4px 8px;
          font-size: 10px;
          line-height: 1.1;
          cursor: pointer;
        }
        .writer-button-primary {
          background: linear-gradient(135deg, rgba(168, 44, 36, 0.95), rgba(214, 110, 77, 0.95));
          border-color: rgba(255, 194, 162, 0.24);
          font-weight: 700;
        }
        .writer-result {
          min-height: 30px;
          border: 1px solid rgba(197, 106, 83, 0.18);
          border-radius: 10px;
          background: rgba(17, 7, 9, 0.82);
          padding: 7px 10px;
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .writer-result strong {
          font-size: 10px;
          color: #efc2ab;
          min-width: 42px;
        }
        .writer-result p {
          margin: 0;
          color: #fff4ee;
          line-height: 1.4;
          word-break: break-word;
          font-size: 10px;
        }
        .writer-status {
          min-height: 12px;
          font-size: 9px;
          color: #efc2ab;
        }
      </style>
    </head>
    <body>
        <div class="writer-shell">
          <div class="writer-header">
            <div class="writer-title">
              <strong>채팅 번역</strong>
            </div>
          <button class="writer-close" id="close-button" type="button">×</button>
          </div>
        <input class="writer-input" id="source-text" type="text" placeholder="한국어 채팅을 입력하세요." />
        <div class="writer-actions">
          <button class="writer-button" id="clear-button" type="button">초기화</button>
          <button class="writer-button writer-button-primary" id="translate-button" type="button">번역 후 복사</button>
        </div>
        <div class="writer-result">
          <p id="result-text">번역 결과가 여기에 표시됩니다.</p>
        </div>
        <div class="writer-status" id="status-text"></div>
      </div>
      <script>
        const sourceText = document.getElementById("source-text");
        const resultText = document.getElementById("result-text");
        const statusText = document.getElementById("status-text");
        const translateButton = document.getElementById("translate-button");
        const clearButton = document.getElementById("clear-button");
        const closeButton = document.getElementById("close-button");

        async function translateAndCopy() {
          const text = sourceText.value || "";
          translateButton.disabled = true;
          statusText.textContent = "번역 중...";

          try {
            const result = await window.electronAPI?.translateOutboundAndCopy?.(text);
            if (!result) {
              statusText.textContent = "번역 결과를 받지 못했습니다.";
              return;
            }

            resultText.textContent = result.translated || "번역 결과가 없습니다.";
            statusText.textContent = result.message || "";
          } catch (error) {
            statusText.textContent = "채팅 번역 중 오류가 발생했습니다.";
          } finally {
            translateButton.disabled = false;
          }
        }

        translateButton.addEventListener("click", translateAndCopy);
        clearButton.addEventListener("click", () => {
          sourceText.value = "";
          resultText.textContent = "번역 결과가 여기에 표시됩니다.";
          statusText.textContent = "";
          sourceText.focus();
        });
        closeButton.addEventListener("click", () => {
          window.electronAPI?.closeWriterWindow?.();
        });
        sourceText.addEventListener("keydown", (event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
            event.preventDefault();
            translateAndCopy();
          } else if (event.key === "Enter") {
            event.preventDefault();
            translateAndCopy();
          }
        });
        window.addEventListener("DOMContentLoaded", () => {
          sourceText.focus();
        });
      </script>
    </body>
  </html>`;
}

function createWriterWindow() {
  if (writerWindow && !writerWindow.isDestroyed()) {
    return writerWindow;
  }

  const iconPath = getAppIconPath();
  writerWindow = new BrowserWindow({
    ...getWriterWindowBounds(),
    ...(iconPath ? { icon: iconPath } : {}),
    minWidth: 320,
    minHeight: 180,
    frame: false,
    titleBarStyle: "hidden",
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    autoHideMenuBar: true,
    resizable: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  writerWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  writerWindow.on("closed", () => {
    writerWindow = null;
  });

  writerWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(getWriterWindowHtml())}`);
  return writerWindow;
}

function toggleWriterWindow() {
  const window = createWriterWindow();

  if (window.isVisible()) {
    window.hide();
    return false;
  }

  const showWindow = () => {
    if (!window.isDestroyed()) {
      window.show();
      window.focus();
    }
  };

  if (window.webContents.isLoading()) {
    window.webContents.once("did-finish-load", showWindow);
  } else {
    showWindow();
  }

  return true;
}

function focusWriterWindow() {
  const window = createWriterWindow();

  const showWindow = () => {
    if (!window.isDestroyed()) {
      window.show();
      window.focus();
    }
  };

  if (window.webContents.isLoading()) {
    window.webContents.once("did-finish-load", showWindow);
  } else {
    showWindow();
  }
}

function closeWriterWindow() {
  if (writerWindow && !writerWindow.isDestroyed()) {
    writerWindow.hide();
  }
}

function registerGlobalShortcuts() {
  globalShortcut.unregisterAll();
  globalShortcut.register(WRITER_WINDOW_SHORTCUT, () => {
    focusWriterWindow();
  });
}

function isOverlayAllowedToShow() {
  return overlayState.editMode || !overlayState.showOnlyWhenEsoRunning || esoRunning;
}

function syncOverlayVisibilityWithEsoState() {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return;
  }

  if (!overlayState.visible) {
    overlayWindow.hide();
    return;
  }

  if (!isOverlayAllowedToShow()) {
    overlayWindow.hide();
    return;
  }

  showOverlayWindow(overlayWindow);
}

function isEsoProcessRunning() {
  return new Promise<boolean>((resolve) => {
    execFile(
      "tasklist.exe",
      ["/FO", "CSV", "/NH"],
      { windowsHide: true },
      (error, stdout) => {
        if (error) {
          resolve(false);
          return;
        }

        const normalized = stdout.toLowerCase();
        resolve(normalized.includes("\"eso64.exe\"") || normalized.includes("\"eso.exe\""));
      }
    );
  });
}

async function refreshEsoProcessState() {
  const nextEsoRunning = await isEsoProcessRunning();
  if (nextEsoRunning === esoRunning) {
    return;
  }

  esoRunning = nextEsoRunning;
  syncOverlayVisibilityWithEsoState();
}

function startEsoProcessWatcher() {
  if (esoProcessWatcherTimer) {
    clearInterval(esoProcessWatcherTimer);
  }

  void refreshEsoProcessState();
  esoProcessWatcherTimer = setInterval(() => {
    void refreshEsoProcessState().catch((error) => {
      appendErrorLog("eso.process.watch", error);
    });
  }, 2500);
}

function getOverlayHtml() {
  const overlayLines = (chatLogEntries.length > 0
    ? chatLogEntries.slice(-overlayState.messageCount)
    : [
        {
          channel: "Party",
          speaker: "@Aramill",
          original: "Ready to go to vDSA now, need 1 tank.",
          translated: "Ready to go to vDSA now, need 1 tank."
        },
        {
          channel: "Whisper",
          speaker: "@Rellius",
          original: "Could you share the quest after this fight?",
          translated: "Could you share the quest after this fight?"
        },
        {
          channel: "Event",
          speaker: "System",
          original: "You received 1 Transmute Crystal.",
          translated: "You received 1 Transmute Crystal."
        }
      ])
    .map(
      (entry) => `
        <div class="overlay-line">
            <span class="channel">[${entry.channel}]</span>
            <span class="speaker">${escapeHtml(entry.speaker || "System")}</span>
            <span class="separator">:</span>
            <span>${escapeHtml(entry.translated || entry.original)}</span>
          </div>
      `
    )
    .join("");

  const editClass = overlayState.editMode ? "overlay-shell overlay-shell-editing" : "overlay-shell";
  const editHandles = overlayState.editMode
    ? `
      <span class="resize-corner resize-corner-tl"></span>
      <span class="resize-corner resize-corner-tr"></span>
      <span class="resize-corner resize-corner-bl"></span>
      <span class="resize-corner resize-corner-br"></span>
    `
    : "";

  const editorBar = overlayState.editMode
    ? `
      <div class="overlay-editor">
        <span class="editor-hint">Drag to move, resize from the window edges.</span>
        <div class="editor-actions">
          <button class="editor-button editor-button-primary" id="save-button" type="button">저장</button>
          <button class="editor-button" id="cancel-button" type="button">취소</button>
        </div>
      </div>
    `
    : "";

  const editorScript = overlayState.editMode
    ? `
      <script>
        window.addEventListener("DOMContentLoaded", () => {
          document.getElementById("save-button")?.addEventListener("click", () => {
            window.electronAPI?.saveOverlayLayout?.();
          });

          document.getElementById("cancel-button")?.addEventListener("click", () => {
            window.electronAPI?.cancelOverlayLayout?.();
          });
        });
      </script>
    `
    : "";

  return `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <title>Overlay</title>
    <style>
      html, body {
        margin: 0;
        width: 100%;
        height: 100%;
        background: transparent;
        font-family: "Segoe UI", "Noto Sans KR", sans-serif;
        color: #edf4ff;
      }
      body {
        padding: 0;
        overflow: hidden;
      }
      .overlay-shell {
        position: relative;
        width: 100%;
        height: 100%;
        display: flex;
        flex-direction: column;
        padding: 10px 12px;
        overflow: hidden;
        box-sizing: border-box;
        border-radius: 14px;
        border: 1px solid rgba(173, 201, 230, 0.14);
        background: rgba(8, 20, 31, ${overlayState.opacity / 100});
        backdrop-filter: blur(10px);
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.18);
      }
      .overlay-shell-editing {
        overflow: auto;
        border-color: rgba(102, 198, 255, 0.52);
        box-shadow:
          inset 0 0 0 1px rgba(102, 198, 255, 0.22),
          0 0 0 1px rgba(102, 198, 255, 0.16),
          0 10px 30px rgba(0, 0, 0, 0.18);
      }
      .overlay-shell-editing::before {
        content: "";
        position: absolute;
        inset: 6px;
        border: 1px dashed rgba(102, 198, 255, 0.42);
        border-radius: 10px;
        pointer-events: none;
      }
      .resize-corner {
        position: absolute;
        width: 12px;
        height: 12px;
        border: 2px solid rgba(125, 211, 167, 0.9);
        background: rgba(8, 20, 31, 0.88);
        border-radius: 4px;
        pointer-events: none;
      }
      .resize-corner-tl {
        top: 4px;
        left: 4px;
      }
      .resize-corner-tr {
        top: 4px;
        right: 4px;
      }
      .resize-corner-bl {
        bottom: 4px;
        left: 4px;
      }
      .resize-corner-br {
        right: 4px;
        bottom: 4px;
      }
      .overlay-editor {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 10px;
        padding-bottom: 8px;
        border-bottom: 1px solid rgba(173, 201, 230, 0.12);
        -webkit-app-region: drag;
      }
      .editor-hint {
        color: #a6bbd3;
        font-size: 11px;
      }
      .editor-actions {
        display: flex;
        gap: 6px;
        -webkit-app-region: no-drag;
      }
      .editor-button {
        border: 1px solid rgba(173, 201, 230, 0.18);
        background: rgba(14, 31, 48, 0.88);
        color: #edf4ff;
        border-radius: 999px;
        padding: 5px 10px;
        font: inherit;
        font-size: 11px;
      }
      .editor-button-primary {
        border-color: rgba(125, 211, 167, 0.28);
        background: rgba(125, 211, 167, 0.16);
      }
      .overlay-content {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        justify-content: flex-end;
        gap: 8px;
        overflow: hidden;
      }
      .overlay-line {
        font-size: ${overlayState.fontSize}px;
        line-height: 1.55;
        font-weight: 700;
        letter-spacing: -0.01em;
        text-shadow: 0 2px 10px rgba(0, 0, 0, 0.32);
      }
      .channel {
        color: #7fe0b4;
      }
      .speaker {
        color: #f0c36a;
      }
      .separator {
        color: #9fb7d0;
      }
    </style>
  </head>
  <body>
    <div class="${editClass}">
      ${editHandles}
      ${editorBar}
      <div class="overlay-content">${overlayLines}</div>
    </div>
    ${editorScript}
  </body>
</html>`;
}

function applyOverlayWindowMode(window: BrowserWindow) {
  window.setResizable(overlayState.editMode);
  window.setIgnoreMouseEvents(!overlayState.editMode);
  window.setFocusable(overlayState.editMode);
  window.setAlwaysOnTop(true, overlayState.editMode ? "floating" : "screen-saver");
}

function refreshOverlayWindow() {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return;
  }

  applyOverlayWindowMode(overlayWindow);
  overlayWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(getOverlayHtml())}`);
}

function createOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    return overlayWindow;
  }

  const bounds = getOverlayBounds();
  const iconPath = getAppIconPath();

  overlayWindow = new BrowserWindow({
    ...bounds,
    ...(iconPath ? { icon: iconPath } : {}),
    frame: false,
    titleBarStyle: "hidden",
    transparent: true,
    backgroundColor: "#00000000",
    resizable: overlayState.editMode,
    minWidth: 260,
    minHeight: 120,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    thickFrame: false,
    focusable: overlayState.editMode,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  applyOverlayWindowMode(overlayWindow);
  refreshOverlayWindow();

  overlayWindow.on("move", () => {
    if (overlayState.editMode && overlayWindow && !overlayWindow.isDestroyed()) {
      overlayState.draftBounds = overlayWindow.getBounds();
    }
  });

  overlayWindow.on("resize", () => {
    if (overlayState.editMode && overlayWindow && !overlayWindow.isDestroyed()) {
      overlayState.draftBounds = overlayWindow.getBounds();
    }
  });

  overlayWindow.on("closed", () => {
    overlayWindow = null;
  });

  return overlayWindow;
}

function showOverlayWindow(window: BrowserWindow) {
  if (!isOverlayAllowedToShow()) {
    window.hide();
    return;
  }

  if (overlayState.editMode) {
    window.show();
    window.focus();
    return;
  }

  window.showInactive();
}

function toggleOverlayWindow() {
  const window = createOverlayWindow();

  if (window.isVisible() && !overlayState.editMode) {
    overlayState.visible = false;
    saveOverlayPreferences();
    window.hide();
    return false;
  }

  overlayState.visible = true;
  saveOverlayPreferences();

  const showWindow = () => {
    if (!window.isDestroyed()) {
      syncOverlayVisibilityWithEsoState();
    }
  };

  if (window.webContents.isLoading()) {
    window.webContents.once("did-finish-load", showWindow);
  } else {
    showWindow();
  }

  return true;
}

function setOverlayFontSize(fontSize: number) {
  overlayState.fontSize = clampFontSize(fontSize);
  saveOverlayPreferences();
  refreshOverlayWindow();
  return overlayState.fontSize;
}

function setOverlayOpacity(opacity: number) {
  overlayState.opacity = clampOpacity(opacity);
  saveOverlayPreferences();
  refreshOverlayWindow();
  return overlayState.opacity;
}

function setOverlayMessageCount(messageCount: number) {
  overlayState.messageCount = clampMessageCount(messageCount);
  saveOverlayPreferences();
  refreshOverlayWindow();
  return overlayState.messageCount;
}

function setOverlayEsoRunningOnly(enabled: boolean) {
  overlayState.showOnlyWhenEsoRunning = enabled;
  saveOverlayPreferences();
  syncOverlayVisibilityWithEsoState();
  return overlayState.showOnlyWhenEsoRunning;
}

function startOverlayLayoutEdit() {
  const window = createOverlayWindow();

  overlayState.visible = true;
  overlayState.editMode = true;
  overlayState.draftBounds = window.getBounds();
  saveOverlayPreferences();
  refreshOverlayWindow();

  const showWindow = () => {
    if (!window.isDestroyed()) {
      syncOverlayVisibilityWithEsoState();
    }
  };

  if (window.webContents.isLoading()) {
    window.webContents.once("did-finish-load", showWindow);
  } else {
    showWindow();
  }

  return true;
}

function saveOverlayLayout() {
  const window = createOverlayWindow();
  const bounds = window.getBounds();

  overlayState.savedBounds = bounds;
  overlayState.draftBounds = null;
  overlayState.editMode = false;
  overlayState.visible = true;
  saveOverlayPreferences();
  refreshOverlayWindow();
  syncOverlayVisibilityWithEsoState();

  return bounds;
}

function cancelOverlayLayout() {
  const window = createOverlayWindow();
  const restoreBounds = overlayState.savedBounds ?? getDefaultOverlayBounds();

  overlayState.draftBounds = null;
  overlayState.editMode = false;
  overlayState.visible = true;
  window.setBounds(restoreBounds);
  saveOverlayPreferences();
  refreshOverlayWindow();
  syncOverlayVisibilityWithEsoState();

  return restoreBounds;
}

function getOverlayPreferences(): OverlayPreferences {
  return {
    visible: overlayState.visible,
    translationEnabled: overlayState.translationEnabled,
    theme: overlayState.theme,
    fontSize: overlayState.fontSize,
    opacity: overlayState.opacity,
    messageCount: overlayState.messageCount,
    showOnlyWhenEsoRunning: overlayState.showOnlyWhenEsoRunning,
    savedBounds: overlayState.savedBounds,
    chatLogPath: overlayState.chatLogPath,
    translationProvider: overlayState.translationProvider,
    azureApiKey: overlayState.azureApiKey,
    azureApiRegion: overlayState.azureApiRegion,
    deeplApiKey: overlayState.deeplApiKey,
    deeplApiEndpoint: overlayState.deeplApiEndpoint,
    enabledChannels: overlayState.enabledChannels
  };
}

function getChatLogEntries() {
  return chatLogEntries;
}

function getChatLogStatus() {
  return {
    ...chatLogStatus,
    label: `${chatLogStatus.label} · ${translationStatusLabel}`
  };
}

async function reparseChatLog() {
  if (!overlayState.chatLogPath) {
    setChatLogStatus({ state: "idle", label: "ChatLog 대기 중" });
    return {
      ok: false,
      message: "ChatLog 파일 경로가 설정되지 않았습니다."
    };
  }

  setChatLogStatus({ state: "watching", label: "ChatLog 재파싱 중" });

  try {
    await loadChatLogSnapshot(overlayState.chatLogPath);
    return {
      ok: true,
      message: "현재 설정 기준으로 ChatLog를 다시 파싱했습니다."
    };
  } catch (error) {
    setChatLogStatus({ state: "error", label: "ChatLog 재파싱 실패" });
    return {
      ok: false,
      message:
        error instanceof Error
          ? `ChatLog 재파싱 실패: ${error.message}`
          : "ChatLog 재파싱에 실패했습니다."
    };
  }
}

function getDictionaryItems() {
  return overlayState.dictionaryItems;
}

function closeApp() {
  if (esoProcessWatcherTimer) {
    clearInterval(esoProcessWatcherTimer);
    esoProcessWatcherTimer = null;
  }

  if (writerWindow && !writerWindow.isDestroyed()) {
    writerWindow.destroy();
    writerWindow = null;
  }

  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.destroy();
    overlayWindow = null;
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.close();
    return;
  }

  app.quit();
}

function createMainWindow() {
  const iconPath = getAppIconPath();
  const window = new BrowserWindow({
    width: 760,
    height: 520,
    minWidth: 680,
    minHeight: 460,
    ...(iconPath ? { icon: iconPath } : {}),
    frame: false,
    titleBarStyle: "hidden",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  window.webContents.on("did-fail-load", (_, errorCode, errorDescription, validatedURL) => {
    console.error("Renderer failed to load:", {
      errorCode,
      errorDescription,
      validatedURL
    });
    appendErrorLog("renderer.did-fail-load", {
      errorCode,
      errorDescription,
      validatedURL
    });
  });

  window.on("close", () => {
    if (writerWindow && !writerWindow.isDestroyed()) {
      writerWindow.destroy();
      writerWindow = null;
    }

    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.destroy();
      overlayWindow = null;
    }

    app.quit();
  });

  if (!app.isPackaged) {
    window.loadURL("http://localhost:5173");
    window.webContents.openDevTools({ mode: "detach" });
    mainWindow = window;
    return;
  }

  window.loadFile(path.join(__dirname, "../dist/index.html"));
  mainWindow = window;
}

app.whenReady().then(() => {
  process.on("uncaughtException", (error) => {
    appendErrorLog("process.uncaughtException", error);
  });

  process.on("unhandledRejection", (reason) => {
    appendErrorLog("process.unhandledRejection", reason);
  });

  loadOverlayPreferences();
  loadDictionaryFile();
  createMainWindow();
  registerGlobalShortcuts();
  startChatLogWatcher(overlayState.chatLogPath);
  startEsoProcessWatcher();

  if (overlayState.visible) {
    createOverlayWindow();
    syncOverlayVisibilityWithEsoState();
  }

  ipcMain.handle("overlay:toggle", () => toggleOverlayWindow());
  ipcMain.handle("writer:toggle", () => toggleWriterWindow());
  ipcMain.handle("writer:close", () => closeWriterWindow());
  ipcMain.handle("writer:translate-and-copy", (_, text: string) => translateOutboundAndCopy(text));
  ipcMain.handle("translation:set-enabled", (_, translationEnabled: boolean) =>
    setTranslationEnabled(translationEnabled)
  );
  ipcMain.handle("theme:set", (_, theme: "1" | "2") => setTheme(theme));
  ipcMain.handle("overlay:set-font-size", (_, fontSize: number) => setOverlayFontSize(fontSize));
  ipcMain.handle("overlay:set-opacity", (_, opacity: number) => setOverlayOpacity(opacity));
  ipcMain.handle("overlay:set-message-count", (_, messageCount: number) =>
    setOverlayMessageCount(messageCount)
  );
  ipcMain.handle("chatlog:set-path", (_, chatLogPath: string) => setChatLogPath(chatLogPath));
  ipcMain.handle("chatlog:choose-path", () => chooseChatLogPath());
  ipcMain.handle("chatlog:get-entries", () => getChatLogEntries());
  ipcMain.handle("chatlog:get-status", () => getChatLogStatus());
  ipcMain.handle("chatlog:reparse", () => reparseChatLog());
  ipcMain.handle("dictionary:get-items", () => getDictionaryItems());
  ipcMain.handle("chatlog:set-enabled-channels", (_, enabledChannels: string[]) =>
    setEnabledChannels(enabledChannels)
  );
  ipcMain.handle("dictionary:set-items", (_, dictionaryItems: DictionaryItem[]) =>
    setDictionaryItems(dictionaryItems)
  );
  ipcMain.handle("api:set-settings", (_, settings) => setApiSettings(settings));
  ipcMain.handle("api:test-settings", (_, settings) => testApiSettings(settings));
  ipcMain.handle("app:close", () => closeApp());
  ipcMain.handle("app:report-renderer-error", (_, payload) => {
    appendErrorLog("renderer.script", payload);
  });
  ipcMain.handle("overlay:start-layout-edit", () => startOverlayLayoutEdit());
  ipcMain.handle("overlay:save-layout", () => saveOverlayLayout());
  ipcMain.handle("overlay:cancel-layout", () => cancelOverlayLayout());
  ipcMain.handle("overlay:set-eso-running-only", (_, enabled: boolean) =>
    setOverlayEsoRunningOnly(Boolean(enabled))
  );
  ipcMain.handle("overlay:get-preferences", () => getOverlayPreferences());

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  stopChatLogWatcher();
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});


