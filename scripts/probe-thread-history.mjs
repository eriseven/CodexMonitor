// Run with node scripts/probe-thread-history.mjs and Codex CLI 0.179.0.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const root = await mkdtemp(join(tmpdir(), "monitor-history-"));
const cwd = join(root, "workspace");
const home = join(root, "codex");
const env = { PATH: process.env.PATH, HOME: root, CODEX_HOME: home, NO_PROXY: "127.0.0.1" };
const liveIds = [];
let output = [];
let serial = 0;
const model = createServer((req, res) => {
  req.resume();
  if (!req.url.endsWith("/responses")) return res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const emit = (type, data) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const id = "response_" + ++serial;
  emit("response.created", { response: { id } });
  output.forEach((text, index) => {
    const item = {
      type: "message",
      role: "assistant",
      id: `msg_${serial}_${index}`,
      phase: index === output.length - 1 ? "final_answer" : "commentary",
      content: [{ type: "output_text", text }],
    };
    emit("response.output_item.added", {
      item: { ...item, content: [] },
      output_index: index,
    });
    emit("response.output_text.delta", { delta: text, output_index: index });
    emit("response.output_item.done", { item, output_index: index });
  });
  emit("response.completed", { response: { id, status: "completed" } });
  res.end();
});

async function withServer(run) {
  const child = spawn("codex", ["app-server"], {
    cwd,
    env,
    stdio: ["pipe", "pipe", "inherit"],
    timeout: 90000,
    killSignal: "SIGKILL",
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let seq = 0;
  const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  async function wait(match) {
    const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
    try {
      for (;;) {
        const { value, done } = await lines.next();
        assert(!done, "app-server timed out or exited");
        const event = JSON.parse(value);
        assert.notEqual(event.method, "deprecationNotice", JSON.stringify(event));
        if (event.method === "item/completed" && event.params.item.type === "agentMessage")
          liveIds.push(event.params.item.id);
        if (match(event)) return event;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  async function rpc(method, params) {
    const id = ++seq;
    send({ id, method, params });
    const reply = await wait((event) => event.id === id);
    if (reply.error)
      throw Object.assign(new Error(method + ": " + reply.error.message), reply.error);
    return reply.result;
  }
  try {
    await rpc("initialize", {
      clientInfo: { name: "history_probe", version: "1" },
      capabilities: { experimentalApi: true },
    });
    send({ method: "initialized" });
    await run(rpc, wait);
  } finally {
    if (child.exitCode == null && child.signalCode == null) {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
  }
}

async function probe(historyMode) {
  liveIds.length = 0;
  const expected = [];
  const turnIds = [];
  let threadId;
  const legacy = historyMode === "legacy";
  await withServer(async (rpc, wait) => {
    const { thread } = await rpc("thread/start", {
      cwd,
      historyMode,
      sandbox: "read-only",
      approvalPolicy: "never",
    });
    threadId = thread.id;
    assert.equal(thread.historyMode, historyMode);
    for (let i = 0; i < 7; i++) {
      const text = "question-" + i;
      output = Array.from(
        { length: !legacy && i === 5 ? 256 : 1 },
        (_, j) => `answer-${i}-${j}`,
      );
      expected.push(text, ...output);
      const { turn } = await rpc("turn/start", { threadId, input: [{ type: "text", text }] });
      turnIds.push(turn.id);
      const done = await wait(
        (event) => event.method === "turn/completed" && event.params.turn.id === turn.id,
      );
      assert.equal(
        done.params.turn.status,
        "completed",
        JSON.stringify(done.params.turn.error),
      );
    }
  });
  await withServer(async (rpc) => {
    const params = { threadId, excludeTurns: true };
    const resumed = await rpc("thread/resume", params);
    assert.deepEqual(resumed.thread.turns, []);
    assert.equal(resumed.thread.historyMode, historyMode);
    const base = { threadId, sortDirection: "desc" };
    const turns = { ...base, limit: 5, itemsView: legacy ? "full" : "notLoaded" };
    let page = await rpc("thread/turns/list", {
      ...turns,
      cursor: resumed.turnsBackwardsCursor,
    });
    assert.deepEqual(
      page.data.map((t) => t.id),
      turnIds.slice(-5).reverse(),
    );
    assert(page.data.every((t) => t.itemsView === turns.itemsView));
    let items = [];
    let count = 0;
    if (legacy) {
      await assert.rejects(rpc("thread/items/list", { ...base, limit: 2 }), { code: -32601 });
      for (;;) {
        assert(++count <= 2);
        items = page.data
          .reverse()
          .flatMap((t) => t.items)
          .concat(items);
        if (!page.nextCursor) break;
        page = await rpc("thread/turns/list", { ...turns, cursor: page.nextCursor });
      }
    } else {
      assert(resumed.itemsBackwardsCursor && resumed.turnsBackwardsCursor);
      assert(page.data.every((t) => t.items.length === 0));
      let cursor = resumed.itemsBackwardsCursor;
      do {
        assert(++count <= 10);
        page = await rpc("thread/items/list", { ...base, cursor, limit: 50 });
        assert(
          page.data.length <= 50 && page.data.every((entry) => turnIds.includes(entry.turnId)),
        );
        items = page.data
          .reverse()
          .map((entry) => entry.item)
          .concat(items);
        cursor = page.nextCursor;
      } while (cursor);
    }
    assert.equal(new Set(items.map((item) => item.id)).size, items.length);
    assert.deepEqual(
      items.map((item) => item.text ?? item.content[0].text),
      expected,
    );
    const savedIds = items.filter((i) => i.type === "agentMessage").map((i) => i.id);
    assert.equal(savedIds.length, liveIds.length);
    if (legacy) {
      assert(savedIds.every((id) => /^item-\d+$/.test(id)));
    } else {
      assert.deepEqual(savedIds, liveIds);
    }
    const { thread } = await rpc("thread/fork", params);
    assert.notEqual(thread.id, threadId);
    assert.deepEqual(thread.turns, []);
    const fork = await rpc("thread/turns/list", { ...turns, threadId: thread.id, limit: 2 });
    assert.equal(fork.data.length, 2);
    if (thread.historyMode === "paginated") {
      const body = await rpc("thread/items/list", { ...base, threadId: thread.id, limit: 2 });
      assert.equal(body.data[0].item.text, expected.at(-1));
    }
    console.log(
      historyMode,
      items.length,
      "messages,",
      count,
      "pages, cold resume and fork OK",
    );
  });
  return { threadId, expected, legacy };
}

// Optional end-to-end check against the debug daemon built in this checkout.
async function probeDaemon(threads) {
  const host = "127.0.0.1";
  const lease = createServer().listen(0, host);
  await once(lease, "listening");
  const port = lease.address().port;
  await new Promise((resolve) => lease.close(resolve));
  const token = randomUUID();
  const binary = fileURLToPath(
    new URL("../src-tauri/target/debug/codex_monitor_daemon", import.meta.url),
  );
  const child = spawn(
    binary,
    ["--listen", host + ":" + port, "--data-dir", join(root, "daemon")],
    {
      cwd,
      env: { ...env, CODEX_MONITOR_DAEMON_TOKEN: token },
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 45000,
      killSignal: "SIGKILL",
    },
  );
  let socket;
  try {
    const ready = createInterface({ input: child.stderr });
    for await (const line of ready) {
      if (line.includes("listening on")) break;
    }
    socket = connect(port, host);
    socket.setTimeout(10000, () => socket.destroy());
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
    let id = 0;
    async function rpc(method, params) {
      socket.write(JSON.stringify({ id: ++id, method, params }) + "\n");
      for (;;) {
        const { value, done } = await lines.next();
        assert(!done, method + " disconnected");
        const reply = JSON.parse(value);
        if (reply.id !== id) continue;
        assert(!reply.error, JSON.stringify(reply.error));
        return reply.result;
      }
    }
    await rpc("auth", { token });
    const workspace = await rpc("add_workspace", { path: cwd });
    for (const { threadId, expected, legacy } of threads) {
      const target = { workspaceId: workspace.id, threadId };
      const { result: resumed } = await rpc("resume_thread", target);
      assert.deepEqual(resumed.thread.turns, []);
      const { result: turns } = await rpc("list_thread_turns", {
        ...target,
        cursor: resumed.turnsBackwardsCursor,
        itemsView: legacy ? "full" : "notLoaded",
      });
      assert.equal(turns.data.length, 5);
      const body = await rpc("list_thread_items", {
        ...target,
        cursor: resumed.itemsBackwardsCursor,
      });
      if (legacy) {
        assert.equal(body.error.code, -32601);
        assert.equal(turns.data[0].items.at(-1).text, expected.at(-1));
      } else {
        assert.equal(body.result.data.length, 50);
        assert.equal(body.result.data[0].item.text, expected.at(-1));
        const older = await rpc("list_thread_items", {
          ...target,
          cursor: body.result.nextCursor,
        });
        assert.equal(older.result.data[0].item.text, expected.at(-51));
      }
      const fork = await rpc("fork_thread", target);
      assert.notEqual(fork.result.thread.id, threadId);
      assert.deepEqual(fork.result.thread.turns, []);
    }
    await rpc("remove_workspace", { id: workspace.id });
    console.log("TCP daemon resume, turns, items, continuation, error envelope and fork OK");
  } finally {
    socket?.destroy();
    if (child.exitCode == null && child.signalCode == null) {
      child.kill();
      await once(child, "exit");
    }
  }
}

try {
  await mkdir(cwd);
  await mkdir(home);
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  await writeFile(
    join(home, "config.toml"),
    `model = "gpt-5"
model_provider = "fixture"
[model_providers.fixture]
name = "fixture"
base_url = "http://127.0.0.1:${model.address().port}/v1"
wire_api = "responses"
[analytics]
enabled = false
`,
  );
  await withServer(async (rpc) => {
    const { thread } = await rpc("thread/start", { cwd, historyMode: "paginated" });
    const base = { threadId: thread.id, sortDirection: "desc", limit: 2 };
    assert.deepEqual(thread.turns, []);
    // No persisted rollout exists before turn/start. An item error here alone
    // cannot determine history mode.
    await assert.rejects(rpc("thread/turns/list", { ...base, itemsView: "notLoaded" }), {
      code: -32600,
    });
    await assert.rejects(rpc("thread/items/list", base), { code: -32601 });
    await assert.rejects(rpc("thread/resume", { threadId: thread.id, excludeTurns: true }), {
      code: -32600,
    });
    console.log("empty thread before first prompt OK");
  });
  const threads = [await probe("paginated"), await probe("legacy")];
  if (process.argv.includes("--daemon")) await probeDaemon(threads);
} finally {
  model.close();
  model.closeAllConnections();
  await rm(root, { force: true, recursive: true, maxRetries: 5 });
}
