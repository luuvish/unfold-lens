import * as path from 'node:path';
import {
  EnvironmentError,
  SchemaError,
  isValidBehaviorId,
  isValidCommitHash,
  isValidLinkId,
  isValidRecordId,
  normalizePosixRelativePath,
  validateBehavior,
  validateLink,
  validateRecord,
  validateScopeSearch,
  type AnyRecord,
  type Behavior,
  type DocRecord,
  type EnvConfigFile,
  type EnvProfile,
  type Link,
  type LinkKind,
  type RecordKind,
  type ScopeSearch,
  type VerificationRecord,
} from '@unfold-lens/core';
import type {
  Adapter,
  Runner,
  RunnerKind,
  ToolchainProvider,
} from '@unfold-lens/plugin-sdk';
import {
  openLensStore,
  type CommitRecordSet,
  type LensStore,
} from '@unfold-lens/store';
import {
  ToolchainManager,
  createToolchainManager,
} from '@unfold-lens/toolchains';
import {
  ContainerRunner,
  DefaultPluginRegistry,
  ImportRunner,
  LocalRunner,
  RemoteRunner,
  loadPlugins,
  type LoadedPluginInfo,
} from '@unfold-lens/runners';
import {
  AdapterRegistry,
  createDefaultAdapterRegistry,
  mintRecord,
} from '@unfold-lens/adapters';

export interface AppRuntimeOptions {
  readonly targetRoot: string;
  readonly plugins?: readonly string[];
  readonly globalPluginDir?: string;
  readonly discoverGlobalPlugins?: boolean;
  readonly discoverInstallPlugins?: boolean;
  readonly readEnvConfigPlugins?: boolean;
  readonly runnerOverrides?: Readonly<Partial<Record<RunnerKind, Runner>>>;
}

export interface AppRuntime {
  readonly targetRoot: string;
  readonly store: LensStore;
  readonly envConfig: EnvConfigFile | null;
  readonly registry: DefaultPluginRegistry;
  readonly toolchainManager: ToolchainManager;
  readonly adapterRegistry: AdapterRegistry;
  readonly loadedPlugins: readonly LoadedPluginInfo[];
  getRunner(kind: RunnerKind): Runner;
  listRunners(): readonly Runner[];
}

export interface ResolvedProfileSelection {
  readonly name?: string;
  readonly profile?: EnvProfile;
}

/**
 * 대상 저장소 루트를 기준으로 `LensStore`, `ToolchainManager`, `AdapterRegistry`,
 * 내장 `Runner` 4종, 그리고 신뢰 경계 내부 npm 플러그인(`loadPlugins`)을 조립한다.
 * 대상 저장소의 `node_modules/`에서는 플러그인을 절대 탐색·로드하지 않는다 (`UL-COL-005`, `UL-SAFE-005`).
 */
