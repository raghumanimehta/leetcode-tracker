import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Connect, Plugin } from 'vite';
import type {
  CliRunRequest,
  CliStreamEvent,
  CreateProblemInput,
  CreateStudyPlanInput,
  UpdateProblemInput,
  UpdateStudyPlanInput,
} from '../shared/types';
import { CLI_ROUTE_MAP, CliRunner } from './cliRunner';
import { LocalStore, StoreError } from './store';

const MAX_BODY_BYTES = 2 * 1024 * 1024;

async function readJsonObject<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk;
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new StoreError(413, 'Request body too large');
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf-8');
  if (!raw.trim()) {
    throw new StoreError(400, 'Request body is required');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new StoreError(400, 'Invalid JSON body');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new StoreError(400, 'Request body must be a JSON object');
  }
  return parsed as T;
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(data));
}

function writeSseEvent(res: ServerResponse, event: CliStreamEvent): void {
  if (res.writableEnded) return;
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function decodePathParam(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new StoreError(400, 'Malformed URL parameter');
  }
}

function createApiMiddleware(
  store: LocalStore,
  runner: CliRunner,
): Connect.NextHandleFunction {
  return async (req, res, next) => {
    if (!req.url?.startsWith('/api/')) {
      next();
      return;
    }

    try {
      let pathname: string;
      try {
        pathname = new URL(req.url, 'http://localhost').pathname.replace(
          /\/+$/,
          '',
        );
      } catch {
        throw new StoreError(400, 'Malformed request URL');
      }

      const method = req.method ?? 'GET';

      // --- /api/cli/status ---
      if (pathname === '/api/cli/status') {
        if (method !== 'GET') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }
        sendJson(res, 200, await runner.getStatuses());
        return;
      }

      // --- /api/cli/antigravity | /api/cli/codex | /api/cli/claude ---
      const cliProvider = CLI_ROUTE_MAP[pathname];
      if (cliProvider) {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'Method Not Allowed' });
          return;
        }

        const body = await readJsonObject<CliRunRequest>(req);
        const pendingEvents: CliStreamEvent[] = [];
        let headersSent = false;

        const handle = await runner.startRun(cliProvider, body, (event) => {
          if (!headersSent) {
            pendingEvents.push(event);
            return;
          }
          writeSseEvent(res, event);
        });

        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();
        headersSent = true;

        for (const event of pendingEvents) {
          writeSseEvent(res, event);
        }

        res.on?.('close', () => {
          if (!res.writableEnded) handle.cancel();
        });

        await handle.finished;
        if (!res.writableEnded) res.end();
        return;
      }

      // --- /api/problems ---
      if (pathname === '/api/problems') {
        if (method === 'GET') {
          sendJson(res, 200, await store.getProblems());
          return;
        }
        if (method === 'POST') {
          const body = await readJsonObject<CreateProblemInput>(req);
          sendJson(res, 201, await store.createProblem(body));
          return;
        }
        sendJson(res, 405, { error: 'Method Not Allowed' });
        return;
      }

      // --- /api/problems/:id ---
      const problemMatch = pathname.match(/^\/api\/problems\/([^/]+)$/);
      if (problemMatch) {
        const id = decodePathParam(problemMatch[1]);
        if (method === 'PATCH') {
          const body = await readJsonObject<UpdateProblemInput>(req);
          sendJson(res, 200, await store.updateProblem(id, body));
          return;
        }
        if (method === 'DELETE') {
          await store.deleteProblem(id);
          res.statusCode = 204;
          res.end();
          return;
        }
        sendJson(res, 405, { error: 'Method Not Allowed' });
        return;
      }

      // --- /api/study-plans ---
      if (pathname === '/api/study-plans') {
        if (method === 'GET') {
          sendJson(res, 200, await store.listStudyPlans());
          return;
        }
        if (method === 'POST') {
          const body = await readJsonObject<CreateStudyPlanInput>(req);
          sendJson(res, 201, await store.createStudyPlan(body));
          return;
        }
        sendJson(res, 405, { error: 'Method Not Allowed' });
        return;
      }

      // --- /api/study-plans/:id ---
      const planMatch = pathname.match(/^\/api\/study-plans\/([^/]+)$/);
      if (planMatch) {
        const id = decodePathParam(planMatch[1]);
        if (method === 'GET') {
          sendJson(res, 200, await store.getStudyPlan(id));
          return;
        }
        if (method === 'PATCH') {
          const body = await readJsonObject<UpdateStudyPlanInput>(req);
          sendJson(res, 200, await store.updateStudyPlan(id, body));
          return;
        }
        if (method === 'DELETE') {
          await store.deleteStudyPlan(id);
          res.statusCode = 204;
          res.end();
          return;
        }
        sendJson(res, 405, { error: 'Method Not Allowed' });
        return;
      }

      sendJson(res, 404, { error: `Unknown API route: ${pathname}` });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Internal Server Error';
      if (res.headersSent) {
        writeSseEvent(res, { type: 'error', message });
        if (!res.writableEnded) res.end();
        return;
      }
      if (err instanceof StoreError) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      sendJson(res, 500, { error: message });
    }
  };
}

export function localApiPlugin(dataDir?: string, cliRunner?: CliRunner): Plugin {
  const store = new LocalStore(dataDir ?? path.resolve(process.cwd(), 'data'));
  const runner =
    cliRunner ??
    new CliRunner({
      workspaceDir: dataDir ? path.dirname(path.resolve(dataDir)) : process.cwd(),
      store,
    });
  const middleware = createApiMiddleware(store, runner);

  return {
    name: 'local-api-plugin',
    configureServer(server) {
      store.ensureInitialized().catch(console.error);
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      store.ensureInitialized().catch(console.error);
      server.middlewares.use(middleware);
    },
  };
}
