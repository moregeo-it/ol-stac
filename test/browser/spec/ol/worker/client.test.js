import {WorkerClient} from '../../../../../src/ol/worker/client.js';
import {expose} from '../../../../../src/ol/worker/expose.js';
import {getTransferables} from '../../../../../src/ol/worker/transfer.js';

const handlers = {
  add: ({a, b}) => a + b,
  wait: (params, signal) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve('done'), 1000);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(signal.reason);
      });
    }),
  fail: () => {
    throw new TypeError('broken');
  },
};

describe('ol/worker/client', function () {
  it('runs the functions on the main thread without worker', async function () {
    const client = new WorkerClient({handlers: async () => handlers});
    expect(await client.call('add', {a: 1, b: 2})).to.equal(3);
    try {
      await client.call('fail', {});
      expect.fail();
    } catch (error) {
      expect(error.message).to.equal('broken');
    }
  });

  it('runs the functions in a worker and aborts calls', async function () {
    // A message channel stands in for the worker
    const channel = new MessageChannel();
    const scope = {
      postMessage: (data, transfer) =>
        channel.port1.postMessage(data, transfer),
      set onmessage(listener) {
        channel.port1.onmessage = listener;
      },
    };
    expose(handlers, scope);
    const worker = /** @type {*} */ ({
      postMessage: (data, transfer) =>
        channel.port2.postMessage(data, transfer),
      set onmessage(listener) {
        channel.port2.onmessage = listener;
      },
      terminate: () => channel.port2.close(),
    });
    const client = new WorkerClient({
      create: () => worker,
      handlers: async () => handlers,
    });
    expect(await client.call('add', {a: 2, b: 3})).to.equal(5);
    const controller = new AbortController();
    const pending = client.call('wait', {}, {signal: controller.signal});
    setTimeout(() => controller.abort(), 10);
    try {
      await pending;
      expect.fail();
    } catch (error) {
      expect(error.name).to.equal('AbortError');
    }
    try {
      await client.call('fail', {});
      expect.fail();
    } catch (error) {
      expect(error).to.be.instanceOf(Error);
      expect(error.name).to.equal('TypeError');
      expect(error.message).to.equal('broken');
    }
    client.terminate();
  });

  it('rejects the calls after the worker failed', async function () {
    let onerror;
    const worker = /** @type {*} */ ({
      postMessage: () => {},
      set onmessage(listener) {},
      set onerror(listener) {
        onerror = listener;
      },
      terminate: () => {},
    });
    const client = new WorkerClient({
      create: () => worker,
      handlers: async () => handlers,
    });
    const pending = client.call('add', {a: 1, b: 2});
    await new Promise((resolve) => setTimeout(resolve, 0));
    onerror({preventDefault: () => {}, message: 'script error'});
    for (const call of [pending, client.call('add', {a: 1, b: 2})]) {
      try {
        await call;
        expect.fail();
      } catch (error) {
        expect(error.message).to.equal('The web worker failed: script error');
      }
    }
  });

  it('rejects calls that wait for the worker when it is terminated', async function () {
    let resolveWorker;
    const worker = /** @type {*} */ ({
      postMessage: () => {},
      set onmessage(listener) {},
      set onerror(listener) {},
      terminate: () => {},
    });
    const client = new WorkerClient({
      create: () => new Promise((resolve) => (resolveWorker = resolve)),
      handlers: async () => handlers,
    });
    const pending = client.call('add', {a: 1, b: 2});
    client.terminate();
    resolveWorker(worker);
    const result = await Promise.race([
      pending.then(
        () => 'resolved',
        (error) => error.message,
      ),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 100)),
    ]);
    expect(result).to.equal('The web worker was terminated');
  });

  it('collects the buffers of typed arrays', function () {
    const a = new Float64Array(2);
    const b = new Uint8Array(3);
    expect(getTransferables({a, list: [b, {b}], n: 1})).to.eql([
      a.buffer,
      b.buffer,
    ]);
  });
});
