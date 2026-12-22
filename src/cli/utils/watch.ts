import * as fs from 'node:fs';
import * as path from 'node:path';
import { handleCliError } from './errors';

export function watchLog(message: string): void {
  console.error(`[${new Date().toISOString()}] ${message}`);
}

/** Watch the directory, not the inode: editors often replace the file on save. */
export function watchInput(input: string, output: string, convert: (text: string) => void) {
  const source = path.resolve(input);
  const directory = path.dirname(source);
  let timer: NodeJS.Timeout | undefined;
  let lastText: string | undefined;
  const watcher = fs.watch(directory, (_, filename) => {
    if (filename && path.relative(source, path.join(directory, filename))) return;
    clearTimeout(timer);
    timer = setTimeout(run, 100);
  });

  function stop(): void {
    clearTimeout(timer);
    watcher.close();
    process.off('SIGINT', stop);
  }

  function run(attempt = 0): void {
    try {
      const target = fs.statSync(output, { throwIfNoEntry: false });
      if (target) {
        const file = fs.statSync(source);
        if (file.dev === target.dev && file.ino === target.ino) {
          watchLog('--watch requires different input and output files.');
          stop();
          process.exitCode = 1;
          return;
        }
      }

      const text = fs.readFileSync(source, 'utf8');
      // Some platforms omit the event filename, including for our own output.
      if (text === lastText) return;
      convert(text);
      lastText = text;
    } catch (error) {
      // A Windows write lock or the gap in a rename may outlast the debounce.
      lastText = undefined;
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (attempt < 4 && code && ['EBUSY', 'EPERM', 'EACCES', 'ENOENT'].includes(code)) {
        timer = setTimeout(run, 100, attempt + 1);
        return;
      }
      watchLog(error instanceof Error ? error.message : String(error));
    }
  }

  watcher.on('error', (error) => {
    stop();
    handleCliError(error);
  });
  process.once('SIGINT', stop);
  run();
  return stop;
}
