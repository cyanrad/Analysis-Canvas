"use strict";

const {
  FuzzySuggestModal,
  ItemView,
  MarkdownView,
  MarkdownRenderer,
  Modal,
  Notice,
  Plugin,
  TFile,
  normalizePath,
  setIcon,
} = require("obsidian");

// --- Inlined from ./live-note-utils.js ---------------------------------------
// Kept inline because Obsidian's plugin loader cannot reliably resolve relative
// require() paths. The standalone file in this folder is retained for unit tests.
function splitFrontmatter(content) {
  const text = content || "";
  if (!text.startsWith("---")) return { body: text, bodyOffset: 0, bodyStartLine: 1 };
  const match = text.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
  if (!match) return { body: text, bodyOffset: 0, bodyStartLine: 1 };
  const raw = match[0];
  const lineCount = (raw.match(/\r?\n/g) || []).length;
  return {
    body: text.slice(raw.length),
    bodyOffset: raw.length,
    bodyStartLine: lineCount + 1,
  };
}

function splitLinesWithOffsets(text) {
  const lines = [];
  const source = text || "";
  let offset = 0;

  while (offset < source.length) {
    const nextNewline = source.indexOf("\n", offset);
    const end = nextNewline === -1 ? source.length : nextNewline + 1;
    const raw = source.slice(offset, end);
    const lineText = raw.replace(/\r?\n$/, "");
    lines.push({
      raw,
      text: lineText,
      start: offset,
      end,
      contentEnd: offset + lineText.length,
    });
    offset = end;
  }

  if (!source.length) {
    lines.push({ raw: "", text: "", start: 0, end: 0, contentEnd: 0 });
  }

  return lines;
}

function normalizeHeadingText(text) {
  return (text || "")
    .replace(/[ \t]+#+[ \t]*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function displayMarkdownInlineText(text) {
  let display = normalizeHeadingText(text);
  if (!display) return "";

  display = display
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/!?\[\[([^\]]+)\]\]/g, (match) => wikilinkLabel(match.startsWith("!") ? match.slice(1) : match) || "")
    .replace(/<((?:https?:\/\/|mailto:)[^>]+)>/gi, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/==([^=]+)==/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|[\s([{])\*([^*\s](?:[^*]*[^*\s])?)\*($|[\s)\]}.,;:!?])/g, "$1$2$3")
    .replace(/(^|[\s([{])_([^_\s](?:[^_]*[^_\s])?)_($|[\s)\]}.,;:!?])/g, "$1$2$3")
    .replace(/<\/?[^>]+>/g, "")
    .replace(/\\([\\`*_[\]{}()#+\-.!|>])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  return display;
}

function headingKey(level, text) {
  return `${Number(level) || 1}:${normalizeHeadingText(text).toLowerCase()}`;
}

function parseMarkdownHeadings(content) {
  const frontmatter = splitFrontmatter(content);
  const lines = splitLinesWithOffsets(frontmatter.body);
  const counts = new Map();
  const headings = [];
  let fence = null;

  lines.forEach((line, index) => {
    const fenceMatch = line.text.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fence) {
        fence = { char: marker[0], length: marker.length };
      } else if (marker[0] === fence.char && marker.length >= fence.length) {
        fence = null;
      }
      return;
    }

    if (fence) return;

    const match = line.text.match(/^\s{0,3}(#{1,6})(?:[ \t]+|$)(.*)$/);
    if (!match) return;

    const level = match[1].length;
    const text = normalizeHeadingText(match[2]);
    const key = headingKey(level, text);
    const occurrence = (counts.get(key) || 0) + 1;
    counts.set(key, occurrence);
    headings.push({
      level,
      text,
      displayText: displayMarkdownInlineText(text),
      key,
      occurrence,
      line: frontmatter.bodyStartLine + index,
      startOffset: frontmatter.bodyOffset + line.start,
      endOffset: frontmatter.bodyOffset + line.end,
    });
  });

  return headings;
}

function headingRefFromHeading(heading) {
  if (!heading) return null;
  return {
    level: heading.level,
    text: heading.text,
    key: heading.key || headingKey(heading.level, heading.text),
    occurrence: heading.occurrence || 1,
  };
}

function resolveHeadingRef(content, ref) {
  if (!ref) return null;
  const key = ref.key || headingKey(ref.level, ref.text);
  const occurrence = Number(ref.occurrence) || 1;
  return parseMarkdownHeadings(content).find((heading) => (
    heading.key === key && heading.occurrence === occurrence
  )) || null;
}

function trimBlankLines(markdown) {
  return (markdown || "").replace(/^\s*\r?\n/, "").replace(/\r?\n\s*$/, "");
}

function stripTrailingBaseBlock(markdown) {
  const source = markdown || "";
  return source.replace(
    /(?:\r?\n)?[ \t]*(?:(?:---)[ \t]*(?:\r?\n)+)?[ \t]*(`{3,}|~{3,})[ \t]*base[^\r\n]*\r?\n[\s\S]*?\r?\n[ \t]*\1[ \t]*(?:\r?\n[ \t]*)*$/i,
    "",
  );
}

function cleanLiveNoteMarkdown(markdown) {
  return trimBlankLines(stripTrailingBaseBlock(markdown));
}

function extractLiveNoteMarkdown(content, headingRef = null, directOnly = false) {
  const source = content || "";
  const frontmatter = splitFrontmatter(source);
  const headings = parseMarkdownHeadings(source);

  if (!headingRef) {
    const firstHeading = headings[0];
    const end = firstHeading ? firstHeading.startOffset : source.length;
    const markdown = cleanLiveNoteMarkdown(source.slice(frontmatter.bodyOffset, end));
    return {
      status: markdown ? "ok" : "empty",
      markdown,
      heading: null,
    };
  }

  const heading = resolveHeadingRef(source, headingRef);
  if (!heading) {
    return {
      status: "missing-heading",
      markdown: "",
      heading: null,
    };
  }

  const following = headings.filter((candidate) => candidate.startOffset > heading.startOffset);
  const boundary = directOnly
    ? following[0]
    : following.find((candidate) => candidate.level <= heading.level);
  const end = boundary ? boundary.startOffset : source.length;
  const markdown = cleanLiveNoteMarkdown(source.slice(heading.endOffset, end));

  return {
    status: markdown ? "ok" : "empty",
    markdown,
    heading,
  };
}

function basenameWithoutExtension(path) {
  return (path || "Untitled")
    .split(/[\\/]/)
    .pop()
    .replace(/\.md$/i, "") || "Untitled";
}

function liveNoteTitle(filePath, headingRef = null) {
  return displayMarkdownInlineText(headingRef?.text) || basenameWithoutExtension(filePath);
}
// --- End inlined live-note-utils ---------------------------------------------

// Drops lines that are made up entirely of Obsidian tags (e.g. "#Q",
// "#concept #fact"). Inline tags inside prose (e.g. "see #Q for details")
// are preserved. Collapses any blank gap left behind so spacing stays tight.
function stripMetadataTagLines(markdown) {
  const source = markdown || "";
  if (!source) return "";

  const tagOnlyLine = /^[ \t>]*(?:#[\p{L}\p{N}_/\-]+(?:[ \t]+|$))+[ \t]*$/u;
  let inFence = null;

  const kept = source.split(/\r?\n/).filter((line) => {
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) inFence = { char: marker[0], length: marker.length };
      else if (marker[0] === inFence.char && marker.length >= inFence.length) inFence = null;
      return true;
    }
    if (inFence) return true;
    return !tagOnlyLine.test(line);
  });

  return kept.join("\n").replace(/\n{3,}/g, "\n\n").replace(/^\s*\n+|\n+\s*$/g, "");
}

const VIEW_TYPE = "analysis-canvas-view";
const DATA_FENCE = "analysis-canvas-json";
const START_MARKER = "<!-- analysis-canvas:start -->";
const END_MARKER = "<!-- analysis-canvas:end -->";
const SAVE_DELAY_MS = 700;
const HISTORY_LIMIT = 20;
const DEFAULT_NODE_WIDTH = 280;
const DEFAULT_NODE_HEIGHT = 150;
const MIN_NODE_WIDTH = 64;
const MIN_NODE_HEIGHT = 44;
const MAX_NODE_RESIZE_WIDTH = 2400;
const MAX_NODE_RESIZE_HEIGHT = 2400;
const NODE_CHAR_WIDTH = 7.4;
const NODE_LINE_HEIGHT = 18;
const MAX_ZOOM = 2.4;
const MIN_ZOOM = 0.25;
const EDGE_ANCHOR_BOUNDARY_EPSILON = 0.04;
const RESIZE_HANDLES = ["n", "e", "s", "w", "ne", "se", "sw", "nw"];
const BOARD_MODES = ["diverge", "converge"];
const IMAGE_ATTACHMENT_FOLDER = "Documents/Images";
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"];
const IMAGE_DISPLAY_MODES = ["frame", "raw"];
const IMAGE_DEFAULT_MAX_DIM = 480;
const IMAGE_NODE_MIN_WIDTH = 64;
const IMAGE_NODE_MIN_HEIGHT = 48;
const INLINE_IMAGE_DEFAULT_WIDTH = 320;
const INLINE_IMAGE_MIN_WIDTH = 64;
const INLINE_IMAGE_MAX_WIDTH = 900;
const INLINE_EMBED_REGEX = /!\[\[([^\]\n|]+?)(?:\|(\d+))?\]\]/g;
const WORD_TEXT_COLORS = {
  default: "",
  white: "#eef1f7",
  blue: "#7cc7ff",
  green: "#72dfa5",
  amber: "#ffd166",
  violet: "#cab8ff",
  red: "#ff8c8c",
};
const BLOCK_BORDER_COLORS = {
  slate: "#a9b2c3",
  blue: "#46a6ff",
  green: "#40c17a",
  amber: "#f0aa2b",
  violet: "#a98bff",
};
const EDGE_COLORS = Object.keys(BLOCK_BORDER_COLORS);
const DEFAULT_CANVAS_SETTINGS = {
  connectorOpacity: 0.2,
  showGrid: true,
  textBoxFrameVisible: true,
  liveNoteFrameVisible: true,
  smoothMovementMode: false,
};
const WORD_HIGHLIGHT_COLORS = {
  none: "",
  yellow: "rgba(255, 209, 102, 0.3)",
  blue: "rgba(124, 199, 255, 0.28)",
  green: "rgba(114, 223, 165, 0.28)",
  violet: "rgba(202, 184, 255, 0.28)",
  red: "rgba(255, 140, 140, 0.28)",
};
const WORD_FORMAT_FLAGS = ["bold", "italic", "underline", "strike"];
const TEXT_STYLE_FLAGS = ["bold", "italic", "underline", "strike"];
const BLOCK_FONT_OPTIONS = [
  { value: "default", label: "Default" },
  { value: "sans", label: "Sans" },
  { value: "serif", label: "Serif" },
  { value: "mono", label: "Mono" },
  { value: "casual", label: "Casual" },
];
const BLOCK_FONT_FAMILIES = {
  default: "",
  sans: "var(--font-interface), system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
  serif: "Georgia, 'Times New Roman', Times, serif",
  mono: "var(--analysis-canvas-code-font), 'Cascadia Code', 'Cascadia Mono', 'Fira Code', 'JetBrains Mono', Consolas, 'SFMono-Regular', 'Liberation Mono', monospace",
  casual: "'Segoe Print', 'Comic Sans MS', cursive",
};
const BLOCK_FONT_SIZE_OPTIONS = [10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 40];
const WORD_FONT_SIZE_OPTIONS = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 40];
const MIN_TEXT_FONT_SIZE = 8;
const MAX_TEXT_FONT_SIZE = 72;
const CLIPBOARD_MIME = "application/x-analysis-canvas";
const CLIPBOARD_TEXT_PREFIX = "analysis-canvas-clipboard:";
const CLIPBOARD_HTML_ATTR = "data-analysis-canvas-clipboard";

function createEl(tagName, className, text) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = text;
  return element;
}

function createSvgEl(tagName, className) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tagName);
  if (className) element.setAttribute("class", className);
  return element;
}

function escapeHtmlText(text) {
  return String(text || "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  }[char]));
}

function uid(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeBoolean(value) {
  if (value === true) return true;
  if (typeof value === "string") return value.trim().toLowerCase() === "true";
  return false;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function clonePlain(value) {
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function normalizeVaultPath(path) {
  const safe = path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\//, "");
  return typeof normalizePath === "function" ? normalizePath(safe) : safe;
}

function sanitizeFileName(name) {
  return (name || "Analysis Canvas")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "Analysis Canvas";
}

function sanitizeMarkdownBaseName(name) {
  const withoutExtension = String(name || "").replace(/\.md$/i, "");
  return sanitizeFileName(withoutExtension).replace(/^\.+$/, "") || "Analysis Canvas";
}

function siblingMarkdownPath(currentPath, baseName) {
  const safeCurrent = normalizeVaultPath(currentPath || "");
  const folderEnd = safeCurrent.lastIndexOf("/");
  const folder = folderEnd >= 0 ? safeCurrent.slice(0, folderEnd) : "";
  const fileName = `${sanitizeMarkdownBaseName(baseName)}.md`;
  return normalizeVaultPath(folder ? `${folder}/${fileName}` : fileName);
}

function sanitizeAttachmentBaseName(name) {
  return (name || "image")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 64) || "image";
}

function extensionForMime(mime) {
  const lower = String(mime || "").toLowerCase();
  if (lower === "image/png") return "png";
  if (lower === "image/jpeg" || lower === "image/jpg") return "jpg";
  if (lower === "image/gif") return "gif";
  if (lower === "image/webp") return "webp";
  if (lower === "image/svg+xml") return "svg";
  if (lower === "image/bmp") return "bmp";
  return "";
}

function extensionFromName(name) {
  const match = String(name || "").match(/\.([A-Za-z0-9]+)$/);
  return match ? match[1].toLowerCase() : "";
}

function pasteTimestamp() {
  const date = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("");
}

async function ensureAttachmentFolder(app, folderPath) {
  const safe = normalizeVaultPath(folderPath || IMAGE_ATTACHMENT_FOLDER);
  const adapter = app?.vault?.adapter;
  if (!adapter || typeof adapter.exists !== "function") return safe;

  const segments = safe.split("/").filter(Boolean);
  let current = "";
  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    try {
      const exists = await adapter.exists(current);
      if (!exists) {
        await app.vault.createFolder(current);
      }
    } catch (error) {
      if (!String(error?.message || "").toLowerCase().includes("already exists")) {
        console.warn("Analysis Canvas could not ensure attachment folder", current, error);
      }
    }
  }
  return safe;
}

async function ensureAttachmentSaved(app, fileLike, options = {}) {
  if (!app?.vault || !fileLike) return null;

  const folder = await ensureAttachmentFolder(app, options.folder || IMAGE_ATTACHMENT_FOLDER);
  let extension = extensionForMime(fileLike.type) || extensionFromName(fileLike.name) || "png";
  if (!IMAGE_EXTENSIONS.includes(extension)) extension = "png";

  const requestedBase = options.suggestedBaseName
    || (fileLike.name ? fileLike.name.replace(/\.[^.]+$/, "") : "")
    || "pasted-image";
  const baseName = sanitizeAttachmentBaseName(requestedBase);
  const stamp = pasteTimestamp();
  const random = Math.random().toString(36).slice(2, 6);
  const targetPath = normalizeVaultPath(`${folder}/${baseName}-${stamp}-${random}.${extension}`);

  const buffer = typeof fileLike.arrayBuffer === "function"
    ? await fileLike.arrayBuffer()
    : fileLike instanceof ArrayBuffer
      ? fileLike
      : null;

  if (!buffer) return null;

  try {
    const tFile = await app.vault.createBinary(targetPath, buffer);
    return { tFile, vaultPath: tFile?.path || targetPath };
  } catch (error) {
    console.error("Analysis Canvas could not save attachment", targetPath, error);
    return null;
  }
}

function readImageNaturalSize(resourceUrl) {
  return new Promise((resolve) => {
    if (!resourceUrl) {
      resolve({ width: 0, height: 0 });
      return;
    }
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 0, height: img.naturalHeight || 0 });
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = resourceUrl;
  });
}

function imageEmbedSyntax(path, width = 0) {
  const safe = normalizeVaultPath(path || "");
  if (!safe) return "";
  if (Number.isFinite(width) && width > 0) {
    return `![[${safe}|${Math.round(width)}]]`;
  }
  return `![[${safe}]]`;
}

function parseInlineSegments(text) {
  const source = String(text || "");
  if (!source) return [];
  const segments = [];
  let cursor = 0;
  INLINE_EMBED_REGEX.lastIndex = 0;
  let match = INLINE_EMBED_REGEX.exec(source);
  while (match !== null) {
    if (match.index > cursor) {
      segments.push({ type: "text", value: source.slice(cursor, match.index) });
    }
    const path = (match[1] || "").trim();
    const widthRaw = match[2];
    const width = widthRaw ? Number(widthRaw) : 0;
    segments.push({ type: "embed", raw: match[0], path: normalizeVaultPath(path), width: Number.isFinite(width) ? width : 0 });
    cursor = match.index + match[0].length;
    match = INLINE_EMBED_REGEX.exec(source);
  }
  if (cursor < source.length) {
    segments.push({ type: "text", value: source.slice(cursor) });
  }
  return segments;
}

function parsePureImageEmbeds(text) {
  const source = String(text || "");
  if (!source.trim()) return [];
  const segments = parseInlineSegments(source);
  if (!segments.length) return [];
  const embeds = [];
  for (const segment of segments) {
    if (segment.type === "text") {
      if (segment.value && segment.value.trim()) return [];
      continue;
    }
    if (!segment.path || !isImageAttachmentPath(segment.path)) return [];
    embeds.push(segment);
  }
  return embeds;
}

function normalizeCodeLanguage(language) {
  return String(language || "")
    .trim()
    .replace(/^language-/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
}

function parseOpeningCodeFence(line) {
  const match = String(line || "").match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
  if (!match) return null;
  const fence = match[1];
  const info = (match[2] || "").trim();
  if (fence[0] === "`" && info.includes("`")) return null;
  const language = normalizeCodeLanguage(info.split(/\s+/)[0] || "");
  return { marker: fence[0], length: fence.length, language };
}

function isClosingCodeFence(line, opening) {
  if (!opening) return false;
  const match = String(line || "").match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
  return Boolean(match && match[1][0] === opening.marker && match[1].length >= opening.length);
}

function parseFencedCodeSections(text) {
  const source = String(text || "").replace(/\r\n/g, "\n");
  if (!source) return [];

  const lines = source.split("\n");
  const sections = [];
  let textLines = [];
  let textStartLine = 0;

  const flushText = () => {
    if (!textLines.length) return;
    sections.push({ type: "text", value: textLines.join("\n"), startLine: textStartLine });
    textLines = [];
  };

  let index = 0;
  while (index < lines.length) {
    const opening = parseOpeningCodeFence(lines[index]);
    if (!opening) {
      if (!textLines.length) textStartLine = index;
      textLines.push(lines[index]);
      index += 1;
      continue;
    }

    flushText();
    const startLine = index;
    const rawLines = [lines[index]];
    const codeLines = [];
    index += 1;

    while (index < lines.length) {
      rawLines.push(lines[index]);
      if (isClosingCodeFence(lines[index], opening)) {
        index += 1;
        break;
      }
      codeLines.push(lines[index]);
      index += 1;
    }

    sections.push({
      type: "code",
      language: opening.language,
      code: codeLines.join("\n"),
      raw: rawLines.join("\n"),
      startLine,
    });
  }

  flushText();
  return sections;
}

function highlightCodeElement(codeEl) {
  const prism = globalThis?.Prism;
  if (!codeEl || !prism || typeof prism.highlightElement !== "function") return;
  window.requestAnimationFrame(() => {
    if (!codeEl.isConnected) return;
    try {
      prism.highlightElement(codeEl);
    } catch (error) {
      console.warn("Analysis Canvas could not highlight code block", error);
    }
  });
}

function isImageAttachmentPath(path) {
  const lower = String(path || "").toLowerCase();
  if (!lower) return false;
  const dot = lower.lastIndexOf(".");
  if (dot < 0) return false;
  return IMAGE_EXTENSIONS.includes(lower.slice(dot + 1));
}

function clipboardHasImageFile(clipboardData) {
  if (!clipboardData) return false;
  const files = clipboardData.files;
  if (files && files.length) {
    for (let i = 0; i < files.length; i += 1) {
      const file = files.item(i);
      if (file && (String(file.type || "").startsWith("image/") || isImageAttachmentPath(file.name))) {
        return true;
      }
    }
  }
  const items = clipboardData.items;
  if (items && items.length) {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item && item.kind === "file" && String(item.type || "").startsWith("image/")) {
        return true;
      }
    }
  }
  return false;
}

function isConnectionClick(event) {
  return event?.shiftKey === true;
}

function isMultiSelectClick(event) {
  return Boolean(event?.ctrlKey || event?.metaKey);
}

function collectImageFilesFromClipboard(clipboardData) {
  const result = [];
  if (!clipboardData) return result;
  const files = clipboardData.files;
  if (files && files.length) {
    for (let i = 0; i < files.length; i += 1) {
      const file = files.item(i);
      if (file && (String(file.type || "").startsWith("image/") || isImageAttachmentPath(file.name))) {
        result.push(file);
      }
    }
  }
  if (!result.length) {
    const items = clipboardData.items;
    if (items && items.length) {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item && item.kind === "file" && String(item.type || "").startsWith("image/")) {
          const file = typeof item.getAsFile === "function" ? item.getAsFile() : null;
          if (file) result.push(file);
        }
      }
    }
  }
  return result;
}

function appendTextToEditable(target, text) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  lines.forEach((line, index) => {
    if (index > 0) target.append(document.createElement("br"));
    if (line) target.append(document.createTextNode(line));
  });
}

function embedDomFromMarkdown(markdown, resolveUrl) {
  const fragment = document.createDocumentFragment();
  const segments = parseInlineSegments(String(markdown || ""));
  if (!segments.length) return fragment;
  segments.forEach((segment) => {
    if (segment.type === "text") {
      appendTextToEditable(fragment, segment.value);
      return;
    }
    const img = document.createElement("img");
    img.className = "analysis-inline-image analysis-inline-image-edit";
    img.alt = segment.path || "image";
    img.draggable = false;
    img.dataset.embedPath = segment.path || "";
    img.contentEditable = "false";
    if (Number.isFinite(segment.width) && segment.width > 0) {
      img.dataset.embedWidth = String(Math.round(segment.width));
      img.style.width = `${Math.round(segment.width)}px`;
    }
    if (typeof resolveUrl === "function") {
      const url = resolveUrl(segment.path || "");
      if (url) {
        img.src = url;
      } else {
        img.classList.add("is-broken");
        img.alt = `image missing: ${segment.path}`;
      }
    }
    fragment.append(img);
  });
  return fragment;
}

function markdownFromEmbedDom(root) {
  if (!root) return "";
  let output = "";
  const walk = (node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === Node.TEXT_NODE) {
        output += child.nodeValue || "";
        return;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) return;
      if (child.classList?.contains("analysis-inline-image-controls")) return;
      const tag = child.tagName ? child.tagName.toUpperCase() : "";
      if (tag === "BR") {
        output += "\n";
        return;
      }
      if (tag === "IMG") {
        const path = child.dataset?.embedPath || child.getAttribute("data-embed-path") || "";
        const widthAttr = child.dataset?.embedWidth || child.getAttribute("data-embed-width") || "";
        const width = Number(widthAttr) || 0;
        if (path) {
          output += imageEmbedSyntax(path, width);
        }
        return;
      }
      if (tag === "DIV" || tag === "P") {
        if (output && !output.endsWith("\n")) output += "\n";
        walk(child);
        if (!output.endsWith("\n")) output += "\n";
        return;
      }
      walk(child);
    });
  };
  walk(root);
  return output
    .replace(/[ \t]+\n/g, "\n")
    .replace(/[ \t]+$/g, "")
    .replace(/([^\n])\n$/, "$1");
}

function cleanTitle(text) {
  return (text || "")
    .replace(/\s+/g, " ")
    .replace(/^#+\s*/, "")
    .trim()
    .slice(0, 140);
}

function wordLocalKey(part, wordIndex) {
  return `${part === "title" ? "title" : "body"}:${Number(wordIndex) || 0}`;
}

function parseWordLocalKey(key) {
  const match = String(key || "").match(/^(title|body):(\d+)$/);
  if (!match) return null;
  return {
    part: match[1],
    wordIndex: Number(match[2]) || 0,
  };
}

function wordSelectionKey(nodeId, part, wordIndex) {
  return `${nodeId}:${part === "title" ? "title" : "body"}:${Number(wordIndex) || 0}`;
}

function parseWordSelectionKey(key) {
  const match = String(key || "").match(/^(.+):(title|body):(\d+)$/);
  if (!match) return null;
  return {
    nodeId: match[1],
    part: match[2],
    wordIndex: Number(match[3]) || 0,
  };
}

function isSupportedWordColor(value) {
  return Boolean(
    value
    && (Object.prototype.hasOwnProperty.call(WORD_TEXT_COLORS, value) || /^#[0-9a-f]{6}$/i.test(value)),
  );
}

function isSupportedWordHighlight(value) {
  return Boolean(
    value
    && (Object.prototype.hasOwnProperty.call(WORD_HIGHLIGHT_COLORS, value) || /^#[0-9a-f]{6}$/i.test(value)),
  );
}

function normalizeFontSize(value) {
  const size = Number(value);
  if (!Number.isFinite(size) || size <= 0) return 0;
  return clamp(Math.round(size), MIN_TEXT_FONT_SIZE, MAX_TEXT_FONT_SIZE);
}

function isSupportedBlockFont(value) {
  return Boolean(value && Object.prototype.hasOwnProperty.call(BLOCK_FONT_FAMILIES, value));
}

function blockFontFamilyValue(fontFamily) {
  return BLOCK_FONT_FAMILIES[fontFamily] || "";
}

function wordFormatHasAny(format) {
  return Boolean(
    format
    && (format.color || format.highlight || format.link || format.fontSize || WORD_FORMAT_FLAGS.some((flag) => format[flag] === true)),
  );
}

function normalizeWordFormats(formats) {
  const next = {};
  if (!formats || typeof formats !== "object") return next;

  Object.entries(formats).forEach(([key, value]) => {
    const parsed = parseWordLocalKey(key);
    if (!parsed || !value || typeof value !== "object") return;

    const format = {};
    WORD_FORMAT_FLAGS.forEach((flag) => {
      if (value[flag] === true) format[flag] = true;
    });
    if (value.color !== "default" && isSupportedWordColor(value.color)) format.color = value.color;
    if (value.highlight !== "none" && isSupportedWordHighlight(value.highlight)) format.highlight = value.highlight;
    const fontSize = normalizeFontSize(value.fontSize);
    if (fontSize) format.fontSize = fontSize;
    if (typeof value.link === "string" && value.link.trim()) format.link = value.link.trim();
    if (typeof value.word === "string" && value.word.trim()) format.word = value.word.trim().slice(0, 120);

    if (wordFormatHasAny(format)) next[wordLocalKey(parsed.part, parsed.wordIndex)] = format;
  });

  return next;
}

function nodeTextStyleHasAny(style) {
  return Boolean(
    style
    && (style.fontFamily || style.fontSize || TEXT_STYLE_FLAGS.some((flag) => style[flag] === true)),
  );
}

function normalizeNodeTextStyle(style) {
  if (!style || typeof style !== "object") return {};

  const next = {};
  if (style.fontFamily !== "default" && isSupportedBlockFont(style.fontFamily)) {
    next.fontFamily = style.fontFamily;
  }
  const fontSize = normalizeFontSize(style.fontSize);
  if (fontSize) next.fontSize = fontSize;
  TEXT_STYLE_FLAGS.forEach((flag) => {
    if (style[flag] === true) next[flag] = true;
  });
  return nodeTextStyleHasAny(next) ? next : {};
}

function normalizeCanvasSettings(settings) {
  const source = settings && typeof settings === "object" ? settings : {};
  let connectorOpacity = Number(source.connectorOpacity);
  if (!Number.isFinite(connectorOpacity)) connectorOpacity = DEFAULT_CANVAS_SETTINGS.connectorOpacity;
  if (connectorOpacity > 1) connectorOpacity /= 100;
  return {
    connectorOpacity: clamp(connectorOpacity, 0, 1),
    showGrid: source.showGrid !== false,
    textBoxFrameVisible: source.textBoxFrameVisible !== false,
    liveNoteFrameVisible: source.liveNoteFrameVisible !== false,
    smoothMovementMode: source.smoothMovementMode === true,
  };
}

function inlineImageKey(path, occurrence) {
  return `${normalizeVaultPath(path || "")}#${Number(occurrence) || 1}`;
}

function normalizeInlineImageLinks(links) {
  const next = {};
  if (!links || typeof links !== "object") return next;
  Object.entries(links).forEach(([key, value]) => {
    if (!key || typeof value !== "string" || !value.trim()) return;
    next[key] = value.trim();
  });
  return next;
}

function normalizeLineAlignments(alignments) {
  const next = {};
  if (!alignments || typeof alignments !== "object") return next;
  Object.entries(alignments).forEach(([key, value]) => {
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0) return;
    if (value === "center") next[String(index)] = "center";
  });
  return next;
}

function normalizeInlineImageAlignments(alignments) {
  const next = {};
  if (!alignments || typeof alignments !== "object") return next;
  Object.entries(alignments).forEach(([key, value]) => {
    if (!key) return;
    if (value === "center") next[key] = "center";
  });
  return next;
}

function wordTokens(text) {
  return (text || "").match(/\S+/g) || [];
}

function wordTextAt(node, part, wordIndex) {
  const text = part === "title" ? node?.title : node?.body;
  return wordTokens(text)[Number(wordIndex) || 0] || "";
}

function wordRangeTextAt(node, part, startWordIndex, endWordIndex) {
  const text = part === "title" ? node?.title : node?.body;
  const words = wordTokens(text);
  const start = Math.max(0, Math.min(Number(startWordIndex) || 0, Number(endWordIndex) || 0));
  const end = Math.max(start, Math.max(Number(startWordIndex) || 0, Number(endWordIndex) || 0));
  return words.slice(start, end + 1).join(" ");
}

function wordIndexMapForTextEdit(oldText, newText) {
  const oldWords = wordTokens(oldText);
  const newWords = wordTokens(newText);
  const map = new Map();
  if (!oldWords.length || !newWords.length) return map;

  const cellCount = (oldWords.length + 1) * (newWords.length + 1);
  if (cellCount > 4000000) {
    const queues = new Map();
    newWords.forEach((word, index) => {
      if (!queues.has(word)) queues.set(word, []);
      queues.get(word).push(index);
    });
    let cursor = -1;
    oldWords.forEach((word, index) => {
      const queue = queues.get(word);
      if (!queue?.length) return;
      const nextIndex = queue.find((candidate) => candidate > cursor);
      if (nextIndex === undefined) return;
      cursor = nextIndex;
      map.set(index, nextIndex);
    });
    return map;
  }

  const width = newWords.length + 1;
  const scores = new Uint16Array((oldWords.length + 1) * width);
  for (let oldIndex = oldWords.length - 1; oldIndex >= 0; oldIndex -= 1) {
    for (let newIndex = newWords.length - 1; newIndex >= 0; newIndex -= 1) {
      const offset = oldIndex * width + newIndex;
      if (oldWords[oldIndex] === newWords[newIndex]) {
        scores[offset] = scores[(oldIndex + 1) * width + newIndex + 1] + 1;
      } else {
        scores[offset] = Math.max(scores[(oldIndex + 1) * width + newIndex], scores[oldIndex * width + newIndex + 1]);
      }
    }
  }

  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < oldWords.length && newIndex < newWords.length) {
    if (oldWords[oldIndex] === newWords[newIndex]) {
      map.set(oldIndex, newIndex);
      oldIndex += 1;
      newIndex += 1;
    } else if (scores[(oldIndex + 1) * width + newIndex] >= scores[oldIndex * width + newIndex + 1]) {
      oldIndex += 1;
    } else {
      newIndex += 1;
    }
  }

  return map;
}

function wordColorValue(color) {
  return WORD_TEXT_COLORS[color] || color || "";
}

function wordHighlightValue(color) {
  return WORD_HIGHLIGHT_COLORS[color] || color || "";
}

function blockBorderColorValue(color) {
  return BLOCK_BORDER_COLORS[color] || BLOCK_BORDER_COLORS.slate;
}

function normalizeLiveNote(liveNote) {
  if (!liveNote || typeof liveNote !== "object" || typeof liveNote.filePath !== "string" || !liveNote.filePath.trim()) {
    return null;
  }

  const heading = liveNote.heading && typeof liveNote.heading === "object"
    ? {
      level: Number(liveNote.heading.level) || 1,
      text: liveNote.heading.text || "",
      key: liveNote.heading.key || "",
      occurrence: Number(liveNote.heading.occurrence) || 1,
    }
    : null;

  return {
    filePath: normalizeVaultPath(liveNote.filePath),
    heading,
    directOnly: liveNote.directOnly === true,
  };
}

function firstMeaningfulLine(text) {
  return (text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) || "Untitled";
}

function splitBodyAfterTitle(text) {
  const lines = (text || "").split(/\r?\n/);
  const firstIndex = lines.findIndex((line) => line.trim());
  if (firstIndex < 0) return "";
  return lines.slice(firstIndex + 1).join("\n").trim();
}

function inferNodeType(title, body) {
  const sample = `${title}\n${body}`.toLowerCase();
  if ((title || "").trim().endsWith("?")) return "question";
  if (/\b(hypothesis|maybe|could|might|why|how)\b/.test(sample)) return "question";
  if (/\b(decision|conclusion|therefore|so,|hence)\b/.test(sample)) return "conclusion";
  if (/\[\[[^\]]+\]\]/.test(sample)) return "note";
  return "idea";
}

function colorForType(type) {
  if (type === "question") return "amber";
  if (type === "conclusion") return "violet";
  if (type === "note") return "blue";
  if (type === "evidence") return "green";
  return "slate";
}

function estimatedWrappedLineCount(lines, availableChars) {
  const safeChars = Math.max(1, Math.floor(Number(availableChars) || 1));
  return Math.max(1, lines.reduce((total, line) => {
    const length = String(line || "").trim().length;
    return total + Math.max(1, Math.ceil(length / safeChars));
  }, 0));
}

function nodeMinSize(node, options = {}) {
  const title = node?.hideTitle === true ? "" : String(node?.title || "");
  const body = String(node?.body || "").replace(/\r\n/g, "\n");
  const titleText = title.trim();
  if (!titleText && !body.length) return { width: MIN_NODE_WIDTH, height: MIN_NODE_HEIGHT };

  const titleLines = titleText ? title.replace(/\r\n/g, "\n").split(/\n/) : [];
  const bodyLines = body.length ? body.split(/\r?\n/) : [];
  const titleWords = titleText.match(/\S+/g) || [];
  const bodyWords = body.match(/\S+/g) || [];
  const longestTitleWord = titleWords.reduce((longest, word) => Math.max(longest, word.length), 0);
  const longestBodyWord = bodyWords.reduce((longest, word) => Math.max(longest, word.length), 0);
  const longestTitleLine = titleLines.reduce((longest, line) => Math.max(longest, line.trim().length), 0);
  const longestBodyLine = bodyLines.reduce((longest, line) => Math.max(longest, line.trim().length), 0);
  const style = normalizeNodeTextStyle(node?.textStyle);
  const sizeScale = style.fontSize ? clamp(style.fontSize / 12, 0.75, 3) : 1;
  const titleScale = sizeScale * 1.15;
  const weightScale = style.bold ? 1.08 : 1;
  const bodyWidth = Math.max(longestBodyWord, Math.min(longestBodyLine, 28)) * NODE_CHAR_WIDTH * sizeScale * weightScale;
  const titleLineWidth = options.titleSingleLine === true ? longestTitleLine : Math.min(longestTitleLine, 46);
  const titleWidth = Math.max(longestTitleWord, titleLineWidth) * NODE_CHAR_WIDTH * titleScale * weightScale;
  const maxWidth = Number.isFinite(Number(options.maxWidth)) ? Number(options.maxWidth) : 560;
  const width = clamp(Math.ceil(Math.max(bodyWidth, titleWidth) + 30), MIN_NODE_WIDTH, maxWidth);
  const bodyCharsPerLine = Math.max(1, (width - 30) / (NODE_CHAR_WIDTH * sizeScale * weightScale));
  const titleCharsPerLine = Math.max(1, (width - 30) / (NODE_CHAR_WIDTH * titleScale * weightScale));
  const titleLineCount = titleText
    ? options.titleSingleLine === true
      ? Math.max(1, titleLines.length)
      : estimatedWrappedLineCount(titleLines, titleCharsPerLine)
    : 0;
  const bodyLineCount = body.length ? estimatedWrappedLineCount(bodyLines, bodyCharsPerLine) : 0;
  const titleSpace = titleLineCount ? Math.ceil(15 + titleLineCount * 19 * titleScale) : 0;
  const bodySpace = bodyLineCount ? Math.ceil(bodyLineCount * NODE_LINE_HEIGHT * sizeScale) : 0;

  return {
    width,
    height: clamp(Math.ceil(titleSpace + bodySpace + 28), MIN_NODE_HEIGHT, 700),
  };
}

function nodeResizeMinSize(node) {
  if (node?.type === "image") return { width: IMAGE_NODE_MIN_WIDTH, height: IMAGE_NODE_MIN_HEIGHT };
  if (node?.liveNote || node?.type === "live-note") return { width: MIN_NODE_WIDTH, height: MIN_NODE_HEIGHT };
  return { width: MIN_NODE_WIDTH, height: MIN_NODE_HEIGHT };
}

function nodeResizeMaxSize() {
  return { width: MAX_NODE_RESIZE_WIDTH, height: MAX_NODE_RESIZE_HEIGHT };
}

