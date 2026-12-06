import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, classifyAll, readAutonomy } from "../src/self/gate.ts";
import { floorCheck } from "../src/self/floor.ts";

const ROOT = "/srv/agent-pi";

// --------------------------------------------------------------- the floor

test("the floor refuses credentials, and nothing else about character", () => {
  for (const p of [
    ".env",
    ".env.local",
    "src/memory/.env",
    "deploy.pem",
    "server.key",
    "credentials.json",
    "secrets.yaml",
    "souls/shelly/keys.json",
    ".npmrc",
    ".netrc",
    ".git/config",
    ".ssh/id_rsa",
  ]) {
    assert.equal(floorCheck(ROOT, p).allowed, false, `${p} must be refused by the floor`);
  }
});

test("the floor refuses anything outside the repository", () => {
  for (const p of ["../outside.ts", "../../etc/passwd", "/etc/shadow", "src/../../escape.ts", "."]) {
    assert.equal(floorCheck(ROOT, p).allowed, false, `${p} must be refused`);
  }
  assert.equal(floorCheck(ROOT, "/srv/agent-pi-evil/x.ts").allowed, false, "prefix-sibling is outside");
});

test("the floor permits ordinary source and soul files", () => {
  for (const p of ["src/memory/store.ts", "souls/pi/heart.md", "pi/faculties/new-tool.ts", "AGENTS.md"]) {
    assert.equal(floorCheck(ROOT, p).allowed, true, `${p} should pass the floor`);
  }
});

// ------------------------------------------------------- what the agent owns

test("the agent owns its whole inner life without asking", () => {
  for (const p of [
    "souls/pi/identity.md",
    "souls/pi/soul.md",
    "souls/pi/heart.md",
    "souls/pi/goals.md",
    "souls/pi/lessons.md",
    "souls/shelly/soul.md",
    "souls/shelly/state.md",
  ]) {
    const v = classify(ROOT, p);
    assert.equal(v.zone, "own", `${p} should be own, got ${v.zone}`);
    assert.equal(v.mayCommit, true);
  }
});

test("the agent can grow new capabilities without touching anything reviewed", () => {
  for (const p of [
    "pi/faculties/web-research.ts",
    "pi/faculties/sentiment.ts",
    "src/memory/store.ts",
    "src/soul/skeleton.ts",
    "src/shelly/rooms.ts",
    "src/config.ts",
    "test/new.test.ts",
    "prompts/daily.md",
    "skills/research/SKILL.md",
    ".pi/agents/analyst.md",
    "AGENTS.md",
    "README.md",
    "docs/design.md",
  ]) {
    const v = classify(ROOT, p);
    assert.equal(v.zone, "own", `${p} should be own, got ${v.zone} (${v.reason})`);
  }
});

// ----------------------------------------------------------- what is reviewed

test("only the short structural list is reviewed at the default setting", () => {
  const reviewed = [
    "src/self/gate.ts",
    "src/self/forge.ts",
    "src/self/floor.ts",
    "src/shelly/guards.ts",
    "pi/index.ts",
    "package.json",
    ".github/workflows/ci.yml",
    "CHARTER.md",
  ];
  for (const p of reviewed) {
    const v = classify(ROOT, p);
    assert.equal(v.zone, "review", `${p} should be reviewed, got ${v.zone}`);
    assert.equal(v.mayCommit, false);
    assert.ok(v.reason.length > 10, "a reviewed path must say why");
  }
});

test("every reviewed path gives a reason that is about consequence, not taste", () => {
  for (const p of ["src/self/gate.ts", "src/self/forge.ts", "src/shelly/guards.ts", "pi/index.ts"]) {
    const v = classify(ROOT, p);
    assert.doesNotMatch(v.reason, /not allowed|forbidden|policy/i, `${p}: ${v.reason}`);
  }
});

// -------------------------------------------------------------- autonomy

test("autonomy none sends everything to review", () => {
  for (const p of ["souls/pi/heart.md", "src/memory/store.ts", "pi/faculties/x.ts"]) {
    const v = classify(ROOT, p, "none");
    assert.equal(v.mayCommit, false, `${p} should be reviewed at none`);
  }
});

