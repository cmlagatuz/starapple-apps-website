import { ALL_FIELDS, URL_KEYS } from './system-schema.mjs';

export function validSystem(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  const keys = new Set([...ALL_FIELDS.map(([key]) => key), 'features', 'updates']);
  if (Object.keys(record).some(key => !keys.has(key))) return false;
  if (typeof record.name !== 'string' || !record.name.trim()) return false;
  for (const [key, , type, options] of ALL_FIELDS) {
    const value = record[key];
    if (typeof value !== 'string' || value.length > (type === 'textarea' ? 12000 : 2048)) return false;
    if (type === 'select' && !(key === 'dbType' && value === '') && !options.includes(value)) return false;
    if (URL_KEYS.includes(key) && value) {
      if (!URL.canParse(value) || !['http:', 'https:'].includes(new URL(value).protocol)) return false;
    }
  }
  return Array.isArray(record.features) && record.features.every(value => typeof value === 'string' && value.length <= 2048)
    && Array.isArray(record.updates) && record.updates.every(update => update && typeof update === 'object'
      && Object.keys(update).every(key => ['date','version','change'].includes(key))
      && ['date','version','change'].every(key => typeof update[key] === 'string' && update[key].length <= 12000));
}
