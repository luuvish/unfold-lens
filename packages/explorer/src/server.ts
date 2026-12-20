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
  isValidBehaviorId,
  isValidCommitHash,
  isValidRecordId,
  reviewBehaviors,
  type ExplanationFile,
  type ReviewIssue,
} from '@unfold-lens/core';
import { listAnalysisIds, readAnalysis, type ArtifactSlice, type LensStore } from '@unfold-lens/store';
import { renderAnalysisHtml, renderAnalysisIndex } from './analysis-report.js';
import {
  buildViewModel,
  type BehaviorView,
  type EvidenceSummary,
  type ExplorerViewModel,
  type SpecEntry,
} from './view-model.js';

export type ExplorerStoreReader = Pick<
  LensStore,
  | 'listAnalyzedCommits'
  | 'loadCommitRecords'
  | 'loadReviews'
  | 'listExplanations'
  | 'getRecord'
  | 'readArtifactSlice'
>;

export interface DiffProviderCommitRequest {
  readonly mode: 'commit';
  readonly baseCommit: string;
  readonly headCommit: string;
}

export interface DiffProviderPlatformRequest {
  readonly mode: 'platform';
  readonly commit: string;
  readonly platforms: readonly string[];
}

export type DiffProviderRequest = DiffProviderCommitRequest | DiffProviderPlatformRequest;

/** 선택적 diff 계산 콜백 (`app`/`cli`가 `@unfold-lens/incremental` 구현을 주입한다). */
export type DiffProvider = (request: DiffProviderRequest) => Promise<unknown> | unknown;

export interface ExplorerServerOptions {
  /** 지정한 저장소의 결과 ID 조회와 정적 현황판을 추가한다. */
  readonly analysisRoot?: string;
  /** 대상 저장소 읽기 전용 스토어 접근자 (`LensStore`). */
  readonly store: ExplorerStoreReader;
  /** 바인딩 호스트 (기본값: `'127.0.0.1'` — 루프백 읽기 전용 경계, `UL-UI-007`). */
  readonly host?: string;
  /** 바인딩 포트 (기본값: `0` — OS가 임시 포트 할당). */
  readonly port?: number;
  /** `GET /api/v1/diff`용 선택적 diff 공급자. 미설정 시 `501 Not Implemented`를 반환한다. */
  readonly diffProvider?: DiffProvider;
  /** `/evidence/:recordId/slice` 기본 최대 미리보기 바이트. */
  readonly maxSliceBytes?: number;
}

export interface ExplorerServerHandle {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  close(): Promise<void>;
}

export interface CommitListEntry {
  readonly commit: string;
  readonly recordsCount: number;
  readonly behaviorsCount: number;
  readonly explanationsCount: number;
}

export interface BehaviorDetailResponse {
  readonly commit: string;
  readonly behavior: BehaviorView;
  readonly explanations: readonly ExplanationFile[];
  readonly evidence: Readonly<Record<string, EvidenceSummary>>;
  readonly issues: readonly ReviewIssue[];
}

