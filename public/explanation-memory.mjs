/* 只处理不含凭证的题目数据。刷新、换服务或清除授权后，问答和草稿都不再可取。 */
export function createExplanations(limit=12) {
  const items = new Map();
  // 原文选择、草稿或者学生答案改变时，不能把旧解释当作本题的依据。
  const topic = ({followup,previous,...fields}) => JSON.stringify(fields);
  const entry = body => JSON.stringify([topic(body),body.followup?.trim() || '',body.previous || null]);
  return {
    clear:()=>items.clear(),
    find:body=>items.get(entry(body)),
    last(body) {
      const key=topic(body);
      return [...items.values()].reverse().find(item=>item.topic===key);
    },
    save(body, result) {
      const key=entry(body);
      const item={topic:topic(body),question:body.followup?.trim() || '',text:result.text,
        tokens:result.totalTokens,truncated:result.truncated===true};
      items.delete(key);
      items.set(key,item);
      if(items.size>limit)items.delete(items.keys().next().value);
      return item;
    }
  };
}

export function withPrevious(body, item) {
  if (!item || !body.followup?.trim()) return body;
  // 截取时不把一对 UTF-16 代理项拆开。
  return {...body,previous:{question:item.question,answer:item.text.slice(0,1200).replace(/[\uD800-\uDBFF]$/,'')}};
}

export function questionsFor(target) {
  switch (target.api.part) {
    case 'writing':return [
      ['核对要求','这道题要求我完成哪几个任务？请按段给我一个英文提纲，并指出容易偏题的地方。'],
      ['修改表达','如果附有草稿，请从中选两处最影响表达的问题，给出原句、改法和原因。没有草稿时，给一个可套用的例句并标明示例。']
    ];
    case 'translation':return [
      ['拆分长句','选一句较难的原文，划分主干和修饰成分，再演示如何调整为英文语序。'],
      ['难词搭配','找出三处容易按中文字面直译出错的搭配，分别解释更自然的英文表达。']
    ];
    case 'reading':return [
      ['定位依据','请引用所选原文里能支持答案的最短片段，解释它与题干的对应关系。'],
      ['辨析易错项','对照原文说明我选择的答案有没有依据，再分析最容易混淆的一项。']
    ];
    default:return [
      ['定位依据','请标出决定答案的时间点，解释原声中的哪些词被选项换了说法。'],
      ['分析干扰项','请结合我的选择，区分录音中真正说到的事和容易混淆的干扰信息。'],
      ['拆解长句','从依据里挑一个难句，按意群用斜线断开，说明句子主干和容易漏听的词。']
    ];
  }
}