function makeNodeFromText(text, x, y, overrides = {}) {
  const raw = (text || "").trim();
  let title = overrides.bodyOnly === true ? "" : cleanTitle(firstMeaningfulLine(raw));
  let body = overrides.bodyOnly === true ? raw : splitBodyAfterTitle(raw);

  if (title.length > 96 && !body) {
    body = raw;
    title = cleanTitle(raw.slice(0, 86));
    if (raw.length > 86) title += "...";
  }

  const type = overrides.type || inferNodeType(title, body);
  const node = {
    id: overrides.id || uid("node"),
    type,
    title: overrides.title !== undefined ? cleanTitle(overrides.title) : title,
    body: overrides.body !== undefined ? overrides.body : body,
    link: overrides.link || "",
    x,
    y,
    width: overrides.width || DEFAULT_NODE_WIDTH,
    height: overrides.height || DEFAULT_NODE_HEIGHT,
    manualSize: overrides.manualSize === true,
    frameVisible: overrides.frameVisible !== false,
    completed: normalizeBoolean(overrides.completed),
    color: overrides.color || colorForType(type),
    textStyle: normalizeNodeTextStyle(overrides.textStyle),
    wordFormats: normalizeWordFormats(overrides.wordFormats),
    inlineImageLinks: normalizeInlineImageLinks(overrides.inlineImageLinks),
    lineAlignments: normalizeLineAlignments(overrides.lineAlignments),
    inlineImageAlignments: normalizeInlineImageAlignments(overrides.inlineImageAlignments),
    created: nowIso(),
    updated: nowIso(),
  };
  if (!node.manualSize && overrides.width === undefined && overrides.height === undefined) {
    const min = nodeMinSize(node);
    node.width = min.width;
    node.height = min.height;
  }
  return node;
}

function makeBlankNode(x, y, overrides = {}) {
  const min = nodeMinSize({
    title: overrides.title || "",
    body: overrides.body || "",
    link: overrides.link || "",
  });
  return {
    id: overrides.id || uid("node"),
    type: overrides.type || "idea",
    title: overrides.title || "",
    body: overrides.body || "",
    link: overrides.link || "",
    x,
    y,
    width: overrides.width || min.width,
    height: overrides.height || min.height,
    manualSize: overrides.manualSize === true,
    frameVisible: overrides.frameVisible !== false,
    completed: normalizeBoolean(overrides.completed),
    color: overrides.color || colorForType(overrides.type || "idea"),
    textStyle: normalizeNodeTextStyle(overrides.textStyle),
    wordFormats: normalizeWordFormats(overrides.wordFormats),
    inlineImageLinks: normalizeInlineImageLinks(overrides.inlineImageLinks),
    lineAlignments: normalizeLineAlignments(overrides.lineAlignments),
    inlineImageAlignments: normalizeInlineImageAlignments(overrides.inlineImageAlignments),
    created: nowIso(),
    updated: nowIso(),
  };
}

function makeLiveNoteNode(x, y, liveNote, overrides = {}) {
  const normalizedLiveNote = normalizeLiveNote(liveNote);
  const title = cleanTitle(overrides.title || liveNoteTitle(normalizedLiveNote?.filePath, normalizedLiveNote?.heading));
  return {
    id: overrides.id || uid("node"),
    type: "live-note",
    title,
    body: "",
    link: normalizedLiveNote ? `[[${normalizedLiveNote.filePath.replace(/\.md$/i, "")}]]` : "",
    liveNote: normalizedLiveNote,
    x,
    y,
    width: overrides.width || 380,
    height: overrides.height || 170,
    manualSize: overrides.manualSize !== false,
    hideTitle: overrides.hideTitle === true,
    frameVisible: overrides.frameVisible !== false,
    completed: normalizeBoolean(overrides.completed),
    color: overrides.color || "violet",
    textStyle: normalizeNodeTextStyle(overrides.textStyle),
    wordFormats: normalizeWordFormats(overrides.wordFormats),
    created: nowIso(),
    updated: nowIso(),
  };
}

function fitImageDefaults(naturalWidth, naturalHeight, frame = true) {
  const width = Number(naturalWidth) || 0;
  const height = Number(naturalHeight) || 0;
  if (width <= 0 || height <= 0) {
    return { width: 320, height: 220 };
  }
  const ratio = Math.min(IMAGE_DEFAULT_MAX_DIM / width, IMAGE_DEFAULT_MAX_DIM / height, 1);
  const scaledWidth = Math.max(IMAGE_NODE_MIN_WIDTH, Math.round(width * ratio));
  const scaledHeight = Math.max(IMAGE_NODE_MIN_HEIGHT, Math.round(height * ratio));
  return {
    width: scaledWidth,
    height: scaledHeight + (frame ? 8 : 0),
  };
}

function makeImageNode(x, y, imagePath, overrides = {}) {
  const safePath = normalizeVaultPath(String(imagePath || ""));
  const fit = fitImageDefaults(overrides.imageWidth, overrides.imageHeight, true);
  return {
    id: overrides.id || uid("node"),
    type: "image",
    title: typeof overrides.title === "string" ? overrides.title : "",
    body: "",
    link: overrides.link || "",
    imagePath: safePath,
    imageWidth: Number(overrides.imageWidth) || 0,
    imageHeight: Number(overrides.imageHeight) || 0,
    displayMode: IMAGE_DISPLAY_MODES.includes(overrides.displayMode) ? overrides.displayMode : "frame",
    x,
    y,
    width: overrides.width || fit.width,
    height: overrides.height || fit.height,
    manualSize: overrides.manualSize === true,
    hideTitle: overrides.hideTitle === true,
    frameVisible: overrides.frameVisible !== false,
    completed: normalizeBoolean(overrides.completed),
    color: overrides.color || "violet",
    textStyle: normalizeNodeTextStyle(overrides.textStyle),
    wordFormats: normalizeWordFormats(overrides.wordFormats),
    created: nowIso(),
    updated: nowIso(),
  };
}

function splitTextIntoChunks(text) {
  const cleaned = (text || "").replace(/\r\n/g, "\n").trim();
  if (!cleaned) return [];

  let chunks = cleaned
    .split(/\n\s*\n+/)
    .map((chunk) => chunk.trim())
    .filter(Boolean);

  if (chunks.length <= 1) {
    const lineChunks = cleaned
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lineChunks.length > 1) chunks = lineChunks;
  }

  return chunks;
}

function layoutNodesFromText(text, originX, originY, mode, overrides = {}) {
  const chunks = splitTextIntoChunks(text);
  const columns = mode === "converge" ? 3 : 4;
  const gapX = mode === "converge" ? 330 : 370;
  const gapY = mode === "converge" ? 210 : 230;
  const left = originX - ((Math.min(columns, chunks.length) - 1) * gapX) / 2;

  return chunks.map((chunk, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    const jitter = mode === "converge" ? 0 : ((index % 3) - 1) * 26;
    return makeNodeFromText(chunk, left + col * gapX + jitter, originY + row * gapY, overrides);
  });
}

function normalizeMode(mode) {
  return mode === "converge" ? "converge" : "diverge";
}

function defaultViewport() {
  return { x: 0, y: 0, zoom: 1 };
}

function normalizeViewport(viewport) {
  return {
    x: Number(viewport?.x) || 0,
    y: Number(viewport?.y) || 0,
    zoom: clamp(Number(viewport?.zoom) || 1, MIN_ZOOM, MAX_ZOOM),
  };
}

function defaultPanel() {
  return {
    viewport: defaultViewport(),
    nodes: [],
    edges: [],
  };
}

function normalizePanel(panel, fallback = {}) {
  return {
    viewport: normalizeViewport(panel?.viewport || fallback.viewport),
    nodes: Array.isArray(panel?.nodes)
      ? panel.nodes.map(normalizeNode).filter(Boolean)
      : Array.isArray(fallback.nodes)
        ? fallback.nodes.map(normalizeNode).filter(Boolean)
        : [],
    edges: Array.isArray(panel?.edges)
      ? panel.edges.map(normalizeEdge).filter(Boolean)
      : Array.isArray(fallback.edges)
        ? fallback.edges.map(normalizeEdge).filter(Boolean)
        : [],
  };
}

function activePanel(state) {
  const mode = normalizeMode(state?.mode);
  if (!state.panels) state.panels = {};
  if (!state.panels[mode]) state.panels[mode] = defaultPanel();
  return state.panels[mode];
}

function attachActivePanelAliases(state) {
  ["nodes", "edges", "viewport"].forEach((key) => {
    Object.defineProperty(state, key, {
      configurable: true,
      enumerable: false,
      get() {
        return activePanel(this)[key];
      },
      set(value) {
        activePanel(this)[key] = value;
      },
    });
  });
  return state;
}

function defaultCanvasState(title, mode = "diverge") {
  return attachActivePanelAliases({
    version: 1,
    title: title || "Analysis Canvas",
    mode: normalizeMode(mode),
    settings: normalizeCanvasSettings(),
    panels: {
      diverge: defaultPanel(),
      converge: defaultPanel(),
    },
    importedFrom: "",
    updated: nowIso(),
  });
}

function extractFrontmatter(content) {
  const text = content || "";
  if (!text.startsWith("---")) return { raw: "", body: text };
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!match) return { raw: "", body: text };
  return {
    raw: match[1],
    body: text.slice(match[0].length),
  };
}

function upsertFrontmatterValue(raw, key, value) {
  const line = `${key}: ${value}`;
  const lines = (raw || "").split(/\r?\n/).filter((entry, index, all) => {
    return entry.length > 0 || index < all.length - 1;
  });
  const index = lines.findIndex((entry) => entry.match(new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:`)));
  if (index >= 0) {
    lines[index] = line;
  } else {
    lines.push(line);
  }
  return lines.join("\n").trim();
}

function mergeFrontmatter(raw, state) {
  let next = raw || "";
  next = upsertFrontmatterValue(next, "analysis-canvas", "true");
  next = upsertFrontmatterValue(next, "analysis-canvas-mode", state.mode || "diverge");
  next = upsertFrontmatterValue(next, "analysis-canvas-version", "1");
  if (!/^category\s*:/m.test(next)) {
    next += "\ncategory:\n  - analysis";
  }
  if (!/^fact type\s*:/m.test(next)) {
    next += "\nfact type: analysis";
  }
  return next.trim();
}

function parseAnalysisState(content, fallbackTitle) {
  const fencePattern = new RegExp("```" + DATA_FENCE + "\\s*\\n([\\s\\S]*?)\\n```", "m");
  const match = (content || "").match(fencePattern);
  if (!match) return null;

  try {
    const parsed = JSON.parse(match[1]);
    return normalizeState(parsed, fallbackTitle);
  } catch (error) {
    console.error("Analysis Canvas could not parse its data fence", error);
    return null;
  }
}

function hasAnalysisCanvasData(content) {
  const text = content || "";
  return text.includes("```" + DATA_FENCE) || /^analysis-canvas:\s*true\s*$/m.test(text);
}

function normalizeState(state, fallbackTitle) {
  const next = defaultCanvasState(state?.title || fallbackTitle || "Analysis Canvas", state?.mode || "diverge");
  next.version = 1;
  next.mode = normalizeMode(state?.mode);
  const hasPanels = state?.panels && typeof state.panels === "object";
  const legacyPanel = {
    viewport: state?.viewport,
    nodes: state?.nodes,
    edges: state?.edges,
  };
  next.panels = {
    diverge: normalizePanel(hasPanels ? state.panels.diverge : null, next.mode === "diverge" ? legacyPanel : {}),
    converge: normalizePanel(hasPanels ? state.panels.converge : null, next.mode === "converge" ? legacyPanel : {}),
  };
  next.settings = normalizeCanvasSettings(state?.settings);
  next.importedFrom = state?.importedFrom || "";
  next.updated = state?.updated || nowIso();
  return attachActivePanelAliases(next);
}

function normalizeNode(node) {
  if (!node) return null;
  const liveNote = normalizeLiveNote(node.liveNote);
  const isImage = !liveNote && (node.type === "image" || typeof node.imagePath === "string");
  const type = liveNote
    ? "live-note"
    : isImage
      ? "image"
      : node.type || inferNodeType(node.title, node.body);
  const normalized = {
    id: node.id || uid("node"),
    type,
    title: typeof node.title === "string"
      ? cleanTitle(node.title)
      : liveNote
        ? cleanTitle(liveNoteTitle(liveNote.filePath, liveNote.heading))
        : "Untitled",
    body: liveNote || isImage ? "" : node.body || "",
    link: liveNote ? `[[${liveNote.filePath.replace(/\.md$/i, "")}]]` : node.link || "",
    liveNote,
    x: Number(node.x) || 0,
    y: Number(node.y) || 0,
    width: Number(node.width) || (liveNote ? 380 : isImage ? 320 : DEFAULT_NODE_WIDTH),
    height: Number(node.height) || (liveNote ? 170 : isImage ? 220 : DEFAULT_NODE_HEIGHT),
    manualSize: node.manualSize === true,
    hideTitle: node.hideTitle === true,
    frameVisible: node.frameVisible !== false,
    completed: normalizeBoolean(node.completed),
    color: node.color || colorForType(type),
    textStyle: normalizeNodeTextStyle(node.textStyle),
    wordFormats: normalizeWordFormats(node.wordFormats),
    inlineImageLinks: normalizeInlineImageLinks(node.inlineImageLinks),
    lineAlignments: normalizeLineAlignments(node.lineAlignments),
    inlineImageAlignments: normalizeInlineImageAlignments(node.inlineImageAlignments),
    created: node.created || nowIso(),
    updated: node.updated || nowIso(),
  };
  if (isImage) {
    normalized.imagePath = normalizeVaultPath(String(node.imagePath || ""));
    normalized.imageWidth = Number(node.imageWidth) || 0;
    normalized.imageHeight = Number(node.imageHeight) || 0;
    normalized.displayMode = IMAGE_DISPLAY_MODES.includes(node.displayMode) ? node.displayMode : "frame";
    if (!normalized.title) normalized.title = "";
  }
  const min = normalized.manualSize
    ? nodeResizeMinSize(normalized)
    : isImage
      ? { width: IMAGE_NODE_MIN_WIDTH, height: IMAGE_NODE_MIN_HEIGHT }
      : nodeMinSize(normalized);
  const max = normalized.manualSize ? nodeResizeMaxSize(normalized) : { width: isImage ? 1800 : 900, height: isImage ? 2400 : 700 };
  normalized.width = clamp(normalized.width, min.width, max.width);
  normalized.height = clamp(normalized.height, min.height, max.height);
  return normalized;
}

function cardEndpoint(nodeId) {
  return { type: "card", nodeId };
}

function textEndpoint(nodeId, part, wordIndex, text) {
  return {
    type: "text",
    nodeId,
    part: part === "title" ? "title" : "body",
    wordIndex: Number(wordIndex) || 0,
    text: cleanTitle(text || "").slice(0, 80),
  };
}

function textRangeEndpoint(nodeId, part, startWordIndex, endWordIndex, text) {
  const start = Math.max(0, Math.min(Number(startWordIndex) || 0, Number(endWordIndex) || 0));
  const end = Math.max(start, Math.max(Number(startWordIndex) || 0, Number(endWordIndex) || 0));
  return {
    type: "text-range",
    nodeId,
    part: part === "title" ? "title" : "body",
    startWordIndex: start,
    endWordIndex: end,
    text: cleanTitle(text || "").slice(0, 120),
  };
}

function inlineImageEndpoint(nodeId, path, occurrence = 1) {
  const safePath = normalizeVaultPath(path || "");
  return {
    type: "image",
    nodeId,
    path: safePath,
    occurrence: Math.max(1, Number(occurrence) || 1),
    imageKey: inlineImageKey(safePath, occurrence),
  };
}

function normalizeEndpoint(endpoint) {
  if (typeof endpoint === "string") return cardEndpoint(endpoint);
  if (!endpoint?.nodeId) return null;
  if (endpoint.type === "text") {
    return textEndpoint(endpoint.nodeId, endpoint.part, endpoint.wordIndex, endpoint.text);
  }
  if (endpoint.type === "text-range") {
    return textRangeEndpoint(endpoint.nodeId, endpoint.part, endpoint.startWordIndex, endpoint.endWordIndex, endpoint.text);
  }
  if (endpoint.type === "image") {
    return inlineImageEndpoint(endpoint.nodeId, endpoint.path, endpoint.occurrence);
  }
  return cardEndpoint(endpoint.nodeId);
}

function endpointNodeId(endpoint) {
  return normalizeEndpoint(endpoint)?.nodeId || "";
}

function endpointKey(endpoint) {
  const normalized = normalizeEndpoint(endpoint);
  if (!normalized) return "";
  if (normalized.type === "text") {
    return `${normalized.nodeId}:${normalized.part}:${normalized.wordIndex}`;
  }
  if (normalized.type === "text-range") {
    return `${normalized.nodeId}:${normalized.part}:${normalized.startWordIndex}-${normalized.endWordIndex}`;
  }
  if (normalized.type === "image") {
    return `${normalized.nodeId}:image:${normalized.imageKey}`;
  }
  return `${normalized.nodeId}:card`;
}

function endpointsEqual(left, right) {
  return endpointKey(left) === endpointKey(right);
}

function endpointCoversTextEndpoint(containerEndpoint, textEndpointValue) {
  const container = normalizeEndpoint(containerEndpoint);
  const text = normalizeEndpoint(textEndpointValue);
  if (!container || !text || text.type !== "text") return false;
  if (container.type === "text") return endpointsEqual(container, text);
  if (container.type !== "text-range") return false;
  return container.nodeId === text.nodeId
    && container.part === text.part
    && text.wordIndex >= container.startWordIndex
    && text.wordIndex <= container.endWordIndex;
}

function endpointLabel(endpoint, node) {
  const normalized = normalizeEndpoint(endpoint);
  if (!normalized) return "Unknown";
  if (normalized.type === "text") {
    return `"${normalized.text || "text"}"`;
  }
  if (normalized.type === "text-range") {
    return `"${normalized.text || "text"}"`;
  }
  if (normalized.type === "image") {
    const label = normalized.path ? normalized.path.split("/").pop() : "image";
    return `Image: ${label}`;
  }
  return node?.title || "Card";
}

function normalizeEdgeAnchor(anchor) {
  if (!anchor || typeof anchor !== "object") return null;
  const x = Number(anchor.x);
  const y = Number(anchor.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  let safeX = clamp(x, 0, 1);
  let safeY = clamp(y, 0, 1);
  const distances = [
    { side: "left", value: safeX },
    { side: "right", value: 1 - safeX },
    { side: "top", value: safeY },
    { side: "bottom", value: 1 - safeY },
  ].sort((a, b) => a.value - b.value);

  const nearest = distances[0];
  if (!nearest || nearest.value > EDGE_ANCHOR_BOUNDARY_EPSILON) return null;
  switch (nearest.side) {
    case "left":
      safeX = 0;
      break;
    case "right":
      safeX = 1;
      break;
    case "top":
      safeY = 0;
      break;
    case "bottom":
      safeY = 1;
      break;
    default:
      break;
  }
  return { x: safeX, y: safeY };
}

function normalizeEdge(edge) {
  if (!edge?.from || !edge?.to) return null;
  const from = normalizeEndpoint(edge.from);
  const to = normalizeEndpoint(edge.to);
  if (!from || !to) return null;
  const fromAnchor = normalizeEdgeAnchor(edge.fromAnchor);
  const toAnchor = normalizeEdgeAnchor(edge.toAnchor);
  const fromAnchorManual = edge.fromAnchorManual === true && Boolean(fromAnchor);
  const toAnchorManual = edge.toAnchorManual === true && Boolean(toAnchor);
  return {
    id: edge.id || uid("edge"),
    from,
    to,
    label: edge.label || "",
    color: edge.color || "slate",
    directed: edge.directed !== false,
    fromAnchor: fromAnchorManual ? fromAnchor : null,
    toAnchor: toAnchorManual ? toAnchor : null,
    fromAnchorManual,
    toAnchorManual,
    created: edge.created || nowIso(),
    updated: edge.updated || nowIso(),
  };
}

function extractSection(content, heading) {
  const text = content || "";
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const startMatch = text.match(new RegExp(`^${escaped}\\s*$`, "m"));
  if (!startMatch || startMatch.index === undefined) return "";

  const afterHeadingIndex = startMatch.index + startMatch[0].length;
  const afterHeading = text.slice(afterHeadingIndex);
  const nextHeading = afterHeading.search(/^#{1,2}\s+/m);
  const section = nextHeading >= 0 ? afterHeading.slice(0, nextHeading) : afterHeading;
  return section.trim();
}

function parseExcalidrawTextElements(content) {
  const section = extractSection(content, "## Text Elements");
  if (!section) return [];

  const elements = [];
  let buffer = [];
  section.split(/\r?\n/).forEach((line) => {
    const match = line.match(/^(.*)\s\^([A-Za-z0-9_-]+)\s*$/);
    if (match) {
      buffer.push(match[1]);
      const text = buffer.join("\n").trim();
      if (text) {
        elements.push({ id: match[2], text });
      }
      buffer = [];
    } else {
      buffer.push(line);
    }
  });

  return elements;
}

function parseExcalidrawElementLinks(content) {
  const section = extractSection(content, "## Element Links");
  if (!section) return [];

  return Array.from(section.matchAll(/^([A-Za-z0-9_-]+):\s*(\[\[[^\]]+\]\])\s*$/gm)).map((match) => ({
    id: match[1],
    link: match[2],
    label: wikilinkLabel(match[2]),
  }));
}

function wikilinkTarget(link) {
  const match = (link || "").match(/^\[\[([^\]]+)\]\]$/);
  if (!match) return "";
  return match[1].split("|")[0].trim();
}

function wikilinkLabel(link) {
  const target = wikilinkTarget(link);
  if (!target) return "";
  const explicit = (link || "").match(/\|([^\]]+)\]\]$/);
  if (explicit) return explicit[1].trim();
  const afterHash = target.split("#").pop();
  const afterSlash = afterHash.split("/").pop();
  return afterSlash.replace(/\.md$/i, "").trim();
}

function comparable(text) {
  return (text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function importExcalidrawAsState(content, title, path) {
  const mode = /-\s*div\s*-/i.test(title) ? "diverge" : "converge";
  const state = defaultCanvasState(`${title} Canvas`, mode);
  state.importedFrom = path || "";

  const textElements = parseExcalidrawTextElements(content);
  const links = parseExcalidrawElementLinks(content);

  const columns = mode === "converge" ? 3 : 5;
  const gapX = mode === "converge" ? 350 : 390;
  const gapY = mode === "converge" ? 220 : 235;
  const left = -Math.min(columns - 1, Math.max(0, textElements.length - 1)) * gapX * 0.5;

  state.nodes = textElements.map((element, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    const jitter = mode === "diverge" ? ((index % 4) - 1.5) * 38 : 0;
    return makeNodeFromText(element.text, left + col * gapX + jitter, row * gapY, {
      id: `node-${element.id}`,
    });
  });

  const unassigned = [];
  links.forEach((link) => {
    const linkNeedle = comparable(link.label);
    const targetNeedle = comparable(wikilinkTarget(link.link).replace(/#/g, " "));
    const node = state.nodes.find((candidate) => {
      if (candidate.link) return false;
      const haystack = comparable(`${candidate.title} ${candidate.body}`);
      return (linkNeedle && haystack.includes(linkNeedle)) || (targetNeedle && targetNeedle.includes(comparable(candidate.title)));
    });

    if (node) {
      node.link = link.link;
      node.type = "note";
      node.color = colorForType("note");
    } else {
      unassigned.push(link);
    }
  });

  unassigned.forEach((link, index) => {
    state.nodes.push(makeNodeFromText(link.label || link.link, left + (index % columns) * gapX, -260 - Math.floor(index / columns) * 170, {
      type: "note",
      link: link.link,
      color: colorForType("note"),
      height: 105,
    }));
  });

  return state;
}

function nodeBlockId(node) {
  return `ac-${(node.id || "").replace(/[^A-Za-z0-9-]/g, "-")}`;
}

function escapeMarkdownInline(text) {
  return (text || "").replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}

function quoteMarkdown(text) {
  const body = (text || "").trim();
  if (!body) return "> ";
  return body.split(/\r?\n/).map((line) => `> ${line}`).join("\n");
}

function nodeReference(node, file) {
  if (!node) return "Unknown";
  if (node.link) return node.link;
  const basename = file?.basename || "Analysis Canvas";
  return `[[${basename}#^${nodeBlockId(node)}|${escapeMarkdownInline(node.title || "Untitled")}]]`;
}

function endpointReference(endpoint, nodesById, file) {
  const normalized = normalizeEndpoint(endpoint);
  if (!normalized) return "Unknown";
  const node = nodesById.get(normalized.nodeId);
  const reference = nodeReference(node, file);
  if (normalized.type === "text" || normalized.type === "image") {
    return `${reference} / ${escapeMarkdownInline(endpointLabel(normalized, node))}`;
  }
  return reference;
}

function panelLabel(mode) {
  return mode === "converge" ? "Converge" : "Diverge";
}

function panelEntries(state) {
  return BOARD_MODES.map((mode) => ({
    mode,
    label: panelLabel(mode),
    panel: normalizePanel(state?.panels?.[mode]),
  }));
}

function serializableState(state) {
  return {
    version: 1,
    title: state?.title || "Analysis Canvas",
    mode: normalizeMode(state?.mode),
    settings: normalizeCanvasSettings(state?.settings),
    panels: {
      diverge: normalizePanel(state?.panels?.diverge),
      converge: normalizePanel(state?.panels?.converge),
    },
    importedFrom: state?.importedFrom || "",
    updated: state?.updated || nowIso(),
  };
}

function buildGeneratedBlock(file, state) {
  const entries = panelEntries(state);
  const totals = entries.reduce((acc, entry) => {
    acc.nodes += entry.panel.nodes.length;
    acc.edges += entry.panel.edges.length;
    return acc;
  }, { nodes: 0, edges: 0 });
  const lines = [];

  lines.push(START_MARKER);
  lines.push("");
  lines.push("## Canvas Summary");
  lines.push("");
  lines.push(`Active panel: ${panelLabel(state.mode)}`);
  lines.push(`Cards: ${totals.nodes}`);
  lines.push(`Connections: ${totals.edges}`);
  entries.forEach((entry) => {
    lines.push(`- ${entry.label}: ${entry.panel.nodes.length} cards, ${entry.panel.edges.length} connections`);
  });
  if (state.importedFrom) {
    lines.push(`Imported from: [[${state.importedFrom.replace(/\.md$/i, "")}]]`);
  }

  entries.forEach((entry) => {
    const nodesById = new Map(entry.panel.nodes.map((node) => [node.id, node]));
    lines.push("");
    lines.push(`## ${entry.label} Cards`);
    lines.push("");

    if (entry.panel.nodes.length) {
      entry.panel.nodes.forEach((node) => {
        lines.push(`### ${node.title || "Untitled"} ^${nodeBlockId(node)}`);
        lines.push("");
        lines.push(`Panel: ${entry.label}`);
        lines.push(`Type: ${node.type || "idea"}`);
        if (normalizeBoolean(node.completed)) lines.push("Completed: true");
        if (node.link) lines.push(`Linked note: ${node.link}`);
        if (node.liveNote) {
          const liveNote = normalizeLiveNote(node.liveNote);
          lines.push(`Live source: ${liveNote?.filePath || "missing"}`);
          lines.push(`Live heading: ${liveNote?.heading?.text || "none"}`);
          lines.push(`Direct content only: ${liveNote?.directOnly === true ? "true" : "false"}`);
        }
        if (node.type === "image") {
          lines.push(`Image: ${node.imagePath || "(missing)"}`);
          lines.push(`Display: ${node.displayMode || "frame"}`);
          if (node.imageWidth && node.imageHeight) {
            lines.push(`Original size: ${node.imageWidth} x ${node.imageHeight}`);
          }
        }
        lines.push("");
        lines.push(quoteMarkdown(node.body));
        lines.push("");
      });
    } else {
      lines.push("- No cards yet.");
      lines.push("");
    }

    const linkedWords = [];
    entry.panel.nodes.forEach((node) => {
      Object.entries(normalizeWordFormats(node.wordFormats)).forEach(([key, format]) => {
        if (!format.link) return;
        const parsed = parseWordLocalKey(key);
        const word = parsed ? wordTextAt(node, parsed.part, parsed.wordIndex) : "";
        linkedWords.push({ node, word, link: format.link });
      });
    });

    if (linkedWords.length) {
      lines.push(`## ${entry.label} Linked Words`);
      lines.push("");
      linkedWords.forEach((item) => {
        const word = escapeMarkdownInline(item.word || "word");
        lines.push(`- ${nodeReference(item.node, file)} / ${word} -> ${item.link}`);
      });
      lines.push("");
    }

    lines.push(`## ${entry.label} Connections`);
    lines.push("");
    if (entry.panel.edges.length) {
      entry.panel.edges.forEach((edge) => {
        const from = endpointReference(edge.from, nodesById, file);
        const to = endpointReference(edge.to, nodesById, file);
        const cleanLabel = edge.label ? edge.label.replace(/\s*\r?\n+\s*/g, " / ") : "";
        const label = cleanLabel ? ` -- ${cleanLabel} --> ` : " --> ";
        lines.push(`- ${from}${label}${to}`);
      });
    } else {
      lines.push("- No connections yet.");
    }
    lines.push("");
  });

  lines.push("");
  lines.push("## Analysis Canvas Data");
  lines.push("");
  lines.push("```" + DATA_FENCE);
  lines.push(JSON.stringify(serializableState(state), null, 2));
  lines.push("```");
  lines.push("");
  lines.push(END_MARKER);
  lines.push("");

  return lines.join("\n");
}

function buildMarkdownDocument(file, sourceContent, state) {
  const parts = extractFrontmatter(sourceContent || "");
  const frontmatter = mergeFrontmatter(parts.raw, state);
  const generated = buildGeneratedBlock(file, state);
  let body = parts.body || "";

  if (body.includes(START_MARKER) && body.includes(END_MARKER)) {
    const before = body.slice(0, body.indexOf(START_MARKER)).trimEnd();
    const after = body.slice(body.indexOf(END_MARKER) + END_MARKER.length).trimStart();
    body = [before, generated, after].filter(Boolean).join("\n\n");
  } else {
    body = `# ${state.title || file?.basename || "Analysis Canvas"}\n\n${generated}`;
  }

  return `---\n${frontmatter}\n---\n${body.startsWith("\n") ? "" : "\n"}${body}`;
}

function isTextInputTarget(event) {
  const target = event.target;
  if (!target) return false;
  if (target.isContentEditable) return true;
  if (target.closest?.("[contenteditable=\"true\"]")) return true;
  return Boolean(target.closest?.("input, textarea, select, button, .analysis-canvas-inspector, .analysis-canvas-toolbar, .analysis-word-console"));
}

class PromptModal extends Modal {
  constructor(app, options) {
    super(app);
    this.options = options;
    this.value = options.value || "";
    this.resolve = options.resolve;
    this.submitted = false;
  }

  onOpen() {
    this.contentEl.replaceChildren();
    this.contentEl.addClass("analysis-canvas-modal");

    const title = createEl("h2", "", this.options.title || "Analysis Canvas");
    const input = createEl("input", "analysis-canvas-modal-input");
    input.type = "text";
    input.placeholder = this.options.placeholder || "";
    input.value = this.value;

    const actions = createEl("div", "analysis-canvas-modal-actions");
    const cancel = createEl("button", "analysis-canvas-secondary-button", "Cancel");
    const submit = createEl("button", "mod-cta", this.options.cta || "Create");

    const finish = () => {
      const next = input.value.trim();
      if (!next) {
        new Notice("Give the canvas a name first.");
        return;
      }
      this.submitted = true;
      this.resolve(next);
      this.close();
    };

    submit.addEventListener("click", finish);
    cancel.addEventListener("click", () => this.close());
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") finish();
      if (event.key === "Escape") this.close();
    });

    actions.append(cancel, submit);
    this.contentEl.append(title, input, actions);
    input.focus();
    input.select();
  }

  onClose() {
    this.contentEl.replaceChildren();
    if (!this.submitted) this.resolve(null);
  }

  static ask(app, options) {
    return new Promise((resolve) => {
      new PromptModal(app, { ...options, resolve }).open();
    });
  }
}

class PasteTextModal extends Modal {
  constructor(app, options) {
    super(app);
    this.options = options;
    this.resolve = options.resolve;
    this.submitted = false;
  }

  onOpen() {
    this.contentEl.replaceChildren();
    this.contentEl.addClass("analysis-canvas-modal");

    const title = createEl("h2", "", this.options.title || "Paste Analysis Text");
    const textarea = createEl("textarea", "analysis-canvas-modal-textarea");
    textarea.placeholder = "Paste paragraphs, questions, bullet points, or rough notes here.";
    textarea.value = this.options.value || "";

    const actions = createEl("div", "analysis-canvas-modal-actions");
    const cancel = createEl("button", "analysis-canvas-secondary-button", "Cancel");
    const submit = createEl("button", "mod-cta", this.options.cta || "Add Cards");

    const finish = () => {
      const text = textarea.value.trim();
      if (!text) {
        new Notice("Paste some text first.");
        return;
      }
      this.submitted = true;
      this.resolve(text);
      this.close();
    };

    submit.addEventListener("click", finish);
    cancel.addEventListener("click", () => this.close());
    textarea.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") finish();
      if (event.key === "Escape") this.close();
    });

    actions.append(cancel, submit);
    this.contentEl.append(title, textarea, actions);
    textarea.focus();
  }

  onClose() {
    this.contentEl.replaceChildren();
    if (!this.submitted) this.resolve(null);
  }

  static ask(app, options) {
    return new Promise((resolve) => {
      new PasteTextModal(app, { ...options, resolve }).open();
    });
  }
}

class AnalysisDefaultsModal extends Modal {
  constructor(app, view) {
    super(app);
    this.view = view;
  }

  onOpen() {
    this.contentEl.replaceChildren();
    this.contentEl.addClass("analysis-canvas-modal");

    const title = createEl("h2", "", "Defaults");
    const form = createEl("div", "analysis-defaults-form");
    const settings = normalizeCanvasSettings(this.view?.state?.settings);

    const opacityField = createEl("label", "analysis-defaults-field");
    const opacityHeader = createEl("div", "analysis-defaults-field-header");
    opacityHeader.append(createEl("span", "", "Connection opacity"));
    const opacityValue = createEl("span", "analysis-defaults-value", `${Math.round(settings.connectorOpacity * 100)}%`);
    opacityHeader.append(opacityValue);
    const opacity = createEl("input");
    opacity.type = "range";
    opacity.min = "0";
    opacity.max = "100";
    opacity.step = "1";
    opacity.value = String(Math.round(settings.connectorOpacity * 100));
    opacity.addEventListener("input", () => {
      opacityValue.textContent = `${opacity.value}%`;
      this.updateSettings({ connectorOpacity: Number(opacity.value) / 100 });
    });
    opacityField.append(opacityHeader, opacity);

    form.append(
      opacityField,
      this.checkboxField("Show grid", settings.showGrid, (checked) => {
        this.updateSettings({ showGrid: checked });
      }),
      this.checkboxField("Text boxes show border/background by default", settings.textBoxFrameVisible, (checked) => {
        this.updateSettings({ textBoxFrameVisible: checked });
      }),
      this.checkboxField("Live note boxes show border/background by default", settings.liveNoteFrameVisible, (checked) => {
        this.updateSettings({ liveNoteFrameVisible: checked });
      }),
      this.checkboxField("Smooth movement mode (may soften text)", settings.smoothMovementMode, (checked) => {
        this.updateSettings({ smoothMovementMode: checked });
      }),
    );

    const actions = createEl("div", "analysis-canvas-modal-actions");
    const close = createEl("button", "mod-cta", "Close");
    close.addEventListener("click", () => this.close());

    actions.append(close);
    this.contentEl.append(title, form, actions);
  }

  onClose() {
    this.contentEl.replaceChildren();
  }

  checkboxField(labelText, checked, onChange) {
    const label = createEl("label", "analysis-defaults-checkbox");
    const input = createEl("input");
    input.type = "checkbox";
    input.checked = checked === true;
    input.addEventListener("change", () => onChange(input.checked));
    label.append(input, createEl("span", "", labelText));
    return label;
  }

  updateSettings(patch) {
    if (!this.view?.state) return;
    this.view.state.settings = normalizeCanvasSettings({
      ...this.view.state.settings,
      ...patch,
    });
    this.view.state.updated = nowIso();
    this.view.applyCanvasSettings();
    this.view.requestSave({ history: false });
  }
}

class MarkdownNoteSuggestModal extends FuzzySuggestModal {
  constructor(app, onChoose) {
    super(app);
    this.onChoose = onChoose;
    this.setPlaceholder("Choose a note to link");
  }

  getItems() {
    return this.app.vault
      .getMarkdownFiles()
      .filter((file) => !file.path.startsWith(".obsidian/"))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  getItemText(file) {
    return file.path;
  }

  onChooseItem(file) {
    this.onChoose(file);
  }
}

class LiveNoteTargetModal extends Modal {
  constructor(app, options) {
    super(app);
    this.file = options.file;
    this.content = options.content || "";
    this.initial = options.initial || {};
    this.resolve = options.resolve;
    this.submitted = false;
    this.directOnly = this.initial.directOnly === true;
  }

  onOpen() {
    this.contentEl.replaceChildren();
    this.contentEl.addClass("analysis-canvas-modal");

    const title = createEl("h2", "", "Live Note");
    const fileLabel = createEl("div", "analysis-live-note-file-label", this.file.path);

    const directLabel = createEl("label", "analysis-live-note-checkbox");
    const direct = createEl("input");
    direct.type = "checkbox";
    direct.checked = this.directOnly;
    direct.addEventListener("change", () => {
      this.directOnly = direct.checked;
    });
    directLabel.append(direct, createEl("span", "", "Direct content only"));

    const list = createEl("div", "analysis-live-note-heading-list");
    const headings = parseMarkdownHeadings(this.content);

    const addChoice = (label, sublabel, heading) => {
      const button = createEl("button", "analysis-live-note-heading-choice");
      button.type = "button";
      button.append(createEl("span", "analysis-live-note-heading-title", label));
      if (sublabel) button.append(createEl("span", "analysis-live-note-heading-subtitle", sublabel));
      button.addEventListener("click", () => {
        this.submitted = true;
        this.resolve({
          file: this.file,
          heading: heading ? headingRefFromHeading(heading) : null,
          directOnly: this.directOnly,
        });
        this.close();
      });
      list.append(button);
    };

    addChoice("No heading", "Show only content before the first Markdown heading.", null);

    if (headings.length) {
      headings.forEach((heading) => {
        const duplicate = headings.some((candidate) => (
          candidate !== heading && candidate.key === heading.key
        ));
        const prefix = `${"#".repeat(heading.level)} ${heading.displayText || "Untitled heading"}`;
        const duplicateText = duplicate ? ` · occurrence ${heading.occurrence}` : "";
        addChoice(prefix, `Line ${heading.line}${duplicateText}`, heading);
      });
    } else {
      const empty = createEl("div", "analysis-live-note-empty", "No headings found in this note.");
      list.append(empty);
    }

    const actions = createEl("div", "analysis-canvas-modal-actions");
    const cancel = createEl("button", "analysis-canvas-secondary-button", "Cancel");
    cancel.addEventListener("click", () => this.close());
    actions.append(cancel);

    this.contentEl.append(title, fileLabel, directLabel, list, actions);
  }

