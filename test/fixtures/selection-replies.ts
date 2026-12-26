// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic replies. The first has an extra closing bracket after a redundant summary.
export const sentenceReplyCases = [
  {
    text: "Our team recorded three long periods of unusually warm weather near a south-facing wall in the small garden beside our library.",
    content: '[[0,1,"主语","我们团队"],[2,"谓语","记录了"],[3,4,"定语","三段漫长的"],[5,"宾语","时期"],[6,9,"定语","天气异常温暖的"],[10,11,"状语","在一面"],[12,14,"定语","朝南的"],[15,"宾语","墙边"],[16,17,"状语","在这座"],[18,19,"宾语","小花园"],[20,"介词","紧邻"],[21,22,"宾语","我们的图书馆"],[23,"标点","。"]],[[0,23,"完整句子","我们团队在图书馆旁小花园的南向墙边记录到三段持续的异常暖期。"]]]',
    units: 24,
    blocks: 13
  },
  {
    text: "Overnight, cooler winds made the readings easier to compare.",
    content: '[[0,1,"状语","夜里"],[2,3,"主语","凉风"],[4,"谓语","使"],[5,6,"宾语","读数"],[7,"宾语补足语","更容易"],[8,9,"状语","比较"],[10,"标点","."]]',
    units: 11,
    blocks: 7
  }
] as const;

export const paragraphRoleCase = [
  { text: "Our library records the temperature in each reading room every hour.", role: "背景", meaning: "介绍图书馆记录各阅览室温度的方式" },
  { text: "Readers report that some seats feel warmer than others.", role: "问题", meaning: "读者反映座位之间有温差" },
  { text: "At noon the sun reaches the desks along the south wall.", role: "论据", meaning: "正午阳光直射南墙边的书桌" },
  { text: "The first two rows warm up quickly.", role: "论据", meaning: "前两排很快升温" },
  { text: "Desks near the central aisle stay cool.", role: "论据", meaning: "中间过道旁仍然凉爽" },
  { text: "On cloudy days the difference nearly disappears.", role: "论据", meaning: "阴天时温差几乎消失" }
] as const;
