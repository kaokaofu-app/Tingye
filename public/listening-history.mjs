// 同一题可能在整卷、分段精听和旧版历史里各有一份。读取时只接受本题真实存在的选项。
// -1 是交卷时确实漏答，草稿没有这个含义。异常值保持在原始存储里，避免读取页面就改掉旧记录。
export function validListeningChoice(question, value, allowBlank = false) {
  const count = question?.options?.length ?? question?.optionCount;
  return Number.isInteger(count) && count > 0 && Number.isInteger(value) &&
    value >= (allowBlank ? -1 : 0) && value < count;
}

export function draftOf(state, question) {
  const value = state?.drafts?.[question.id];
  return validListeningChoice(question, value) ? value : null;
}

export function checkedAnswer(question, entry) {
  if (!validListeningChoice(question, entry?.selected, true)) return;
  // 即使早期应用留下了无效的首次错选，仍保留本次有效答案。不能借错题本显示无效字母。
  if (entry.firstWrong !== undefined &&
      (!validListeningChoice(question, entry.firstWrong, true) || entry.firstWrong === question.answer)) {
    const { firstWrong, review, ...rest } = entry;
    return rest;
  }
  return entry;
}

export function answerFrom(lessons, lesson, question) {
  return (lesson.parentPaperId && checkedAnswer(question, lessons[lesson.parentPaperId]?.answers?.[question.id])) ||
    checkedAnswer(question, lessons[lesson.id]?.answers?.[question.id]);
}
