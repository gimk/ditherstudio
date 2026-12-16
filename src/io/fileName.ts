/** Export file names: `ascii-<yyyymmdd-hhmm>.<ext>`, in local time. */
export function exportFileName(ext: string, date: Date = new Date()): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  const stamp = `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}`;
  return `ascii-${stamp}.${ext.replace(/^\./, '')}`;
}
