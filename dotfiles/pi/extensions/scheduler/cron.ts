// Minimal, zero-dependency 5-field cron parser (minute hour day-of-month month day-of-week).
// Supports `*`, `*/step`, `n`, `a-b`, `a-b/step`, and comma-separated lists.

export interface CronSchedule {
	minutes: Set<number>;
	hours: Set<number>;
	daysOfMonth: Set<number>;
	months: Set<number>;
	daysOfWeek: Set<number>;
	domWildcard: boolean;
	dowWildcard: boolean;
}

function parseField(field: string, min: number, max: number, normalizeDow = false): Set<number> {
	const result = new Set<number>();
	const parts = field.split(",");
	for (const rawPart of parts) {
		const part = rawPart.trim();
		if (!part) throw new Error(`Empty cron segment in "${field}"`);

		const [rangePart, stepPart] = part.split("/");
		const step = stepPart !== undefined ? Number(stepPart) : 1;
		if (!Number.isInteger(step) || step <= 0) {
			throw new Error(`Invalid cron step "${stepPart}" in "${field}"`);
		}

		let start: number;
		let end: number;

		if (rangePart === "*") {
			start = min;
			end = max;
		} else if (rangePart.includes("-")) {
			const [s, e] = rangePart.split("-").map(Number);
			if (!Number.isInteger(s) || !Number.isInteger(e) || s < min || e > max || s > e) {
				throw new Error(`Invalid cron range "${rangePart}" in "${field}" (allowed ${min}-${max})`);
			}
			start = s;
			end = e;
		} else {
			const n = Number(rangePart);
			if (!Number.isInteger(n) || n < min || n > max) {
				throw new Error(`Invalid cron value "${rangePart}" in "${field}" (allowed ${min}-${max})`);
			}
			start = n;
			end = stepPart !== undefined ? max : n;
		}

		for (let v = start; v <= end; v += step) {
			result.add(normalizeDow && v === 7 ? 0 : v);
		}
	}
	if (result.size === 0) throw new Error(`Cron field "${field}" matched no values`);
	return result;
}

export function parseCron(expr: string): CronSchedule {
	const fields = expr.trim().split(/\s+/);
	if (fields.length !== 5) {
		throw new Error(`Cron expression must have 5 fields (min hour dom month dow), got ${fields.length}: "${expr}"`);
	}
	const [minF, hourF, domF, monF, dowF] = fields;
	return {
		minutes: parseField(minF, 0, 59),
		hours: parseField(hourF, 0, 23),
		daysOfMonth: parseField(domF, 1, 31),
		months: parseField(monF, 1, 12),
		daysOfWeek: parseField(dowF, 0, 7, true),
		domWildcard: domF === "*",
		dowWildcard: dowF === "*",
	};
}

/**
 * Compute the next UTC/local timestamp (ms) strictly after `afterMs` matching `expr`.
 * Uses local system timezone (matching `time.timeZone` on NixOS).
 */
export function nextCronRun(expr: string, afterMs = Date.now()): number {
	const sched = parseCron(expr);
	// Start at the next whole minute
	const d = new Date(afterMs);
	d.setSeconds(0, 0);
	d.setMinutes(d.getMinutes() + 1);

	// Search up to 4 years ahead
	const limit = afterMs + 4 * 366 * 24 * 60 * 60 * 1000;
	while (d.getTime() <= limit) {
		const month = d.getMonth() + 1;
		if (!sched.months.has(month)) {
			d.setMonth(d.getMonth() + 1, 1);
			d.setHours(0, 0, 0, 0);
			continue;
		}

		const dom = d.getDate();
		const dow = d.getDay();
		const dayMatch =
			sched.domWildcard && sched.dowWildcard
				? true
				: sched.domWildcard
					? sched.daysOfWeek.has(dow)
					: sched.dowWildcard
						? sched.daysOfMonth.has(dom)
						: sched.daysOfMonth.has(dom) || sched.daysOfWeek.has(dow);

		if (!dayMatch) {
			d.setDate(d.getDate() + 1);
			d.setHours(0, 0, 0, 0);
			continue;
		}

		if (!sched.hours.has(d.getHours())) {
			d.setHours(d.getHours() + 1, 0, 0, 0);
			continue;
		}

		if (!sched.minutes.has(d.getMinutes())) {
			d.setMinutes(d.getMinutes() + 1, 0, 0);
			continue;
		}

		return d.getTime();
	}

	throw new Error(`Cron expression "${expr}" did not match any date within 4 years`);
}
