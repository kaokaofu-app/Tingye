// 复用练习界面锁定的构建器，运行时只带生成卡包用到的两个模块。
import {readFileSync} from 'node:fs';
import esbuild from '../../practice-ui/node_modules/esbuild/lib/main.js';

const inputs=JSON.parse(readFileSync(0,'utf8'));
const result=await esbuild.build({
  entryPoints:['worker.mjs'],
  bundle:true,platform:'browser',format:'esm',target:'es2021',minify:true,write:false,
  banner:{js:'/*! 听页 Anki 导出 · 依赖许可见 anki-LICENSE.txt · 由 deploy/anki-tools/build.py 生成 */'},
  // sql.js 的通用分发版也支持 Node。此包仅运行在浏览器的独立 Worker 中。
  define:{process:'undefined'},
  external:['node:fs','node:crypto'],
  plugins:[{
    name:'verified-sources',
    setup(builder){
      builder.onResolve({filter:/^(sql\.js|fflate)$/},args=>({path:args.path,namespace:'verified'}));
      builder.onLoad({filter:/.*/,namespace:'verified'},args=>({contents:inputs[args.path],loader:'js'}));
    }
  }]
});
const output=result.outputFiles[0].text;
if(/\beval\s*\(|\bnew Function\s*\(|\bimportScripts\s*\(/.test(output))throw new Error('导出器不得动态执行脚本');
process.stdout.write(output);