  onClose() {
    this.contentEl.replaceChildren();
    if (!this.submitted) this.resolve(null);
  }

  static ask(app, options) {
    return new Promise((resolve) => {
      new LiveNoteTargetModal(app, { ...options, resolve }).open();
    });
  }
}

module.exports = class AnalysisCanvasPlugin extends Plugin {
  async onload() {
    document.body.classList.add("analysis-canvas-plugin-loaded");
    this.registerView(VIEW_TYPE, (leaf) => new AnalysisCanvasView(leaf, this));
    this.openingAnalysisPath = "";

    this.addRibbonIcon("network", "New Analysis Canvas", () => {
      this.createNewBoard();
    });

    this.addCommand({
      id: "new-analysis-canvas",
      name: "Create new analysis canvas",
      callback: () => this.createNewBoard(),
    });

    this.addCommand({
      id: "open-active-analysis-canvas",
      name: "Open active note as analysis canvas",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const canOpen = file instanceof TFile && file.extension === "md";
        if (checking) return canOpen;
        if (canOpen) this.openOrImportFile(file);
        return canOpen;
      },
    });

    this.addCommand({
      id: "import-selection-to-analysis-canvas",
      name: "Create analysis canvas from selection",
      editorCheckCallback: (checking, editor, view) => {
        const selected = editor?.getSelection?.() || "";
        const canImport = Boolean(selected.trim() && view?.file);
        if (checking) return canImport;
        if (canImport) this.createBoardFromText(`Analysis - ${view.file.basename}`, selected, view.file);
        return canImport;
      },
    });

    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!(file instanceof TFile) || file.extension !== "md") return;
      menu.addItem((item) => {
        item
          .setTitle("Open as Analysis Canvas")
          .setIcon("network")
          .onClick(() => this.openOrImportFile(file));
      });
    }));

    this.registerEvent(this.app.workspace.on("file-open", (file) => {
      if (file instanceof TFile && file.extension === "md") {
        window.setTimeout(() => this.reopenAnalysisFileIfNeeded(file), 0);
      }
    }));
  }

  onunload() {
    document.body.classList.remove("analysis-canvas-plugin-loaded");
    this.app.workspace.detachLeavesOfType(VIEW_TYPE);
  }

  async createNewBoard() {
    const title = await PromptModal.ask(this.app, {
      title: "New Analysis Canvas",
      placeholder: "Analysis - Topic",
      value: "Analysis - Untitled",
      cta: "Create",
    });
    if (!title) return;

    const state = defaultCanvasState(title, "diverge");
    const file = await this.createBoardFile(title, state);
    await this.openAnalysisView(file);
  }

  async createBoardFromText(title, text, sourceFile) {
    const state = defaultCanvasState(title, "diverge");
    state.nodes = layoutNodesFromText(text, -220, -80, state.mode);
    if (sourceFile) state.importedFrom = sourceFile.path;
    const file = await this.createBoardFile(title, state);
    await this.openAnalysisView(file);
  }

  async openOrImportFile(file) {
    const content = await this.app.vault.read(file);
    const existing = parseAnalysisState(content, file.basename);
    if (existing) {
      await this.openAnalysisView(file);
      return;
    }

    const imported = importExcalidrawAsState(content, file.basename, file.path);
    if (!imported.nodes.length) {
      imported.nodes = layoutNodesFromText(content.replace(/^---[\s\S]*?---/, "").trim(), -220, -80, "diverge");
    }

    const copyTitle = `${file.basename} Canvas`;
    const copy = await this.createBoardFile(copyTitle, imported);
    new Notice(`Created ${copy.basename} from ${file.basename}.`);
    await this.openAnalysisView(copy);
  }

  async reopenAnalysisFileIfNeeded(file) {
    if (!(file instanceof TFile) || file.extension !== "md") return;
    if (this.openingAnalysisPath === file.path) return;

    const activeLeaf = this.app.workspace.activeLeaf;
    const activeView = activeLeaf?.view;
    if (!(activeView instanceof MarkdownView) || activeView.file?.path !== file.path) return;

    const cache = this.app.metadataCache.getFileCache(file);
    const frontmatterFlag = cache?.frontmatter?.["analysis-canvas"];
    let isAnalysis = frontmatterFlag === true || frontmatterFlag === "true";

    if (!isAnalysis) {
      const content = await this.app.vault.cachedRead(file);
      isAnalysis = hasAnalysisCanvasData(content);
    }

    if (!isAnalysis) return;
    if (!(activeLeaf?.view instanceof MarkdownView) || activeLeaf.view.file?.path !== file.path) return;
    await this.openAnalysisView(file, activeLeaf);
  }

  async createBoardFile(title, state) {
    const path = await this.uniqueMarkdownPath(title);
    const tempFile = { basename: path.replace(/\.md$/i, "").split("/").pop() };
    const content = buildMarkdownDocument(tempFile, "", state);
    return this.app.vault.create(path, content);
  }

  async uniqueMarkdownPath(title) {
    const base = sanitizeFileName(title);
    let path = normalizeVaultPath(`${base}.md`);
    let counter = 2;
    while (this.app.vault.getAbstractFileByPath(path)) {
      path = normalizeVaultPath(`${base} ${counter}.md`);
      counter += 1;
    }
    return path;
  }

  async openAnalysisView(file, leaf = null) {
    const targetLeaf = leaf || this.app.workspace.getLeaf(true);
    this.openingAnalysisPath = file.path;
    try {
      await targetLeaf.setViewState({
        type: VIEW_TYPE,
        state: { file: file.path },
        active: true,
      });
      this.app.workspace.revealLeaf(targetLeaf);
    } finally {
      window.setTimeout(() => {
        if (this.openingAnalysisPath === file.path) this.openingAnalysisPath = "";
      }, 0);
    }
  }

  linkForFile(file) {
    return `[[${file.path.replace(/\.md$/i, "")}]]`;
  }

  pickNote(onChoose) {
    new MarkdownNoteSuggestModal(this.app, onChoose).open();
  }

  async pickLiveNoteTarget(initial = {}) {
    const file = await new Promise((resolve) => {
      new MarkdownNoteSuggestModal(this.app, resolve).open();
    });
    if (!(file instanceof TFile)) return null;
    const content = await this.app.vault.cachedRead(file);
    return LiveNoteTargetModal.ask(this.app, {
      file,
      content,
      initial,
    });
  }
};

class ImageEmbedSuggest {
  constructor(app, editor, options = {}) {
    this.app = app;
    this.editor = editor;
    this.folder = options.folder || IMAGE_ATTACHMENT_FOLDER;
    this.onPick = typeof options.onPick === "function" ? options.onPick : null;
    this.popover = null;
    this.itemsEl = null;
    this.matches = [];
    this.activeIndex = 0;
    this.query = "";
  }

  isVisible() {
    return Boolean(this.popover);
  }

  detach() {
    this.close();
  }

  close() {
    if (!this.popover) return;
    this.popover.remove();
    this.popover = null;
    this.itemsEl = null;
    this.matches = [];
    this.activeIndex = 0;
    this.query = "";
  }

  handleInput() {
    const trigger = this.findTrigger();
    if (!trigger) {
      this.close();
      return;
    }
    this.query = trigger.query;
    this.refreshMatches();
    if (!this.matches.length) {
      this.close();
      return;
    }
    this.ensurePopover();
    this.renderMatches();
    this.positionPopover();
  }

  handleKeyDown(event) {
    if (!this.popover) return false;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      this.setActiveIndex(this.activeIndex + 1);
      return true;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      this.setActiveIndex(this.activeIndex - 1);
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      this.commit();
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      return true;
    }
    return false;
  }

  findTrigger() {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE) return null;
    if (!this.editor.contains(node)) return null;
    const text = (node.nodeValue || "").slice(0, range.startOffset);
    const match = text.match(/!\[\[([^\]\n]{0,200})$/);
    if (!match) return null;
    return { query: match[1], textNode: node, offset: range.startOffset };
  }

  refreshMatches() {
    const folderPrefix = `${normalizeVaultPath(this.folder)}/`.toLowerCase();
    const query = this.query.toLowerCase();
    const candidates = (this.app?.vault?.getFiles?.() || []).filter((file) => {
      if (!(file instanceof TFile)) return false;
      const path = (file.path || "").toLowerCase();
      if (!path.startsWith(folderPrefix)) return false;
      return IMAGE_EXTENSIONS.includes((file.extension || "").toLowerCase());
    });

    const scored = candidates
      .map((file) => {
        const name = (file.basename || "").toLowerCase();
        const path = (file.path || "").toLowerCase();
        let score = 0;
        if (!query) score = 1;
        else if (path.includes(query)) score = 100 - path.indexOf(query);
        else if (name.includes(query)) score = 90 - name.indexOf(query);
        return { file, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);

    this.matches = scored.map((entry) => entry.file);
    if (this.activeIndex >= this.matches.length) this.activeIndex = 0;
  }

  ensurePopover() {
    if (this.popover) return;
    const popover = createEl("div", "analysis-image-suggest");
    popover.setAttribute("role", "listbox");
    popover.addEventListener("pointerdown", (event) => event.preventDefault());
    this.itemsEl = createEl("div", "analysis-image-suggest-items");
    popover.append(this.itemsEl);
    document.body.append(popover);
    this.popover = popover;
  }

  renderMatches() {
    if (!this.itemsEl) return;
    this.itemsEl.replaceChildren();
    this.matches.forEach((file, index) => {
      const item = createEl("div", "analysis-image-suggest-item");
      if (index === this.activeIndex) item.addClass("is-active");
      const thumb = createEl("img", "analysis-image-suggest-thumb");
      thumb.alt = file.basename || "";
      try {
        thumb.src = this.app.vault.getResourcePath(file);
      } catch (error) {
        thumb.removeAttribute("src");
      }
      const text = createEl("div", "analysis-image-suggest-text");
      text.append(
        createEl("div", "analysis-image-suggest-title", file.basename || file.name || ""),
        createEl("div", "analysis-image-suggest-path", file.path || ""),
      );
      item.append(thumb, text);
      item.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.activeIndex = index;
        this.commit();
      });
      item.addEventListener("pointerenter", () => this.setActiveIndex(index));
      this.itemsEl.append(item);
    });
  }

  positionPopover() {
    if (!this.popover) return;
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount) return;
    const range = selection.getRangeAt(0).cloneRange();
    range.collapse(true);
    const rect = range.getClientRects()[0] || range.getBoundingClientRect?.() || null;
    const anchor = rect && rect.width !== undefined
      ? rect
      : this.editor.getBoundingClientRect();
    const top = (anchor?.bottom ?? 0) + 4;
    const left = anchor?.left ?? 0;
    this.popover.style.left = `${Math.round(Math.max(8, left))}px`;
    this.popover.style.top = `${Math.round(top)}px`;
  }

  setActiveIndex(index) {
    if (!this.matches.length) return;
    const next = (index + this.matches.length) % this.matches.length;
    this.activeIndex = next;
    this.renderMatches();
  }

  commit() {
    const file = this.matches[this.activeIndex];
    if (!file) {
      this.close();
      return;
    }
    if (this.onPick) this.onPick(file);
    this.close();
  }
}

