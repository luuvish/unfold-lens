/**
 * `run` 레코드의 `at.env`에 기본 허용되는 비민감 환경 변수 키 목록 ([06-incremental-and-safety.md] 4절).
 */
export const DEFAULT_ALLOWED_ENV_KEYS = [
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'CI',
  'NO_COLOR',
  'NODE_ENV',
  'CARGO_TARGET_DIR',
  'RUSTUP_TOOLCHAIN',
  'UV_PROJECT_ENVIRONMENT',
  'UV_FROZEN',
  'PYTHONDONTWRITEBYTECODE',
] as const;

const SENSITIVE_ENV_KEY_PATTERNS: readonly RegExp[] = [
  /TOKEN/i,
  /SECRET/i,
  /PASSWORD/i,
  /PASSWD/i,
  /PRIVATE_KEY/i,
  /API_KEY/i,
  /CREDENTIAL/i,
  /AUTH/i,
  /^AWS_SECRET_/i,
  /^GITHUB_TOKEN$/i,
  /^NPM_TOKEN$/i,
];

/**
 * 민감한 환경 변수 키 패턴에 해당하는지 대소문자 구분 없이 판별한다 (`UL-SAFE-002`).
 * 해당 키는 `allowedEnvKeys`에 포함되더라도 `at.env` 기록이 강제 차단된다.
 */
export function isSensitiveEnvKey(key: string): boolean {
  if (typeof key !== 'string' || key.length === 0) return false;
  return SENSITIVE_ENV_KEY_PATTERNS.some(pattern => pattern.test(key));
}

export interface FilterRecordedEnvOptions {
  readonly allowedEnvKeys?: readonly string[];
  readonly injectedEnvKeys?: readonly string[];
  readonly includeDefaults?: boolean;
}

export interface FilteredRecordedEnv {
  readonly env: Readonly<Record<string, string>>;
  readonly blockedKeys: readonly string[];
  readonly warnings: readonly string[];
}

/**
 * `at.env`에 기록할 환경 변수를 허용 목록 기준으로 필터링하고 민감 키를 강제 차단한다 (`UL-DATA-004`, `UL-SAFE-002`).
 * - 민감 키(`isSensitiveEnvKey`)는 `allowedEnvKeys`나 `injectedEnvKeys`에 포함되어도 절대 `env`에 기록하지 않는다.
 * - 차단된 키는 `blockedKeys`와 `warnings`에 보고한다.
 */
export function filterRecordedEnv(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  options: FilterRecordedEnvOptions = {},
): FilteredRecordedEnv {
  const allowed = new Set<string>(
    options.includeDefaults === false ? [] : DEFAULT_ALLOWED_ENV_KEYS,
  );
  const explicitlyRequested = new Set<string>();
  for (const key of options.allowedEnvKeys ?? []) {
    allowed.add(key);
    explicitlyRequested.add(key);
  }
  for (const key of options.injectedEnvKeys ?? []) {
    allowed.add(key);
    explicitlyRequested.add(key);
  }

  const recorded: Record<string, string> = {};
  const blockedKeys: string[] = [];
  const warnings: string[] = [];

  for (const key of Object.keys(sourceEnv).sort()) {
    const value = sourceEnv[key];
    if (value === undefined) continue;

    if (isSensitiveEnvKey(key)) {
      if (explicitlyRequested.has(key)) {
        blockedKeys.push(key);
        warnings.push(
          `Blocked sensitive environment variable '${key}' from at.env even though it was listed in allowed/injected keys.`,
        );
      } else {
        blockedKeys.push(key);
      }
      continue;
    }

    if (!allowed.has(key)) continue;

    const valueWarnings = scanSecretPatterns(value, { path: `env.${key}` });
    if (valueWarnings.length > 0) {
      for (const warning of valueWarnings) {
        warnings.push(warning.message);
      }
    }
    recorded[key] = value;
  }

  // `sourceEnv`에는 없지만 `allowedEnvKeys`/`injectedEnvKeys`에 명시된 민감 키도 경고한다.
  for (const key of Array.from(explicitlyRequested).sort()) {
    if (sourceEnv[key] === undefined && isSensitiveEnvKey(key)) {
      blockedKeys.push(key);
      warnings.push(
        `Ignored sensitive environment variable '${key}' in allowed/injected key configuration.`,
      );
    }
  }

  return {
    env: recorded,
    blockedKeys,
    warnings,
  };
}

export type SecretPatternKind =
  | 'jwt'
  | 'aws-access-key'
  | 'github-pat'
  | 'pem-private-key'
  | 'npm-token';

export interface SecretWarning {
  readonly kind: SecretPatternKind;
  readonly path?: string;
  readonly line: number;
  readonly preview: string;
  readonly message: string;
}

export interface ScanSecretPatternsOptions {
  readonly path?: string;
}

interface SecretRule {
  readonly kind: SecretPatternKind;
  readonly label: string;
  readonly regex: RegExp;
  readonly redact: (match: string) => string;
}

function redactToken(raw: string): string {
  if (raw.length <= 10) return '****';
  return `${raw.slice(0, 4)}****${raw.slice(-4)}`;
}

const SECRET_RULES: readonly SecretRule[] = [
  {
    kind: 'jwt',
    label: 'JSON Web Token (JWT)',
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    redact: redactToken,
  },
  {
    kind: 'aws-access-key',
    label: 'AWS Access Key ID',
    regex: /\b(?:AKIA|ASIA|AIDA|AROA|ANPA|ANVA|ABIA|ACCA)[0-9A-Z]{16}\b/g,
    redact: redactToken,
  },
  {
    kind: 'github-pat',
    label: 'GitHub Personal Access Token',
    regex: /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|ghu_[A-Za-z0-9]{20,}|ghs_[A-Za-z0-9]{20,})\b/g,
    redact: redactToken,
  },
  {
    kind: 'pem-private-key',
    label: 'PEM Private Key header',
    regex: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
    redact: match => match,
  },
  {
    kind: 'npm-token',
    label: 'npm Access Token',
    regex: /\bnpm_[A-Za-z0-9]{20,}\b/g,
    redact: redactToken,
  },
];

function lineNumberAtOffset(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * 텍스트 내용에서 흔한 비밀 토큰 패턴(JWT, AWS Access Key, GitHub PAT, PEM 개인키 헤더 등)을 탐지해 구조화 경고를 반환한다 (`UL-SAFE-002`).
 * 경고 미리보기(`preview`)에는 실제 비밀 원문 전체를 노출하지 않는다.
 */
export function scanSecretPatterns(
  content: string,
  options: ScanSecretPatternsOptions = {},
): readonly SecretWarning[] {
  if (typeof content !== 'string' || content.length === 0) {
    return [];
  }
  const warnings: SecretWarning[] = [];
  for (const rule of SECRET_RULES) {
    const regex = new RegExp(rule.regex.source, rule.regex.flags);
    for (const match of content.matchAll(regex)) {
      const matched = match[0];
      const offset = match.index ?? 0;
      const line = lineNumberAtOffset(content, offset);
      const preview = rule.redact(matched);
      const location = options.path ? `${options.path}:${line}` : `line ${line}`;
      warnings.push({
        kind: rule.kind,
        ...(options.path !== undefined ? { path: options.path } : {}),
        line,
        preview,
        message: `Potential ${rule.label} detected at ${location} (${preview})`,
      });
    }
  }
  warnings.sort((a, b) => a.line - b.line || a.kind.localeCompare(b.kind));
  return warnings;
}
