import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakePluginHost, makeThreadResponse } from '@get-bb/plugin-sdk/testing';
import type { JsonValue } from '@get-bb/plugin-sdk';
import plugin from '../server.ts';
import { threadMetadata } from '../threads.ts';
import type { Space } from '../model.ts';

test('defineCli registers help, create, list, context, thread-binding, inherit, repowise-query and JSON error envelopes', async () => {
  const metadata = new Map<string, Record<string, JsonValue>>();
  const spaceSeed: Space = {
    id: '5d8b342e-3fbd-4c77-9564-725c77466c97',
    name: 'Platform',
    projectIds: ['api'],
    primaryProjectId: 'api',
    folders: [],
    instructions: 'Follow contracts',
    contextGroup: '',
  };
  const { bb, harness } = createFakePluginHost({
    pluginId: 'project-spaces',
    sdk: {
      projects: { list: async () => [{ id: 'api', name: 'API', gitRemoteUrl: null, sources: [{ type: 'local_path', hostId: 'h1', path: '/api' }] }] },
      hosts: { list: async () => [{ id: 'h1', name: 'Host 1' }] },
      threads: {
        get: async ({ threadId }: { threadId: string }) => makeThreadResponse({ id: threadId, projectId: 'api', sourceThreadId: threadId === 'thr_fork' ? 'thr_src' : null }),
        getPluginMetadata: async ({ threadId }: { threadId: string }) => structuredClone(metadata.get(threadId) ?? {}),
        updatePluginMetadata: async ({ threadId, set = {}, remove = [] }: { threadId: string; set?: Record<string, JsonValue>; remove?: string[] }) => {
          const next: Record<string, JsonValue> = { ...metadata.get(threadId), ...set };
          for (const key of remove) delete next[key];
          metadata.set(threadId, next);
          return next;
        },
      },
    },
    experimental_callHostRpc: async (call) => ({ called: call.method, input: call.input }),
  });

  try {
    await plugin(bb);
    const help = await harness.behavior.runCli(['--help']);
    assert.equal(help.exitCode, 0);
    assert.match(help.stdout, /thread-binding/);
    assert.match(help.stdout, /repowise-query/);

    const badOpt = await harness.behavior.runCli(['list', '--bogus', '--json']);
    assert.equal(badOpt.exitCode, 1);
    assert.equal(JSON.parse(badOpt.stdout).ok, false);

    const created = await harness.behavior.runCli(['create', 'CLI Space', 'api', '--json']);
    assert.equal(created.exitCode, 0, created.stderr);
    const createdSpace = JSON.parse(created.stdout) as Space;
    assert.equal(createdSpace.name, 'CLI Space');

    const listed = await harness.behavior.runCli(['list', '--json']);
    assert.equal(listed.exitCode, 0);
    assert.equal((JSON.parse(listed.stdout) as { spaces: Space[] }).spaces[0]!.id, createdSpace.id);

    const ctx = await harness.behavior.runCli(['context', createdSpace.id, 'api', 'h1', '--json']);
    assert.equal(ctx.exitCode, 0);
    assert.deepEqual((JSON.parse(ctx.stdout) as { paths: string[] }).paths, ['/api']);

    metadata.set('thr_src', { ...threadMetadata({ ...spaceSeed, id: createdSpace.id }, 'space', 'map') } as Record<string, JsonValue>);
    metadata.set('thr_fork', { ...threadMetadata({ ...spaceSeed, id: createdSpace.id }, 'project', 'stale') } as Record<string, JsonValue>);

    const inherited = await harness.behavior.runCli(['inherit', 'thr_fork', '--replace', '--json']);
    assert.equal(inherited.exitCode, 0);
    assert.equal((JSON.parse(inherited.stdout) as { binding: { scope: string } }).binding.scope, 'space');

    const inspected = await harness.behavior.runCli(['thread-binding', 'thr_fork', '--json']);
    assert.equal(inspected.exitCode, 0);
    assert.equal((JSON.parse(inspected.stdout) as { storedScope: string }).storedScope, 'space');

    const queried = await harness.behavior.runCli(['repowise-query', createdSpace.id, 'h1', 'search_codebase', '--repo', 'all', 'find', 'me', '--json']);
    assert.equal(queried.exitCode, 0, queried.stderr);
    assert.equal((harness.inspection.experimental_hostRpcCalls.at(-1)!.input as { query: { arguments: { query: string } } }).query.arguments.query, 'find me');

    const failed = await harness.behavior.runCli(['context', 'missing-space', 'api', 'h1', '--json']);
    assert.equal(failed.exitCode, 1);
    assert.equal((JSON.parse(failed.stdout) as { error: { code: string } }).error.code, 'command_failed');
  } finally {
    await harness.lifecycle.dispose();
  }
});
