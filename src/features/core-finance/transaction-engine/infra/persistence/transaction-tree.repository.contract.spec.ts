import { Firestore } from 'firebase-admin/firestore';
import {
  CreateTransactionInput,
  Transaction,
} from '@/features/core-finance/transaction-engine/domain/transaction.entity';
import {
  ListTransactionsQuery,
  TransactionTreeRepository,
} from '@/features/core-finance/transaction-engine/domain/ports/transaction-tree.repository.port';
import { InMemoryTransactionTreeRepository } from '@/features/core-finance/transaction-engine/infra/persistence/in-memory-transaction-tree.repository';
import { TransactionTreeRepositoryFirestore } from '@/features/core-finance/transaction-engine/infra/persistence/transaction-tree.repository.firestore';
import { TransactionNotFoundError } from '@/features/core-finance/transaction-engine/domain/errors/transaction-not-found.error';
import { AtomicContext, AtomicRunner } from '@/shared/database/atomic-runner';
import { PaymentStatusEnum } from '@/shared/kernel/enums/payment-status.enum';
import { Money } from '@/shared/kernel/value-objects/money.vo';
import { firestoreEmulator } from '@/test/support/firestore-emulator';
import { TransactionType } from '@/shared/kernel/enums/transaction-type.enum';
import { BusinessRuleViolationError } from '@/shared/kernel/errors/domain.error';
import { ErrorCode } from '@/shared/kernel/errors/error-code';
import { civilDateInSaoPaulo } from '@/shared/kernel/civil-date';

jest.setTimeout(60_000);

let db: Firestore;

beforeAll(async () => {
  db = await firestoreEmulator.connect();
});
beforeEach(() => firestoreEmulator.clear());
afterAll(() => db.terminate());

const DELETED_AT = '2026-06-15T00:00:00.000Z';

type NodeOverrides = Partial<
  Omit<CreateTransactionInput, 'amount' | 'paidAmount'>
> & { amount?: number; paidAmount?: number; deleted?: boolean };

function node({
  amount = 100,
  paidAmount,
  deleted = false,
  ...overrides
}: NodeOverrides = {}) {
  const id = overrides.id ?? 'n1';
  const created = Transaction.create({
    id,
    parentId: null,
    rootId: id,
    userId: 'u1',
    personId: 'u1',
    type: 'BILLS',
    dueDate: '2026-06-10',
    createdAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
    amount: Money.create(amount),
    paidAmount: paidAmount === undefined ? null : Money.create(paidAmount),
  });
  if (deleted) created.softDelete(DELETED_AT);
  return created;
}

function child(id: string, parentId: string, overrides: NodeOverrides = {}) {
  return node({ id, parentId, rootId: 'r1', ...overrides });
}

const PAID: NodeOverrides = {
  paymentDate: '2026-06-12',
  paidAmount: 100,
  paymentMethodDescriptionEnum: 'PIX',
};

const ids = (items: { id: string }[]) => items.map((item) => item.id).sort();

function settle(paidAmount: number) {
  return (target: Transaction) =>
    target.settle({
      paymentDate: '2026-06-12',
      paidAmount: Money.create(paidAmount),
      paymentMethodDescriptionEnum: 'PIX',
      updatedAt: '2026-06-12T00:00:00.000Z',
    });
}

const tree = () => [
  node({ id: 'r1', amount: 300, hasChildren: true }),
  child('c1', 'r1', { amount: 200, hasChildren: true }),
  child('g1', 'c1', { hasChildren: true }),
  child('l1', 'g1'),
  child('g2', 'c1'),
  child('c2', 'r1'),
];

const SETTLEMENTS = [
  { leafId: 'l1', mutate: settle(120) },
  { leafId: 'g2', mutate: settle(100) },
  { leafId: 'c2', mutate: settle(100) },
];

const reread = (
  repository: TransactionTreeRepository,
  field: 'paidAmount' | 'currentAmount',
  nodeIds: string[],
) =>
  Promise.all(
    nodeIds.map(
      async (id) =>
        (await repository.findActiveById(id, 'u1'))?.toPersistence()[field],
    ),
  );

const persisted = (nodes: Transaction[]) =>
  nodes
    .map((item) => item.toPersistence())
    .sort((a, b) => a.id.localeCompare(b.id));

