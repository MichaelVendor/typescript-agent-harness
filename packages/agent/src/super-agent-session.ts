/**
 * Super-agent 的 Router/Worker 接到真 Session.run（仍不改 DefaultLoop）。
 */
import { readFileSync } from "node:fs";
import type { ContentPart } from "@typescript-agent-harness/llm";
import type { Session, SessionService } from "./types.js";
import type {
  RouterAction,
  RouterDecideInput,
  WorkerReport,
  WorkerRunInput,
} from "./super-agent.js";

/**
 * Models often emit literal newlines/tabs inside JSON string values.
 * Escape those control chars so JSON.parse can accept the payload.
 */
function escapeJsonControlChars(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      out += ch;
      inString = false;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code < 0x20) {
      if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else out += `\\u${code.toString(16).padStart(4, "0")}`;
      continue;
    }
    out += ch;
  }
  return out;
}

function tryParseObject(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) return parsed as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  try {
    const parsed: unknown = JSON.parse(escapeJsonControlChars(raw));
    if (typeof parsed === "object" && parsed !== null) return parsed as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  return undefined;
}

function parseJsonObject(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)```/m.exec(trimmed);
  const raw = (fence ? fence[1]! : trimmed).trim();
  const direct = tryParseObject(raw);
  if (direct) return direct;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error(`不是 JSON：${trimmed.slice(0, 160)}`);
  const sliced = tryParseObject(raw.slice(start, end + 1));
  if (sliced) return sliced;
  throw new Error(`不是 JSON：${trimmed.slice(0, 160)}`);
}

export function buildRouterPrompt(input: RouterDecideInput): string {
  const eventLine = (() => {
    const e = input.event;
    if (e.kind === "user_message") return `[user] ${e.text}`;
    if (e.kind === "source_event") return `[${e.source}/${e.threadId}] ${e.text}`;
    return `[worker_report ticket=${e.ticketId} done=${e.done === true}] ${e.text}`;
  })();
  const tickets =
    input.tickets.length === 0
      ? "(none)"
      : input.tickets.map((t) => `- ${t.id.slice(0, 8)} ${t.status}: ${t.goal}`).join("\n");
  return [
    "You are the Super-agent Router. You do not edit files or run shell.",
    "Decide the next action as a single JSON object (no markdown fence):",
    '  { "type":"reply", "text":"..." }',
    '  { "type":"spawn_ticket", "goal":"...", "threadId":"optional" }',
    '  { "type":"ask_human", "text":"..." }',
    "",
    "Event:",
    eventLine,
    "",
    "Tickets:",
    tickets,
    "",
    "Rules: spawn_ticket when the user asks for implementation work;",
    "reply when a worker_report is done or when a short answer suffices.",
  ].join("\n");
}

/**
 * Attachments reach the worker as absolute paths in the prompt text (channels are
 * text-only). Turn any image paths into multimodal parts so the model actually sees
 * the picture instead of a path string. Unreadable/non-image paths are skipped.
 */
const IMAGE_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** Per-image byte bounds and total cap for the text→parts scan. Images outside the
 * bounds are skipped (kept as text): some gateways 502 on tiny PNGs, and multi-MB
 * files bloat the request. */
const MAX_IMAGE_BYTES = 400_000;
const MIN_IMAGE_BYTES = 1024;
const MAX_IMAGES = 3;

export function imagePartsFromText(text: string): ContentPart[] {
  const seen = new Set<string>();
  const parts: ContentPart[] = [];
  // Path chars only (no CJK), so a path glued to Chinese punctuation isn't swallowed.
  for (const match of text.matchAll(/[A-Za-z0-9_./~-]+\.(?:png|jpe?g|webp|gif)\b/gi)) {
    const file = match[0].replace(/[.,;:)\]]+$/, "");
    if (seen.has(file)) continue;
    seen.add(file);
    const ext = file.slice(file.lastIndexOf(".")).toLowerCase();
    const mime = IMAGE_EXT[ext];
    if (!mime) continue;
    try {
      const raw = readFileSync(file);
      if (raw.byteLength > MAX_IMAGE_BYTES || raw.byteLength < MIN_IMAGE_BYTES) continue;
      parts.push({
        type: "image_url",
        image_url: { url: `data:${mime};base64,${raw.toString("base64")}` },
      });
      if (parts.length >= MAX_IMAGES) break;
    } catch {
      // path is not a readable local file (e.g. a URL) — leave it as text
    }
  }
  return parts;
}

export function parseRouterAction(text: string): RouterAction {
  const row = parseJsonObject(text);
  if (row.type === "reply") {
    if (typeof row.text !== "string") throw new Error("reply.text 必须是字符串");
    return { type: "reply", text: row.text };
  }
  if (row.type === "ask_human") {
    if (typeof row.text !== "string") throw new Error("ask_human.text 必须是字符串");
    return { type: "ask_human", text: row.text };
  }
  if (row.type === "spawn_ticket") {
    if (typeof row.goal !== "string") throw new Error("spawn_ticket.goal 必须是字符串");
    const out: RouterAction = { type: "spawn_ticket", goal: row.goal };
    if (typeof row.mandateId === "string") out.mandateId = row.mandateId;
    if (typeof row.threadId === "string") out.threadId = row.threadId;
    return out;
  }
  throw new Error(`RouterAction.type 非法：${String(row.type)}`);
}

export function buildWorkerPrompt(input: WorkerRunInput): string {
  const mail =
    input.mailbox.length === 0
      ? "(empty)"
      : input.mailbox
          .map((e) => {
            if (e.kind === "source_event") return `[${e.source}] ${e.text}`;
            return JSON.stringify(e);
          })
          .join("\n");
  return [
    "You are a Super-agent Worker. Complete the ticket goal.",
    `Mandate scope: ${input.mandate.scope}`,
    `Goal: ${input.ticket.goal}`,
    "",
    "Mailbox (follow-ups):",
    mail,
    "",
    "Reply with a single JSON object only:",
    '  { "text":"...", "done": true }',
    '  { "text":"...", "done": false }',
    '  { "text":"...", "needsHuman": true }',
  ].join("\n");
}

export function parseWorkerReport(text: string): WorkerReport {
  const row = parseJsonObject(text);
  if (typeof row.text !== "string") throw new Error("WorkerReport.text 必须是字符串");
  const out: WorkerReport = { text: row.text };
  if (typeof row.done === "boolean") out.done = row.done;
  if (typeof row.needsHuman === "boolean") out.needsHuman = row.needsHuman;
  return out;
}

/**
 * Router Runtime 建议 deny 的写/执行工具（挂 permissionsPlugin({ deny: ... })）。
 * Worker Runtime 不要用这份列表。
 */
export const SUPER_AGENT_ROUTER_DENIED_TOOLS = [
  "write_file",
  "edit_file",
  "execute_command",
] as const;

export type SessionSuperAgentRunnersOptions = {
  sessions: SessionService;
  freshSession?: boolean;
};

/** 返回可注入 createSuperAgent 的 routerDecide / workerRun。 */
export function createSessionSuperAgentRunners(options: SessionSuperAgentRunnersOptions): {
  routerDecide: (input: RouterDecideInput) => Promise<RouterAction>;
  workerRun: (input: WorkerRunInput) => Promise<WorkerReport>;
} {
  const fresh = options.freshSession !== false;
  let routerSession: Session | undefined;

  /**
   * Run the prompt, attaching any referenced images. Some gateways 502 on certain
   * images (e.g. tiny RGBA PNGs), so on failure retry once text-only — a fresh
   * session is used for the retry so the failed multimodal turn isn't replayed.
   */
  const runPrompt = async (
    session: Session,
    makeSession: () => Promise<Session>,
    prompt: string,
  ): Promise<string> => {
    const images = imagePartsFromText(prompt);
    if (images.length === 0) return (await session.run(prompt)).text;
    try {
      const r = await session.run({
        text: prompt,
        content: [{ type: "text", text: prompt }, ...images],
      });
      return r.text;
    } catch {
      const retry = await makeSession();
      return (await retry.run(prompt)).text;
    }
  };

  return {
    async routerDecide(input) {
      const session = fresh
        ? await options.sessions.create()
        : (routerSession ??= await options.sessions.create());
      const prompt = buildRouterPrompt(input);
      return parseRouterAction(
        await runPrompt(session, () => options.sessions.create(), prompt),
      );
    },
    async workerRun(input) {
      const session = await options.sessions.create();
      const prompt = buildWorkerPrompt(input);
      return parseWorkerReport(
        await runPrompt(session, () => options.sessions.create(), prompt),
      );
    },
  };
}