export async function createAppRuntime(options: AppRuntimeOptions): Promise<AppRuntime> {
  const targetRoot = path.resolve(options.targetRoot);
  const store = openLensStore(targetRoot);
  const envConfig = await store.loadEnvConfig().catch(() => null);

  const registry = new DefaultPluginRegistry();
  const toolchainManager = createToolchainManager();
  const adapterRegistry = createDefaultAdapterRegistry();

  const pluginLoadResult = await loadPlugins({
    targetRoot,
    registry,
    store,
    ...(options.plugins !== undefined ? { plugins: options.plugins } : {}),
    ...(options.globalPluginDir !== undefined ? { globalPluginDir: options.globalPluginDir } : {}),
    discoverGlobalPlugins: options.discoverGlobalPlugins ?? false,
    discoverInstallPlugins: options.discoverInstallPlugins ?? false,
    readEnvConfig: options.readEnvConfigPlugins ?? true,
  });

  for (const provider of registry.toolchainProviders) {
    toolchainManager.registerProvider(provider);
  }
  for (const adapter of registry.adapters) {
    adapterRegistry.register(adapter, { replace: true });
  }

  const sanitizedBaseEnv: Record<string, string | undefined> = { ...process.env };
  // 상위 Node 테스트 러너 컨텍스트(`NODE_TEST_CONTEXT`)가 대상의 `node --test` 실행을
  // 재귀 호출로 오판해 건너뛰지 않도록 자식 실행 기본 환경에서 제거한다.
  delete sanitizedBaseEnv.NODE_TEST_CONTEXT;

  const builtinRunners: Record<RunnerKind, Runner> = {
    local: new LocalRunner({ baseEnv: sanitizedBaseEnv }),
    container: new ContainerRunner(),
    import: new ImportRunner(),
    remote: new RemoteRunner(),
  };

  const getRunner = (kind: RunnerKind): Runner => {
    const override = options.runnerOverrides?.[kind];
    if (override) return override;
    // 플러그인이 같은 kind의 Runner를 등록했다면 마지막 등록 항목을 우선 사용한다.
    const pluginRunners = registry.runners.filter(r => r.kind === kind);
    if (pluginRunners.length > 0) {
      return pluginRunners[pluginRunners.length - 1];
    }
    return builtinRunners[kind];
  };

  const listRunners = (): readonly Runner[] => {
    const kinds: readonly RunnerKind[] = ['local', 'container', 'import', 'remote'];
    const result: Runner[] = kinds.map(k => getRunner(k));
    // 기본 4종 외에 이름이 다른 추가 플러그인 Runner가 있으면 함께 노출한다.
    const seen = new Set<Runner>(result);
    for (const r of registry.runners) {
      if (!seen.has(r)) {
        seen.add(r);
        result.push(r);
      }
    }
    return result;
  };

  return {
    targetRoot,
    store,
    envConfig,
    registry,
    toolchainManager,
    adapterRegistry,
    loadedPlugins: pluginLoadResult.loaded,
    getRunner,
    listRunners,
  };
}

/**
 * `.unfold-lens/config/env.json`과 `--profile` 플래그로부터 사용할 프로필을 해석한다.
 * 명시적 `--profile`이 존재하지 않으면 `EnvironmentError`(종료 코드 5)를 던진다.
 */
export function resolveProfileSelection(
  envConfig: EnvConfigFile | null,
  profileName?: string,
): ResolvedProfileSelection {
  if (profileName !== undefined && profileName.trim().length > 0) {
    const trimmed = profileName.trim();
    const profile = envConfig?.profiles[trimmed];
    if (!profile) {
      throw new EnvironmentError(
        `Profile '${trimmed}' was not found in .unfold-lens/config/env.json`,
        {
          details: {
            profileName: trimmed,
            availableProfiles: Object.keys(envConfig?.profiles ?? {}),
          },
        },
      );
    }
    return { name: trimmed, profile };
  }

  const defaultName = envConfig?.defaultProfile;
  if (defaultName && envConfig?.profiles[defaultName]) {
    return { name: defaultName, profile: envConfig.profiles[defaultName] };
  }
  return {};
}

/**
 * 대상 저장소에서 커밋 리비전(기본 `'HEAD'`)을 전체 소문자 16진수 커밋 해시로 해석한다.
 */
export async function resolveTargetCommit(
  targetRoot: string,
  commitRev?: string,
): Promise<string> {
  const store = openLensStore(targetRoot);
  return store.resolveCommit(commitRev ?? 'HEAD');
}

// ---------------------------------------------------------------------------
// 마크다운 명세(`doc`) 정적 스캔 (`collect --level L1` 및 자기 적용용)
// ---------------------------------------------------------------------------

const SPEC_DOC_FILE_LIMIT =
  '정적 마크다운 명세 스캔으로 추출한 문서·조항 위치이며 의미적 해석은 포함하지 않는다.';

const IGNORED_ROOT_MARKDOWN_NAMES = new Set([
  'license.md',
  'changelog.md',
  'history.md',
  'contributing.md',
  'code_of_conduct.md',
  'security.md',
  'notice.md',
]);

