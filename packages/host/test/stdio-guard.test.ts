import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {Console} from 'node:console';
import {EventEmitter} from 'node:events';
import {Writable} from 'node:stream';
import {describe, it} from 'node:test';

import {
  guardStdioStream,
  installStdioEpipeGuard,
  isEpipeError,
  type StdioStreamLike,
} from '../src/stdio-guard.ts';

function errnoError(
  code: string,
  message = `write ${code}`,
): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;

  return err;
}

class FakeStdioStream extends EventEmitter implements StdioStreamLike {
  writes: string[] = [];
  throwOnWrite: Error | undefined;

  write(...args: unknown[]): boolean {
    if (this.throwOnWrite) throw this.throwOnWrite;
    this.writes.push(String(args[0]));
    let cb: ((err?: Error | null) => void) | undefined;

    if (typeof args[1] === 'function') {
      cb = args[1] as (err?: Error | null) => void;
    } else if (typeof args[2] === 'function') {
      cb = args[2] as (err?: Error | null) => void;
    }

    if (cb) queueMicrotask(() => cb(null));

    return true;
  }
}

describe('stdio-guard', () => {
  it('identifies EPIPE errors accurately', () => {
    assert.equal(isEpipeError(errnoError('EPIPE')), true);
    assert.equal(isEpipeError(errnoError('ENOSPC')), false);
    assert.equal(isEpipeError(new Error('write EPIPE')), false);
    assert.equal(isEpipeError(null), false);
    assert.equal(isEpipeError(undefined), false);
    assert.equal(isEpipeError('EPIPE'), false);
  });

  it('suppresses EPIPE error events and short-circuits subsequent writes', async () => {
    const stream = new FakeStdioStream();
    const dispose = guardStdioStream(stream);

    try {
      assert.equal(stream.write('before\n'), true);
      assert.deepEqual(stream.writes, ['before\n']);

      // Async EPIPE emitted on the stream does not throw.
      assert.doesNotThrow(() => {
        stream.emit('error', errnoError('EPIPE'));
      });

      // Subsequent writes are no-ops and still invoke callbacks cleanly.
      let cbErr: Error | null | undefined = new Error('not called');
      const ok = stream.write('after\n', (err?: Error | null) => {
        cbErr = err;
      });

      assert.equal(ok, true);
      assert.deepEqual(stream.writes, ['before\n']);

      await new Promise<void>(resolve => queueMicrotask(resolve));
      assert.equal(cbErr, null);

      // Follow-up stream-destroyed errors from in-flight writes after EPIPE are also suppressed.
      assert.doesNotThrow(() => {
        stream.emit('error', errnoError('ERR_STREAM_DESTROYED'));
        stream.emit('error', errnoError('ERR_STREAM_WRITE_AFTER_END'));
      });
    } finally {
      dispose();
    }
  });

  it('catches synchronous EPIPE throws from write() and marks the stream broken', async () => {
    const stream = new FakeStdioStream();
    stream.throwOnWrite = errnoError('EPIPE');
    const dispose = guardStdioStream(stream);

    try {
      let cbErr: Error | null | undefined = new Error('not called');
      const ok = stream.write('sync-fail\n', 'utf8', (err?: Error | null) => {
        cbErr = err;
      });

      assert.equal(ok, true);
      await new Promise<void>(resolve => queueMicrotask(resolve));
      assert.equal(cbErr, null);

      // Even if the underlying throw is cleared, the stream stays short-circuited.
      stream.throwOnWrite = undefined;
      assert.equal(stream.write('after-sync-fail\n'), true);
      assert.deepEqual(stream.writes, []);
    } finally {
      dispose();
    }
  });

  it('still surfaces non-EPIPE stream error events when no other listener is attached', () => {
    const stream = new FakeStdioStream();
    const dispose = guardStdioStream(stream);

    try {
      const enospc = errnoError('ENOSPC', 'no space left on device');
      assert.throws(() => {
        stream.emit('error', enospc);
      }, /no space left on device/);

      // Stream is still usable for subsequent writes if not broken by EPIPE.
      assert.equal(stream.write('still-works\n'), true);
      assert.deepEqual(stream.writes, ['still-works\n']);
    } finally {
      dispose();
    }
  });

  it('still rethrows synchronous non-EPIPE errors from write()', () => {
    const stream = new FakeStdioStream();
    stream.throwOnWrite = errnoError('EBADF', 'bad file descriptor');
    const dispose = guardStdioStream(stream);

    try {
      assert.throws(() => {
        stream.write('boom\n');
      }, /bad file descriptor/);
    } finally {
      dispose();
    }
  });

  it('preserves listenerCount(error) === 0 so Node Console ignoreErrors handles non-EPIPE console failures', () => {
    const stream = new Writable({
      write(_chunk, _encoding, callback) {
        callback(errnoError('EIO', 'input/output error'));
      },
    });

    const dispose = guardStdioStream(stream as unknown as StdioStreamLike);

    try {
      assert.equal(stream.listenerCount('error'), 0);

      const testConsole = new Console({
        stdout: stream,
        stderr: stream,
        ignoreErrors: true,
      });

      assert.doesNotThrow(() => {
        testConsole.log('hello');
      });
    } finally {
      dispose();
    }
  });

  it('delivers non-EPIPE errors to other attached error listeners without throwing', () => {
    const stream = new FakeStdioStream();
    const dispose = guardStdioStream(stream);
    const seen: unknown[] = [];

    stream.on('error', err => seen.push(err));

    try {
      const enospc = errnoError('ENOSPC');
      assert.doesNotThrow(() => {
        stream.emit('error', enospc);
      });

      assert.deepEqual(seen, [enospc]);
    } finally {
      dispose();
    }
  });

  it('guards stdout and stderr independently and handles null/undefined streams', () => {
    const stdout = new FakeStdioStream();
    const stderr = new FakeStdioStream();
    const dispose = installStdioEpipeGuard([stdout, stderr, null, undefined]);

    try {
      stdout.emit('error', errnoError('EPIPE'));

      assert.equal(stdout.write('dropped\n'), true);
      assert.equal(stderr.write('kept\n'), true);

      assert.deepEqual(stdout.writes, []);
      assert.deepEqual(stderr.writes, ['kept\n']);
    } finally {
      dispose();
    }
  });

  it('is idempotent and restores the stream on dispose()', () => {
    const stream = new FakeStdioStream();
    const originalEmit = stream.emit;
    const originalWrite = stream.write;

    const dispose1 = guardStdioStream(stream);
    const dispose2 = guardStdioStream(stream);

    assert.equal(stream.listenerCount('error'), 0);
    assert.notEqual(stream.emit, originalEmit);

    dispose2();
    assert.notEqual(stream.emit, originalEmit);

    dispose1();
    assert.equal(stream.emit, originalEmit);
    assert.equal(stream.write, originalWrite);
  });

  it('prevents uncaughtException crashes in a real Node process when stdout pipe closes', async () => {
    const moduleUrl = new URL('../src/stdio-guard.ts', import.meta.url).href;

    const childScript = `
      import {installStdioEpipeGuard} from ${JSON.stringify(moduleUrl)};
      installStdioEpipeGuard();

      let uncaughtCount = 0;
      process.on('uncaughtExceptionMonitor', () => {
        uncaughtCount += 1;
      });

      setTimeout(() => {
        console.log('line 1 to closed stdout');
        setTimeout(() => {
          console.log('line 2 to closed stdout');
          process.stdout.write('line 3 to closed stdout\\n');
          setTimeout(() => {
            process.stderr.write('OK:' + uncaughtCount + '\\n');
            process.exit(0);
          }, 30);
        }, 30);
      }, 30);
    `;

    const result = await new Promise<{code: number | null; stderr: string}>(
      (resolve, reject) => {
        const child = spawn(
          process.execPath,
          ['--import', 'tsx', '--input-type=module', '-e', childScript],
          {stdio: ['ignore', 'pipe', 'pipe']},
        );

        let stderr = '';
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', chunk => {
          stderr += chunk;
        });

        // Close the read end of stdout immediately so writes trigger EPIPE.
        child.stdout.destroy();

        child.on('error', reject);
        child.on('close', code => resolve({code, stderr}));
      },
    );

    assert.equal(result.code, 0, `expected exit 0, stderr=${result.stderr}`);
    assert.equal(result.stderr.trim(), 'OK:0');
  });
});
