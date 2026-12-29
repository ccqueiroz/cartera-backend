import { once } from 'events';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { ApiExpress } from '@/shared/http/express/api.express';

const SIGNALS = ['SIGINT', 'SIGTERM'] as const;

const startWithRequestInFlight = async () => {
  const events: string[] = [];
  let releaseRequest = () => {};
  const requestReleased = new Promise<void>((resolve) => {
    releaseRequest = resolve;
  });
  let markRequestReceived = () => {};
  const requestReceived = new Promise<void>((resolve) => {
    markRequestReceived = resolve;
  });
  let markCacheClosed = () => {};
  const cacheClosed = new Promise<void>((resolve) => {
    markCacheClosed = resolve;
  });

  const api = ApiExpress.create({
    routes: [
      {
        method: 'get',
        path: 'slow',
        handler: async (_request, response) => {
          markRequestReceived();
          await requestReleased;
          events.push('request answered');
          response.status(200).json({ done: true });
        },
      },
    ],
    globalMiddlewares: [],
    errorMiddleware: {
      getHandler: () => (error, _req, _res, next) => next(error),
    },
    logger: { info: () => undefined },
    cache: {
      connect: async () => undefined,
      disconnect: async () => {
        events.push('cache closed');
        markCacheClosed();
      },
    },
    swaggerSetup: { mount: () => undefined },
  });
  const listen = jest.spyOn(api.instance, 'listen');
  await api.start(0);
  const server = listen.mock.results[0].value as Server;
  if (!server.listening) await once(server, 'listening');

  const response = fetch(
    `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/slow`,
    { headers: { connection: 'close' } },
  );
  await requestReceived;

  return { events, server, response, releaseRequest, cacheClosed };
};

describe('ApiExpress shutdown', () => {
  const listenersBefore = SIGNALS.map((signal) => process.listeners(signal));

  afterEach(() => {
    SIGNALS.forEach((signal, index) => {
      process
        .listeners(signal)
        .filter((listener) => !listenersBefore[index].includes(listener))
        .forEach((listener) => process.removeListener(signal, listener));
    });
  });

  it('answers the request in flight before closing the cache, once, when SIGTERM arrives twice', async () => {
    const { events, server, response, releaseRequest, cacheClosed } =
      await startWithRequestInFlight();

    process.emit('SIGTERM');
    process.emit('SIGTERM');
    await new Promise((resolve) => setImmediate(resolve));
    const listeningAfterSignal = server.listening;
    releaseRequest();
    const { status } = await response;
    await cacheClosed;

    expect(status).toBe(200);
    expect(listeningAfterSignal).toBe(false);
    expect(events).toEqual(['request answered', 'cache closed']);
  });
});
