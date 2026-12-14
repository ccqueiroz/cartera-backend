import * as admin from 'firebase-admin';
import { FinancialIndicatorDescriptionEnum } from '../src/features/financial-indicator/domain/enums/financial-indicator-description.enum';

/**
 * Grava a multa de mora como 2% cobrados uma vez, em todo `LATE_PAYMENT_FINE` de
 * `Financial_Indicator`, ativo ou não: `periodicRate` 0 e `fixedRate` 0,02, com o
 * `updatedAt` da gravação. A multa de mora tem teto de 2% pelo CDC, art. 52,
 * parágrafo 1º. O `period` fica como está. O import é relativo porque o
 * `yarn migrate` roda o ts-node sem o atalho `@/`. Idempotente: o documento já com
 * 0 e 0,02 não muda.
 */
export default async function (db: admin.firestore.Firestore): Promise<void> {
  const snapshot = await db
    .collection('Financial_Indicator')
    .where(
      'descriptionEnum',
      '==',
      FinancialIndicatorDescriptionEnum.LATE_PAYMENT_FINE,
    )
    .get();
  const updatedAt = new Date().toISOString();
  const batch = db.batch();
  for (const doc of snapshot.docs) {
    const data = doc.data();
    if (data.periodicRate === 0 && data.fixedRate === 0.02) continue;
    batch.update(doc.ref, { periodicRate: 0, fixedRate: 0.02, updatedAt });
  }
  await batch.commit();
}
