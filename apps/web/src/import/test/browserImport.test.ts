import { describe, expect, it, vi } from 'vitest';
import { BrowserImport, FallBack } from '../browserImport';
import type { FromWorker } from '../client/protocol';

type Fake = { onmessage: (e: { data: FromWorker }) => void; onerror: (e: { message: string }) => void; postMessage: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn> };
const start = () => {
  const fake = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Fake;
  const b = new BrowserImport(() => undefined, () => fake as unknown as Worker);
  return { fake, b, analyse: () => b.analyse(new File(['0 x'], 'a.ldr'), {} as never, []) };
};

describe('BrowserImport', () => {
  it('a worker that dies while it reads or makes answers that question and every later one, so nothing waits for ever', async () => {
    const { fake, b, analyse } = start();
    const asked = analyse();
    fake.onerror({ message: 'Out of memory' });
    await expect(asked).rejects.toBeInstanceOf(FallBack);
    await expect(b.makeLayout()).rejects.toBeInstanceOf(FallBack);
    expect(fake.postMessage).toHaveBeenCalledTimes(1);
  });

  it('passes on whether the server may do better, and whether the message is for people', async () => {
    const { fake, analyse } = start();
    const say = async (m: Partial<Extract<FromWorker, { type: 'failed' }>>) => {
      const asked = analyse();
      fake.onmessage({ data: { type: 'failed', message: 'Too big.', fallback: true, ...m } });
      return asked.then(
        () => null,
        (e: unknown) => e,
      );
    };
    expect(await say({ tellPeople: true })).toMatchObject({ message: 'Too big.', forPeople: true });
    expect(await say({})).toMatchObject({ forPeople: false });
    expect(await say({ fallback: false })).not.toBeInstanceOf(FallBack);
  });

  it('draws one look at a time, in the order asked, and frees the pictures when it closes', async () => {
    const make = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${make.mock.calls.length}`);
    const free = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    const { fake, b } = start();
    const first = b.look({ studOutlines: true, heightShading: false });
    const second = b.look({ studOutlines: true, heightShading: true });
    expect(fake.postMessage).toHaveBeenCalledTimes(1);
    fake.onmessage({ data: { type: 'looks', preview: new Blob(['1']) } });
    expect(await first).toBe('blob:1');
    await vi.waitFor(() => expect(fake.postMessage).toHaveBeenCalledTimes(2));
    expect(fake.postMessage.mock.calls[1]![0]).toEqual({ type: 'look', look: { studOutlines: true, heightShading: true } });
    fake.onmessage({ data: { type: 'looks', preview: new Blob(['2']) } });
    expect(await second).toBe('blob:2');
    b.cancel();
    expect(free.mock.calls.flat()).toEqual(['blob:1', 'blob:2']);
    make.mockRestore();
    free.mockRestore();
  });

  it('Cancel ends the worker at once, whatever it was doing', async () => {
    const { fake, b, analyse } = start();
    const asked = analyse();
    b.cancel();
    expect(fake.terminate).toHaveBeenCalledTimes(1);
    await expect(asked).rejects.toThrow('cancelled');
  });
});

describe('BrowserImport when the worker fails before the first question', () => {
  it('answers the first question with the failure, so the server can take over', async () => {
    const fake = { onmessage: null, onerror: null, onmessageerror: null, postMessage: () => undefined, terminate: () => undefined } as unknown as Worker;
    const b = new BrowserImport(() => undefined, () => fake);
    // The worker's code fails to load while the catalog is still coming.
    (fake.onerror as unknown as (e: { message: string }) => void)({ message: 'load failed' });
    await expect(b.analyse(new File(['0 x'], 'a.ldr'), {} as never, [])).rejects.toBeInstanceOf(FallBack);
  });
});
