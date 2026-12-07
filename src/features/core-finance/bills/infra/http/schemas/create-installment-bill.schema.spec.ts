import { CreateInstallmentBillSchema } from './create-installment-bill.schema';
import { assertValid } from '@/shared/http/request-input';
import { ErrorCode } from '@/shared/kernel/errors/error-code';
import openapi from '@/shared/http/swagger/openapi.json';

// title, dotted path in the body, rejected values, details, accepted values
type Row = [string, string, unknown[], string, unknown[]?];

const validBody = () => ({
  amount: 600,
  dueDate: '2026-12-07',
  installments: [
    { amount: 300, dueDate: '2027-01-10' },
    { amount: 300, dueDate: '2027-02-10' },
  ],
  entry: {
    amount: 100,
    paymentDate: '2026-12-07',
    paymentMethodDescriptionEnum: 'PIX',
    walletId: 'wallet-1',
  },
});

// undefined leaves the field out, as a JSON body without it
const bodyWith = (path: string, value: unknown) => {
  const body: any = validBody();
  const keys = path.split('.');
  const last = keys.pop() as string;
  const parent = keys.reduce((node, key) => node[key], body);
  if (value === undefined) delete parent[last];
  else parent[last] = value;
  return body;
};

// the "Entrada malformada" table of the spec for a required date field
const calendar = (
  title: string,
  path: string,
  attribute: string,
  invalid: string,
): Row[] => {
  const format = `${attribute} deve estar no formato YYYY-MM-DD.`;
  const outside = `${attribute} ${invalid}`;
  const both = `${format}, ${outside}`;
  return [
    [`${title} missing or null`, path, [undefined, null], both],
    [`${title} empty, text or a number`, path, ['', 'ontem', 1], both],
    [
      `${title} in other ISO forms`,
      path,
      ['2026-12-07T10:00:00Z', '20261207'],
      format,
    ],
    [
      `${title} outside the calendar`,
      path,
      ['2027-02-31', '2025-02-29', '2026-13-01'],
      outside,
      ['2024-02-29', '2026-12-07'],
    ],
  ];
};

const ROWS: Row[] = [
  ...calendar(
    '[DAT-02] checks a purchase date',
    'dueDate',
    'A data da compra',
    'é inválida.',
  ),
  ...calendar(
    '[DAT-03] checks a second installment due date',
    'installments.1.dueDate',
    'O vencimento da parcela',
    'é inválido.',
  ),
  [
    '[DAT-03] rejects an installment amount in text',
    'installments.0.amount',
    ['300'],
    'O valor da parcela deve ser um número.',
  ],
  [
    '[DAT-03] rejects an installment that is not an object',
    'installments',
    [[1], [null]],
    'A parcela deve ser um objeto.',
  ],
  [
    '[DAT-03] rejects an unknown field in the first installment',
    'installments.0.foo',
    ['bar'],
    'property installments.0.foo should not exist',
  ],
  [
    '[DAT-03] rejects installments that are not a list',
    'installments',
    ['x'],
    'Informe ao menos uma parcela., As parcelas devem ser uma lista., A parcela deve ser um objeto.',
  ],
  [
    '[DAT-04] rejects an entry payment date in text',
    'entry.paymentDate',
    ['semana-passada'],
    'A data de pagamento da entrada deve estar no formato YYYY-MM-DD., A data de pagamento da entrada é inválida.',
  ],
  [
    '[DAT-04] rejects an entry payment date outside the calendar',
    'entry.paymentDate',
    ['2027-02-31'],
    'A data de pagamento da entrada é inválida.',
  ],
  [
    '[DAT-04] rejects an entry without the payment method',
    'entry.paymentMethodDescriptionEnum',
    [undefined],
    'A forma de pagamento da entrada deve ser um texto.',
  ],
  [
    '[DAT-04] rejects an entry amount in text',
    'entry.amount',
    ['100'],
    'O valor da entrada deve ser um número.',
  ],
  [
    '[DAT-04] rejects an entry wallet that is not text and accepts it missing',
    'entry.walletId',
    [1],
    'A carteira da entrada deve ser um texto.',
    [undefined],
  ],
  [
    '[DAT-04] rejects an entry that is not an object and accepts it null or missing',
    'entry',
    ['x'],
    'A entrada deve ser um objeto., A entrada é inválida.',
    [null, undefined],
  ],
  [
    '[DAT-04] rejects an unknown field in the entry',
    'entry.foo',
    ['bar'],
    'property entry.foo should not exist',
  ],
];

describe('CreateInstallmentBillSchema', () => {
  it.each(ROWS)(
    '%s',
    async (_title, path, rejected, details, accepted = []) => {
      const run = (value: unknown) =>
        assertValid(CreateInstallmentBillSchema, bodyWith(path, value));
      for (const value of rejected) {
        await expect(run(value)).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_FAILED,
          params: { details },
        });
      }
      for (const value of accepted) {
        await expect(run(value)).resolves.toBeUndefined();
      }
    },
  );
});

it('[DAT-09] describes the installment and the entry of POST bill/installment in openapi.json', () => {
  const { properties } =
    openapi.paths['/api/bill/installment'].post.requestBody.content[
      'application/json'
    ].schema;
  expect(properties.installments.items).toStrictEqual({
    type: 'object',
    required: ['amount', 'dueDate'],
    properties: { amount: { type: 'number' }, dueDate: { type: 'string' } },
  });
  expect(properties.entry).toStrictEqual({
    type: 'object',
    required: ['amount', 'paymentDate', 'paymentMethodDescriptionEnum'],
    properties: {
      amount: { type: 'number' },
      paymentDate: { type: 'string' },
      paymentMethodDescriptionEnum: { type: 'string' },
      walletId: { type: 'string' },
    },
  });
});
