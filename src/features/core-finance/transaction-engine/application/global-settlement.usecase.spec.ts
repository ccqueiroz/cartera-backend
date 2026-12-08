import { makeTransactionEngine } from '@/features/core-finance/transaction-engine/transaction-engine.factory';
import { InMemoryTransactionTreeRepository } from '@/features/core-finance/transaction-engine/infra/persistence/in-memory-transaction-tree.repository';
import { LeafSettlement } from '@/features/core-finance/transaction-engine/domain/ports/transaction-tree.repository.port';
import { Transaction } from '@/features/core-finance/transaction-engine/domain/transaction.entity';
import { TransactionTypeEnum } from '@/shared/kernel/enums/transaction-type.enum';
import { Money } from '@/shared/kernel/value-objects/money.vo';
import { AtomicContext } from '@/shared/database/atomic-runner';
import { ErrorCode } from '@/shared/kernel/errors/error-code';

const userId = 'user-1';
const changedAt = '2026-06-02T00:00:00.000Z';
const ctx = { txn: {} } as AtomicContext;

type LeafChange = (
  tree: InMemoryTransactionTreeRepository,
  leafId: string,
) => Promise<unknown>;

// A concurrent request changes the leaf after the use case read the tree and before the repository rereads it; a subclass, because be-tests forbids jest.fn on a repository method.
class ChangedBeforeSettleRepository extends InMemoryTransactionTreeRepository {
  public changeBeforeSettle: () => Promise<unknown> = async () => undefined;

  public async settleLeavesAndRollupTx(
    atomicContext: AtomicContext,
    settlements: LeafSettlement[],
    today?: Date,
  ): Promise<Transaction[]> {
    await this.changeBeforeSettle();
    return super.settleLeavesAndRollupTx(atomicContext, settlements, today);
  }
}

async function settleWithChange(change: LeafChange, paidAmount?: number) {
  const repository = new ChangedBeforeSettleRepository();
  let counter = 0;
  const engine = makeTransactionEngine({
    db: {} as never,
    repository,
    categoryGateway: { resolve: async () => null },
    paymentMethodGateway: { isActive: async () => true },
    generateId: () => `tx-${++counter}`,
    now: () => '2026-06-01T00:00:00.000Z',
  });
  const { mother, children } = await engine.createInstallmentPlan.execute({
    userId,
    personId: 'person-1',
    type: TransactionTypeEnum.BILLS,
    amount: 200,
    dueDate: '2026-06-10',
    installments: [
      { amount: 100, dueDate: '2026-06-10' },
      { amount: 100, dueDate: '2026-07-10' },
    ],
  });
  const [first, last] = children;
  repository.changeBeforeSettle = () => change(repository, last.id);
  const result = await engine.globalSettlement.executeTx(ctx, {
    nodeId: mother.id,
    userId,
    paymentDate: '2026-06-05',
    paymentMethodDescriptionEnum: 'PIX',
    paidAmount,
  });
  return { result, firstId: first.id, lastId: last.id };
}

const deleteLeaf: LeafChange = (tree, leafId) =>
  tree.softDeleteSubtreeAndRollup(leafId, changedAt);

const editLeafTo150: LeafChange = (tree, leafId) =>
  tree.mutateAndRollup(leafId, (leaf) =>
    leaf.edit({ amount: Money.create(150), updatedAt: changedAt }),
  );

describe('GlobalSettlementUseCase', () => {
  it('[CDC-15] settles in full a leaf edited before the settle by its reread amount', async () => {
    const { result, firstId, lastId } = await settleWithChange(editLeafTo150);
    expect(result.settledAmounts).toEqual([
      { leafId: firstId, paidAmount: 100 },
      { leafId: lastId, paidAmount: 150 },
    ]);
  });
});

const payLeaf: LeafChange = (tree, leafId) =>
  tree.mutateAndRollup(leafId, (leaf) =>
    leaf.settle({
      paymentDate: '2026-06-03',
      paidAmount: Money.create(100),
      paymentMethodDescriptionEnum: 'PIX',
      updatedAt: changedAt,
    }),
  );

