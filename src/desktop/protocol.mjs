/**
 * Framing for the Pi subprocess.
 *
 * The desktop app runs `pi` as a child process and speaks newline-delimited
 * JSON to it. Stdout arrives in arbitrary chunks: a single read can hold
 * half a message, three messages, or a 2 MB tool result split across
 * dozens of reads. Getting this wrong produces an app that works until the
 * agent says something long, which is the worst time to break. So the
 * framing is a small pure state machine, tested directly, rather than a
 * `data.toString().split("\n")` in the main process.
 *
 * It is tolerant on purpose: a line that is not JSON is surfaced as a
 * `raw` event instead of throwing. Pi is a terminal program and may write
 * a warning or a banner to stdout, and one stray line must not take the
 * session down.
 *
 * Plain JavaScript with JSDoc rather than TypeScript: Electron's main
 * process cannot be relied on to strip types, and a build step between
 * this file and the running app is exactly where drift creeps in.
 *
 * @typedef {{type:"json", value:Record<string,unknown>}
 *          |{type:"raw", line:string}
 *          |{type:"overflow", dropped:number}} PiEvent
 */

/** Guard against a runaway line eating memory. 8 MB is far above any real message. */
export const MAX_LINE_BYTES = 8 * 1024 * 1024;

export class NdjsonReader {
  #buffer = "";
  #dropping = false;
  #droppedBytes = 0;

