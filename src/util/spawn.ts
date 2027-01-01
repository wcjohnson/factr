import { spawn as spawnProcess } from 'node:child_process';
import { addAbortListener } from 'node:events';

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
): Promise<{ stdout: string }> {
  validateTimeout(timeout);
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawnProcess(file, args, {
      env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let failure: Error | undefined;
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
        failure ??= new Error(`Command cancelled: ${file}`, {
          cause: signal.reason,
        });
        child.kill('SIGKILL');
      });
    const dispose = () => {
      clearTimeout(timer);
      abortListener?.[Symbol.dispose]();
    };
    child.once('exit', dispose);
    if (onSpawn) child.once('spawn', onSpawn);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', (error) => {
      failure ??= error;
    });
    const onStreamError = (error: Error) => {
      failure ??= error;
      child.kill();
    };
    child.stdout.once('error', onStreamError);
    child.stderr.once('error', onStreamError);
    child.once('close', (exitCode, signal) => {
      dispose();
      stdout = stdout.replace(/\r?\n$|\r$/, '');
      stderr = stderr.replace(/\r?\n$|\r$/, '');
      if (failure || timedOut || exitCode !== 0) {
        const message = timedOut
          ? `Command timed out after ${timeout} milliseconds`
          : signal
            ? `Command was killed with ${signal}`
            : `Command failed with exit code ${exitCode}`;
        const error = failure ?? new Error(`${message}: ${file}`);
        reject(
          Object.assign(error, {
            stdout,
            stderr,
            exitCode: exitCode ?? undefined,
            signal: signal ?? undefined,
            timedOut,
          }),
        );
      } else {
        resolve({ stdout });
      }
    });
  });
}
