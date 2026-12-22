// Run after building codex_monitor_daemon. No account, project session or turn is needed.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = await mkdtemp(join(tmpdir(), "monitor-config-"));
const cwd = join(root, "workspace");
const home = join(root, "codex");
const config = join(home, "config.toml");
const env = { HOME: root, CODEX_HOME: home, PATH: process.env.PATH, TMPDIR: join(root, "tmp") };
const host = "127.0.0.1";
const daemonPath = process.argv[2]
  ? resolve(process.argv[2])
  : fileURLToPath(
      new URL("../src-tauri/target/debug/codex_monitor_daemon", import.meta.url),
    );
const cli = (...args) =>
  execFileSync("codex", args, { cwd, env, timeout: 15000, encoding: "utf8" });
const start = (path, args, extra = {}) =>
  spawn(path, args, {
    cwd,
    env: { ...env, ...extra },
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 45000,
    killSignal: "SIGKILL",
  });

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  const closed = once(child, "close");
  child.kill("SIGKILL");
  await closed;
}

function client(input, output) {
  const lines = createInterface({ input })[Symbol.asyncIterator]();
  const warnings = [];
  let seq = 0;
  const send = (message) => output.write(JSON.stringify(message) + "\n");
  async function request(method, params = {}) {
    const id = ++seq;
    send({ id, method, params });
    for (;;) {
      const { done, value } = await lines.next();
      assert(!done, "RPC closed or timed out during " + method);
      const reply = JSON.parse(value);
      if (reply.method === "configWarning") warnings.push(reply.params.summary);
      if (reply.id !== id) continue;
      assert(!reply.error, "RPC failed during " + method);
      return reply.result;
    }
  }
  return { request, send, warnings };
}

async function withDaemon(run) {
  const listener = createServer();
  listener.listen(0, host);
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((done) => listener.close(done));
  const token = randomUUID();
  const child = start(
    daemonPath,
    ["--listen", host + ":" + port, "--data-dir", join(root, "data")],
    { CODEX_MONITOR_DAEMON_TOKEN: token },
  );
  let socket;
  try {
    const ready = await Promise.race([
      once(child.stderr, "data").then(([data]) =>
        data.toString().includes("listening on"),
      ),
      once(child, "exit").then(() => false),
    ]);
    assert(ready, "Test daemon did not start");
    socket = connect(port, host);
    await once(socket, "connect");
    socket.setTimeout(10000, () => socket.destroy());
    const { request } = client(socket, socket);
    await request("auth", { token });
    await run(request);
  } finally {
    socket?.destroy();
    await stop(child);
  }
}

async function inspect() {
  cli("app-server", "--strict-config", "--print-startup-config");
  const child = start("codex", ["app-server", "--strict-config"]);
  try {
    const { request, send, warnings } = client(child.stdout, child.stdin);
    await request("initialize", {
      clientInfo: { name: "monitor_config_probe", version: "1" },
      capabilities: { experimentalApi: true },
    });
    send({ method: "initialized", params: {} });
    const { config } = await request("config/read", { includeLayers: false });
    async function pages(method, limit) {
      const result = [];
      const seen = new Set();
      let cursor = null;
      do {
        const page = await request(method, { limit, cursor });
        result.push(...page.data);
        cursor = page.nextCursor;
        assert(!seen.has(cursor), "Repeated cursor");
        seen.add(cursor);
      } while (cursor);
      return result;
    }
    const flags = await pages("experimentalFeature/list", 25);
    const models = await pages("model/list", 3);
    assert(
      models.length &&
        models.every(
          (m) =>
            "multiAgentVersion" in m &&
            m.supportsPersonality === false &&
            Array.isArray(m.supportedReasoningEfforts) &&
            "defaultReasoningEffort" in m,
        ),
    );
    assert(
      warnings.every(
        (message) => message.includes("multi_agent") && message.includes("deprecated"),
      ),
      "Unexpected config warning",
    );
    return {
      agents: config.agents,
      features: config.features,
      flag: (name) => flags.find((f) => f.name === name),
      models,
    };
  } finally {
    await stop(child);
  }
}

