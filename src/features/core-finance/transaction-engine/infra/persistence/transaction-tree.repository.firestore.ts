import {
  CollectionReference,
  Firestore,
  Query,
  Transaction as FirestoreTransaction,
} from 'firebase-admin/firestore';
import {
  Transaction,
  TransactionPersistence,
} from '@/features/core-finance/transaction-engine/domain/transaction.entity';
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
 * Árvore achatada na coleção `Transaction` (ADR-04). Escrita atômica
 * caminho-até-raiz via `runTransaction` (ADR-05): todas as leituras antes de
 * qualquer escrita, para que rollups intermediários nunca sejam lidos pela
 * metade. Leitura lazy nível-a-nível por `parentId`. Toda query padrão filtra
 * `deleted`.
 */
export class TransactionTreeRepositoryFirestore
  implements TransactionTreeRepository
{
  private static readonly COLLECTION = 'Transaction';

  private constructor(
    private readonly db: Firestore,
    public readonly type?: TransactionType,
  ) {}

  /** `type` é o tipo do motor: `findActiveById` só acha a transação desse tipo. */
  public static create(
    db: Firestore,
    type?: TransactionType,
  ): TransactionTreeRepositoryFirestore {
    return new TransactionTreeRepositoryFirestore(db, type);
  }

  public async save(node: Transaction): Promise<void> {
    await this.collection().doc(node.id).set(node.toPersistence());
  }

  public async saveMany(nodes: Transaction[]): Promise<void> {
    const batch = this.db.batch();
    for (const node of nodes)
      batch.set(this.collection().doc(node.id), node.toPersistence());
    await batch.commit();
  }

  public async saveTx(ctx: AtomicContext, node: Transaction): Promise<void> {
    ctx.txn.set(this.collection().doc(node.id), node.toPersistence());
  }

  public async saveManyTx(
    ctx: AtomicContext,
    nodes: Transaction[],
  ): Promise<void> {
    for (const node of nodes)
      ctx.txn.set(this.collection().doc(node.id), node.toPersistence());
  }

  public async findActiveById(
    id: string,
    userId: string,
  ): Promise<Transaction | null> {
    const doc = await this.collection().doc(id).get();
    if (!doc.exists) return null;
    const data = doc.data() as TransactionPersistence;
    if (data.deleted || data.userId !== userId) return null;
    if (this.type && data.type !== this.type) return null;
    return Transaction.with(data);
  }

  public async findChildren(parentId: string): Promise<Transaction[]> {
    const query = await this.collection()
      .where('parentId', '==', parentId)
      .where('deleted', '==', false)
      .get();
    return query.docs.map((doc) =>
      Transaction.with(doc.data() as TransactionPersistence),
    );
  }

  public async loadSubtree(nodeId: string): Promise<Transaction[]> {
    const doc = await this.collection().doc(nodeId).get();
    if (!doc.exists) return [];
    const data = doc.data() as TransactionPersistence;
    if (data.deleted) return [];
    const root = Transaction.with(data);
    const collected = [root];
    const stack = [nodeId];
    while (stack.length > 0) {
      const parentId = stack.pop() as string;
      const children = await this.findChildren(parentId);
      for (const child of children) {
        collected.push(child);
        stack.push(child.id);
      }
    }
    return collected;
  }

  /**
   * Split mínimo-Firestore (R6): só os `==` seguros que cabem num índice composto
   * (`userId`, `hasChildren`, `deleted`, `paid`) sobem ao Firestore — contorna o
   * limite de 1 range por query. Ranges, `type`, categoria, status, método,
   * `rootHasInstallments`/`rootIsFixedCost` e a semântica independente de
   * `refMonth`/`refYear` rodam in-memory via `matchesLeafFilters`.
   */
  public async listLeaves(
    query: ListTransactionsQuery,
  ): Promise<Transaction[]> {
    let firestoreQuery: Query = this.collection()
      .where('userId', '==', query.userId)
      .where('hasChildren', '==', false)
      .where('deleted', '==', false);

    if (query.paid !== undefined)
      firestoreQuery = firestoreQuery.where('paid', '==', query.paid);

    const snap = await firestoreQuery.get();
    return snap.docs
      .map((doc) => Transaction.with(doc.data() as TransactionPersistence))
      .filter((node) => matchesLeafFilters(node, query));
  }

  public async listDeleted(rootId?: string): Promise<Transaction[]> {
    let query: Query = this.collection().where('deleted', '==', true);
    if (rootId !== undefined) query = query.where('rootId', '==', rootId);
    const snap = await query.get();
    return snap.docs.map((doc) =>
      Transaction.with(doc.data() as TransactionPersistence),
    );
  }

  public async mutateAndRollup(
    targetId: string,
    mutate: (node: Transaction) => void,
    today?: Date,
  ): Promise<Transaction> {
    return this.db.runTransaction((txn) =>
      this.mutateAndRollupCore(txn, targetId, mutate, today),
    );
  }

  public async mutateAndRollupTx(
    ctx: AtomicContext,
    targetId: string,
    mutate: (node: Transaction) => void,
    today?: Date,
  ): Promise<Transaction> {
    return this.mutateAndRollupCore(ctx.txn, targetId, mutate, today);
  }

  private async mutateAndRollupCore(
    txn: FirestoreTransaction,
    targetId: string,
    mutate: (node: Transaction) => void,
    today?: Date,
  ): Promise<Transaction> {
    return this.mutateManyAndRollupCore(
      txn,
      targetId,
      (target) => {
        mutate(target);
        return [];
      },
      today,
    );
  }

  private async mutateManyAndRollupCore(
    txn: FirestoreTransaction,
    targetId: string,
    mutate: (target: Transaction, children: Transaction[]) => Transaction[],
    today?: Date,
  ): Promise<Transaction> {
    const target = await this.readActive(txn, targetId);
    if (!target) throw new TransactionNotFoundError();

    const changed = mutate(
      target,
      await this.readChildren(txn, target.id, new Map()),
    );
    const updated = new Map<string, Transaction>([[target.id, target]]);
    for (const child of changed) updated.set(child.id, child);
    const writeOrder: Transaction[] = [target, ...changed];

    let cursor: Transaction | undefined = target;
    let root = target;
    while (cursor) {
      if (cursor.hasChildren) {
        const children = await this.readChildren(txn, cursor.id, updated);
        cursor.recomputeFromChildren(children, today);
      }
      root = cursor;
      if (!cursor.parentId) break;
      const parent = await this.readActive(txn, cursor.parentId);
      if (!parent) break;
      updated.set(parent.id, parent);
      writeOrder.push(parent);
      cursor = parent;
    }

    for (const node of writeOrder)
      txn.set(this.collection().doc(node.id), node.toPersistence());
    return root;
  }

  public async mutateManyAndRollup(
    targetId: string,
    mutate: (target: Transaction, children: Transaction[]) => Transaction[],
    today?: Date,
  ): Promise<Transaction> {
    return this.db.runTransaction((txn) =>
      this.mutateManyAndRollupCore(txn, targetId, mutate, today),
    );
  }

  public async settleLeavesAndRollup(
    settlements: LeafSettlement[],
    today?: Date,
  ): Promise<Transaction[]> {
    return this.db.runTransaction((txn) =>
      this.settleLeavesAndRollupCore(txn, settlements, today),
    );
  }

  public async settleLeavesAndRollupTx(
    ctx: AtomicContext,
    settlements: LeafSettlement[],
    today?: Date,
  ): Promise<Transaction[]> {
    return this.settleLeavesAndRollupCore(ctx.txn, settlements, today);
  }

  private async settleLeavesAndRollupCore(
    txn: FirestoreTransaction,
    settlements: LeafSettlement[],
    today?: Date,
  ): Promise<Transaction[]> {
    const updated = new Map<string, Transaction>();
    const settled: Transaction[] = [];
    for (const settlement of settlements) {
      const leaf = await this.readActive(txn, settlement.leafId);
      if (!leaf) throw new TransactionNotFoundError();
      settled.push(leaf);
    }
    Transaction.assertNonePaid(settled);
    settlements.forEach((settlement, index) => {
      settlement.mutate(settled[index]);
      updated.set(settled[index].id, settled[index]);
    });

    const ancestors = await this.collectAncestors(
      txn,
      settled.map((leaf) => leaf.id),
      updated,
    );
    const ordered = [...ancestors.values()].sort((a, b) => b.depth - a.depth);
    for (const { node } of ordered) {
      const children = await this.readChildren(txn, node.id, updated);
      node.recomputeFromChildren(children, today);
    }

    for (const node of updated.values())
      txn.set(this.collection().doc(node.id), node.toPersistence());
    return settled;
  }

  public async softDeleteSubtreeAndRollup(
    targetId: string,
    deletedAt: string,
    today?: Date,
  ): Promise<void> {
    await this.db.runTransaction(async (txn) => {
      const target = await this.readActive(txn, targetId);
      if (!target) throw new TransactionNotFoundError();

      const updated = new Map<string, Transaction>();
      const stack = [targetId];
      while (stack.length > 0) {
        const parentId = stack.pop() as string;
        const owner =
          updated.get(parentId) ?? (await this.readActive(txn, parentId));
        if (owner) {
          owner.softDelete(deletedAt);
          updated.set(owner.id, owner);
        }
        const children = await this.readChildren(txn, parentId, updated);
        for (const child of children) {
          child.softDelete(deletedAt);
          updated.set(child.id, child);
          stack.push(child.id);
        }
      }

      let cursor = target.parentId
        ? await this.readActive(txn, target.parentId)
        : undefined;
      while (cursor) {
        const children = await this.readChildren(txn, cursor.id, updated);
        cursor.recomputeFromChildren(children, today);
        updated.set(cursor.id, cursor);
        cursor = cursor.parentId
          ? await this.readActive(txn, cursor.parentId)
          : undefined;
      }

      for (const node of updated.values())
        txn.set(this.collection().doc(node.id), node.toPersistence());
    });
  }

  private async readActive(
    txn: FirestoreTransaction,
    id: string,
  ): Promise<Transaction | null> {
    const doc = await txn.get(this.collection().doc(id));
    if (!doc.exists) return null;
    const data = doc.data() as TransactionPersistence;
    return data.deleted ? null : Transaction.with(data);
  }

  private async readChildren(
    txn: FirestoreTransaction,
    parentId: string,
    updated: Map<string, Transaction>,
  ): Promise<Transaction[]> {
    const snap = await txn.get(
      this.collection()
        .where('parentId', '==', parentId)
        .where('deleted', '==', false),
    );
    return snap.docs.map((doc) => {
      const id = doc.id;
      return (
        updated.get(id) ??
        Transaction.with(doc.data() as TransactionPersistence)
      );
    });
  }

  private async collectAncestors(
    txn: FirestoreTransaction,
    leafIds: string[],
    updated: Map<string, Transaction>,
  ): Promise<Map<string, { node: Transaction; depth: number }>> {
    const ancestors = new Map<string, { node: Transaction; depth: number }>();
    for (const leafId of leafIds) {
      const chain: string[] = [];
      let current = updated.get(leafId) ?? (await this.readActive(txn, leafId));
      current = current?.parentId
        ? updated.get(current.parentId) ??
          (await this.readActive(txn, current.parentId))
        : null;
      while (current) {
        chain.push(current.id);
        if (!ancestors.has(current.id)) updated.set(current.id, current);
        const parentId: string | null = current.parentId;
        current = parentId
          ? updated.get(parentId) ?? (await this.readActive(txn, parentId))
          : null;
      }
      chain.forEach((id, index) => {
        const node = updated.get(id) as Transaction;
        ancestors.set(id, { node, depth: chain.length - index });
      });
    }
    return ancestors;
  }

  private collection(): CollectionReference {
    return this.db.collection(TransactionTreeRepositoryFirestore.COLLECTION);
  }
}
