import {
  makeTransactionEngine,
  TransactionEngine,
} from '@/features/core-finance/transaction-engine/transaction-engine.factory';
import { InMemoryTransactionTreeRepository } from '@/features/core-finance/transaction-engine/infra/persistence/in-memory-transaction-tree.repository';
import { CategoryGateway } from '@/features/core-finance/transaction-engine/domain/ports/category.gateway.port';
import { PaymentMethodGateway } from '@/features/core-finance/transaction-engine/domain/ports/payment-method.gateway.port';
import { TransactionTypeEnum } from '@/shared/kernel/enums/transaction-type.enum';
import { AtomicContext, AtomicRunner } from '@/shared/database/atomic-runner';
import {
  FakeWalletGateway,
  retryingRunner,
} from '@/test/support/wallet-gateway-doubles';
import { SettleBillUseCase } from '@/features/core-finance/bills/application/settle-bill.usecase';
import { ReverseBillUseCase } from '@/features/core-finance/bills/application/reverse-bill.usecase';
import { GlobalSettleBillUseCase } from '@/features/core-finance/bills/application/global-settle-bill.usecase';
import { ListUnpaidBillsByPeriodUseCase } from '@/features/core-finance/bills/application/list-unpaid-bills-by-period.usecase';
import { CreateSingleBillUseCase } from '@/features/core-finance/bills/application/create-single-bill.usecase';
import { CreateInstallmentBillUseCase } from '@/features/core-finance/bills/application/create-installment-bill.usecase';
import { ListBillsUseCase } from '@/features/core-finance/bills/application/list-bills.usecase';
import { GetBillByIdUseCase } from '@/features/core-finance/bills/application/get-bill-by-id.usecase';
import { EditBillUseCase } from '@/features/core-finance/bills/application/edit-bill.usecase';
import { SoftDeleteBillUseCase } from '@/features/core-finance/bills/application/soft-delete-bill.usecase';
import { Transaction } from '@/features/core-finance/transaction-engine/domain/transaction.entity';
import { GlobalSettleBillSchema } from '@/features/core-finance/bills/infra/http/schemas/global-settle-bill.schema';
import { Money } from '@/shared/kernel/value-objects/money.vo';
import { ErrorCode } from '@/shared/kernel/errors/error-code';
import { runValidate } from '@/packages/clients/class-validator';

const userId = 'user-1';
/** The payment date as `occurredAt` and the movement `createdAt` as `updatedAt`. */
const DEBIT_DATES = {
  occurredAt: '2026-06-05',
  updatedAt: '2026-06-05T00:00:00.000Z',
};

const categoryGateway: CategoryGateway = { resolve: async () => null };
const paymentMethodGateway: PaymentMethodGateway = {
  isActive: async (e: string) => e === 'PIX',
};

function buildEngine(): TransactionEngine {
  let counter = 0;
  return makeTransactionEngine({
    db: {} as never,
    repository: new InMemoryTransactionTreeRepository(),
    categoryGateway,
    paymentMethodGateway,
    generateId: () => `tx-${++counter}`,
    now: () => '2026-06-01T00:00:00.000Z',
  });
}

const fakeRunner = {
  run: async <T>(work: (ctx: AtomicContext) => Promise<T>): Promise<T> =>
    work({ txn: {} } as AtomicContext),
} as AtomicRunner;

async function createBillLeaf(
  engine: TransactionEngine,
  amount: number,
): Promise<string> {
  const node = await engine.createSingle.execute({
    userId,
    personId: userId,
    type: TransactionTypeEnum.BILLS,
    amount,
    dueDate: '2026-06-10',
  });
  return node.id;
}

describe('SettleBillUseCase', () => {
  it('liquida: folha paga + wallet debitada + movimento SETTLEMENT + envelope', async () => {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', 100);
    const settle = SettleBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => 'mov-1',
      () => '2026-06-05T00:00:00.000Z',
    );
    const leafId = await createBillLeaf(engine, 30);

    const result = await settle.execute({
      id: leafId,
      userId,
      walletId: 'w1',
      paidAmount: 30,
      paymentDate: '2026-06-05',
      paymentMethodDescriptionEnum: 'PIX',
    });

    expect(result.root.paid).toBe(true);
    expect(result.wallet).toEqual({ id: 'w1', balance: 70 });
    expect(result.warnings).toEqual([]);
    expect(wallet.movements).toHaveLength(1);
    expect(wallet.movements[0]).toMatchObject({
      direction: 'DEBIT',
      refType: 'SETTLEMENT',
      refId: leafId,
      amount: 30,
    });
    expect(wallet.savedDates).toEqual(DEBIT_DATES);
  });

  it('negative balance after debit gives a BALANCE_NEGATIVE warning, without blocking', async () => {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', 10);
    const settle = SettleBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => 'mov-1',
      () => '2026-06-05T00:00:00.000Z',
    );
    const leafId = await createBillLeaf(engine, 40);

    const result = await settle.execute({
      id: leafId,
      userId,
      walletId: 'w1',
      paidAmount: 40,
      paymentDate: '2026-06-05',
      paymentMethodDescriptionEnum: 'PIX',
    });

    expect(result.wallet.balance).toBe(-30);
    expect(result.warnings).toContain('BALANCE_NEGATIVE');
    // Pure cash (overdraft null): never an overdraft-limit warning and no episode.
    expect(result.warnings).not.toContain('OVERDRAFT_LIMIT_EXCEEDED');
  });

  it('missing wallet gives WALLET_NOT_FOUND (writes nothing)', async () => {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', 100);
    const settle = SettleBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => 'mov-1',
      () => '2026-06-05T00:00:00.000Z',
    );
    const leafId = await createBillLeaf(engine, 30);

    await expect(
      settle.execute({
        id: leafId,
        userId,
        walletId: 'other',
        paidAmount: 30,
        paymentDate: '2026-06-05',
        paymentMethodDescriptionEnum: 'BOLETO',
      }),
    ).rejects.toMatchObject({ code: 'WALLET_NOT_FOUND' });
    expect(wallet.movements).toHaveLength(0);
  });
});

