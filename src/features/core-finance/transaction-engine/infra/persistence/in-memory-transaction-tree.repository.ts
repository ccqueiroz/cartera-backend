import { Transaction } from '@/features/core-finance/transaction-engine/domain/transaction.entity';
import {
  ListTransactionsQuery,
  LeafSettlement,
  TransactionTreeRepository,
} from '@/features/core-finance/transaction-engine/domain/ports/transaction-tree.repository.port';
import { matchesLeafFilters } from '@/features/core-finance/transaction-engine/infra/persistence/apply-leaf-filters';
import { TransactionNotFoundError } from '@/features/core-finance/transaction-engine/domain/errors/transaction-not-found.error';
import { AtomicContext } from '@/shared/database/atomic-runner';
import { TransactionType } from '@/shared/kernel/enums/transaction-type.enum';

/**
 * Adapter em memória do repositório de árvore. Implementação de referência da
 * porta (ADR-04/05): guarda instâncias vivas, então o rollup caminho-até-raiz é
 * direto (as filhas lidas já são as instâncias mutadas). Usado por testes e como
 * contrato executável; o adapter Firestore espelha este comportamento sob
 * `runTransaction`.
 */
export class InMemoryTransactionTreeRepository
  implements TransactionTreeRepository
{
  private readonly store = new Map<string, Transaction>();

  /** `type` é o tipo do motor: `findActiveById` só acha a transação desse tipo. */
  constructor(public readonly type?: TransactionType) {}

  public async save(node: Transaction): Promise<void> {
    this.store.set(node.id, node);
  }

  public async saveMany(nodes: Transaction[]): Promise<void> {
    for (const node of nodes) this.store.set(node.id, node);
  }

  public async saveTx(_ctx: AtomicContext, node: Transaction): Promise<void> {
    return this.save(node);
  }

  public async saveManyTx(
    _ctx: AtomicContext,
    nodes: Transaction[],
  ): Promise<void> {
    return this.saveMany(nodes);
  }

  public async findActiveById(
    id: string,
    userId: string,
  ): Promise<Transaction | null> {
    const node = this.store.get(id);
    if (!node || node.isDeleted || node.userId !== userId) return null;
    if (this.type && node.type !== this.type) return null;
    return node;
  }

  public async findChildren(parentId: string): Promise<Transaction[]> {
    return [...this.store.values()].filter(
      (node) => node.parentId === parentId && !node.isDeleted,
    );
  }

  public async loadSubtree(nodeId: string): Promise<Transaction[]> {
    const root = this.store.get(nodeId);
    if (!root || root.isDeleted) return [];
    const collected = [root];
    const stack = [nodeId];
    while (stack.length > 0) {
      const parentId = stack.pop() as string;
      for (const node of this.store.values()) {
        if (node.parentId === parentId && !node.isDeleted) {
          collected.push(node);
          stack.push(node.id);
        }
      }
    }
    return collected;
  }

  public async listLeaves(
    query: ListTransactionsQuery,
  ): Promise<Transaction[]> {
    return [...this.store.values()].filter(
      (node) =>
        !node.hasChildren && !node.isDeleted && matchesLeafFilters(node, query),
    );
  }

  public async listDeleted(rootId?: string): Promise<Transaction[]> {
    return [...this.store.values()].filter(
      (node) =>
        node.isDeleted && (rootId === undefined || node.rootId === rootId),
    );
  }

  public async mutateAndRollup(
    targetId: string,
    mutate: (node: Transaction) => void,
    today?: Date,
  ): Promise<Transaction> {
    const target = this.store.get(targetId);
    if (!target || target.isDeleted) throw new TransactionNotFoundError();

    mutate(target);
    return this.rollupFrom(target, today);
  }

  private async rollupFrom(
    target: Transaction,
    today?: Date,
  ): Promise<Transaction> {
    let cursor: Transaction | undefined = target;
    let root = target;
    while (cursor) {
      if (cursor.hasChildren)
        cursor.recomputeFromChildren(await this.findChildren(cursor.id), today);
      root = cursor;
      cursor = cursor.parentId ? this.store.get(cursor.parentId) : undefined;
    }
    return root;
  }

  public async mutateAndRollupTx(
    _ctx: AtomicContext,
    targetId: string,
    mutate: (node: Transaction) => void,
    today?: Date,
  ): Promise<Transaction> {
    return this.mutateAndRollup(targetId, mutate, today);
  }

  public async mutateManyAndRollup(
    targetId: string,
    mutate: (target: Transaction, children: Transaction[]) => Transaction[],
    today?: Date,
  ): Promise<Transaction> {
    const target = this.store.get(targetId);
    if (!target || target.isDeleted) throw new TransactionNotFoundError();

    mutate(target, await this.findChildren(target.id));
    return this.rollupFrom(target, today);
  }

  public async settleLeavesAndRollup(
    settlements: LeafSettlement[],
    today?: Date,
  ): Promise<Transaction[]> {
    const settled = settlements.map((settlement) => {
      const leaf = this.store.get(settlement.leafId);
      if (!leaf || leaf.isDeleted) throw new TransactionNotFoundError();
      return leaf;
    });
    Transaction.assertNonePaid(settled);
    settlements.forEach((settlement, index) =>
      settlement.mutate(settled[index]),
    );
    await this.rollupAncestorsOf(
      settled.map((leaf) => leaf.id),
      today,
    );
    return settled;
  }

  public async settleLeavesAndRollupTx(
    _ctx: AtomicContext,
    settlements: LeafSettlement[],
    today?: Date,
  ): Promise<Transaction[]> {
    return this.settleLeavesAndRollup(settlements, today);
  }

  public async softDeleteSubtreeAndRollup(
    targetId: string,
    deletedAt: string,
    today?: Date,
  ): Promise<void> {
    const subtree = await this.loadSubtree(targetId);
    if (subtree.length === 0) throw new TransactionNotFoundError();
    for (const node of subtree) node.softDelete(deletedAt);

    const target = this.store.get(targetId) as Transaction;
    if (target.parentId) await this.rollupPathToRoot(target.parentId, today);
  }

  private async rollupPathToRoot(fromId: string, today?: Date): Promise<void> {
    let cursor: Transaction | undefined = this.store.get(fromId);
    while (cursor) {
      if (cursor.hasChildren)
        cursor.recomputeFromChildren(await this.findChildren(cursor.id), today);
      cursor = cursor.parentId ? this.store.get(cursor.parentId) : undefined;
    }
  }

  private async rollupAncestorsOf(
    leafIds: string[],
    today?: Date,
  ): Promise<void> {
    const ancestorIds = new Set<string>();
    for (const leafId of leafIds) {
      let node = this.store.get(leafId);
      node = node?.parentId ? this.store.get(node.parentId) : undefined;
      while (node) {
        ancestorIds.add(node.id);
        node = node.parentId ? this.store.get(node.parentId) : undefined;
      }
    }
    const ordered = [...ancestorIds].sort(
      (a, b) => this.depthOf(b) - this.depthOf(a),
    );
    for (const id of ordered) {
      const node = this.store.get(id) as Transaction;
      if (node.hasChildren)
        node.recomputeFromChildren(await this.findChildren(id), today);
    }
  }

  private depthOf(id: string): number {
    let depth = 0;
    let cursor = this.store.get(id);
    while (cursor?.parentId) {
      depth += 1;
      cursor = this.store.get(cursor.parentId);
    }
    return depth;
  }
}
