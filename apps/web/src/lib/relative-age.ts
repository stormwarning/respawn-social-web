const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
// Feed ages are approximate by design, so months and years use flat averages
// rather than walking the calendar.
const MONTH = 30 * DAY
const YEAR = 365 * DAY

/** Compact age: "just now", "5m", "3h", "2d", "7mo", "1y". */
export function relativeAge(iso: string, now = Date.now()): string {
	const elapsed = now - new Date(iso).getTime()
	if (elapsed < MINUTE) return 'just now'
	if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`
	if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`
	if (elapsed < MONTH) return `${Math.floor(elapsed / DAY)}d`
	if (elapsed < YEAR) return `${Math.floor(elapsed / MONTH)}mo`
	return `${Math.floor(elapsed / YEAR)}y`
}
