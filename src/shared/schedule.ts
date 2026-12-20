export type WeekdayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export type ScheduleChannel = 'email' | 'linkedin_message' | 'linkedin_invite';

export interface SendSchedule {
  enabled: boolean;
  timezone: string;
  startHour: number;
  endHour: number;
  applyEmail: boolean;
  applyLinkedinMessage: boolean;
  applyLinkedinActivity: boolean;
  mon: boolean;
  tue: boolean;
  wed: boolean;
  thu: boolean;
  fri: boolean;
  sat: boolean;
  sun: boolean;
}

export const WEEKDAYS_SV: ReadonlyArray<{ key: WeekdayKey; short: string; label: string }> = [
  { key: 'mon', short: 'Mån', label: 'Måndag' },
  { key: 'tue', short: 'Tis', label: 'Tisdag' },
  { key: 'wed', short: 'Ons', label: 'Onsdag' },
  { key: 'thu', short: 'Tor', label: 'Torsdag' },
  { key: 'fri', short: 'Fre', label: 'Fredag' },
  { key: 'sat', short: 'Lör', label: 'Lördag' },
  { key: 'sun', short: 'Sön', label: 'Söndag' },
];

export const DEFAULT_SEND_SCHEDULE: SendSchedule = {
  enabled: true,
  timezone: 'Europe/Stockholm',
  startHour: 8,
  endHour: 16,
  applyEmail: true,
  applyLinkedinMessage: true,
  applyLinkedinActivity: true,
  mon: true,
  tue: true,
  wed: true,
  thu: true,
  fri: true,
  sat: false,
  sun: false,
};

export const TIMEZONE_OPTIONS = [
  { value: 'Europe/Stockholm', label: 'Sverige (Europe/Stockholm)' },
  { value: 'Europe/Copenhagen', label: 'Danmark (Europe/Copenhagen)' },
  { value: 'Europe/Oslo', label: 'Norge (Europe/Oslo)' },
  { value: 'Europe/Helsinki', label: 'Finland (Europe/Helsinki)' },
  { value: 'Europe/London', label: 'Storbritannien (Europe/London)' },
  { value: 'UTC', label: 'UTC' },
] as const;

const JS_DAY_TO_KEY: ReadonlyArray<WeekdayKey> = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const SHORT_EN_TO_KEY: Record<string, WeekdayKey> = {
  mon: 'mon',
  tue: 'tue',
  wed: 'wed',
  thu: 'thu',
  fri: 'fri',
  sat: 'sat',
  sun: 'sun',
};

const KEY_TO_INDEX: Record<WeekdayKey, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
};

const KEY_TO_LABEL_SV: Record<WeekdayKey, string> = {
  mon: 'måndag',
  tue: 'tisdag',
  wed: 'onsdag',
  thu: 'torsdag',
  fri: 'fredag',
  sat: 'lördag',
  sun: 'söndag',
};

export function padHour(hour: number): string {
  return `${String(Math.max(0, Math.min(24, Math.floor(hour)))).padStart(2, '0')}:00`;
}

export function isValidTimezone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function sanitizeSchedule(raw: unknown): SendSchedule {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SEND_SCHEDULE };
  }
  const obj = raw as Record<string, unknown>;
  const startRaw = typeof obj.startHour === 'number' && Number.isInteger(obj.startHour) ? obj.startHour : 8;
  const endRaw = typeof obj.endHour === 'number' && Number.isInteger(obj.endHour) ? obj.endHour : 16;
  const startHour = Math.max(0, Math.min(23, startRaw));
  const endHour = Math.max(startHour + 1, Math.min(24, endRaw));
  const tz = typeof obj.timezone === 'string' && isValidTimezone(obj.timezone)
    ? obj.timezone
    : DEFAULT_SEND_SCHEDULE.timezone;

  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_SEND_SCHEDULE.enabled,
    timezone: tz,
    startHour,
    endHour,
    applyEmail: typeof obj.applyEmail === 'boolean' ? obj.applyEmail : DEFAULT_SEND_SCHEDULE.applyEmail,
    applyLinkedinMessage:
      typeof obj.applyLinkedinMessage === 'boolean'
        ? obj.applyLinkedinMessage
        : DEFAULT_SEND_SCHEDULE.applyLinkedinMessage,
    applyLinkedinActivity:
      typeof obj.applyLinkedinActivity === 'boolean'
        ? obj.applyLinkedinActivity
        : DEFAULT_SEND_SCHEDULE.applyLinkedinActivity,
    mon: typeof obj.mon === 'boolean' ? obj.mon : DEFAULT_SEND_SCHEDULE.mon,
    tue: typeof obj.tue === 'boolean' ? obj.tue : DEFAULT_SEND_SCHEDULE.tue,
    wed: typeof obj.wed === 'boolean' ? obj.wed : DEFAULT_SEND_SCHEDULE.wed,
    thu: typeof obj.thu === 'boolean' ? obj.thu : DEFAULT_SEND_SCHEDULE.thu,
    fri: typeof obj.fri === 'boolean' ? obj.fri : DEFAULT_SEND_SCHEDULE.fri,
    sat: typeof obj.sat === 'boolean' ? obj.sat : DEFAULT_SEND_SCHEDULE.sat,
    sun: typeof obj.sun === 'boolean' ? obj.sun : DEFAULT_SEND_SCHEDULE.sun,
  };
}