type RunAtomic = (work: (ctx: AtomicContext) => Promise<void>) => Promise<void>;

const adapters: [
  string,
  (type?: TransactionType) => TransactionTreeRepository,
  RunAtomic,
][] = [
  [
    'in-memory',
    (type = 'BILLS') => new InMemoryTransactionTreeRepository(type),
    (work) => work({} as AtomicContext),
  ],
  [
    'firestore (emulator)',
    (type = 'BILLS') => TransactionTreeRepositoryFirestore.create(db, type),
    (work) => AtomicRunner.create(db).run(work),
  ],
];

// The settlements of the three open leaves of tree(), built before the transaction as the use case does.
const OPEN_LEAVES_SETTLEMENTS = [
  { leafId: 'l1', mutate: settle(120) },
  { leafId: 'g2', mutate: settle(100) },
  { leafId: 'c2', mutate: settle(100) },
];

const leafFilters: [
  string,
  Partial<ListTransactionsQuery>,
  NodeOverrides,
  NodeOverrides,
][] = [
  ['rootId', { rootId: 'r1' }, { rootId: 'r1' }, { rootId: 'r2' }],
  ['type', { type: 'RECEIVABLES' }, { type: 'RECEIVABLES' }, {}],
  [
    'categoryDescriptionEnum',
    { categoryDescriptionEnum: 'FOOD' },
    { categoryDescriptionEnum: 'FOOD' },
    { categoryDescriptionEnum: 'RENT' },
  ],
  ['paymentStatus', { paymentStatus: PaymentStatusEnum.PAID }, PAID, {}],
  [
    'paymentMethodDescriptionEnum',
    { paymentMethodDescriptionEnum: 'PIX' },
    PAID,
    { ...PAID, paymentMethodDescriptionEnum: 'CASH' },
  ],
  [
    'rootHasInstallments',
    { rootHasInstallments: true },
    { rootHasInstallments: true },
    {},
  ],
  ['rootIsFixedCost', { rootIsFixedCost: true }, { rootIsFixedCost: true }, {}],
  ['origin', { origin: 'IMPORT' }, { origin: 'IMPORT' }, {}],
  ['originNotIn', { originNotIn: ['IMPORT'] }, {}, { origin: 'IMPORT' }],
  ['refMonthDueDate', { refMonthDueDate: 7 }, { dueDate: '2026-07-10' }, {}],
  ['refYearDueDate', { refYearDueDate: 2027 }, { dueDate: '2027-06-10' }, {}],
  [
    'refMonthPaymentDate',
    { refMonthPaymentDate: 6 },
    PAID,
    { ...PAID, paymentDate: '2026-07-12' },
  ],
  [
    'refYearPaymentDate',
    { refYearPaymentDate: 2026 },
    PAID,
    { ...PAID, paymentDate: '2027-06-12' },
  ],
  [
    'dueDate range',
    { dueDateFrom: '2026-06-01', dueDateTo: '2026-06-30' },
    {},
    { dueDate: '2026-07-10' },
  ],
  [
    'paymentDate range',
    { paymentDateFrom: '2026-06-01', paymentDateTo: '2026-06-30' },
    PAID,
    {},
  ],
  ['amount range', { amountMin: 50, amountMax: 150 }, {}, { amount: 20 }],
  ['paidAmount range', { paidAmountMin: 50, paidAmountMax: 150 }, PAID, {}],
];

