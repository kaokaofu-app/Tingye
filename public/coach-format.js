import {Lexer} from './vendor/marked.mjs';

// 仅把段落、列表、引用和强调映射成固定 DOM。模型提供的标签、链接和媒体都不具备执行或请求能力。
const tags=new Map([['paragraph','p'],['heading','h3'],['blockquote','blockquote'],['codespan','code'],
  ['code','pre'],['em','em'],['strong','strong'],['del','del'],['list_item','li']]);
export function formatExplanation(host,source){
  const fragment=document.createDocumentFragment();
  let count=0;
  function walk(node,tokens,level=0){
    if(level>18)throw Error('内容嵌套过深');
    for(const token of tokens){
      if(++count>2000)throw Error('内容过长');
      const {type,text}=token;
      if(type==='space')continue;
      if(type==='br'||type==='hr'){node.append(document.createElement(type));continue;}
      if(type==='list'){
        const list=document.createElement(token.ordered?'ol':'ul');
        if(token.ordered&&Number.isSafeInteger(token.start)&&token.start>0)list.start=token.start;
        walk(list,token.items,level+1);
        node.append(list);continue;
      }
      if(type==='text'&&token.tokens?.length){walk(node,token.tokens,level+1);continue;}
      const tag=tags.get(type);
      if(!tag){
        node.append(type==='html'||type==='table'?token.raw:text??token.raw??'');
        continue;
      }
      const item=document.createElement(tag);
      if(token.tokens?.length)walk(item,token.tokens,level+1);
      else item.textContent=text;
      node.append(item);
    }
  }
  if(source.length>16000)return;
  walk(fragment,Lexer.lex(source,{gfm:true,breaks:true}));
  if(!fragment.textContent.trim())return;
  host.replaceChildren(fragment);
  host.classList.add('coach-formatted');
}
