import { spawn as spawnProcess } from 'node:child_process';

export async function spawn(
  file: string,
  args: string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  onSpawn?: () => void,
): Promise<{ stdout: string }> {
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
      stdout = stdout.replace(/\r?\n$|\r$/, '');
      stderr = stderr.replace(/\r?\n$|\r$/, '');
      if (failure || exitCode !== 0) {
        const message = signal
          ? `Command was killed with ${signal}`
          : `Command failed with exit code ${exitCode}`;
        const error = failure ?? new Error(`${message}: ${file}`);
        reject(
          Object.assign(error, {
            stdout,
            stderr,
            exitCode: exitCode ?? undefined,
            signal: signal ?? undefined,
          }),
        );
      } else {
        resolve({ stdout });
      }
    });
  });
}
