/** A date typed as YYYY, YYYY-MM or YYYY-MM-DD, padded to a day: what the browser's day picker opens on. */
export const pickerDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : /^\d{4}-\d{2}$/.test(v) ? `${v}-01` : /^\d{4}$/.test(v) ? `${v}-01-01` : "";