describe.each(adapters)(
  'TransactionTreeRepository contract - %s',
  (_name, makeRepository, runAtomic) => {
    it('[BK3-16] save then findActiveById returns the node to its owner, and null to another owner, for a deleted node and for a missing id', async () => {
      const repository = makeRepository();
      await repository.save(node());
      await repository.save(node({ id: 'n2', deleted: true }));

      expect(
        (await repository.findActiveById('n1', 'u1'))?.toPersistence(),
      ).toEqual(node().toPersistence());
      expect(await repository.findActiveById('n1', 'u2')).toBeNull();
      expect(await repository.findActiveById('n2', 'u1')).toBeNull();
      expect(await repository.findActiveById('missing', 'u1')).toBeNull();
    });

    it('[BK3-16] saveMany then findChildren returns only the live children of the parent', async () => {
      const repository = makeRepository();
      await repository.saveMany([
        node({ id: 'r1', hasChildren: true }),
        child('c1', 'r1'),
        child('c2', 'r1'),
        child('c3', 'r1', { deleted: true }),
        child('g1', 'c1'),
      ]);

      expect(ids(await repository.findChildren('r1'))).toEqual(['c1', 'c2']);
    });

    it('[BK3-16] loadSubtree returns the root and its descendants, and [] for a missing or deleted root', async () => {
      const repository = makeRepository();
      await repository.saveMany([
        node({ id: 'r1', hasChildren: true }),
        child('c1', 'r1', { hasChildren: true }),
        child('g1', 'c1'),
        child('c2', 'r1'),
        child('c3', 'r1', { deleted: true }),
        node({ id: 'r2' }),
        node({ id: 'r3', deleted: true }),
      ]);

      expect(ids(await repository.loadSubtree('r1'))).toEqual([
        'c1',
        'c2',
        'g1',
        'r1',
      ]);
      expect(await repository.loadSubtree('missing')).toEqual([]);
      expect(await repository.loadSubtree('r3')).toEqual([]);
    });

    it('[BK3-16] listLeaves returns only the live leaves of the owner', async () => {
      const repository = makeRepository();
      await repository.saveMany([
        node({ id: 'l1' }),
        node({ id: 'l2' }),
        node({ id: 'r1', hasChildren: true }),
        node({ id: 'l3', deleted: true }),
        node({ id: 'l4', userId: 'u2' }),
      ]);

      expect(ids(await repository.listLeaves({ userId: 'u1' }))).toEqual([
        'l1',
        'l2',
      ]);
    });

    it('[BK3-16] listLeaves filters by paid when it comes', async () => {
      const repository = makeRepository();
      await repository.saveMany([
        node({ id: 'open' }),
        node({ id: 'settled', ...PAID }),
      ]);

      expect(
        ids(await repository.listLeaves({ userId: 'u1', paid: true })),
      ).toEqual(['settled']);
      expect(
        ids(await repository.listLeaves({ userId: 'u1', paid: false })),
      ).toEqual(['open']);
    });

    it.each(leafFilters)(
      '[BK3-16] listLeaves applies the %s filter alone',
      async (_filterName, filter, matching, other) => {
        const repository = makeRepository();
        await repository.saveMany([
          node({ id: 'match', ...matching }),
          node({ id: 'other', ...other }),
        ]);

        expect(
          ids(await repository.listLeaves({ userId: 'u1', ...filter })),
        ).toEqual(['match']);
      },
    );

    it('[BK3-16] listDeleted returns the deleted nodes, and only those of the root when rootId comes', async () => {
      const repository = makeRepository();
      await repository.saveMany([
        node({ id: 'live' }),
        child('d1', 'r1', { deleted: true }),
        node({ id: 'd2', rootId: 'r2', deleted: true }),
      ]);

      expect(ids(await repository.listDeleted())).toEqual(['d1', 'd2']);
      expect(ids(await repository.listDeleted('r1'))).toEqual(['d1']);
    });

    it('[BK3-16] saveTx and saveManyTx inside the adapter atomic run write the same as save and saveMany', async () => {
      const repository = makeRepository();

      await runAtomic((ctx) =>
        repository.saveTx(ctx, node({ id: 'r1', hasChildren: true })),
      );
      await runAtomic((ctx) =>
        repository.saveManyTx(ctx, [child('c1', 'r1'), child('c2', 'r1')]),
      );

      expect(
        (await repository.findActiveById('r1', 'u1'))?.toPersistence(),
      ).toEqual(node({ id: 'r1', hasChildren: true }).toPersistence());
      expect(ids(await repository.findChildren('r1'))).toEqual(['c1', 'c2']);
    });

    it('[BK3-17] mutateAndRollup changes the target, recomputes the ancestors up to the root and returns the root', async () => {
      const repository = makeRepository();
      await repository.saveMany(tree());

      const root = await repository.mutateAndRollup('l1', settle(120));

      expect(root.id).toBe('r1');
      expect(
        await reread(repository, 'paidAmount', ['l1', 'g1', 'c1', 'r1']),
      ).toEqual([120, 120, 120, 120]);
    });

    it('[BK3-17] mutateAndRollup rejects with TransactionNotFoundError for a missing target', async () => {
      const repository = makeRepository();

      await expect(
        repository.mutateAndRollup('missing', settle(120)),
      ).rejects.toBeInstanceOf(TransactionNotFoundError);
    });

    it('[BK3-17] mutateAndRollupTx inside the adapter atomic run does the same as mutateAndRollup', async () => {
      const repository = makeRepository();
      await repository.saveMany(tree());
      let rootId = '';

      await runAtomic(async (ctx) => {
        rootId = (await repository.mutateAndRollupTx(ctx, 'l1', settle(120)))
          .id;
      });

      expect(rootId).toBe('r1');
      expect(
        await reread(repository, 'paidAmount', ['l1', 'g1', 'c1', 'r1']),
      ).toEqual([120, 120, 120, 120]);
    });

    it('[BK3-17] settleLeavesAndRollup settles the leaves, recomputes the ancestors and returns the settled leaves', async () => {
      const repository = makeRepository();
      await repository.saveMany(tree());

      const settled = await repository.settleLeavesAndRollup(SETTLEMENTS);

      expect(ids(settled)).toEqual(['c2', 'g2', 'l1']);
      expect(
        await reread(repository, 'paidAmount', [
          'l1',
          'g2',
          'c2',
          'g1',
          'c1',
          'r1',
        ]),
      ).toEqual([120, 100, 100, 120, 220, 320]);
    });

    it('[BK3-17] settleLeavesAndRollupTx inside the adapter atomic run does the same as settleLeavesAndRollup', async () => {
      const repository = makeRepository();
      await repository.saveMany(tree());
      let settled: Transaction[] = [];

      await runAtomic(async (ctx) => {
        settled = await repository.settleLeavesAndRollupTx(ctx, SETTLEMENTS);
      });

      expect(ids(settled)).toEqual(['c2', 'g2', 'l1']);
      expect(
        await reread(repository, 'paidAmount', [
          'l1',
          'g2',
          'c2',
          'g1',
          'c1',
          'r1',
        ]),
      ).toEqual([120, 100, 100, 120, 220, 320]);
    });

    it('[BK3-17] softDeleteSubtreeAndRollup deletes the subtree and recomputes the ancestors', async () => {
      const repository = makeRepository();
      await repository.saveMany(tree());

      await repository.softDeleteSubtreeAndRollup('g1', DELETED_AT);

      expect(ids(await repository.listDeleted('r1'))).toEqual(['g1', 'l1']);
      expect(await reread(repository, 'currentAmount', ['c1', 'r1'])).toEqual([
        100, 200,
      ]);
    });

    it('[BK3-17] softDeleteSubtreeAndRollup rejects with TransactionNotFoundError for a missing target', async () => {
      const repository = makeRepository();

      await expect(
        repository.softDeleteSubtreeAndRollup('missing', DELETED_AT),
      ).rejects.toBeInstanceOf(TransactionNotFoundError);
    });

    it.each([
      ['BILLS', 'RECEIVABLES'],
      ['RECEIVABLES', 'BILLS'],
    ] as const)(
      '[C1] findActiveById of a %s repository returns null for a %s node and finds its own type',
      async (own, other) => {
        const repository = makeRepository(own);
        await repository.saveMany([
          node({ id: 'own', type: own }),
          node({ id: 'other', type: other }),
        ]);

        expect(await repository.findActiveById('other', 'u1')).toBeNull();
        expect((await repository.findActiveById('own', 'u1'))?.id).toBe('own');
      },
    );

    it('[C6] mutateManyAndRollup rereads the children inside its run and writes the target and the children it changed, so a settle of a child that enters after the reread stays paid', async () => {
      const repository = makeRepository();
      await repository.saveMany([
        node({ id: 'r1', amount: 200, hasChildren: true }),
        child('c1', 'r1'),
        child('c2', 'r1'),
      ]);
      const moved = {
        dueDate: '2026-07-10',
        updatedAt: '2026-06-12T00:00:00.000Z',
      };
      let settling: Promise<Transaction> | undefined;

      const root = await repository.mutateManyAndRollup(
        'r1',
        (target, children) => {
          settling ??= repository.mutateAndRollup('c1', settle(100));
          const open = children.filter((item) => !item.paid);
          for (const item of open) item.edit(moved);
          target.edit(moved);
          return open;
        },
      );
      await settling;

      expect(root.id).toBe('r1');
      const [mother, settled, open] = await Promise.all(
        ['r1', 'c1', 'c2'].map(async (id) =>
          (await repository.findActiveById(id, 'u1'))?.toPersistence(),
        ),
      );
      expect([mother?.dueDate, mother?.paidAmount]).toEqual([
        '2026-07-10',
        100,
      ]);
      expect(settled?.paid).toBe(true);
      expect([open?.dueDate, open?.paid]).toEqual(['2026-07-10', false]);
    });

    it('[C7] settleLeavesAndRollup refuses every leaf when one of them was paid after the settlements were built, and changes nothing', async () => {
      const repository = makeRepository();
      await repository.saveMany(tree());
      await repository.mutateAndRollup('g2', settle(100));
      const before = persisted(await repository.loadSubtree('r1'));

      const refusal = await repository
        .settleLeavesAndRollup(OPEN_LEAVES_SETTLEMENTS)
        .catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(BusinessRuleViolationError);
      expect(refusal).toMatchObject({
        code: ErrorCode.TRANSACTION_GLOBAL_SETTLEMENT_ALREADY_PAID,
        params: { dueDates: '2026-06-10' },
      });
      expect(persisted(await repository.loadSubtree('r1'))).toEqual(before);
    });

    it('[C9] settleLeavesAndRollup refuses with TRANSACTION_NOT_FOUND when a leaf was deleted after the settlements were built, and changes nothing', async () => {
      const repository = makeRepository();
      await repository.saveMany(tree());
      await repository.softDeleteSubtreeAndRollup('g2', DELETED_AT);
      const before = persisted(await repository.loadSubtree('r1'));

      await expect(
        repository.settleLeavesAndRollup(OPEN_LEAVES_SETTLEMENTS),
      ).rejects.toMatchObject({ code: ErrorCode.TRANSACTION_NOT_FOUND });
      expect(persisted(await repository.loadSubtree('r1'))).toEqual(before);
    });
  },
);

