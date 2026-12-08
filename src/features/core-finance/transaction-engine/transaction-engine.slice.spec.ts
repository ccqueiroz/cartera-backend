import {
  makeTransactionEngine,
  TransactionEngine,
} from '@/features/core-finance/transaction-engine/transaction-engine.factory';
import { InMemoryTransactionTreeRepository } from '@/features/core-finance/transaction-engine/infra/persistence/in-memory-transaction-tree.repository';
import { Transaction } from '@/features/core-finance/transaction-engine/domain/transaction.entity';
import { Money } from '@/shared/kernel/value-objects/money.vo';
import { CategoryGateway } from '@/features/core-finance/transaction-engine/domain/ports/category.gateway.port';
import { PaymentMethodGateway } from '@/features/core-finance/transaction-engine/domain/ports/payment-method.gateway.port';
import { TransactionTypeEnum } from '@/shared/kernel/enums/transaction-type.enum';
import { TransactionOriginEnum } from '@/shared/kernel/enums/transaction-origin.enum';
import { PaymentStatusEnum } from '@/shared/kernel/enums/payment-status.enum';
import { TransactionNotFoundError } from '@/features/core-finance/transaction-engine/domain/errors/transaction-not-found.error';
import { BusinessRuleViolationError } from '@/shared/kernel/errors/domain.error';

const userId = 'user-1';
const personId = 'person-1';

const categoryGateway: CategoryGateway = {
  resolve: async (descriptionEnum: string) =>
    descriptionEnum === 'RENT' ? { descriptionEnum, group: 'HOUSING' } : null,
};

const paymentMethodGateway: PaymentMethodGateway = {
  isActive: async (descriptionEnum: string) => descriptionEnum === 'PIX',
};

function makeEngine(
  repository = new InMemoryTransactionTreeRepository(),
): TransactionEngine {
  let counter = 0;
  return makeTransactionEngine({
    db: {} as any,
    repository,
    categoryGateway,
    paymentMethodGateway,
    generateId: () => `id-${++counter}`,
    now: () => '2026-01-01T00:00:00.000Z',
  });
}

