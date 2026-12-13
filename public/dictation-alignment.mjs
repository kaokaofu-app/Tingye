const identity = word => word;

// 只对齐两组已经分好的词。服务保留历史评分规则，浏览器可用原拼写展示连字符与引号。
export function alignDictation(expected, written, {normalize=identity, preferMatches=false, replacement='replace'}={}) {
  if(!Array.isArray(expected)||!Array.isArray(written)||expected.length>500||written.length>500)return null;
  const left=expected.map(normalize), right=written.map(normalize);
  // 全句正确和空白提交都不需要分配编辑距离矩阵。保留原有差异的顺序与大小写。
  if(left.length===right.length&&left.every((word,i)=>word===right[i]))return [];
  if(!left.length)return written.map(typed=>({kind:'extra',typed}));
  if(!right.length)return expected.map(word=>({kind:'missing',expected:word}));
  const step=preferMatches ? Math.max(left.length,right.length)+1 : 1;
  const substitution=step+Number(preferMatches);
  const cost=Array.from({length:left.length+1},()=>new Uint32Array(right.length+1));
  for(let i=0;i<=left.length;i++) cost[i][0]=i*step;
  for(let j=0;j<=right.length;j++) cost[0][j]=j*step;
  for(let i=1;i<=left.length;i++) {
    for(let j=1;j<=right.length;j++) {
      const diagonal=cost[i-1][j-1]+(left[i-1]===right[j-1]?0:substitution);
      cost[i][j]=Math.min(diagonal,cost[i-1][j]+step,cost[i][j-1]+step);
    }
  }
  let i=left.length,j=right.length;
  const changes=[];
  while(i||j) {
    const same=i>0&&j>0&&left[i-1]===right[j-1];
    if(i&&j&&cost[i][j]===cost[i-1][j-1]+(same?0:substitution)) {
      if(!same) changes.push({kind:replacement,expected:expected[i-1],typed:written[j-1]});
      i--;j--;
    } else if(i&&cost[i][j]===cost[i-1][j]+step) {
      changes.push({kind:'missing',expected:expected[--i]});
    } else {
      changes.push({kind:'extra',typed:written[--j]});
    }
  }
  return changes.reverse();
}
