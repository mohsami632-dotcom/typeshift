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
  let resolved = source;
  let targetWatcher: fs.FSWatcher | undefined;
  let stopped = false;
  const watcher = watchDirectory(directory);

  function watchDirectory(dir: string): fs.FSWatcher {
    const observer = fs.watch(dir, (_, filename) => {
      if (stopped) return;
      if (filename) {
        const changed = path.join(dir, filename);
        if (path.relative(source, changed) && path.relative(resolved, changed)) return;
      }
      clearTimeout(timer);
      timer = setTimeout(run, 100);
    });
    observer.on('error', (error) => {
      stop();
      handleCliError(error);
    });
    return observer;
  }

  function followLink(): void {
    let next = source;
    if (fs.lstatSync(source, { throwIfNoEntry: false })?.isSymbolicLink()) {
      try {
        next = fs.realpathSync(source);
      } catch (error) {
        // Keep watching for a missing target to be created after the link.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        next = path.resolve(directory, fs.readlinkSync(source));
      }
    }
    const dir = path.dirname(next);
    if (path.relative(path.dirname(resolved), dir)) {
      const replacement = path.relative(directory, dir) ? watchDirectory(dir) : undefined;
      targetWatcher?.close();
      targetWatcher = replacement;
    }
    resolved = next;
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    watcher.close();
    targetWatcher?.close();
    process.off('SIGINT', stop);
  }

  function run(attempt = 0): void {
    try {
      // Rebind before checking lastText: the new target may have identical content.
      followLink();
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

  process.once('SIGINT', stop);
  run();
  return stop;
}
