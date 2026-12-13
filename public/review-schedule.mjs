// 首次独立答对后，在当地日历的第 1、3、5、7 天复习。按自然日算，跨夏令时也不会偏移一小时。
const offsets = [0, 1, 3, 5, 7];
const timestamp = value => Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
const reviewable = row => row?.part === 'reading' || row?.part === 'listening';

function dayAfter(time, days) {
  const local = new Date(time);
  local.setDate(local.getDate() + days);
  return local.setHours(0, 0, 0, 0);
}

export function nextReviewDue(row) {
  const review = row?.review;
  if (!reviewable(row) || row.done !== true || !review) return null;
  const {anchor, lastAt, stage} = review;
  if (!Number.isInteger(stage) || stage < 1 || stage >= offsets.length ||
      !timestamp(anchor) || !timestamp(lastAt) || lastAt < anchor) return null;
  // 晚了几天才复习时，一次只算一轮，不能同一天连点几次就显示全部完成。
  const due = Math.max(dayAfter(anchor, offsets[stage]), dayAfter(lastAt, 1));
  return Number.isFinite(due) ? due : null;
}

export function isReviewDue(row, now = Date.now()) {
  if (!reviewable(row)) return false;
  if (row.done === false) return true;
  const due = nextReviewDue(row);
  return due !== null && due <= now;
}

// 整卷与听力模考能修正上次错选，但不能增加独立重练次数、跳过复习日或把今天的任务推迟。
export function reviewAfterExam(previous, correct, choice, at = Date.now()) {
  if (!previous) return undefined;
  if (typeof correct !== 'boolean' || typeof choice !== 'string' ||
      !(choice === '' && !correct || /^[A-Z]$/.test(choice)) || !timestamp(at)) {
    throw new TypeError('考试订正信息无效');
  }
  if (!correct) return {...previous, choice, stage:0, anchor:0, lastAt:at};
  if (Number.isInteger(previous.stage) && previous.stage > 0 && previous.stage <= offsets.length &&
      timestamp(previous.anchor) && timestamp(previous.lastAt) &&
      previous.anchor <= previous.lastAt && previous.lastAt <= at) return {...previous, choice};
  // 答错后重新答对，起算日期和最近练习日期要一起更新，否则下一次复习会被判作无效。
  return {...previous, choice, stage:1, anchor:at, lastAt:at};
}

// 只更新独立练习的状态。保留首次漏答/误选和原卷分数，答错后重新开始一轮。
export function gradeReview(row, choice, key, now = Date.now()) {
  if (!reviewable(row) || typeof choice !== 'string' || !/^[A-Z]$/.test(choice) ||
      typeof key !== 'string' || !/^[A-Z]$/.test(key) || !timestamp(now)) {
    throw new TypeError('错题作答信息无效');
  }
  const previous = row.review;
  const done = choice === key;
  const priorAttempts = previous?.attempts;
  const attempts = Number.isSafeInteger(priorAttempts) && priorAttempts > 0
    ? Math.min(priorAttempts + 1, Number.MAX_SAFE_INTEGER) : 1;
  let anchor = done ? now : 0;
  let stage = done ? 1 : 0;
  if (done && row.done && previous && timestamp(previous.anchor) && previous.anchor <= now) {
    const due = nextReviewDue(row);
    if (due !== null || previous.stage === offsets.length) {
      anchor = previous.anchor;
      stage = previous.stage + (due !== null && now >= due ? 1 : 0);
    }
  }
  return {...row, done, review:{attempts, lastAt:now, choice, anchor, stage}};
}

// 仅扫描阅读列表的旧入口仍需要排除听力记录。
export const nextReadingDue = row => row?.part === 'reading' ? nextReviewDue(row) : null;
export const isReadingDue = (row, now) => row?.part === 'reading' && isReviewDue(row, now);
