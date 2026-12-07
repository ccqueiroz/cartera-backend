import {
  IsISO8601,
  Matches,
  Type,
  ValidateNested,
} from '@/packages/clients/class-validator';
import { checkDateCalendar } from './date-calendar-check';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

class CalendarlessSample {
  @Matches(DATE)
  startsAt!: string;
}

class LooseSample {
  @IsISO8601()
  @Matches(DATE)
  startsAt!: string;
}

class NestedSample {
  @Matches(DATE)
  dueDate!: string;
}

class StrictSample {
  @IsISO8601({ strict: true })
  @Matches(DATE)
  startsAt!: string;

  @ValidateNested()
  @Type(() => NestedSample)
  item!: NestedSample;
}

describe('date calendar check', () => {
  it('[C2] flags a date regex without the strict calendar check, nested classes included', () => {
    expect(checkDateCalendar()).toStrictEqual({
      checked: [
        `${CalendarlessSample.name}.startsAt`,
        `${LooseSample.name}.startsAt`,
        `${NestedSample.name}.dueDate`,
        `${StrictSample.name}.startsAt`,
      ],
      missing: [
        `${CalendarlessSample.name}.startsAt`,
        `${LooseSample.name}.startsAt`,
        `${NestedSample.name}.dueDate`,
      ],
    });
  });
});
