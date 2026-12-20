/** CLI 종료 코드 매핑 ([02-features-and-cli.md] 4절). */
export const EXIT_CODES = {
  OK: 0,
  GENERAL_ERROR: 1,
  INTEGRITY_ERROR: 2,
  SCHEMA_ERROR: 3,
  GATE_FAILED: 4,
  ENVIRONMENT_ERROR: 5,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export interface UnfoldLensErrorOptions {
  readonly code?: string;
  readonly exitCode?: ExitCode;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

/** Unfold Lens 계층 오류의 기반 클래스. 기본 종료 코드는 1이다. */
export class UnfoldLensError extends Error {
  readonly code: string;
  readonly exitCode: ExitCode;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(message: string, options: UnfoldLensErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options.code ?? 'UNFOLD_LENS_ERROR';
    this.exitCode = options.exitCode ?? EXIT_CODES.GENERAL_ERROR;
    if (options.details !== undefined) {
      this.details = options.details;
    }
  }
}

export interface IntegrityErrorOptions {
  readonly changedPaths?: readonly string[];
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

/** 치명적 대상 저장소 무결성 오류 (종료 코드 2). 자동 복원 없이 즉시 중단한다. */
export class IntegrityError extends UnfoldLensError {
  readonly changedPaths?: readonly string[];

  constructor(message: string, options: IntegrityErrorOptions = {}) {
    super(message, {
      code: 'INTEGRITY_ERROR',
      exitCode: EXIT_CODES.INTEGRITY_ERROR,
      details: options.details,
      cause: options.cause,
    });
    if (options.changedPaths !== undefined) {
      this.changedPaths = options.changedPaths;
    }
  }
}

export interface SchemaErrorOptions {
  readonly path?: string;
  readonly violations?: readonly string[];
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

/** 스키마·중복 ID·경로 규칙 위반 오류 (종료 코드 3). */
export class SchemaError extends UnfoldLensError {
  readonly path?: string;
  readonly violations?: readonly string[];

  constructor(message: string, options: SchemaErrorOptions = {}) {
    super(message, {
      code: 'SCHEMA_ERROR',
      exitCode: EXIT_CODES.SCHEMA_ERROR,
      details: options.details,
      cause: options.cause,
    });
    if (options.path !== undefined) {
      this.path = options.path;
    }
    if (options.violations !== undefined) {
      this.violations = options.violations;
    }
  }
}

export interface CorruptionErrorOptions {
  readonly expectedId?: string;
  readonly actualId?: string;
  readonly path?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

/** 레코드 해시(`recordId()`) 불일치·손상 JSON·반입 변조 오류 (종료 코드 3). */
export class CorruptionError extends UnfoldLensError {
  readonly expectedId?: string;
  readonly actualId?: string;
  readonly path?: string;

  constructor(message: string, options: CorruptionErrorOptions = {}) {
    super(message, {
      code: 'CORRUPTION_ERROR',
      exitCode: EXIT_CODES.SCHEMA_ERROR,
      details: options.details,
      cause: options.cause,
    });
    if (options.expectedId !== undefined) {
      this.expectedId = options.expectedId;
    }
    if (options.actualId !== undefined) {
      this.actualId = options.actualId;
    }
    if (options.path !== undefined) {
      this.path = options.path;
    }
  }
}

export interface ToolUnavailableErrorOptions {
  readonly tool?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

/** 외부 분석 도구·Runner·색인기 부재 오류 (종료 코드 5). */
export class ToolUnavailableError extends UnfoldLensError {
  readonly tool?: string;

  constructor(message: string, options: ToolUnavailableErrorOptions = {}) {
    super(message, {
      code: 'TOOL_UNAVAILABLE',
      exitCode: EXIT_CODES.ENVIRONMENT_ERROR,
      details: options.details,
      cause: options.cause,
    });
    if (options.tool !== undefined) {
      this.tool = options.tool;
    }
  }
}

export interface EnvironmentErrorOptions {
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

/** 대상 빌드 환경 구성 실패·플러그인 호환성 위반·실행 타임아웃 등 환경 오류 (종료 코드 5). */
export class EnvironmentError extends UnfoldLensError {
  constructor(message: string, options: EnvironmentErrorOptions = {}) {
    super(message, {
      code: 'ENVIRONMENT_ERROR',
      exitCode: EXIT_CODES.ENVIRONMENT_ERROR,
      details: options.details,
      cause: options.cause,
    });
  }
}

/** 임의 오류에서 CLI 종료 코드를 추출한다. */
export function getExitCode(error: unknown): ExitCode {
  return error instanceof UnfoldLensError ? error.exitCode : EXIT_CODES.GENERAL_ERROR;
}
