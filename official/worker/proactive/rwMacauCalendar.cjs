'use strict';
// Generic43.1 source map copied ONLY from macauHolidays.js7-51.
// Scheduling calendar, not a claim about a member's occupation or personal day off.
// No source entrypoint/private state/config/prompt is imported or executed.
const MACAU_BANK_HOLIDAYS=Object.freeze({
  // === 2026 年澳門銀行假期 (20 天) ===
  '2026-01-01': '元旦',
  '2026-02-17': '農曆正月初一',
  '2026-02-18': '農曆正月初二',
  '2026-02-19': '農曆正月初三',
  '2026-04-03': '耶穌受難日',
  '2026-04-06': '復活節前日的補假',
  '2026-04-07': '清明節的補假',
  '2026-05-01': '勞動節',
  '2026-05-25': '佛誕節的補假',
  '2026-06-19': '端午節',
  '2026-09-28': '中秋節翌日的補假',
  '2026-10-01': '中華人民共和國國慶日',
  '2026-10-02': '國慶日翌日',
  '2026-10-19': '重陽節的補假',
  '2026-11-02': '追思節',
  '2026-12-08': '聖母無原罪瞻禮',
  '2026-12-21': '澳門特別行政區成立紀念日的補假',
  '2026-12-22': '冬至',
  '2026-12-24': '聖誕節前日',
  '2026-12-25': '聖誕節',

  // === 2027 年澳門銀行假期 (20 天) ===
  '2027-01-01': '元旦',
  '2027-02-08': '農曆正月初三',
  '2027-02-09': '農曆正月初一的補假',
  '2027-02-10': '農曆正月初二的補假',
  '2027-03-26': '耶穌受難日',
  '2027-03-29': '復活節前日的補假',
  '2027-04-05': '清明節',
  '2027-05-03': '勞動節的補假',
  '2027-05-13': '佛誕節',
  '2027-06-09': '端午節',
  '2027-09-16': '中秋節翌日',
  '2027-10-01': '中華人民共和國國慶日',
  '2027-10-04': '國慶日翌日的補假',
  '2027-10-08': '重陽節',
  '2027-11-02': '追思節',
  '2027-12-08': '聖母無原罪瞻禮',
  '2027-12-20': '澳門特別行政區成立紀念日',
  '2027-12-22': '冬至',
  '2027-12-24': '聖誕節前日',
  '2027-12-27': '聖誕節的補假'
});

function baselineMacauCalendar(now=Date.now()){
 if(!Number.isSafeInteger(now)||!Number.isFinite(new Date(now).getTime()))throw Object.assign(Error('RW_CLOCK_INVALID'),{code:'RW_CLOCK_INVALID'});
 // Source70-84: retain fixedUTC+8 and07:00 cycle; do not silently use host time.
 const local=new Date(now+8*3600000),hours=local.getUTCHours(),minutes=local.getUTCMinutes(),day=local.getUTCDay(),date=local.toISOString().slice(0,10),isWeekend=day===0||day===6,bankHolidayName=MACAU_BANK_HOLIDAYS[date]||null;
 return Object.freeze({authority:'rw_macau_bank_baseline',timeZone:'Asia/Macau',hours,minutes,day,date,isWeekend,isBankHoliday:Boolean(bankHolidayName),bankHolidayName,isOffDay:isWeekend||Boolean(bankHolidayName),currentDateStr:new Date(local.getTime()-7*3600000).toISOString().slice(0,10),sourceYearCovered:local.getUTCFullYear()===2026||local.getUTCFullYear()===2027});
}
module.exports={baselineMacauCalendar};
