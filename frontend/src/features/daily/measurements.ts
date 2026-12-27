import type { BodyMeasure, SleepLog, Snapshot, Vital, Weight } from '../../api/types';

export type DisplayMeasurement<T> = T & { measurementSource?: string };

function historicalHours(value: unknown): number | null {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const hours = Number(value);
  return Number.isFinite(hours) ? hours : null;
}

/** Read legacy measurements in place. Projected IDs are only used for display. */
export function dailyMeasurements(data: Snapshot | null): {
  weights: DisplayMeasurement<Weight>[];
  body: DisplayMeasurement<BodyMeasure>[];
  sleepLogs: DisplayMeasurement<SleepLog>[];
  vitals: Vital[];
} {
  const weights = data?.weights ?? [];
  const body = data?.body ?? [];
  const days = data?.dietDays ?? [];
  const migratedWaists = new Set(body.filter((row) => Number.isFinite(row.waist)).map((row) => row.id));
  const historicDiet = '饮食历史记录';
  const historicWeights: DisplayMeasurement<Weight>[] = days.flatMap((day) =>
    Number.isFinite(day.morningWeight) ? [{
      id: 'diet-weight:' + day.id, date: day.date, kg: day.morningWeight, tag: 'morning', waist: null,
      note: day.weightNote, measurementSource: historicDiet,
      bodyFat: null, muscle: null, bmi: null, visceralFat: null, bmr: null, bone: null,
    }] : []);
  const historicWaists: DisplayMeasurement<BodyMeasure>[] = [
    ...weights.flatMap((row) => Number.isFinite(row.waist) && !migratedWaists.has('b-' + row.id) ? [{
      id: 'weight-waist:' + row.id, date: row.date, waist: row.waist, chest: null, hip: null,
      note: row.note, createdAt: 0, measurementSource: '体重历史记录',
    }] : []),
    ...days.flatMap((day) => Number.isFinite(day.waist) ? [{
      id: 'diet-waist:' + day.id, date: day.date, waist: day.waist, chest: null, hip: null,
      note: day.weightNote, createdAt: day.createdAt, measurementSource: historicDiet,
    }] : []),
  ];
  const historicSleep = days.flatMap((day) => {
    const hours = historicalHours(day.sleep);
    return hours === null ? [] : [{
      id: 'diet-sleep:' + day.id, date: day.date, hours, minutes: null, score: null,
      bedtime: '', wake: '', source: historicDiet, note: '', createdAt: day.createdAt, measurementSource: historicDiet,
    }];
  });
  return {
    weights: [...weights, ...historicWeights],
    body: [...body, ...historicWaists],
    sleepLogs: [...(data?.sleepLogs ?? []), ...historicSleep],
    vitals: data?.vitals ?? [],
  };
}

export function morningWeightPoints(weights: Weight[]) {
  return weights
    .filter((row): row is Weight & { kg: number } => row.tag === 'morning' && Number.isFinite(row.kg))
    .map((row) => ({ date: row.date, value: row.kg }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
