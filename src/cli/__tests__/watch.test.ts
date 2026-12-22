import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';
import { watchInput } from '../utils/watch';

it('follows symlink edits and rebinds when the link moves to another target', async ({ skip }) => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'typeshift-link-'));
  const input = path.join(dir, 'link.json');
  const local = path.join(dir, 'schema.json');
  const other = path.join(dir, 'other', 'schema.json');
  const temp = path.join(dir, 'replacement');
  let stop: (() => void) | undefined;
  try {
    fs.writeFileSync(local, '{"title":"Initial"}');
    try {
      fs.symlinkSync('schema.json', input, 'file');
    } catch (error) {
      // Creating file links can require additional privileges on Windows.
      const code = (error as NodeJS.ErrnoException).code;
      if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
        skip();
        return;
      }
      throw error;
    }

    const convert = vi.fn();
    stop = watchInput(input, path.join(dir, 'model.ts'), convert);
    expect(convert).toHaveBeenLastCalledWith('{"title":"Initial"}');
    fs.writeFileSync(input, '{"title":"Local"}');
    await vi.waitFor(() => expect(convert).toHaveBeenLastCalledWith('{"title":"Local"}'));

    fs.mkdirSync(path.dirname(other));
    fs.writeFileSync(other, '{"title":"Rebound"}');
    fs.symlinkSync(other, temp, 'file');
    fs.renameSync(temp, input);
    await vi.waitFor(() => expect(convert).toHaveBeenLastCalledWith('{"title":"Rebound"}'));

    fs.writeFileSync(other, '{"title":"External"}');
    await vi.waitFor(() => expect(convert).toHaveBeenLastCalledWith('{"title":"External"}'));
    fs.writeFileSync(temp, '{"title":"Regular"}');
    fs.renameSync(temp, input);
    await vi.waitFor(() => expect(convert).toHaveBeenLastCalledWith('{"title":"Regular"}'));
  } finally {
    stop?.();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('retries a transient write lock but reports a persistent lock after four retries', () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'typeshift-lock-'));
  const input = path.join(dir, 'input.ts');
  const output = path.join(dir, 'out.json');
  fs.writeFileSync(input, 'export type Name = string;');
  const locked = () => {
    throw Object.assign(new Error('File is busy'), { code: 'EBUSY' });
  };
  vi.useFakeTimers();
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const convert = vi.fn().mockImplementationOnce(locked);
  const stop = watchInput(input, output, convert);
  try {
    expect(convert).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(100);
    expect(convert).toHaveBeenCalledTimes(2);
    expect(log).not.toHaveBeenCalled();

    convert.mockImplementation(locked);
    const stopLocked = watchInput(input, output, convert);
    try {
      vi.advanceTimersByTime(2000);
      expect(convert).toHaveBeenCalledTimes(7);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('File is busy'));
    } finally {
      stopLocked();
    }
  } finally {
    stop();
    vi.useRealTimers();
    log.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