  /**
   * Feed a chunk; get back whatever complete events it completed.
   * @param {string} chunk
   * @returns {PiEvent[]}
   */
  push(chunk) {
    /** @type {PiEvent[]} */
    const out = [];
    this.#buffer += chunk;

    for (;;) {
      const nl = this.#buffer.indexOf("\n");

      if (nl === -1) {
        // No complete line yet. Only guard against unbounded growth.
        if (this.#buffer.length > MAX_LINE_BYTES) {
          this.#droppedBytes += this.#buffer.length;
          this.#buffer = "";
          this.#dropping = true;
        }
        break;
      }

      const line = this.#buffer.slice(0, nl);
      this.#buffer = this.#buffer.slice(nl + 1);

      if (this.#dropping) {
        // We were mid-overflow; this newline ends the oversized line.
        this.#droppedBytes += line.length;
        out.push({ type: "overflow", dropped: this.#droppedBytes });
        this.#dropping = false;
        this.#droppedBytes = 0;
        continue;
      }

      const trimmed = line.trim();
      if (!trimmed) continue;

      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            out.push({ type: "json", value: parsed });
            continue;
          }
        } catch {
          /* fall through to raw */
        }
      }
      out.push({ type: "raw", line: trimmed });
    }
    return out;
  }

  /**
   * Anything buffered without a trailing newline, at stream end.
   * @returns {PiEvent[]}
   */
  flush() {
    if (this.#dropping) {
      const ev = [{ type: "overflow", dropped: this.#droppedBytes }];
      this.#dropping = false;
      this.#droppedBytes = 0;
      this.#buffer = "";
      return /** @type {PiEvent[]} */ (ev);
    }
    if (!this.#buffer.trim()) {
      this.#buffer = "";
      return [];
    }
    const rest = this.#buffer;
    this.#buffer = "";
    return this.push(rest + "\n");
  }

  get pending() {
    return this.#buffer.length;
  }
}

/**
 * Serialize one command to the subprocess.
 * One JSON object, one line, LF-terminated.
 * @param {Record<string,unknown>} message
 */
export function encode(message) {
  return JSON.stringify(message) + "\n";
}

/**
 * A prompt command, per Pi's RPC docs.
 *
 * The field is `message`, not `text` - an easy thing to get wrong, and it
 * fails silently: Pi accepts the line, finds no prompt, and simply never
 * starts a run, so the UI sits there looking connected and idle.
 *
 * @param {string} text
 * @param {string} [id] echoed back on the matching response
 */
export function promptCommand(text, id) {
  return encode(id ? { type: "prompt", id, message: text } : { type: "prompt", message: text });
}

/** Event types that end a streamed assistant message. */
export const TERMINAL_EVENTS = ["agent_end", "agent_settled"];

/** Structural events with nothing to show. Dropped rather than labelled. */
const SILENT = new Set([
  "agent_start",
  "turn_start",
  "message_start",
  "message_end",
  "queue_update",
  "entry_appended",
  "session_info_changed",
  "thinking_level_changed",
  "session",
]);

function textOf(result) {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return "";
  if (Array.isArray(result.content)) {
    return result.content
      .map((c) => (typeof c === "string" ? c : typeof c?.text === "string" ? c.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  if (typeof result.text === "string") return result.text;
  return "";
}

/** A short, readable summary of a tool's arguments. */
function argSummary(args) {
  if (!args || typeof args !== "object") return "";
  for (const k of ["path", "file_path", "filePath", "file", "command", "query", "pattern", "repo", "message"]) {
    const v = args[k];
    if (typeof v === "string" && v.trim()) return v.length > 120 ? v.slice(0, 117) + "..." : v;
  }
  const keys = Object.keys(args);
  return keys.length ? `${keys.length} argument${keys.length === 1 ? "" : "s"}` : "";
}

/**
 * Classify one decoded event against Pi's documented JSON/RPC vocabulary.
 *
 * Everything the agent does other than speak - running tools, executing
 * bash, thinking, compacting, retrying - arrives as its own event type.
 * Handling only assistant text meant a window that showed almost nothing
 * while the agent was busiest, which is exactly when you want to watch.
 *
 * @param {Record<string,unknown>} value
 */
export function classifyEvent(value) {
  const type = typeof value.type === "string" ? value.type : "";

  if (type === "message_update") {
    const ev = value.assistantMessageEvent;
    if (!ev || typeof ev !== "object") return { kind: "silent" };
    const inner = /** @type {Record<string,unknown>} */ (ev);
    switch (inner.type) {
      case "text_delta":
        return typeof inner.delta === "string" ? { kind: "delta", text: inner.delta } : { kind: "silent" };
      case "text_end":
        // Authoritative: replaces whatever the deltas accumulated.
        return typeof inner.content === "string" ? { kind: "text_final", text: inner.content } : { kind: "silent" };
      case "thinking_delta":
        return typeof inner.delta === "string" ? { kind: "thinking", text: inner.delta } : { kind: "silent" };
      case "thinking_end":
        return { kind: "thinking_end" };
      case "toolcall_start":
        return { kind: "tool_start", tool: String(inner.toolName ?? "tool"), detail: "", id: String(inner.id ?? "") };
      case "toolcall_delta":
        // Partial serialized arguments; explicitly not prose.
        return { kind: "silent" };
      case "toolcall_end":
        return { kind: "silent" };
      default:
        return { kind: "silent" };
    }
  }

  if (type === "tool_execution_start") {
    return {
      kind: "tool_start",
      tool: String(value.toolName ?? "tool"),
      detail: argSummary(value.args),
      id: String(value.toolCallId ?? ""),
    };
  }

  if (type === "tool_execution_update") {
    const text = textOf(value.partialResult);
    return text ? { kind: "tool_output", tool: String(value.toolName ?? "tool"), text, id: String(value.toolCallId ?? "") } : { kind: "silent" };
  }

  if (type === "tool_execution_end") {
    return {
      kind: "tool_end",
      tool: String(value.toolName ?? "tool"),
      ok: value.isError !== true,
      text: textOf(value.result),
      ms: typeof value.durationMs === "number" ? value.durationMs : null,
      id: String(value.toolCallId ?? ""),
    };
  }

  if (type === "bash_execution_update") {
    return typeof value.delta === "string" ? { kind: "bash", text: value.delta } : { kind: "silent" };
  }

  if (type === "turn_end") return { kind: "silent" };

  if (type === "compaction_start") {
    return { kind: "notice", text: `Compacting context (${value.reason ?? "threshold"})...` };
  }
  if (type === "compaction_end") {
    return {
      kind: "notice",
      text: value.aborted ? "Compaction aborted." : value.errorMessage ? `Compaction failed: ${value.errorMessage}` : "Context compacted.",
    };
  }
  if (type === "auto_retry_start") {
    return { kind: "notice", text: `Retrying (${value.attempt}/${value.maxAttempts}): ${value.errorMessage ?? ""}`.trim() };
  }
  if (type === "auto_retry_end") {
    return { kind: "notice", text: value.success ? "Retry succeeded." : `Retry failed: ${value.finalError ?? "unknown"}` };
  }
  if (type.startsWith("summarization_retry")) {
    return { kind: "notice", text: `Summarization retry: ${type.replace("summarization_retry_", "")}` };
  }

  // Extension UI. The dialog methods BLOCK the agent until a reply lands
  // on stdin with a matching id, and with no timeout they block forever.
  // Ignoring these is not a cosmetic gap: it deadlocks the agent the first
  // time anything calls confirm.
  if (type === "extension_ui_request") {
    const method = String(value.method ?? "");
    const id = String(value.id ?? "");
    const DIALOGS = ["select", "confirm", "input", "editor"];
    if (DIALOGS.includes(method)) {
      return {
        kind: "ui_dialog",
        method,
        id,
        title: String(value.title ?? ""),
        message: String(value.message ?? ""),
        placeholder: String(value.placeholder ?? ""),
        prefill: String(value.prefill ?? ""),
        options: Array.isArray(value.options) ? value.options.map(String) : [],
        timeout: typeof value.timeout === "number" ? value.timeout : null,
      };
    }
    return {
      kind: "ui_notice",
      method,
      id,
      text: String(value.message ?? value.statusText ?? value.title ?? ""),
      level: String(value.notifyType ?? "info"),
      statusKey: String(value.statusKey ?? ""),
      widgetKey: String(value.widgetKey ?? ""),
      widgetLines: Array.isArray(value.widgetLines) ? value.widgetLines.map(String) : null,
    };
  }

  if (type === "extension_error") {
    return { kind: "error", text: `Extension ${value.extensionPath ?? ""} failed on ${value.event ?? "?"}: ${value.error ?? ""}` };
  }

  if (TERMINAL_EVENTS.includes(type)) return { kind: "terminal", event: type };

  if (type === "response") {
    const ok = value.success === true;
    const data = /** @type {Record<string,unknown>} */ (value.data ?? {});
    const detail = ok
      ? typeof data.disposition === "string" ? data.disposition : "ok"
      : typeof value.error === "string" ? value.error : JSON.stringify(value.error ?? "failed");
    return { kind: "response", ok, command: String(value.command ?? ""), detail };
  }

  if (SILENT.has(type)) return { kind: "silent" };

  const t = displayText(value);
  if (t) return { kind: "text", text: t };
  return { kind: "unknown", type: type || "(no type)" };
}

/**
 * Pull displayable text out of a Pi event without knowing its exact schema.
 *
 * The desktop app must render something useful on the first run, before
 * anyone has confirmed which event names this Pi build emits. Shapes that
 * are not recognised are shown rather than swallowed.
 *
 * @param {Record<string,unknown>} value
 * @returns {string|null}
 */
export function displayText(value) {
  const join = (arr) =>
    arr
      .map((p) => (typeof p === "string" ? p : typeof p?.text === "string" ? String(p.text) : ""))
      .filter(Boolean)
      .join("");

  // `delta` first: it is the field Pi actually streams text in.
  for (const key of ["delta", "text", "content", "message", "chunk"]) {
    const v = value[key];
    if (typeof v === "string" && v.length > 0) return v;
    if (Array.isArray(v)) {
      const j = join(v);
      if (j) return j;
    } else if (v && typeof v === "object") {
      const inner = v.text ?? v.content;
      if (typeof inner === "string" && inner.length > 0) return inner;
      if (Array.isArray(inner)) {
        const j = join(inner);
        if (j) return j;
      }
    }
  }
  return null;
}

/**
 * Reply to an extension_ui_request. The id correlates it to the request.
 *
 * Every dialog must get exactly one of these or the agent waits forever.
 * @param {string} id
 * @param {{confirmed?:boolean, value?:string, cancelled?:boolean}} answer
 */
export function uiResponse(id, answer) {
  const msg = { type: "extension_ui_response", id };
  if (answer.cancelled) msg.cancelled = true;
  else if (typeof answer.confirmed === "boolean") msg.confirmed = answer.confirmed;
  else if (typeof answer.value === "string") msg.value = answer.value;
  else msg.cancelled = true; // never leave a dialog unanswered
  return encode(msg);
}