describe('ReverseBillUseCase', () => {
  it('estorna: credita a wallet original + movimento SETTLEMENT_REVERSAL', async () => {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', 100);
    let seq = 0;
    const settle = SettleBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => `mov-${++seq}`,
      () => '2026-06-05T00:00:00.000Z',
    );
    const reverse = ReverseBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => `mov-${++seq}`,
      () => '2026-06-06T00:00:00.000Z',
    );
    const leafId = await createBillLeaf(engine, 30);
    await settle.execute({
      id: leafId,
      userId,
      walletId: 'w1',
      paidAmount: 30,
      paymentDate: '2026-06-05',
      paymentMethodDescriptionEnum: 'PIX',
    });

    const result = await reverse.execute({ id: leafId, userId });

    expect(result.wallet.balance).toBe(100);
    const reversal = wallet.movements.find(
      (m) => m.refType === 'SETTLEMENT_REVERSAL',
    );
    expect(reversal).toMatchObject({
      direction: 'CREDIT',
      refId: leafId,
      amount: 30,
    });
    expect(wallet.savedDates).toEqual({
      updatedAt: '2026-06-06T00:00:00.000Z',
    });
    expect(result.warnings).toEqual([]);
  });

  it('no settlement movement gives SETTLEMENT_MOVEMENT_NOT_FOUND', async () => {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', 100);
    const reverse = ReverseBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => 'mov-x',
      () => '2026-06-06T00:00:00.000Z',
    );
    const leafId = await createBillLeaf(engine, 30);

    await expect(reverse.execute({ id: leafId, userId })).rejects.toMatchObject(
      {
        code: 'SETTLEMENT_MOVEMENT_NOT_FOUND',
      },
    );
  });

  it('[CDC-07] a settlement of an unpaid leaf on a missing wallet gives WALLET_NOT_FOUND and writes nothing', async () => {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', 100);
    const reverse = ReverseBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => 'mov-x',
      () => '2026-06-06T00:00:00.000Z',
    );
    const leafId = await createBillLeaf(engine, 30);
    wallet.movements.push({
      id: 'mov-1',
      userId,
      walletId: 'gone',
      direction: 'DEBIT',
      amount: 30,
      refType: 'SETTLEMENT',
      refId: leafId,
      occurredAt: '2026-06-05',
      createdAt: '2026-06-05T00:00:00.000Z',
    });

    await expect(reverse.execute({ id: leafId, userId })).rejects.toMatchObject(
      { code: 'WALLET_NOT_FOUND' },
    );
    expect(wallet.movements).toHaveLength(1);
  });

  it('[CDC-07] [JCE-08] the reversal of a bill of 500 paid from 0 reads the settlement and credits its wallet once through creditWalletTx with the run context and the reversal movement of the input owner, and answers -43.13 after the 43.13 charge with its warnings', async () => {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', 0, 5, 43.13);
    const ctx = { txn: {} } as AtomicContext;
    const runner = {
      run: async <T>(work: (c: AtomicContext) => Promise<T>): Promise<T> =>
        work(ctx),
    } as AtomicRunner;
    const leafId = await createBillLeaf(engine, 500);
    await SettleBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => 'mov-1',
      () => '2026-06-05T00:00:00.000Z',
    ).execute({
      id: leafId,
      userId,
      walletId: 'w1',
      paidAmount: 500,
      paymentDate: '2026-06-05',
      paymentMethodDescriptionEnum: 'PIX',
    });
    const find = jest.spyOn(wallet, 'findLatestSettlementTx');
    const load = jest.spyOn(wallet, 'loadWalletTx');
    const save = jest.spyOn(wallet, 'saveWalletTx');
    const credit = jest.spyOn(wallet, 'creditWalletTx');
    const reverse = ReverseBillUseCase.create(
      engine,
      wallet,
      runner,
      () => 'mov-2',
      () => '2026-06-06T00:00:00.000Z',
    );

    const result = await reverse.execute({ id: leafId, userId });

    expect(find).toHaveBeenCalledWith(ctx, leafId, userId);
    expect(find.mock.calls[0][0]).toBe(ctx);
    expect(load).toHaveBeenCalledWith(ctx, 'w1', userId);
    expect(load.mock.calls[0][0]).toBe(ctx);
    expect(credit).toHaveBeenCalledTimes(1);
    expect(credit.mock.calls[0][0]).toBe(ctx);
    // 2026-06-06T00:00Z is still 2026-06-05 in Sao Paulo.
    expect(credit.mock.calls[0][2]).toStrictEqual([
      {
        id: 'mov-2',
        userId,
        walletId: 'w1',
        direction: 'CREDIT',
        amount: 500,
        refType: 'SETTLEMENT_REVERSAL',
        refId: leafId,
        occurredAt: '2026-06-05',
        createdAt: '2026-06-06T00:00:00.000Z',
      },
    ]);
    expect(save.mock.calls[0][0]).toBe(ctx);
    expect(result.wallet).toEqual({ id: 'w1', balance: -43.13 });
    expect(result.warnings).toEqual([
      'BALANCE_NEGATIVE',
      'OVERDRAFT_LIMIT_EXCEEDED',
    ]);
  });
});

