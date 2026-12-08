import { Firestore } from 'firebase-admin/firestore';
import copyPeriodicRate from './006-copy-financial-indicator-periodic-rate';
import removeAliquota from './007-remove-financial-indicator-aliquota';
import { firestoreEmulator } from '@/test/support/firestore-emulator';

jest.setTimeout(60_000);

let db: Firestore;

beforeAll(async () => {
  db = await firestoreEmulator.connect();
});
beforeEach(() => firestoreEmulator.clear());
afterAll(() => db.terminate());

const indicators = () => db.collection('Financial_Indicator');

const seed = (id: string, rates: Record<string, unknown>) =>
  indicators()
    .doc(id)
    .set({ id, ...rates });

const documents = async () =>
  Object.fromEntries(
    (await indicators().get()).docs.map((doc) => [doc.id, doc.data()]),
  );

describe('007-remove-financial-indicator-aliquota migration', () => {
  it('[C1] deletes aliquota from a document with a finite numeric periodicRate and keeps the rest, and leaves a document without a finite numeric periodicRate or without aliquota as it was', async () => {
    await seed('to-clean', {
      name: 'SELIC',
      aliquota: 0.145,
      periodicRate: 0.145,
      fixedRate: 0,
    });
    await seed('no-rate', { aliquota: 0.1 });
    await seed('text-rate', { aliquota: 0.1, periodicRate: '0.1' });
    await seed('nan-rate', { aliquota: 0.1, periodicRate: Number.NaN });
    await seed('infinite-rate', {
      aliquota: 0.1,
      periodicRate: Number.POSITIVE_INFINITY,
    });
    await seed('no-aliquota', { name: 'CDI', periodicRate: 0.1475 });

    await removeAliquota(db);

    expect(await documents()).toStrictEqual({
      'to-clean': {
        id: 'to-clean',
        name: 'SELIC',
        periodicRate: 0.145,
        fixedRate: 0,
      },
      'no-rate': { id: 'no-rate', aliquota: 0.1 },
      'text-rate': { id: 'text-rate', aliquota: 0.1, periodicRate: '0.1' },
      'nan-rate': { id: 'nan-rate', aliquota: 0.1, periodicRate: Number.NaN },
      'infinite-rate': {
        id: 'infinite-rate',
        aliquota: 0.1,
        periodicRate: Number.POSITIVE_INFINITY,
      },
      'no-aliquota': { id: 'no-aliquota', name: 'CDI', periodicRate: 0.1475 },
    });
  });

  it('[C1] does not fail on an empty collection, and running it twice leaves the same result', async () => {
    await expect(removeAliquota(db)).resolves.toBeUndefined();
    expect(await documents()).toStrictEqual({});

    await seed('selic', { aliquota: 0.145, periodicRate: 0.145 });
    await seed('iof', { aliquota: 0.000082, periodicRate: 0.000082 });

    await removeAliquota(db);
    await removeAliquota(db);

    expect(await documents()).toStrictEqual({
      selic: { id: 'selic', periodicRate: 0.145 },
      iof: { id: 'iof', periodicRate: 0.000082 },
    });
  });

  it('[C1] running 006 and then 007 on a document with only aliquota leaves only periodicRate with its value', async () => {
    await seed('selic', { aliquota: 0.145 });

    await copyPeriodicRate(db);
    await removeAliquota(db);

    expect(await documents()).toStrictEqual({
      selic: { id: 'selic', periodicRate: 0.145 },
    });
  });
});
