import test from 'node:test';
import assert from 'node:assert/strict';
import {filterSkills} from '../public/skill-catalog.js';
import {validSkill} from '../public/skill-state.mjs';
import {skillIndex} from '../service/skill-index.mjs';

const id='cet4-2025-12-1';
const item={round:0,updatedAt:100,submittedAt:0,draft:'',answers:{},right:0};
test('专项记录按题型约束范围和选项，未提交不可记分',()=>{
  assert.equal(validSkill(id,'match',{...item,answers:{36:'A',37:'A'}}),true);
  assert.equal(validSkill(id,'cloze',{...item,answers:{26:'A',27:'A'}}),false);
  assert.equal(validSkill(id,'cloze',{...item,answers:{26:'P'}}),false);
  assert.equal(validSkill(id,'read1',{...item,answers:{51:'B'}}),false);
  assert.equal(validSkill(id,'read2',{...item,answers:{51:'B'},right:1}),false);
  assert.equal(validSkill(id,'writing',{...item,draft:'Original',revision:'Changed'}),false);
  assert.equal(validSkill(id,'writing',{...item,draft:'Original',submittedAt:100,revision:'Changed'}),true);
  assert.equal(validSkill(id,'translation',{...item,answers:{26:'A'}}),false);
  assert.equal(validSkill(id,'unknown',item),false);
  assert.equal(validSkill(id,'cloze',{...item,extra:'secret'}),false);
});

test('同材料优先继续已写的套卷，题材和级别可合并搜索',()=>{
  const rows=[1,2].map(n=>({mode:'read',part:'read1',name:String(n),title:'长期记忆',key:'ab',p:{year:2025,month:12,level:4,set:n}}));
  const progress=new Map([['2',{...item,answers:{46:'A'}}]]);
  const options={query:'四级 记忆',mode:'read',merge:true};
  assert.equal(filterSkills(rows,progress,options)[0][0].name,'2');
  assert.equal(filterSkills(rows,progress,{...options,state:'new'}).length,0);
  assert.equal(filterSkills(rows,progress,{...options,state:'new',merge:false}).length,1);
  assert.equal(filterSkills(rows,progress,{...options,level:'6'}).length,0);
});

test('替换原题会失效旧主题，不能混入原题答案',()=>{
  const rows=skillIndex({id,reading:{blocks:Array.from({length:4},()=>({article:'New words.'}))},writing:{prompt:'Changed essay'},translation:{prompt:'新翻译'}});
  assert.equal(rows.length,6);
  assert.ok(rows.every(x=>x.title===''&&x.key.length===20&&!x.answers));
});
