// 每项依次是解析原件、作文定位、翻译定位。按 PDF 物理页序（从 1 起）或 Markdown 整行标题。
// 多套共用一册时不能假定范文在第一页，亦不能用印在纸面的页脚数字。
const destinations={
  'cet4-2026-06-1':["283508093cc3013f0dc0ca5f544ed0602743c5ed.md","写作：校园机器人未来应用","翻译：尊师与教师节"],
  'cet4-2026-06-2':["283508093cc3013f0dc0ca5f544ed0602743c5ed.md","写作：如何让校园生活更便利","翻译：餐桌礼仪"],
  'cet4-2026-06-3':["283508093cc3013f0dc0ca5f544ed0602743c5ed.md","写作：要求大学生参与科研项目的必要性与可行性","翻译：礼尚往来"],
  'cet6-2026-06-1':["31f0b361aee4f6fd56a4b5d1dd280905c311a36f.pdf",1,5],
  'cet6-2026-06-2':["3cc05ab2abd750048e67d4fe6b5096b54e18b5b4.pdf",1,4],
  'cet6-2026-06-3':["a06a8f970a0f89efe6ac9081e4e4a0f38b6ede7a.pdf",1,5],
  'cet4-2025-12-1':["122620f5aaf143836a45351c31e422a9c3bbe8a2.pdf",1,18],
  'cet4-2025-12-2':["b141e2cfc0ed3a8f0e70ad00395f5f16b9d6d970.pdf",1,18],
  'cet4-2025-12-3':["f8b7d16d303ae89728b8189ae83c58d6cfc9fd9c.pdf",1,11],
  'cet6-2025-12-1':["ac8bd9a619653d87ea892693eba7263c14ef4b33.pdf",1,6],
  'cet6-2025-12-2':["c5b056d4c34203368e4e3b88e1ec3be0a937cfa4.pdf",1,7],
  'cet6-2025-12-3':["914f1ad6908feb838deee5c39b3ebf7d66f80237.pdf",1,5],
  'cet4-2025-06-1':["d8a12b763cf503e69dd524749bd748833090263d.pdf",1,18],
  'cet4-2025-06-2':["cdf8866253dcc633029574f67943837c4c00b29b.pdf",1,18],
  'cet4-2025-06-3':["cbad1e989c956dfe957dfff24285ef0fbfee967e.pdf",1,11],
  'cet6-2025-06-1':["8935ad324ec1fe5382aa427185d9cc91ec3e0694.pdf",2,51],
  'cet6-2025-06-2':["0103503bafff0b5e91046ab325d8da849b6b9708.pdf",1,51],
  'cet6-2025-06-3':["7efd702706ed838ce1b086ac3e5fbb07b18c4dd7.pdf",1,27],
  'cet4-2024-12-1':["61361e8e4634a104431471d94ccf218fc06f8d38.pdf",1,18],
  'cet4-2024-12-2':["bcd7f946932eed4c3c1884a1c540ffeec282890b.pdf",1,18],
  'cet4-2024-12-3':["0530d6bfee93cd48323dc8dde60e1baf5297f83b.pdf",1,11],
  'cet6-2024-12-1':["8280e9f39c1f167287e87d4b0a6f6d0530b09fd9.pdf",1,15],
  'cet6-2024-12-2':["8367fdc7b99f8f501ed1978ceba6467f7d401568.pdf",1,15],
  'cet6-2024-12-3':["c9f0e3406a992424887583447e5ae95eb5d80a81.pdf",1,9],
  'cet4-2024-06-1':["9536d630f5074a786d580b796e592364bb2d0b36.pdf",1,18],
  'cet4-2024-06-2':["d3f382256c05ada386d1505440f255794f2d9217.pdf",1,18],
  'cet4-2024-06-3':["0b35cfd6cf1c8b392ced1e3e08e4c4766d948d4a.pdf",1,11],
  'cet6-2024-06-1':["8b540434bd0489a6f5d8d364e0aba659457c9db2.pdf",1,19],
  'cet6-2024-06-2':["d71872b14b63fec471b1d5e526fd5c3d72e75801.pdf",1,19],
  'cet6-2024-06-3':["79e25a4e4973dd425b3f0cc016dfa0b169eed9bb.pdf",1,11],
  'cet4-2023-12-1':["19b89fe8a356f5c3789aa66853bf7dc2c7d24806.pdf",1,18],
  'cet4-2023-12-2':["d33df0a73a6903c1e8fd0999285ca78296bf3476.pdf",1,18],
  'cet4-2023-12-3':["5f16dbb1c5c05bedb43700154a065514e6517077.pdf",1,10],
  'cet6-2023-12-1':["5684099734dfb247eb96c54a27fa8bde60d03744.pdf",1,19],
  'cet6-2023-12-2':["932686755e285ca53bf58ddc22cb5def32809021.pdf",1,19],
  'cet6-2023-12-3':["d20a8a41bbfb2d0063152ac211ab056233efdaaf.pdf",1,11],
  'cet4-2023-06-1':["863255942cda8c28da6746d34bd6a8b0c28acd98.pdf",1,15],
  'cet4-2023-06-2':["f8e8f70ca2512355a8e89f64cf1937adbf1450b7.pdf",1,14],
  'cet4-2023-06-3':["5025e789eaaf1df1b3d58aa8822ccc03e25e250b.pdf",1,9],
  'cet6-2023-06-1':["35b0bc2fbe39725f4c620098b7fa4fcb9dc59642.pdf",1,15],
  'cet6-2023-06-2':["918724e346d1804845ece65b223ef0e4a8f73443.pdf",1,15],
  'cet6-2023-06-3':["cf401511ec99d864b37645f250daf53aeb4f2f19.pdf",1,9],
  'cet4-2023-03-1':["058cbeb8079f0d20091f74c9a4d03bbb65d25348.pdf",1,12],
  'cet4-2023-03-2':["97b40751fb5834b26b07cdca958f117e7d42795a.pdf",1,2],
  'cet4-2023-03-3':["97b40751fb5834b26b07cdca958f117e7d42795a.pdf",3,4],
  'cet6-2023-03-1':["6c49bd6fdbce76250ed9db6578458ec88489a491.pdf",1,13],
  'cet6-2023-03-2':["0c34bf6a9468e8e08c47a0917c368668a2825d10.pdf",1,1],
  'cet6-2023-03-3':["5c7a37e5698d4df3801a0ad726135f6e6f7d8deb.pdf",1,1],
  'cet4-2022-12-1':["874aa97fdaadf9b1173cdfc9df6c179ba0c7b65b.pdf",1,14],
  'cet4-2022-12-2':["da35a553ebba1fd49301cc8816857c3933eab909.pdf",1,14],
  'cet4-2022-12-3':["36e8a8f48d17604c4ac880d8211ddd9a3d3080e6.pdf",1,10],
  'cet6-2022-12-1':["27961cdc32fa8cc3842adbc425bf2fbebfd89cc5.pdf",1,15],
  'cet6-2022-12-2':["dafde754cc19b198157b53656eb26dbf39a0d00e.pdf",1,15],
  'cet6-2022-12-3':["2874731ae2cba5bb42baec0e659a3a6eb2c5e5da.pdf",1,9],
  'cet4-2022-09-1':["9a0461029321df93b93331339fb829fdd5084118.pdf",1,13],
  'cet4-2022-09-2':["371bfffa511567a1f9883cec4eb9bf2ca45803e7.pdf",1,1],
  'cet4-2022-09-3':["371bfffa511567a1f9883cec4eb9bf2ca45803e7.pdf",2,2],
  'cet6-2022-09-1':["7302fc96de0a8599879e314c4e5a045b55e16dfe.pdf",1,14],
  'cet6-2022-09-2':["7302fc96de0a8599879e314c4e5a045b55e16dfe.pdf",15,15],
  'cet6-2022-09-3':["7302fc96de0a8599879e314c4e5a045b55e16dfe.pdf",16,16],
  'cet4-2022-06-1':["ba46d8224990acd0800f8912705e148bf2ae81a2.pdf",1,14],
  'cet4-2022-06-2':["bcdd481ba25555cfd9858b2c7d75cbaeb42a2ceb.pdf",1,10],
  'cet4-2022-06-3':["e6c01af69be101702480b5da34d3e5597acb0e60.pdf",1,2],
  'cet6-2022-06-1':["ee465361ea17667b5796c881927dab3e42772563.pdf",1,15],
  'cet6-2022-06-2':["45c3157c269d19dce0fddc01d38339f6fbf3fb46.pdf",1,10],
  'cet6-2022-06-3':["623ba8aa8ee5da5795ee62acf61c496c64435c02.pdf",1,2],
  'cet4-2021-12-1':["749c88d3ade96b700347474138515fd76372ec97.pdf",1,15],
  'cet4-2021-12-2':["d0bec31043273f2dde47f52e4afa578497476539.pdf",1,15],
  'cet4-2021-12-3':["8a3742906f2dbdd792b5d5a118e8c99eff1e5b28.pdf",1,10],
  'cet6-2021-12-1':["8189d6b38b8f2aad18fa3caa21226c5d0868fd6a.pdf",1,15],
  'cet6-2021-12-2':["d9de1899bd7b4dd5824b2fd0d7769a794b5537eb.pdf",1,15],
  'cet6-2021-12-3':["3d092e6dc2bef834907976a560e74fadd51c7870.pdf",1,9]
};

export function locateAnswers(paper){
  const row=destinations[paper.id];
  // 新版解析册若换文件，宁可让学生手动翻页，也不跳到未经核对的另一套答案。
  if(!row||paper.answersUrl!=='/paper-files/'+row[0])return;
  for(const [part,entry] of [['writing',row[1]],['translation',row[2]]]){
    const subject=paper[part];
    if(!subject)continue;
    if(Number.isSafeInteger(entry))subject.answerPage=entry;
    else if(typeof entry==='string')subject.answerHeading=entry;
  }
}