describe('GlobalSettleBillUseCase', () => {
  it('one debit for the total plus one movement per settled leaf', async () => {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', 100);
    let seq = 0;
    const global = GlobalSettleBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => `mov-${++seq}`,
      () => '2026-06-05T00:00:00.000Z',
    );
    const plan = await engine.createInstallmentPlan.execute({
      userId,
      personId: userId,
      type: TransactionTypeEnum.BILLS,
      amount: 50,
      dueDate: '2026-06-10',
      installments: [
        { amount: 20, dueDate: '2026-06-10' },
        { amount: 30, dueDate: '2026-07-10' },
      ],
    });

    const result = await global.execute({
      nodeId: plan.mother.id,
      userId,
      walletId: 'w1',
      paymentDate: '2026-06-05',
      paymentMethodDescriptionEnum: 'PIX',
    });

    expect(wallet.movements).toHaveLength(2);
    expect(wallet.movements.every((m) => m.refType === 'SETTLEMENT')).toBe(
      true,
    );
    expect(result.wallet.balance).toBe(50);
    expect(wallet.savedDates).toEqual(DEBIT_DATES);
  });

  it('[CDC-07] a plan already settled writes nothing and answers with the wallet it read and its warnings', async () => {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', -10);
    const global = GlobalSettleBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => 'mov-1',
      () => '2026-06-05T00:00:00.000Z',
    );
    const plan = await engine.createInstallmentPlan.execute({
      userId,
      personId: userId,
      type: TransactionTypeEnum.BILLS,
      amount: 50,
      dueDate: '2026-06-10',
      installments: [
        { amount: 20, dueDate: '2026-06-10' },
        { amount: 30, dueDate: '2026-07-10' },
      ],
    });
    const input = {
      nodeId: plan.mother.id,
      userId,
      walletId: 'w1',
      paymentDate: '2026-06-05',
      paymentMethodDescriptionEnum: 'PIX',
    };
    await engine.globalSettlement.execute(input);

    const result = await global.execute(input);

    expect(wallet.movements).toHaveLength(0);
    expect(wallet.savedDates).toEqual({});
    expect(result.wallet).toEqual({ id: 'w1', balance: -10 });
    expect(result.warnings).toEqual(['BALANCE_NEGATIVE']);
  });

  it('[CDC-07] a missing node on a missing wallet gives WALLET_NOT_FOUND and writes nothing', async () => {
    const wallet = new FakeWalletGateway('w1', 100);
    const global = GlobalSettleBillUseCase.create(
      buildEngine(),
      wallet,
      fakeRunner,
      () => 'mov-1',
      () => '2026-06-05T00:00:00.000Z',
    );

    await expect(
      global.execute({
        nodeId: 'missing',
        userId,
        walletId: 'other',
        paymentDate: '2026-06-05',
        paymentMethodDescriptionEnum: 'PIX',
      }),
    ).rejects.toMatchObject({ code: 'WALLET_NOT_FOUND' });
    expect(wallet.movements).toHaveLength(0);
  });

  it('[CDC-07] loads and saves the wallet with the run context and the input owner', async () => {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', 100);
    const ctx = { txn: {} } as AtomicContext;
    const runner = {
      run: async <T>(work: (c: AtomicContext) => Promise<T>): Promise<T> =>
        work(ctx),
    } as AtomicRunner;
    const load = jest.spyOn(wallet, 'loadWalletTx');
    const save = jest.spyOn(wallet, 'saveWalletTx');
    const global = GlobalSettleBillUseCase.create(
      engine,
      wallet,
      runner,
      () => 'mov-1',
      () => '2026-06-05T00:00:00.000Z',
    );
    const plan = await engine.createInstallmentPlan.execute({
      userId,
      personId: userId,
      type: TransactionTypeEnum.BILLS,
      amount: 50,
      dueDate: '2026-06-10',
      installments: [{ amount: 50, dueDate: '2026-06-10' }],
    });

    await global.execute({
      nodeId: plan.mother.id,
      userId,
      walletId: 'w1',
      paymentDate: '2026-06-05',
      paymentMethodDescriptionEnum: 'PIX',
    });

    expect(load).toHaveBeenCalledWith(ctx, 'w1', userId);
    expect(load.mock.calls[0][0]).toBe(ctx);
    expect(save.mock.calls[0][0]).toBe(ctx);
  });
});

