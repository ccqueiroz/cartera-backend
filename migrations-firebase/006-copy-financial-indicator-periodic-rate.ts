import * as admin from 'firebase-admin';

/**
 * Copia o `aliquota` de cada documento de `Financial_Indicator` para `periodicRate`
 * e não apaga o `aliquota`: o código antigo segue lendo o `aliquota` até o deploy,
 * e esta migração roda antes dele. Idempotente: o documento que já tem
 * `periodicRate`, ou sem `aliquota` numérico finito, não muda.
 */
export default async function (db: admin.firestore.Firestore): Promise<void> {
  const snapshot = await db.collection('Financial_Indicator').get();
  const batch = db.batch();
  for (const doc of snapshot.docs) {
    const data = doc.data();
    if (data.periodicRate !== undefined) continue;
    if (typeof data.aliquota !== 'number' || !Number.isFinite(data.aliquota))
      continue;
    batch.update(doc.ref, { periodicRate: data.aliquota });
  }
  await batch.commit();
}
