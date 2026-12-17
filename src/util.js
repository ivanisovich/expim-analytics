export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.status = 400;
  }
}

/** Рубли → копейки (деньги в БД — целые копейки, без ошибок округления float). */
export const toKop = (rub) => Math.round(Number(rub) * 100);
/** Копейки → рубли для API. */
export const toRub = (kop) => (kop == null ? null : kop / 100);

export function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Сегодняшняя дата в часовом поясе сервера, YYYY-MM-DD. */
export const today = () => new Date().toLocaleDateString('sv-SE');