export function isScheduleAppliedToChannel(schedule: SendSchedule, channel: ScheduleChannel): boolean {
  if (!schedule.enabled) return false;
  if (channel === 'email') return schedule.applyEmail;
  if (channel === 'linkedin_message') return schedule.applyLinkedinMessage;
  return schedule.applyLinkedinActivity;
}

export function getLocalTimeParts(
  date: Date,
  timezone: string
): { dayKey: WeekdayKey; hour: number; minute: number; timeLabel: string; dayLabelSv: string } {
  const safeTz = isValidTimezone(timezone) ? timezone : 'Europe/Stockholm';
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: safeTz,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(date);
  const weekdayRaw = (parts.find((p) => p.type === 'weekday')?.value || 'mon').toLowerCase().slice(0, 3);
  const hourRaw = Number(parts.find((p) => p.type === 'hour')?.value || '0');
  const minuteRaw = Number(parts.find((p) => p.type === 'minute')?.value || '0');
  const dayKey = SHORT_EN_TO_KEY[weekdayRaw] || 'mon';
  const hour = Number.isFinite(hourRaw) ? hourRaw % 24 : 0;
  const minute = Number.isFinite(minuteRaw) ? minuteRaw : 0;
  const timeLabel = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  return {
    dayKey,
    hour,
    minute,
    timeLabel,
    dayLabelSv: KEY_TO_LABEL_SV[dayKey],
  };
}

export function formatAllowedDaysSummary(schedule: SendSchedule): string {
  const active = WEEKDAYS_SV.filter((d) => schedule[d.key]);
  if (active.length === 0) return 'Inga dagar valda';
  if (
    schedule.mon &&
    schedule.tue &&
    schedule.wed &&
    schedule.thu &&
    schedule.fri &&
    !schedule.sat &&
    !schedule.sun
  ) {
    return 'Mån–Fre';
  }
  if (active.length === 7) return 'Alla dagar';
  return active.map((d) => d.short).join(', ');
}

export function findNextAllowedWindowLabel(
  schedule: SendSchedule,
  now: Date = new Date()
): string | null {
  const local = getLocalTimeParts(now, schedule.timezone);
  const currentMinutes = local.hour * 60 + local.minute;
  const startMinutes = schedule.startHour * 60;
  const todayIndex = KEY_TO_INDEX[local.dayKey];

  if (schedule[local.dayKey] && currentMinutes < startMinutes) {
    return `idag kl ${padHour(schedule.startHour)}`;
  }

  for (let offset = 1; offset <= 7; offset += 1) {
    const candidateKey = JS_DAY_TO_KEY[(todayIndex + offset) % 7];
    if (schedule[candidateKey]) {
      const dayText = offset === 1 ? 'imorgon' : `på ${KEY_TO_LABEL_SV[candidateKey]}`;
      return `${dayText} kl ${padHour(schedule.startHour)}`;
    }
  }

  return null;
}

export interface ScheduleEvaluation {
  allowed: boolean;
  enforced: boolean;
  currentTimeLabel: string;
  currentDayLabel: string;
  nextWindowLabel: string | null;
  reason: string | null;
}

export function evaluateSendSchedule(
  schedule: SendSchedule,
  channel: ScheduleChannel,
  now: Date = new Date()
): ScheduleEvaluation {
  const local = getLocalTimeParts(now, schedule.timezone);
  const enforced = isScheduleAppliedToChannel(schedule, channel);

  if (!enforced) {
    return {
      allowed: true,
      enforced: false,
      currentTimeLabel: local.timeLabel,
      currentDayLabel: local.dayLabelSv,
      nextWindowLabel: null,
      reason: null,
    };
  }

  const currentMinutes = local.hour * 60 + local.minute;
  const startMinutes = schedule.startHour * 60;
  const endMinutes = schedule.endHour * 60;
  const dayAllowed = Boolean(schedule[local.dayKey]);
  const hourAllowed = currentMinutes >= startMinutes && currentMinutes < endMinutes;

  if (dayAllowed && hourAllowed) {
    return {
      allowed: true,
      enforced: true,
      currentTimeLabel: local.timeLabel,
      currentDayLabel: local.dayLabelSv,
      nextWindowLabel: null,
      reason: null,
    };
  }

  const nextWindowLabel = findNextAllowedWindowLabel(schedule, now);
  const channelText =
    channel === 'email'
      ? 'E-postutskick'
      : channel === 'linkedin_message'
      ? 'LinkedIn-meddelanden'
      : 'LinkedIn-aktivitet';
  const daysSummary = formatAllowedDaysSummary(schedule);
  const windowText = `${daysSummary} kl ${padHour(schedule.startHour)}–${padHour(schedule.endHour)}`;

  const reason = nextWindowLabel
    ? `${channelText} är spärrat just nu (${local.dayLabelSv} ${local.timeLabel}). Tillåtet ${windowText}. Nästa tillåtna tillfälle är ${nextWindowLabel}.`
    : `${channelText} är spärrat eftersom inga aktiva dagar är valda i utskicksschemat.`;

  return {
    allowed: false,
    enforced: true,
    currentTimeLabel: local.timeLabel,
    currentDayLabel: local.dayLabelSv,
    nextWindowLabel,
    reason,
  };
}
