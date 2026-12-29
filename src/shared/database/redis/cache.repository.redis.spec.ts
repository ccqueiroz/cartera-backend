import { EventEmitter } from 'events';
import { RedisCacheRepository } from '@/shared/database/redis/cache.repository.redis';
import { TypeOfClientRedis } from '@/shared/database/redis/redis.client';

jest.mock('@/shared/database/redis/redis.client', () => ({}));

describe('RedisCacheRepository connection errors', () => {
  it('logs a refused connection and leaves the client open to reconnect', async () => {
    const client = Object.assign(new EventEmitter(), {
      connect: jest.fn().mockResolvedValue(undefined),
      quit: jest.fn().mockResolvedValue('OK'),
      disconnect: jest.fn().mockResolvedValue(undefined),
    });
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const cache = RedisCacheRepository.create(
      client as unknown as TypeOfClientRedis,
      logger,
    );
    await cache.connect();

    client.emit(
      'error',
      Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
      }),
    );

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('connect ECONNREFUSED'),
    );
    expect(client.quit).not.toHaveBeenCalled();
    expect(client.disconnect).not.toHaveBeenCalled();
  });
});