describe('transaction-engine e2e (via factory + in-memory repo)', () => {
  describe('UC-01 create single', () => {
    it('born paid with paymentDate+paidAmount+paymentMethod', async () => {
      const engine = makeEngine();
      const node = await engine.createSingle.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 100,
        dueDate: '2026-03-10',
        paymentDate: '2026-03-09',
        paidAmount: 100,
        paymentMethodDescriptionEnum: 'PIX',
      });
      expect(node.paid).toBe(true);
      expect(node.toOutput().refMonthPaymentDate).toBe(3);
    });

    it('born unpaid without the payment fields', async () => {
      const engine = makeEngine();
      const node = await engine.createSingle.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 100,
        dueDate: '2026-03-10',
      });
      expect(node.paid).toBe(false);
    });

    it('inactive payment method is rejected', async () => {
      const engine = makeEngine();
      await expect(
        engine.createSingle.execute({
          userId,
          personId,
          type: TransactionTypeEnum.BILLS,
          amount: 100,
          dueDate: '2026-03-10',
          paymentDate: '2026-03-09',
          paidAmount: 100,
          paymentMethodDescriptionEnum: 'BOLETO',
        }),
      ).rejects.toThrow();
    });
  });

  describe('UC-02 criar parcelada', () => {
    it('parent IN_PROGRESS, paid down payment, paidInstallmentsCount=1, correct totalInterest', async () => {
      const engine = makeEngine();
      const { mother } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 1000,
        dueDate: '2026-03-10',
        entry: {
          amount: 100,
          paymentDate: '2026-03-10',
          paymentMethodDescriptionEnum: 'PIX',
        },
        installments: [
          { amount: 400, dueDate: '2026-04-10' },
          { amount: 400, dueDate: '2026-05-10' },
          { amount: 400, dueDate: '2026-06-10' },
        ],
      });
      const view = mother.toOutput();
      expect(view.paymentStatus).toBe(PaymentStatusEnum.IN_PROGRESS);
      expect(view.paidInstallmentsCount).toBe(1);
      expect(view.totalInterest).toBe(300);
      expect(view.currentAmount).toBe(1300);
    });

    it('installment tree starts with rootHasInstallments on the root and the leaves', async () => {
      const engine = makeEngine();
      const { mother, children } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 600,
        dueDate: '2026-03-10',
        isFixedCost: false,
        installments: [
          { amount: 300, dueDate: '2026-04-10' },
          { amount: 300, dueDate: '2026-05-10' },
        ],
      });
      expect(mother.toOutput().rootHasInstallments).toBe(true);
      expect(
        children.every((child) => child.toOutput().rootHasInstallments),
      ).toBe(true);
      expect(
        children.every((child) => child.toOutput().isFixedCost === false),
      ).toBe(true);
    });

    it('contracted discount (sum of children < parent) gives negative totalInterest (D29)', async () => {
      const engine = makeEngine();
      const { mother } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 1000,
        dueDate: '2026-03-10',
        entry: {
          amount: 500,
          paymentDate: '2026-03-10',
          paymentMethodDescriptionEnum: 'PIX',
        },
        installments: [
          { amount: 200, dueDate: '2026-04-10' },
          { amount: 200, dueDate: '2026-05-10' },
        ],
      });
      expect(mother.toOutput().totalInterest).toBe(-100);
    });

    it('installments < 1 and down payment >= total give errors', async () => {
      const engine = makeEngine();
      await expect(
        engine.createInstallmentPlan.execute({
          userId,
          personId,
          type: TransactionTypeEnum.BILLS,
          amount: 1000,
          dueDate: '2026-03-10',
          installments: [],
        }),
      ).rejects.toThrow();

      await expect(
        engine.createInstallmentPlan.execute({
          userId,
          personId,
          type: TransactionTypeEnum.BILLS,
          amount: 1000,
          dueDate: '2026-03-10',
          entry: {
            amount: 1000,
            paymentDate: '2026-03-10',
            paymentMethodDescriptionEnum: 'PIX',
          },
          installments: [{ amount: 400, dueDate: '2026-04-10' }],
        }),
      ).rejects.toThrow();
    });
  });

  describe('UC-03 listar', () => {
    it('payment filter sees only real leaves: parent never enters (D6)', async () => {
      const engine = makeEngine();
      const { mother } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 900,
        dueDate: '2026-03-10',
        installments: [
          { amount: 300, dueDate: '2026-04-10' },
          { amount: 300, dueDate: '2026-05-10' },
          { amount: 300, dueDate: '2026-06-10' },
        ],
      });

      const aPagar = await engine.list.execute({
        userId,
        scope: 'to_pay',
        rootId: mother.id,
      });
      expect(aPagar.content.every((node) => node.hasChildren === false)).toBe(
        true,
      );
      expect(aPagar.content.some((node) => node.id === mother.id)).toBe(false);
      expect(aPagar.content).toHaveLength(3);
      expect(aPagar.totalElements).toBe(3);
    });

    it('filters by month/year using the due date pair', async () => {
      const engine = makeEngine();
      const { mother } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 600,
        dueDate: '2026-03-10',
        installments: [
          { amount: 300, dueDate: '2026-04-10' },
          { amount: 300, dueDate: '2026-05-10' },
        ],
      });
      const abril = await engine.list.execute({
        userId,
        scope: 'to_pay',
        rootId: mother.id,
        month: 4,
        year: 2026,
      });
      expect(abril.content).toHaveLength(1);
      expect(abril.content[0].refMonthDueDate).toBe(4);
    });

    it('audit listing returns only deleted items and the default excludes them', async () => {
      const engine = makeEngine();
      const node = await engine.createSingle.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 100,
        dueDate: '2026-03-10',
      });
      await engine.softDelete.execute(node.id, userId);

      const padrao = await engine.list.execute({ userId, scope: 'to_pay' });
      expect(padrao.content).toHaveLength(0);
      const auditoria = await engine.listDeleted.execute();
      expect(auditoria).toHaveLength(1);
      expect(auditoria[0].deleted).toBe(true);
    });
  });

  describe('UC-03 isolation, sort and pagination', () => {
    it('user A never sees a node of user B in the listing (R4/R10)', async () => {
      const repository = new InMemoryTransactionTreeRepository();
      const engine = makeEngine(repository);
      await engine.createSingle.execute({
        userId: 'A',
        personId: 'pa',
        type: TransactionTypeEnum.BILLS,
        amount: 100,
        dueDate: '2026-03-10',
      });
      await engine.createSingle.execute({
        userId: 'B',
        personId: 'pb',
        type: TransactionTypeEnum.BILLS,
        amount: 200,
        dueDate: '2026-03-10',
      });

      const listA = await engine.list.execute({ userId: 'A', scope: 'to_pay' });
      expect(listA.content).toHaveLength(1);
      expect(listA.content.every((node) => node.userId === 'A')).toBe(true);
    });

    it('id of another user is indistinguishable from a missing one (same error)', async () => {
      const engine = makeEngine();
      const node = await engine.createSingle.execute({
        userId: 'A',
        personId: 'pa',
        type: TransactionTypeEnum.BILLS,
        amount: 100,
        dueDate: '2026-03-10',
      });

      const crossUser = engine.getById
        .execute(node.id, 'B')
        .catch((error) => error);
      const nonexistent = engine.getById
        .execute('does-not-exist', 'B')
        .catch((error) => error);
      const [a, b] = await Promise.all([crossUser, nonexistent]);
      expect(a).toBeInstanceOf(TransactionNotFoundError);
      expect(b).toBeInstanceOf(TransactionNotFoundError);
      expect((a as Error).message).toBe((b as Error).message);

      await expect(
        engine.settle.execute({
          id: node.id,
          userId: 'B',
          paymentDate: '2026-03-10',
          paidAmount: 100,
          paymentMethodDescriptionEnum: 'PIX',
        }),
      ).rejects.toBeInstanceOf(TransactionNotFoundError);
    });

    it('sorts by amount DESC with createdAt as tie-break and paginates the filtered set', async () => {
      const repository = new InMemoryTransactionTreeRepository();
      const engine = makeEngine(repository);
      for (const amount of [300, 100, 200]) {
        await engine.createSingle.execute({
          userId,
          personId,
          type: TransactionTypeEnum.BILLS,
          amount,
          dueDate: '2026-03-10',
        });
      }

      const sorted = await engine.list.execute({
        userId,
        scope: 'to_pay',
        sort: { field: 'amount', direction: 'DESC' },
      });
      expect(sorted.content.map((node) => node.amount)).toEqual([
        300, 200, 100,
      ]);

      const firstPage = await engine.list.execute({
        userId,
        scope: 'to_pay',
        sort: { field: 'amount', direction: 'DESC' },
        page: 0,
        size: 2,
      });
      expect(firstPage.content.map((node) => node.amount)).toEqual([300, 200]);
      expect(firstPage.totalElements).toBe(3);
      expect(firstPage.size).toBe(2);
    });

    it('combines range + type without multi-range in Firestore; month-only covers years', async () => {
      const engine = makeEngine();
      for (const dueDate of ['2025-04-10', '2026-04-10', '2026-08-10']) {
        await engine.createSingle.execute({
          userId,
          personId,
          type: TransactionTypeEnum.BILLS,
          amount: 100,
          dueDate,
        });
      }

      const combined = await engine.list.execute({
        userId,
        scope: 'to_pay',
        type: TransactionTypeEnum.BILLS,
        dueDateFrom: '2026-01-01',
        dueDateTo: '2026-12-31',
        amountMin: 50,
        amountMax: 150,
      });
      expect(combined.content).toHaveLength(2);

      const aprilAllYears = await engine.list.execute({
        userId,
        scope: 'to_pay',
        month: 4,
      });
      expect(
        aprilAllYears.content.map((node) => node.refYearDueDate).sort(),
      ).toEqual([2025, 2026]);
    });
  });

  describe('UC-04 ver por id', () => {
    it('returns node + immediate children', async () => {
      const engine = makeEngine();
      const { mother } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 600,
        dueDate: '2026-03-10',
        installments: [
          { amount: 300, dueDate: '2026-04-10' },
          { amount: 300, dueDate: '2026-05-10' },
        ],
      });
      const detail = await engine.getById.execute(mother.id, userId);
      expect(detail.node.id).toBe(mother.id);
      expect(detail.children).toHaveLength(2);
    });

    it('deleted node responds as missing (404)', async () => {
      const engine = makeEngine();
      const node = await engine.createSingle.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 100,
        dueDate: '2026-03-10',
      });
      await engine.softDelete.execute(node.id, userId);
      await expect(
        engine.getById.execute(node.id, userId),
      ).rejects.toBeInstanceOf(TransactionNotFoundError);
    });
  });

  describe('UC-05 editar', () => {
    it('dueDate propagation skips paid children and keeps monthly cadence', async () => {
      const engine = makeEngine();
      const { mother, children } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 1000,
        dueDate: '2026-03-10',
        entry: {
          amount: 100,
          paymentDate: '2026-03-10',
          paymentMethodDescriptionEnum: 'PIX',
        },
        installments: [
          { amount: 400, dueDate: '2026-04-10' },
          { amount: 400, dueDate: '2026-05-10' },
        ],
      });
      const entry = children.find((c) => c.firstInstallment) as { id: string };

      await engine.edit.execute({
        id: mother.id,
        userId,
        dueDate: '2026-06-10',
        propagate: true,
      });

      const detail = await engine.getById.execute(mother.id, userId);
      const dueDates = detail.children
        .filter((c) => !c.firstInstallment)
        .map((c) => c.dueDate)
        .sort();
      expect(dueDates).toEqual(['2026-07-10', '2026-08-10']);

      const entryView = detail.children.find((c) => c.id === entry.id);
      expect(entryView?.dueDate).toBe('2026-03-10');
    });

    it('editing the parent amount recalculates totalInterest', async () => {
      const engine = makeEngine();
      const { mother } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 1000,
        dueDate: '2026-03-10',
        installments: [
          { amount: 550, dueDate: '2026-04-10' },
          { amount: 550, dueDate: '2026-05-10' },
        ],
      });
      expect(mother.toOutput().totalInterest).toBe(100);

      const root = await engine.edit.execute({
        id: mother.id,
        userId,
        amount: 900,
      });
      expect(root.toOutput().totalInterest).toBe(200);
    });

    it('direct edit of a paid node is allowed (registry correction)', async () => {
      const engine = makeEngine();
      const { children } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 600,
        dueDate: '2026-03-10',
        installments: [{ amount: 600, dueDate: '2026-04-10' }],
      });
      const leafId = children[0].id;
      await engine.settle.execute({
        id: leafId,
        userId,
        paymentDate: '2026-04-10',
        paidAmount: 600,
        paymentMethodDescriptionEnum: 'PIX',
      });

      await engine.edit.execute({ id: leafId, userId, dueDate: '2026-09-10' });

      const detail = await engine.getById.execute(leafId, userId);
      expect(detail.node.dueDate).toBe('2026-09-10');
      expect(detail.node.refMonthDueDate).toBe(9);
      expect(detail.node.paid).toBe(true);
    });
  });

  describe('UC-06 settle', () => {
    it('leaf with variance: records paymentVariance and recalculates the parent', async () => {
      const engine = makeEngine();
      const { mother, children } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 1000,
        dueDate: '2026-03-10',
        installments: [
          { amount: 550, dueDate: '2026-04-10' },
          { amount: 550, dueDate: '2026-05-10' },
        ],
      });
      const leafId = children[0].id;
      const root = await engine.settle.execute({
        id: leafId,
        userId,
        paymentDate: '2026-04-10',
        paidAmount: 600,
        paymentMethodDescriptionEnum: 'PIX',
      });
      expect(root.id).toBe(mother.id);
      expect(root.toOutput().paymentVariance).toBe(50);
      expect(root.toOutput().totalInterest).toBe(100);
      expect(root.paidInstallmentsCount).toBe(1);
    });

    it('direct settle on an internal node is a domain error', async () => {
      const engine = makeEngine();
      const { mother } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 600,
        dueDate: '2026-03-10',
        installments: [{ amount: 600, dueDate: '2026-04-10' }],
      });
      await expect(
        engine.settle.execute({
          id: mother.id,
          userId,
          paymentDate: '2026-03-10',
          paidAmount: 600,
          paymentMethodDescriptionEnum: 'PIX',
        }),
      ).rejects.toBeInstanceOf(BusinessRuleViolationError);
    });
  });

  describe('global payoff', () => {
    it('parcial: rateio Hamilton conserva o total e reporta as selecionadas pagas', async () => {
      const engine = makeEngine();
      const { mother, children } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 2200,
        dueDate: '2026-03-10',
        installments: Array.from({ length: 11 }, (_, i) => ({
          amount: 200,
          dueDate: `2026-${String(3 + i).padStart(2, '0')}-10`,
        })),
      });
      const selection = children.map((c) => c.id);

      const result = await engine.globalSettlement.execute({
        nodeId: mother.id,
        userId,
        selection,
        paidAmount: 1300,
        paymentDate: '2026-03-10',
        paymentMethodDescriptionEnum: 'PIX',
      });
      expect(result.settledLeafIds).toHaveLength(11);

      const detail = await engine.getById.execute(mother.id, userId);
      const totalPago = Number(
        detail.children.reduce((sum, c) => sum + c.paidAmount, 0).toFixed(2),
      );
      expect(totalPago).toBe(1300);
      expect(detail.children.every((c) => c.paid)).toBe(true);
      expect(detail.node.paid).toBe(true);
    });

    it('folha paga fica intocada no rateio total', async () => {
      const engine = makeEngine();
      const { mother, children } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 600,
        dueDate: '2026-03-10',
        entry: {
          amount: 100,
          paymentDate: '2026-03-10',
          paymentMethodDescriptionEnum: 'PIX',
        },
        installments: [
          { amount: 300, dueDate: '2026-04-10' },
          { amount: 200, dueDate: '2026-05-10' },
        ],
      });
      const entry = children.find((c) => c.firstInstallment) as { id: string };

      await engine.globalSettlement.execute({
        nodeId: mother.id,
        userId,
        paymentDate: '2026-06-01',
        paymentMethodDescriptionEnum: 'PIX',
      });

      const detail = await engine.getById.execute(mother.id, userId);
      const entryView = detail.children.find((c) => c.id === entry.id);
      expect(entryView?.paidAmount).toBe(100);
      expect(entryView?.paymentDate).toBe('2026-03-10');
    });
  });

  describe('UC-07 soft delete em cascata', () => {
    it('deletes the subtree and recalculates the ancestors', async () => {
      const engine = makeEngine();
      const { mother, children } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 600,
        dueDate: '2026-03-10',
        installments: [
          { amount: 300, dueDate: '2026-04-10' },
          { amount: 300, dueDate: '2026-05-10' },
        ],
      });
      await engine.softDelete.execute(children[0].id, userId);

      const detail = await engine.getById.execute(mother.id, userId);
      expect(detail.children).toHaveLength(1);
      expect(detail.node.currentAmount).toBe(300);
    });
  });

  describe('UC-09 estorno', () => {
    it('reverses the leaf and reopens the parent (IN_PROGRESS)', async () => {
      const engine = makeEngine();
      const { children } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 600,
        dueDate: '2026-03-10',
        installments: [{ amount: 600, dueDate: '2026-04-10' }],
      });
      const leafId = children[0].id;
      await engine.settle.execute({
        id: leafId,
        userId,
        paymentDate: '2026-04-10',
        paidAmount: 600,
        paymentMethodDescriptionEnum: 'PIX',
      });

      const root = await engine.reverse.execute(leafId, userId);
      expect(root.paymentStatus).toBe(PaymentStatusEnum.IN_PROGRESS);
      expect(root.paid).toBe(false);

      await expect(
        engine.reverse.execute(leafId, userId),
      ).rejects.toBeInstanceOf(BusinessRuleViolationError);
    });
  });

  describe('global payoff, depth-3 tree (recursive allocation T1.2.2)', () => {
    const createdAt = '2026-01-01T00:00:00.000Z';

    function node(
      id: string,
      parentId: string | null,
      amount: number,
      hasChildren: boolean,
    ): Transaction {
      return Transaction.create({
        id,
        parentId,
        rootId: 'R',
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: Money.create(amount),
        dueDate: '2026-03-10',
        createdAt,
        hasChildren,
      });
    }

    it('reported paid value descends per node: leaf B=200 (not 208.70), total kept', async () => {
      const repository = new InMemoryTransactionTreeRepository();
      const engine = makeTransactionEngine({
        db: {} as any,
        repository,
        categoryGateway,
        paymentMethodGateway,
        now: () => createdAt,
      });
      await repository.saveMany([
        node('R', null, 600, true),
        node('A', 'R', 400, true),
        node('a1', 'A', 150, false),
        node('a2', 'A', 225, false),
        node('B', 'R', 200, false),
      ]);

      const result = await engine.globalSettlement.execute({
        nodeId: 'R',
        userId,
        selection: ['A', 'B'],
        paidAmount: 600,
        paymentDate: '2026-03-10',
        paymentMethodDescriptionEnum: 'PIX',
      });
      expect(result.settledLeafIds.sort()).toEqual(['B', 'a1', 'a2']);

      const underA = await engine.getById.execute('A', userId);
      const a1 = underA.children.find((c) => c.id === 'a1');
      const a2 = underA.children.find((c) => c.id === 'a2');
      const rootDetail = await engine.getById.execute('R', userId);
      const b = rootDetail.children.find((c) => c.id === 'B');

      expect(a1?.paidAmount).toBe(160);
      expect(a2?.paidAmount).toBe(240);
      expect(b?.paidAmount).toBe(200);
      expect(
        Number(
          (
            (a1?.paidAmount ?? 0) +
            (a2?.paidAmount ?? 0) +
            (b?.paidAmount ?? 0)
          ).toFixed(2),
        ),
      ).toBe(600);
    });

    it('parent+child selection does not duplicate allocation: internal descendant is dropped, sum=X', async () => {
      const repository = new InMemoryTransactionTreeRepository();
      const engine = makeTransactionEngine({
        db: {} as any,
        repository,
        categoryGateway,
        paymentMethodGateway,
        now: () => createdAt,
      });
      await repository.saveMany([
        node('R', null, 600, true),
        node('A', 'R', 400, true),
        node('a1', 'A', 150, false),
        node('a2', 'A', 225, false),
        node('B', 'R', 200, false),
      ]);

      const result = await engine.globalSettlement.execute({
        nodeId: 'R',
        userId,
        selection: ['A', 'a1', 'B'],
        paidAmount: 600,
        paymentDate: '2026-03-10',
        paymentMethodDescriptionEnum: 'PIX',
      });
      expect(result.settledLeafIds.sort()).toEqual(['B', 'a1', 'a2']);

      const underA = await engine.getById.execute('A', userId);
      const rootDetail = await engine.getById.execute('R', userId);
      const total =
        (underA.children.find((c) => c.id === 'a1')?.paidAmount ?? 0) +
        (underA.children.find((c) => c.id === 'a2')?.paidAmount ?? 0) +
        (rootDetail.children.find((c) => c.id === 'B')?.paidAmount ?? 0);
      expect(Number(total.toFixed(2))).toBe(600);
    });

    it('full payoff (no paid value): each leaf by its own amount, variance 0', async () => {
      const repository = new InMemoryTransactionTreeRepository();
      const engine = makeTransactionEngine({
        db: {} as any,
        repository,
        categoryGateway,
        paymentMethodGateway,
        now: () => createdAt,
      });
      await repository.saveMany([
        node('R', null, 600, true),
        node('A', 'R', 400, true),
        node('a1', 'A', 150, false),
        node('a2', 'A', 225, false),
        node('B', 'R', 200, false),
      ]);

      await engine.globalSettlement.execute({
        nodeId: 'R',
        userId,
        paymentDate: '2026-03-10',
        paymentMethodDescriptionEnum: 'PIX',
      });

      const underA = await engine.getById.execute('A', userId);
      expect(underA.children.find((c) => c.id === 'a1')?.paidAmount).toBe(150);
      expect(underA.children.find((c) => c.id === 'a2')?.paidAmount).toBe(225);
      expect(underA.children.every((c) => c.paymentVariance === 0)).toBe(true);
    });
  });

  describe('origin (UC-O1/UC-O2)', () => {
    it('installment plan: root and all leaves start with the same origin', async () => {
      const engine = makeEngine();
      const { mother, children } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 600,
        dueDate: '2026-03-10',
        origin: TransactionOriginEnum.CARD_PURCHASE,
        installments: [
          { amount: 300, dueDate: '2026-04-10' },
          { amount: 300, dueDate: '2026-05-10' },
        ],
      });
      expect(mother.origin).toBe(TransactionOriginEnum.CARD_PURCHASE);
      expect(
        children.every(
          (child) => child.origin === TransactionOriginEnum.CARD_PURCHASE,
        ),
      ).toBe(true);
    });

    it('creation without origin starts as MANUAL', async () => {
      const engine = makeEngine();
      const node = await engine.createSingle.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 100,
        dueDate: '2026-03-10',
      });
      expect(node.origin).toBe(TransactionOriginEnum.MANUAL);
    });

    it('list filters by origin: inclusion returns only the value, exclusion removes CARD_INVOICE', async () => {
      const repository = new InMemoryTransactionTreeRepository();
      const engine = makeEngine(repository);
      await engine.createSingle.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 100,
        dueDate: '2026-03-10',
        origin: TransactionOriginEnum.CARD_PURCHASE,
      });
      await engine.createSingle.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 200,
        dueDate: '2026-03-11',
        origin: TransactionOriginEnum.CARD_INVOICE,
      });

      const onlyPurchase = await engine.list.execute({
        userId,
        scope: 'to_pay',
        origin: TransactionOriginEnum.CARD_PURCHASE,
      });
      expect(onlyPurchase.content).toHaveLength(1);
      expect(onlyPurchase.content[0].origin).toBe(
        TransactionOriginEnum.CARD_PURCHASE,
      );

      const exceptInvoice = await engine.list.execute({
        userId,
        scope: 'to_pay',
        originNotIn: [TransactionOriginEnum.CARD_INVOICE],
      });
      expect(exceptInvoice.content).toHaveLength(1);
      expect(
        exceptInvoice.content.every(
          (node) => node.origin !== TransactionOriginEnum.CARD_INVOICE,
        ),
      ).toBe(true);

      const noFilter = await engine.list.execute({ userId, scope: 'to_pay' });
      expect(noFilter.content).toHaveLength(2);
    });
  });

  describe('edit of a leaf amount and edit with propagation', () => {
    it('[C5] a paid installment of 100 edited to 120 has paymentVariance -20 and the root sums the currentAmount of the leaves', async () => {
      const engine = makeEngine();
      const { children } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 200,
        dueDate: '2026-03-10',
        installments: [
          { amount: 100, dueDate: '2026-04-10' },
          { amount: 100, dueDate: '2026-05-10' },
        ],
      });
      const leafId = children[0].id;
      await engine.settle.execute({
        id: leafId,
        userId,
        paymentDate: '2026-04-10',
        paidAmount: 100,
        paymentMethodDescriptionEnum: 'PIX',
      });

      const root = await engine.edit.execute({
        id: leafId,
        userId,
        amount: 120,
      });

      const leaf = await engine.getById.execute(leafId, userId);
      expect(leaf.node.paymentVariance).toBe(-20);
      expect(root.toOutput().currentAmount).toBe(220);
    });

    // A settle of a child that lands after the edit read its target and before the edit writes; a subclass, because be-tests forbids jest.fn on a repository method.
    class SettledBeforeEditWriteRepository extends InMemoryTransactionTreeRepository {
      public childToSettle = '';

      public async mutateManyAndRollup(
        targetId: string,
        mutate: (target: Transaction, children: Transaction[]) => Transaction[],
        today?: Date,
      ): Promise<Transaction> {
        await this.mutateAndRollup(this.childToSettle, (child) =>
          child.settle({
            paymentDate: '2026-04-10',
            paidAmount: Money.create(400),
            paymentMethodDescriptionEnum: 'PIX',
            updatedAt: '2026-01-02T00:00:00.000Z',
          }),
        );
        return super.mutateManyAndRollup(targetId, mutate, today);
      }
    }

    it('[C6] an edit with propagation rereads the children in its own write: a child settled after the edit read stays paid with its due date', async () => {
      const repository = new SettledBeforeEditWriteRepository();
      const engine = makeEngine(repository);
      const { mother, children } = await engine.createInstallmentPlan.execute({
        userId,
        personId,
        type: TransactionTypeEnum.BILLS,
        amount: 800,
        dueDate: '2026-03-10',
        installments: [
          { amount: 400, dueDate: '2026-04-10' },
          { amount: 400, dueDate: '2026-05-10' },
        ],
      });
      const [settled, open] = children.map((child) => child.id);
      repository.childToSettle = settled;

      await engine.edit.execute({
        id: mother.id,
        userId,
        dueDate: '2026-06-10',
        propagate: true,
      });

      const detail = await engine.getById.execute(mother.id, userId);
      expect(detail.node.dueDate).toBe('2026-06-10');
      expect(
        detail.children.map((child) => [child.id, child.paid, child.dueDate]),
      ).toEqual([
        [settled, true, '2026-04-10'],
        [open, false, '2026-08-10'],
      ]);
    });
  });
});
