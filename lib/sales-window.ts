import { formatInTimeZone } from 'date-fns-tz';
import { validZone } from './crm-policy';
import { dayKey, localDate } from './time';
import { clockIn } from './entry-time';

type ZoneInput = {
  contactTimezone?: string | null;
  city?: string | null;
  countryCode?: string | null;
  country?: string | null;
};
type ZoneMatch = { timezone: string | null; basis: 'CONFIRMED' | 'CITY' | 'UNKNOWN' };

// Never map an entire country to its capital, nor accept an unqualified ambiguous city name.
const countries: Record<string, string> = {
  australia: 'AU',
  澳大利亚: 'AU',
  澳洲: 'AU',
  'united states': 'US',
  'united states of america': 'US',
  usa: 'US',
  美国: 'US',
  canada: 'CA',
  加拿大: 'CA',
  'united kingdom': 'GB',
  uk: 'GB',
  英国: 'GB',
  france: 'FR',
  法国: 'FR',
  germany: 'DE',
  德国: 'DE',
  china: 'CN',
  中国: 'CN',
  japan: 'JP',
  日本: 'JP',
  spain: 'ES',
  西班牙: 'ES',
  india: 'IN',
  印度: 'IN',
  'new zealand': 'NZ',
  新西兰: 'NZ',
  indonesia: 'ID',
  印度尼西亚: 'ID',
  mexico: 'MX',
  墨西哥: 'MX',
  morocco: 'MA',
  摩洛哥: 'MA',
  'united arab emirates': 'AE',
  阿联酋: 'AE',
};
const cityZones: Record<string, Record<string, string>> = {
  AU: {
    sydney: 'Australia/Sydney',
    悉尼: 'Australia/Sydney',
    melbourne: 'Australia/Melbourne',
    墨尔本: 'Australia/Melbourne',
    perth: 'Australia/Perth',
    brisbane: 'Australia/Brisbane',
    adelaide: 'Australia/Adelaide',
    darwin: 'Australia/Darwin',
  },
  US: {
    'new york': 'America/New_York',
    'new york city': 'America/New_York',
    纽约: 'America/New_York',
    'los angeles': 'America/Los_Angeles',
    洛杉矶: 'America/Los_Angeles',
    'san francisco': 'America/Los_Angeles',
    seattle: 'America/Los_Angeles',
    chicago: 'America/Chicago',
    denver: 'America/Denver',
    phoenix: 'America/Phoenix',
    honolulu: 'Pacific/Honolulu',
    miami: 'America/New_York',
  },
  CA: { vancouver: 'America/Vancouver', toronto: 'America/Toronto', montreal: 'America/Toronto', calgary: 'America/Edmonton' },
  GB: { london: 'Europe/London', 伦敦: 'Europe/London', manchester: 'Europe/London' },
  FR: { paris: 'Europe/Paris', 巴黎: 'Europe/Paris', lyon: 'Europe/Paris', marseille: 'Europe/Paris' },
  DE: { berlin: 'Europe/Berlin', munich: 'Europe/Berlin', hamburg: 'Europe/Berlin' },
  CN: {
    beijing: 'Asia/Shanghai',
    shanghai: 'Asia/Shanghai',
    北京: 'Asia/Shanghai',
    上海: 'Asia/Shanghai',
    guangzhou: 'Asia/Shanghai',
  },
  JP: { tokyo: 'Asia/Tokyo', 东京: 'Asia/Tokyo', osaka: 'Asia/Tokyo' },
  ES: { madrid: 'Europe/Madrid', barcelona: 'Europe/Madrid' },
  IN: { mumbai: 'Asia/Kolkata', delhi: 'Asia/Kolkata' },
  NZ: { auckland: 'Pacific/Auckland' },
  ID: { jakarta: 'Asia/Jakarta' },
  MX: { 'mexico city': 'America/Mexico_City' },
  MA: { casablanca: 'Africa/Casablanca' },
  AE: { dubai: 'Asia/Dubai' },
};
export function confirmedZone(c: ZoneInput): ZoneMatch {
  if (c.contactTimezone && validZone(c.contactTimezone)) return { timezone: c.contactTimezone, basis: 'CONFIRMED' };
  const city = c.city?.trim().toLowerCase() || '';
  const country = c.country?.trim().toLowerCase() || '';
  const code = c.countryCode?.trim().toUpperCase() || countries[country] || country.toUpperCase();
  const match = cityZones[code]?.[city];
  return typeof match === 'string' && validZone(match)
    ? { timezone: match, basis: 'CITY' }
    : { timezone: null, basis: 'UNKNOWN' };
}

type Person = ZoneInput & {
  leadGrade?: string;
  aiIntent?: string;
  bestReplyQuality?: string;
  stage?: string;
  whatsappOptInStatus?: string;
  outreachState?: string;
  crmChannels?: { blocked: boolean }[];
};

/** Sales scheduling aid, not a conversion prediction. Only use an explicit IANA zone.
 * Tomorrow's offset is looked up separately (including DST transitions). */
export function salesWindow(c: Person, now: Date) {
  const { timezone: zone, basis } = confirmedZone(c);
  if (!zone) return null;
  const { weekday, hour } = clockIn(now, zone);
  const today = dayKey(now, zone);
  const open = weekday < 5 && hour >= 9 && hour < 17;
  const nextStart = () => {
    let day = Date.parse(today) + (hour < 9 ? 0 : 86400000);
    while ([0, 6].includes(new Date(day).getUTCDay())) day += 86400000;
    return localDate(new Date(day).toISOString().slice(0, 10) + 'T09:00', zone);
  };
  const start = nextStart();
  const eligible =
    !['INVALID', 'LOST', 'PAUSED'].includes(c.stage || '') &&
    c.whatsappOptInStatus !== 'OPTED_OUT' &&
    c.outreachState !== 'STOPPED' &&
    c.bestReplyQuality !== 'REJECT' &&
    !c.crmChannels?.some((x) => x.blocked);
  const reason =
    c.leadGrade === 'A'
      ? 'A级表单'
      : c.bestReplyQuality === 'HIGH'
        ? '回复有采购信号'
        : c.stage === 'QUOTED'
          ? '已报价'
          : c.aiIntent === 'HIGH'
            ? '意向评级高'
            : '';
  return {
    zone,
    basis,
    now: formatInTimeZone(now, zone, 'MM/dd HH:mm'),
    beijing: formatInTimeZone(now, 'Asia/Shanghai', 'MM/dd HH:mm'),
    dayDifference: (Date.parse(today) - Date.parse(dayKey(now, 'Asia/Shanghai'))) / 86400000,
    nextLocal: formatInTimeZone(start, zone, 'MM/dd HH:mm'),
    nextBeijing: formatInTimeZone(start, 'Asia/Shanghai', 'MM/dd HH:mm'),
    open,
    eligible,
    reason: eligible ? reason : '',
  };
}
