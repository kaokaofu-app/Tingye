// Webpack 会把 import.meta.url 展开成构建机的绝对路径。只改浏览器构建里的 Node 兼容分支，
// 保留服务端的真实加载语义和原始版权注释。上游改用其他写法后先检查再放行。
module.exports = function tingyeBrowserPdf(source) {
  const match = /\.createRequire\(import\.meta\.url\)/g;
  if (source.match(match)?.length !== 2) throw new Error("请重新检查 PDF 预览浏览器构建分支");
  return source.replace(match, '.createRequire("file:///pdfjs-dist/legacy/build/pdf.mjs")');
};
