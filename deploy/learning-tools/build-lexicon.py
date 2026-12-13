"""从与词页同一份 MIT 词库构建浏览器英汉词典。仅取词目、义项、词形，不收录任何试题或例句。"""
from collections import Counter, defaultdict
from pathlib import Path
import argparse
import csv
import hashlib
import json
import re
import tempfile

BASE = Path(__file__).resolve().parents[2]
SOURCE_SHA = "d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc"
DEFAULT = BASE / 'public/vendor/exam-glosses-v1.json'
TERM = re.compile(r"[a-zA-Z]+(?:[’-][a-zA-Z]+|\'[a-zA-Z]+)*")
VALID = re.compile(r"[a-zA-Z]+(?:[- '][a-zA-Z]+)*")
# 常见功能词和同形异义词不照搬词库里某个狭窄专业义。大小写有明确区别的词分开记。
EDITORIAL = {
    'a':'art. 一；一个；每一', 'the':'art. 特指已知的人或事物', 'an':'art. 一；一个（用于元音开头的读音前）',
    'to':'prep. 向；到；对；不定式标记', 'for':'prep. 为了；给；长达；conj. 因为',
    'of':'prep. ……的；属于；由……构成', 'with':'prep. 和；带有；用；随着',
    'as':'conj. 当……时；由于；正如；prep. 作为；adv. 同样地',
    'and':'conj. 和；并且；然后', 'or':'conj. 或者；否则', 'but':'conj. 但是；prep. 除了',
    'on':'prep. 在……上；关于；在某一天；adv. 继续', 'in':'prep. 在……内；在……期间；用',
    'at':'prep. 在；向；以……速度', 'from':'prep. 从；来自；由于', 'by':'prep. 由；在……前；通过；在……旁边',
    'that':'pron. 那；那个；conj. 引导从句；关系代词', 'be':'v. 是；存在；处于；助动词，构成进行时或被动语态',
    'was':'v. 是；在（be 的过去式）', 'were':'v. 是；在（be 的过去式）', 'is':'v. 是；在（be 的第三人称单数）',
    'are':'v. 是；在（be 的现在式）', 'am':'v. 是；在（与 I 连用）',
    'do':'v. 做；履行；助动词，用于疑问、否定或强调', 'have':'v. 有；经历；助动词，构成完成时',
    'can':'情态动词 能；可以；n. 罐头', 'could':'情态动词 能；可能；可以（表示委婉请求）',
    'may':'情态动词 可能；可以', 'might':'情态动词 也许；可能；n. 力量',
    'would':'情态动词 将会；愿意；过去常常', 'will':'情态动词 将；愿意；n. 意愿；遗嘱',
    'I':'pron. 我', 'i':'pron. 我（通常大写）', 'you':'pron. 你；你们；泛指人',
    'he':'pron. 他', 'she':'pron. 她', 'it':'pron. 它；也用作形式主语或宾语',
    'we':'pron. 我们', 'us':'pron. 我们（宾格）','US':'美国（United States）',
    'May':'n. 五月；也可为情态动词，表示可能或许可', 'March':'n. 三月；v. 行进；游行',
    'August':'n. 八月', 'august':'adj. 威严的；庄严的', 'China':'n. 中国', 'china':'n. 瓷器',
    'Turkey':'n. 土耳其', 'turkey':'n. 火鸡；火鸡肉','Polish':'adj. 波兰的；n. 波兰语','polish':'v. 擦亮；润色',
    'Mediterranean':'n. 地中海；adj. 地中海的', 'firefish':'n. 狮子鱼（本篇报道中的鱼种）',
    'devil firefish':'n. 狮子鱼（原报道中的入侵鱼种）', 'lionfish':'n. 狮子鱼',
    'invasive':'adj. 入侵的；侵入性的', 'spot':'v. 看见；发现；n. 地点；斑点',
    'spotted':'v. 发现；看见（spot 的过去式和过去分词）；adj. 有斑点的',
    'core':'n. 核心；果核；adj. 核心的', 'motivate':'v. 激励；促使；成为……的动机',
    'left':'v. 离开；留下（leave 的过去式或过去分词）；adj. 左边的；剩余的',
    'study':'n. 研究；学习；v. 学习；研究', 'research':'n. 研究；调查；v. 研究',
    'poisonous':'adj. 有毒的；有害的', 'marine':'adj. 海洋的；海生的；n. 海军陆战队员',
    'realize':'v. 意识到；实现', 'fine':'adj. 很好；精细的；n. 罚款；v. 罚款',
    'present':'adj. 当前的；在场的；n. 现在；礼物；v. 提出；展示',
    'mean':'v. 意思是；意味着；打算；adj. 吝啬的；n. 平均值',
    'in a pickle':'处于困境中；遇到麻烦', 'pick up':'捡起；接人；学会；好转',
    'look forward to':'期待；盼望', 'have to':'不得不；必须',
    "don't":'do not 的缩写，表示否定', "can't":'cannot 的缩写，不能；不可能',
    "won't":'will not 的缩写，不会；不愿意', "it's":'it is 或 it has 的缩写',
    "I'm":'I am 的缩写，我是；我正在', "i'm":'I am 的缩写，我是；我正在',
    'online':'adj. 在线的；adv. 在网上', 'internet':'n. 互联网', 'tv':'n. 电视；电视机',
    'app':'n. 应用程序', 'laptop':'n. 笔记本电脑', 'ultra-processed':'adj. 超加工的；经高度工业加工的',
    'cyberloafing':'n. 工作时上网处理私事或消遣', 'car-free':'adj. 不通汽车的；无车的',
    'year-old':'adj. ……岁的；有……年历史的（与数字连用）',
    'nasa':'美国国家航空航天局', 'uk':'英国', 'mr':'先生', 'ms':'女士', 'mrs':'夫人',
    'dr':'博士；医生', 'ok':'好的；没问题；还可以', 'nebraska':'n. 内布拉斯加州（美国）',
    'thought':'n. 想法；思考；v. 想（think 的过去式和过去分词）',
    'give':'v. 给；提供；给予；让步', 'take':'v. 拿；带走；采用；花费；接受',
    'kill':'v. 杀死；使终止；消磨（时间）', 'fish':'n. 鱼；鱼肉；v. 捕鱼；钓鱼',
    'people':'n. 人们；人民；民族', 'report':'n. 报告；报道；v. 报道；报告',
    'raise':'v. 举起；提高；提出；筹集；养育', 'live':'v. 生活；居住；adj. 活的；现场直播的',
    'enough':'adj. 足够的；adv. 充分地；pron. 足够的数量', 'does':'v. 做；助动词（do 的第三人称单数）',
    'tell':'v. 告诉；讲述；辨别', 'practice':'n. 练习；实践；惯例；v. 练习',
    'well':'adv. 好；充分地；adj. 健康的；n. 井；interj. 嗯',
    'news':'n. 新闻；消息', 'world':'n. 世界；地球；领域', 'children':'n. 儿童；孩子们（child 的复数）',
    "let's":'let us 的缩写，咱们……吧', "what's":'what is 或 what has 的缩写',
    # 单词的常见释义往往不等于短语义。这里收录完整词条，查词时由学生选择保留哪一种。
    'remote':'adj. 远程的；偏远的；关系疏远的；可能性小的', 'remote work':'远程办公',
    'work from home':'在家办公', 'remote learning':'远程学习', 'office worker':'办公室职员',
    'working hours':'工作时间', 'flexible working hours':'弹性工时', 'work experience':'工作经验',
    'job satisfaction':'工作满意度', 'job market':'就业市场', 'real estate':'房地产',
    'under-utilized':'adj. 未充分利用的', 'in response to':'回应；为了应对', 'rely on':'依赖；依靠',
    'adapt to':'适应', 'benefit from':'从……中获益', 'be aware of':'意识到', 'in the long run':'从长远来看',
    'as a result':'因此，结果是', 'as a result of':'由于', 'lead to':'导致；通向', 'result in':'导致',
    'result from':'由……造成', 'due to':'由于；因为', 'according to':'根据；按照',
    'in terms of':'就……而言', 'in contrast to':'与……形成对比', 'in addition to':'除……之外还',
    'rather than':'而非；与其……不如', 'instead of':'代替；而非', 'as well as':'也；和……一样好',
    'the number of':'……的数量', 'a number of':'若干；许多', 'a variety of':'多种多样的',
    'take advantage of':'利用；占……的便宜', 'take care of':'照料；处理', 'deal with':'处理；涉及',
    'carry out':'执行；开展（计划、研究等）', 'come up with':'提出；想出', 'figure out':'弄清楚；算出',
    'find out':'查明；发现', 'look up':'查阅；抬头看；好转', 'look forward to':'盼望，期待',
    'pay attention to':'注意，留意', 'focus on':'集中于，关注', 'be responsible for':'负责；是……的原因',
    'make sense':'有道理；讲得通', 'make sure':'确认；确保', 'make use of':'使用；利用',
    'make a difference':'产生影响；起作用', 'play a role in':'在……中起作用',
    'keep up with':'跟上；与……同步', 'give up':'放弃；戒掉', 'put off':'推迟；使反感',
    'put up with':'忍受', 'end up':'最终处于；结果是', 'run out of':'用完；耗尽',
    'point out':'指出', 'turn out':'结果是；证明是', 'bring about':'造成，引起',
    'take place':'发生；举行', 'take part in':'参加', 'stand for':'代表；主张',
    'set up':'建立；设立', 'account for':'占（比例）；解释；是……的原因',
    'contribute to':'促成；为……做贡献', 'be likely to':'很可能……', 'tend to':'倾向于；照料',
    'high school':'中学，高中', 'higher education':'高等教育', 'college students':'大学生',
    'tuition fees':'学费', 'social media':'社交媒体', 'climate change':'气候变化',
    'global warming':'全球变暖', 'air pollution':'空气污染', 'renewable energy':'可再生能源',
    'mental health':'心理健康', 'physical health':'身体健康', 'physical activity':'身体活动，体育锻炼',
    'public transport':'公共交通', 'public transportation':'公共交通', 'quality of life':'生活质量',
    'standard of living':'生活水平', 'artificial intelligence':'人工智能', 'digital skills':'数字技能',
    'critical thinking':'批判性思维', 'problem solving':'问题解决', 'self-confidence':'n. 自信',
    'AI':'人工智能（artificial intelligence）','DNA':'脱氧核糖核酸，携带遗传信息的分子',
    'EU':'欧洲联盟，欧盟','FAO':'联合国粮食及农业组织，粮农组织','GDP':'国内生产总值','IQ':'智商',
    'USA':'美利坚合众国，美国','MOOC':'大规模开放在线课程，慕课','MOOCs':'大规模开放在线课程（复数）',
    'REM':'快速眼动（常见于 REM sleep，快速眼动睡眠）',"Alzheimer's":'阿尔茨海默病',
    'affordable':'adj. 负担得起的；价格合理的','intrinsically':'adv. 内在地；从本质上说',
    'work-life':'adj. 工作与生活的','work-life balance':'工作与生活的平衡','concurrently':'adv. 同时；并行地',
    'hyphenation':'n. 连字符的使用；用连字符断字','unrelated':'adj. 无关的；没有亲属关系的',
    'holidaymaker':'n. 度假者，游客','holidaymakers':'n. 度假者，游客（复数）','illegally':'adv. 非法地',
    'hierarchical':'adj. 分等级的；有层级的','low-income':'adj. 低收入的','plant-based':'adj. 以植物为主的；植物制的',
    'globally':'adv. 在全球；从整体上','team-building':'n. 团队建设','deviance':'n. 偏离常规；越轨行为',
    'work-related':'adj. 与工作有关的','competitiveness':'n. 竞争力；好胜心','closeness':'n. 亲密；接近',
    'imprinting':'n. 印记；（动物早期的）印随学习','anti-cheating':'adj. 反作弊的','computer-related':'adj. 与计算机有关的',
    'old-school':'adj. 老派的，传统的','midcareer':'n. 职业生涯中期；adj. 职业生涯中期的',
    'human-made':'adj. 人造的，人为的','protein-rich':'adj. 富含蛋白质的','supermoon':'n. 超级月亮',
    'fertiliser':'n. 肥料（英式拼写）','fast fashion':'快时尚','fast-fashion':'adj. 快时尚的',
}
for subject in ('i','you','we','they','it','that','he','she','there','what','who','where','how'):
    for suffix,expanded in (("'ll",'will'),("'d",'would 或 had')):
        if subject in ('where','how'):continue
        EDITORIAL[subject+suffix]=('I' if subject=='i' else subject)+' '+expanded+' 的缩写'
    if subject in ('you','we','they','i'):
        EDITORIAL[subject+"'ve"]=('I' if subject=='i' else subject)+' have 的缩写（常用于完成时）'
        if subject!='i':EDITORIAL[subject+"'re"]=subject+' are 的缩写'
    else:
        EDITORIAL.setdefault(subject+"'s",subject+' is 或 '+subject+' has 的缩写')
