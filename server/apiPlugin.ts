import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Plugin } from 'vite';
import type {
  CreateProblemInput,
  CreateStudyPlanInput,
  UpdateProblemInput,
  UpdateStudyPlanInput,
} from '../shared/types';
import { LocalStore, StoreError } from './store';

function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw.trim()) {
        reject(new StoreError(400, 'Request body is required'));
        return;
      }
      try {
        resolve(JSON.parse(raw) as T);
      } catch {
        reject(new StoreError(400, 'Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(data));
}

export function localApiPlugin(dataDir?: string): Plugin {
  const store = new LocalStore(dataDir ?? path.resolve(process.cwd(), 'data'));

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
          if (err instanceof StoreError) {
            sendJson(res, err.statusCode, { error: err.message });
            return;
          }
          const message =
            err instanceof Error ? err.message : 'Internal Server Error';
          sendJson(res, 500, { error: message });
        }
      });
    },
  };
}
