import { Firestore } from 'firebase-admin/firestore';
import fixLatePaymentFineRate from './008-fix-late-payment-fine-rate';
import { firestoreEmulator } from '@/test/support/firestore-emulator';

jest.setTimeout(60_000);

let db: Firestore;

beforeAll(async () => {
  db = await firestoreEmulator.connect();
});
beforeEach(() => firestoreEmulator.clear());
afterAll(() => db.terminate());

const indicators = () => db.collection('Financial_Indicator');

const seed = (id: string, fields: Record<string, unknown>) =>
  indicators()
    .doc(id)
    .set({ id, ...fields });

const documents = async () =>
  Object.fromEntries(
    (await indicators().get()).docs.map((doc) => [doc.id, doc.data()]),
  );

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// The fine as the 005, 006 and 007 leave it, the shape read in cartera-tst.
const fine = {
  name: 'Multa de Mora',
  descriptionEnum: 'LATE_PAYMENT_FINE',
  period: 'diario',
  periodicRate: 0.0033,
  fixedRate: 0,
  refPeriodMonth: 'JUN',
  refPeriodYear: 2026,
  active: true,
  createdAt: '2026-06-17T12:00:00.000Z',
  updatedAt: null,
  deletedAt: null,
};

// Another indicator with the same wrong rates, which the migration must not touch.
const iof = {
  name: 'IOF Crédito PF',
  descriptionEnum: 'IOF_CREDIT_PF',
  period: 'diario',
  periodicRate: 0.0033,
  fixedRate: 0,
  updatedAt: null,
};

const charged = (id: string, fields: Record<string, unknown>) => ({
  id,
  ...fields,
  periodicRate: 0,
  fixedRate: 0.02,
  updatedAt: expect.stringMatching(ISO_INSTANT),
});

describe('008-fix-late-payment-fine-rate migration', () => {
  it('[MDM-01] sets every late payment fine, active or not, to 2% charged once with the run instant as updatedAt, and keeps the other fields and the other indicators', async () => {
    const empty = {
      name: 'Multa de Mora',
      descriptionEnum: 'LATE_PAYMENT_FINE',
    };
    await seed('active', fine);
    await seed('inactive', { ...fine, active: false, refPeriodMonth: 'MAI' });
    await seed('periodic-right', { ...fine, periodicRate: 0 });
    await seed('fixed-right', { ...fine, fixedRate: 0.02 });
    await seed('text-rates', { ...fine, periodicRate: '0', fixedRate: '0.02' });
    await seed('no-rates', empty);
    await seed('iof', iof);

    const before = new Date().toISOString();
    await fixLatePaymentFineRate(db);
    const after = new Date().toISOString();

    const result = await documents();
    expect(result).toStrictEqual({
      active: charged('active', fine),
      inactive: charged('inactive', {
        ...fine,
        active: false,
        refPeriodMonth: 'MAI',
      }),
      'periodic-right': charged('periodic-right', fine),
      'fixed-right': charged('fixed-right', fine),
      'text-rates': charged('text-rates', fine),
      'no-rates': charged('no-rates', empty),
      iof: { id: 'iof', ...iof },
    });
    for (const id of [
      'active',
      'inactive',
      'periodic-right',
      'fixed-right',
      'text-rates',
      'no-rates',
    ]) {
      expect(result[id].updatedAt >= before).toBe(true);
      expect(result[id].updatedAt <= after).toBe(true);
    }
  });

  it('[MDM-02] does not fail on an empty collection or one without a late payment fine, skips a fine already at 2% charged once, and running it twice leaves the same documents', async () => {
    await expect(fixLatePaymentFineRate(db)).resolves.toBeUndefined();
    expect(await documents()).toStrictEqual({});

    await seed('iof', iof);
    await expect(fixLatePaymentFineRate(db)).resolves.toBeUndefined();
    expect(await documents()).toStrictEqual({ iof: { id: 'iof', ...iof } });

    const done = {
      ...fine,
      periodicRate: 0,
      fixedRate: 0.02,
      updatedAt: '2026-07-01T00:00:00.000Z',
    };
    await seed('done', done);
    await seed('active', fine);

    await expect(fixLatePaymentFineRate(db)).resolves.toBeUndefined();
    const first = await documents();
    expect(first).toStrictEqual({
      iof: { id: 'iof', ...iof },
      done: { id: 'done', ...done },
      active: charged('active', fine),
    });

    await fixLatePaymentFineRate(db);
    expect(await documents()).toStrictEqual(first);
  });

  it('[MDM-01] T1-M3 sets a late payment fine to 2% charged once when one of its rates is the right value written as text', async () => {
    // Each side of the guard gets the text that loose equality takes as the right number.
    const right = { ...fine, periodicRate: 0, fixedRate: 0.02 };
    await seed('periodic-text', { ...right, periodicRate: '0' });
    await seed('fixed-text', { ...right, fixedRate: '0.02' });

    await fixLatePaymentFineRate(db);

    expect(await documents()).toStrictEqual({
      'periodic-text': charged('periodic-text', fine),
      'fixed-text': charged('fixed-text', fine),
    });
  });
});
