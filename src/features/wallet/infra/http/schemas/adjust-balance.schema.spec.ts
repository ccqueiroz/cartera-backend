import { assertValid } from '@/shared/http/request-input';
import { ErrorCode } from '@/shared/kernel/errors/error-code';
import { AdjustBalanceSchema } from './adjust-balance.schema';

const valid = { operation: 'DEPOSIT', amount: 100 };
const FORMAT = 'A data deve estar no formato YYYY-MM-DD.';
const INVALID = 'A data é inválida.';

// Same options as wallet.controller.ts: assertValid with REJECT_UNKNOWN.
const validate = (input: object) => assertValid(AdjustBalanceSchema, input);

const rejection = (details: string) => ({
  code: ErrorCode.VALIDATION_FAILED,
  params: { details },
});

describe('AdjustBalanceSchema', () => {
  it('[DAT-07] rejects a malformed occurredAt by the format, adds the invalid phrase when it is no date, and accepts it absent or null', async () => {
    for (const occurredAt of ['', 'ontem', 1]) {
      await expect(validate({ ...valid, occurredAt })).rejects.toMatchObject(
        rejection(`${FORMAT}, ${INVALID}`),
      );
    }
    for (const occurredAt of ['2026-12-07T10:00:00Z', '20261207']) {
      await expect(validate({ ...valid, occurredAt })).rejects.toMatchObject(
        rejection(FORMAT),
      );
    }
    await expect(validate(valid)).resolves.toBeUndefined();
    await expect(
      validate({ ...valid, occurredAt: null }),
    ).resolves.toBeUndefined();
  });

  it('[DAT-07] rejects an occurredAt outside the calendar with the invalid phrase only and accepts real calendar days', async () => {
    for (const occurredAt of ['2027-02-31', '2025-02-29', '2026-13-01']) {
      await expect(validate({ ...valid, occurredAt })).rejects.toMatchObject(
        rejection(INVALID),
      );
    }
    for (const occurredAt of ['2024-02-29', '2026-12-07']) {
      await expect(validate({ ...valid, occurredAt })).resolves.toBeUndefined();
    }
  });
});
