import { getMetadataStorage } from '@/packages/clients/class-validator';

export type DateCalendarCheck = {
  checked: string[];
  missing: string[];
};

type StoredValidation = {
  target: { name: string };
  propertyName: string;
  name?: string;
  constraints: unknown[];
};

const CIVIL_DATE_SOURCE = '^\\d{4}-\\d{2}-\\d{2}$';

// ponytail: reads the private validationMetadatas map of the class-validator 0.15.1 MetadataStorage, the only place that holds the nested classes that are not exported; a class-validator version that renames it breaks C3 loudly, never a false green.
const storedValidationsByTarget = (): StoredValidation[][] => {
  const storage = getMetadataStorage() as unknown as {
    validationMetadatas: Map<unknown, StoredValidation[]>;
  };
  return Array.from(storage.validationMetadatas.values());
};

export function checkDateCalendar(): DateCalendarCheck {
  const fields = new Map<string, StoredValidation[]>();
  for (const validations of storedValidationsByTarget()) {
    for (const validation of validations) {
      const field = `${validation.target.name}.${validation.propertyName}`;
      fields.set(field, [...(fields.get(field) ?? []), validation]);
    }
  }

  const checked: string[] = [];
  const missing: string[] = [];
  for (const [field, validations] of fields) {
    const isDate = validations.some(
      (validation) =>
        validation.name === 'matches' &&
        (validation.constraints[0] as RegExp | undefined)?.source ===
          CIVIL_DATE_SOURCE,
    );
    if (!isDate) continue;

    checked.push(field);
    const strict = validations.some(
      (validation) =>
        validation.name === 'isIso8601' &&
        (validation.constraints[0] as { strict?: boolean } | undefined)
          ?.strict === true,
    );
    if (!strict) missing.push(field);
  }
  return { checked, missing };
}
