// 仅在打包机运行；线上仍然只依赖 Node。CSS 按原始顺序合并，workspace 仍由主题开关独立控制。
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

const fromPractice=createRequire(new URL('../practice-ui/package.json',import.meta.url));
const {build,transform}=fromPractice('esbuild');
const {rollup}=fromPractice('@rollup/wasm-node');
const dir = fileURLToPath(new URL('../public/',import.meta.url));
const encode = bytes => Buffer.from(bytes).toString('base64');
let input = '';
for await (const bytes of process.stdin) input += bytes;
const {files,styles,versions} = JSON.parse(input);
const asset = name => {
  if(!Object.hasOwn(versions,name))throw new Error('未登记资源 '+name);
  return '/'+name+'?v='+versions[name];
};
// 每次打正式包都从 TSX 重新生成整卷，不依赖开发者上次手动构建留下的文件。
const practice = await build({
  absWorkingDir:resolve(dir,'../practice-ui'),entryPoints:['entry.tsx'],bundle:true,
  minify:true,format:'esm',legalComments:'eof',write:false,outfile:'desk.js'
});
const client=await rollup({
  input:['app.js','embedded-room.js'],
  // 不遍历磁盘目录，解析器也只能看见上游核准过的代码与带指纹的外部模块。
  plugins:[{
    name:'approved-files',
    resolveId(source){
      if(source.startsWith('./vendor/'))return {id:asset(source.slice(2)),external:'absolute'};
      const id=source.replace(/^\.\//,'');
      if(!Object.hasOwn(files,id))throw Error('浏览器模块未经核对 '+id);
      return id;
    },
    load(id){return files[id];},
    async renderChunk(code){
      // 版本只在内存中替换，按最终字节生成模块指纹。
      return (await transform(code,{loader:'js',format:'esm',minify:true,charset:'utf8',
        target:'es2021',legalComments:'eof',
        define:{__TY_ASSETS__:JSON.stringify(Object.fromEntries(Object.keys(versions).map(key=>[key,asset(key)])))}
      })).code;
    }
  }],
  onwarn(warning){throw Error(warning.message);}
});
const output={'desk.js':encode(practice.outputFiles[0].contents)};
const imports={};
try{
  // 按静态依赖分组。两个入口共用的部分保持轻量，整卷页无需下载播放器和学习记录。
  const eager=(entry,getModuleInfo)=>{
    const ids=new Set();
    function visit(id){
      for(const child of getModuleInfo(id)?.importedIds||[]){
        if(ids.has(child))continue;
        ids.add(child);visit(child);
      }
    }
    visit(entry);
    return ids;
  };
  let home,room;
  const result=await client.generate({
    format:'es',entryFileNames:'[name].js',chunkFileNames:'ty-[name]-[hash:16].js',
    hashCharacters:'hex',onlyExplicitManualChunks:true,compact:true,
    manualChunks(id,{getModuleInfo}){
      home??=eager('app.js',getModuleInfo);
      room??=eager('embedded-room.js',getModuleInfo);
      if(room.has(id))return 'common';
      if(home.has(id))return 'desk';
    }
  });
  const modules=new Map();
  for(const chunk of result.output){
    if(chunk.type!=='chunk')throw Error('不支持的前端资源');
    output[chunk.fileName]=encode(chunk.code);
    modules.set(chunk.fileName,chunk.imports);
  }
  // 预加载每个入口真正静态引用的代码块。PDF、听写训练和复习算法仍在用户打开时下载。
  for(const entry of ['app.js','embedded-room.js']){
    const deps=new Set();
    function visit(name){
      for(const next of modules.get(name)){
        if(!modules.has(next)||deps.has(next))continue;
        deps.add(next);
        visit(next);
      }
    }
    visit(entry);
    imports[entry]=[...deps];
  }
}finally{await client.close();}
for (const [key,value] of Object.entries(styles)){
  const {code}=await transform(value,{loader:'css',target:['chrome110','safari16','firefox115'],minify:true,legalComments:'eof',charset:'utf8'});
  output[key]=encode(code);
}
process.stdout.write(JSON.stringify({output,imports}));