function isCandidateSpecDocPath(posixPath: string): boolean {
  const lower = posixPath.toLowerCase();
  if (!lower.endsWith('.md')) return false;
  if (
    lower.startsWith('node_modules/') ||
    lower.includes('/node_modules/') ||
    lower.startsWith('.unfold-lens/') ||
    lower.includes('/.unfold-lens/') ||
    lower.startsWith('external/') ||
    lower.includes('/external/') ||
    lower.startsWith('vendor/') ||
    lower.includes('/vendor/') ||
    lower.startsWith('target/') ||
    lower.includes('/target/')
  ) {
    return false;
  }

  // 루트 마크다운 문서(README, SPEC, UPSTREAM_ISSUES, CUSTOM_FEATURES, TESTING 등) — 변경 이력/라이선스 제외
  if (!lower.includes('/')) {
    return !IGNORED_ROOT_MARKDOWN_NAMES.has(lower);
  }

  // 명세·문서 디렉터리 (`doc/spec/`, `docs/spec/`, `spec/`, `specs/`, `docs/`)
  if (
    lower.startsWith('doc/spec/') ||
    lower.startsWith('docs/spec/') ||
    lower.startsWith('spec/') ||
    lower.startsWith('specs/') ||
    lower.startsWith('docs/')
  ) {
    return true;
  }

  // 워크스페이스 크레이트/패키지 README (`crates/*/README.md`, `packages/*/README.md`, `plugins/*/README.md`)
  if (/^(?:crates|packages|plugins)\/[^/]+\/readme\.md$/.test(lower)) {
    return true;
  }

  return false;
}

/**
 * 커밋 트리의 마크다운 명세 문서(`README.md`, `doc/spec/*.md`, 루트 설계/이슈 문서 등)에서
 * 문서 단위 및 요구사항 ID(`UL-*-NNN` 표 행) `doc` 레코드를 정적 추출한다.
 */
export async function collectSpecDocRecords(
  store: LensStore,
  commit: string,
  pathPrefixes?: readonly string[],
): Promise<readonly DocRecord[]> {
  const allFiles = await store.gitListCommitFiles(commit);
  const normalizedPrefixes =
    pathPrefixes && pathPrefixes.length > 0
      ? pathPrefixes.map(p => normalizePosixRelativePath(p, 'path'))
      : null;
  const specFiles = allFiles
    .filter(isCandidateSpecDocPath)
    .filter(p => {
      if (normalizedPrefixes === null) return true;
      if (!p.includes('/')) return true;
      return normalizedPrefixes.some(prefix => p === prefix || p.startsWith(`${prefix}/`));
    })
    .sort();
  if (specFiles.length === 0) return [];

  const recordsById = new Map<string, DocRecord>();
  const reqRowPattern =
    /^\|\s*`?(UL-[A-Z]+-\d{3,})`?\s*\|\s*(\d+)\s*\|/;

  for (const posixPath of specFiles) {
    const content = await store.readCommitFile(commit, posixPath);
    if (content.encoding === 'binary') continue;
    const lines = content.text.split('\n').map(l => (l.endsWith('\r') ? l.slice(0, -1) : l));
    if (content.text.endsWith('\n')) lines.pop();
    if (lines.length === 0) continue;

    let firstHeading: string | undefined;
    let currentHeading: string | undefined;

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      const headingMatch = /^#{1,6}\s+(.+)$/.exec(trimmed);
      if (headingMatch) {
        currentHeading = headingMatch[1].trim();
        if (firstHeading === undefined) {
          firstHeading = currentHeading;
        }
        continue;
      }

      const reqMatch = reqRowPattern.exec(trimmed);
      if (reqMatch) {
        const specId = reqMatch[1];
        const specRevision = Number.parseInt(reqMatch[2], 10);
        const lineNo = i + 1;
        const docRec = mintRecord<DocRecord>({
          kind: 'doc',
          commit,
          at: {
            path: normalizePosixRelativePath(posixPath),
            lines: [lineNo, lineNo],
            ...(currentHeading !== undefined ? { section: currentHeading } : {}),
            specId,
            ...(Number.isSafeInteger(specRevision) && specRevision >= 1
              ? { specRevision }
              : {}),
          },
          limits: [SPEC_DOC_FILE_LIMIT],
        });
        validateRecord(docRec, { verifyId: true, strictIds: true });
        recordsById.set(docRec.id, docRec);
      }
    }

    const fileDoc = mintRecord<DocRecord>({
      kind: 'doc',
      commit,
      at: {
        path: normalizePosixRelativePath(posixPath),
        lines: [1, lines.length],
        ...(firstHeading !== undefined ? { section: firstHeading } : {}),
      },
      limits: [SPEC_DOC_FILE_LIMIT],
    });
    validateRecord(fileDoc, { verifyId: true, strictIds: true });
    recordsById.set(fileDoc.id, fileDoc);
  }

  return Array.from(recordsById.values());
}

