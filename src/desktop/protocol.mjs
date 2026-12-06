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

/**
 * Classify one decoded event.
 *
 * Pi streams assistant text as `message_update` events carrying an
 * `assistantMessageEvent` of type `text_delta` with a `delta` string.
 * Those are fragments: rendering each as its own line would produce one
 * bubble per token, so the caller coalesces them until a terminal event.
 *
 * @param {Record<string,unknown>} value
 * @returns {{kind:"delta",text:string}
 *          |{kind:"terminal",event:string}
 *          |{kind:"response",ok:boolean,command:string,detail:string}
 *          |{kind:"text",text:string}
 *          |{kind:"unknown"}}
 */
export function classifyEvent(value) {
  const type = typeof value.type === "string" ? value.type : "";

  if (type === "message_update") {
    const ev = value.assistantMessageEvent;
    if (ev && typeof ev === "object") {
      const inner = /** @type {Record<string,unknown>} */ (ev);
      if (inner.type === "text_delta" && typeof inner.delta === "string") {
        return { kind: "delta", text: inner.delta };
      }
      const t = displayText(inner);
      if (t) return { kind: "delta", text: t };
    }
    return { kind: "unknown" };
  }

  if (TERMINAL_EVENTS.includes(type)) return { kind: "terminal", event: type };

  if (type === "response") {
    const ok = value.success === true;
    const data = /** @type {Record<string,unknown>} */ (value.data ?? {});
    const detail = ok
      ? typeof data.disposition === "string"
        ? data.disposition
        : "ok"
      : typeof value.error === "string"
        ? value.error
        : JSON.stringify(value.error ?? "failed");
    return { kind: "response", ok, command: String(value.command ?? ""), detail };
  }

  const t = displayText(value);
  if (t) return { kind: "text", text: t };
  return { kind: "unknown" };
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
