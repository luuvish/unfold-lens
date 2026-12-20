import type { AnyRecord, ObservationAt } from '@unfold-lens/core';

export const STORE_PACKAGE = '@unfold-lens/store' as const;

export interface BinaryFileSummary {
  readonly encoding: 'binary';
  readonly byteLength: number;
  readonly sha256: string;
}

export type CommitFileContent = string | BinaryFileSummary;

export interface IntegritySnapshot {
  readonly commit: string;
  readonly clean: boolean;
  readonly changedPaths: readonly string[];
}

export interface CommitRecordSet {
  readonly commit: string;
  readonly records: readonly AnyRecord[];
}

export type ObservationAddress = ObservationAt;

/** 대상 저장소 읽기 전용 조회 및 `.unfold-lens/` 격리 저장 단일 관문 계약 ([01-system-architecture.md] 3절). */
export interface LensStore {
  readonly targetRoot: string;
  readCommitFile(commit: string, posixPath: string): Promise<CommitFileContent>;
  checkCleanliness(allowedExceptions: readonly string[]): Promise<IntegritySnapshot>;
  putRecord(record: AnyRecord): Promise<string>;
  loadCommitRecords(commit: string): Promise<CommitRecordSet>;
  readArtifactSlice(commit: string, ref: ObservationAddress): Promise<CommitFileContent>;
  acquireWriteLock(): Promise<AsyncDisposable>;
}
