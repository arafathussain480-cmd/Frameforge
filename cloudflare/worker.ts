import { handleWorkerRequest, type CloudflareWorkerEnv } from './core';

export default {
  async fetch(request: Request, env: CloudflareWorkerEnv): Promise<Response> {
    return handleWorkerRequest(request, env);
  },
};
