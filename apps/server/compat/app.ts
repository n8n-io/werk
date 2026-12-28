import {mkdirSync, writeSync} from 'node:fs';

/**
 * One start of the app from the checkout at `root`, which may be an older one, so only what both have is used:
 *   app.ts <root> <files | database | url#token> <folder> <steps as JSON>
 */
const [root, where, dir, steps] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
];

const {bootHost, plainCipher, passthroughImages} = await import(
  `${root}/packages/host/src/index.ts`
);

const {LocalSandbox, localSandboxes} = await import(
  `${root}/packages/sandbox/src/index.ts`
);

const [url, token] = where.split('#');
const usage = {
  inputTokens: {total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 1, text: 1, reasoning: 0},
};

/** Runs the command of a `run <command>!` message, and answers anything else. */
const model = {
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'fake',
  supportedUrls: {},
  doStream: async ({
    prompt,
    tools,
  }: {
    prompt: {role: string; content: unknown}[];
    tools: {name: string}[];
  }) => {
    const last = prompt.at(-1)!;
    const command =
      last.role === 'user' &&
      /run ([\w ]+)!/.exec(JSON.stringify(last.content))?.[1];

    return {
      stream: new ReadableStream({
        start(c) {
          if (command)
            c.enqueue({
              type: 'tool-call',
              toolCallId: `c${process.pid}`,
              // Later apps run commands only from a script.
              ...(tools.some(t => t.name === 'run_command')
                ? {
                    toolName: 'run_command',
                    input: JSON.stringify({command}),
                  }
                : {
                    toolName: 'run_script',
                    input: JSON.stringify({
                      title: 'A command',
                      code: `await sh(${JSON.stringify(command)});`,
                    }),
                  }),
            });
          else {
            c.enqueue({type: 'text-start', id: 't'});
            c.enqueue({type: 'text-delta', id: 't', delta: 'answered'});
            c.enqueue({type: 'text-end', id: 't'});
          }

          c.enqueue({
            type: 'finish',
            usage,
            finishReason: {unified: command ? 'tool-calls' : 'stop', raw: 'x'},
          });

          c.close();
        },
      }),
    };
  },
};

mkdirSync(`${dir}/work`, {recursive: true});

const host = await bootHost({
  ...(token ? {account: {serverUrl: url, token}} : {storage: where}),
  env: {
    dataDir: `${dir}/data`,
    homeDir: `${dir}/home`,
    cipher: plainCipher,
    images: passthroughImages,
    sandboxes: localSandboxes('none'),
    mcp: 'disabled',
    globalSkills: false,
    featureFlags: {scriptMode: false, mods: false},
  },
  loadCatalog: false,
  picksUpThreads: true,
});

const ctx = host.context;

ctx.runtime = () => ({
  model,
  sandbox: new LocalSandbox({root: `${dir}/work`, isolation: 'none'}),
  inputs: {image: true, pdf: false},
  label: 'fake',
});

async function until(check: () => unknown, what: string) {
  const deadline = Date.now() + 45_000;

  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await new Promise(r => setTimeout(r, 25));
  }
}

const threadId = () =>
  ctx.store.threads.find((t: {title: string}) => t.title === 't')?.id;

const said = async (id: string) =>
  (await ctx.store.loadThread(id)).events.filter(
    (e: {type: string}) => e.type === 'turn.started',
  ).length;

const does: Record<string, (text: string) => Promise<unknown>> = {
  async create() {
    const {store} = ctx;
    const input = {
      name: 'p',
      sources: [{kind: 'folder', path: `${dir}/work`}],
    };

    // A workspace was called a project in older apps.
    const workspace = store.createWorkspace
      ? store.createWorkspace(input)
      : store.createProject(input);

    store.createThread(workspace.id, 't', undefined, undefined, 'local', {
      policy: 'yolo',
    });

    await store.flush();
  },
  async say(text) {
    // An app that keeps its own copy gets the thread and what was said in it first.
    await until(threadId, 'the thread is here');
    const id = threadId();
    await until(
      async () => (await said(id)) >= Number(process.env.SAID ?? 0),
      'the thread is up to date',
    );

    await ctx.startTurn(id, {text, attachments: []});
    await until(() => ctx.threads.status(id) === 'idle', `${text} is answered`);
    await ctx.threads.flush();
  },
  /** Starts a command that doesn't end, and dies during it. */
  async die(text) {
    const id = threadId();
    await ctx.startTurn(id, {text, attachments: []});
    await until(
      () =>
        ctx.threads
          .cachedEvents(id)
          .findLast((e: {type: string}) => /^t(urn|ool)\./.test(e.type))
          ?.type === 'tool.started',
      'the command runs',
    );

    await new Promise(r => setTimeout(r, 700));
    process.kill(process.pid, 'SIGKILL');
    await new Promise(() => {});
  },
};

for (const [step, text] of JSON.parse(steps) as [string, string][])
  await does[step]!(text);

const {history, events} = await ctx.store.loadThread(threadId());
// Time for an app that keeps its own copy to send it.
if (token) await new Promise(r => setTimeout(r, 6_000));
writeSync(1, `\nTHREAD ${JSON.stringify({history, events})}\n`);
await host.dispose(1000);
process.exit(0);