describe('TransactionTreeRepositoryFirestore atomic run', () => {
  it('[BK3-17] a work that throws after mutateAndRollupTx inside AtomicRunner.run leaves the tree as it was', async () => {
    const repository = TransactionTreeRepositoryFirestore.create(db, 'BILLS');
    await repository.saveMany(tree());
    const failure = new Error();

    await expect(
      AtomicRunner.create(db).run(async (ctx) => {
        await repository.mutateAndRollupTx(ctx, 'l1', settle(120));
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(persisted(await repository.loadSubtree('r1'))).toEqual(
      persisted(tree()),
    );
  });
});

describe('TransactionTreeRepositoryFirestore reads of a stored status', () => {
  it('[C3] listLeaves reads the payment status of the day from the dueDate, filters by it and writes nothing back', async () => {
    const repository = TransactionTreeRepositoryFirestore.create(db, 'BILLS');
    // Written straight to the collection, so the stored TO_PAY is a snapshot of an older write.
    const storeAsToPay = (id: string, dueDate: string) =>
      db
        .collection('Transaction')
        .doc(id)
        .set({
          ...node({ id, dueDate }).toPersistence(),
          paymentStatus: PaymentStatusEnum.TO_PAY,
        });
    // The reads use the real clock: dates far from today, and the Sao Paulo day of now.
    await Promise.all([
      storeAsToPay('overdue', '2020-01-10'),
      storeAsToPay('upcoming', '2099-01-10'),
      storeAsToPay('due-today', civilDateInSaoPaulo(new Date())),
    ]);
    const byStatus = async (paymentStatus: PaymentStatusEnum) =>
      ids(await repository.listLeaves({ userId: 'u1', paymentStatus }));

    expect([
      await byStatus(PaymentStatusEnum.OVERDUE),
      await byStatus(PaymentStatusEnum.TO_PAY),
      await byStatus(PaymentStatusEnum.DUE_DAY),
    ]).toStrictEqual([['overdue'], ['upcoming'], ['due-today']]);
    expect(
      (await db.collection('Transaction').doc('overdue').get()).get(
        'paymentStatus',
      ),
    ).toBe(PaymentStatusEnum.TO_PAY);
  });
});