for verb in ('is','are','was','were','have','has','had','would','could','should','must','do','does','did'):
    EDITORIAL.setdefault(verb+"n't",verb+' not 的缩写，表示否定')
EXTRA_FORMS = {'was':'be','were':'be','been':'be','is':'be','am':'be','are':'be','has':'have','did':'do','does':'do','had':'have','thoughts':'thought'}


def corpus():
    words=Counter()
    phrases=set()
    # 只统计词目范围。最终产品不会从题库导出原句，短语也必须有独立词典释义。
    def include(line):
        # 跳过匹配题的选项字母与序号，保留 I 和实际冠词。
        tokens=[w.lower().replace('’',"'") for w in TERM.findall(line) if len(w)>1 or w in ('a','A','I')]
        words.update(tokens)
        for size in (2,3,4):
            phrases.update(' '.join(tokens[start:start+size]) for start in range(len(tokens)-size+1))
    for path in sorted((BASE/'private-content').glob('*/*.json')):
        lesson=json.loads(path.read_text('utf8'))
        if lesson.get('parentPaperId'):continue
        for line in lesson["sentences"]:
            include(line['en'])
    if len(words)<7000:
        raise ValueError("原文索引不全")
    listening=words.copy()
    papers=BASE/'private-papers'
    for row in json.loads((papers/'catalog.json').read_text('utf8')):
        if not re.fullmatch(r'cet[46]-\d{4}-\d{2}-[123]',row['id']):raise ValueError('套卷编号格式异常')
        paper=json.loads((papers/(row['id']+'.json')).read_text('utf8'))
        for block in paper['reading']['blocks']:
            include(block.get('article',''))
            for question in block['questions']:
                include(question.get('stem',''))
                for choice in question.get('options',{}).values():include(choice)
    return words,phrases,listening,words-listening


