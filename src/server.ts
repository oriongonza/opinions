import { createApp } from './app.ts';
import type { RateLimitOptions } from './app.ts';
import { OpinionsStore } from './store.ts';

export interface ServeOptions {
  root: string;
  port: number;
  hostname: string;
  push?: boolean;
  remote?: string;
  rateLimit?: RateLimitOptions | false;
  trustProxy?: boolean;
  repoUrl?: string | null;
  serviceName?: string;
  serviceEmail?: string;
}

export function startServer(options: ServeOptions) {
  const store = new OpinionsStore(options.root, {
    push: options.push,
    remote: options.remote,
    serviceName: options.serviceName,
    serviceEmail: options.serviceEmail,
  });
  const app = createApp(store, {
    rateLimit: options.rateLimit,
    trustProxy: options.trustProxy,
    repoUrl: options.repoUrl,
  });
  return Bun.serve({
    port: options.port,
    hostname: options.hostname,
    fetch(request, server) {
      const ip = server.requestIP(request)?.address;
      return app(request, ip);
    },
  });
}
