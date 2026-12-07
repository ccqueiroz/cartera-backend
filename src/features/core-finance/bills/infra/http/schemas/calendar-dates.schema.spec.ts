import { CreateBillSchema } from './create-bill.schema';
import { EditBillSchema } from './edit-bill.schema';
import { GlobalSettleBillSchema } from './global-settle-bill.schema';
import { ListUnpaidByPeriodSchema } from './list-unpaid-by-period.schema';
import { SettleBillSchema } from './settle-bill.schema';
import { assertValid } from '@/shared/http/request-input';
import type { ValidationError } from '@/shared/kernel/errors/domain.error';
import { ErrorCode } from '@/shared/kernel/errors/error-code';

type Schema = new () => object;
type Body = Record<string, unknown>;

const DAY = '2026-12-07';
const wallet = { walletId: 'wallet-1', paymentMethodDescriptionEnum: 'PIX' };
const globalSettleBill = { ...wallet, paymentDate: DAY };
const settleBill = { ...globalSettleBill, paidAmount: 120.5 };
const createBill = { amount: 120.5, dueDate: DAY, paidAt: DAY };
const period = { start_date: '2026-12-01', end_date: '2026-12-31' };

const ABSENT = Symbol('absent');
const BOTH =
  'A data de pagamento deve estar no formato YYYY-MM-DD., A data de pagamento é inválida.';
const FORMAT = 'A data de pagamento deve estar no formato YYYY-MM-DD.';
const INVALID = 'A data de pagamento é inválida.';
const ACCEPTED = undefined;

// The "Entrada malformada" table of the spec: the details of each input in a required and in an optional field.
const MALFORMED = [
  { value: ABSENT, required: BOTH, optional: ACCEPTED },
  { value: null, required: BOTH, optional: ACCEPTED },
  { value: '', required: BOTH, optional: BOTH },
  { value: 'ontem', required: BOTH, optional: BOTH },
  { value: 1, required: BOTH, optional: BOTH },
  { value: '2026-12-07T10:00:00Z', required: FORMAT, optional: FORMAT },
  { value: '20261207', required: FORMAT, optional: FORMAT },
  { value: '2027-02-31', required: INVALID, optional: INVALID },
  { value: '2025-02-29', required: INVALID, optional: INVALID },
  { value: '2026-13-01', required: INVALID, optional: INVALID },
  { value: '2024-02-29', required: ACCEPTED, optional: ACCEPTED },
  { value: DAY, required: ACCEPTED, optional: ACCEPTED },
];

const withValue = (body: Body, field: string, value: unknown): Body =>
  value === ABSENT
    ? Object.fromEntries(Object.entries(body).filter(([key]) => key !== field))
    : { ...body, [field]: value };

async function outcomeOf(schema: Schema, input: Body) {
  try {
    return await assertValid(schema, input);
  } catch (error) {
    const { code, params } = error as ValidationError;
    return { code, params };
  }
}

describe('Bill schemas calendar dates', () => {
  it.each`
    schema                      | body                | field            | details
    ${CreateBillSchema}         | ${createBill}       | ${'dueDate'}     | ${'O vencimento é inválido.'}
    ${CreateBillSchema}         | ${createBill}       | ${'paidAt'}      | ${INVALID}
    ${EditBillSchema}           | ${{ dueDate: DAY }} | ${'dueDate'}     | ${'O vencimento é inválido.'}
    ${GlobalSettleBillSchema}   | ${globalSettleBill} | ${'paymentDate'} | ${INVALID}
    ${ListUnpaidByPeriodSchema} | ${period}           | ${'start_date'}  | ${'start_date é inválida.'}
    ${ListUnpaidByPeriodSchema} | ${period}           | ${'end_date'}    | ${'end_date é inválida.'}
    ${SettleBillSchema}         | ${settleBill}       | ${'paymentDate'} | ${INVALID}
  `(
    '[DAT-05] $schema.name rejects $field 2027-02-31 and accepts the valid body',
    async ({ schema, body, field, details }) => {
      await expect(assertValid(schema, body)).resolves.toBeUndefined();
      await expect(
        assertValid(schema, { ...body, [field]: '2027-02-31' }),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
        params: { details },
      });
    },
  );

  it.each`
    schema              | body          | field            | side
    ${SettleBillSchema} | ${settleBill} | ${'paymentDate'} | ${'required'}
    ${CreateBillSchema} | ${createBill} | ${'paidAt'}      | ${'optional'}
  `(
    '[DAT-05] $schema.name $field ($side) follows the whole malformed input table',
    async ({ schema, body, field, side }) => {
      const outcomes = await Promise.all(
        MALFORMED.map(async ({ value }) => [
          value,
          await outcomeOf(schema, withValue(body, field, value)),
        ]),
      );

      expect(outcomes).toStrictEqual(
        MALFORMED.map((row) => {
          const details = row[side as 'required' | 'optional'];
          return [
            row.value,
            details === ACCEPTED
              ? ACCEPTED
              : { code: ErrorCode.VALIDATION_FAILED, params: { details } },
          ];
        }),
      );
    },
  );
});