def senses(raw):
    selected=[]
    for part in raw.replace(r"\r","").split(r"\n"):
        part=re.sub(r'\s+',' ',part).strip()
        if part.startswith(('[','（网络','【','http')) or not re.search('[一-龥]',part):continue
        # 删去原始机器标记及过长的释义，避免将长例句塞入短输入框。
        if re.search(r'[\\<>{}=]|https?://|[\x00-\x1f]',part):continue
        part=re.sub(r'^a\. ', 'adj. ',part)
        part=part.replace(', ','，').replace('; ','；').replace('...', '……')
        if len(part)>62:part=re.split('[，；。]',part)[0]
        if len(part)>60:continue
        if part and part not in selected:selected.append(part)
        if len(selected)==3:break
    return '；'.join(selected)


def build(source):
    if hashlib.sha256(source.read_bytes()).hexdigest()!=SOURCE_SHA:
        raise ValueError('词源摘要与已核对的上游版本不同。请先确认来源和许可证。')
    counts,phrases,listening,reading=corpus()
    values,source_form,regular={}, {}, defaultdict(set)
    with source.open(encoding='utf-8-sig',newline='') as file:
        for row in csv.DictReader(file):
            word=row['word']
            if len(word)>52 or not VALID.fullmatch(word):continue
            key=word.lower()
            if key in ('constructor','prototype'):continue
            exam=bool({'cet4','cet6','gk'} & set(row['tag'].split()))
            common=any(r.isdigit() and 0<int(r)<=7500 for r in (row['bnc'],row['frq']))
            exchange=dict(pair.split(':',1) for pair in row['exchange'].split('/') if ':' in pair)
            root=exchange.get('0','')
            if root and root!=word and (key in counts or exam or common) and VALID.fullmatch(root):
                source_form[key]=root.lower()
            if not (key in counts or key in phrases or exam or common or root and root.lower() in counts):
                continue
            gloss=senses(row['translation'])
            if not gloss:continue
            # 不把缩写或人名的义项静默套在同形小写单词上。
            if word!=key and not (len(word)>2 and word.istitle()):continue
            if word==key or key not in values:values[key]=gloss
            if word==key:
                for suffix in ('p','d','i','3','r','t','s'):
                    form=exchange.get(suffix,'')
                    if form and form!=key and VALID.fullmatch(form) and form==form.lower():
                        regular[form].add(key)
    values.update(EDITORIAL)
    source_form.update(EXTRA_FORMS)
    # 只根据词典已有的词形关系回溯；一个词形有多个来源时不依靠拼写盲猜。
    refs={}
    for term in (set(counts)|set(source_form)|set(regular)):
        parent=source_form.get(term)
        if not parent and term not in EDITORIAL and term.endswith("'s"):
            parent=term[:-2]
        if not parent and len(regular[term])==1:parent=next(iter(regular[term]))
        if parent in values and term!=parent:refs[term]=parent
    parents=set(refs.values())
    for term,parent in refs.items():
        if term in EDITORIAL or term not in values or term in parents:continue
        if '的复数' in values[term] or '第三人称单数' in values[term] or '的过去' in values[term] or values[term].startswith(('v. ','n. 卖方要价')):
            del values[term]
    # 词形的原形本身也可能有其他词性，用已确认的单步映射，保证不会递归成环。
    refs={k:v for k,v in refs.items() if v in values}
    result={'entries':values,'forms':refs}
    raw=(json.dumps(result,ensure_ascii=False,separators=(',',':'),sort_keys=True)+'\n').encode()
    found=lambda term:term in values or term in refs
    print(len(values),'词目',len(refs),'词形',len(raw),'字节')
    for level,group in (('听力',listening),('阅读',reading)):
        print(level,'按英文拼写覆盖',sum(map(found,group)),len(group),'按词次',
              sum(n for word,n in group.items() if found(word)),sum(group.values()))
    print('未匹配的高频项',[word for word,_ in counts.most_common() if not found(word)][:18])
    if len(raw)>1_990_000:raise ValueError('词库超出按需压缩预算')
    return raw


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('--output',type=Path,default=DEFAULT)
    parser.add_argument('--check',action='store_true')
    args=parser.parse_args()
    raw=build(args.source)
    if args.check:
        if args.output.read_bytes()!=raw:raise ValueError('生成的词库与随站词库不一致')
    else:
        if args.output.is_symlink() or (args.output.exists() and (args.output.stat().st_nlink!=1 or not args.output.is_file())):
            raise ValueError('词库输出必须是独立普通文件')
        with tempfile.NamedTemporaryFile(dir=args.output.parent,delete=False) as f:
            f.write(raw)
        Path(f.name).replace(args.output)