// ---------------------------------------------------------------------------
// `annotate` 참조·슬러그·불변성 검증 헬퍼
// ---------------------------------------------------------------------------

export function isCompatibleLinkTarget(linkKind: LinkKind, recordKind: RecordKind): boolean {
  switch (linkKind) {
    case 'specification':
      return recordKind === 'doc';
    case 'implementation':
    case 'check':
      return recordKind === 'code';
    case 'observation':
      return recordKind === 'observation' || recordKind === 'run';
    case 'verification':
      return recordKind === 'verdict' || recordKind === 'proof';
  }
}

export function validateBehaviorWithRefs(
  behavior: Behavior,
  recordsById: ReadonlyMap<string, AnyRecord>,
  pathPrefix = 'behavior',
): Behavior {
  const validated = validateBehavior(behavior, pathPrefix);
  if (!isValidBehaviorId(validated.id)) {
    throw new SchemaError(`Invalid behaviorId slug: ${validated.id}`, {
      path: `${pathPrefix}.id`,
    });
  }
  if (validated.origin?.recordId !== undefined) {
    const rec = recordsById.get(validated.origin.recordId);
    if (!rec) {
      throw new SchemaError(
        `${pathPrefix}.origin.recordId '${validated.origin.recordId}' was not found in commit records`,
        { path: `${pathPrefix}.origin.recordId` },
      );
    }
  }
  return validated;
}

export function validateLinkWithRefs(
  link: Link,
  commit: string,
  behaviorIds: ReadonlySet<string>,
  recordsById: ReadonlyMap<string, AnyRecord>,
  pathPrefix = 'link',
): Link {
  const validated = validateLink(link, pathPrefix);
  if (!isValidLinkId(validated.id)) {
    throw new SchemaError(`Invalid link id slug: ${validated.id}`, {
      path: `${pathPrefix}.id`,
    });
  }
  if (!behaviorIds.has(validated.behaviorId)) {
    throw new SchemaError(
      `${pathPrefix}.behaviorId '${validated.behaviorId}' is not a registered behavior for commit ${commit}`,
      { path: `${pathPrefix}.behaviorId` },
    );
  }
  const target = recordsById.get(validated.targetId);
  if (!target) {
    throw new SchemaError(
      `${pathPrefix}.targetId '${validated.targetId}' was not found in commit ${commit}`,
      { path: `${pathPrefix}.targetId` },
    );
  }
  if (target.commit !== commit) {
    throw new SchemaError(
      `${pathPrefix}.targetId '${validated.targetId}' belongs to commit '${target.commit}', expected '${commit}'`,
      { path: `${pathPrefix}.targetId` },
    );
  }
  if (!isCompatibleLinkTarget(validated.kind, target.kind)) {
    throw new SchemaError(
      `${pathPrefix}.targetId '${validated.targetId}' has kind '${target.kind}', which is incompatible with link kind '${validated.kind}'`,
      { path: `${pathPrefix}.targetId` },
    );
  }
  for (let i = 0; i < validated.evidenceIds.length; i++) {
    const evId = validated.evidenceIds[i];
    const ev = recordsById.get(evId);
    if (!ev) {
      throw new SchemaError(
        `${pathPrefix}.evidenceIds[${i}] '${evId}' was not found in commit ${commit}`,
        { path: `${pathPrefix}.evidenceIds[${i}]` },
      );
    }
    if (ev.commit !== commit) {
      throw new SchemaError(
        `${pathPrefix}.evidenceIds[${i}] '${evId}' belongs to commit '${ev.commit}', expected '${commit}'`,
        { path: `${pathPrefix}.evidenceIds[${i}]` },
      );
    }
    if (ev.kind === 'verdict') {
      throw new SchemaError(
        `${pathPrefix}.evidenceIds[${i}] '${evId}' is a 'verdict' record; evidenceIds must reference non-verdict evidence records`,
        { path: `${pathPrefix}.evidenceIds[${i}]` },
      );
    }
  }
  return validated;
}

