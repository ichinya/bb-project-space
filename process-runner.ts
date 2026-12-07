import { spawn } from 'node:child_process';

export type ProcessRunOptions = {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs: number;
  spawn?: typeof spawn;
  stdoutLimit?: number;
  maxStdoutBytes?: number;
  stderrLimit?: number;
  onOutput?: (text: string) => void;
  timeoutMessage: string;
  formatExitError: (code: number | null, stdout: string, stderr: string) => string;
};

/** Wait briefly after process exit so buffered pipe output drains even if a grandchild inherited stdio. */
export function runProcessCommand(binary: string, args: string[], options: ProcessRunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = (options.spawn ?? spawn)(binary, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      windowsHide: true,
      signal: options.signal,
    });
    let output = '';
    let errors = '';
    let done = false;
    let exitGrace: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let exitCode: number | null | undefined;

    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (exitGrace) clearTimeout(exitGrace);
      if (killTimer) clearTimeout(killTimer);
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      error ? reject(error) : resolve(output);
    };

    const outcome = (code: number | null) =>
      code === 0 ? undefined : new Error(options.formatExitError(code, output, errors));

    const timer = setTimeout(() => {
      child.kill();
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch {}
      }, 2000);
      killTimer.unref();
      finish(new Error(options.timeoutMessage));
    }, options.timeoutMs);

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (options.maxStdoutBytes !== undefined && output.length + chunk.length > options.maxStdoutBytes) {
        child.kill();
        finish(new Error(options.formatExitError(-1, output, 'OUTPUT_LIMIT')));
        return;
      }
      output += chunk;
      if (options.stdoutLimit !== undefined && output.length > options.stdoutLimit) {
        output = output.slice(-options.stdoutLimit);
      }
      options.onOutput?.(chunk);
    });
    child.stderr?.on('data', (chunk: string) => {
      const limit = options.stderrLimit ?? 8000;
      errors = (errors + chunk).slice(-limit);
      options.onOutput?.(chunk);
    });
    child.on('error', finish);
    child.on('exit', (code) => {
      exitCode = code;
      if (!exitGrace) {
        exitGrace = setTimeout(() => finish(outcome(exitCode ?? null)), 50);
      }
    });
    child.on('close', (code) => finish(outcome(code ?? exitCode ?? null)));
  });
}
