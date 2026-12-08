import * as admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';

/**
 * Apaga o `aliquota` de cada documento de `Financial_Indicator` que já tem
 * `periodicRate` numérico finito: o código lê só o `periodicRate` desde o
 * deploy que acompanha a 006. O documento sem `periodicRate` numérico finito
 * não muda, para não perder a taxa. Idempotente.
 */
export default async function (db: admin.firestore.Firestore): Promise<void> {
  const snapshot = await db.collection('Financial_Indicator').get();
  const batch = db.batch();
  for (const doc of snapshot.docs) {
    const data = doc.data();
    if (!('aliquota' in data)) continue;
    if (
      typeof data.periodicRate !== 'number' ||
      !Number.isFinite(data.periodicRate)
    )
      continue;
    batch.update(doc.ref, { aliquota: FieldValue.delete() });
  }
  await batch.commit();
}
