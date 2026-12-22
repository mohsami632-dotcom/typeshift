import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const cli = path.resolve(__dirname, '../../dist/cli.js');

describe('convert --watch', () => {
  it.each([['-', '-o', 'out.ts'], ['in.json'], ['in.json', '-o', './in.json']])(
    'rejects stdin, missing output and input overwrite (%s)',
    (...args) => {
      const { status, stderr } = spawnSync(process.execPath, [cli, 'convert', '-w', ...args], {
        encoding: 'utf8',
        timeout: 5000,
      });
      expect(status).toBe(1);
      expect(stderr).toContain('--watch requires');
    },
  );

  it('survives parse errors, loss and atomic replacements until Ctrl+C', async () => {
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'typeshift-watch-'));
    const input = path.join(dir, 'schema.json');
    const output = path.join(dir, 'model.ts');
    const read = () => fs.readFileSync(output, 'utf8');
    const schema = (title: string, rich = false) =>
      JSON.stringify({
        title,
        type: 'object',
        properties: { age: rich ? { type: 'integer', minimum: 18 } : { type: 'number' } },
      });
    fs.writeFileSync(input, schema('Initial'));
    const child = spawn(process.execPath, [
      cli,
      'convert',
      input,
      '--watch',
      '--to',
      'typescript',
      '-o',
      output,
      '--loss-policy',
      'error',
    ]);
    const closed = once(child, 'close');
    let messages = '';
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      messages += text;
    });

    try {
      await vi.waitFor(() => expect(messages).toMatch(/\[\d{4}-.*Z\] .*Successfully converted/), {
        timeout: 5000,
      });
      const initial = read();
      expect(initial).toContain('interface Initial');

      fs.writeFileSync(input, '{');
      await vi.waitFor(() => expect(messages).toContain('Invalid JSON input'));
      expect(read()).toBe(initial);

      fs.writeFileSync(input, schema('Lossy', true));
      await vi.waitFor(() => expect(messages).toContain('Aborting due to --loss-policy error'));
      expect(messages).toMatch(/\[\d{4}-.*Z\] Information-Loss Diagnostics/);
      expect(read()).toBe(initial);

      for (const title of ['Recovered', 'Replaced']) {
        const temp = path.join(dir, 'replacement');
        fs.writeFileSync(temp, schema(title));
        fs.renameSync(temp, input);
        await vi.waitFor(() => expect(read()).toContain(`interface ${title}`));
      }

      child.kill('SIGINT');
      await vi.waitFor(() => {
        // Windows emulates child.kill by terminating the process directly.
        if (process.platform === 'win32') expect(child.signalCode ?? child.exitCode).not.toBeNull();
        else expect(child.exitCode).toBe(0);
      });
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await closed;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);
});
