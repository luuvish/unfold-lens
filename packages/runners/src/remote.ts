import { ToolUnavailableError } from '@unfold-lens/core';
import type {
  ChannelRequest,
  ExecutionRequest,
  ExecutionResult,
  InteractiveChannel,
  Runner,
  RunnerAvailability,
} from '@unfold-lens/plugin-sdk';

export interface RemoteRunnerOptions {
  readonly name?: string;
  readonly host?: string;
  readonly transport?: 'ssh' | 'vm';
}

/**
 * 2차 원격/VM 실행 백엔드 스텁 (`UL-RUN-001`, `UL-RUN-004`, Milestone M6 예정).
 * - `probe()`는 항상 미가용(`available: false`, M6 예정 사유)을 반환한다.
 * - `execute()`와 `openChannel()`은 `ToolUnavailableError`(종료 코드 5)를 던진다.
 */
export class RemoteRunner implements Runner {
  readonly kind = 'remote' as const;
  readonly name: string;
  private readonly host?: string;
  private readonly transport: 'ssh' | 'vm';

  constructor(options: RemoteRunnerOptions = {}) {
    this.name = options.name ?? 'remote';
    this.host = options.host;
    this.transport = options.transport ?? 'ssh';
  }

  async probe(): Promise<RunnerAvailability> {
    return {
      kind: 'remote',
      available: false,
      reason:
        'RemoteRunner (git bundle create transfer, read-only remote checkout, SSH DAP/LSP tunnel, and verified artifact retrieval) is planned for Milestone M6 and not implemented in stage 1.',
      details: {
        stage: 2,
        plannedMilestone: 'M6',
        transport: this.transport,
        ...(this.host !== undefined ? { host: this.host } : {}),
      },
    };
  }

  async execute(req: ExecutionRequest): Promise<ExecutionResult> {
    throw new ToolUnavailableError(
      'RemoteRunner is not available in stage 1 (planned for Milestone M6: git bundle transfer + SSH/VM execution + import verification)',
      {
        tool: 'remote-runner',
        details: {
          kind: 'remote',
          stage: 2,
          plannedMilestone: 'M6',
          transport: this.transport,
          commit: req.commit,
          ...(this.host !== undefined ? { host: this.host } : {}),
        },
      },
    );
  }

  async openChannel(req: ChannelRequest): Promise<InteractiveChannel> {
    throw new ToolUnavailableError(
      'RemoteRunner interactive channel relay (SSH tunnel / port forwarding) is not available in stage 1 (planned for Milestone M6)',
      {
        tool: 'remote-runner',
        details: {
          kind: 'remote',
          stage: 2,
          plannedMilestone: 'M6',
          protocol: req.protocol,
          transport: this.transport,
          ...(this.host !== undefined ? { host: this.host } : {}),
        },
      },
    );
  }
}