// A plan of 3 installments of 100; the change, when it comes, hits the middle one (due 2026-07-10) between the read and the write.
async function planOfThree(change?: LeafChange) {
  const repository = new ChangedBeforeSettleRepository();
  let counter = 0;
  const engine = makeTransactionEngine({
    db: {} as never,
    repository,
    categoryGateway: { resolve: async () => null },
    paymentMethodGateway: { isActive: async () => true },
    generateId: () => `tx-${++counter}`,
    now: () => '2026-06-01T00:00:00.000Z',
  });
  const { mother, children } = await engine.createInstallmentPlan.execute({
    userId,
    personId: 'person-1',
    type: TransactionTypeEnum.BILLS,
    amount: 300,
    dueDate: '2026-06-10',
    installments: [
      { amount: 100, dueDate: '2026-06-10' },
      { amount: 100, dueDate: '2026-07-10' },
      { amount: 100, dueDate: '2026-08-10' },
    ],
  });
  const [first, middle, last] = children.map((child) => child.id);
  if (change) repository.changeBeforeSettle = () => change(repository, middle);
  const paidOfTheOthers = () =>
    Promise.all(
      [first, last].map(
        async (id) => (await repository.findActiveById(id, userId))?.paid,
      ),
    );
  return {
    engine,
    motherId: mother.id,
    ids: [first, middle, last],
    middle,
    paidOfTheOthers,
  };
}

const request = (nodeId: string) => ({
  nodeId,
  userId,
  paymentDate: '2026-06-05',
  paymentMethodDescriptionEnum: 'PIX',
});

describe('GlobalSettlementUseCase refusals', () => {
  it.each([
    ['without', undefined],
    ['with', 270],
  ])(
    '[C7] refuses the whole settle %s the paid amount when an installment is paid between the read and the write, and writes nothing',
    async (_with, paidAmount) => {
      const { engine, motherId, paidOfTheOthers } = await planOfThree(payLeaf);

      await expect(
        engine.globalSettlement.executeTx(ctx, {
          ...request(motherId),
          paidAmount,
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.TRANSACTION_GLOBAL_SETTLEMENT_ALREADY_PAID,
        params: { dueDates: '2026-07-10' },
      });
      expect(await paidOfTheOthers()).toEqual([false, false]);
    },
  );

  it('[C8] refuses the whole settle when the selection has an installment already paid, and writes nothing', async () => {
    const { engine, motherId, ids, middle, paidOfTheOthers } =
      await planOfThree();
    await engine.settle.execute({
      id: middle,
      userId,
      paymentDate: '2026-06-03',
      paidAmount: 100,
      paymentMethodDescriptionEnum: 'PIX',
    });

    await expect(
      engine.globalSettlement.execute({
        ...request(motherId),
        selection: ids,
        paidAmount: 270,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.TRANSACTION_GLOBAL_SETTLEMENT_ALREADY_PAID,
      params: { dueDates: '2026-07-10' },
    });
    expect(await paidOfTheOthers()).toEqual([false, false]);
  });

  it('[C9] refuses with TRANSACTION_NOT_FOUND when the selection has a deleted installment, and writes nothing', async () => {
    const { engine, motherId, ids, middle, paidOfTheOthers } =
      await planOfThree();
    await engine.softDelete.execute(middle, userId);

    await expect(
      engine.globalSettlement.execute({
        ...request(motherId),
        selection: ids,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.TRANSACTION_NOT_FOUND });
    expect(await paidOfTheOthers()).toEqual([false, false]);
  });

  it('[C9] refuses with TRANSACTION_NOT_FOUND when an installment is deleted between the read and the write, and writes nothing', async () => {
    const { engine, motherId, paidOfTheOthers } = await planOfThree(deleteLeaf);

    await expect(
      engine.globalSettlement.executeTx(ctx, request(motherId)),
    ).rejects.toMatchObject({ code: ErrorCode.TRANSACTION_NOT_FOUND });
    expect(await paidOfTheOthers()).toEqual([false, false]);
  });
});
