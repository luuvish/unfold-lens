import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { URL } from 'node:url';
import {
  analysisView,
  CorruptionError,
  SchemaError,
} from '@unfold-lens/core';
import { analysisPage, listAnalysisIds, readAnalysis } from '@unfold-lens/store';
import { renderAnalysisHtml, renderAnalysisIndex } from './analysis-report.js';

export interface ExplorerServerOptions {
  readonly analysisRoot: string;
  readonly host?: string;
  readonly port?: number;
}

export interface ExplorerServerHandle {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

interface HttpErrorResponse {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly headers?: Readonly<Record<string, string>>;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(payload);
}

function sendError(res: ServerResponse, err: HttpErrorResponse): void {
  sendJson(
    res,
    err.status,
    {
      error: {
        code: err.code,
        message: err.message,
      },
    },
    err.headers,
  );
}

async function serveAnalysis(
  root: string, parts: string[], html: boolean, res: ServerResponse, params: URLSearchParams,
): Promise<void> {
  if (parts.length === 0) {
    if (html) sendAnalysisHtml(res, renderAnalysisIndex(await analysisPage(root, Number(params.get('page') ?? '1'))));
    else sendJson(res, 200, { results: await listAnalysisIds(root) });
    return;
  }
  if (parts.length !== 1 && !(parts.length === 3 && parts[1] === 'items')) {
    sendError(res, { status: 404, code: 'NOT_FOUND', message: '결과 조회 경로를 찾을 수 없습니다.' });
    return;
  }
  const [id, , item] = parts;
  if (!/^result_[a-f0-9]{64}$/.test(id) || (item !== undefined && !/^item_[a-f0-9]{64}$/.test(item))) {
    sendError(res, { status: 400, code: 'INVALID_ID', message: '결과 또는 항목 ID가 잘못되었습니다.' });
    return;
  }
  if (!(await listAnalysisIds(root)).includes(id)) {
    sendError(res, { status: 404, code: 'RESULT_NOT_FOUND', message: '분석 결과가 없습니다.' });
    return;
  }
  const snapshot = await readAnalysis(root, id);
  if (item && !snapshot.items.some(i => i.id === item)) {
    sendError(res, { status: 404, code: 'ITEM_NOT_FOUND', message: '해당 결과에 항목이 없습니다.' });
    return;
  }
  const view = analysisView(snapshot, item, params.get('q')?.trim() || undefined, params.get('group') ?? undefined);
  if (!html) {
    sendJson(res, 200, view);
    return;
  }
  sendAnalysisHtml(res, renderAnalysisHtml(view, true));
}

function sendAnalysisHtml(res: ServerResponse, body: string) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  });
  res.end(body);
}

/**
 * `/api/v1` 읽기 전용 HTTP 요청 리스너를 생성한다 (`UL-UI-005`, `UL-UI-006`, `UL-UI-007`).
 */
export function createExplorerRequestListener(
  options: ExplorerServerOptions,
): (req: IncomingMessage, res: ServerResponse) => void {

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method !== 'GET') {
      sendError(res, {
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        message: `Method '${method}' is not allowed on read-only explorer API. Only GET is supported.`,
        headers: { Allow: 'GET' },
      });
      return;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      sendError(res, {
        status: 400,
        code: 'INVALID_URL',
        message: 'Malformed request URL.',
      });
      return;
    }

    // URL-encoded `%2F`를 경로 구분자와 분리 보존하기 위해 raw pathname을 먼저 `/`로 분할한다.
    const rawPathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';
    const segments = rawPathname.split('/').slice(1); // ['api', 'v1', ...]

    if (options.analysisRoot && segments[0] === 'results') {
      return serveAnalysis(options.analysisRoot, segments.slice(1), true, res, parsedUrl.searchParams);
    }

    if (segments[0] !== 'api' || segments[1] !== 'v1') {
      sendError(res, {
        status: 404,
        code: 'NOT_FOUND',
        message: `Endpoint '${rawPathname}' was not found.`,
      });
      return;
    }

    if (options.analysisRoot && segments[2] === 'results') {
      return serveAnalysis(options.analysisRoot, segments.slice(3), false, res, parsedUrl.searchParams);
    }

    sendError(res, {
      status: 404,
      code: 'NOT_FOUND',
      message: `Endpoint '${rawPathname}' was not found.`,
    });
  };

  return (req: IncomingMessage, res: ServerResponse): void => {
    void handleRequest(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof SchemaError) {
        sendError(res, {
          status: 400,
          code: 'SCHEMA_ERROR',
          message: err.message,
        });
        return;
      }
      if (err instanceof CorruptionError) {
        sendError(res, {
          status: 500,
          code: 'CORRUPTION_ERROR',
          message: err.message,
        });
        return;
      }
      sendError(res, {
        status: 500,
        code: 'INTERNAL_ERROR',
        message: 'Unexpected internal error while handling read-only explorer API request.',
      });
    });
  };
}

/**
 * 읽기 전용 탐색 HTTP JSON API 서버(`/api/v1`)를 시작한다 (`UL-UI-005`, `UL-UI-006`, `UL-UI-007`).
 * 기본 바인딩 호스트는 `'127.0.0.1'`, 기본 포트는 `0`(임시 포트)이다.
 */
export async function startExplorerServer(
  options: ExplorerServerOptions,
): Promise<ExplorerServerHandle> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new SchemaError('루프백 주소만 사용할 수 있습니다.');

  const listener = createExplorerRequestListener(options);
  const server = createServer(listener);

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const onError = (err: Error): void => {
      server.off('listening', onListening);
      rejectPromise(err);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolvePromise();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  const addr = server.address();
  if (addr === null || typeof addr === 'string') {
    throw new Error('Explorer HTTP server did not bind to an IP address and port.');
  }
  const boundHost = addr.address.includes(':') ? `[${addr.address}]` : addr.address;
  const url = `http://${boundHost}:${addr.port}`;

  return {
    server,
    host: addr.address,
    port: addr.port,
    url,
    close(): Promise<void> {
      return new Promise<void>((resolvePromise, rejectPromise) => {
        server.close(err => {
          if (err) rejectPromise(err);
          else resolvePromise();
        });
      });
    },
  };
}