try {
  await mkdir(cwd);
  await mkdir(home);
  await mkdir(env.TMPDIR);
  assert.equal(cli("--version").trim(), "codex-cli 0.179.0");
  const original =
    "[features]\nmulti_agent=false\n[agents]\nmax_threads=16 # keep\nmax_depth=5\n[agents.review]\ndescription='Review changes'\n";
  const read = () => readFile(config, "utf8");
  await withDaemon(async (rpc) => {
    const settings = await rpc("get_app_settings");
    settings.theme = "dark";
    await rpc("update_app_settings", { settings });
    await assert.rejects(read(), { code: "ENOENT" });
    await writeFile(config, original);
    await rpc("update_app_settings", { settings });
    assert.equal(await read(), original);
    await rpc("set_agents_core_settings", { input: { field: "enabled", value: false } });
    assert.equal(
      await read(),
      original.replace("[agents.review]", "enabled = false\n[agents.review]"),
    );
  });
  const first = await inspect();
  assert.equal(first.agents.enabled, false);
  assert.equal(first.agents.max_concurrent_threads_per_session, 16);
  assert.equal(first.agents.max_depth, 5);
  assert.equal(first.flag("multi_agent").stage, "deprecated");
  for (const key of ["steer", "collaboration_modes", "personality"])
    assert.equal(first.flag(key).stage, "removed");
  const model = first.models.find((m) => m.defaultReasoningEffort);
  await withDaemon(async (rpc) => {
    await rpc("set_agents_core_settings", {
      input: { field: "maxThreads", value: "17" },
    });
    for (const [featureKey, enabled] of [
      ["apps", false],
      ["unified_exec", false],
      ["multi_agent_v2", true],
    ]) {
      await rpc("set_codex_feature_flag", { featureKey, enabled });
    }
    await rpc("create_agent", { input: { name: "plain" } });
    await rpc("create_agent", {
      input: {
        name: "explicit",
        description: "Review",
        model: model.model,
        reasoningEffort: model.defaultReasoningEffort,
      },
    });
    await rpc("update_agent", {
      input: {
        originalName: "explicit",
        name: "explicit",
        description: null,
        keepDescription: false,
      },
    });
  });
  assert.match(await read(), /max_concurrent_threads_per_session=17 # keep/);
  assert.doesNotMatch(await read(), /max_threads/);
  const role = (name) => readFile(join(home, "agents", name + ".toml"), "utf8");
  assert.doesNotMatch(await role("plain"), /model/);
  assert((await role("explicit")).includes('model = "' + model.model + '"'));
  assert(
    (await role("explicit")).includes(
      'model_reasoning_effort = "' + model.defaultReasoningEffort + '"',
    ),
  );
  const second = await inspect();
  assert.equal(second.agents.max_concurrent_threads_per_session, 17);
  assert.equal(second.agents.enabled, false);
  assert.equal(second.agents.plain.description, "plain");
  assert.equal(second.agents.explicit.description, "explicit");
  assert.equal(second.agents.review.description, "Review changes");
  assert.equal(second.flag("multi_agent_v2").enabled, true);
  assert.equal(second.flag("apps").enabled, false);
  assert.equal(second.features.unified_exec, false);
  assert.equal(second.features.apps, false);
  assert.equal(second.features.multi_agent_v2, true);
  // 0.179.0 reports Unified Exec on even after a fresh start with a saved false.
  assert.equal(second.flag("unified_exec").stage, "stable");
  assert.equal(second.flag("unified_exec").enabled, true);
  await withDaemon(async (rpc) => {
    await rpc("set_agents_core_settings", { input: { field: "enabled", value: null } });
    await rpc("set_codex_feature_flag", { featureKey: "apps", enabled: null });
  });
  const third = await inspect();
  assert.equal(third.agents.enabled, null);
  assert.equal(third.features.apps, undefined);
  assert.equal(third.flag("apps").enabled, third.flag("apps").defaultEnabled);
  console.log("Codex 0.179.0 and daemon config round trips passed. No turns started.");
} finally {
  await rm(root, { recursive: true, force: true });
}
