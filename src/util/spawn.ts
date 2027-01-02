import { spawn as spawnProcess } from 'node:child_process';
import { addAbortListener } from 'node:events';
import { StringDecoder } from 'node:string_decoder';

export class SpawnError extends Error {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | undefined;
  readonly signal: NodeJS.Signals | undefined;
  readonly timedOut: boolean;
  readonly outputLimitExceeded: boolean;

  constructor(
    message: string,
    diagnostics: {
      stdout: string;
      stderr: string;
      exitCode: number | undefined;
      signal: NodeJS.Signals | undefined;
      timedOut: boolean;
      outputLimitExceeded: boolean;
    },
    cause?: Error,
  ) {
    super(message, cause ? { cause } : undefined);
    if (cause) {
      Object.assign(this, cause);
      this.cause = cause;
    }
    this.name = 'SpawnError';
    this.stdout = diagnostics.stdout;
    this.stderr = diagnostics.stderr;
    this.exitCode = diagnostics.exitCode;
    this.signal = diagnostics.signal;
    this.timedOut = diagnostics.timedOut;
    this.outputLimitExceeded = diagnostics.outputLimitExceeded;
  }
}

export function validateTimeout(timeout?: number): void {
  if (
    timeout !== undefined &&
    (!Number.isInteger(timeout) || timeout < 1 || timeout > 2_147_483_647)
  ) {
    throw new Error(
      '--timeout must be an integer from 1 to 2147483647 milliseconds',
    );
  }
}

export async function spawn(
  file: string,
  args: string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  onSpawn?: () => void,
  timeout?: number,
  signal?: AbortSignal,
  maxOutputBytes = 16 * 1024 * 1024,
): Promise<{ stdout: string }> {
  validateTimeout(timeout);
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1) {
    throw new Error('maxOutputBytes must be a positive safe integer');
  }
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawnProcess(file, args, {
      env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let capturedBytes = 0;
    let outputLimitExceeded = false;
    let cause: Error | undefined;
    let timedOut = false;
    const timer =
      timeout === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, timeout);
    const abortListener =
      signal && addAbortListener(signal, () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        clearTimeout(timer);
        cause ??= Object.assign(new Error(`Command cancelled: ${file}`), {
          reason: signal.reason,
        });
        child.kill('SIGKILL');
      });
    const dispose = () => {
      clearTimeout(timer);
      abortListener?.[Symbol.dispose]();
    };
    child.once('exit', dispose);
    if (onSpawn) child.once('spawn', onSpawn);
    const capture = (
      stream: 'stdout' | 'stderr',
      chunks: Buffer[],
      chunk: Buffer,
    ) => {
      if (outputLimitExceeded) return;
      const remaining = maxOutputBytes - capturedBytes;
      const retained = Math.min(chunk.length, remaining);
      if (retained > 0) {
        chunks.push(
          retained === chunk.length
            ? chunk
            : Buffer.from(chunk.subarray(0, retained)),
        );
        capturedBytes += retained;
      }
      if (chunk.length > remaining) {
        outputLimitExceeded = true;
        clearTimeout(timer);
        cause ??= new Error(
          `Command output exceeded ${maxOutputBytes} bytes on ${stream}: ${file}`,
        );
        child.kill('SIGKILL');
      }
    };
    child.stdout.on('data', (chunk: Buffer) =>
      capture('stdout', stdoutChunks, chunk),
    );
    child.stderr.on('data', (chunk: Buffer) =>
      capture('stderr', stderrChunks, chunk),
    );
    child.once('error', (error) => {
      cause ??= error;
    });
    const onStreamError = (error: Error) => {
      cause ??= error;
      child.kill();
    };
    child.stdout.once('error', onStreamError);
    child.stderr.once('error', onStreamError);
    child.once('close', (exitCode, signal) => {
      dispose();
      const decode = (chunks: Buffer[]) => {
        const bytes = Buffer.concat(chunks);
        const text = outputLimitExceeded
          ? new StringDecoder('utf8').write(bytes)
          : bytes.toString('utf8');
        return text.replace(/\r?\n$|\r$/, '');
      };
      const stdout = decode(stdoutChunks);
      const stderr = decode(stderrChunks);
      if (cause || timedOut || outputLimitExceeded || exitCode !== 0) {
        const message = timedOut
          ? `Command timed out after ${timeout} milliseconds`
          : signal
            ? `Command was killed with ${signal}`
            : `Command failed with exit code ${exitCode}`;
        reject(
          new SpawnError(
            cause?.message ?? `${message}: ${file}`,
            {
              stdout,
              stderr,
              exitCode: exitCode ?? undefined,
              signal: signal ?? undefined,
              timedOut,
              outputLimitExceeded,
            },
            cause,
          ),
        );
      } else {
        resolve({ stdout });
      }
    });
  });
}