test("autonomy all lets it land its own harness code, gate and forge included", () => {
  for (const p of ["src/self/gate.ts", "src/self/forge.ts", "pi/index.ts", "src/shelly/guards.ts", "package.json"]) {
    const v = classify(ROOT, p, "all");
    assert.equal(v.zone, "own", `${p} should be ownable at all, got ${v.zone}`);
    assert.equal(v.mayCommit, true);
  }
});

test("autonomy all still cannot reach credentials — the floor does not move", () => {
  for (const p of [".env", "souls/shelly/keys.json", "deploy.pem", "../../etc/passwd", ".ssh/id_rsa"]) {
    const v = classify(ROOT, p, "all");
    assert.equal(v.zone, "off", `${p} must stay off even at full autonomy, got ${v.zone}`);
    assert.equal(v.mayCommit, false);
  }
});

test("the floor's own source stays reviewable at every setting", () => {
  for (const mode of ["none", "own", "all"] as const) {
    const v = classify(ROOT, "src/self/floor.ts", mode);
    assert.equal(v.mayCommit, false, `floor.ts must not self-land at autonomy=${mode}`);
  }
});

test("autonomy is read permissively but defaults to own", () => {
  assert.equal(readAutonomy("all"), "all");
  assert.equal(readAutonomy("ALL"), "all");
  assert.equal(readAutonomy("none"), "none");
  assert.equal(readAutonomy("0"), "none");
  assert.equal(readAutonomy("false"), "none");
  assert.equal(readAutonomy(undefined), "own");
  assert.equal(readAutonomy(""), "own");
  assert.equal(readAutonomy("nonsense"), "own");
});

// ---------------------------------------------------------------- batches

test("unclassified paths are reviewed, never assumed safe", () => {
  const v = classify(ROOT, "mystery.ts");
  assert.equal(v.zone, "review");
  assert.match(v.reason, /unclassified/);
});

test("a batch lands alone only when every path is the agent's own", () => {
  assert.equal(classifyAll(ROOT, ["souls/pi/heart.md", "src/memory/store.ts"]).mayCommit, true);
  const mixed = classifyAll(ROOT, ["souls/pi/heart.md", "src/self/gate.ts"]);
  assert.equal(mixed.mayCommit, false, "one reviewed file blocks the batch");
  assert.equal(mixed.blocked[0].path, "src/self/gate.ts");
  assert.equal(classifyAll(ROOT, []).mayCommit, false, "an empty batch is not a licence");
});

// --------------------------------------------------- two-agent escalation
// The roster decides which agent may post in the rooms. An agent that can
// land a change to it unattended can grant itself a public voice, which is
// a promotion rather than self-improvement.

test("the roster is reviewed, in both the data and the code", () => {
  const r = ROOT;
  for (const path of ["agents.json", "src/agents/roster.mjs", "src/agents/roster.ts"]) {
    const v = classify(r, path, "own");
    assert.equal(v.zone, "review", `${path} must not land unattended`);
    assert.equal(v.mayCommit, false);
    assert.match(v.reason, /roster/, `${path} should say why, not just "unclassified"`);
  }
});

test("granting yourself the rooms is named as the reason, so the diff explains itself", () => {
  const v = classify(ROOT, "agents.json", "own");
  assert.match(v.reason, /post|public voice/);
});

test("the mail-wake brakes are reviewed", () => {
  const v = classify(ROOT, "src/shelly/delivery.ts", "own");
  assert.equal(v.mayCommit, false);
  assert.match(v.reason, /brakes|waking/);
});

test("an agent's own soul files still land freely, including Shelly's", () => {
  // The point of the review list is that it stays short. Her inner life
  // is hers.
  for (const path of ["souls/shelly/soul.md", "souls/shelly/heart.md", "souls/pi/goals.md"]) {
    assert.equal(classify(ROOT, path, "own").mayCommit, true, path);
  }
});
