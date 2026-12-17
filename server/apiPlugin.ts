import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Plugin } from 'vite';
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

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
  }
  if (!raw.trim()) {
    throw new StoreError(400, 'Request body is required');
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new StoreError(400, 'Invalid JSON body');
  }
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

export function localApiPlugin(dataDir?: string, cliRunner?: CliRunner): Plugin {
  const store = new LocalStore(dataDir ?? path.resolve(process.cwd(), 'data'));
  const runner =
    cliRunner ??
    new CliRunner({
      workspaceDir: dataDir ? path.dirname(path.resolve(dataDir)) : process.cwd(),
      store,
    });

  return {
    name: 'local-api-plugin',
    configureServer(server) {
      void store.ensureInitialized();

      server.middlewares.use(async (req, res, next) => {
        const url = req.url ? new URL(req.url, 'http://localhost') : null;
        if (!url || !url.pathname.startsWith('/api/')) {
          next();
          return;
        }

        const method = req.method ?? 'GET';
        const pathname = url.pathname.replace(/\/+$/, '');

        try {
          // --- /api/cli/status ---
          if (pathname === '/api/cli/status') {
            if (method === 'GET') {
              const statuses = await runner.getStatuses();
              sendJson(res, 200, statuses);
              return;
            }
            sendJson(res, 405, { error: 'Method Not Allowed' });
            return;
          }

          // --- /api/cli/antigravity | /api/cli/codex | /api/cli/claude ---
          const cliProvider = CLI_ROUTE_MAP[pathname];
          if (cliProvider) {
            if (method !== 'POST') {
              sendJson(res, 405, { error: 'Method Not Allowed' });
              return;
            }

            const body = await readJsonBody<CliRunRequest>(req);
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
              if (!res.writableEnded) {
                handle.cancel();
              }
            });

            await handle.finished;
            if (!res.writableEnded) {
              res.end();
            }
            return;
          }

          // --- /api/problems ---
          if (pathname === '/api/problems') {
            if (method === 'GET') {
              const problems = await store.getProblems();
              sendJson(res, 200, problems);
              return;
            }
            if (method === 'POST') {
              const body = await readJsonBody<CreateProblemInput>(req);
              const created = await store.createProblem(body);
              sendJson(res, 201, created);
              return;
            }
            sendJson(res, 405, { error: 'Method Not Allowed' });
            return;
          }

          // --- /api/problems/:id ---
          const problemMatch = pathname.match(/^\/api\/problems\/([^/]+)$/);
          if (problemMatch) {
            const id = decodeURIComponent(problemMatch[1]);
            if (method === 'PATCH') {
              const body = await readJsonBody<UpdateProblemInput>(req);
              const updated = await store.updateProblem(id, body);
              sendJson(res, 200, updated);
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
              const plans = await store.listStudyPlans();
              sendJson(res, 200, plans);
              return;
            }
            if (method === 'POST') {
              const body = await readJsonBody<CreateStudyPlanInput>(req);
              const created = await store.createStudyPlan(body);
              sendJson(res, 201, created);
              return;
            }
            sendJson(res, 405, { error: 'Method Not Allowed' });
            return;
          }

          // --- /api/study-plans/:id ---
          const planMatch = pathname.match(/^\/api\/study-plans\/([^/]+)$/);
          if (planMatch) {
            const id = decodeURIComponent(planMatch[1]);
            if (method === 'GET') {
              const plan = await store.getStudyPlan(id);
              sendJson(res, 200, plan);
              return;
            }
            if (method === 'PATCH') {
              const body = await readJsonBody<UpdateStudyPlanInput>(req);
              const updated = await store.updateStudyPlan(id, body);
              sendJson(res, 200, updated);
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
            if (!res.writableEnded) {
              res.end();
            }
            return;
          }
          if (err instanceof StoreError) {
            sendJson(res, err.statusCode, { error: err.message });
            return;
          }
          sendJson(res, 500, { error: message });
        }
      });
    },
  };
}
