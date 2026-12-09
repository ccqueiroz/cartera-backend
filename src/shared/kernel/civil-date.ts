// Built once: creating a formatter per call costs about 50 times more.
const saoPauloFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
});

/** The civil date `YYYY-MM-DD` of an instant in the America/Sao_Paulo time zone. */
export function civilDateInSaoPaulo(instant: Date | string): string {
  // format() throws RangeError for an invalid date, so no bad instant becomes a date.
  return saoPauloFormatter.format(new Date(instant));
}
