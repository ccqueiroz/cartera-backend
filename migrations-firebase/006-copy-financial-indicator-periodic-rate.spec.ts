import { Firestore } from 'firebase-admin/firestore';
import copyPeriodicRate from './006-copy-financial-indicator-periodic-rate';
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

describe('006-copy-financial-indicator-periodic-rate migration', () => {
  it('[C11] copies aliquota to periodicRate and keeps aliquota, and leaves a document with periodicRate or without a finite numeric aliquota as it was', async () => {
    await seed('to-copy', { aliquota: 0.145 });
    await seed('copied', { aliquota: 0.1, periodicRate: 0.2 });
    await seed('text-rate', { aliquota: '0.1' });
    await seed('nan-rate', { aliquota: Number.NaN });
    await seed('no-rate', {});

    await copyPeriodicRate(db);

    expect(await documents()).toEqual({
      'to-copy': { id: 'to-copy', aliquota: 0.145, periodicRate: 0.145 },
      copied: { id: 'copied', aliquota: 0.1, periodicRate: 0.2 },
      'text-rate': { id: 'text-rate', aliquota: '0.1' },
      'nan-rate': { id: 'nan-rate', aliquota: Number.NaN },
      'no-rate': { id: 'no-rate' },
    });
  });

  it('[C11] running it twice leaves each document with aliquota and periodicRate of the same value', async () => {
    await seed('selic', { aliquota: 0.145 });
    await seed('iof', { aliquota: 0.000082 });

    await copyPeriodicRate(db);
    await copyPeriodicRate(db);

    expect(await documents()).toEqual({
      selic: { id: 'selic', aliquota: 0.145, periodicRate: 0.145 },
      iof: { id: 'iof', aliquota: 0.000082, periodicRate: 0.000082 },
    });
  });

  it('[C11] an empty collection does not fail and stays empty', async () => {
    await expect(copyPeriodicRate(db)).resolves.toBeUndefined();
    expect(await documents()).toEqual({});
  });
});
