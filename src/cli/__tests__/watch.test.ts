import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { expect, it, vi } from 'vitest';
import { watchInput } from '../utils/watch';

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