class AnalysisCanvasView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.filePath = "";
    this.file = null;
    this.sourceContent = "";
    this.state = defaultCanvasState("Analysis Canvas");
    this.selectedNodeIds = new Set();
    this.selectedEdgeIds = new Set();
    this.selectedWordKeys = new Set();
    this.selectedNodeId = "";
    this.selectedEdgeId = "";
    this.connectFromEndpoint = null;
    this.nodeDataById = new Map();
    this.nodeElById = new Map();
    this.wordElByAnchorKey = new Map();
    this.wordElsByNodePart = new Map();
    this.imageElByAnchorKey = new Map();
    this.connectedTextColorCache = null;
    this.edgeBoundsCache = null;
    this.edgeDataById = new Map();
    this.edgeDomById = new Map();
    this.edgeIdsByNodeId = new Map();
    this.edgeMarkerIdPrefix = uid("analysis-arrow");
    this.highlightedEdgeIds = new Set();
    this.visualSelectedEdgeIds = new Set();
    this.edgeRenderFrame = 0;
    this.edgeUpdateFrame = 0;
    this.pendingEdgeNodeIds = new Set();
    this.pendingEdgeIds = new Set();
    this.saveTimer = null;
    this.historyTimer = null;
    this.historySnapshots = [];
    this.historyIndex = -1;
    this.isRestoringHistory = false;
    this.drag = null;
    this.selectionBoxEl = null;
    this.wordConsoleEl = null;
    this.wordConsolePoint = null;
    this.liveNoteEventsRegistered = false;
    this.globalCanvasEventsRegistered = false;
    this.escapeOverrideEventsRegistered = false;
    this.escapeOverrideDisposers = [];
    this.liveNoteRenderTokensByNodeId = new Map();
    this.liveNoteResolveCache = new Map();
    this.pendingLiveNoteRefreshPaths = new Set();
    this.activeImageSuggest = null;
    this.activeBodyEditor = null;
    this.lastCanvasPointerWorld = null;
    this.lastCanvasPointerClient = null;
    this.liveNoteRefreshTimer = null;
    this.escapeRestoreTimer = null;
    this.escapeRestorePending = false;
    this.edgeRefreshHandles = [];
    this.edgeRefreshToken = 0;
    this.searchBarEl = null;
    this.searchInputEl = null;
    this.searchQuery = "";
    this.searchResults = [];
    this.searchResultIndex = -1;
    this.scope?.register?.(["Mod"], "f", (event) => { event.preventDefault(); this.toggleSearchBar(true); return false; });
    this.scope?.register?.(["Mod"], "z", (event) => this.handleHistoryShortcut(event?.shiftKey ? 1 : -1, event));
    this.scope?.register?.(["Mod", "Shift"], "z", (event) => this.handleHistoryShortcut(1, event));
    this.scope?.register?.(["Mod"], "y", (event) => this.handleHistoryShortcut(1, event));
    this.scope?.register?.(null, "Escape", (event) => {
      if (this.handleEscapeShortcut(event)) return false;
      return undefined;
    });
  }

  getViewType() {
    return VIEW_TYPE;
  }

  getDisplayText() {
    return this.state?.title || this.file?.basename || "Analysis Canvas";
  }

  getIcon() {
    return "network";
  }

  async setState(state, result) {
    await super.setState(state, result);
    if (state?.file) {
      this.filePath = state.file;
      await this.loadFile();
      if (this.contentEl) this.render();
    }
  }

  getState() {
    return { file: this.filePath };
  }

  async onOpen() {
    await this.loadFile();
    this.render();
  }

  async onClose() {
    if (this.saveTimer) window.clearTimeout(this.saveTimer);
    if (this.historyTimer) window.clearTimeout(this.historyTimer);
    if (this.liveNoteRefreshTimer) window.clearTimeout(this.liveNoteRefreshTimer);
    this.pendingLiveNoteRefreshPaths.clear();
    this.liveNoteResolveCache.clear();
    if (this.escapeRestoreTimer && !this.escapeRestorePending) window.clearTimeout(this.escapeRestoreTimer);
    this.clearScheduledEdgeRender();
    this.clearScheduledEdgeUpdates();
    this.clearEdgeRefreshHandles();
    this.unregisterEscapeOverrideEvents();
    await this.saveNow();
  }

  async loadFile() {
    if (!this.filePath) return;
    const file = this.app.vault.getAbstractFileByPath(this.filePath);
    if (!(file instanceof TFile)) {
      new Notice(`Could not find ${this.filePath}.`);
      return;
    }

    this.file = file;
    this.sourceContent = await this.app.vault.read(file);
    this.state = parseAnalysisState(this.sourceContent, file.basename) || defaultCanvasState(file.basename);
    this.state.title = this.state.title || file.basename;
    this.resetHistory();
  }

  render() {
    const content = this.containerEl.children[1] || this.containerEl;
    content.replaceChildren();
    content.addClass("analysis-canvas-view");

    this.rootEl = createEl("div", "analysis-canvas-root");
    this.toolbarEl = createEl("div", "analysis-canvas-toolbar");
    this.bodyEl = createEl("div", "analysis-canvas-body");
    this.canvasWrapEl = createEl("div", "analysis-canvas-wrap");
    this.planeEl = createEl("div", "analysis-canvas-plane");
    this.edgeSvgEl = createSvgEl("svg", "analysis-canvas-edges");
    this.nodeLayerEl = createEl("div", "analysis-canvas-node-layer");
    this.edgeHandleLayerEl = createEl("div", "analysis-edge-handle-layer");
    this.selectionBoxEl = createEl("div", "analysis-selection-box");
    this.inspectorEl = createEl("div", "analysis-canvas-inspector");
    this.wordConsoleEl = createEl("div", "analysis-word-console");
    this.wordConsoleEl.addEventListener("pointerdown", (event) => event.stopPropagation());

    this.canvasWrapEl.tabIndex = 0;
    this.edgeSvgEl.setAttribute("width", "20000");
    this.edgeSvgEl.setAttribute("height", "20000");
    this.edgeSvgEl.setAttribute("viewBox", "-10000 -10000 20000 20000");

    this.planeEl.append(this.nodeLayerEl, this.edgeSvgEl, this.edgeHandleLayerEl);
    this.canvasWrapEl.append(this.planeEl, this.selectionBoxEl, this.inspectorEl, this.wordConsoleEl);
    this.bodyEl.append(this.canvasWrapEl);
    this.searchBarEl = createEl("div", "analysis-canvas-search-bar");
    this.searchBarEl.style.display = "none";
    this.rootEl.append(this.toolbarEl, this.searchBarEl, this.bodyEl);
    content.append(this.rootEl);

    this.applyCanvasSettings();
    this.renderToolbar();
    this.renderNodes();
    this.applyViewport();
    this.renderEdges();
    this.renderInspector();
    this.renderWordConsole();
    this.refreshEdgesAfterLayout();
    this.registerCanvasEvents();
    this.registerEscapeOverrideEvents();
    this.registerLiveNoteEvents();
  }

  currentCanvasSettings() {
    this.state.settings = normalizeCanvasSettings(this.state?.settings);
    return this.state.settings;
  }

  applyCanvasSettings() {
    if (!this.canvasWrapEl) return;
    const settings = this.currentCanvasSettings();
    this.canvasWrapEl.style.setProperty("--analysis-connector-opacity", String(settings.connectorOpacity));
    this.canvasWrapEl.classList.toggle("is-grid-hidden", settings.showGrid === false);
    this.canvasWrapEl.classList.toggle("is-smooth-movement-mode", settings.smoothMovementMode === true);
  }

  registerCanvasEvents() {
    this.registerDomEvent(this.canvasWrapEl, "pointerdown", (event) => this.onCanvasPointerDown(event));
    this.registerDomEvent(this.canvasWrapEl, "pointermove", (event) => this.recordCanvasPointer(event));
    this.registerDomEvent(this.canvasWrapEl, "auxclick", (event) => {
      if (event.button === 1) event.preventDefault();
    });
    this.registerDomEvent(this.canvasWrapEl, "keydown", (event) => this.onCanvasKeyDown(event));
    this.registerDomEvent(this.canvasWrapEl, "wheel", (event) => this.onWheel(event), { passive: false });
    this.registerDomEvent(this.canvasWrapEl, "copy", (event) => this.onCopy(event));
    this.registerDomEvent(this.canvasWrapEl, "cut", (event) => this.onCut(event));
    this.registerDomEvent(this.canvasWrapEl, "paste", (event) => this.onPaste(event));

    if (this.globalCanvasEventsRegistered) return;
    this.globalCanvasEventsRegistered = true;
    this.registerDomEvent(window, "keydown", (event) => this.onCanvasKeyDown(event), { capture: true });
    this.registerDomEvent(window, "keyup", (event) => this.onCanvasKeyUp(event), { capture: true });
    this.registerDomEvent(window, "copy", (event) => this.onCopy(event), { capture: true });
    this.registerDomEvent(window, "cut", (event) => this.onCut(event), { capture: true });
    this.registerDomEvent(window, "paste", (event) => this.onPaste(event), { capture: true });
    this.registerDomEvent(window, "pointermove", (event) => this.onPointerMove(event));
    this.registerDomEvent(window, "pointerup", (event) => this.onPointerUp(event));
  }

  registerEscapeOverrideEvents() {
    if (this.escapeOverrideEventsRegistered) return;
    this.escapeOverrideEventsRegistered = true;

    const options = { capture: true, passive: false };
    const handler = (event) => this.onGlobalEscapeEvent(event);
    const targets = [window, document, document.documentElement, document.body].filter(Boolean);
    targets.forEach((target) => {
      ["keydown", "keyup", "keypress"].forEach((type) => {
        target.addEventListener(type, handler, options);
        this.escapeOverrideDisposers.push(() => target.removeEventListener(type, handler, options));
      });
    });
  }

  unregisterEscapeOverrideEvents() {
    this.escapeOverrideDisposers.forEach((dispose) => {
      try {
        dispose();
      } catch (error) {
        // Escape override cleanup is best effort while panes are closing.
      }
    });
    this.escapeOverrideDisposers = [];
    this.escapeOverrideEventsRegistered = false;
  }

  registerLiveNoteEvents() {
    if (this.liveNoteEventsRegistered) return;
    this.liveNoteEventsRegistered = true;

    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (file instanceof TFile && file.extension === "md") this.scheduleLiveNoteRefresh(file.path);
    }));
    this.registerEvent(this.app.metadataCache.on("changed", (file) => {
      if (file instanceof TFile && file.extension === "md") this.scheduleLiveNoteRefresh(file.path);
    }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (file instanceof TFile && file.extension === "md") this.scheduleLiveNoteRefresh(file.path);
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (!(file instanceof TFile) || file.extension !== "md") return;
      this.handleCurrentFileRename(file, oldPath);
      this.renameLiveNoteSource(oldPath, file.path);
    }));
  }

  handleCurrentFileRename(file, oldPath) {
    if (!(file instanceof TFile)) return false;
    const oldNormalized = normalizeVaultPath(oldPath || "");
    const nextNormalized = normalizeVaultPath(file.path || "");
    const currentPath = normalizeVaultPath(this.filePath || this.file?.path || "");
    const currentFilePath = normalizeVaultPath(this.file?.path || "");
    const isCurrent = Boolean(
      oldNormalized && oldNormalized === currentPath
      || nextNormalized && nextNormalized === currentPath
      || nextNormalized && nextNormalized === currentFilePath
      || this.file === file,
    );
    if (!isCurrent) return false;

    this.file = file;
    this.filePath = file.path;
    const nextTitle = file.basename || this.state.title || "Analysis Canvas";
    if (this.state.title !== nextTitle) {
      this.state.title = nextTitle;
      this.state.updated = nowIso();
      this.requestSave({ history: false });
    }
    this.renderToolbar();
    return true;
  }

  liveNoteNodes(path = "") {
    const nodes = [];
    BOARD_MODES.forEach((mode) => {
      const panel = this.state?.panels?.[mode];
      (panel?.nodes || []).forEach((node) => {
        if (!node.liveNote) return;
        if (path && normalizeLiveNote(node.liveNote)?.filePath !== path) return;
        nodes.push({ mode, node });
      });
    });
    return nodes;
  }

  scheduleLiveNoteRefresh(path = "") {
    const safePath = normalizeVaultPath(path || "");
    if (!this.liveNoteNodes(safePath).length) return;
    this.pendingLiveNoteRefreshPaths.add(safePath);
    if (this.liveNoteRefreshTimer) window.clearTimeout(this.liveNoteRefreshTimer);
    this.liveNoteRefreshTimer = window.setTimeout(() => {
      this.liveNoteRefreshTimer = null;
      this.flushPendingLiveNoteRefreshes();
    }, 60);
  }

  flushPendingLiveNoteRefreshes() {
    const paths = Array.from(this.pendingLiveNoteRefreshPaths || []);
    this.pendingLiveNoteRefreshPaths.clear();
    if (!paths.length) return;
    this.liveNoteResolveCache = new Map();
    paths.forEach((path) => this.refreshLiveNotesForPath(path));
  }

  refreshLiveNotesForPath(path = "") {
    const targets = this.liveNoteNodes(normalizeVaultPath(path || ""))
      .filter(({ mode }) => mode === this.state.mode);
    if (!targets.length) return;
    targets.forEach(({ node }) => this.refreshLiveNoteNode(node));
    this.renderInspector();
  }

  refreshLiveNoteNode(node) {
    if (!node?.id || !node.liveNote) return false;
    const card = this.nodeElById.get(node.id);
    const container = card?.querySelector?.(".analysis-live-note-content");
    if (!container) return false;
    this.renderLiveNoteContent(node, container);
    return true;
  }

  renameLiveNoteSource(oldPath, nextPath) {
    const oldNormalized = normalizeVaultPath(oldPath || "");
    const nextNormalized = normalizeVaultPath(nextPath || "");
    let changed = false;

    this.liveNoteNodes(oldNormalized).forEach(({ node }) => {
      const liveNote = normalizeLiveNote(node.liveNote);
      if (!liveNote) return;
      liveNote.filePath = nextNormalized;
      node.liveNote = liveNote;
      node.link = `[[${nextNormalized.replace(/\.md$/i, "")}]]`;
      if (!liveNote.heading) node.title = cleanTitle(liveNoteTitle(nextNormalized));
      node.updated = nowIso();
      changed = true;
    });

    if (!changed) return;
    this.renderNodes();
    this.renderEdges();
    this.renderInspector();
    this.requestSave();
  }

  renderToolbar() {
    this.toolbarEl.replaceChildren();

    const title = createEl("div", "analysis-canvas-title");
    title.textContent = this.state.title || this.file?.basename || "Analysis Canvas";

    const modeGroup = createEl("div", "analysis-canvas-segment");
    const diverge = createEl("button", this.state.mode === "diverge" ? "is-active" : "", "Diverge");
    const converge = createEl("button", this.state.mode === "converge" ? "is-active" : "", "Converge");
    diverge.addEventListener("click", () => this.setMode("diverge"));
    converge.addEventListener("click", () => this.setMode("converge"));
    modeGroup.append(diverge, converge);

    const liveNote = createEl("button", "analysis-canvas-live-note-button", "Live Note");
    liveNote.type = "button";
    liveNote.title = "Add a live-updating Markdown note block";
    liveNote.addEventListener("click", () => this.openLiveNotePicker());

    const defaults = createEl("button", "analysis-canvas-settings-button");
    defaults.type = "button";
    defaults.title = "Defaults";
    defaults.setAttribute("aria-label", "Defaults");
    if (typeof setIcon === "function") setIcon(defaults, "settings");
    else defaults.textContent = "Defaults";
    defaults.addEventListener("click", () => this.openDefaultsPopup());

    const fileActions = createEl("div", "analysis-canvas-file-actions");
    const renameFile = createEl("button", "analysis-canvas-rename-file-button", "Rename");
    renameFile.type = "button";
    renameFile.title = "Rename this analysis canvas file";
    renameFile.addEventListener("click", () => {
      this.renameCurrentFile();
    });

    const deleteFile = createEl("button", "analysis-canvas-delete-file-button", "Delete File");
    deleteFile.type = "button";
    deleteFile.title = "Move this analysis canvas file to the system trash";
    deleteFile.addEventListener("click", () => {
      this.deleteCurrentFile();
    });

    const searchBtn = createEl("button", "analysis-canvas-search-button");
    searchBtn.type = "button";
    searchBtn.title = "Search cards (Ctrl+F)";
    searchBtn.setAttribute("aria-label", "Search");
    if (typeof setIcon === "function") setIcon(searchBtn, "search");
    else searchBtn.textContent = "Search";
    searchBtn.addEventListener("click", () => this.toggleSearchBar());

    fileActions.append(defaults, searchBtn, renameFile, deleteFile);
    this.toolbarEl.append(title, modeGroup, liveNote, fileActions);
  }

  openDefaultsPopup() {
    new AnalysisDefaultsModal(this.app, this).open();
  }

  renderConnectableText(container, node, part, text, options = {}) {
    if (options.append !== true) container.replaceChildren();
    const wordIndexBase = Number.isFinite(Number(options.wordIndexBase)) ? Number(options.wordIndexBase) : 0;
    const tokens = (text || "").split(/(\s+)/);
    let wordIndex = 0;
    const items = tokens
      .filter((token) => token)
      .map((token) => {
        if (/^\s+$/.test(token)) {
          return { type: "space", text: token };
        }

        const index = wordIndex;
        wordIndex += 1;
        return {
          type: "word",
          text: token,
          wordIndex: wordIndexBase + index,
          format: node.wordFormats?.[wordLocalKey(part, wordIndexBase + index)] || {},
        };
      });
    let underlineRun = null;
    let linkRun = null;
    let linkRunParent = null;

    const resetLinkRun = () => {
      linkRun = null;
      linkRunParent = null;
    };

    const wordIsUnderlined = (item) => item?.type === "word" && item.format?.underline === true;

    const runParentForWord = (format) => {
      if (format?.underline !== true) {
        underlineRun = null;
        resetLinkRun();
        return container;
      }

      if (!underlineRun) {
        underlineRun = createEl("span", "analysis-card-word-underline-run");
        container.append(underlineRun);
        resetLinkRun();
      }
      return underlineRun;
    };

    const appendWord = (parent, word, link) => {
      if (!link) {
        resetLinkRun();
        parent.append(word);
        return;
      }

      if (!linkRun || linkRunParent !== parent || linkRun.dataset.link !== link) {
        linkRun = createEl("span", "analysis-card-word-link-run");
        linkRun.dataset.link = link;
        parent.append(linkRun);
        linkRunParent = parent;
      }
      linkRun.append(word);
    };

    items.forEach((item, index) => {
      if (item.type === "space") {
        const previous = items[index - 1];
        const next = items[index + 1];
        const previousLink = previous?.type === "word" ? previous.format?.link : "";
        const nextLink = next?.type === "word" ? next.format?.link : "";
        const joinsWords = !/[\r\n]/.test(item.text);
        const parent = wordIsUnderlined(previous) && wordIsUnderlined(next) && joinsWords
          ? runParentForWord({ underline: true })
          : container;

        if (parent === container && parent !== underlineRun) underlineRun = null;

        if (previousLink && previousLink === nextLink && linkRun?.dataset.link === previousLink && linkRunParent === parent && joinsWords) {
          linkRun.append(document.createTextNode(item.text));
        } else {
          resetLinkRun();
          parent.append(document.createTextNode(item.text));
        }
        return;
      }

      const endpoint = textEndpoint(node.id, part, item.wordIndex, item.text);
      const word = createEl("span", "analysis-card-word", item.text);
      const format = item.format;
      const displayFormat = { ...format };
      if (!displayFormat.color) {
        const connectedColor = this.connectedBlockColorForTextEndpoint(endpoint);
        if (connectedColor) displayFormat.color = connectedColor;
      }
      word.dataset.anchorKey = endpointKey(endpoint);
      word.dataset.nodeId = node.id;
      word.dataset.part = part;
      word.dataset.wordIndex = String(item.wordIndex);
      this.wordElByAnchorKey.set(word.dataset.anchorKey, word);
      const partKey = `${node.id}:${part}`;
      if (!this.wordElsByNodePart.has(partKey)) this.wordElsByNodePart.set(partKey, []);
      this.wordElsByNodePart.get(partKey).push(word);
      word.title = format.link
        ? `Click to open. Alt-click to format. Ctrl-click or drag to select. Shift-click or drag to connect. Linked: ${format.link}`
        : "Alt-click to format. Ctrl-click or drag to select. Shift-click or drag to connect this word";
      this.applyWordElementFormat(word, displayFormat);
      if (this.selectedWordKeys?.has(wordSelectionKey(node.id, part, item.wordIndex))) {
        word.addClass("is-word-selected");
      }
      if (this.drag?.type === "word-connect" && (
        endpointCoversTextEndpoint(this.drag.source, endpoint)
        || endpointCoversTextEndpoint(this.drag.target, endpoint)
      )) {
        word.addClass("is-word-selected");
      }
      if (endpointCoversTextEndpoint(this.connectFromEndpoint, endpoint)) {
        word.addClass("is-connecting-from");
      }
      word.addEventListener("pointerdown", (event) => this.onTextEndpointPointerDown(event, endpoint));
      appendWord(runParentForWord(format), word, format.link || "");
    });
  }

  applyNodeTextStyle(card, node) {
    const style = normalizeNodeTextStyle(node?.textStyle);
    const fontFamily = blockFontFamilyValue(style.fontFamily);
    if (fontFamily) card.style.setProperty("--analysis-block-font-family", fontFamily);
    if (style.fontSize) {
      const bodySize = normalizeFontSize(style.fontSize);
      card.style.setProperty("--analysis-block-font-size", `${bodySize}px`);
      card.style.setProperty("--analysis-block-title-size", `${Math.max(bodySize, Math.round(bodySize * 1.15))}px`);
    }
    TEXT_STYLE_FLAGS.forEach((flag) => {
      if (style[flag] === true) card.addClass(`has-block-${flag}`);
    });
  }

  renderNodes() {
    this.nodeLayerEl.replaceChildren();
    this.nodeElById.clear();
    this.wordElByAnchorKey.clear();
    this.wordElsByNodePart.clear();
    this.imageElByAnchorKey.clear();
    this.liveNoteResolveCache = new Map();
    this.nodeDataById = new Map((this.state.nodes || []).map((node) => [node.id, node]));
    const fragment = document.createDocumentFragment();
    this.connectedTextColorCache = this.buildConnectedTextColorCache();

    try {
      this.state.nodes.forEach((node) => {
      const card = createEl("div", `analysis-card analysis-card-${node.color || "slate"}`);
      card.dataset.nodeId = node.id;
      card.tabIndex = 0;
      card.style.left = `${node.x}px`;
      card.style.top = `${node.y}px`;
      card.style.width = `${node.width}px`;
      card.style.height = `${node.height}px`;
      this.applyNodeTextStyle(card, node);
      if (this.isNodeSelected(node.id)) card.addClass("is-selected");
      if (endpointsEqual(this.connectFromEndpoint, cardEndpoint(node.id))) {
        card.addClass("is-connecting-from");
      }
      const isImageNode = node.type === "image";
      const titleVisible = Boolean(node.title) && node.hideTitle !== true && !(isImageNode && node.displayMode === "raw");
      if (!titleVisible) card.addClass("has-no-title");
      if (node.hideTitle === true) card.addClass("has-hidden-title");
      if (node.frameVisible === false) card.addClass("is-frame-hidden");
      if (node.completed === true) card.addClass("is-completed");
      if (node.link) card.addClass("has-note-link");
      if (node.liveNote) card.addClass("analysis-card-live-note");
      if (isImageNode) {
        card.addClass("analysis-card-image");
        if (node.displayMode === "raw") card.addClass("is-raw-image");
      }

      const header = createEl("div", "analysis-card-header");
      if (titleVisible) {
        const title = createEl("div", "analysis-card-title");
        const displayTitle = node.liveNote
          ? liveNoteTitle(node.liveNote.filePath, node.liveNote.heading)
          : displayMarkdownInlineText(node.title) || node.title;
        this.renderConnectableText(title, node, "title", displayTitle);
        header.append(title);
      }

      const body = createEl("div", "analysis-card-body");
      if (node.liveNote) {
        body.addClass("analysis-live-note-body");
        const liveContent = createEl("div", "analysis-live-note-content");
        body.append(liveContent);
        this.renderLiveNoteContent(node, liveContent);
      } else if (isImageNode) {
        body.addClass("analysis-image-body");
        this.renderImageNodeBody(body, node);
      } else {
        this.renderRichBody(body, node);
      }

      let openNote = null;
      if (node.link) {
        openNote = createEl("button", "analysis-card-open-note");
        openNote.type = "button";
        openNote.title = `Open ${wikilinkLabel(node.link) || node.link}`;
        openNote.setAttribute("aria-label", openNote.title);
        if (typeof setIcon === "function") setIcon(openNote, "arrow-up-right");
        else openNote.textContent = "↗";
        openNote.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          this.openNodeLink(node);
        });
      }

      const resizeHandles = RESIZE_HANDLES.map((handle) => {
        const resize = createEl("div", `analysis-card-resize analysis-card-resize-${handle}`);
        resize.title = "Resize";
        resize.dataset.handle = handle;
        resize.addEventListener("pointerdown", (event) => this.onResizePointerDown(event, node, handle));
        return resize;
      });

      if (openNote) card.append(openNote);
      if (titleVisible) card.append(header);
      card.append(body, ...resizeHandles);
      card.addEventListener("pointerdown", (event) => this.onNodePointerDown(event, node));
      fragment.append(card);
      this.nodeElById.set(node.id, card);
      });
    } finally {
      this.connectedTextColorCache = null;
    }

    this.nodeLayerEl.append(fragment);
  }

  renderImageNodeBody(container, node) {
    container.replaceChildren();
    const safePath = normalizeVaultPath(node.imagePath || "");
    if (!safePath) {
      container.append(createEl("div", "analysis-image-missing", "No image source. Use the inspector to replace."));
      return;
    }

    const file = this.app.vault.getAbstractFileByPath(safePath);
    if (!(file instanceof TFile)) {
      container.append(createEl("div", "analysis-image-missing", `Missing image: ${safePath}`));
      return;
    }

    const img = createEl("img", "analysis-image-content");
    img.alt = node.title || file.basename || "image";
    img.draggable = false;
    img.src = this.app.vault.getResourcePath(file);
    img.addEventListener("load", () => {
      const naturalWidth = img.naturalWidth || 0;
      const naturalHeight = img.naturalHeight || 0;
      let changed = false;
      if (naturalWidth && node.imageWidth !== naturalWidth) {
        node.imageWidth = naturalWidth;
        changed = true;
      }
      if (naturalHeight && node.imageHeight !== naturalHeight) {
        node.imageHeight = naturalHeight;
        changed = true;
      }
      if (changed) this.requestSave({ history: false });
      this.scheduleImageNodeAutoSize(node);
    });
    container.append(img);
  }

  renderRichBody(container, node) {
    container.replaceChildren();
    const text = node.body || "";
    if (!text) {
      this.renderConnectableText(container, node, "body", "");
      return;
    }
    const sections = parseFencedCodeSections(text);
    const hasCodeFence = sections.some((section) => section.type === "code");
    INLINE_EMBED_REGEX.lastIndex = 0;
    const hasEmbed = INLINE_EMBED_REGEX.test(text);
    INLINE_EMBED_REGEX.lastIndex = 0;
    const hasLineAlignment = Object.keys(normalizeLineAlignments(node.lineAlignments)).length > 0;
    if (!hasEmbed && !hasLineAlignment && !hasCodeFence) {
      this.renderConnectableText(container, node, "body", text);
      return;
    }
    const occurrences = {};
    let wordIndexBase = 0;
    sections.forEach((section) => {
      if (section.type === "code") {
        this.renderCodeBlock(container, section);
        wordIndexBase += wordTokens(section.raw || "").length;
        return;
      }

      this.renderRichTextLines(container, node, section.value, section.startLine || 0, wordIndexBase, occurrences);
      wordIndexBase += wordTokens(section.value || "").length;
    });
  }

  renderRichTextLines(container, node, text, lineOffset = 0, wordIndexBase = 0, occurrences = {}) {
    let currentWordIndex = wordIndexBase;
    const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
    lines.forEach((line, lineIndex) => {
      const lineEl = createEl("div", "analysis-card-body-line");
      if (node.lineAlignments?.[String(lineOffset + lineIndex)] === "center") lineEl.addClass("is-centered");
      const segments = parseInlineSegments(line);
      if (!segments.length) lineEl.append(document.createElement("br"));
      segments.forEach((segment) => {
        if (segment.type === "text") {
          this.renderConnectableText(lineEl, node, "body", segment.value, {
            append: true,
            wordIndexBase: currentWordIndex,
          });
          currentWordIndex += wordTokens(segment.value).length;
          return;
        }
        const wrap = createEl("span", "analysis-inline-image-wrap");
        const occurrence = (occurrences[segment.path] || 0) + 1;
        const key = inlineImageKey(segment.path, occurrence);
        occurrences[segment.path] = occurrence;
        if (node.inlineImageAlignments?.[key] === "center") wrap.addClass("is-centered");
        const endpoint = inlineImageEndpoint(node.id, segment.path, occurrence);
        const img = this.buildInlineImage(segment.path, segment.width, node.inlineImageLinks?.[key] || "", endpoint);
        if (img) wrap.append(img);
        else wrap.append(createEl("span", "analysis-inline-image-missing", `[image missing: ${segment.path}]`));
        lineEl.append(wrap);
        currentWordIndex += wordTokens(segment.raw || "").length;
      });
      container.append(lineEl);
    });
  }

  renderCodeBlock(container, section) {
    const language = normalizeCodeLanguage(section.language || "");
    const pre = createEl("pre", language ? `analysis-code-block language-${language}` : "analysis-code-block");
    const code = createEl("code", language ? `language-${language}` : "");
    if (language) pre.dataset.language = language;
    code.textContent = section.code || "";
    code.spellcheck = false;
    pre.append(code);
    container.append(pre);
    highlightCodeElement(code);
  }

  buildInlineImage(path, width = 0, link = "", endpoint = null) {
    const safePath = normalizeVaultPath(path || "");
    if (!safePath) return null;
    const file = this.app.vault.getAbstractFileByPath(safePath);
    if (!(file instanceof TFile)) return null;

    const img = createEl("img", "analysis-inline-image");
    img.alt = file.basename || "image";
    img.draggable = false;
    img.dataset.embedPath = safePath;
    img.src = this.app.vault.getResourcePath(file);
    const normalizedEndpoint = normalizeEndpoint(endpoint);
    if (normalizedEndpoint?.type === "image") {
      img.dataset.anchorKey = endpointKey(normalizedEndpoint);
      img.dataset.nodeId = normalizedEndpoint.nodeId;
      img.dataset.embedKey = normalizedEndpoint.imageKey;
      img.dataset.embedOccurrence = String(normalizedEndpoint.occurrence);
      this.imageElByAnchorKey.set(img.dataset.anchorKey, img);
      img.title = "Shift-click to connect this image";
      if (endpointsEqual(this.connectFromEndpoint, normalizedEndpoint)) {
        img.addClass("is-connecting-from");
      }
      img.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || !isConnectionClick(event)) return;
        event.preventDefault();
        event.stopPropagation();
        this.handleConnectEndpoint(normalizedEndpoint);
      });
    }
    if (link) {
      img.dataset.link = link;
      img.title = `Linked: ${wikilinkLabel(link) || link}`;
      img.addClass("has-note-link");
      img.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.openWikilink(link);
      });
    }
    if (Number.isFinite(width) && width > 0) {
      const clampedWidth = clamp(Math.round(width), INLINE_IMAGE_MIN_WIDTH, INLINE_IMAGE_MAX_WIDTH);
      img.dataset.embedWidth = String(clampedWidth);
      img.style.width = `${clampedWidth}px`;
    }
    return img;
  }

  liveNoteContentCacheKey(liveNote) {
    const normalized = normalizeLiveNote(liveNote);
    if (!normalized) return "";
    return JSON.stringify({
      filePath: normalized.filePath,
      heading: normalized.heading || null,
      directOnly: normalized.directOnly === true,
    });
  }

  nextLiveNoteRenderToken(nodeId) {
    const next = (this.liveNoteRenderTokensByNodeId.get(nodeId) || 0) + 1;
    this.liveNoteRenderTokensByNodeId.set(nodeId, next);
    return next;
  }

  isCurrentLiveNoteRender(nodeId, token) {
    return this.liveNoteRenderTokensByNodeId.get(nodeId) === token;
  }

  async renderLiveNoteContent(node, container) {
    const nodeId = node?.id || "";
    const token = this.nextLiveNoteRenderToken(nodeId);
    this.clearRenderedWordsForNodePart(node.id, "body");
    container.replaceChildren(createEl("div", "analysis-live-note-loading", "Loading live note..."));

    const result = await this.resolveLiveNoteContent(node);
    if (!this.isCurrentLiveNoteRender(nodeId, token)) return;
    if (!container.isConnected || !this.nodeElById.get(node.id)) return;

    this.clearRenderedWordsForNodePart(node.id, "body");
    container.replaceChildren();

    if (result.status !== "ok") {
      const status = createEl("div", `analysis-live-note-status analysis-live-note-status-${result.status}`);
      status.textContent = result.message;
      container.append(status);
      this.scheduleLiveNoteAutoSize(node);
      this.scheduleUpdateEdgesForNodeIds([node.id]);
      return;
    }

    try {
      const renderTarget = document.createElement("div");
      await MarkdownRenderer.render(this.app, result.markdown, renderTarget, result.sourcePath, this);
      if (!this.isCurrentLiveNoteRender(nodeId, token)) return;
      if (!container.isConnected || !this.nodeElById.get(node.id)) return;
      container.replaceChildren(...Array.from(renderTarget.childNodes));
      this.makeLiveNoteWordsConnectable(node, container);
      this.attachLiveNoteLinkHandlers(container, result.sourcePath);
    } catch (error) {
      if (!this.isCurrentLiveNoteRender(nodeId, token)) return;
      this.clearRenderedWordsForNodePart(node.id, "body");
      container.replaceChildren(createEl("div", "analysis-live-note-status analysis-live-note-status-error", "Could not render this Markdown content."));
      console.error("Analysis Canvas live note render failed", error);
    }

    container.querySelectorAll("img").forEach((image) => {
      image.addEventListener("load", () => this.scheduleLiveNoteAutoSize(node), { once: true });
    });
    this.scheduleLiveNoteAutoSize(node);
    this.scheduleUpdateEdgesForNodeIds([node.id]);
  }

  clearRenderedWordsForNodePart(nodeId, part = "body") {
    const partKey = `${nodeId}:${part === "title" ? "title" : "body"}`;
    (this.wordElsByNodePart.get(partKey) || []).forEach((word) => {
      const key = word?.dataset?.anchorKey;
      if (key) this.wordElByAnchorKey.delete(key);
    });
    this.wordElsByNodePart.delete(partKey);
  }

  makeLiveNoteWordsConnectable(node, container) {
    if (!node?.id || !container) return;

    const skipElement = (element) => {
      if (!(element instanceof Element)) return false;
      const tag = element.tagName?.toUpperCase?.() || "";
      if (["SCRIPT", "STYLE", "TEXTAREA", "INPUT", "BUTTON", "SELECT", "OPTION", "PRE", "CODE"].includes(tag)) return true;
      return Boolean(element.closest?.(
        ".analysis-card-word, .analysis-inline-image-controls, .math, .math-block, .mermaid",
      ));
    };

    const textNodes = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode: (textNode) => {
        const parent = textNode.parentElement;
        if (!parent || skipElement(parent)) return NodeFilter.FILTER_REJECT;
        return /\S/.test(textNode.nodeValue || "") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });

    let textNode = walker.nextNode();
    while (textNode) {
      textNodes.push(textNode);
      textNode = walker.nextNode();
    }

    const previousColorCache = this.connectedTextColorCache;
    this.connectedTextColorCache = this.buildConnectedTextColorCache();

    try {
      let wordIndex = 0;
      const part = "body";
      const partKey = `${node.id}:${part}`;
      if (!this.wordElsByNodePart.has(partKey)) this.wordElsByNodePart.set(partKey, []);

      textNodes.forEach((sourceTextNode) => {
        const tokens = String(sourceTextNode.nodeValue || "").split(/(\s+)/).filter((token) => token);
        if (!tokens.length) return;

        const fragment = document.createDocumentFragment();
        tokens.forEach((token) => {
          if (/^\s+$/.test(token)) {
            fragment.append(document.createTextNode(token));
            return;
          }

          const endpoint = textEndpoint(node.id, part, wordIndex, token);
          const word = createEl("span", "analysis-card-word analysis-live-note-word", token);
          const displayFormat = {};
          const connectedColor = this.connectedBlockColorForTextEndpoint(endpoint);
          if (connectedColor) displayFormat.color = connectedColor;

          word.dataset.anchorKey = endpointKey(endpoint);
          word.dataset.nodeId = node.id;
          word.dataset.part = part;
          word.dataset.wordIndex = String(wordIndex);
          word.dataset.liveNoteWord = "true";
          word.title = "Shift-click or drag to connect this live note word";

          this.applyWordElementFormat(word, displayFormat);
          if (this.selectedWordKeys?.has(wordSelectionKey(node.id, part, wordIndex))) {
            word.addClass("is-word-selected");
          }
          if (this.drag?.type === "word-connect" && (
            endpointCoversTextEndpoint(this.drag.source, endpoint)
            || endpointCoversTextEndpoint(this.drag.target, endpoint)
          )) {
            word.addClass("is-word-selected");
          }
          if (endpointCoversTextEndpoint(this.connectFromEndpoint, endpoint)) {
            word.addClass("is-connecting-from");
          }

          this.wordElByAnchorKey.set(word.dataset.anchorKey, word);
          this.wordElsByNodePart.get(partKey).push(word);
          word.addEventListener("pointerdown", (event) => this.onTextEndpointPointerDown(event, endpoint));
          fragment.append(word);
          wordIndex += 1;
        });

        sourceTextNode.replaceWith(fragment);
      });
    } finally {
      this.connectedTextColorCache = previousColorCache;
    }
  }

  attachLiveNoteLinkHandlers(container, sourcePath = "") {
    if (!container) return;
    const findLink = (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return null;
      return target.closest?.("a.internal-link, a.external-link, a[href]");
    };

    container.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      if (!findLink(event)) return;
      event.stopPropagation();
    });

    container.addEventListener("click", (event) => {
      if (event.button !== 0) return;
      const link = findLink(event);
      if (!link) return;
      event.preventDefault();
      event.stopPropagation();
      this.openRenderedMarkdownLink(link, sourcePath);
    });
  }

  async openRenderedMarkdownLink(link, sourcePath = "") {
    const href = link.getAttribute("href") || "";
    const isExternal = link.classList?.contains("external-link") || /^(?:https?:|mailto:)/i.test(href);
    if (isExternal) {
      window.open(href, "_blank", "noopener");
      return;
    }

    const target = link.getAttribute("data-href")
      || link.getAttribute("aria-label")
      || href
      || link.textContent
      || "";
    if (!target.trim()) return;

    try {
      if (typeof this.app.workspace.openLinkText === "function") {
        await this.app.workspace.openLinkText(target, sourcePath || this.filePath, false);
        return;
      }
      await this.openWikilink(target);
    } catch (error) {
      console.error("Analysis Canvas could not open live note link", error);
      new Notice(`Could not open ${target}.`);
    }
  }

  async resolveLiveNoteContent(node) {
    const liveNote = normalizeLiveNote(node.liveNote);
    if (!liveNote) {
      return {
        status: "missing-source",
        message: "Live note source is missing.",
        markdown: "",
        sourcePath: this.filePath,
      };
    }

    const cacheKey = this.liveNoteContentCacheKey(liveNote);
    if (cacheKey && this.liveNoteResolveCache?.has(cacheKey)) {
      return this.liveNoteResolveCache.get(cacheKey);
    }

    const finish = (result) => {
      if (cacheKey) this.liveNoteResolveCache.set(cacheKey, result);
      return result;
    };

    const file = this.app.vault.getAbstractFileByPath(liveNote.filePath);
    if (!(file instanceof TFile)) {
      return finish({
        status: "missing-file",
        message: `Missing file: ${liveNote.filePath}`,
        markdown: "",
        sourcePath: this.filePath,
      });
    }

    const pending = (async () => {
      const content = await this.app.vault.cachedRead(file);
      const extracted = extractLiveNoteMarkdown(content, liveNote.heading, liveNote.directOnly);

      if (extracted.status === "missing-heading") {
        return finish({
          status: "missing-heading",
          message: `Missing heading: ${displayMarkdownInlineText(liveNote.heading?.text) || "Untitled heading"}`,
          markdown: "",
          sourcePath: file.path,
        });
      }

      const cleaned = stripMetadataTagLines(extracted.markdown);

      if (extracted.status === "empty" || !cleaned.trim()) {
        return finish({
          status: "empty",
          message: liveNote.heading ? "This heading has no matching content." : "This note has no content outside headings.",
          markdown: "",
          sourcePath: file.path,
        });
      }

      return finish({
        status: "ok",
        message: "",
        markdown: cleaned,
        sourcePath: file.path,
      });
    })();
    if (cacheKey) {
      this.liveNoteResolveCache.set(cacheKey, pending);
      pending.catch(() => {
        if (this.liveNoteResolveCache?.get(cacheKey) === pending) this.liveNoteResolveCache.delete(cacheKey);
      });
    }
    return pending;
  }

  scheduleLiveNoteAutoSize(node) {
    window.requestAnimationFrame(() => this.autoSizeLiveNoteNode(node));
  }

  autoSizeLiveNoteNode(node) {
    if (!node?.liveNote) return false;
    const card = this.nodeElById.get(node.id);
    if (!card) return false;

    const header = card.querySelector(".analysis-card-header");
    const content = card.querySelector(".analysis-live-note-content");
    if (!content) return false;

    const min = nodeMinSize(node);
    const contentWidth = Math.ceil(content.scrollWidth + 22);
    const contentHeight = Math.ceil((header?.offsetHeight || 0) + content.scrollHeight + 14);
    const fitWidth = clamp(Math.max(min.width, contentWidth, 200), MIN_NODE_WIDTH, 900);
    const fitHeight = clamp(Math.max(min.height, contentHeight, 64), MIN_NODE_HEIGHT, 1800);

    let nextWidth;
    let nextHeight;
    if (node.manualSize === true) {
      nextWidth = clamp(Math.max(node.width || 0, MIN_NODE_WIDTH), MIN_NODE_WIDTH, 1800);
      nextHeight = clamp(Math.max(node.height || 0, MIN_NODE_HEIGHT), MIN_NODE_HEIGHT, 2400);
    } else {
      nextWidth = fitWidth;
      nextHeight = fitHeight;
    }

    if (Math.abs(node.width - nextWidth) < 1 && Math.abs(node.height - nextHeight) < 1) return false;
    node.width = nextWidth;
    node.height = nextHeight;
    node.updated = nowIso();
    this.updateNodePosition(node);
    this.scheduleUpdateEdgesForNodeIds([node.id]);
    this.requestSave({ history: false });
    return true;
  }

  scheduleImageNodeAutoSize(node) {
    if (!node || node.type !== "image") return;
    if (node.manualSize === true) return;
    window.requestAnimationFrame(() => this.autoSizeImageNode(node));
  }

  autoSizeImageNode(node) {
    if (!node || node.type !== "image" || node.manualSize === true) return false;
    if (!node.imageWidth || !node.imageHeight) return false;
    const card = this.nodeElById.get(node.id);
    if (!card) return false;

    const fit = fitImageDefaults(node.imageWidth, node.imageHeight, node.displayMode !== "raw");
    const titleVisible = Boolean(node.title) && node.hideTitle !== true && node.displayMode !== "raw";
    const headerHeight = titleVisible ? (card.querySelector(".analysis-card-header")?.offsetHeight || 28) : 0;
    const nextWidth = clamp(fit.width, IMAGE_NODE_MIN_WIDTH, 1800);
    const nextHeight = clamp(fit.height + headerHeight, IMAGE_NODE_MIN_HEIGHT, 2400);

    if (Math.abs(node.width - nextWidth) < 1 && Math.abs(node.height - nextHeight) < 1) return false;
    node.width = nextWidth;
    node.height = nextHeight;
    node.updated = nowIso();
    this.updateNodePosition(node);
    this.scheduleUpdateEdgesForNodeIds([node.id]);
    this.requestSave({ history: false });
    return true;
  }

  selectedNodeIdSet() {
    const nodeIds = new Set(this.selectedNodeIds || []);
    if (this.selectedNodeId) nodeIds.add(this.selectedNodeId);
    return nodeIds;
  }

  selectedEdgeIdSet() {
    const edgeIds = new Set(this.selectedEdgeIds || []);
    if (this.selectedEdgeId) edgeIds.add(this.selectedEdgeId);
    return edgeIds;
  }

  indexEdgeByNodes(edge) {
    const add = (nodeId) => {
      if (!nodeId) return;
      if (!this.edgeIdsByNodeId.has(nodeId)) this.edgeIdsByNodeId.set(nodeId, new Set());
      this.edgeIdsByNodeId.get(nodeId).add(edge.id);
    };
    add(endpointNodeId(edge?.from));
    add(endpointNodeId(edge?.to));
  }

  highlightedEdgeIdsForCurrentSelection() {
    if (this.inlineEditor) return new Set();
    const nodeIds = this.selectedNodeIdSet();
    const highlighted = new Set();
    nodeIds.forEach((nodeId) => {
      (this.edgeIdsByNodeId.get(nodeId) || []).forEach((edgeId) => highlighted.add(edgeId));
    });
    return highlighted;
  }

  setEdgeSegmentDom(dom, segment) {
    if (!dom || !segment) return;
    const { start, end } = segment;
    [dom.hit, dom.visual].forEach((line) => {
      if (!line) return;
      line.setAttribute("x1", start.x);
      line.setAttribute("y1", start.y);
      line.setAttribute("x2", end.x);
      line.setAttribute("y2", end.y);
    });
  }

  setEdgeLabelDom(dom, edge, segment) {
    if (!dom?.label || !segment) return;
    const labelX = (segment.start.x + segment.end.x) / 2;
    const labelY = (segment.start.y + segment.end.y) / 2;
    const labelLines = edge.label.split(/\r?\n/);
    const lineHeight = 14;
    dom.label.setAttribute("x", labelX);
    dom.label.setAttribute("y", labelY - ((labelLines.length - 1) * lineHeight) / 2);
    dom.label.querySelectorAll("tspan").forEach((tspan) => {
      tspan.setAttribute("x", labelX);
    });
  }

  setEdgeHandleDom(dom, side, point) {
    const edgeId = dom?.group?.dataset?.edgeId || "";
    const handle = edgeId
      ? this.edgeHandleLayerEl?.querySelector?.(`.analysis-edge-anchor-handle[data-edge-id="${edgeId}"][data-side="${side}"]`)
      : null;
    if (!handle || !point) return;
    handle.style.left = `${point.x}px`;
    handle.style.top = `${point.y}px`;
  }

  edgeMarkerId(color = "slate") {
    const safeColor = color === "highlight" || EDGE_COLORS.includes(color) ? color : "slate";
    return `${this.edgeMarkerIdPrefix}-${safeColor}`;
  }

  edgeMarkerUrl(color = "slate") {
    return `url(#${this.edgeMarkerId(color)})`;
  }

  createEdgeArrowMarker(color = "slate") {
    const markerColor = color === "highlight" ? "highlight" : EDGE_COLORS.includes(color) ? color : "slate";
    const marker = createSvgEl("marker");
    marker.setAttribute("id", this.edgeMarkerId(markerColor));
    marker.setAttribute("viewBox", "0 0 8 8");
    marker.setAttribute("refX", "7.2");
    marker.setAttribute("refY", "4");
    marker.setAttribute("markerWidth", "5");
    marker.setAttribute("markerHeight", "5");
    marker.setAttribute("orient", "auto-start-reverse");
    marker.setAttribute("overflow", "visible");
    marker.setAttribute("class", markerColor === "highlight"
      ? "analysis-arrow-marker analysis-edge-highlight"
      : `analysis-arrow-marker analysis-edge-${markerColor}`);
    const path = createSvgEl("path");
    path.setAttribute("d", "M 0 0 L 8 4 L 0 8 L 2.3 4 z");
    marker.append(path);
    return marker;
  }

  updateEdgeDomGeometry(edge) {
    const dom = this.edgeDomById.get(edge?.id);
    if (!dom) return false;
    const segment = this.edgeSegment(edge);
    if (!segment) return false;

    this.setEdgeSegmentDom(dom, segment);
    this.setEdgeLabelDom(dom, edge, segment);
    if (this.isEdgeSelected(edge.id)) {
      this.setEdgeHandleDom(dom, "from", segment.start);
      this.setEdgeHandleDom(dom, "to", segment.end);
    }
    return true;
  }

  updateEdgeVisualState(edge, highlightedIds = this.highlightedEdgeIdsForCurrentSelection(), selectedIds = this.selectedEdgeIdSet()) {
    const dom = this.edgeDomById.get(edge?.id);
    if (!dom?.group) return false;
    const highlighted = highlightedIds.has(edge.id);
    const selected = selectedIds.has(edge.id);
    dom.group.classList.toggle("is-node-highlighted", highlighted);
    dom.group.classList.toggle("is-selected", selected);
    if (dom.visual) {
      if (edge.directed) dom.visual.setAttribute("marker-end", this.edgeMarkerUrl(highlighted ? "highlight" : edge.color || "slate"));
      else dom.visual.removeAttribute("marker-end");
    }
    return true;
  }

  updateEdgeVisualStates() {
    const nextHighlighted = this.highlightedEdgeIdsForCurrentSelection();
    const nextSelected = this.selectedEdgeIdSet();
    const affected = new Set([
      ...Array.from(this.highlightedEdgeIds || []),
      ...Array.from(nextHighlighted),
      ...Array.from(this.visualSelectedEdgeIds || []),
      ...Array.from(nextSelected),
    ]);
    affected.forEach((edgeId) => {
      const edge = this.edgeDataById.get(edgeId);
      if (edge) this.updateEdgeVisualState(edge, nextHighlighted, nextSelected);
    });
    this.highlightedEdgeIds = nextHighlighted;
    this.visualSelectedEdgeIds = nextSelected;
  }

  renderEdges() {
    this.clearScheduledEdgeRender();
    this.clearScheduledEdgeUpdates();
    this.edgeSvgEl.replaceChildren();
    this.edgeHandleLayerEl?.replaceChildren();
    this.edgeDataById = new Map((this.state.edges || []).map((edge) => [edge.id, edge]));
    this.edgeDomById.clear();
    this.edgeIdsByNodeId.clear();
    this.highlightedEdgeIds = new Set();
    this.visualSelectedEdgeIds = this.selectedEdgeIdSet();
    const fragment = document.createDocumentFragment();

    (this.state.edges || []).forEach((edge) => this.indexEdgeByNodes(edge));

    const defs = createSvgEl("defs");
    EDGE_COLORS.forEach((color) => {
      defs.append(this.createEdgeArrowMarker(color));
    });
    defs.append(this.createEdgeArrowMarker("highlight"));
    fragment.append(defs);

    this.edgeBoundsCache = new Map();
    try {
      this.state.edges.forEach((edge) => {
        const segment = this.edgeSegment(edge);
        if (!segment) return;
        const { start, end } = segment;
        const color = edge.color || "slate";
        const selected = this.isEdgeSelected(edge.id);
        const group = createSvgEl("g", `analysis-edge-group analysis-edge-${color}`);
        if (selected) group.classList.add("is-selected");
        const highlightedByNode = this.isEdgeConnectedToSelectedNode(edge);
        if (highlightedByNode) {
          group.classList.add("is-node-highlighted");
          this.highlightedEdgeIds.add(edge.id);
        }
        group.dataset.edgeId = edge.id;
        group.setAttribute("tabindex", "0");

        const line = createSvgEl("line", "analysis-edge-hit");
        line.setAttribute("x1", start.x);
        line.setAttribute("y1", start.y);
        line.setAttribute("x2", end.x);
        line.setAttribute("y2", end.y);

        const visual = createSvgEl("line", "analysis-edge-line");
        visual.setAttribute("x1", start.x);
        visual.setAttribute("y1", start.y);
        visual.setAttribute("x2", end.x);
        visual.setAttribute("y2", end.y);
        if (edge.directed) visual.setAttribute("marker-end", this.edgeMarkerUrl(highlightedByNode ? "highlight" : color));

        group.append(line, visual);

        if (edge.label) {
          const text = createSvgEl("text", "analysis-edge-label");
          const labelX = (start.x + end.x) / 2;
          const labelY = (start.y + end.y) / 2;
          const labelLines = edge.label.split(/\r?\n/);
          const lineHeight = 14;

          text.setAttribute("x", labelX);
          text.setAttribute("y", labelY - ((labelLines.length - 1) * lineHeight) / 2);
          text.setAttribute("text-anchor", "middle");
          text.setAttribute("dominant-baseline", "central");
          labelLines.forEach((line, index) => {
            const tspan = createSvgEl("tspan");
            tspan.setAttribute("x", labelX);
            tspan.setAttribute("dy", index === 0 ? "0" : String(lineHeight));
            tspan.textContent = line || " ";
            text.append(tspan);
          });
          group.append(text);
        }

        if (selected) {
          this.renderEdgeAnchorHandle(group, edge, "from", start);
          this.renderEdgeAnchorHandle(group, edge, "to", end);
        }

        group.addEventListener("pointerdown", (event) => {
          if (event.button === 1) {
            this.startPan(event);
            return;
          }
          if (event.button !== 0) return;
          if (this.isDoublePointerDown(event, `edge:${edge.id}`)) {
            this.beginEdgeLabelEdit(event, edge);
            return;
          }
          this.selectEdgeAtEvent(event, edge);
        });
        this.edgeDomById.set(edge.id, {
          group,
          hit: line,
          visual,
          label: group.querySelector(".analysis-edge-label"),
        });
        fragment.append(group);
      });
    } finally {
      this.edgeBoundsCache = null;
    }

    this.edgeSvgEl.append(fragment);
  }

  scheduleRenderEdges() {
    if (this.edgeRenderFrame) return;
    this.edgeRenderFrame = window.requestAnimationFrame(() => {
      this.edgeRenderFrame = 0;
      if (!this.edgeSvgEl?.isConnected) return;
      this.renderEdges();
    });
  }

  clearScheduledEdgeRender() {
    if (!this.edgeRenderFrame) return;
    window.cancelAnimationFrame(this.edgeRenderFrame);
    this.edgeRenderFrame = 0;
  }

  scheduleUpdateEdgesForNodeIds(nodeIds = []) {
    const ids = Array.from(nodeIds || []).filter(Boolean);
    if (!ids.length) return;
    ids.forEach((id) => this.pendingEdgeNodeIds.add(id));
    this.scheduleFlushEdgeUpdates();
  }

  scheduleUpdateEdgesById(edgeIds = []) {
    const ids = Array.from(edgeIds || []).filter(Boolean);
    if (!ids.length) return;
    ids.forEach((id) => this.pendingEdgeIds.add(id));
    this.scheduleFlushEdgeUpdates();
  }

  scheduleFlushEdgeUpdates() {
    if (this.edgeRenderFrame) return;
    if (this.edgeUpdateFrame) return;
    this.edgeUpdateFrame = window.requestAnimationFrame(() => {
      this.edgeUpdateFrame = 0;
      if (!this.edgeSvgEl?.isConnected) return;
      this.flushScheduledEdgeUpdates();
    });
  }

  clearScheduledEdgeUpdates() {
    if (this.edgeUpdateFrame) window.cancelAnimationFrame(this.edgeUpdateFrame);
    this.edgeUpdateFrame = 0;
    this.pendingEdgeNodeIds.clear();
    this.pendingEdgeIds.clear();
  }

  flushScheduledEdgeUpdates() {
    if (this.edgeUpdateFrame) {
      window.cancelAnimationFrame(this.edgeUpdateFrame);
      this.edgeUpdateFrame = 0;
    }
    const edgeIds = new Set(this.pendingEdgeIds || []);
    (this.pendingEdgeNodeIds || new Set()).forEach((nodeId) => {
      (this.edgeIdsByNodeId.get(nodeId) || []).forEach((edgeId) => edgeIds.add(edgeId));
    });
    this.pendingEdgeNodeIds.clear();
    this.pendingEdgeIds.clear();
    if (!edgeIds.size) return;

    const highlightedIds = this.highlightedEdgeIdsForCurrentSelection();
    const selectedIds = this.selectedEdgeIdSet();
    this.withEndpointBoundsCache(() => {
      edgeIds.forEach((edgeId) => {
        const edge = this.edgeDataById.get(edgeId);
        if (edge && this.updateEdgeDomGeometry(edge)) this.updateEdgeVisualState(edge, highlightedIds, selectedIds);
      });
    });
    this.highlightedEdgeIds = highlightedIds;
    this.visualSelectedEdgeIds = selectedIds;
  }

  refreshEdgesAfterLayout() {
    this.clearEdgeRefreshHandles();
    const token = ++this.edgeRefreshToken;
    const run = () => {
      if (token !== this.edgeRefreshToken || !this.edgeSvgEl?.isConnected) return;
      this.applyViewport();
      this.scheduleUpdateEdgesById((this.state.edges || []).map((edge) => edge.id));
    };

    const addFrame = () => {
      const handle = window.requestAnimationFrame(() => {
        this.edgeRefreshHandles = this.edgeRefreshHandles.filter((item) => item.handle !== handle);
        run();
      });
      this.edgeRefreshHandles.push({ type: "frame", handle });
    };

    const addTimer = (delay) => {
      const handle = window.setTimeout(() => {
        this.edgeRefreshHandles = this.edgeRefreshHandles.filter((item) => item.handle !== handle);
        run();
      }, delay);
      this.edgeRefreshHandles.push({ type: "timer", handle });
    };

    addFrame();
    addTimer(50);
    addTimer(150);

    document.fonts?.ready?.then?.(() => {
      run();
    });
  }

  clearEdgeRefreshHandles() {
    (this.edgeRefreshHandles || []).forEach((item) => {
      if (item.type === "frame") window.cancelAnimationFrame(item.handle);
      else window.clearTimeout(item.handle);
    });
    this.edgeRefreshHandles = [];
  }

  renderEdgeAnchorHandle(group, edge, side, point) {
    const endpoint = normalizeEndpoint(side === "from" ? edge.from : edge.to);
    if (!endpoint || endpoint.type !== "card" || !point || !this.edgeHandleLayerEl) return;

    const handle = createEl("div", `analysis-edge-anchor-handle analysis-edge-anchor-${side} analysis-edge-${edge.color || "slate"}`);
    handle.style.left = `${point.x}px`;
    handle.style.top = `${point.y}px`;
    handle.setAttribute("tabindex", "0");
    handle.dataset.edgeId = edge.id;
    handle.dataset.side = side;
    handle.title = side === "from" ? "Move connection start point" : "Move connection end point";
    handle.addEventListener("pointerdown", (event) => this.onEdgeAnchorPointerDown(event, edge, side));
    this.edgeHandleLayerEl.append(handle);
  }

  renderInspector() {
    this.inspectorEl.replaceChildren();
    const node = this.selectedNode();
    const edge = this.selectedEdge();
    const selected = this.selectedElementIds();
    const showSelectionInspector = !node && !edge && selected.nodeIds.size > 0;
    this.inspectorEl.classList.toggle("is-visible", Boolean(node || edge || showSelectionInspector));

    if (node) {
      this.renderNodeInspector(node);
      return;
    }

    if (edge) {
      this.renderEdgeInspector(edge);
      return;
    }

    if (showSelectionInspector) {
      this.renderSelectionInspector(selected);
      return;
    }

    this.inspectorEl.replaceChildren();
  }

  renderNodeInspector(node) {
    if (node.liveNote) {
      this.renderLiveNoteInspector(node);
      return;
    }
    if (node.type === "image") {
      this.renderImageInspector(node);
      return;
    }

    const meta = createEl("div", "analysis-inspector-meta");
    const type = createEl("label", "analysis-field analysis-field-compact");
    type.append(createEl("span", "", "Type"));
    const typeSelect = createEl("select");
    ["idea", "question", "evidence", "conclusion", "note"].forEach((option) => {
      const item = createEl("option", "", option);
      item.value = option;
      item.selected = node.type === option;
      typeSelect.append(item);
    });
    typeSelect.addEventListener("change", () => {
      node.type = typeSelect.value;
      node.color = colorForType(node.type);
      node.updated = nowIso();
      this.renderNodes();
      this.renderInspector();
      this.requestSave();
    });
    type.append(typeSelect);

    const swatches = this.colorSwatches(node.color, (color) => {
      node.color = color;
      node.updated = nowIso();
      this.renderNodes();
      this.requestSave();
    });
    meta.append(type, swatches);

    const titleField = this.nodeTitleInput(node);

    const linkStatus = createEl(
      "div",
      node.link ? "analysis-link-status" : "analysis-link-status is-empty",
      node.link ? `Linked: ${wikilinkLabel(node.link) || node.link}` : "No linked note",
    );

    const status = this.nodeStatusControls(node);
    const typography = this.blockTypographyControls(node);
    const lineAlignment = this.lineAlignmentControls(node);
    const layer = this.layerControls();

    const actions = createEl("div", "analysis-inspector-actions");
    const pick = createEl("button", "", "Pick");
    const promote = createEl("button", "", "Create");
    const open = createEl("button", "", "Open");
    const remove = createEl("button", "mod-warning", "Delete");

    pick.addEventListener("click", () => this.linkSelectedNode());
    promote.addEventListener("click", () => this.promoteSelectedNode());
    open.addEventListener("click", () => this.openNodeLink(node));
    remove.addEventListener("click", () => this.deleteSelected());

    actions.append(pick, promote, open, remove);
    this.inspectorEl.append(meta, titleField, linkStatus, status, typography, lineAlignment, layer, actions);
  }

  renderLiveNoteInspector(node) {
    const liveNote = normalizeLiveNote(node.liveNote);
    const headingTitle = displayMarkdownInlineText(liveNote?.heading?.text);
    const source = createEl("div", "analysis-link-status", liveNote
      ? `Live: ${headingTitle || liveNoteTitle(liveNote.filePath)}`
      : "Live source missing");

    const fileStatus = createEl("div", "analysis-edge-endpoints");
    fileStatus.append(
      createEl("div", "", liveNote ? `File: ${liveNote.filePath}` : "File: missing"),
      createEl("div", "", liveNote?.heading ? `Heading: ${headingTitle || "Untitled heading"}` : "Heading: none"),
    );

    const direct = createEl("label", "analysis-live-note-checkbox analysis-live-note-checkbox-inspector");
    const checkbox = createEl("input");
    checkbox.type = "checkbox";
    checkbox.checked = liveNote?.directOnly === true;
    checkbox.addEventListener("change", () => {
      node.liveNote = normalizeLiveNote({ ...liveNote, directOnly: checkbox.checked });
      node.updated = nowIso();
      this.renderNodes();
      this.renderInspector();
      this.requestSave({ immediate: true });
    });
    direct.append(checkbox, createEl("span", "", "Direct content only"));

    const status = this.nodeStatusControls(node);
    const typography = this.blockTypographyControls(node);
    const layer = this.layerControls();

    const actions = createEl("div", "analysis-inspector-actions");
    const change = createEl("button", "", "Change");
    const open = createEl("button", "", "Open");
    const refresh = createEl("button", "", "Refresh");
    const remove = createEl("button", "mod-warning", "Delete");
    change.addEventListener("click", () => this.openLiveNotePicker(node));
    open.addEventListener("click", () => this.openNodeLink(node));
    refresh.addEventListener("click", () => this.refreshLiveNotesForPath(liveNote?.filePath || ""));
    remove.addEventListener("click", () => this.deleteSelected());
    actions.append(change, open, refresh, remove);

    this.inspectorEl.append(source, fileStatus, direct, status, typography, layer, actions);
  }

  renderSelectionInspector(selected) {
    const nodeCount = selected.nodeIds.size;
    const edgeCount = selected.edgeIds.size;
    const summary = createEl(
      "div",
      "analysis-link-status",
      `${nodeCount} block${nodeCount === 1 ? "" : "s"} selected${edgeCount ? `, ${edgeCount} connection${edgeCount === 1 ? "" : "s"}` : ""}`,
    );
    const layer = this.layerControls();
    const actions = createEl("div", "analysis-inspector-actions");
    const remove = createEl("button", "mod-warning", "Delete");
    remove.addEventListener("click", () => this.deleteSelected());
    actions.append(remove);
    this.inspectorEl.append(summary, layer, actions);
  }

  nodeStatusControls(node) {
    const row = createEl("div", "analysis-node-checkbox-row");
    row.append(this.hideTitleCheckbox(node), this.completedCheckbox(node), this.frameVisibleCheckbox(node));
    return row;
  }

  hideTitleCheckbox(node) {
    const label = createEl("label", "analysis-live-note-checkbox analysis-live-note-checkbox-inspector");
    const input = createEl("input");
    input.type = "checkbox";
    input.checked = node.hideTitle === true;
    input.addEventListener("change", () => {
      node.hideTitle = input.checked;
      node.updated = nowIso();
      this.renderNodes();
      this.renderInspector();
      this.requestSave();
    });
    label.append(input, createEl("span", "", "Hide title"));
    return label;
  }

  completedCheckbox(node) {
    const label = createEl("label", "analysis-live-note-checkbox analysis-live-note-checkbox-inspector");
    const input = createEl("input");
    input.type = "checkbox";
    input.checked = node.completed === true;
    input.addEventListener("change", () => {
      node.completed = input.checked;
      node.updated = nowIso();
      this.renderNodes();
      this.renderInspector();
      this.requestSave({ immediate: true });
    });
    label.append(input, createEl("span", "", "Completed"));
    return label;
  }

  frameVisibleCheckbox(node) {
    const label = createEl("label", "analysis-live-note-checkbox analysis-live-note-checkbox-inspector");
    const input = createEl("input");
    input.type = "checkbox";
    input.checked = node.frameVisible !== false;
    input.addEventListener("change", () => {
      node.frameVisible = input.checked;
      node.updated = nowIso();
      this.renderNodes();
      this.renderInspector();
      this.requestSave();
    });
    label.append(input, createEl("span", "", "Show box frame"));
    return label;
  }

  layerControls() {
    const wrap = createEl("div", "analysis-field analysis-layer-field");
    wrap.append(createEl("span", "", "Layer"));

    const actions = createEl("div", "analysis-inspector-actions analysis-layer-actions");
    const back = createEl("button", "", "Send back");
    const front = createEl("button", "", "Bring front");

    back.type = "button";
    front.type = "button";
    back.title = "Send selected blocks behind the other blocks";
    front.title = "Bring selected blocks in front of the other blocks";
    back.disabled = !this.canLayerSelectedNodes("back");
    front.disabled = !this.canLayerSelectedNodes("front");

    back.addEventListener("click", () => this.layerSelectedNodes("back"));
    front.addEventListener("click", () => this.layerSelectedNodes("front"));

    actions.append(back, front);
    wrap.append(actions);
    return wrap;
  }

  blockTypographyControls(node) {
    const style = normalizeNodeTextStyle(node?.textStyle);
    const wrap = createEl("div", "analysis-field analysis-typography-field");
    wrap.append(createEl("span", "", "Text style"));

    const controls = createEl("div", "analysis-typography-controls");
    const fontField = createEl("label", "analysis-typography-select");
    fontField.append(createEl("span", "", "Font"));
    const fontSelect = createEl("select");
    BLOCK_FONT_OPTIONS.forEach((font) => {
      const option = createEl("option", "", font.label);
      option.value = font.value;
      option.selected = (style.fontFamily || "default") === font.value;
      fontSelect.append(option);
    });
    fontSelect.addEventListener("change", () => {
      this.updateNodeTextStyle(node, { fontFamily: fontSelect.value === "default" ? "" : fontSelect.value });
    });
    fontField.append(fontSelect);

    const sizeField = createEl("label", "analysis-typography-select");
    sizeField.append(createEl("span", "", "Size"));
    const sizeSelect = createEl("select");
    const activeSize = style.fontSize || "";
    const sizes = new Set(["", ...BLOCK_FONT_SIZE_OPTIONS.map(String)]);
    if (activeSize) sizes.add(String(activeSize));
    Array.from(sizes).forEach((size) => {
      const option = createEl("option", "", size ? `${size}px` : "Default");
      option.value = size;
      option.selected = String(activeSize || "") === size;
      sizeSelect.append(option);
    });
    sizeSelect.addEventListener("change", () => {
      this.updateNodeTextStyle(node, { fontSize: sizeSelect.value ? Number(sizeSelect.value) : "" });
    });
    sizeField.append(sizeSelect);

    const actions = createEl("div", "analysis-inspector-actions analysis-typography-actions");
    TEXT_STYLE_FLAGS.forEach((flag) => {
      const labels = { bold: "B", italic: "I", underline: "U", strike: "S" };
      const titles = { bold: "Bold", italic: "Italic", underline: "Underline", strike: "Strikethrough" };
      const label = labels[flag] || flag[0].toUpperCase();
      const button = createEl("button", style[flag] ? "is-active" : "", label);
      button.type = "button";
      button.title = titles[flag] || flag;
      button.addEventListener("click", () => {
        this.updateNodeTextStyle(node, { [flag]: !style[flag] });
      });
      actions.append(button);
    });
    const reset = createEl("button", "", "Reset");
    reset.type = "button";
    reset.title = "Reset block typography";
    reset.addEventListener("click", () => this.updateNodeTextStyle(node, {
      fontFamily: "",
      fontSize: "",
      bold: false,
      italic: false,
      underline: false,
      strike: false,
    }));
    actions.append(reset);

    controls.append(fontField, sizeField, actions);
    wrap.append(controls);
    return wrap;
  }

  updateNodeTextStyle(node, patch) {
    if (!node) return;
    node.textStyle = normalizeNodeTextStyle({ ...(node.textStyle || {}), ...patch });
    node.updated = nowIso();
    if (!node.manualSize && !node.liveNote && node.type !== "image") {
      this.autoSizeNode(node, { keepCenter: true });
    }
    this.renderNodes();
    this.renderEdges();
    this.renderInspector();
    if (node.liveNote) this.scheduleLiveNoteAutoSize(node);
    if (node.type === "image") this.scheduleImageNodeAutoSize(node);
    this.requestSave();
  }

  lineAlignmentControls(node) {
    const wrap = createEl("div", "analysis-field analysis-line-align-field");
    wrap.append(createEl("span", "", "Text align"));
    const row = createEl("div", "analysis-inspector-actions analysis-line-align-actions");
    const center = createEl("button", "analysis-line-center-btn", "Center current line");
    center.type = "button";
    center.title = "Center the line where your cursor is while editing this card body";
    center.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const context = this.activeBodyEditor;
      if (!context || context.node !== node || !context.editor?.isConnected) {
        new Notice("Double-click the card body and place your cursor on a line first.");
        return;
      }
      this.toggleCurrentEditorLineCenter(context.editor, node, context.sync);
    });
    row.append(center);
    wrap.append(row);
    return wrap;
  }

  renderImageInspector(node) {
    const safePath = normalizeVaultPath(node.imagePath || "");
    const file = safePath ? this.app.vault.getAbstractFileByPath(safePath) : null;

    const sourceWrap = createEl("div", "analysis-edge-endpoints");
    sourceWrap.append(
      createEl("div", "", `Source: ${safePath || "(none)"}`),
      createEl("div", "", node.imageWidth && node.imageHeight
        ? `Original: ${node.imageWidth} x ${node.imageHeight}`
        : "Original: unknown"),
    );

    const titleField = this.nodeTitleInput(node);

    const modeField = createEl("div", "analysis-field analysis-image-mode-field");
    modeField.append(createEl("span", "", "Display"));
    const modeRow = createEl("div", "analysis-canvas-segment");
    IMAGE_DISPLAY_MODES.forEach((mode) => {
      const button = createEl("button", node.displayMode === mode ? "is-active" : "", mode === "frame" ? "Frame" : "Raw");
      button.type = "button";
      button.addEventListener("click", () => {
        node.displayMode = mode;
        node.manualSize = false;
        node.updated = nowIso();
        this.renderNodes();
        this.renderInspector();
        this.scheduleImageNodeAutoSize(node);
        this.requestSave();
      });
      modeRow.append(button);
    });
    modeField.append(modeRow);

    const swatches = this.colorSwatches(node.color, (color) => {
      node.color = color;
      node.updated = nowIso();
      this.renderNodes();
      this.requestSave();
    });

    const linkStatus = createEl(
      "div",
      node.link ? "analysis-link-status" : "analysis-link-status is-empty",
      node.link ? `Linked: ${wikilinkLabel(node.link) || node.link}` : "No linked note",
    );

    const status = this.nodeStatusControls(node);
    const typography = this.blockTypographyControls(node);
    const layer = this.layerControls();

    const actions = createEl("div", "analysis-inspector-actions");
    const replace = createEl("button", "", "Replace");
    const pick = createEl("button", "", "Pick");
    const open = createEl("button", "", "Open");
    const remove = createEl("button", "mod-warning", "Delete");

    replace.addEventListener("click", () => this.replaceImageSource(node));
    pick.addEventListener("click", () => this.linkSelectedNode());
    open.addEventListener("click", () => {
      if (!node.link) {
        new Notice("This image is not linked to a note yet.");
        return;
      }
      this.openNodeLink(node);
    });
    remove.addEventListener("click", () => this.deleteSelected());

    actions.append(replace, pick, open, remove);
    this.inspectorEl.append(sourceWrap, titleField, modeField, typography, swatches, linkStatus, status, layer, actions);

    if (file && !(file instanceof TFile)) {
      this.inspectorEl.append(createEl("div", "analysis-link-status is-empty", "Image file is missing in the vault."));
    }
  }

  replaceImageSource(node) {
    if (!node) return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.style.display = "none";
    input.addEventListener("change", async () => {
      const file = input.files && input.files[0];
      input.remove();
      if (!file) return;
      const baseName = file.name ? file.name.replace(/\.[^.]+$/, "") : "";
      const saved = await ensureAttachmentSaved(this.app, file, {
        folder: IMAGE_ATTACHMENT_FOLDER,
        suggestedBaseName: baseName || "image",
      });
      if (!saved?.tFile) {
        new Notice("Could not save replacement image.");
        return;
      }
      const resourcePath = this.app.vault.getResourcePath(saved.tFile);
      const natural = await readImageNaturalSize(resourcePath);
      node.imagePath = saved.tFile.path;
      node.imageWidth = natural.width || 0;
      node.imageHeight = natural.height || 0;
      node.manualSize = false;
      node.updated = nowIso();
      this.renderNodes();
      this.renderInspector();
      this.scheduleImageNodeAutoSize(node);
      this.requestSave();
    });
    document.body.append(input);
    input.click();
  }

  renderEdgeInspector(edge) {
    const nodesById = new Map(this.state.nodes.map((node) => [node.id, node]));
    const endpoints = createEl("div", "analysis-edge-endpoints");
    endpoints.append(
      createEl("div", "", `From: ${endpointLabel(edge.from, nodesById.get(endpointNodeId(edge.from)))}`),
      createEl("div", "", `To: ${endpointLabel(edge.to, nodesById.get(endpointNodeId(edge.to)))}`),
    );
    const label = this.labeledTextarea("Label", edge.label || "", (value) => {
      edge.label = value;
      edge.updated = nowIso();
      this.renderEdges();
      this.requestSave();
    });
    label.addClass("analysis-label-field");
    const swatches = this.colorSwatches(edge.color || "slate", (color) => {
      edge.color = color;
      edge.updated = nowIso();
      this.renderEdges();
      this.requestSave();
    });
    const actions = createEl("div", "analysis-inspector-actions");
    const resetAnchors = createEl("button", "", "Reset points");
    resetAnchors.type = "button";
    resetAnchors.disabled = !edge.fromAnchor && !edge.toAnchor;
    resetAnchors.title = "Reset custom box connection points";
    resetAnchors.addEventListener("click", () => {
      edge.fromAnchor = null;
      edge.toAnchor = null;
      edge.fromAnchorManual = false;
      edge.toAnchorManual = false;
      edge.updated = nowIso();
      this.renderEdges();
      this.renderInspector();
      this.requestSave();
    });
    const remove = createEl("button", "mod-warning", "Delete");
    remove.addEventListener("click", () => this.deleteSelected());
    actions.append(resetAnchors, remove);
    this.inspectorEl.append(endpoints, label, swatches, actions);
  }

  nodeTitleInput(node) {
    let committedTitle = node.title || "";
    let commitTimer = 0;
    const flush = (history = false) => {
      if (commitTimer) {
        window.clearTimeout(commitTimer);
        commitTimer = 0;
      }
      const nextTitle = cleanTitle(node.title || "");
      if (nextTitle === committedTitle) return;
      this.remapNodeTextAnchors(node, "title", committedTitle, nextTitle);
      committedTitle = nextTitle;
      node.title = nextTitle;
      node.updated = nowIso();
      if (!node.manualSize && node.type !== "image") {
        this.autoSizeNode(node, { titleSingleLine: true, maxWidth: MAX_NODE_RESIZE_WIDTH });
      }
      this.renderNodes();
      this.renderEdges();
      this.requestSave({ history });
    };

    return this.labeledInput("Title", node.title || "", (value) => {
      node.title = cleanTitle(value);
      node.updated = nowIso();
      this.updateNodeTitlePreview(node);
      if (commitTimer) window.clearTimeout(commitTimer);
      commitTimer = window.setTimeout(() => flush(false), 900);
    }, {
      onBlur: () => flush(true),
      onEnter: () => flush(true),
    });
  }

  updateNodeTitlePreview(node) {
    const card = this.nodeElById.get(node?.id);
    const title = card?.querySelector?.(".analysis-card-title");
    if (!title) return;
    this.clearRenderedWordsForNodePart(node.id, "title");
    title.textContent = node.title || "";
  }

  labeledInput(labelText, value, onInput, options = {}) {
    const label = createEl("label", "analysis-field");
    const span = createEl("span", "", labelText);
    const input = createEl("input");
    input.type = "text";
    input.value = value || "";
    input.addEventListener("input", () => onInput(input.value));
    input.addEventListener("blur", () => options.onBlur?.(input.value));
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      options.onEnter?.(input.value);
    });
    label.append(span, input);
    return label;
  }

  labeledTextarea(labelText, value, onInput) {
    const label = createEl("label", "analysis-field");
    const span = createEl("span", "", labelText);
    const textarea = createEl("textarea");
    textarea.value = value || "";
    textarea.addEventListener("input", () => onInput(textarea.value));
    label.append(span, textarea);
    return label;
  }

  colorSwatches(activeColor, onChoose) {
    const wrap = createEl("div", "analysis-field analysis-color-field");
    wrap.append(createEl("span", "", "Color"));
    const row = createEl("div", "analysis-color-row");
    const colors = {
      slate: "#a9b2c3",
      blue: "#46a6ff",
      green: "#40c17a",
      amber: "#f0aa2b",
      violet: "#a98bff",
    };
    Object.entries(colors).forEach(([color, value]) => {
      const button = createEl("button", `analysis-color-swatch analysis-swatch-${color}`);
      button.type = "button";
      button.title = color;
      button.style.setProperty("--analysis-swatch-color", value);
      if (activeColor === color) button.addClass("is-active");
      button.addEventListener("click", () => onChoose(color));
      row.append(button);
    });
    wrap.append(row);
    return wrap;
  }

  applyWordElementFormat(word, format = {}) {
    if (format.bold) word.addClass("is-word-bold");
    if (format.italic) word.addClass("is-word-italic");
    if (format.underline) word.addClass("is-word-underline");
    if (format.strike) word.addClass("is-word-strike");
    if (format.link) word.addClass("has-word-link");
    if (format.fontSize) {
      word.addClass("has-word-font-size");
      word.style.setProperty("--analysis-word-font-size", `${normalizeFontSize(format.fontSize)}px`);
    }
    if (format.color) {
      word.addClass("has-word-color");
      word.style.setProperty("--analysis-word-color", wordColorValue(format.color));
    }
    if (format.highlight) {
      word.addClass("has-word-highlight");
      word.style.setProperty("--analysis-word-highlight", wordHighlightValue(format.highlight));
    }
  }

  renderWordConsole() {
    if (!this.wordConsoleEl) return;

    const items = this.selectedWordItems();
    this.wordConsoleEl.replaceChildren();
    this.wordConsoleEl.classList.toggle("is-visible", Boolean(items.length));
    if (!items.length) return;

    const header = createEl("div", "analysis-word-console-header");
    const count = createEl("div", "analysis-word-console-count", items.length === 1 ? "1 word" : `${items.length} words`);
    const close = this.wordConsoleButton("x", "Close", () => {
      this.clearWordSelection();
    }, false, "x");
    header.append(count, close);

    const styleRow = createEl("div", "analysis-word-console-row");
    styleRow.append(
      this.wordToggleButton("bold", "bold", "Bold", "B"),
      this.wordToggleButton("italic", "italic", "Italic", "I"),
      this.wordToggleButton("underline", "underline", "Underline", "U"),
      this.wordToggleButton("strike", "strikethrough", "Strike", "S"),
      this.wordFontSizeSelect(),
      this.wordConsoleButton("link", "Link words to note", () => this.linkSelectedWords(), false, "Link"),
      this.wordConsoleButton("external-link", "Open linked note", () => this.openSelectedWordLink(), Boolean(this.firstSelectedWordLink()), "Open"),
      this.wordConsoleButton("unlink", "Remove word link", () => this.unlinkSelectedWords(), Boolean(this.firstSelectedWordLink()), "Unlink"),
      this.wordConsoleButton("eraser", "Clear formatting", () => this.clearSelectedWordFormatting(), false, "Clear"),
    );

    const palettes = createEl("div", "analysis-word-console-palettes");
    palettes.append(
      this.wordPalette("Text", WORD_TEXT_COLORS, this.commonWordValue("color", "default"), (color) => {
        this.applyWordFormatPatch({ color: color === "default" ? "" : color });
      }),
      this.wordPalette("Mark", WORD_HIGHLIGHT_COLORS, this.commonWordValue("highlight", "none"), (color) => {
        this.applyWordFormatPatch({ highlight: color === "none" ? "" : color });
      }),
    );

    const linkStatus = createEl("div", "analysis-word-link-status");
    const link = this.commonWordValue("link", "");
    if (link) {
      linkStatus.textContent = `Linked: ${wikilinkLabel(link) || link}`;
    } else if (this.firstSelectedWordLink()) {
      linkStatus.textContent = "Mixed links";
      linkStatus.addClass("is-muted");
    } else {
      linkStatus.textContent = "No word link";
      linkStatus.addClass("is-muted");
    }

    this.wordConsoleEl.append(header, styleRow, palettes, linkStatus);
    this.positionWordConsole();
  }

  wordConsoleButton(icon, label, onClick, active = false, fallback = "") {
    const button = createEl("button", active ? "analysis-word-console-button is-active" : "analysis-word-console-button");
    button.type = "button";
    button.title = label;
    button.setAttribute("aria-label", label);
    if (typeof setIcon === "function") setIcon(button, icon);
    else if (fallback) button.textContent = fallback;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  wordToggleButton(flag, icon, label, fallback) {
    return this.wordConsoleButton(icon, label, () => {
      this.toggleWordFlag(flag);
    }, this.commonWordFlag(flag), fallback);
  }

  wordFontSizeSelect() {
    const wrap = createEl("label", "analysis-word-size-field");
    wrap.append(createEl("span", "", "Size"));
    const select = createEl("select");
    const activeValue = this.commonWordValue("fontSize", "");
    const sizes = new Set(["", ...WORD_FONT_SIZE_OPTIONS.map(String)]);
    if (activeValue) sizes.add(String(activeValue));
    Array.from(sizes).forEach((size) => {
      const option = createEl("option", "", size ? `${size}px` : "Default");
      option.value = size;
      option.selected = String(activeValue || "") === size;
      select.append(option);
    });
    select.addEventListener("click", (event) => event.stopPropagation());
    select.addEventListener("change", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.applyWordFormatPatch({ fontSize: select.value ? Number(select.value) : "" });
    });
    wrap.append(select);
    return wrap;
  }

  wordPalette(labelText, palette, activeValue, onChoose) {
    const wrap = createEl("div", "analysis-word-palette");
    wrap.append(createEl("span", "", labelText));
    const row = createEl("div", "analysis-word-swatch-row");
    Object.entries(palette).forEach(([name, value]) => {
      const button = createEl("button", value ? "analysis-word-swatch" : "analysis-word-swatch analysis-word-swatch-empty");
      button.type = "button";
      button.title = name === "default" ? "Default text" : name === "none" ? "No highlight" : name;
      button.style.setProperty("--analysis-word-swatch-color", value || "transparent");
      if (!value) button.textContent = "x";
      if (activeValue === name) button.addClass("is-active");
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        onChoose(name);
      });
      row.append(button);
    });
    wrap.append(row);
    return wrap;
  }

  selectedWordItems() {
    return Array.from(this.selectedWordKeys || [])
      .map(parseWordSelectionKey)
      .filter(Boolean)
      .map((item) => {
        const node = this.nodeById(item.nodeId);
        if (!node) return null;
        const key = wordLocalKey(item.part, item.wordIndex);
        const readOnly = this.isReadOnlyTextPart(node, item.part);
        return {
          ...item,
          key,
          node,
          readOnly,
          text: this.wordTextForEndpoint(node, item.part, item.wordIndex),
          format: readOnly ? {} : node.wordFormats?.[key] || {},
        };
      })
      .filter((item) => item && !item.readOnly);
  }

  isReadOnlyTextPart(node, part) {
    return Boolean(node?.liveNote && part === "body");
  }

  isReadOnlyTextEndpoint(endpoint) {
    const normalized = normalizeEndpoint(endpoint);
    if (!normalized || (normalized.type !== "text" && normalized.type !== "text-range")) return false;
    return this.isReadOnlyTextPart(this.nodeById(normalized.nodeId), normalized.part);
  }

  wordTextForEndpoint(node, part, wordIndex) {
    return this.wordRangeTextForEndpoint(node, part, wordIndex, wordIndex);
  }

  wordRangeTextForEndpoint(node, part, startWordIndex, endWordIndex) {
    if (this.isReadOnlyTextPart(node, part)) {
      const words = (this.wordElsByNodePart.get(`${node.id}:${part}`) || [])
        .filter((word) => {
          const index = Number(word?.dataset?.wordIndex);
          return Number.isInteger(index)
            && index >= Math.min(Number(startWordIndex) || 0, Number(endWordIndex) || 0)
            && index <= Math.max(Number(startWordIndex) || 0, Number(endWordIndex) || 0);
        })
        .sort((left, right) => Number(left.dataset.wordIndex) - Number(right.dataset.wordIndex))
        .map((word) => word.textContent || "")
        .filter(Boolean);
      if (words.length) return words.join(" ");
    }
    return wordRangeTextAt(node, part, startWordIndex, endWordIndex);
  }

  commonWordFlag(flag) {
    const items = this.selectedWordItems();
    return Boolean(items.length && items.every((item) => item.format?.[flag] === true));
  }

  commonWordValue(prop, fallback = "") {
    const items = this.selectedWordItems();
    if (!items.length) return fallback;
    const first = items[0].format?.[prop] || fallback;
    return items.every((item) => (item.format?.[prop] || fallback) === first) ? first : "";
  }

  firstSelectedWordLink() {
    return this.selectedWordItems().find((item) => item.format?.link)?.format?.link || "";
  }

  ensureNodeWordFormats(node) {
    if (!node.wordFormats || typeof node.wordFormats !== "object") node.wordFormats = {};
    return node.wordFormats;
  }

  applyWordFormatPatch(patch) {
    const items = this.selectedWordItems();
    if (!items.length) return;

    items.forEach((item) => {
      const formats = this.ensureNodeWordFormats(item.node);
      const next = { ...(formats[item.key] || {}) };
      Object.entries(patch).forEach(([key, value]) => {
        if (value === false || value === "" || value === null || value === undefined) {
          delete next[key];
        } else {
          next[key] = value;
        }
      });

      if (wordFormatHasAny(next)) {
        if (item.text) next.word = item.text;
        formats[item.key] = next;
      } else {
        delete formats[item.key];
      }
      item.node.wordFormats = normalizeWordFormats(formats);
      item.node.updated = nowIso();
    });

    this.state.updated = nowIso();
    this.renderNodes();
    this.renderEdges();
    this.renderWordConsole();
    this.requestSave();
  }

  toggleWordFlag(flag) {
    this.applyWordFormatPatch({ [flag]: !this.commonWordFlag(flag) });
  }

  clearSelectedWordFormatting() {
    this.applyWordFormatPatch({
      color: "",
      highlight: "",
      fontSize: "",
      link: "",
      bold: false,
      italic: false,
      underline: false,
      strike: false,
    });
  }

  linkSelectedWords() {
    if (!this.selectedWordItems().length) {
      new Notice("Alt-click a word first.");
      return;
    }

    this.plugin.pickNote((file) => {
      this.applyWordFormatPatch({ link: this.plugin.linkForFile(file) });
    });
  }

  unlinkSelectedWords() {
    this.applyWordFormatPatch({ link: "" });
  }

  async openSelectedWordLink() {
    const link = this.firstSelectedWordLink();
    if (!link) {
      new Notice("These words are not linked to a note yet.");
      return;
    }
    await this.openWikilink(link);
  }

  wordElementForItem(item) {
    const card = this.nodeElById.get(item.nodeId);
    return Array.from(card?.querySelectorAll?.(".analysis-card-word") || [])
      .find((element) => (
        element.dataset.part === item.part
        && Number(element.dataset.wordIndex) === item.wordIndex
      )) || null;
  }

  positionWordConsole() {
    if (!this.wordConsoleEl || !this.canvasWrapEl) return;

    const wrapRect = this.canvasWrapEl.getBoundingClientRect();
    let point = this.wordConsolePoint;
    if (!point) {
      const first = this.selectedWordItems()[0];
      const word = first ? this.wordElementForItem(first) : null;
      if (word) {
        const rect = word.getBoundingClientRect();
        point = {
          x: rect.left - wrapRect.left,
          y: rect.bottom - wrapRect.top,
        };
      }
    }
    point = point || { x: 12, y: wrapRect.height - 12 };

    const width = this.wordConsoleEl.offsetWidth || 280;
    const height = this.wordConsoleEl.offsetHeight || 128;
    const left = clamp(point.x + 10, 8, Math.max(8, wrapRect.width - width - 8));
    const top = clamp(point.y + 10, 8, Math.max(8, wrapRect.height - height - 8));
    this.wordConsoleEl.style.left = `${left}px`;
    this.wordConsoleEl.style.top = `${top}px`;
  }

  updateNodeElementContent(node) {
    const card = this.nodeElById.get(node.id);
    if (!card) return;
    const title = card.querySelector(".analysis-card-title");
    const body = card.querySelector(".analysis-card-body");
    if (title) title.textContent = node.title || "";
    if (body) body.textContent = node.body || "";
  }

  remapEndpointForTextEdit(endpoint, nodeId, part, indexMap, newWords) {
    const normalized = normalizeEndpoint(endpoint);
    if (!normalized || normalized.nodeId !== nodeId) return normalized;
    if (normalized.type !== "text" && normalized.type !== "text-range") return normalized;
    if (normalized.part !== part) return normalized;

    if (normalized.type === "text") {
      const nextIndex = indexMap.get(normalized.wordIndex);
      if (nextIndex === undefined) return null;
      return textEndpoint(nodeId, part, nextIndex, newWords[nextIndex] || normalized.text);
    }

    const nextIndices = [];
    for (let index = normalized.startWordIndex; index <= normalized.endWordIndex; index += 1) {
      const nextIndex = indexMap.get(index);
      if (nextIndex !== undefined) nextIndices.push(nextIndex);
    }
    if (!nextIndices.length) return null;

    const nextStart = Math.min(...nextIndices);
    const nextEnd = Math.max(...nextIndices);
    return textRangeEndpoint(nodeId, part, nextStart, nextEnd, newWords.slice(nextStart, nextEnd + 1).join(" "));
  }

  remapNodeTextAnchors(node, part, oldText, newText) {
    if (!node || oldText === newText) return false;

    const safePart = part === "title" ? "title" : "body";
    const indexMap = wordIndexMapForTextEdit(oldText, newText);
    const newWords = wordTokens(newText);
    const formats = normalizeWordFormats(node.wordFormats);
    const nextFormats = {};

    Object.entries(formats).forEach(([key, format]) => {
      const parsed = parseWordLocalKey(key);
      if (!parsed) return;
      if (parsed.part !== safePart) {
        nextFormats[key] = format;
        return;
      }

      const nextIndex = indexMap.get(parsed.wordIndex);
      if (nextIndex === undefined) return;
      nextFormats[wordLocalKey(safePart, nextIndex)] = {
        ...format,
        word: newWords[nextIndex] || format.word || "",
      };
    });
    node.wordFormats = normalizeWordFormats(nextFormats);

    this.selectedWordKeys = new Set(Array.from(this.selectedWordKeys || [])
      .map(parseWordSelectionKey)
      .filter(Boolean)
      .map((item) => {
        if (item.nodeId !== node.id || item.part !== safePart) return wordSelectionKey(item.nodeId, item.part, item.wordIndex);
        const nextIndex = indexMap.get(item.wordIndex);
        return nextIndex === undefined ? "" : wordSelectionKey(item.nodeId, item.part, nextIndex);
      })
      .filter(Boolean));

    this.state.edges = (this.state.edges || [])
      .map((edge) => {
        const from = this.remapEndpointForTextEdit(edge.from, node.id, safePart, indexMap, newWords);
        const to = this.remapEndpointForTextEdit(edge.to, node.id, safePart, indexMap, newWords);
        if (!from || !to) return null;
        return { ...edge, from, to };
      })
      .filter(Boolean);

    return true;
  }

  snapshotTextAnchors(node) {
    return {
      wordFormats: JSON.parse(JSON.stringify(node?.wordFormats || {})),
      edges: JSON.parse(JSON.stringify(this.state?.edges || [])),
      selectedWordKeys: Array.from(this.selectedWordKeys || []),
    };
  }

  restoreTextAnchors(node, snapshot) {
    if (!snapshot) return;
    if (node) node.wordFormats = normalizeWordFormats(snapshot.wordFormats);
    this.state.edges = JSON.parse(JSON.stringify(snapshot.edges || []));
    this.selectedWordKeys = new Set(snapshot.selectedWordKeys || []);
  }

  setMode(mode) {
    const nextMode = normalizeMode(mode);
    if (this.state.mode === nextMode) return;
    this.closeInlineEditor(true);
    this.flushHistorySnapshot();
    this.state.mode = nextMode;
    this.state.updated = nowIso();
    this.selectedNodeIds = new Set();
    this.selectedEdgeIds = new Set();
    this.selectedWordKeys = new Set();
    this.selectedNodeId = "";
    this.selectedEdgeId = "";
    this.connectFromEndpoint = null;
    this.wordConsolePoint = null;
    this.drag = null;
    this.renderToolbar();
    this.renderNodes();
    this.applyViewport();
    this.renderEdges();
    this.renderInspector();
    this.renderWordConsole();
    this.refreshEdgesAfterLayout();
    this.requestSave({ history: false });
  }

  selectedNode() {
    return this.state.nodes.find((node) => node.id === this.selectedNodeId) || null;
  }

  selectedEdge() {
    return this.state.edges.find((edge) => edge.id === this.selectedEdgeId) || null;
  }

  isNodeSelected(id) {
    return this.selectedNodeIds?.has(id) || this.selectedNodeId === id;
  }

  isEdgeSelected(id) {
    return this.selectedEdgeIds?.has(id) || this.selectedEdgeId === id;
  }

  isEdgeConnectedToSelectedNode(edge) {
    if (this.inlineEditor) return false;

    const nodeIds = new Set(this.selectedNodeIds || []);
    if (this.selectedNodeId) nodeIds.add(this.selectedNodeId);
    if (!nodeIds.size) return false;

    return nodeIds.has(endpointNodeId(edge?.from)) || nodeIds.has(endpointNodeId(edge?.to));
  }

  buildConnectedTextColorCache() {
    const cache = new Map();
    const nodesById = new Map((this.state.nodes || []).map((node) => [node.id, node]));
    const applyColor = (textEndpointValue, otherEndpointValue) => {
      const text = normalizeEndpoint(textEndpointValue);
      if (!text || (text.type !== "text" && text.type !== "text-range")) return;

      const otherNodeId = endpointNodeId(otherEndpointValue);
      if (!otherNodeId || otherNodeId === text.nodeId) return;

      const blockNode = nodesById.get(otherNodeId);
      const color = blockNode ? blockBorderColorValue(blockNode.color) : "";
      if (!color) return;

      const start = text.type === "text-range" ? text.startWordIndex : text.wordIndex;
      const end = text.type === "text-range" ? text.endWordIndex : text.wordIndex;
      for (let index = start; index <= end; index += 1) {
        cache.set(endpointKey(textEndpoint(text.nodeId, text.part, index, "")), color);
      }
    };

    (this.state.edges || []).forEach((edge) => {
      applyColor(edge.from, edge.to);
      applyColor(edge.to, edge.from);
    });
    return cache;
  }

  connectedBlockColorForTextEndpoint(endpoint) {
    const text = normalizeEndpoint(endpoint);
    if (!text || text.type !== "text") return "";
    const cached = this.connectedTextColorCache?.get(endpointKey(text));
    if (cached !== undefined) return cached;

    let color = "";
    (this.state.edges || []).forEach((edge) => {
      const from = normalizeEndpoint(edge.from);
      const to = normalizeEndpoint(edge.to);
      let blockNodeId = "";

      if (endpointCoversTextEndpoint(from, text) && to?.type === "card") {
        blockNodeId = to.nodeId;
      } else if (endpointCoversTextEndpoint(to, text) && from?.type === "card") {
        blockNodeId = from.nodeId;
      } else if (endpointCoversTextEndpoint(from, text)) {
        const otherNodeId = endpointNodeId(to);
        if (otherNodeId && otherNodeId !== text.nodeId) blockNodeId = otherNodeId;
      } else if (endpointCoversTextEndpoint(to, text)) {
        const otherNodeId = endpointNodeId(from);
        if (otherNodeId && otherNodeId !== text.nodeId) blockNodeId = otherNodeId;
      }

      const blockNode = blockNodeId ? this.nodeById(blockNodeId) : null;
      if (blockNode) color = blockBorderColorValue(blockNode.color);
    });

    return color;
  }

  selectedCount() {
    return (this.selectedNodeIds?.size || 0) + (this.selectedEdgeIds?.size || 0);
  }

  updateNodeSelectionClasses() {
    this.nodeElById.forEach((card, id) => {
      card.classList.toggle("is-selected", this.isNodeSelected(id));
      card.classList.toggle("is-connecting-from", endpointsEqual(this.connectFromEndpoint, cardEndpoint(id)));
    });
  }

  updateWordEndpointClasses() {
    this.wordElByAnchorKey.forEach((word) => {
      if (!word?.isConnected) return;
      const endpoint = this.wordEndpointFromElement(word);
      if (!endpoint) return;
      const key = wordSelectionKey(endpoint.nodeId, endpoint.part, endpoint.wordIndex);
      word.classList.toggle("is-word-selected", Boolean(
        this.selectedWordKeys?.has(key)
        || (this.drag?.type === "word-connect" && (
          endpointCoversTextEndpoint(this.drag.source, endpoint)
          || endpointCoversTextEndpoint(this.drag.target, endpoint)
        )),
      ));
      word.classList.toggle("is-connecting-from", endpointCoversTextEndpoint(this.connectFromEndpoint, endpoint));
    });
  }

  selectedElementIds() {
    const nodeIds = new Set(this.selectedNodeIds || []);
    const edgeIds = new Set(this.selectedEdgeIds || []);
    if (this.selectedNodeId) nodeIds.add(this.selectedNodeId);
    if (this.selectedEdgeId) edgeIds.add(this.selectedEdgeId);
    return { nodeIds, edgeIds };
  }

  layeredNodeOrder(action) {
    const nodeIds = this.selectedElementIds().nodeIds;
    if (!nodeIds.size) return null;

    const selected = [];
    const others = [];
    (this.state.nodes || []).forEach((node) => {
      if (nodeIds.has(node.id)) selected.push(node);
      else others.push(node);
    });
    if (!selected.length || !others.length) return null;

    if (action === "front") return [...others, ...selected];
    if (action === "back") return [...selected, ...others];
    return null;
  }

  canLayerSelectedNodes(action) {
    const next = this.layeredNodeOrder(action);
    if (!next) return false;
    return next.some((node, index) => node.id !== this.state.nodes[index]?.id);
  }

  layerSelectedNodes(action) {
    const next = this.layeredNodeOrder(action);
    if (!next) return false;
    if (!next.some((node, index) => node.id !== this.state.nodes[index]?.id)) return false;

    this.closeInlineEditor(true);
    const timestamp = nowIso();
    const nodeIds = this.selectedElementIds().nodeIds;
    next.forEach((node) => {
      if (nodeIds.has(node.id)) node.updated = timestamp;
    });
    this.state.nodes = next;
    this.state.updated = timestamp;
    this.renderNodes();
    this.renderEdges();
    this.renderInspector();
    this.requestSave();
    return true;
  }

  layerShortcutAction(event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return "";
    const key = event.key || "";
    if (event.code === "BracketRight" || key === "]" || key === "}") return "front";
    if (event.code === "BracketLeft" || key === "[" || key === "{") return "back";
    return "";
  }

  clipboardBoundsForNodes(nodes) {
    if (!nodes?.length) return null;
    const left = Math.min(...nodes.map((node) => Number(node.x) || 0));
    const top = Math.min(...nodes.map((node) => Number(node.y) || 0));
    const right = Math.max(...nodes.map((node) => (Number(node.x) || 0) + (Number(node.width) || DEFAULT_NODE_WIDTH)));
    const bottom = Math.max(...nodes.map((node) => (Number(node.y) || 0) + (Number(node.height) || DEFAULT_NODE_HEIGHT)));
    return {
      left,
      top,
      right,
      bottom,
      width: Math.max(1, right - left),
      height: Math.max(1, bottom - top),
    };
  }

  clipboardPayloadFromSelection() {
    const selected = this.selectedElementIds();
    const hadSelectedNodes = selected.nodeIds.size > 0;
    if (!selected.nodeIds.size && !selected.edgeIds.size) return null;

    const nodeIds = new Set(selected.nodeIds);
    const edgeIds = new Set(selected.edgeIds);

    this.state.edges.forEach((edge) => {
      if (!selected.edgeIds.has(edge.id)) return;
      const fromNodeId = endpointNodeId(edge.from);
      const toNodeId = endpointNodeId(edge.to);
      if (fromNodeId) nodeIds.add(fromNodeId);
      if (toNodeId) nodeIds.add(toNodeId);
    });

    if (hadSelectedNodes) {
      this.state.edges.forEach((edge) => {
        const fromNodeId = endpointNodeId(edge.from);
        const toNodeId = endpointNodeId(edge.to);
        if (fromNodeId && toNodeId && nodeIds.has(fromNodeId) && nodeIds.has(toNodeId)) edgeIds.add(edge.id);
      });
    }

    const nodes = this.state.nodes
      .filter((node) => nodeIds.has(node.id))
      .map((node) => clonePlain(node));
    if (!nodes.length) return null;

    const copiedNodeIds = new Set(nodes.map((node) => node.id));
    const edges = this.state.edges
      .filter((edge) => edgeIds.has(edge.id))
      .filter((edge) => copiedNodeIds.has(endpointNodeId(edge.from)) && copiedNodeIds.has(endpointNodeId(edge.to)))
      .map((edge) => clonePlain(edge));

    return {
      type: "analysis-canvas-clipboard",
      version: 1,
      nodes,
      edges,
      bounds: this.clipboardBoundsForNodes(nodes),
      copiedAt: nowIso(),
    };
  }

  onCopy(event) {
    this.writeSelectionToClipboard(event, false);
  }

  onCut(event) {
    this.writeSelectionToClipboard(event, true);
  }

  clipboardPlainText(payload) {
    const blocks = (payload?.nodes || []).map((node) => {
      const title = cleanTitle(node.title || (node.imagePath ? node.imagePath.split("/").pop() : ""));
      const body = node.body ? String(node.body).trim() : "";
      return [title, body].filter(Boolean).join("\n");
    }).filter(Boolean);
    if (blocks.length) return blocks.join("\n\n");
    const count = payload?.nodes?.length || 0;
    return count ? `${count} Analysis Canvas block${count === 1 ? "" : "s"}` : "Analysis Canvas selection";
  }

  clipboardHtml(raw, plainText) {
    const encoded = encodeURIComponent(raw);
    const body = escapeHtmlText(plainText).replace(/\r?\n/g, "<br>");
    return `<div ${CLIPBOARD_HTML_ATTR}="${encoded}">${body}</div>`;
  }

  writeSelectionToClipboard(event, cut = false) {
    if (event.__analysisCanvasClipboardHandled) return;
    if (isTextInputTarget(event)) return;
    if (!this.hasKeyboardContext(event)) return;

    const payload = this.clipboardPayloadFromSelection();
    const clipboard = event.clipboardData;
    if (!payload || !clipboard) return;

    const raw = JSON.stringify(payload);
    const plainText = this.clipboardPlainText(payload);
    event.__analysisCanvasClipboardHandled = true;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();

    let wrotePayload = false;
    try {
      clipboard.clearData();
    } catch (error) {
      // Some clipboard providers do not expose clearData for synthetic events.
    }
    try {
      clipboard.setData(CLIPBOARD_MIME, raw);
      wrotePayload = true;
    } catch (error) {
      // Fall through to the HTML payload below.
    }
    try {
      clipboard.setData("text/html", this.clipboardHtml(raw, plainText));
      wrotePayload = true;
    } catch (error) {
      // text/html is a fallback for hosts that drop custom MIME types.
    }
    try {
      clipboard.setData("text/plain", plainText);
    } catch (error) {
      // Canvas paste does not rely on plain text, so this is safe to ignore.
    }

    if (!wrotePayload) {
      new Notice("Could not copy Analysis Canvas selection.");
      return;
    }

    if (cut) this.deleteSelected();
  }

  parseCanvasClipboardPayload(raw) {
    if (!raw) return null;
    try {
      const payload = JSON.parse(raw);
      if (payload?.type !== "analysis-canvas-clipboard") return null;
      if (!Array.isArray(payload.nodes)) return null;
      if (payload.edges && !Array.isArray(payload.edges)) return null;
      return payload;
    } catch (error) {
      return null;
    }
  }

  readCanvasClipboardPayload(clipboard) {
    if (!clipboard) return null;
    const candidates = [];
    try {
      const raw = clipboard.getData(CLIPBOARD_MIME);
      if (raw) candidates.push(raw);
    } catch (error) {
      // Custom clipboard MIME types are best-effort across platforms.
    }
    try {
      const html = clipboard.getData("text/html") || "";
      const match = html.match(new RegExp(`${CLIPBOARD_HTML_ATTR}=["']([^"']+)["']`));
      if (match) candidates.push(decodeURIComponent(match[1]));
    } catch (error) {
      // Ignore unavailable or malformed HTML clipboard data.
    }
    try {
      const text = clipboard.getData("text/plain") || "";
      if (text.startsWith(CLIPBOARD_TEXT_PREFIX)) candidates.push(text.slice(CLIPBOARD_TEXT_PREFIX.length));
    } catch (error) {
      // Ignore unavailable plain text clipboard data.
    }

    for (const raw of candidates) {
      const payload = this.parseCanvasClipboardPayload(raw);
      if (payload) return payload;
    }
    return null;
  }

  remapClipboardEndpoint(endpoint, idMap) {
    const normalized = normalizeEndpoint(endpoint);
    if (!normalized) return null;
    const nodeId = idMap.get(normalized.nodeId);
    if (!nodeId) return null;
    return { ...normalized, nodeId };
  }

  pasteCanvasClipboard(payload) {
    const sourceNodes = Array.isArray(payload?.nodes) ? payload.nodes : [];
    if (!sourceNodes.length) return false;

    const sourceBounds = payload.bounds || this.clipboardBoundsForNodes(sourceNodes) || {
      left: 0,
      top: 0,
      right: 1,
      bottom: 1,
      width: 1,
      height: 1,
    };
    const bounds = {
      left: Number(sourceBounds.left) || 0,
      top: Number(sourceBounds.top) || 0,
      width: Math.max(1, Number(sourceBounds.width) || ((Number(sourceBounds.right) || 1) - (Number(sourceBounds.left) || 0))),
      height: Math.max(1, Number(sourceBounds.height) || ((Number(sourceBounds.bottom) || 1) - (Number(sourceBounds.top) || 0))),
    };
    const point = this.pasteInsertionPoint();
    let targetLeft = point.x - bounds.width / 2;
    let targetTop = point.y - bounds.height / 2;
    if (Math.abs(targetLeft - bounds.left) < 4 && Math.abs(targetTop - bounds.top) < 4) {
      targetLeft += 32;
      targetTop += 32;
    }

    const idMap = new Map();
    const timestamp = nowIso();
    const pastedNodes = [];
    sourceNodes.forEach((sourceNode) => {
      const oldId = sourceNode?.id;
      if (!oldId) return;
      const id = uid("node");
      idMap.set(oldId, id);
      const x = targetLeft + ((Number(sourceNode.x) || 0) - bounds.left);
      const y = targetTop + ((Number(sourceNode.y) || 0) - bounds.top);
      const node = normalizeNode({
        ...clonePlain(sourceNode),
        id,
        x,
        y,
        created: timestamp,
        updated: timestamp,
      });
      if (node) pastedNodes.push(node);
    });

    const pastedEdges = [];
    (Array.isArray(payload.edges) ? payload.edges : []).forEach((sourceEdge) => {
      const from = this.remapClipboardEndpoint(sourceEdge?.from, idMap);
      const to = this.remapClipboardEndpoint(sourceEdge?.to, idMap);
      if (!from || !to || endpointsEqual(from, to)) return;
      const edge = normalizeEdge({
        ...clonePlain(sourceEdge),
        id: uid("edge"),
        from,
        to,
        created: timestamp,
        updated: timestamp,
      });
      if (edge) pastedEdges.push(edge);
    });

    if (!pastedNodes.length) return false;
    this.closeInlineEditor(true);
    this.state.nodes.push(...pastedNodes);
    this.state.edges.push(...pastedEdges);
    this.state.updated = timestamp;
    this.selectElements(pastedNodes.map((node) => node.id), pastedEdges.map((edge) => edge.id));
    this.refreshEdgesAfterLayout();
    this.requestSave();
    return true;
  }

  selectElements(nodeIds = [], edgeIds = [], options = {}) {
    const previousWordSelectionSize = this.selectedWordKeys?.size || 0;
    const previousConnection = normalizeEndpoint(this.connectFromEndpoint);
    const previousEdgeKey = Array.from(this.selectedEdgeIdSet()).sort().join("|");
    if (!options.keepWordSelection) {
      this.selectedWordKeys = new Set();
      this.wordConsolePoint = null;
    }
    this.selectedNodeIds = new Set(nodeIds);
    this.selectedEdgeIds = new Set(edgeIds);
    this.selectedNodeId = nodeIds.length === 1 && edgeIds.length === 0 ? nodeIds[0] : "";
    this.selectedEdgeId = edgeIds.length === 1 && nodeIds.length === 0 ? edgeIds[0] : "";
    if (!options.keepConnection) {
      this.connectFromEndpoint = null;
    }
    const nextConnection = normalizeEndpoint(this.connectFromEndpoint);
    this.canvasWrapEl?.focus?.();
    const hasMissingSelectedNode = nodeIds.some((id) => !this.nodeElById.has(id));
    const hasNodeCountMismatch = (this.state.nodes?.length || 0) !== this.nodeElById.size;
    const connectionTouchesText = previousConnection?.type === "text"
      || previousConnection?.type === "text-range"
      || nextConnection?.type === "text"
      || nextConnection?.type === "text-range";
    let renderedNodes = false;
    if (hasMissingSelectedNode || hasNodeCountMismatch) {
      this.renderNodes();
      renderedNodes = true;
    } else {
      if (previousWordSelectionSize || connectionTouchesText) this.updateWordEndpointClasses();
      this.updateNodeSelectionClasses();
    }
    const nextEdgeKey = Array.from(this.selectedEdgeIdSet()).sort().join("|");
    if (renderedNodes || previousEdgeKey !== nextEdgeKey) this.renderEdges();
    else this.updateEdgeVisualStates();
    this.renderInspector();
    this.renderWordConsole();
  }

  selectNode(id, options = {}) {
    this.selectElements([id], [], options);
  }

  selectEdge(id, options = {}) {
    this.selectElements([], [id], options);
  }

  toggleElementSelection({ nodeId = "", edgeId = "" } = {}) {
    if (!nodeId && !edgeId) return;

    this.closeInlineEditor(true);
    const nodeIds = new Set(this.selectedNodeIds || []);
    const edgeIds = new Set(this.selectedEdgeIds || []);

    if (nodeId) {
      if (nodeIds.has(nodeId)) nodeIds.delete(nodeId);
      else nodeIds.add(nodeId);
    }

    if (edgeId) {
      if (edgeIds.has(edgeId)) edgeIds.delete(edgeId);
      else edgeIds.add(edgeId);
    }

    this.selectElements(Array.from(nodeIds), Array.from(edgeIds));
  }

  wordEndpointFromElement(element) {
    const word = element?.closest?.(".analysis-card-word");
    if (!word) return null;
    const nodeId = word.dataset.nodeId || "";
    const part = word.dataset.part === "title" ? "title" : "body";
    const wordIndex = Number(word.dataset.wordIndex);
    if (!nodeId || !Number.isInteger(wordIndex) || wordIndex < 0) return null;
    return textEndpoint(nodeId, part, wordIndex, word.textContent || "");
  }

  connectionEndpointFromElement(element) {
    const wordEndpoint = this.wordEndpointFromElement(element);
    if (wordEndpoint) return this.textRangeFromEndpoints(wordEndpoint);

    const card = element?.closest?.(".analysis-card");
    const nodeId = card?.dataset?.nodeId || "";
    if (nodeId) return cardEndpoint(nodeId);

    return null;
  }

  textRangeFromEndpoints(startEndpoint, endEndpoint = startEndpoint) {
    const start = normalizeEndpoint(startEndpoint);
    const end = normalizeEndpoint(endEndpoint);
    if (!start || !end || start.type !== "text" || end.type !== "text") return null;
    if (start.nodeId !== end.nodeId || start.part !== end.part) return textRangeEndpoint(start.nodeId, start.part, start.wordIndex, start.wordIndex, start.text);
    const node = this.nodeById(start.nodeId);
    const text = this.wordRangeTextForEndpoint(node, start.part, start.wordIndex, end.wordIndex);
    return textRangeEndpoint(start.nodeId, start.part, start.wordIndex, end.wordIndex, text || start.text);
  }

  selectedWordRangeEndpoint() {
    const items = Array.from(this.selectedWordKeys || [])
      .map(parseWordSelectionKey)
      .filter(Boolean);
    if (!items.length) return null;

    const first = items[0];
    if (!items.every((item) => item.nodeId === first.nodeId && item.part === first.part)) return null;

    const indices = items.map((item) => Number(item.wordIndex) || 0);
    const start = Math.min(...indices);
    const end = Math.max(...indices);
    const node = this.nodeById(first.nodeId);
    return textRangeEndpoint(first.nodeId, first.part, start, end, this.wordRangeTextForEndpoint(node, first.part, start, end));
  }

  addWordEndpointToSelection(endpoint, options = {}) {
    const normalized = normalizeEndpoint(endpoint);
    if (!normalized || normalized.type !== "text") return false;

    const key = wordSelectionKey(normalized.nodeId, normalized.part, normalized.wordIndex);
    if (this.selectedWordKeys?.has(key)) return false;

    const previousEdgeKey = Array.from(this.selectedEdgeIdSet()).sort().join("|");
    this.selectedWordKeys = new Set(this.selectedWordKeys || []);
    this.selectedWordKeys.add(key);
    this.selectedNodeIds = new Set();
    this.selectedEdgeIds = new Set();
    this.selectedNodeId = "";
    this.selectedEdgeId = "";
    this.connectFromEndpoint = null;

    if (options.event && this.canvasWrapEl) {
      const rect = this.canvasWrapEl.getBoundingClientRect();
      this.wordConsolePoint = {
        x: options.event.clientX - rect.left,
        y: options.event.clientY - rect.top,
      };
    }

    if (options.render !== false) {
      this.canvasWrapEl?.focus?.();
      this.updateWordEndpointClasses();
      this.updateNodeSelectionClasses();
      if (previousEdgeKey) this.renderEdges();
      else this.updateEdgeVisualStates();
      this.renderInspector();
      this.renderWordConsole();
    }

    return true;
  }

  startWordSelectionDrag(event, endpoint) {
    const normalized = normalizeEndpoint(endpoint);
    if (!normalized || normalized.type !== "text") return;

    event.preventDefault();
    event.stopPropagation();
    this.closeInlineEditor(true);

    const key = wordSelectionKey(normalized.nodeId, normalized.part, normalized.wordIndex);
    this.drag = {
      type: "word-select",
      startClientX: event.clientX,
      startClientY: event.clientY,
      didMove: false,
      startEndpoint: normalized,
      startWasSelected: this.selectedWordKeys?.has(key) === true,
    };
    this.addWordEndpointToSelection(normalized, { event });
    this.capturePointer(event, event.currentTarget);
  }

  startWordConnectionDrag(event, endpoint) {
    const normalized = normalizeEndpoint(endpoint);
    if (!normalized || normalized.type !== "text") return;

    event.preventDefault();
    event.stopPropagation();
    this.closeInlineEditor(true);

    const activeSource = normalizeEndpoint(this.connectFromEndpoint);
    const selectedRange = this.selectedWordRangeEndpoint();
    const clickedSelectedRange = selectedRange && endpointCoversTextEndpoint(selectedRange, normalized);
    const mode = activeSource || (selectedRange && !clickedSelectedRange) ? "target" : "source";
    const sourceRange = activeSource || (selectedRange && (clickedSelectedRange || mode === "target")
      ? selectedRange
      : this.textRangeFromEndpoints(normalized));
    this.drag = {
      type: "word-connect",
      mode,
      startClientX: event.clientX,
      startClientY: event.clientY,
      didMove: false,
      startEndpoint: normalized,
      source: sourceRange,
      target: mode === "target" ? this.textRangeFromEndpoints(normalized) : null,
    };

    this.connectFromEndpoint = sourceRange;

    this.canvasWrapEl?.focus?.();
    this.updateWordEndpointClasses();
    this.updateNodeSelectionClasses();
    this.updateEdgeVisualStates();
    this.renderInspector();
    this.renderWordConsole();
    this.capturePointer(event, event.currentTarget);
  }

  addWordConnectionDragTarget(endpoint, options = {}) {
    if (!this.drag || this.drag.type !== "word-connect") return false;
    const normalized = normalizeEndpoint(endpoint);
    if (!normalized || normalized.type !== "text") return false;
    const range = this.textRangeFromEndpoints(this.drag.startEndpoint, normalized);
    if (!range) return false;

    if (this.drag.mode === "target") {
      if (endpointCoversTextEndpoint(this.drag.source, normalized)) return false;
      if (endpointsEqual(this.drag.target, range)) return false;
      this.drag.target = range;
    } else {
      if (endpointsEqual(this.drag.source, range)) return false;
      this.drag.source = range;
      this.connectFromEndpoint = range;
    }

    if (options.render !== false) {
      this.updateWordEndpointClasses();
      this.updateNodeSelectionClasses();
      this.updateEdgeVisualStates();
    }
    return true;
  }

  selectWordEndpoint(endpoint, options = {}) {
    const normalized = normalizeEndpoint(endpoint);
    if (!normalized || normalized.type !== "text") return;

    const key = wordSelectionKey(normalized.nodeId, normalized.part, normalized.wordIndex);
    const previousEdgeKey = Array.from(this.selectedEdgeIdSet()).sort().join("|");
    if (!options.add) this.selectedWordKeys = new Set();
    if (options.add && this.selectedWordKeys.has(key)) this.selectedWordKeys.delete(key);
    else this.selectedWordKeys.add(key);

    this.selectedNodeIds = new Set();
    this.selectedEdgeIds = new Set();
    this.selectedNodeId = "";
    this.selectedEdgeId = "";
    this.connectFromEndpoint = null;
    this.drag = null;

    if (options.event && this.canvasWrapEl) {
      const rect = this.canvasWrapEl.getBoundingClientRect();
      this.wordConsolePoint = {
        x: options.event.clientX - rect.left,
        y: options.event.clientY - rect.top,
      };
    }

    if (!this.selectedWordKeys.size) this.wordConsolePoint = null;
    this.canvasWrapEl?.focus?.();
    this.updateWordEndpointClasses();
    this.updateNodeSelectionClasses();
    if (previousEdgeKey) this.renderEdges();
    else this.updateEdgeVisualStates();
    this.renderInspector();
    this.renderWordConsole();
  }

  clearWordSelection(options = {}) {
    const hadSelection = Boolean(this.selectedWordKeys?.size);
    this.selectedWordKeys = new Set();
    this.wordConsolePoint = null;
    if (options.render === false) return hadSelection;
    this.updateWordEndpointClasses();
    this.renderWordConsole();
    return hadSelection;
  }

  closeInlineEditor(commit = true) {
    if (!this.inlineEditor) return false;
    const editor = this.inlineEditor;
    this.inlineEditor = null;
    editor.finish(commit);
    return true;
  }

  isDoublePointerDown(event, key) {
    const now = Date.now();
    const last = this.lastPointerDown;
    const distance = last ? Math.hypot(event.clientX - last.clientX, event.clientY - last.clientY) : Infinity;
    const isDouble = event.detail >= 2 || (last?.key === key && now - last.time <= 450 && distance <= 8);
    this.lastPointerDown = {
      key,
      time: now,
      clientX: event.clientX,
      clientY: event.clientY,
    };
    return Boolean(isDouble);
  }

  clearSelection() {
    const hadSelection = Boolean(
      this.selectedCount()
      || this.selectedNodeId
      || this.selectedEdgeId
      || this.connectFromEndpoint
      || this.selectedWordKeys?.size,
    );
    if (!hadSelection) return false;
    const previousWordSelectionSize = this.selectedWordKeys?.size || 0;
    const previousConnection = normalizeEndpoint(this.connectFromEndpoint);
    const previousEdgeKey = Array.from(this.selectedEdgeIdSet()).sort().join("|");
    this.closeInlineEditor(true);
    this.selectedNodeIds = new Set();
    this.selectedEdgeIds = new Set();
    this.selectedWordKeys = new Set();
    this.selectedNodeId = "";
    this.selectedEdgeId = "";
    this.connectFromEndpoint = null;
    this.wordConsolePoint = null;
    this.drag = null;
    const connectionTouchesText = previousConnection?.type === "text" || previousConnection?.type === "text-range";
    if (previousWordSelectionSize || connectionTouchesText) this.updateWordEndpointClasses();
    this.updateNodeSelectionClasses();
    if (previousEdgeKey) this.renderEdges();
    else this.updateEdgeVisualStates();
    this.renderInspector();
    this.renderWordConsole();
    return hadSelection;
  }

  startPan(event) {
    event.preventDefault();
    event.stopPropagation();
    this.drag = {
      type: "pan",
      startClientX: event.clientX,
      startClientY: event.clientY,
      startX: this.state.viewport.x,
      startY: this.state.viewport.y,
    };
    this.capturePointer(event, this.canvasWrapEl);
  }

  onNodePointerDown(event, node) {
    if (event.button === 1) {
      this.startPan(event);
      return;
    }

    if (event.button !== 0 || isTextInputTarget(event)) return;

    if (isConnectionClick(event)) {
      event.preventDefault();
      event.stopPropagation();
      const selectedRange = this.selectedWordRangeEndpoint();
      const card = cardEndpoint(node.id);
      if (!this.connectFromEndpoint && selectedRange && selectedRange.nodeId !== node.id) {
        const added = this.addConnectionEdge(selectedRange, card);
        this.selectedWordKeys = new Set();
        this.wordConsolePoint = null;
        this.renderNodes();
        this.renderEdges();
        this.renderInspector();
        this.renderWordConsole();
        if (added) this.requestSave();
        return;
      }
      this.handleConnectEndpoint(card);
      return;
    }

    if (isMultiSelectClick(event)) {
      event.preventDefault();
      event.stopPropagation();
      this.drag = null;
      this.toggleElementSelection({ nodeId: node.id });
      return;
    }

    if (this.isDoublePointerDown(event, `node:${node.id}`)) {
      this.onNodeDoubleClick(event, node);
      return;
    }

    event.stopPropagation();
    const movingSelectedNodes = this.isNodeSelected(node.id);
    if (!movingSelectedNodes) this.selectNode(node.id);

    const world = this.eventToWorld(event);
    const nodeIds = movingSelectedNodes ? Array.from(this.selectedNodeIds) : [node.id];
    this.drag = {
      type: "node",
      nodeId: node.id,
      startX: world.x,
      startY: world.y,
      nodes: nodeIds
        .map((id) => this.state.nodes.find((candidate) => candidate.id === id))
        .filter(Boolean)
        .map((candidate) => ({ id: candidate.id, node: candidate, x: candidate.x, y: candidate.y })),
    };
    this.capturePointer(event, event.currentTarget);
  }

  onNodeDoubleClick(event, node) {
    if (event.button !== 0 || isTextInputTarget(event)) return;
    if (event.target?.closest?.(".analysis-card-resize, .analysis-card-open-note")) return;

    if (node.liveNote) {
      this.openLiveNotePicker(node);
      return;
    }

    const edge = this.edgeAtPoint(this.eventToWorld(event));
    if (edge) {
      this.beginEdgeLabelEdit(event, edge);
      return;
    }

    const word = event.target?.closest?.(".analysis-card-word");
    const part = word?.dataset?.part === "title" || event.target?.closest?.(".analysis-card-title") ? "title" : "body";
    this.beginNodeTextEdit(event, node, part);
  }

  onTextEndpointPointerDown(event, endpoint) {
    if (event.button === 1) {
      this.startPan(event);
      return;
    }

    if (event.button !== 0) return;

    if (isConnectionClick(event)) {
      this.startWordConnectionDrag(event, endpoint);
      return;
    }

    const normalized = normalizeEndpoint(endpoint);
    const node = normalized ? this.nodeById(normalized.nodeId) : null;
    if (this.isReadOnlyTextEndpoint(normalized)) {
      if (isMultiSelectClick(event)) {
        this.startWordSelectionDrag(event, endpoint);
      }
      return;
    }

    const format = normalized?.type === "text" ? node?.wordFormats?.[wordLocalKey(normalized.part, normalized.wordIndex)] : null;
    if (format?.link && !event.altKey && !isConnectionClick(event) && !isMultiSelectClick(event)) {
      event.preventDefault();
      event.stopPropagation();
      this.openWikilink(format.link);
      return;
    }

    if (isMultiSelectClick(event)) {
      this.startWordSelectionDrag(event, endpoint);
      return;
    }

    if (!event.altKey) return;

    event.preventDefault();
    event.stopPropagation();
    this.closeInlineEditor(true);
    this.selectWordEndpoint(endpoint, { event });
  }

  onResizePointerDown(event, node, handle = "se") {
    if (event.button === 1) {
      this.startPan(event);
      return;
    }

    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.closeInlineEditor(true);
    this.selectNode(node.id);
    const world = this.eventToWorld(event);
    node.manualSize = true;
    node.updated = nowIso();
    this.drag = {
      type: "resize",
      nodeId: node.id,
      node,
      handle,
      startX: world.x,
      startY: world.y,
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
    };
    this.capturePointer(event, event.currentTarget);
  }

  onEdgeAnchorPointerDown(event, edge, side) {
    if (event.button === 1) {
      this.startPan(event);
      return;
    }
    if (event.button !== 0) return;

    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    this.closeInlineEditor(true);
    this.selectEdge(edge.id);
    this.drag = {
      type: "edge-anchor",
      edgeId: edge.id,
      edge,
      side: side === "from" ? "from" : "to",
    };
    this.applyEdgeAnchorDrag(event);
    this.capturePointer(event, event.currentTarget);
    this.capturePointer(event, this.canvasWrapEl);
  }

  onCanvasPointerDown(event) {
    if (event.button === 1 && !event.target?.closest?.(".analysis-canvas-inspector")) {
      this.startPan(event);
      return;
    }

    if (event.button !== 0 || isTextInputTarget(event)) return;
    const background = event.target === this.canvasWrapEl || event.target === this.planeEl || event.target === this.nodeLayerEl || event.target === this.edgeSvgEl;
    if (!background) return;

    const edge = this.edgeAtPoint(this.eventToWorld(event));
    if (edge && this.isDoublePointerDown(event, `edge:${edge.id}`)) {
      this.beginEdgeLabelEdit(event, edge);
      return;
    }

    if (edge && this.selectEdgeAtEvent(event, edge)) return;

    if (this.isDoublePointerDown(event, "canvas")) {
      this.onCanvasDoubleClick(event);
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    this.clearSelection();

    this.drag = {
      type: "box-select",
      startClientX: event.clientX,
      startClientY: event.clientY,
      currentClientX: event.clientX,
      currentClientY: event.clientY,
      didMove: false,
    };
    this.capturePointer(event, this.canvasWrapEl);
  }

  onCanvasDoubleClick(event) {
    if (event.button !== 0 || isTextInputTarget(event)) return;
    const edge = this.edgeAtPoint(this.eventToWorld(event));
    if (edge) {
      this.beginEdgeLabelEdit(event, edge);
      return;
    }

    const background = event.target === this.canvasWrapEl || event.target === this.planeEl || event.target === this.nodeLayerEl || event.target === this.edgeSvgEl;
    if (!background) return;

    event.preventDefault();
    this.drag = null;
    const point = this.eventToWorld(event);
    const min = nodeMinSize({});
    const node = this.addBlankCard(point.x - min.width / 2, point.y - min.height / 2);
    this.beginNodeTextEdit(event, node, "body");
  }

  onCanvasKeyDown(event) {
    if (event.target?.closest?.(".analysis-inline-editor") && event.key !== "Escape") return;

    const key = event.key?.toLowerCase?.() || "";
    if ((event.ctrlKey || event.metaKey) && key === "f" && !event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      this.toggleSearchBar(true);
      return;
    }
    const isUndoRedo = (event.ctrlKey || event.metaKey)
      && !event.altKey
      && (key === "z" || key === "y");
    if (isUndoRedo && this.hasCanvasKeyboardFocus(event)) {
      const direction = key === "y" || (key === "z" && event.shiftKey) ? 1 : -1;
      this.handleHistoryShortcut(direction, event);
      return;
    }

    if (event.key === "Escape" && this.handleEscapeShortcut(event)) return;

    if (isTextInputTarget(event)) return;
    const layerAction = this.layerShortcutAction(event);
    if (layerAction && this.hasKeyboardContext(event)) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      this.layerSelectedNodes(layerAction);
      return;
    }

    if (event.key !== "Delete" && event.key !== "Backspace") return;
    if (!this.selectedCount() && !this.selectedNodeId && !this.selectedEdgeId) return;
    if (!this.hasKeyboardContext(event)) return;

    event.preventDefault();
    event.stopPropagation();
    this.deleteSelected();
  }

  onCanvasKeyUp(event) {
    if (event.key !== "Escape") return;
    if (!this.shouldTrapEscape(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
  }

  onGlobalEscapeEvent(event) {
    if (event?.key !== "Escape") return;
    if (!this.shouldTrapEscape(event)) return;
    this.handleEscapeShortcut(event, { force: true });
  }

  handleEscapeShortcut(event, options = {}) {
    if (event?.key && event.key !== "Escape") return false;
    if (!options.force && !this.shouldTrapEscape(event)) return false;

    event?.preventDefault?.();
    event?.stopPropagation?.();
    event?.stopImmediatePropagation?.();

    if (this.searchBarEl?.style?.display !== "none") {
      this.closeSearchBar();
    } else if (this.activeImageSuggest?.isVisible?.()) {
      this.activeImageSuggest.close();
    } else if (this.inlineEditor) {
      this.closeInlineEditor(false);
    } else if (!this.clearSelection()) {
      this.connectFromEndpoint = null;
      this.drag = null;
      this.renderNodes();
      this.renderEdges();
    }

    this.scheduleEscapeViewRestore();
    this.canvasWrapEl?.focus?.({ preventScroll: true });
    return true;
  }

  scheduleEscapeViewRestore() {
    const leaf = this.leaf;
    const filePath = this.filePath;
    if (!leaf || !filePath) return;
    if (this.escapeRestoreTimer) window.clearTimeout(this.escapeRestoreTimer);
    this.escapeRestorePending = true;
    this.escapeRestoreTimer = window.setTimeout(() => {
      this.escapeRestoreTimer = null;
      this.escapeRestorePending = false;
      const currentView = leaf.view;
      if (currentView === this || currentView?.getViewType?.() === VIEW_TYPE) return;
      leaf.setViewState({
        type: VIEW_TYPE,
        state: { file: filePath },
        active: true,
      }).catch?.((error) => {
        console.warn("Analysis Canvas could not restore view after Escape", error);
      });
    }, 0);
  }

  shouldTrapEscape(event) {
    if (this.isExternalUiEvent(event)) return false;
    if (!this.rootEl?.isConnected) return false;
    if (this.hasKeyboardContext(event)) return true;

    const activeLeafView = this.app.workspace.activeLeaf?.view;
    if (activeLeafView === this) return true;

    const activeElement = document.activeElement;
    if (activeElement instanceof Node && this.rootEl.contains(activeElement)) return true;

    const target = event?.target;
    if (target instanceof Node && this.rootEl.contains(target)) return true;

    return this.containerEl?.isConnected === true
      && this.containerEl.getClientRects?.().length > 0;
  }

  isExternalUiEvent(event) {
    const target = event?.target;
    if (!(target instanceof Node)) return false;
    if (this.rootEl?.contains(target)) return false;
    return Boolean(target.closest?.(
      ".modal-container, .modal, .suggestion-container, .menu, .popover, .prompt, .notice-container",
    ));
  }

  hasKeyboardContext(event) {
    if (this.app.workspace.activeLeaf?.view === this) return true;
    const target = event.target;
    if (target instanceof Node && this.rootEl?.contains(target)) return true;
    if (document.activeElement && this.rootEl?.contains(document.activeElement)) return true;
    return false;
  }

  isEditableKeyTarget(event) {
    const target = event.target;
    return Boolean(target?.closest?.("input, textarea, select, [contenteditable='true']"));
  }

  hasCanvasKeyboardFocus(event) {
    const target = event.target;
    const targetInCanvas = target instanceof Node && this.rootEl?.contains(target);
    const activeInCanvas = document.activeElement && this.rootEl?.contains(document.activeElement);
    if (targetInCanvas || activeInCanvas) return true;
    if (target instanceof Node && !targetInCanvas && isTextInputTarget(event)) return false;
    if (this.app.workspace.activeLeaf?.view === this) return true;
    return false;
  }

  handleHistoryShortcut(direction, event) {
    if (event && this.isEditableKeyTarget(event)) return true;
    event?.preventDefault?.();
    event?.stopPropagation?.();
    event?.stopImmediatePropagation?.();
    this.stepHistory(direction);
    this.canvasWrapEl?.focus?.();
    return false;
  }

  onPointerMove(event) {
    if (!this.drag) return;

    if (this.drag.type === "word-connect") {
      this.drag.didMove = this.drag.didMove
        || Math.hypot(event.clientX - this.drag.startClientX, event.clientY - this.drag.startClientY) > 3;
      const endpoint = this.wordEndpointFromElement(document.elementFromPoint(event.clientX, event.clientY));
      if (endpoint) this.addWordConnectionDragTarget(endpoint);
      return;
    }

    if (this.drag.type === "word-select") {
      this.drag.didMove = this.drag.didMove
        || Math.hypot(event.clientX - this.drag.startClientX, event.clientY - this.drag.startClientY) > 3;
      const endpoint = this.wordEndpointFromElement(document.elementFromPoint(event.clientX, event.clientY));
      if (endpoint && this.addWordEndpointToSelection(endpoint, { render: false })) {
        this.updateWordEndpointClasses();
        this.updateNodeSelectionClasses();
        this.updateEdgeVisualStates();
      }
      return;
    }

    if (this.drag.type === "pan") {
      this.state.viewport.x = this.drag.startX + event.clientX - this.drag.startClientX;
      this.state.viewport.y = this.drag.startY + event.clientY - this.drag.startClientY;
      this.applyViewport();
      this.requestSave({ history: false });
      return;
    }

    if (this.drag.type === "box-select") {
      this.drag.currentClientX = event.clientX;
      this.drag.currentClientY = event.clientY;
      this.drag.didMove = this.drag.didMove
        || Math.hypot(event.clientX - this.drag.startClientX, event.clientY - this.drag.startClientY) > 4;
      this.updateSelectionBox();
      return;
    }

    if (this.drag.type === "edge-anchor") {
      this.applyEdgeAnchorDrag(event);
      return;
    }

    const node = this.drag.node || this.state.nodes.find((candidate) => candidate.id === this.drag.nodeId);
    if (!node) return;
    const world = this.eventToWorld(event);

    if (this.drag.type === "node") {
      const dx = world.x - this.drag.startX;
      const dy = world.y - this.drag.startY;
      (this.drag.nodes || []).forEach((item) => {
        const movingNode = item.node || this.state.nodes.find((candidate) => candidate.id === item.id);
        if (!movingNode) return;
        movingNode.x = item.x + dx;
        movingNode.y = item.y + dy;
        movingNode.updated = nowIso();
        this.updateNodePosition(movingNode);
      });
      this.scheduleUpdateEdgesForNodeIds((this.drag.nodes || []).map((item) => item.id));
      this.requestSave({ history: false });
      return;
    }

    if (this.drag.type === "resize") {
      const dx = world.x - this.drag.startX;
      const dy = world.y - this.drag.startY;
      const handle = this.drag.handle || "se";
      const min = nodeResizeMinSize(node);
      const max = nodeResizeMaxSize(node);
      let nextX = this.drag.x;
      let nextY = this.drag.y;
      let nextWidth = this.drag.width;
      let nextHeight = this.drag.height;

      if (handle.includes("e")) {
        nextWidth = clamp(this.drag.width + dx, min.width, max.width);
      }

      if (handle.includes("s")) {
        nextHeight = clamp(this.drag.height + dy, min.height, max.height);
      }

      if (handle.includes("w")) {
        nextWidth = clamp(this.drag.width - dx, min.width, max.width);
        nextX = this.drag.x + this.drag.width - nextWidth;
      }

      if (handle.includes("n")) {
        nextHeight = clamp(this.drag.height - dy, min.height, max.height);
        nextY = this.drag.y + this.drag.height - nextHeight;
      }

      node.x = nextX;
      node.y = nextY;
      node.width = nextWidth;
      node.height = nextHeight;
      node.updated = nowIso();
      this.updateNodePosition(node);
      this.scheduleUpdateEdgesForNodeIds([node.id]);
      this.requestSave({ history: false });
    }
  }

  applyEdgeAnchorDrag(event) {
    if (!this.drag || this.drag.type !== "edge-anchor") return false;
    const edge = this.drag.edge || this.state.edges.find((candidate) => candidate.id === this.drag.edgeId);
    if (!edge) return false;

    const side = this.drag.side === "from" ? "from" : "to";
    const endpoint = normalizeEndpoint(side === "from" ? edge.from : edge.to);
    if (!endpoint || endpoint.type !== "card") return false;

    const world = this.eventToWorld(event);
    const anchor = this.cardAnchorForPoint(endpoint, world);
    if (!anchor) return false;

    if (side === "from") edge.fromAnchor = anchor;
    else edge.toAnchor = anchor;
    if (side === "from") edge.fromAnchorManual = true;
    else edge.toAnchorManual = true;
    edge.updated = nowIso();
    this.scheduleUpdateEdgesById([edge.id]);
    this.requestSave({ history: false });
    return true;
  }

  finishWordConnectionDrag(drag, event = null) {
    const source = normalizeEndpoint(drag?.source);
    const target = normalizeEndpoint(drag?.target);

    if (drag?.mode !== "target" || !target) {
      if (source) {
        const releaseElement = event ? document.elementFromPoint(event.clientX, event.clientY) : null;
        const releaseTarget = normalizeEndpoint(this.connectionEndpointFromElement(releaseElement));
        const releaseIsSourceText = releaseTarget?.type === "text-range"
          && releaseTarget.nodeId === source.nodeId
          && releaseTarget.part === source.part
          && releaseTarget.startWordIndex >= source.startWordIndex
          && releaseTarget.endWordIndex <= source.endWordIndex;
        const releaseIsSourceCard = releaseTarget?.type === "card" && releaseTarget.nodeId === source.nodeId;
        if (releaseTarget && !releaseIsSourceText && !releaseIsSourceCard && !endpointsEqual(source, releaseTarget)) {
          const added = this.addConnectionEdge(source, releaseTarget);
          this.connectFromEndpoint = null;
          this.canvasWrapEl?.focus?.();
          this.renderNodes();
          this.renderEdges();
          this.renderInspector();
          this.renderWordConsole();
          if (added) this.requestSave();
          return;
        }

        this.connectFromEndpoint = source;
        this.selectNode(endpointNodeId(source), { keepConnection: true });
        return;
      }
      this.renderNodes();
      this.renderEdges();
      this.renderInspector();
      this.renderWordConsole();
      return;
    }

    const added = this.addConnectionEdge(source, target);
    this.connectFromEndpoint = null;
    this.canvasWrapEl?.focus?.();
    this.renderNodes();
    this.renderEdges();
    this.renderInspector();
    this.renderWordConsole();
    if (added) this.requestSave();
  }

  onPointerUp(event = null) {
    if (this.drag?.type === "word-connect") {
      const drag = this.drag;
      this.drag = null;
      this.finishWordConnectionDrag(drag, event);
      return;
    }

    if (this.drag?.type === "word-select") {
      const drag = this.drag;
      this.drag = null;
      if (!drag.didMove && drag.startEndpoint && drag.startWasSelected) {
        const key = wordSelectionKey(drag.startEndpoint.nodeId, drag.startEndpoint.part, drag.startEndpoint.wordIndex);
        this.selectedWordKeys.delete(key);
        if (!this.selectedWordKeys.size) this.wordConsolePoint = null;
      }
      this.updateWordEndpointClasses();
      this.updateNodeSelectionClasses();
      this.updateEdgeVisualStates();
      this.renderInspector();
      this.renderWordConsole();
      return;
    }

    if (this.drag?.type === "box-select") {
      this.finishSelectionBox();
      return;
    }

    if (this.drag?.type === "node" || this.drag?.type === "resize" || this.drag?.type === "edge-anchor") {
      this.flushScheduledEdgeUpdates();
      this.requestSave();
    }

    this.drag = null;
  }

  updateSelectionBox() {
    if (!this.selectionBoxEl || !this.drag || this.drag.type !== "box-select") return;
    if (!this.drag.didMove) {
      this.selectionBoxEl.removeClass("is-visible");
      return;
    }

    const rect = this.canvasWrapEl.getBoundingClientRect();
    const left = Math.min(this.drag.startClientX, this.drag.currentClientX) - rect.left;
    const top = Math.min(this.drag.startClientY, this.drag.currentClientY) - rect.top;
    const width = Math.abs(this.drag.currentClientX - this.drag.startClientX);
    const height = Math.abs(this.drag.currentClientY - this.drag.startClientY);
    this.selectionBoxEl.style.left = `${left}px`;
    this.selectionBoxEl.style.top = `${top}px`;
    this.selectionBoxEl.style.width = `${width}px`;
    this.selectionBoxEl.style.height = `${height}px`;
    this.selectionBoxEl.addClass("is-visible");
  }

  finishSelectionBox() {
    const drag = this.drag;
    this.drag = null;
    this.selectionBoxEl?.removeClass("is-visible");
    if (!drag?.didMove) return;

    const start = this.screenPointToWorld(drag.startClientX, drag.startClientY);
    const end = this.screenPointToWorld(drag.currentClientX, drag.currentClientY);
    const bounds = {
      left: Math.min(start.x, end.x),
      right: Math.max(start.x, end.x),
      top: Math.min(start.y, end.y),
      bottom: Math.max(start.y, end.y),
    };

    const nodeIds = this.state.nodes
      .filter((node) => this.rectsIntersect(bounds, {
        left: node.x,
        right: node.x + node.width,
        top: node.y,
        bottom: node.y + node.height,
      }))
      .map((node) => node.id);

    const edgeIds = this.withEndpointBoundsCache(() => this.state.edges
      .filter((edge) => this.edgeIntersectsRect(edge, bounds))
      .map((edge) => edge.id));

    this.selectElements(nodeIds, edgeIds);
  }

  capturePointer(event, element) {
    try {
      element?.setPointerCapture?.(event.pointerId);
    } catch (error) {
      // Pointer capture is best effort inside Obsidian panes.
    }
  }

  onWheel(event) {
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      this.zoomAround(event, event.deltaY > 0 ? 0.92 : 1.08);
      return;
    }

    this.state.viewport.x -= event.deltaX;
    this.state.viewport.y -= event.deltaY;
    this.applyViewport();
    this.requestSave({ history: false });
  }

  onPaste(event) {
    if (event.__analysisCanvasPasteHandled) return;
    if (isTextInputTarget(event)) return;
    if (!this.hasKeyboardContext(event)) return;
    const clipboard = event.clipboardData;
    const canvasPayload = this.readCanvasClipboardPayload(clipboard);
    if (canvasPayload) {
      event.__analysisCanvasPasteHandled = true;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      this.pasteCanvasClipboard(canvasPayload);
      return;
    }

    if (clipboard && clipboardHasImageFile(clipboard)) {
      event.__analysisCanvasPasteHandled = true;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      const files = collectImageFilesFromClipboard(clipboard);
      const point = this.pasteInsertionPoint();
      this.addImageNodesFromFiles(files, point).catch((error) => {
        console.error("Analysis Canvas paste image failed", error);
        new Notice("Could not save pasted image.");
      });
      return;
    }

    const text = clipboard?.getData("text/plain") || "";
    if (!text.trim()) return;
    event.__analysisCanvasPasteHandled = true;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation?.();
    const point = this.pasteInsertionPoint();
    const embeds = parsePureImageEmbeds(text);
    if (embeds.length) {
      this.addImageNodesFromEmbeds(embeds, point, text).catch((error) => {
        console.error("Analysis Canvas paste image embed failed", error);
        new Notice("Could not paste that image embed.");
      });
      return;
    }
    this.addTextAsCards(text, point.x, point.y);
  }

  recordCanvasPointer(event) {
    if (!event || !this.canvasWrapEl) return;
    const target = event.target;
    if (target instanceof Node && !this.canvasWrapEl.contains(target)) return;
    this.lastCanvasPointerClient = {
      clientX: event.clientX,
      clientY: event.clientY,
    };
  }

  pasteInsertionPoint() {
    if (this.lastCanvasPointerClient && this.canvasWrapEl?.isConnected) {
      return this.screenPointToWorld(
        this.lastCanvasPointerClient.clientX,
        this.lastCanvasPointerClient.clientY,
      );
    }
    if (this.lastCanvasPointerWorld) return { ...this.lastCanvasPointerWorld };
    return this.viewportCenterWorld();
  }

  async addImageNodesFromFiles(files, point) {
    if (!files || !files.length) return;
    let offsetX = 0;
    let offsetY = 0;
    let anyAdded = false;
    for (const file of files) {
      if (!file) continue;
      const baseName = file.name ? file.name.replace(/\.[^.]+$/, "") : "";
      const saved = await ensureAttachmentSaved(this.app, file, {
        folder: IMAGE_ATTACHMENT_FOLDER,
        suggestedBaseName: baseName || "pasted-image",
      });
      if (!saved?.tFile) continue;
      const resourcePath = this.app.vault.getResourcePath(saved.tFile);
      const natural = await readImageNaturalSize(resourcePath);
      const fit = fitImageDefaults(natural.width, natural.height, true);
      const x = (point?.x ?? this.viewportCenterWorld().x) - fit.width / 2 + offsetX;
      const y = (point?.y ?? this.viewportCenterWorld().y) - fit.height / 2 + offsetY;
      const node = makeImageNode(x, y, saved.tFile.path, {
        imageWidth: natural.width,
        imageHeight: natural.height,
        width: fit.width,
        height: fit.height,
      });
      this.state.nodes.push(node);
      offsetX += 32;
      offsetY += 32;
      anyAdded = true;
    }
    if (!anyAdded) return;
    this.state.updated = nowIso();
    this.renderNodes();
    this.renderEdges();
    if (this.state.nodes.length) {
      const last = this.state.nodes[this.state.nodes.length - 1];
      this.selectNode(last.id);
    }
    this.requestSave();
  }

  resolveImageEmbedFile(path) {
    const safe = normalizeVaultPath(path || "");
    if (!safe) return null;

    const direct = this.app.vault.getAbstractFileByPath(safe);
    if (direct instanceof TFile && isImageAttachmentPath(direct.path)) return direct;

    const linked = this.app.metadataCache.getFirstLinkpathDest(safe, this.filePath);
    if (linked instanceof TFile && isImageAttachmentPath(linked.path)) return linked;

    return null;
  }

  async addImageNodesFromEmbeds(embeds, point, fallbackText = "") {
    if (!embeds?.length) return false;
    let offsetX = 0;
    let offsetY = 0;
    let added = 0;
    let missing = 0;

    for (const embed of embeds) {
      const file = this.resolveImageEmbedFile(embed.path);
      if (!(file instanceof TFile)) {
        missing += 1;
        continue;
      }

      const resourcePath = this.app.vault.getResourcePath(file);
      const natural = await readImageNaturalSize(resourcePath);
      const fit = fitImageDefaults(natural.width, natural.height, true);
      if (Number.isFinite(embed.width) && embed.width > 0 && natural.width > 0 && natural.height > 0) {
        const width = clamp(Math.round(embed.width), IMAGE_NODE_MIN_WIDTH, 1800);
        fit.width = width;
        fit.height = Math.max(IMAGE_NODE_MIN_HEIGHT, Math.round((natural.height / natural.width) * width) + 8);
      }

      const x = (point?.x ?? this.viewportCenterWorld().x) - fit.width / 2 + offsetX;
      const y = (point?.y ?? this.viewportCenterWorld().y) - fit.height / 2 + offsetY;
      const node = makeImageNode(x, y, file.path, {
        imageWidth: natural.width,
        imageHeight: natural.height,
        width: fit.width,
        height: fit.height,
      });
      this.state.nodes.push(node);
      offsetX += 32;
      offsetY += 32;
      added += 1;
    }

    if (!added) {
      if (fallbackText) this.addTextAsCards(fallbackText, point?.x ?? this.viewportCenterWorld().x, point?.y ?? this.viewportCenterWorld().y);
      new Notice("Could not resolve that image embed.");
      return false;
    }

    this.state.updated = nowIso();
    this.renderNodes();
    this.renderEdges();
    const last = this.state.nodes[this.state.nodes.length - 1];
    if (last) this.selectNode(last.id);
    this.requestSave();
    if (missing) new Notice(`Pasted ${added} image${added === 1 ? "" : "s"}; ${missing} embed${missing === 1 ? "" : "s"} could not be resolved.`);
    return true;
  }

  zoomAround(event, factor) {
    const before = this.eventToWorld(event);
    this.state.viewport.zoom = clamp(this.state.viewport.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const rect = this.canvasWrapEl.getBoundingClientRect();
    this.state.viewport.x = event.clientX - rect.left - before.x * this.state.viewport.zoom;
    this.state.viewport.y = event.clientY - rect.top - before.y * this.state.viewport.zoom;
    this.applyViewport();
    this.requestSave({ history: false });
  }

  applyViewport() {
    const viewport = this.state.viewport || { x: 0, y: 0, zoom: 1 };
    viewport.zoom = clamp(viewport.zoom || 1, MIN_ZOOM, MAX_ZOOM);
    this.planeEl.style.setProperty("--analysis-inverse-zoom", String(1 / viewport.zoom));
    this.planeEl.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`;
  }

  beginNodeTextEdit(event, node, requestedPart = "body") {
    event.preventDefault();
    event.stopPropagation();
    this.closeInlineEditor(true);

    this.selectNode(node.id);
    const card = this.nodeElById.get(node.id);
    if (!card) return;
    if (node.type === "image") return;

    const part = requestedPart === "title" && node.title ? "title" : "body";
    if (part === "body") {
      this.beginNodeBodyEdit(node, card);
      return;
    }
    this.beginNodeTitleEdit(node, card);
  }

  beginNodeTitleEdit(node, card) {
    const target = card.querySelector(".analysis-card-title");
    if (!target) return;

    const original = node.title || "";
    const titleInput = createEl("input", "analysis-inline-editor analysis-node-inline-editor analysis-title-inline-editor");
    titleInput.type = "text";
    titleInput.value = original;
    titleInput.spellcheck = false;
    titleInput.autocomplete = "off";
    this.clearRenderedWordsForNodePart(node.id, "title");
    target.replaceChildren(titleInput);
    target.addClass("is-inline-editing-target");
    card.addClass("is-inline-editing");

    let finished = false;
    const finish = (commit) => {
      if (finished) return;
      finished = true;
      const value = titleInput.value;
      titleInput.remove();
      if (!commit) {
        node.title = original;
      } else {
        this.remapNodeTextAnchors(node, "title", original, value);
        node.title = value;
        this.autoSizeTitleEditorNode(node, null);
      }
      node.updated = nowIso();
      this.renderNodes();
      this.renderEdges();
      this.renderInspector();
      this.requestSave({ history: commit });
    };

    this.inlineEditor = { finish };
    this.renderEdges();
    ["beforeinput", "input", "keyup", "keypress"].forEach((type) => {
      titleInput.addEventListener(type, (editorEvent) => editorEvent.stopPropagation());
    });
    titleInput.addEventListener("keydown", (keyEvent) => {
      keyEvent.stopPropagation();
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        this.closeInlineEditor(false);
      } else if (keyEvent.key === "Enter" && (keyEvent.metaKey || keyEvent.ctrlKey)) {
        keyEvent.preventDefault();
        this.closeInlineEditor(true);
      }
    });
    titleInput.addEventListener("blur", () => this.closeInlineEditor(true));
    window.setTimeout(() => {
      titleInput.focus();
      const end = titleInput.value.length;
      titleInput.setSelectionRange(end, end);
    });
  }

  beginNodeBodyEdit(node, card) {
    const target = card.querySelector(".analysis-card-body");
    if (!target) return;

    const original = node.body || "";
    target.replaceChildren();
    target.addClass("is-inline-editing-target");
    target.addClass("analysis-wysiwyg-target");
    card.addClass("is-inline-editing");

    const editor = createEl("div", "analysis-inline-editor analysis-wysiwyg-editor");
    editor.contentEditable = "true";
    editor.spellcheck = true;
    const resolveUrl = (path) => this.resolveImageResourcePath(path);
    editor.append(embedDomFromMarkdown(original, resolveUrl));
    target.append(editor);
    this.assignInlineImageKeys(editor, node);

    const suggest = new ImageEmbedSuggest(this.app, editor, {
      folder: IMAGE_ATTACHMENT_FOLDER,
      onPick: (file) => this.replaceEmbedTriggerWithImage(editor, file),
    });
    this.activeImageSuggest = suggest;

    let finished = false;
    let lastSerialized = original;
    const anchorSnapshot = this.snapshotTextAnchors(node);

    const sync = (options = {}) => {
      const value = markdownFromEmbedDom(editor);
      if (value === lastSerialized && options.force !== true) return value;
      this.assignInlineImageKeys(editor, node);
      this.pruneInlineImageLinks(node, editor);
      this.remapNodeTextAnchors(node, "body", lastSerialized, value);
      lastSerialized = value;
      node.body = value;
      node.updated = nowIso();
      if (this.autoSizeNode(node, { keepCenter: true })) {
        this.scheduleUpdateEdgesForNodeIds([node.id]);
      }
      this.renderInspector();
      this.requestSave({ history: false });
      return value;
    };

    const finish = (commit) => {
      if (finished) return;
      finished = true;
      suggest.detach();
      if (this.activeImageSuggest === suggest) this.activeImageSuggest = null;
      if (this.activeBodyEditor?.editor === editor) this.activeBodyEditor = null;
      const value = markdownFromEmbedDom(editor);
      editor.remove();
      target.removeClass("is-inline-editing-target");
      target.removeClass("analysis-wysiwyg-target");
      card.removeClass("is-inline-editing");
      if (!commit) {
        node.body = original;
        this.restoreTextAnchors(node, anchorSnapshot);
      } else {
        this.remapNodeTextAnchors(node, "body", lastSerialized, value);
        node.body = value;
      }
      node.updated = nowIso();
      this.renderNodes();
      this.renderEdges();
      this.renderInspector();
      this.requestSave({ history: commit });
    };

    this.inlineEditor = { finish };
    this.activeBodyEditor = { editor, node, sync };
    this.renderEdges();

    editor.addEventListener("input", () => {
      const converted = this.tryAutoConvertEmbeds(editor);
      sync({ force: converted });
      suggest.handleInput();
    });

    editor.addEventListener("keydown", (keyEvent) => {
      if (suggest.handleKeyDown(keyEvent)) return;
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        this.closeInlineEditor(false);
        return;
      }
      if (keyEvent.key === "Enter" && (keyEvent.metaKey || keyEvent.ctrlKey)) {
        keyEvent.preventDefault();
        this.closeInlineEditor(true);
      }
    });

    editor.addEventListener("blur", () => {
      window.setTimeout(() => {
        if (suggest.isVisible()) return;
        if (document.activeElement === editor || editor.contains(document.activeElement)) return;
        if (document.activeElement && this.inspectorEl?.contains(document.activeElement)) return;
        this.closeInlineEditor(true);
      }, 0);
    });

    editor.addEventListener("paste", (pasteEvent) => {
      const clipboard = pasteEvent.clipboardData;
      if (!clipboard) return;
      if (clipboardHasImageFile(clipboard)) {
        pasteEvent.preventDefault();
        const files = collectImageFilesFromClipboard(clipboard);
        this.handleEditorImageFiles(editor, files, sync).catch((error) => {
          console.error("Analysis Canvas paste image failed", error);
        });
        return;
      }
      const text = clipboard.getData("text/plain") || "";
      if (!text) return;
      pasteEvent.preventDefault();
      this.insertTextAtSelection(editor, text);
      sync();
      suggest.handleInput();
    });

    editor.addEventListener("click", (clickEvent) => {
      const img = clickEvent.target instanceof HTMLImageElement ? clickEvent.target : null;
      if (img && img.classList.contains("analysis-inline-image-edit")) {
        this.selectInlineImage(editor, img, sync, node);
      } else {
        this.deselectInlineImages(editor);
      }
    });

    this.attachInlineImageHandles(editor, sync, node);

    window.setTimeout(() => {
      editor.focus();
      this.placeCaretAtEnd(editor);
    });
  }

  editorCaretLineIndex(editor) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount || !editor) return 0;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return 0;
    let lineIndex = 0;
    let found = false;
    const walk = (node) => {
      if (found) return;
      node.childNodes.forEach((child) => {
        if (found) return;
        if (child === range.startContainer) {
          if (child.nodeType === Node.TEXT_NODE) {
            lineIndex += (child.nodeValue || "").slice(0, range.startOffset).split("\n").length - 1;
          }
          found = true;
          return;
        }
        if (child.nodeType === Node.TEXT_NODE) {
          lineIndex += (child.nodeValue || "").split("\n").length - 1;
          return;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) return;
        const tag = child.tagName ? child.tagName.toUpperCase() : "";
        if (tag === "BR") {
          lineIndex += 1;
          return;
        }
        if (child.classList?.contains("analysis-inline-image-controls")) return;
        if (child.contains?.(range.startContainer)) {
          walk(child);
        }
      });
    };
    walk(editor);
    return Math.max(0, lineIndex);
  }

  toggleCurrentEditorLineCenter(editor, node, sync) {
    if (!editor || !node) return;
    const lineIndex = this.editorCaretLineIndex(editor);
    const alignments = normalizeLineAlignments(node.lineAlignments);
    const key = String(lineIndex);
    const nextCentered = alignments[key] !== "center";
    if (nextCentered) alignments[key] = "center";
    else delete alignments[key];
    node.lineAlignments = alignments;
    try {
      document.execCommand?.(nextCentered ? "justifyCenter" : "justifyLeft", false, null);
    } catch (error) {
      // Browser editing commands are best-effort; persisted metadata is authoritative.
    }
    if (typeof sync === "function") sync({ force: true });
  }

  resolveImageResourcePath(path) {
    const safe = normalizeVaultPath(path || "");
    if (!safe) return "";
    const file = this.app.vault.getAbstractFileByPath(safe);
    if (!(file instanceof TFile)) return "";
    return this.app.vault.getResourcePath(file);
  }

  assignInlineImageKeys(editor, node) {
    if (!editor) return;
    const counts = {};
    editor.querySelectorAll(".analysis-inline-image-edit").forEach((img) => {
      const path = normalizeVaultPath(img.dataset.embedPath || "");
      if (!path) return;
      counts[path] = (counts[path] || 0) + 1;
      const key = inlineImageKey(path, counts[path]);
      const endpoint = inlineImageEndpoint(node?.id || "", path, counts[path]);
      img.dataset.embedKey = key;
      img.dataset.embedOccurrence = String(counts[path]);
      if (endpoint.nodeId) {
        img.dataset.anchorKey = endpointKey(endpoint);
        img.dataset.nodeId = endpoint.nodeId;
      }
      this.applyInlineImageAlignmentPreview(img, node?.inlineImageAlignments?.[key] || "");
      const link = node?.inlineImageLinks?.[key] || "";
      if (link) {
        img.dataset.link = link;
        img.title = `Linked: ${wikilinkLabel(link) || link}`;
        img.addClass("has-note-link");
      } else {
        delete img.dataset.link;
        img.title = "";
        img.removeClass("has-note-link");
      }
    });
  }

  pruneInlineImageLinks(node, editor) {
    if (!node) return;
    const links = normalizeInlineImageLinks(node.inlineImageLinks);
    const visibleKeys = new Set(Array.from(editor?.querySelectorAll?.(".analysis-inline-image-edit") || [])
      .map((img) => img.dataset.embedKey)
      .filter(Boolean));
    Object.keys(links).forEach((key) => {
      if (!visibleKeys.has(key)) delete links[key];
    });
    node.inlineImageLinks = links;
  }

  tryAutoConvertEmbeds(editor) {
    if (!editor) return false;
    let convertedAny = false;
    let iterations = 0;
    while (iterations++ < 64) {
      if (!this._convertNextEmbed(editor)) break;
      convertedAny = true;
    }
    return convertedAny;
  }

  _convertNextEmbed(editor) {
    const selection = window.getSelection?.();
    const range = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
    const caretContainer = range && editor.contains(range.startContainer) ? range.startContainer : null;
    const caretOffset = range ? range.startOffset : 0;

    const textNodes = [];
    const walk = (node) => {
      node.childNodes.forEach((child) => {
        if (child.nodeType === Node.TEXT_NODE) {
          textNodes.push(child);
          return;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) return;
        if (child.tagName && child.tagName.toUpperCase() === "IMG") return;
        walk(child);
      });
    };
    walk(editor);

    for (const textNode of textNodes) {
      const text = textNode.nodeValue || "";
      if (!text) continue;
      INLINE_EMBED_REGEX.lastIndex = 0;
      const match = INLINE_EMBED_REGEX.exec(text);
      if (!match) continue;
      const matchStart = match.index;
      const matchEnd = match.index + match[0].length;
      if (textNode === caretContainer && caretOffset > matchStart && caretOffset < matchEnd) continue;

      const path = (match[1] || "").trim();
      if (!path) continue;
      const safePath = normalizeVaultPath(path);
      const file = this.app.vault.getAbstractFileByPath(safePath);
      if (!(file instanceof TFile)) continue;

      const widthRaw = match[2];
      const width = widthRaw ? Number(widthRaw) : 0;
      const before = text.slice(0, matchStart);
      const after = text.slice(matchEnd);
      const parent = textNode.parentNode;
      if (!parent) continue;

      textNode.nodeValue = before;
      const img = document.createElement("img");
      img.className = "analysis-inline-image analysis-inline-image-edit";
      img.alt = file.basename || "image";
      img.draggable = false;
      img.contentEditable = "false";
      img.dataset.embedPath = file.path;
      img.src = this.app.vault.getResourcePath(file);
      if (Number.isFinite(width) && width > 0) {
        img.style.width = `${Math.round(width)}px`;
        img.dataset.embedWidth = String(Math.round(width));
      }
      parent.insertBefore(img, textNode.nextSibling);

      let tail = null;
      if (after) {
        tail = document.createTextNode(after);
        parent.insertBefore(tail, img.nextSibling);
      }

      const wasNearCaret = textNode === caretContainer && caretOffset >= matchEnd;
      if (wasNearCaret) {
        const newRange = document.createRange();
        if (tail) {
          newRange.setStart(tail, Math.max(0, caretOffset - matchEnd));
        } else {
          newRange.setStartAfter(img);
        }
        newRange.collapse(true);
        const sel = window.getSelection?.();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(newRange);
        }
      }
      this.assignInlineImageKeys(editor, this.selectedNode());
      return true;
    }

    return false;
  }

  placeCaretAtEnd(editor) {
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection?.();
    if (!selection) return;
    selection.removeAllRanges();
    selection.addRange(range);
  }

  insertTextAtSelection(editor, text) {
    if (!editor) return;
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount) {
      appendTextToEditable(editor, text);
      this.placeCaretAtEnd(editor);
      return;
    }
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) {
      this.placeCaretAtEnd(editor);
      this.insertTextAtSelection(editor, text);
      return;
    }
    range.deleteContents();
    const fragment = document.createDocumentFragment();
    appendTextToEditable(fragment, text);
    range.insertNode(fragment);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  insertImageAtSelection(editor, file, options = {}) {
    if (!editor || !file) return null;
    const path = file.path || options.path || "";
    if (!path) return null;
    const img = document.createElement("img");
    img.className = "analysis-inline-image analysis-inline-image-edit";
    img.alt = file.basename || "image";
    img.draggable = false;
    img.contentEditable = "false";
    img.dataset.embedPath = path;
    if (options.width && Number(options.width) > 0) {
      img.style.width = `${Math.round(Number(options.width))}px`;
      img.dataset.embedWidth = String(Math.round(Number(options.width)));
    }
    img.src = this.app.vault.getResourcePath(file);

    const selection = window.getSelection?.();
    if (selection && selection.rangeCount) {
      const range = selection.getRangeAt(0);
      if (editor.contains(range.commonAncestorContainer)) {
        range.deleteContents();
        range.insertNode(img);
        const after = document.createRange();
        after.setStartAfter(img);
        after.collapse(true);
        selection.removeAllRanges();
        selection.addRange(after);
        return img;
      }
    }
    editor.append(img);
    this.placeCaretAtEnd(editor);
    return img;
  }

  async handleEditorImageFiles(editor, files, sync) {
    if (!editor || !files || !files.length) return;
    const sorted = Array.from(files);
    for (const file of sorted) {
      if (!file) continue;
      const baseName = file.name ? file.name.replace(/\.[^.]+$/, "") : "";
      const saved = await ensureAttachmentSaved(this.app, file, {
        folder: IMAGE_ATTACHMENT_FOLDER,
        suggestedBaseName: baseName || "pasted-image",
      });
      if (!saved?.tFile) continue;
      const inserted = this.insertImageAtSelection(editor, saved.tFile, { width: INLINE_IMAGE_DEFAULT_WIDTH });
      if (inserted) {
        inserted.dataset.embedWidth = String(INLINE_IMAGE_DEFAULT_WIDTH);
        inserted.style.width = `${INLINE_IMAGE_DEFAULT_WIDTH}px`;
      }
    }
    if (typeof sync === "function") sync({ force: true });
  }

  replaceEmbedTriggerWithImage(editor, file) {
    if (!editor || !file) return;
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE) return;
    const text = node.nodeValue || "";
    const triggerIndex = text.lastIndexOf("![[", range.startOffset);
    if (triggerIndex < 0) return;
    const before = text.slice(0, triggerIndex);
    const after = text.slice(range.startOffset);
    node.nodeValue = before;
    const img = document.createElement("img");
    img.className = "analysis-inline-image analysis-inline-image-edit";
    img.alt = file.basename || "image";
    img.draggable = false;
    img.contentEditable = "false";
    img.dataset.embedPath = file.path;
    img.dataset.embedWidth = String(INLINE_IMAGE_DEFAULT_WIDTH);
    img.style.width = `${INLINE_IMAGE_DEFAULT_WIDTH}px`;
    img.src = this.app.vault.getResourcePath(file);
    if (node.parentNode) {
      node.parentNode.insertBefore(img, node.nextSibling);
      if (after) {
        const tail = document.createTextNode(after);
        node.parentNode.insertBefore(tail, img.nextSibling);
        const tailRange = document.createRange();
        tailRange.setStart(tail, 0);
        tailRange.collapse(true);
        selection.removeAllRanges();
        selection.addRange(tailRange);
      } else {
        const after2 = document.createRange();
        after2.setStartAfter(img);
        after2.collapse(true);
        selection.removeAllRanges();
        selection.addRange(after2);
      }
    }
    editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
  }

  selectInlineImage(editor, img, sync = null, node = null) {
    if (!editor || !img) return;
    this.deselectInlineImages(editor);
    this.assignInlineImageKeys(editor, node || this.selectedNode());
    img.classList.add("is-selected");
    this.showInlineImageControls(editor, img, sync, node || this.selectedNode());
  }

  deselectInlineImages(editor) {
    if (!editor) return;
    editor.querySelectorAll(".analysis-inline-image-controls").forEach((controls) => controls.remove());
    editor.querySelectorAll(".analysis-inline-image.is-selected").forEach((img) => {
      img.classList.remove("is-selected");
    });
  }

  showInlineImageControls(editor, img, sync, node) {
    if (!editor || !img) return;
    editor.querySelectorAll(".analysis-inline-image-controls").forEach((controls) => controls.remove());
    this.assignInlineImageKeys(editor, node);
    const key = img.dataset.embedKey;
    const link = key ? node?.inlineImageLinks?.[key] || "" : "";
    const controls = createEl("span", "analysis-inline-image-controls");
    controls.contentEditable = "false";
    const stopControlsEvent = (event) => {
      event.stopPropagation();
    };
    ["pointerdown", "mousedown", "mouseup", "click", "dblclick", "keydown", "keyup", "keypress", "input"].forEach((type) => {
      controls.addEventListener(type, stopControlsEvent);
    });

    const zoomInput = createEl("input", "analysis-inline-image-zoom-input");
    zoomInput.type = "text";
    zoomInput.inputMode = "numeric";
    zoomInput.value = this.currentInlineImageZoom(img);
    zoomInput.title = "Image zoom percentage";
    zoomInput.setAttribute("aria-label", "Image zoom percentage");
    const focusZoomInput = (event) => {
      event.stopPropagation();
      window.setTimeout(() => {
        if (!zoomInput.isConnected) return;
        zoomInput.focus({ preventScroll: true });
        zoomInput.select();
      }, 0);
    };
    zoomInput.addEventListener("pointerdown", focusZoomInput);
    zoomInput.addEventListener("mousedown", focusZoomInput);
    zoomInput.addEventListener("click", focusZoomInput);
    zoomInput.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        this.applyInlineImageZoom(editor, img, zoomInput.value, sync, node);
        zoomInput.blur();
      }
      if (event.key === "Escape") {
        event.preventDefault();
        zoomInput.value = this.currentInlineImageZoom(img);
        zoomInput.blur();
      }
    });
    zoomInput.addEventListener("blur", () => {
      this.applyInlineImageZoom(editor, img, zoomInput.value, sync, node);
    });

    const centerButton = createEl("button", "analysis-inline-image-center-btn", "Center");
    centerButton.type = "button";
    const centered = key ? node?.inlineImageAlignments?.[key] === "center" : false;
    if (centered) centerButton.addClass("is-active");
    centerButton.title = centered ? "Stop centering image" : "Center image";
    centerButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggleInlineImageCenter(editor, img, sync, node);
    });

    const linkButton = createEl("button", "analysis-inline-image-link-btn", link ? "Change link" : "Link");
    linkButton.type = "button";
    linkButton.title = link ? `Linked: ${wikilinkLabel(link) || link}` : "Link image to note";
    linkButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!node || !key) return;
      this.plugin.pickNote((file) => {
        node.inlineImageLinks = normalizeInlineImageLinks(node.inlineImageLinks);
        node.inlineImageLinks[key] = this.plugin.linkForFile(file);
        this.assignInlineImageKeys(editor, node);
        this.showInlineImageControls(editor, img, sync, node);
        if (typeof sync === "function") sync({ force: true });
      });
    });

    const openButton = createEl("button", "analysis-inline-image-open-btn", "Open");
    openButton.type = "button";
    openButton.disabled = !link;
    openButton.title = link ? `Open ${wikilinkLabel(link) || link}` : "No linked note";
    openButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const currentLink = key ? node?.inlineImageLinks?.[key] || "" : "";
      if (currentLink) this.openWikilink(currentLink);
    });

    const unlinkButton = createEl("button", "analysis-inline-image-unlink-btn", "Unlink");
    unlinkButton.type = "button";
    unlinkButton.disabled = !link;
    unlinkButton.title = "Remove image note link";
    unlinkButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!node || !key) return;
      const links = normalizeInlineImageLinks(node.inlineImageLinks);
      delete links[key];
      node.inlineImageLinks = links;
      this.assignInlineImageKeys(editor, node);
      this.showInlineImageControls(editor, img, sync, node);
      if (typeof sync === "function") sync({ force: true });
    });

    const removeButton = createEl("button", "analysis-inline-image-remove-btn", "x");
    removeButton.type = "button";
    removeButton.title = "Remove image";
    removeButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const next = controls.nextSibling || img.nextSibling;
      controls.remove();
      img.remove();
      if (next) {
        const range = document.createRange();
        if (next.nodeType === Node.TEXT_NODE) range.setStart(next, 0);
        else range.setStartBefore(next);
        range.collapse(true);
        const sel = window.getSelection?.();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } else {
        this.placeCaretAtEnd(editor);
      }
      if (typeof sync === "function") sync({ force: true });
    });

    const resizeHandle = createEl("span", "analysis-inline-image-resize-handle");
    resizeHandle.title = "Drag to resize";
    resizeHandle.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      this.startInlineImageResize(editor, img, event, sync, node);
    });

    controls.append(zoomInput, centerButton, linkButton, openButton, unlinkButton, removeButton, resizeHandle);
    img.insertAdjacentElement("afterend", controls);
  }

  toggleInlineImageCenter(editor, img, sync, node = null) {
    if (!editor || !img || !node) return;
    this.assignInlineImageKeys(editor, node);
    const key = img.dataset.embedKey;
    if (!key) return;
    const alignments = normalizeInlineImageAlignments(node.inlineImageAlignments);
    if (alignments[key] === "center") delete alignments[key];
    else alignments[key] = "center";
    node.inlineImageAlignments = alignments;
    this.assignInlineImageKeys(editor, node);
    this.applyInlineImageAlignmentPreview(img, node.inlineImageAlignments?.[key] || "");
    this.showInlineImageControls(editor, img, sync, node);
    if (typeof sync === "function") sync({ force: true });
  }

  applyInlineImageAlignmentPreview(img, alignment = "") {
    if (!img) return;
    if (alignment === "center") {
      img.style.display = "block";
      img.style.marginLeft = "auto";
      img.style.marginRight = "auto";
      return;
    }
    img.style.display = "";
    img.style.marginLeft = "";
    img.style.marginRight = "";
  }

  currentInlineImageZoom(img) {
    if (!img) return "100%";
    const baseWidth = img.naturalWidth || Number(img.dataset.naturalWidth) || 0;
    const currentWidth = Number(img.dataset.embedWidth) || Math.round(img.getBoundingClientRect?.().width || 0);
    if (!baseWidth || !currentWidth) return "100%";
    return `${Math.max(1, Math.round((currentWidth / baseWidth) * 100))}%`;
  }

  applyInlineImageZoom(editor, img, rawValue, sync, node = null) {
    if (!img) return;
    const parsed = String(rawValue || "").match(/(\d+(?:\.\d+)?)/);
    if (!parsed) return;
    const percent = clamp(Number(parsed[1]) || 100, 5, 500);
    const baseWidth = img.naturalWidth || Number(img.dataset.naturalWidth) || Math.round(img.getBoundingClientRect?.().width || INLINE_IMAGE_DEFAULT_WIDTH);
    const nextWidth = clamp(Math.round((baseWidth * percent) / 100), INLINE_IMAGE_MIN_WIDTH, INLINE_IMAGE_MAX_WIDTH);
    img.style.width = `${nextWidth}px`;
    img.style.height = "";
    img.dataset.embedWidth = String(nextWidth);
    this.showInlineImageControls(editor, img, sync, node || this.selectedNode());
    if (typeof sync === "function") sync({ force: true });
  }

  attachInlineImageHandles(editor, sync, node) {
    if (!editor) return;
    const onPointerDown = (event) => {
      if (event.button !== 0) return;
      if (event.target?.closest?.(".analysis-inline-image-controls")) return;
      const img = event.target instanceof HTMLImageElement ? event.target : null;
      if (!img || !img.classList.contains("analysis-inline-image-edit")) return;
      event.preventDefault();
      event.stopPropagation();
      this.assignInlineImageKeys(editor, node);
      if (isConnectionClick(event)) {
        const endpoint = inlineImageEndpoint(node?.id || "", img.dataset.embedPath || "", img.dataset.embedOccurrence || 1);
        if (endpoint.nodeId) {
          this.handleConnectEndpoint(endpoint);
          return;
        }
      }
      const wasSelected = img.classList.contains("is-selected");
      this.selectInlineImage(editor, img, sync, node);
      if (wasSelected) this.startInlineImageResize(editor, img, event, sync, node);
    };
    editor.addEventListener("pointerdown", onPointerDown);

    editor.addEventListener("keydown", (keyEvent) => {
      if (keyEvent.key !== "Backspace" && keyEvent.key !== "Delete") return;
      const selected = editor.querySelector(".analysis-inline-image-edit.is-selected");
      if (!selected) return;
      keyEvent.preventDefault();
      const controls = editor.querySelector(".analysis-inline-image-controls");
      const next = controls?.nextSibling || selected.nextSibling;
      controls?.remove();
      selected.remove();
      if (next) {
        const range = document.createRange();
        if (next.nodeType === Node.TEXT_NODE) {
          range.setStart(next, 0);
        } else {
          range.setStartBefore(next);
        }
        range.collapse(true);
        const sel = window.getSelection?.();
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } else {
        this.placeCaretAtEnd(editor);
      }
      if (typeof sync === "function") sync({ force: true });
    });
  }

  startInlineImageResize(editor, img, startEvent, sync, node = null) {
    const startRect = img.getBoundingClientRect();
    const startWidth = startRect.width;
    const startX = startEvent.clientX;
    const startY = startEvent.clientY;
    const naturalRatio = (img.naturalWidth && img.naturalHeight)
      ? img.naturalHeight / img.naturalWidth
      : (startRect.height / Math.max(1, startWidth));
    let dragStarted = false;
    const onMove = (moveEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!dragStarted) {
        if (Math.hypot(dx, dy) < 4) return;
        dragStarted = true;
      }
      const next = clamp(Math.round(startWidth + dx), INLINE_IMAGE_MIN_WIDTH, INLINE_IMAGE_MAX_WIDTH);
      img.style.width = `${next}px`;
      img.style.height = naturalRatio > 0 ? `${Math.round(next * naturalRatio)}px` : "";
      img.dataset.embedWidth = String(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      img.style.height = "";
      if (dragStarted) {
        this.showInlineImageControls(editor, img, sync, node || this.selectedNode());
        if (typeof sync === "function") sync({ force: true });
      }
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
  }

  beginEdgeLabelEdit(event, edge) {
    event.preventDefault();
    event.stopPropagation();
    this.closeInlineEditor(true);

    this.selectEdge(edge.id);
    const point = this.edgeLabelPoint(edge);
    if (!point) return;

    const original = edge.label || "";
    const textarea = createEl("textarea", "analysis-inline-editor analysis-edge-inline-editor");
    textarea.value = original;
    textarea.placeholder = "Label";
    textarea.spellcheck = true;
    textarea.style.left = `${point.x}px`;
    textarea.style.top = `${point.y}px`;
    this.planeEl.append(textarea);

    let finished = false;
    const finish = (commit) => {
      if (finished) return;
      finished = true;
      const value = textarea.value;
      textarea.remove();
      if (!commit) edge.label = original;
      else edge.label = value;
      edge.updated = nowIso();
      this.renderEdges();
      this.renderInspector();
      this.requestSave({ history: commit });
    };

    this.inlineEditor = { finish };
    textarea.addEventListener("input", () => {
      edge.label = textarea.value;
      edge.updated = nowIso();
      this.scheduleRenderEdges();
      this.requestSave({ history: false });
    });
    textarea.addEventListener("keydown", (keyEvent) => {
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        this.closeInlineEditor(false);
      } else if (keyEvent.key === "Enter" && (keyEvent.metaKey || keyEvent.ctrlKey)) {
        keyEvent.preventDefault();
        this.closeInlineEditor(true);
      }
    });
    textarea.addEventListener("blur", () => this.closeInlineEditor(true));
    window.setTimeout(() => {
      textarea.focus();
      const end = textarea.value.length;
      textarea.setSelectionRange(end, end);
    });
  }

  eventToWorld(event) {
    return this.screenPointToWorld(event.clientX, event.clientY);
  }

  screenPointToWorld(clientX, clientY) {
    const rect = this.canvasWrapEl.getBoundingClientRect();
    const viewport = this.state.viewport || { x: 0, y: 0, zoom: 1 };
    const zoom = viewport.zoom || 1;
    return {
      x: (clientX - rect.left - viewport.x) / zoom,
      y: (clientY - rect.top - viewport.y) / zoom,
    };
  }

  viewportCenterWorld() {
    const rect = this.canvasWrapEl.getBoundingClientRect();
    const viewport = this.state.viewport || { x: 0, y: 0, zoom: 1 };
    return {
      x: (rect.width / 2 - viewport.x) / viewport.zoom,
      y: (rect.height / 2 - viewport.y) / viewport.zoom,
    };
  }

  nodeCenter(node) {
    return {
      x: node.x + node.width / 2,
      y: node.y + node.height / 2,
    };
  }

  nodeById(id) {
    if (!id) return null;
    const cached = this.nodeDataById?.get(id);
    if (cached) return cached;
    const node = this.state.nodes.find((candidate) => candidate.id === id) || null;
    if (node) {
      if (!this.nodeDataById) this.nodeDataById = new Map();
      this.nodeDataById.set(id, node);
    }
    return node;
  }

  withEndpointBoundsCache(callback) {
    const previousCache = this.edgeBoundsCache;
    this.edgeBoundsCache = new Map();
    try {
      return callback();
    } finally {
      this.edgeBoundsCache = previousCache;
    }
  }

  endpointBounds(endpoint) {
    const normalized = normalizeEndpoint(endpoint);
    if (!normalized) return null;
    const cacheKey = endpointKey(normalized);
    if (this.edgeBoundsCache?.has(cacheKey)) return this.edgeBoundsCache.get(cacheKey);
    const bounds = this.computeEndpointBounds(normalized);
    if (this.edgeBoundsCache) this.edgeBoundsCache.set(cacheKey, bounds);
    return bounds;
  }

  connectedWordElementsForEndpoint(normalized) {
    if (!normalized || (normalized.type !== "text" && normalized.type !== "text-range")) return [];
    const fromMap = normalized.type === "text"
      ? [this.wordElByAnchorKey.get(endpointKey(normalized))].filter((element) => element?.isConnected)
      : (this.wordElsByNodePart.get(`${normalized.nodeId}:${normalized.part}`) || [])
        .filter((element) => {
          if (!element?.isConnected) return false;
          const wordIndex = Number(element.dataset.wordIndex);
          return Number.isInteger(wordIndex)
            && wordIndex >= normalized.startWordIndex
            && wordIndex <= normalized.endWordIndex;
        });
    if (fromMap.length) return fromMap;

    const card = this.nodeElById.get(normalized.nodeId);
    if (!card?.isConnected) return [];
    return Array.from(card.querySelectorAll(".analysis-card-word"))
      .filter((element) => {
        if (!element?.isConnected || element.dataset.part !== normalized.part) return false;
        const wordIndex = Number(element.dataset.wordIndex);
        if (!Number.isInteger(wordIndex)) return false;
        if (normalized.type === "text") return wordIndex === normalized.wordIndex;
        return wordIndex >= normalized.startWordIndex && wordIndex <= normalized.endWordIndex;
      });
  }

  computeEndpointBounds(normalized) {
    const node = this.nodeById(normalized.nodeId);
    if (!node) return null;

    if (normalized.type === "text" || normalized.type === "text-range") {
      const words = this.connectedWordElementsForEndpoint(normalized);
      if (words.length) {
        const rects = words.map((word) => word.getBoundingClientRect());
        const left = Math.min(...rects.map((rect) => rect.left));
        const right = Math.max(...rects.map((rect) => rect.right));
        const top = Math.min(...rects.map((rect) => rect.top));
        const bottom = Math.max(...rects.map((rect) => rect.bottom));
        const topLeft = this.screenPointToWorld(left, top);
        const bottomRight = this.screenPointToWorld(right, bottom);
        return {
          left: topLeft.x,
          right: bottomRight.x,
          top: topLeft.y,
          bottom: bottomRight.y,
        };
      }
    }

    if (normalized.type === "image") {
      const image = this.imageElByAnchorKey.get(endpointKey(normalized));
      if (image?.isConnected) {
        const rect = image.getBoundingClientRect();
        const topLeft = this.screenPointToWorld(rect.left, rect.top);
        const bottomRight = this.screenPointToWorld(rect.right, rect.bottom);
        return {
          left: topLeft.x,
          right: bottomRight.x,
          top: topLeft.y,
          bottom: bottomRight.y,
        };
      }
    }

    return {
      left: node.x,
      right: node.x + node.width,
      top: node.y,
      bottom: node.y + node.height,
    };
  }

  rectCenter(bounds) {
    return {
      x: (bounds.left + bounds.right) / 2,
      y: (bounds.top + bounds.bottom) / 2,
    };
  }

  rectBoundaryPoint(bounds, toward) {
    return this.rectBoundaryHit(bounds, toward).point;
  }

  rectBoundaryHit(bounds, toward) {
    const anchor = this.rectCenter(bounds);
    const dx = toward.x - anchor.x;
    const dy = toward.y - anchor.y;
    if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return { point: anchor, side: "center" };

    const left = bounds.left;
    const right = bounds.right;
    const top = bounds.top;
    const bottom = bounds.bottom;
    const candidates = [];

    if (Math.abs(dx) > 0.01) {
      const edgeX = dx < 0 ? left : right;
      const t = (edgeX - anchor.x) / dx;
      const y = anchor.y + dy * t;
      if (t >= 0 && y >= top && y <= bottom) candidates.push({ t, side: dx < 0 ? "left" : "right", point: { x: edgeX, y } });
    }

    if (Math.abs(dy) > 0.01) {
      const edgeY = dy < 0 ? top : bottom;
      const t = (edgeY - anchor.y) / dy;
      const x = anchor.x + dx * t;
      if (t >= 0 && x >= left && x <= right) candidates.push({ t, side: dy < 0 ? "top" : "bottom", point: { x, y: edgeY } });
    }

    const hit = candidates.sort((a, b) => a.t - b.t)[0];
    if (hit) return { point: hit.point, side: hit.side };

    return { point: anchor, side: "center" };
  }

  cardAnchorForPoint(endpoint, point) {
    const normalized = normalizeEndpoint(endpoint);
    if (!normalized || normalized.type !== "card") return null;
    const node = this.nodeById(normalized.nodeId);
    if (!node || !point) return null;

    const width = Math.max(1, Number(node.width) || 1);
    const height = Math.max(1, Number(node.height) || 1);
    let x = clamp((point.x - node.x) / width, 0, 1);
    let y = clamp((point.y - node.y) / height, 0, 1);
    const distances = [
      { side: "left", value: x },
      { side: "right", value: 1 - x },
      { side: "top", value: y },
      { side: "bottom", value: 1 - y },
    ].sort((a, b) => a.value - b.value);

    switch (distances[0]?.side) {
      case "left":
        x = 0;
        break;
      case "right":
        x = 1;
        break;
      case "top":
        y = 0;
        break;
      case "bottom":
        y = 1;
        break;
      default:
        break;
    }

    return { x, y };
  }

  endpointAnchorPoint(endpoint, anchor) {
    const normalized = normalizeEndpoint(endpoint);
    const safeAnchor = normalizeEdgeAnchor(anchor);
    if (!normalized || normalized.type !== "card" || !safeAnchor) return null;
    const node = this.nodeById(normalized.nodeId);
    if (!node) return null;
    return {
      x: node.x + node.width * safeAnchor.x,
      y: node.y + node.height * safeAnchor.y,
    };
  }

  edgeEndpoint(edge, side) {
    return normalizeEndpoint(side === "from" ? edge?.from : edge?.to);
  }

  edgeEndpointAnchor(edge, side) {
    return normalizeEdgeAnchor(side === "from" ? edge?.fromAnchor : edge?.toAnchor);
  }

  edgeAutoPortOffset(edge, side, edgeSide, bounds) {
    const endpoint = this.edgeEndpoint(edge, side);
    if (!endpoint || endpoint.type !== "card" || !edgeSide || edgeSide === "center") return 0;
    if (this.edgeEndpointAnchor(edge, side)) return 0;

    const sideKey = side === "from" ? "from" : "to";
    const oppositeSide = sideKey === "from" ? "to" : "from";
    const peers = [];
    (this.state.edges || []).forEach((candidate) => {
      const candidateEndpoint = this.edgeEndpoint(candidate, sideKey);
      if (!candidateEndpoint || candidateEndpoint.type !== "card") return;
      if (candidateEndpoint.nodeId !== endpoint.nodeId) return;
      if (this.edgeEndpointAnchor(candidate, sideKey)) return;

      const candidateBounds = this.endpointBounds(candidateEndpoint);
      const oppositeEndpoint = this.edgeEndpoint(candidate, oppositeSide);
      const oppositeAnchor = this.endpointAnchorPoint(oppositeEndpoint, this.edgeEndpointAnchor(candidate, oppositeSide));
      const oppositeBounds = oppositeEndpoint ? this.endpointBounds(oppositeEndpoint) : null;
      if (!candidateBounds || (!oppositeAnchor && !oppositeBounds)) return;

      const toward = oppositeAnchor || this.rectCenter(oppositeBounds);
      const hit = this.rectBoundaryHit(candidateBounds, toward);
      if (hit.side === edgeSide) peers.push(candidate.id);
    });

    if (peers.length <= 1) return 0;
    const index = peers.indexOf(edge.id);
    if (index < 0) return 0;

    const size = edgeSide === "top" || edgeSide === "bottom"
      ? Math.max(1, bounds.right - bounds.left)
      : Math.max(1, bounds.bottom - bounds.top);
    const spacing = Math.min(0.1, Math.max(0.035, 24 / size));
    return clamp((index - ((peers.length - 1) / 2)) * spacing, -0.42, 0.42);
  }

  edgeBoundaryPoint(edge, side, bounds, toward) {
    const hit = this.rectBoundaryHit(bounds, toward);
    const endpoint = this.edgeEndpoint(edge, side);
    if (!endpoint || endpoint.type !== "card") return hit.point;

    const offset = this.edgeAutoPortOffset(edge, side, hit.side, bounds);
    if (!offset) return hit.point;

    if (hit.side === "top" || hit.side === "bottom") {
      const width = Math.max(1, bounds.right - bounds.left);
      const t = clamp(((hit.point.x - bounds.left) / width) + offset, 0.04, 0.96);
      return {
        x: bounds.left + width * t,
        y: hit.side === "top" ? bounds.top : bounds.bottom,
      };
    }

    if (hit.side === "left" || hit.side === "right") {
      const height = Math.max(1, bounds.bottom - bounds.top);
      const t = clamp(((hit.point.y - bounds.top) / height) + offset, 0.04, 0.96);
      return {
        x: hit.side === "left" ? bounds.left : bounds.right,
        y: bounds.top + height * t,
      };
    }

    return hit.point;
  }

  rectsIntersect(a, b) {
    return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
  }

  pointInRect(point, rect) {
    return point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom;
  }

  segmentsIntersect(a, b, c, d) {
    const direction = (p, q, r) => ((r.x - p.x) * (q.y - p.y)) - ((q.x - p.x) * (r.y - p.y));
    const onSegment = (p, q, r) => (
      Math.min(p.x, q.x) <= r.x && r.x <= Math.max(p.x, q.x)
      && Math.min(p.y, q.y) <= r.y && r.y <= Math.max(p.y, q.y)
    );
    const d1 = direction(c, d, a);
    const d2 = direction(c, d, b);
    const d3 = direction(a, b, c);
    const d4 = direction(a, b, d);

    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
    if (Math.abs(d1) < 0.001 && onSegment(c, d, a)) return true;
    if (Math.abs(d2) < 0.001 && onSegment(c, d, b)) return true;
    if (Math.abs(d3) < 0.001 && onSegment(a, b, c)) return true;
    if (Math.abs(d4) < 0.001 && onSegment(a, b, d)) return true;
    return false;
  }

  edgeSegment(edge) {
    const startBounds = this.endpointBounds(edge.from);
    const endBounds = this.endpointBounds(edge.to);
    if (!startBounds || !endBounds) return null;

    const startCenter = this.rectCenter(startBounds);
    const endCenter = this.rectCenter(endBounds);
    const startAnchor = this.endpointAnchorPoint(edge.from, edge.fromAnchor);
    const endAnchor = this.endpointAnchorPoint(edge.to, edge.toAnchor);
    return {
      start: startAnchor || this.edgeBoundaryPoint(edge, "from", startBounds, endAnchor || endCenter),
      end: endAnchor || this.edgeBoundaryPoint(edge, "to", endBounds, startAnchor || startCenter),
    };
  }

  edgeLabelPoint(edge) {
    const segment = this.edgeSegment(edge);
    if (!segment) return null;
    return {
      x: (segment.start.x + segment.end.x) / 2,
      y: (segment.start.y + segment.end.y) / 2,
    };
  }

  distanceToSegment(point, start, end) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    if (!lengthSquared) return Math.hypot(point.x - start.x, point.y - start.y);

    const t = clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1);
    const x = start.x + dx * t;
    const y = start.y + dy * t;
    return Math.hypot(point.x - x, point.y - y);
  }

  edgeAtPoint(point) {
    return this.withEndpointBoundsCache(() => {
      const zoom = this.state.viewport?.zoom || 1;
      const threshold = 12 / zoom;
      let bestEdge = null;
      let bestDistance = Infinity;

      this.state.edges.forEach((edge) => {
        const segment = this.edgeSegment(edge);
        if (!segment) return;
        const distance = this.distanceToSegment(point, segment.start, segment.end);
        if (distance <= threshold && distance < bestDistance) {
          bestDistance = distance;
          bestEdge = edge;
        }
      });

      return bestEdge;
    });
  }

  edgeIntersectsRect(edge, rect) {
    const segment = this.edgeSegment(edge);
    if (!segment) return false;
    if (this.pointInRect(segment.start, rect) || this.pointInRect(segment.end, rect)) return true;

    const topLeft = { x: rect.left, y: rect.top };
    const topRight = { x: rect.right, y: rect.top };
    const bottomRight = { x: rect.right, y: rect.bottom };
    const bottomLeft = { x: rect.left, y: rect.bottom };
    return this.segmentsIntersect(segment.start, segment.end, topLeft, topRight)
      || this.segmentsIntersect(segment.start, segment.end, topRight, bottomRight)
      || this.segmentsIntersect(segment.start, segment.end, bottomRight, bottomLeft)
      || this.segmentsIntersect(segment.start, segment.end, bottomLeft, topLeft);
  }

  selectEdgeAtEvent(event, edge = null) {
    const targetEdge = edge || this.edgeAtPoint(this.eventToWorld(event));
    if (!targetEdge) return false;

    event.preventDefault();
    event.stopPropagation();
    this.drag = null;
    if (isMultiSelectClick(event)) {
      this.toggleElementSelection({ edgeId: targetEdge.id });
      return true;
    }
    this.selectEdge(targetEdge.id);
    return true;
  }

  autoSizeNode(node, options = {}) {
    if (!node || node.manualSize) return false;
    const min = nodeMinSize(node, options);
    const nextWidth = min.width;
    const nextHeight = min.height;
    if (Math.abs(node.width - nextWidth) < 0.5 && Math.abs(node.height - nextHeight) < 0.5) return false;

    if (options.keepCenter) {
      node.x += (node.width - nextWidth) / 2;
      node.y += (node.height - nextHeight) / 2;
    }
    node.width = nextWidth;
    node.height = nextHeight;
    this.updateNodePosition(node);
    return true;
  }

  autoSizeTitleEditorNode(node, textarea) {
    if (!node || node.manualSize) return false;
    const title = String(textarea?.value ?? node.title ?? "").replace(/\r\n/g, "\n");
    const longestLine = title.split(/\n/).reduce((longest, line) => Math.max(longest, line.length), 0);
    const style = normalizeNodeTextStyle(node.textStyle);
    const sizeScale = style.fontSize ? clamp(style.fontSize / 12, 0.75, 3) : 1;
    const titleScale = sizeScale * 1.15;
    const weightScale = style.bold ? 1.08 : 1;
    const neededWidth = Math.ceil((longestLine + 2) * NODE_CHAR_WIDTH * titleScale * weightScale * 1.12 + 44);
    const nextWidth = clamp(Math.max(node.width || 0, neededWidth), MIN_NODE_WIDTH, MAX_NODE_RESIZE_WIDTH);
    if (Math.abs((node.width || 0) - nextWidth) < 0.5) return false;

    node.width = nextWidth;
    this.updateNodePosition(node);
    return true;
  }

  updateNodePosition(node) {
    const card = this.nodeElById.get(node.id);
    if (!card) return;
    card.style.left = `${node.x}px`;
    card.style.top = `${node.y}px`;
    card.style.width = `${node.width}px`;
    card.style.height = `${node.height}px`;
  }

  addConnectionEdge(fromEndpoint, toEndpoint) {
    const from = normalizeEndpoint(fromEndpoint);
    const to = normalizeEndpoint(toEndpoint);
    if (!from || !to || endpointsEqual(from, to)) return false;

    const exists = this.state.edges.some((edge) => (
      endpointsEqual(edge.from, from)
      && endpointsEqual(edge.to, to)
    ));
    if (exists) return false;

    this.state.edges.push({
      id: uid("edge"),
      from: { ...from },
      to: { ...to },
      label: "",
      color: "slate",
      directed: true,
      fromAnchor: null,
      toAnchor: null,
      fromAnchorManual: false,
      toAnchorManual: false,
      created: nowIso(),
      updated: nowIso(),
    });
    this.state.updated = nowIso();
    return true;
  }

  handleConnectEndpoint(endpoint) {
    const normalized = normalizeEndpoint(endpoint);
    if (!normalized) return;

    if (!this.connectFromEndpoint) {
      this.connectFromEndpoint = normalized;
      this.selectNode(normalized.nodeId, { keepConnection: true });
      return;
    }

    if (endpointsEqual(this.connectFromEndpoint, normalized)) {
      this.connectFromEndpoint = null;
      this.updateWordEndpointClasses();
      this.updateNodeSelectionClasses();
      this.updateEdgeVisualStates();
      return;
    }

    const fromEndpoint = normalizeEndpoint(this.connectFromEndpoint);
    const added = this.addConnectionEdge(fromEndpoint, normalized);
    const connectionTouchesText = fromEndpoint?.type === "text"
      || fromEndpoint?.type === "text-range"
      || normalized.type === "text"
      || normalized.type === "text-range";
    this.selectNode(normalized.nodeId);
    if (added) {
      if (connectionTouchesText) this.renderNodes();
      this.renderEdges();
      this.requestSave();
    }
  }

  addCardAtCenter() {
    const center = this.viewportCenterWorld();
    const min = nodeMinSize({});
    this.addBlankCard(center.x - min.width / 2, center.y - min.height / 2);
  }

  async openLiveNotePicker(existingNode = null) {
    const target = await this.plugin.pickLiveNoteTarget(existingNode?.liveNote || {});
    if (!target) return;

    const liveNote = normalizeLiveNote({
      filePath: target.file.path,
      heading: target.heading,
      directOnly: target.directOnly,
    });
    const title = cleanTitle(liveNoteTitle(liveNote.filePath, liveNote.heading));

    if (existingNode) {
      existingNode.liveNote = liveNote;
      existingNode.type = "live-note";
      existingNode.title = title;
      existingNode.body = "";
      existingNode.link = this.plugin.linkForFile(target.file);
      existingNode.color = existingNode.color || "violet";
      existingNode.manualSize = true;
      existingNode.updated = nowIso();
      this.renderNodes();
      this.renderEdges();
      this.renderInspector();
      this.requestSave();
      return;
    }

    const center = this.viewportCenterWorld();
    const node = makeLiveNoteNode(center.x - 190, center.y - 85, liveNote, {
      title,
      link: this.plugin.linkForFile(target.file),
      frameVisible: this.currentCanvasSettings().liveNoteFrameVisible,
      manualSize: true,
    });
    this.state.nodes.push(node);
    this.state.updated = nowIso();
    this.renderNodes();
    this.renderEdges();
    this.selectNode(node.id);
    this.requestSave();
  }

  addBlankCard(x, y) {
    const node = makeBlankNode(x, y, {
      frameVisible: this.currentCanvasSettings().textBoxFrameVisible,
    });
    this.state.nodes.push(node);
    this.state.updated = nowIso();
    this.renderNodes();
    this.renderEdges();
    this.selectNode(node.id);
    this.requestSave();
    return node;
  }

  async openPasteModal() {
    const text = await PasteTextModal.ask(this.app, {
      title: "Paste Analysis Text",
      cta: "Add Cards",
    });
    if (!text) return;
    const center = this.viewportCenterWorld();
    this.addTextAsCards(text, center.x, center.y);
  }

  addTextAsCards(text, x, y) {
    const raw = String(text || "").trim();
    if (!raw) return;
    const node = makeNodeFromText(raw, x, y, {
      bodyOnly: true,
      title: "",
      frameVisible: this.currentCanvasSettings().textBoxFrameVisible,
    });
    this.state.nodes.push(node);
    this.state.updated = nowIso();
    this.renderNodes();
    this.renderEdges();
    this.selectNode(node.id);
    this.requestSave();
  }

  linkSelectedNode() {
    const node = this.selectedNode();
    if (!node) {
      new Notice("Select a card first.");
      return;
    }

    this.plugin.pickNote((file) => {
      node.link = this.plugin.linkForFile(file);
      const preserveType = node.type === "image" || node.type === "live-note";
      if (!preserveType) {
        node.type = "note";
        node.color = colorForType("note");
      }
      node.updated = nowIso();
      if (!preserveType) this.autoSizeNode(node, { keepCenter: true });
      this.renderNodes();
      this.renderInspector();
      this.renderEdges();
      this.requestSave();
    });
  }

  async promoteSelectedNode() {
    const node = this.selectedNode();
    if (!node) {
      new Notice("Select a card first.");
      return;
    }

    if (node.link) {
      await this.openNodeLink(node);
      return;
    }

    const title = sanitizeFileName(node.title || "Untitled");
    const path = await this.plugin.uniqueMarkdownPath(title);
    const sourceLink = this.file ? `[[${this.file.path.replace(/\.md$/i, "")}]]` : "";
    const body = [
      "---",
      "fact type: note",
      "created-from: analysis-canvas",
      "---",
      `# ${title}`,
      "",
      node.body || "",
      "",
      sourceLink ? `Source analysis: ${sourceLink}` : "",
      "",
    ].join("\n");

    const file = await this.app.vault.create(path, body);
    node.link = this.plugin.linkForFile(file);
    node.type = "note";
    node.color = colorForType("note");
    node.updated = nowIso();
    this.autoSizeNode(node, { keepCenter: true });
    this.renderNodes();
    this.renderEdges();
    this.renderInspector();
    this.requestSave();
    new Notice(`Created ${file.basename}.`);
  }

  async openNodeLink(node) {
    if (!node?.link) {
      new Notice("This card is not linked to a note yet.");
      return;
    }

    await this.openWikilink(node.link);
  }

  async openWikilink(link) {
    const target = wikilinkTarget(link).split("#")[0];
    const file = this.app.metadataCache.getFirstLinkpathDest(target, this.filePath);
    if (!(file instanceof TFile)) {
      new Notice(`Could not resolve ${link}.`);
      return;
    }
    await this.app.workspace.getLeaf(true).openFile(file);
  }

  deleteSelected() {
    const nodeIds = new Set(this.selectedNodeIds || []);
    const edgeIds = new Set(this.selectedEdgeIds || []);
    if (this.selectedNodeId) nodeIds.add(this.selectedNodeId);
    if (this.selectedEdgeId) edgeIds.add(this.selectedEdgeId);
    if (!nodeIds.size && !edgeIds.size) return;

    this.state.nodes = this.state.nodes.filter((node) => !nodeIds.has(node.id));
    this.state.edges = this.state.edges.filter((edge) => (
      !edgeIds.has(edge.id)
      && !nodeIds.has(endpointNodeId(edge.from))
      && !nodeIds.has(endpointNodeId(edge.to))
    ));
    this.selectedNodeIds = new Set();
    this.selectedEdgeIds = new Set();
    this.selectedNodeId = "";
    this.selectedEdgeId = "";
    this.connectFromEndpoint = null;

    this.state.updated = nowIso();
    this.renderNodes();
    this.renderEdges();
    this.renderInspector();
    this.requestSave();
  }

  async deleteCurrentFile() {
    const file = this.file;
    if (!(file instanceof TFile)) {
      new Notice("No analysis canvas file is open.");
      return;
    }

    const confirmed = window.confirm(`Move "${file.path}" to the system trash?`);
    if (!confirmed) return;

    try {
      await this.saveNow();
      this.file = null;
      this.filePath = "";
      await this.app.vault.trash(file, true);
      this.leaf?.detach?.();
      new Notice(`Moved ${file.basename} to trash.`);
    } catch (error) {
      console.error("Analysis Canvas could not delete current file", error);
      this.file = file;
      this.filePath = file.path;
      new Notice(`Could not delete ${file.basename}.`);
    }
  }

  async renameCurrentFile() {
    const file = this.file;
    if (!(file instanceof TFile)) {
      new Notice("No analysis canvas file is open.");
      return;
    }

    const requested = await PromptModal.ask(this.app, {
      title: "Rename Analysis File",
      placeholder: "Analysis - Topic",
      value: file.basename || this.state.title || "Analysis Canvas",
      cta: "Rename",
    });
    if (!requested) return;

    const nextTitle = sanitizeMarkdownBaseName(requested);
    const nextPath = siblingMarkdownPath(file.path, nextTitle);
    if (nextPath === file.path) {
      if (this.state.title !== nextTitle) {
        this.state.title = nextTitle;
        this.state.updated = nowIso();
        this.renderToolbar();
        this.requestSave();
      }
      new Notice("The analysis file already has that name.");
      return;
    }

    if (this.app.vault.getAbstractFileByPath(nextPath)) {
      new Notice(`A file already exists at ${nextPath}.`);
      return;
    }

    const previous = {
      file,
      filePath: this.filePath,
      sourceContent: this.sourceContent,
      title: this.state.title,
    };

    try {
      if (this.saveTimer) {
        window.clearTimeout(this.saveTimer);
        this.saveTimer = null;
      }
      await this.saveNow();

      this.state.title = nextTitle;
      this.state.updated = nowIso();
      this.renderToolbar();

      await this.app.vault.rename(file, nextPath);
      const renamedFile = this.app.vault.getAbstractFileByPath(nextPath);
      this.file = renamedFile instanceof TFile ? renamedFile : file;
      this.filePath = nextPath;
      this.sourceContent = await this.app.vault.read(this.file);
      await this.saveNow();

      this.resetHistory();
      this.renderToolbar();
      new Notice(`Renamed to ${nextTitle}.`);
    } catch (error) {
      console.error("Analysis Canvas could not rename current file", error);
      this.file = previous.file;
      this.filePath = previous.filePath;
      this.sourceContent = previous.sourceContent;
      this.state.title = previous.title;
      this.renderToolbar();
      new Notice(`Could not rename ${file.basename}.`);
    }
  }

  createHistorySnapshot() {
    const state = serializableState(this.state);
    return {
      signature: JSON.stringify(state),
      state: clonePlain(state),
    };
  }

  resetHistory() {
    if (this.historyTimer) {
      window.clearTimeout(this.historyTimer);
      this.historyTimer = null;
    }
    const snapshot = this.createHistorySnapshot();
    this.historySnapshots = [snapshot];
    this.historyIndex = 0;
  }

  queueHistorySnapshot() {
    if (this.isRestoringHistory) return;
    this.pushHistorySnapshot();
  }

  flushHistorySnapshot() {
    if (!this.historyTimer) return false;
    window.clearTimeout(this.historyTimer);
    this.historyTimer = null;
    this.pushHistorySnapshot();
    return true;
  }

  pushHistorySnapshot() {
    if (this.isRestoringHistory) return;
    const snapshot = this.createHistorySnapshot();
    if (this.historySnapshots[this.historyIndex]?.signature === snapshot.signature) return;

    if (this.historyIndex < this.historySnapshots.length - 1) {
      this.historySnapshots = this.historySnapshots.slice(0, this.historyIndex + 1);
    }

    this.historySnapshots.push(snapshot);
    if (this.historySnapshots.length > HISTORY_LIMIT + 1) {
      this.historySnapshots.shift();
    }
    this.historyIndex = this.historySnapshots.length - 1;
  }

  stepHistory(direction) {
    if (direction !== -1 && direction !== 1) return false;
    this.closeInlineEditor(true);
    this.flushHistorySnapshot();

    const nextIndex = this.historyIndex + direction;
    if (nextIndex < 0 || nextIndex >= this.historySnapshots.length) return false;

    this.historyIndex = nextIndex;
    this.restoreHistorySnapshot(this.historySnapshots[this.historyIndex]);
    return true;
  }

  restoreHistorySnapshot(snapshot) {
    if (!snapshot) return;

    let parsed;
    try {
      parsed = snapshot.state ? clonePlain(snapshot.state) : JSON.parse(snapshot);
    } catch (error) {
      console.error("Analysis Canvas could not restore history snapshot", error);
      return;
    }

    this.isRestoringHistory = true;
    const currentMode = this.state?.mode;
    const currentViewport = this.state?.viewport ? { ...this.state.viewport } : null;
    this.state = normalizeState(parsed, this.file?.basename || "Analysis Canvas");
    if (currentViewport && currentMode === this.state.mode) this.state.viewport = currentViewport;
    this.selectedNodeIds = new Set();
    this.selectedEdgeIds = new Set();
    this.selectedWordKeys = new Set();
    this.selectedNodeId = "";
    this.selectedEdgeId = "";
    this.connectFromEndpoint = null;
    this.wordConsolePoint = null;
    this.drag = null;

    this.renderToolbar();
    this.applyCanvasSettings();
    this.renderNodes();
    this.applyViewport();
    this.renderEdges();
    this.renderInspector();
    this.renderWordConsole();
    this.refreshEdgesAfterLayout();
    this.scheduleSaveOnly();
    this.isRestoringHistory = false;
  }

  scheduleSaveOnly() {
    if (this.saveTimer) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, SAVE_DELAY_MS);
  }

  requestSave(options = {}) {
    this.state.updated = nowIso();
    if (options.history !== false) this.queueHistorySnapshot();
    if (options.immediate === true) {
      if (this.saveTimer) {
        window.clearTimeout(this.saveTimer);
        this.saveTimer = null;
      }
      this.saveNow().catch((error) => {
        console.error("Analysis Canvas could not save immediately", error);
      });
      return;
    }
    this.scheduleSaveOnly();
  }

  toggleSearchBar(forceOpen = false) {
    if (!this.searchBarEl) return;
    const isOpen = this.searchBarEl.style.display !== "none";
    if (isOpen && !forceOpen) {
      this.closeSearchBar();
      return;
    }
    this.searchBarEl.style.display = "flex";
    this.searchBarEl.replaceChildren();

    this.searchInputEl = createEl("input", "analysis-canvas-search-input");
    this.searchInputEl.type = "text";
    this.searchInputEl.placeholder = "Search cards…";
    this.searchInputEl.value = this.searchQuery || "";

    const countEl = createEl("span", "analysis-canvas-search-count");
    countEl.textContent = "";

    const prevBtn = createEl("button", "analysis-canvas-search-nav-button", "▲");
    prevBtn.type = "button";
    prevBtn.title = "Previous match (Shift+Enter)";
    const nextBtn = createEl("button", "analysis-canvas-search-nav-button", "▼");
    nextBtn.type = "button";
    nextBtn.title = "Next match (Enter)";
    const closeBtn = createEl("button", "analysis-canvas-search-close-button", "×");
    closeBtn.type = "button";
    closeBtn.title = "Close (Escape)";

    const runSearch = () => {
      this.searchQuery = this.searchInputEl.value;
      this.executeSearch();
      this.updateSearchCount(countEl);
    };

    this.searchInputEl.addEventListener("input", runSearch);
    this.searchInputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.shiftKey) { e.preventDefault(); this.navigateSearch(-1); this.updateSearchCount(countEl); }
      else if (e.key === "Enter") { e.preventDefault(); this.navigateSearch(1); this.updateSearchCount(countEl); }
      else if (e.key === "Escape") { e.preventDefault(); this.closeSearchBar(); }
    });
    prevBtn.addEventListener("click", () => { this.navigateSearch(-1); this.updateSearchCount(countEl); });
    nextBtn.addEventListener("click", () => { this.navigateSearch(1); this.updateSearchCount(countEl); });
    closeBtn.addEventListener("click", () => this.closeSearchBar());

    this.searchBarEl.append(this.searchInputEl, countEl, prevBtn, nextBtn, closeBtn);
    this.searchInputEl.focus();
    if (this.searchQuery) runSearch();
  }

  closeSearchBar() {
    if (!this.searchBarEl) return;
    this.searchBarEl.style.display = "none";
    this.searchBarEl.replaceChildren();
    this.searchInputEl = null;
    this.clearSearchHighlights();
    this.searchResults = [];
    this.searchResultIndex = -1;
    this.canvasWrapEl?.focus?.({ preventScroll: true });
  }

  executeSearch() {
    this.clearSearchHighlights();
    this.searchResults = [];
    this.searchResultIndex = -1;
    const query = (this.searchQuery || "").trim().toLowerCase();
    if (!query) return;

    (this.state.nodes || []).forEach((node) => {
      const title = (node.title || "").toLowerCase();
      const body = (node.body || "").toLowerCase();
      if (title.includes(query) || body.includes(query)) {
        this.searchResults.push(node.id);
        const card = this.nodeElById.get(node.id);
        if (card) card.classList.add("is-search-match");
      }
    });

    this.highlightSearchWords();
    if (this.searchResults.length) {
      this.searchResultIndex = 0;
      this.focusSearchResult();
    }
  }

  highlightSearchWords() {
    const query = (this.searchQuery || "").trim().toLowerCase();
    if (!query) return;
    for (const nodeId of this.searchResults) {
      for (const part of ["title", "body"]) {
        const wordEls = this.wordElsByNodePart.get(`${nodeId}:${part}`) || [];
        for (let start = 0; start < wordEls.length; start++) {
          let combined = "";
          for (let end = start; end < wordEls.length; end++) {
            if (end > start) combined += " ";
            combined += (wordEls[end].textContent || "").toLowerCase();
            if (combined.includes(query)) {
              for (let i = start; i <= end; i++) {
                wordEls[i].classList.add("is-search-word-match");
              }
              break;
            }
            if (combined.length > query.length + 100) break;
          }
        }
      }
    }
  }

  navigateSearch(direction) {
    if (!this.searchResults.length) return;
    this.searchResultIndex = (this.searchResultIndex + direction + this.searchResults.length) % this.searchResults.length;
    this.focusSearchResult();
  }

  focusSearchResult() {
    if (this.searchResultIndex < 0 || this.searchResultIndex >= this.searchResults.length) return;
    const nodeId = this.searchResults[this.searchResultIndex];
    const node = (this.state.nodes || []).find((n) => n.id === nodeId);
    if (!node) return;

    this.nodeElById.forEach((card) => card.classList.remove("is-search-focus"));
    const card = this.nodeElById.get(nodeId);
    if (card) card.classList.add("is-search-focus");

    const rect = this.canvasWrapEl?.getBoundingClientRect?.();
    if (!rect) return;
    const zoom = this.state.viewport?.zoom || 1;
    this.state.viewport.x = rect.width / 2 - (node.x + node.width / 2) * zoom;
    this.state.viewport.y = rect.height / 2 - (node.y + node.height / 2) * zoom;
    this.applyViewport();
  }

  updateSearchCount(countEl) {
    if (!countEl) return;
    if (!this.searchResults.length) {
      countEl.textContent = this.searchQuery?.trim() ? "0 results" : "";
      return;
    }
    countEl.textContent = `${this.searchResultIndex + 1} / ${this.searchResults.length}`;
  }

  clearSearchHighlights() {
    this.nodeElById.forEach((card) => {
      card.classList.remove("is-search-match");
      card.classList.remove("is-search-focus");
    });
    this.wordElByAnchorKey.forEach((word) => {
      word.classList.remove("is-search-word-match");
    });
  }

  async saveNow() {
    if (!this.file) return;
    const nextContent = buildMarkdownDocument(this.file, this.sourceContent, this.state);
    if (nextContent === this.sourceContent) return;
    await this.app.vault.modify(this.file, nextContent);
    this.sourceContent = nextContent;
  }
}