describe('ListUnpaidBillsByPeriodUseCase', () => {
  it('fixa scope/type/originNotIn e o range de dueDate', async () => {
    const engine = buildEngine();
    const calls: unknown[] = [];
    (engine.list as unknown as { execute: unknown }).execute = async (
      input: unknown,
    ) => {
      calls.push(input);
      return { content: [], page: 0, size: 20, totalElements: 0 };
    };
    const uc = ListUnpaidBillsByPeriodUseCase.create(engine);

    await uc.execute({
      userId,
      startDate: '2026-06-01',
      endDate: '2026-06-30',
    });

    expect(calls[0]).toMatchObject({
      scope: 'to_pay',
      type: 'BILLS',
      originNotIn: ['CARD_INVOICE'],
      dueDateFrom: '2026-06-01',
      dueDateTo: '2026-06-30',
      userId,
    });
  });

  it('end_date < start_date gives ValidationError', async () => {
    const engine = buildEngine();
    const uc = ListUnpaidBillsByPeriodUseCase.create(engine);

    await expect(
      uc.execute({ userId, startDate: '2026-06-30', endDate: '2026-06-01' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('passes the list params to the engine', async () => {
    const engine = buildEngine();
    const calls: unknown[] = [];
    (engine.list as unknown as { execute: unknown }).execute = async (
      input: unknown,
    ) => calls.push(input);
    const params = { sort: { field: 'paymentStatus', value: 'OVERDUE' } };
    await ListUnpaidBillsByPeriodUseCase.create(engine).execute({
      userId,
      startDate: '2026-06-01',
      endDate: '2026-06-30',
      params,
    });
    expect(calls[0]).toMatchObject({ params });
  });
});

describe('CreateSingleBillUseCase', () => {
  function build(
    engine = buildEngine(),
    wallet = new FakeWalletGateway('w1', 100),
  ) {
    const uc = CreateSingleBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => 'mov-1',
      () => '2026-06-05T00:00:00.000Z',
    );
    return { uc, wallet };
  }

  it('not yet due creates only the root (BILLS, no wallet)', async () => {
    const { uc } = build();
    const result = await uc.execute({
      userId,
      amount: 80,
      dueDate: '2026-06-10',
    });
    expect(result.root.type).toBe('BILLS');
    expect(result.root.paid).toBe(false);
    expect(result.wallet).toBeUndefined();
  });

  it('born paid creates and settles atomically (wallet + warnings)', async () => {
    const { uc, wallet } = build();
    const result = await uc.execute({
      userId,
      amount: 30,
      dueDate: '2026-06-10',
      paymentMethodDescriptionEnum: 'PIX',
      paidAt: '2026-06-05',
      walletId: 'w1',
    });
    expect(result.root.paid).toBe(true);
    expect(result.wallet).toEqual({ id: 'w1', balance: 70 });
    expect(wallet.movements).toHaveLength(1);
    expect(wallet.savedDates).toEqual(DEBIT_DATES);
    expect(result.warnings).toEqual([]);
  });

  it('[CDC-08] a retried run that drops the first attempt writes reads the wallet again: a born-paid bill of 300 on a wallet of 1000 leaves 700 and one movement', async () => {
    const wallet = new FakeWalletGateway('w1', 1000);
    const uc = CreateSingleBillUseCase.create(
      buildEngine(),
      wallet,
      retryingRunner(wallet),
      () => 'mov-1',
      () => '2026-06-05T00:00:00.000Z',
    );

    await uc.execute({
      userId,
      amount: 300,
      dueDate: '2026-06-10',
      paymentMethodDescriptionEnum: 'PIX',
      paidAt: '2026-06-05',
      walletId: 'w1',
    });

    expect(wallet.balance).toBe(700);
    expect(wallet.movements).toHaveLength(1);
  });

  it('[CDC-07] a born-paid bill with an unknown payment method on a missing wallet gives WALLET_NOT_FOUND and writes nothing', async () => {
    const { uc, wallet } = build();
    await expect(
      uc.execute({
        userId,
        amount: 30,
        dueDate: '2026-06-10',
        paymentMethodDescriptionEnum: 'BOLETO',
        paidAt: '2026-06-05',
        walletId: 'other',
      }),
    ).rejects.toMatchObject({ code: 'WALLET_NOT_FOUND' });
    expect(wallet.movements).toHaveLength(0);
  });

  it('[CDC-07] a born-paid bill loads and saves the wallet with the run context and the input owner, and answers with its balance and warnings', async () => {
    const wallet = new FakeWalletGateway('w1', 10, 5);
    const ctx = { txn: {} } as AtomicContext;
    const runner = {
      run: async <T>(work: (c: AtomicContext) => Promise<T>): Promise<T> =>
        work(ctx),
    } as AtomicRunner;
    const load = jest.spyOn(wallet, 'loadWalletTx');
    const save = jest.spyOn(wallet, 'saveWalletTx');
    const uc = CreateSingleBillUseCase.create(
      buildEngine(),
      wallet,
      runner,
      () => 'mov-1',
      () => '2026-06-05T00:00:00.000Z',
    );

    const result = await uc.execute({
      userId,
      amount: 30,
      dueDate: '2026-06-10',
      paymentMethodDescriptionEnum: 'PIX',
      paidAt: '2026-06-05',
      walletId: 'w1',
    });

    expect(load).toHaveBeenCalledWith(ctx, 'w1', userId);
    expect(load.mock.calls[0][0]).toBe(ctx);
    expect(save.mock.calls[0][0]).toBe(ctx);
    expect(result.wallet).toEqual({ id: 'w1', balance: -20 });
    expect(result.warnings).toEqual([
      'BALANCE_NEGATIVE',
      'OVERDRAFT_LIMIT_EXCEEDED',
    ]);
  });

  it('born paid without walletId gives ValidationError', async () => {
    const { uc } = build();
    await expect(
      uc.execute({
        userId,
        amount: 30,
        dueDate: '2026-06-10',
        paidAt: '2026-06-05',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('CREDIT_CARD without cardId gives ValidationError (edge B6)', async () => {
    const { uc } = build();
    await expect(
      uc.execute({
        userId,
        amount: 30,
        dueDate: '2026-06-10',
        paymentMethodDescriptionEnum: 'CREDIT_CARD',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('CreateInstallmentBillUseCase', () => {
  function build(
    engine = buildEngine(),
    wallet = new FakeWalletGateway('w1', 100),
  ) {
    return {
      uc: CreateInstallmentBillUseCase.create(
        engine,
        wallet,
        fakeRunner,
        () => 'mov-e',
        () => '2026-06-05T00:00:00.000Z',
      ),
      wallet,
    };
  }

  it('without down payment creates only the root (parent equals the sum of installments)', async () => {
    const { uc, wallet } = build();
    const result = await uc.execute({
      userId,
      amount: 50,
      dueDate: '2026-06-10',
      installments: [
        { amount: 20, dueDate: '2026-06-10' },
        { amount: 30, dueDate: '2026-07-10' },
      ],
    });
    expect(result.root.currentAmount).toBe(50);
    expect(wallet.movements).toHaveLength(0);
  });

  it('down payment without walletId gives ValidationError', async () => {
    const { uc } = build();
    await expect(
      uc.execute({
        userId,
        amount: 50,
        dueDate: '2026-06-10',
        installments: [{ amount: 50, dueDate: '2026-06-10' }],
        entry: {
          amount: 10,
          paymentDate: '2026-06-05',
          paymentMethodDescriptionEnum: 'PIX',
          walletId: '',
        },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('paid down payment records its cash (debit + movement)', async () => {
    const { uc, wallet } = build();
    const result = await uc.execute({
      userId,
      amount: 50,
      dueDate: '2026-06-10',
      installments: [{ amount: 40, dueDate: '2026-07-10' }],
      entry: {
        amount: 10,
        paymentDate: '2026-06-05',
        paymentMethodDescriptionEnum: 'PIX',
        walletId: 'w1',
      },
    });
    expect(result.wallet).toEqual({ id: 'w1', balance: 90 });
    expect(wallet.movements).toHaveLength(1);
    expect(wallet.movements[0]).toMatchObject({
      direction: 'DEBIT',
      refType: 'SETTLEMENT',
      amount: 10,
    });
    expect(wallet.savedDates).toEqual(DEBIT_DATES);
    expect(result.warnings).toEqual([]);
  });

  it('[CDC-07] a paid down payment with an unknown payment method on a missing wallet gives WALLET_NOT_FOUND and writes nothing', async () => {
    const { uc, wallet } = build();
    await expect(
      uc.execute({
        userId,
        amount: 50,
        dueDate: '2026-06-10',
        installments: [{ amount: 40, dueDate: '2026-07-10' }],
        entry: {
          amount: 10,
          paymentDate: '2026-06-05',
          paymentMethodDescriptionEnum: 'BOLETO',
          walletId: 'other',
        },
      }),
    ).rejects.toMatchObject({ code: 'WALLET_NOT_FOUND' });
    expect(wallet.movements).toHaveLength(0);
  });

  it('[CDC-07] a paid down payment loads and saves the wallet with the run context and the input owner, and answers with its balance and warnings', async () => {
    const wallet = new FakeWalletGateway('w1', 0, 5);
    const ctx = { txn: {} } as AtomicContext;
    const runner = {
      run: async <T>(work: (c: AtomicContext) => Promise<T>): Promise<T> =>
        work(ctx),
    } as AtomicRunner;
    const load = jest.spyOn(wallet, 'loadWalletTx');
    const save = jest.spyOn(wallet, 'saveWalletTx');
    const uc = CreateInstallmentBillUseCase.create(
      buildEngine(),
      wallet,
      runner,
      () => 'mov-e',
      () => '2026-06-05T00:00:00.000Z',
    );

    const result = await uc.execute({
      userId,
      amount: 50,
      dueDate: '2026-06-10',
      installments: [{ amount: 40, dueDate: '2026-07-10' }],
      entry: {
        amount: 10,
        paymentDate: '2026-06-05',
        paymentMethodDescriptionEnum: 'PIX',
        walletId: 'w1',
      },
    });

    expect(load).toHaveBeenCalledWith(ctx, 'w1', userId);
    expect(load.mock.calls[0][0]).toBe(ctx);
    expect(save.mock.calls[0][0]).toBe(ctx);
    expect(result.wallet).toEqual({ id: 'w1', balance: -10 });
    expect(result.warnings).toEqual([
      'BALANCE_NEGATIVE',
      'OVERDRAFT_LIMIT_EXCEEDED',
    ]);
  });
});

describe('thin read/mutation use-cases', () => {
  it('ListBills fixes the BILLS type and passes scope and period through', async () => {
    const engine = buildEngine();
    const calls: unknown[] = [];
    (engine.list as unknown as { execute: unknown }).execute = async (
      input: unknown,
    ) => {
      calls.push(input);
      return { content: [], page: 0, size: 20, totalElements: 0 };
    };
    await ListBillsUseCase.create(engine).execute({
      userId,
      scope: 'to_pay',
      month: 6,
      year: 2026,
    });
    expect(calls[0]).toMatchObject({
      type: 'BILLS',
      scope: 'to_pay',
      month: 6,
    });
  });

  it('ListBills passes the list params to the engine', async () => {
    const engine = buildEngine();
    const calls: unknown[] = [];
    (engine.list as unknown as { execute: unknown }).execute = async (
      input: unknown,
    ) => calls.push(input);
    const params = { sort: { field: 'paymentStatus', value: 'OVERDUE' } };
    await ListBillsUseCase.create(engine).execute({
      userId,
      scope: 'to_pay',
      params,
    });
    expect(calls[0]).toMatchObject({ params });
  });

  it('GetBillById delega ao motor', async () => {
    const engine = buildEngine();
    const leafId = await createBillLeaf(engine, 10);
    const detail = await GetBillByIdUseCase.create(engine).execute(
      leafId,
      userId,
    );
    expect(detail.node.id).toBe(leafId);
  });

  it('EditBill delega e devolve output', async () => {
    const engine = buildEngine();
    const leafId = await createBillLeaf(engine, 10);
    const out = await EditBillUseCase.create(engine).execute({
      id: leafId,
      userId,
      amount: 25,
    });
    expect(out.amount).toBe(25);
  });

  it('SoftDeleteBill delegates to the engine (resolves to undefined)', async () => {
    const engine = buildEngine();
    const leafId = await createBillLeaf(engine, 10);
    await expect(
      SoftDeleteBillUseCase.create(engine).execute(leafId, userId),
    ).resolves.toBeUndefined();
  });
});

describe('bill entries by id with the id of a receivable', () => {
  const ON_ROUTE = '2026-06-05T00:00:00.000Z';

  function receivable(id: string, paid: boolean): Transaction {
    return Transaction.create({
      id,
      parentId: null,
      rootId: id,
      userId,
      personId: userId,
      type: TransactionTypeEnum.RECEIVABLES,
      amount: Money.create(30),
      dueDate: '2026-06-10',
      createdAt: '2026-06-01T00:00:00.000Z',
      ...(paid
        ? {
            paymentDate: '2026-06-05',
            paidAmount: Money.create(30),
            paymentMethodDescriptionEnum: 'PIX',
          }
        : {}),
    });
  }

  async function billRouteWithReceivables() {
    const repository = new InMemoryTransactionTreeRepository(
      TransactionTypeEnum.BILLS,
    );
    const engine = makeTransactionEngine({
      db: {} as never,
      repository,
      type: TransactionTypeEnum.BILLS,
      categoryGateway,
      paymentMethodGateway,
      now: () => '2026-06-01T00:00:00.000Z',
    });
    await repository.saveMany([
      receivable('open', false),
      receivable('received', true),
    ]);
    const wallet = new FakeWalletGateway('w1', 100);
    wallet.movements.push({
      id: 'mov-1',
      userId,
      walletId: 'w1',
      direction: 'CREDIT',
      amount: 30,
      refType: 'SETTLEMENT',
      refId: 'received',
      occurredAt: '2026-06-05',
      createdAt: ON_ROUTE,
    });
    const leaves = async () =>
      structuredClone(
        (await repository.listLeaves({ userId })).map((leaf) =>
          leaf.toPersistence(),
        ),
      );
    return { engine, wallet, leaves };
  }

  type Entry = (
    engine: TransactionEngine,
    wallet: FakeWalletGateway,
  ) => Promise<unknown>;

  const entries: [string, Entry][] = [
    [
      'get',
      (engine) => GetBillByIdUseCase.create(engine).execute('open', userId),
    ],
    [
      'edit',
      (engine) =>
        EditBillUseCase.create(engine).execute({
          id: 'open',
          userId,
          amount: 45,
        }),
    ],
    [
      'settle',
      (engine, wallet) =>
        SettleBillUseCase.create(
          engine,
          wallet,
          fakeRunner,
          () => 'mov-2',
          () => ON_ROUTE,
        ).execute({
          id: 'open',
          userId,
          walletId: 'w1',
          paidAmount: 30,
          paymentDate: '2026-06-05',
          paymentMethodDescriptionEnum: 'PIX',
        }),
    ],
    [
      'global settlement',
      (engine, wallet) =>
        GlobalSettleBillUseCase.create(
          engine,
          wallet,
          fakeRunner,
          () => 'mov-2',
          () => ON_ROUTE,
        ).execute({
          nodeId: 'open',
          userId,
          walletId: 'w1',
          paymentDate: '2026-06-05',
          paymentMethodDescriptionEnum: 'PIX',
        }),
    ],
    [
      'reverse',
      (engine, wallet) =>
        ReverseBillUseCase.create(
          engine,
          wallet,
          fakeRunner,
          () => 'mov-2',
          () => ON_ROUTE,
        ).execute({ id: 'received', userId }),
    ],
    [
      'reverse of an unpaid id',
      (engine, wallet) =>
        ReverseBillUseCase.create(
          engine,
          wallet,
          fakeRunner,
          () => 'mov-2',
          () => ON_ROUTE,
        ).execute({ id: 'open', userId }),
    ],
    [
      'delete',
      (engine) => SoftDeleteBillUseCase.create(engine).execute('open', userId),
    ],
  ];

  it.each(entries)(
    '[C1] %s gives TRANSACTION_NOT_FOUND and changes neither the receivable nor the wallet',
    async (_entry, run) => {
      const { engine, wallet, leaves } = await billRouteWithReceivables();
      const before = await leaves();

      await expect(run(engine, wallet)).rejects.toMatchObject({
        code: ErrorCode.TRANSACTION_NOT_FOUND,
      });
      expect(await leaves()).toEqual(before);
      expect(wallet.balance).toBe(100);
      expect(wallet.movements).toHaveLength(1);
    },
  );
});

describe('ReverseBillUseCase of the entry and after paying again', () => {
  it('[C2] reversing the paid entry of a plan credits the wallet of its settlement and leaves the plan with no paid installment', async () => {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', 100);
    let seq = 0;
    await CreateInstallmentBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => `mov-${++seq}`,
      () => '2026-06-05T00:00:00.000Z',
    ).execute({
      userId,
      amount: 50,
      dueDate: '2026-06-10',
      installments: [{ amount: 40, dueDate: '2026-07-10' }],
      entry: {
        amount: 10,
        paymentDate: '2026-06-05',
        paymentMethodDescriptionEnum: 'PIX',
        walletId: 'w1',
      },
    });
    const entryId = wallet.movements[0].refId;
    const reverse = ReverseBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => `mov-${++seq}`,
      () => '2026-06-06T00:00:00.000Z',
    );

    await expect(
      reverse.execute({ id: entryId, userId }),
    ).resolves.toMatchObject({
      root: { paidInstallmentsCount: 0 },
      wallet: { id: 'w1', balance: 100 },
    });
  });

  it('[C3] a bill reversed and paid again is reversed again: the second reversal credits the latest payment and the wallet returns to its balance before it', async () => {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', 1000);
    let seq = 0;
    const settle = SettleBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => `mov-${++seq}`,
      () => '2026-06-05T00:00:00.000Z',
    );
    const reverse = ReverseBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => `mov-${++seq}`,
      () => '2026-06-06T00:00:00.000Z',
    );
    const leafId = await createBillLeaf(engine, 150);
    const pay = (paidAmount: number) =>
      settle.execute({
        id: leafId,
        userId,
        walletId: 'w1',
        paidAmount,
        paymentDate: '2026-06-05',
        paymentMethodDescriptionEnum: 'PIX',
      });
    await pay(150);
    await reverse.execute({ id: leafId, userId });
    await pay(155);

    await expect(
      reverse.execute({ id: leafId, userId }),
    ).resolves.toMatchObject({ wallet: { id: 'w1', balance: 1000 } });
    expect(wallet.movements[wallet.movements.length - 1]).toMatchObject({
      direction: 'CREDIT',
      refType: 'SETTLEMENT_REVERSAL',
      refId: leafId,
      amount: 155,
    });
  });
});

describe('GlobalSettleBillSchema', () => {
  it('[C10] takes paidAmount and refuses valorPago as an unknown field', async () => {
    const body = {
      walletId: 'w1',
      paymentDate: '2026-06-05',
      paymentMethodDescriptionEnum: 'PIX',
    };
    const rejectUnknown = { whitelist: true, forbidNonWhitelisted: true };

    const refused = await runValidate(
      GlobalSettleBillSchema,
      { ...body, valorPago: 270 },
      rejectUnknown,
    );
    const accepted = await runValidate(
      GlobalSettleBillSchema,
      { ...body, paidAmount: 270 },
      rejectUnknown,
    );

    expect(refused.map((error) => error.property)).toEqual(['valorPago']);
    expect(accepted).toEqual([]);
  });
});

describe('GlobalSettleBillUseCase on a retried run', () => {
  type Change = (
    engine: TransactionEngine,
    installmentId: string,
  ) => Promise<unknown>;

  // A plan of 3 installments of 100; another request changes the middle one (due 2026-07-10) between the first attempt and the retry.
  async function settleRetriedAfter(change: Change) {
    const repository = new InMemoryTransactionTreeRepository();
    let counter = 0;
    const engine = makeTransactionEngine({
      db: {} as never,
      repository,
      categoryGateway,
      paymentMethodGateway,
      generateId: () => `tx-${++counter}`,
      now: () => '2026-06-01T00:00:00.000Z',
    });
    const { mother, children } = await engine.createInstallmentPlan.execute({
      userId,
      personId: userId,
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
    const wallet = new FakeWalletGateway('w1', 1000);
    const retrying = retryingRunner(wallet);
    // The in-memory repository writes at once, so the retry puts back the tree of the run start, as Firestore drops the writes of the attempt it retries.
    const runner = {
      run: async <T>(work: (ctx: AtomicContext) => Promise<T>): Promise<T> => {
        const atStart = (await repository.loadSubtree(mother.id)).map((node) =>
          structuredClone(node.toPersistence()),
        );
        let attempt = 0;
        return retrying.run(async (ctx) => {
          attempt += 1;
          if (attempt === 2) {
            await repository.saveMany(
              atStart.map((data) => Transaction.with(data)),
            );
            await change(engine, middle);
          }
          return work(ctx);
        });
      },
    } as AtomicRunner;
    const settle = () =>
      GlobalSettleBillUseCase.create(
        engine,
        wallet,
        runner,
        () => 'mov-1',
        () => '2026-06-05T00:00:00.000Z',
      ).execute({
        nodeId: mother.id,
        userId,
        walletId: 'w1',
        paymentDate: '2026-06-05',
        paymentMethodDescriptionEnum: 'PIX',
        paidAmount: 270,
      });
    const paidOfTheOthers = () =>
      Promise.all(
        [first, last].map(
          async (id) => (await repository.findActiveById(id, userId))?.paid,
        ),
      );
    return { settle, wallet, paidOfTheOthers };
  }

  it('[C7] refuses with the due date of the installment another request paid before the retry, and writes nothing', async () => {
    const { settle, wallet, paidOfTheOthers } = await settleRetriedAfter(
      (engine, id) =>
        engine.settle.execute({
          id,
          userId,
          paymentDate: '2026-06-03',
          paidAmount: 100,
          paymentMethodDescriptionEnum: 'PIX',
        }),
    );

    await expect(settle()).rejects.toMatchObject({
      code: ErrorCode.TRANSACTION_GLOBAL_SETTLEMENT_ALREADY_PAID,
      params: { dueDates: '2026-07-10' },
    });
    expect(wallet.balance).toBe(1000);
    expect(wallet.movements).toHaveLength(0);
    expect(await paidOfTheOthers()).toEqual([false, false]);
  });

  it('[C9] refuses with TRANSACTION_NOT_FOUND when another request deleted an installment before the retry, and writes nothing', async () => {
    const { settle, wallet, paidOfTheOthers } = await settleRetriedAfter(
      (engine, id) => engine.softDelete.execute(id, userId),
    );

    await expect(settle()).rejects.toMatchObject({
      code: ErrorCode.TRANSACTION_NOT_FOUND,
    });
    expect(wallet.balance).toBe(1000);
    expect(wallet.movements).toHaveLength(0);
    expect(await paidOfTheOthers()).toEqual([false, false]);
  });
});

describe('ReverseBillUseCase on the Sao Paulo civil day', () => {
  async function reversalAt(now: string) {
    const engine = buildEngine();
    const wallet = new FakeWalletGateway('w1', 100);
    let seq = 0;
    const leafId = await createBillLeaf(engine, 30);
    await SettleBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => `mov-${++seq}`,
      () => '2026-10-30T12:00:00.000Z',
    ).execute({
      id: leafId,
      userId,
      walletId: 'w1',
      paidAmount: 30,
      paymentDate: '2026-10-30',
      paymentMethodDescriptionEnum: 'PIX',
    });
    await ReverseBillUseCase.create(
      engine,
      wallet,
      fakeRunner,
      () => `mov-${++seq}`,
      () => now,
    ).execute({ id: leafId, userId });
    const reversal = wallet.movements.find(
      (m) => m.refType === 'SETTLEMENT_REVERSAL',
    );
    return [reversal?.occurredAt, reversal?.createdAt];
  }

  it('[C4] dates the reversal movement on the Sao Paulo day of now and keeps its createdAt as the UTC instant', async () => {
    expect([
      await reversalAt('2026-11-01T01:00:00.000Z'),
      await reversalAt('2026-11-01T03:00:00.000Z'),
    ]).toStrictEqual([
      ['2026-10-31', '2026-11-01T01:00:00.000Z'],
      ['2026-11-01', '2026-11-01T03:00:00.000Z'],
    ]);
  });
});