export interface SpecificationDetailResponse {
  readonly commit: string;
  readonly specification: SpecEntry;
  readonly record: EvidenceSummary | null;
  readonly behaviors: readonly BehaviorView[];
  readonly explanations: readonly ExplanationFile[];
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

function decodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function hasUnsafeIdChars(value: string): boolean {
  return (
    value.length === 0 ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('..') ||
    /[\u0000-\u001f]/.test(value)
  );
}

/**
 * 저장소에서 단일 커밋의 레코드·검토 입력·설명을 읽어 공유 `ExplorerViewModel`을 계산한다 (`UL-UI-001`).
 */
export async function loadCommitViewModel(
  store: ExplorerStoreReader,
  commit: string,
): Promise<{
  readonly viewModel: ExplorerViewModel;
  readonly linkBehaviorMap: ReadonlyMap<string, string>;
}> {
  const [recordSet, reviews, storedExplanations] = await Promise.all([
    store.loadCommitRecords(commit),
    store.loadReviews(commit),
    store.listExplanations(commit),
  ]);

  const review = reviewBehaviors({
    commit,
    behaviors: reviews.behaviors,
    evidence: recordSet.evidence,
    verifications: recordSet.verifications,
    links: reviews.links,
    specificationSearches: reviews.specificationSearches,
    implementationSearches: reviews.implementationSearches,
  });

  const viewModel = buildViewModel({
    review,
    explanations: storedExplanations.map(item => item.explanation),
    extraRecords: recordSet.records,
  });

  const linkBehaviorMap = new Map<string, string>(
    reviews.links.map(link => [link.id, link.behaviorId]),
  );

  return { viewModel, linkBehaviorMap };
}

async function ensureAnalyzedCommit(
  store: ExplorerStoreReader,
  rawCommit: string,
): Promise<string | HttpErrorResponse> {
  const decoded = decodeSegment(rawCommit);
  if (decoded === null || !isValidCommitHash(decoded)) {
    return {
      status: 400,
      code: 'INVALID_COMMIT',
      message: `Invalid commit hash '${rawCommit}'. Expected a 40 or 64 character lowercase hex SHA.`,
    };
  }
  const analyzed = await store.listAnalyzedCommits();
  if (!analyzed.includes(decoded)) {
    return {
      status: 404,
      code: 'COMMIT_NOT_FOUND',
      message: `Commit '${decoded}' has no recorded analysis data in .unfold-lens/.`,
    };
  }
  return decoded;
}

function parseDiffRequest(
  searchParams: URLSearchParams,
): DiffProviderRequest | HttpErrorResponse {
  const base = searchParams.get('base');
  const head = searchParams.get('head');
  const commit = searchParams.get('commit');
  const platformsRaw = searchParams.get('platforms');

  const hasCommitMode = base !== null || head !== null;
  const hasPlatformMode = commit !== null || platformsRaw !== null;

  if (hasCommitMode && hasPlatformMode) {
    return {
      status: 400,
      code: 'INVALID_DIFF_PARAMS',
      message: 'Specify either (?base=&head=) for commit diff or (?commit=&platforms=) for platform diff, not both.',
    };
  }

  if (hasCommitMode) {
    if (!base || !head || !isValidCommitHash(base) || !isValidCommitHash(head)) {
      return {
        status: 400,
        code: 'INVALID_DIFF_PARAMS',
        message: 'Commit diff requires valid full lowercase hex commit hashes for both base and head.',
      };
    }
    return { mode: 'commit', baseCommit: base, headCommit: head };
  }

  if (hasPlatformMode) {
    if (!commit || !isValidCommitHash(commit)) {
      return {
        status: 400,
        code: 'INVALID_DIFF_PARAMS',
        message: 'Platform diff requires a valid full lowercase hex commit hash.',
      };
    }
    const rawParts = (platformsRaw ?? '').split(',').map(part => part.trim());
    const platforms = rawParts.filter(part => part.length > 0);
    if (platforms.length < 2 || rawParts.some(part => part.length === 0)) {
      return {
        status: 400,
        code: 'INVALID_DIFF_PARAMS',
        message: 'Platform diff requires at least two comma-separated non-empty platform names.',
      };
    }
    return { mode: 'platform', commit, platforms };
  }

  return {
    status: 400,
    code: 'INVALID_DIFF_PARAMS',
    message: 'Missing diff query parameters. Use ?base=<c1>&head=<c2> or ?commit=<c>&platforms=<a,b>.',
  };
}

function isHttpErrorResponse(value: unknown): value is HttpErrorResponse {
  return (
    value !== null &&
    typeof value === 'object' &&
    'status' in value &&
    'code' in value &&
    'message' in value
  );
}

async function serveAnalysis(
  root: string, parts: string[], html: boolean, res: ServerResponse, query?: string,
): Promise<void> {
  if (parts.length === 0) {
    const results = await listAnalysisIds(root);
    if (html) sendAnalysisHtml(res, renderAnalysisIndex(results));
    else sendJson(res, 200, { results });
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
  const view = analysisView(snapshot, item, query);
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
  const { store, diffProvider, maxSliceBytes } = options;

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
      return serveAnalysis(options.analysisRoot, segments.slice(1), true, res, parsedUrl.searchParams.get('q')?.trim() || undefined);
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
      return serveAnalysis(options.analysisRoot, segments.slice(3), false, res, parsedUrl.searchParams.get('q')?.trim() || undefined);
    }

    // 1. GET /api/v1/commits
    if (segments.length === 3 && segments[2] === 'commits') {
      const commits = await store.listAnalyzedCommits();
      const entries: CommitListEntry[] = await Promise.all(
        commits.map(async commit => {
          const [recordSet, reviews, explanations] = await Promise.all([
            store.loadCommitRecords(commit),
            store.loadReviews(commit),
            store.listExplanations(commit),
          ]);
          return {
            commit,
            recordsCount: recordSet.records.length,
            behaviorsCount: reviews.behaviors.length,
            explanationsCount: explanations.length,
          };
        }),
      );
      sendJson(res, 200, { commits: entries });
      return;
    }

    // 6. GET /api/v1/diff
    if (segments.length === 3 && segments[2] === 'diff') {
      const diffReq = parseDiffRequest(parsedUrl.searchParams);
      if (isHttpErrorResponse(diffReq)) {
        sendError(res, diffReq);
        return;
      }
      if (!diffProvider) {
        sendError(res, {
          status: 501,
          code: 'DIFF_PROVIDER_NOT_CONFIGURED',
          message: 'Diff provider is not configured on this explorer server.',
        });
        return;
      }
      const diffResult = await diffProvider(diffReq);
      sendJson(res, 200, diffResult);
      return;
    }

    // Commit-scoped endpoints: /api/v1/commits/:commit/...
    if (segments.length >= 5 && segments[2] === 'commits') {
      const commitOrErr = await ensureAnalyzedCommit(store, segments[3]);
      if (isHttpErrorResponse(commitOrErr)) {
        sendError(res, commitOrErr);
        return;
      }
      const commit = commitOrErr;
      const resource = segments[4];

      // 2. GET /api/v1/commits/:commit/view-model
      if (segments.length === 5 && resource === 'view-model') {
        const { viewModel } = await loadCommitViewModel(store, commit);
        sendJson(res, 200, viewModel);
        return;
      }

      // 3. GET /api/v1/commits/:commit/behaviors/:behaviorId
      if (segments.length >= 6 && resource === 'behaviors') {
        const decodedParts: string[] = [];
        for (const rawPart of segments.slice(5)) {
          const dec = decodeSegment(rawPart);
          if (dec === null) {
            sendError(res, {
              status: 400,
              code: 'INVALID_BEHAVIOR_ID',
              message: 'Malformed percent-encoding in behaviorId.',
            });
            return;
          }
          decodedParts.push(dec);
        }
        const behaviorId = decodedParts.join('/');
        if (!isValidBehaviorId(behaviorId)) {
          sendError(res, {
            status: 400,
            code: 'INVALID_BEHAVIOR_ID',
            message: `Invalid behaviorId slug '${behaviorId}'.`,
          });
          return;
        }

        const { viewModel, linkBehaviorMap } = await loadCommitViewModel(store, commit);
        const behavior = viewModel.behaviors.find(item => item.id === behaviorId);
        if (!behavior) {
          sendError(res, {
            status: 404,
            code: 'BEHAVIOR_NOT_FOUND',
            message: `Behavior '${behaviorId}' was not found for commit '${commit}'.`,
          });
          return;
        }

        const relatedExplanations = viewModel.explanations.filter(
          exp => exp.behaviorIds?.includes(behaviorId) ?? false,
        );
        const evidenceSubset: Record<string, EvidenceSummary> = {};
        for (const [id, summary] of Object.entries(viewModel.evidenceIndex)) {
          if (summary.referencedByBehaviorIds.includes(behaviorId)) {
            evidenceSubset[id] = summary;
          }
        }
        const relatedIssues = viewModel.issues.filter(
          issue => linkBehaviorMap.get(issue.linkId) === behaviorId,
        );

        const body: BehaviorDetailResponse = {
          commit,
          behavior,
          explanations: relatedExplanations,
          evidence: evidenceSubset,
          issues: relatedIssues,
        };
        sendJson(res, 200, body);
        return;
      }

      // 4. GET /api/v1/commits/:commit/specifications/:docId
      if (segments.length === 6 && resource === 'specifications') {
        const docId = decodeSegment(segments[5]);
        if (docId === null || hasUnsafeIdChars(docId)) {
          sendError(res, {
            status: 400,
            code: 'INVALID_SPECIFICATION_ID',
            message: `Invalid specification docId '${segments[5]}'.`,
          });
          return;
        }

        const { viewModel } = await loadCommitViewModel(store, commit);
        const existingSpec = viewModel.entries.bySpecification.find(
          entry => entry.specificationId === docId,
        );
        const recordSummary = viewModel.evidenceIndex[docId] ?? null;

        let specEntry: SpecEntry | undefined = existingSpec;
        if (!specEntry) {
          if (recordSummary && recordSummary.kind === 'doc') {
            specEntry = {
              specificationId: docId,
              label: recordSummary.label,
              ...(recordSummary.path !== undefined ? { path: recordSummary.path } : {}),
              ...(recordSummary.lines !== undefined ? { lines: recordSummary.lines } : {}),
              ...(recordSummary.url !== undefined ? { url: recordSummary.url } : {}),
              behaviorIds: [],
              links: [],
              conformance: [],
              hasConflict: false,
            };
          } else {
            sendError(res, {
              status: 404,
              code: 'SPECIFICATION_NOT_FOUND',
              message: `Specification '${docId}' was not found for commit '${commit}'.`,
            });
            return;
          }
        }

        const behaviorIdSet = new Set(specEntry.behaviorIds);
        const relatedBehaviors = viewModel.behaviors.filter(b => behaviorIdSet.has(b.id));
        const relatedExplanations = viewModel.explanations.filter(
          exp =>
            (exp.behaviorIds ?? []).some(id => behaviorIdSet.has(id)) ||
            (recordSummary?.referencedByExplanationTitles.includes(exp.title) ?? false),
        );

        const body: SpecificationDetailResponse = {
          commit,
          specification: specEntry,
          record: recordSummary,
          behaviors: relatedBehaviors,
          explanations: relatedExplanations,
        };
        sendJson(res, 200, body);
        return;
      }

      // 5. GET /api/v1/commits/:commit/evidence/:recordId/slice
      if (segments.length === 7 && resource === 'evidence' && segments[6] === 'slice') {
        const recordId = decodeSegment(segments[5]);
        if (recordId === null || hasUnsafeIdChars(recordId)) {
          sendError(res, {
            status: 400,
            code: 'INVALID_RECORD_ID',
            message: `Invalid recordId '${segments[5]}'.`,
          });
          return;
        }

        let requestedMaxBytes = maxSliceBytes;
        const maxBytesParam = parsedUrl.searchParams.get('maxBytes');
        if (maxBytesParam !== null) {
          if (!/^[1-9]\d*$/.test(maxBytesParam)) {
            sendError(res, {
              status: 400,
              code: 'INVALID_MAX_BYTES',
              message: `maxBytes must be a positive integer, got '${maxBytesParam}'.`,
            });
            return;
          }
          const parsedMax = Number.parseInt(maxBytesParam, 10);
          if (!Number.isSafeInteger(parsedMax) || parsedMax <= 0) {
            sendError(res, {
              status: 400,
              code: 'INVALID_MAX_BYTES',
              message: `maxBytes must be a positive safe integer, got '${maxBytesParam}'.`,
            });
            return;
          }
          requestedMaxBytes = parsedMax;
        }

        if (!isValidRecordId(recordId)) {
          sendError(res, {
            status: 404,
            code: 'RECORD_NOT_FOUND',
            message: `Record '${recordId}' was not found for commit '${commit}'.`,
          });
          return;
        }

        const existing = await store.getRecord(commit, recordId);
        if (existing === null) {
          sendError(res, {
            status: 404,
            code: 'RECORD_NOT_FOUND',
            message: `Record '${recordId}' was not found for commit '${commit}'.`,
          });
          return;
        }

        const slice: ArtifactSlice = await store.readArtifactSlice(
          commit,
          recordId,
          requestedMaxBytes !== undefined ? { maxPreviewBytes: requestedMaxBytes } : {},
        );
        sendJson(res, 200, slice);
        return;
      }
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
