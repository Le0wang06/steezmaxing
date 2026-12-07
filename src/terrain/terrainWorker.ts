// Terrain worker entry: fetches, decodes and bakes off the main thread.
// Fetches run concurrently; bakes are CPU work and run one at a time in the
// order they arrive (the main thread sends nearest tiles first).

/// <reference lib="webworker" />

import { TerrainJobs, transferables, type JobMessage, type JobReply } from './terrainJobs.ts';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const jobs = new TerrainJobs();

scope.addEventListener('message', (event: MessageEvent<JobMessage>) => {
  const { id, request } = event.data;
  jobs.run(request).then(
    (result) => {
      const reply: JobReply = { id, ok: true, result };
      scope.postMessage(reply, transferables(result));
    },
    (err: unknown) => {
      const reply: JobReply = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
      scope.postMessage(reply);
    },
  );
});