export function validateSearchWithRefs(
  search: ScopeSearch,
  commit: string,
  behaviorIds: ReadonlySet<string>,
  pathPrefix = 'search',
): ScopeSearch {
  const validated = validateScopeSearch(search, pathPrefix);
  if (!behaviorIds.has(validated.behaviorId)) {
    throw new SchemaError(
      `${pathPrefix}.behaviorId '${validated.behaviorId}' is not a registered behavior for commit ${commit}`,
      { path: `${pathPrefix}.behaviorId` },
    );
  }
  if (validated.state === 'complete') {
    const inspectedSet = new Set(validated.inspected);
    if (
      validated.planned.length === 0 ||
      !validated.planned.every(item => inspectedSet.has(item))
    ) {
      throw new SchemaError(
        `${pathPrefix} with state 'complete' requires non-empty planned scopes all present in inspected`,
        { path: `${pathPrefix}.state` },
      );
    }
  }
  return validated;
}

export function validateVerdictWithRefs(
  verdict: VerificationRecord,
  commit: string,
  recordsById: ReadonlyMap<string, AnyRecord>,
  pathPrefix = 'verdict',
): VerificationRecord {
  const validated = validateRecord(verdict, { verifyId: true, strictIds: true });
  if (validated.kind !== 'verdict') {
    throw new SchemaError(`${pathPrefix} must have kind 'verdict'`, {
      path: `${pathPrefix}.kind`,
    });
  }
  if (validated.commit !== commit) {
    throw new SchemaError(
      `${pathPrefix}.commit '${validated.commit}' does not match target commit '${commit}'`,
      { path: `${pathPrefix}.commit` },
    );
  }
  if (validated.from !== undefined) {
    const fromRec = recordsById.get(validated.from);
    if (!fromRec || fromRec.commit !== commit) {
      throw new SchemaError(
        `${pathPrefix}.from '${validated.from}' was not found in commit ${commit}`,
        { path: `${pathPrefix}.from` },
      );
    }
  }
  for (let i = 0; i < validated.evidenceIds.length; i++) {
    const evId = validated.evidenceIds[i];
    const ev = recordsById.get(evId);
    if (!ev || ev.commit !== commit) {
      throw new SchemaError(
        `${pathPrefix}.evidenceIds[${i}] '${evId}' was not found in commit ${commit}`,
        { path: `${pathPrefix}.evidenceIds[${i}]` },
      );
    }
    if (ev.kind === 'verdict') {
      throw new SchemaError(
        `${pathPrefix}.evidenceIds[${i}] '${evId}' is a 'verdict' record; evidenceIds must reference non-verdict evidence records`,
        { path: `${pathPrefix}.evidenceIds[${i}]` },
      );
    }
  }
  if (validated.definitionId !== undefined) {
    const defRec = recordsById.get(validated.definitionId);
    if (!defRec || defRec.commit !== commit || defRec.kind !== 'code') {
      throw new SchemaError(
        `${pathPrefix}.definitionId '${validated.definitionId}' must reference a 'code' record in commit ${commit}`,
        { path: `${pathPrefix}.definitionId` },
      );
    }
  }
  if (validated.criterion.kind === 'specification') {
    const specRec = recordsById.get(validated.criterion.specificationId);
    if (!specRec || specRec.commit !== commit || specRec.kind !== 'doc') {
      throw new SchemaError(
        `${pathPrefix}.criterion.specificationId '${validated.criterion.specificationId}' must reference a 'doc' record in commit ${commit}`,
        { path: `${pathPrefix}.criterion.specificationId` },
      );
    }
  }
  return validated;
}

/** `CommitRecordSet`와 추가 레코드 목록을 병합한 ID 조회 맵을 만든다. */
export function buildCombinedRecordMap(
  recordSet: CommitRecordSet,
  extra: readonly AnyRecord[] = [],
): Map<string, AnyRecord> {
  const map = new Map<string, AnyRecord>(recordSet.byId);
  for (const rec of extra) {
    map.set(rec.id, rec);
  }
  return map;
}

export function assertValidCommitOrThrow(commit: string): string {
  if (!isValidCommitHash(commit)) {
    throw new SchemaError(`Invalid commit hash: ${commit}`, { path: 'commit' });
  }
  return commit;
}

export function assertValidRecordIdOrThrow(id: string): string {
  if (!isValidRecordId(id)) {
    throw new SchemaError(`Invalid record id: ${id}`, { path: 'id' });
  }
  return id;
}

export type { Adapter, Runner, ToolchainProvider };
