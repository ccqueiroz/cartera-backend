import { Money } from '@/shared/kernel/value-objects/money.vo';
import { Transaction } from '@/features/core-finance/transaction-engine/domain/transaction.entity';
import { TransactionTreeRepository } from '@/features/core-finance/transaction-engine/domain/ports/transaction-tree.repository.port';
import { CategoryGateway } from '@/features/core-finance/transaction-engine/domain/ports/category.gateway.port';
import { TransactionNotFoundError } from '@/features/core-finance/transaction-engine/domain/errors/transaction-not-found.error';
import { ValidationError } from '@/shared/kernel/errors/domain.error';
import { ErrorCode } from '@/shared/kernel/errors/error-code';
import {
  addMonths,
  monthDelta,
} from '@/features/core-finance/transaction-engine/domain/installment-date.util';

export interface EditTransactionInput {
  id: string;
  userId: string;
  amount?: number;
  dueDate?: string;
  categoryDescriptionEnum?: string;
  /** Propaga dueDate (cadência mensal) e categoria às filhas NÃO pagas. */
  propagate?: boolean;
}

export class EditTransactionUseCase {
  private constructor(
    private readonly repository: TransactionTreeRepository,
    private readonly categoryGateway: CategoryGateway,
    private readonly now: () => string,
  ) {}

  public static create(
    repository: TransactionTreeRepository,
    categoryGateway: CategoryGateway,
    now: () => string,
  ): EditTransactionUseCase {
    return new EditTransactionUseCase(repository, categoryGateway, now);
  }

  public async execute(input: EditTransactionInput): Promise<Transaction> {
    const node = await this.repository.findActiveById(input.id, input.userId);
    if (!node) throw new TransactionNotFoundError();

    const category = await this.resolveCategory(input.categoryDescriptionEnum);
    const updatedAt = this.now();

    // A mãe e as filhas não pagas saem numa transação só, com as filhas relidas dentro dela.
    return this.repository.mutateManyAndRollup(input.id, (target, children) => {
      const delta =
        input.dueDate !== undefined
          ? monthDelta(target.dueDate, input.dueDate)
          : 0;
      target.edit({
        amount:
          input.amount !== undefined ? Money.create(input.amount) : undefined,
        dueDate: input.dueDate,
        categoryDescriptionEnum: category?.descriptionEnum,
        categoryGroup: category?.group,
        updatedAt,
      });
      if (!input.propagate || !target.hasChildren) return [];
      const unpaid = children.filter((child) => !child.paid);
      for (const child of unpaid)
        child.edit({
          dueDate:
            input.dueDate !== undefined
              ? addMonths(child.dueDate, delta)
              : undefined,
          categoryDescriptionEnum: category?.descriptionEnum,
          categoryGroup: category?.group,
          updatedAt,
        });
      return unpaid;
    });
  }

  private async resolveCategory(descriptionEnum?: string) {
    if (!descriptionEnum) return null;
    const resolved = await this.categoryGateway.resolve(descriptionEnum);
    if (!resolved)
      throw new ValidationError(ErrorCode.CATEGORY_NOT_FOUND, {
        descriptionEnum,
      });
    return resolved;
  }
}
