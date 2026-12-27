// 两条端到端测试共用合成报告。图片只在测试浏览器中生成。
const rows = [
  ['葡萄糖', 5.2, '', 'mmol/L', '3.9--6.1'],
  ['尿酸', 300, '', 'μmol/L', '150--410'],
  ['肌酐', 120, '↑', 'μmol/L', '50--100'],
  ['尿素', 5, '', 'mmol/L', '3--8'],
  ['总蛋白', 72, '', 'g/L', '65--85'],
  ['白蛋白', 45, '', 'g/L', '40--55'],
  ['球蛋白', 27, '', 'g/L', '20--40'],
  ['总胆红素', 13, '', 'μmol/L', '5--21'],
  ['直接胆红素', 3, '', 'μmol/L', '0--7'],
  ['间接胆红素', 10, '', 'μmol/L', '3--14'],
  ['丙氨酸氨基转移酶', 21, '', 'U/L', '9--50'],
  ['天冬氨酸氨基转移酶', 24, '', 'U/L', '15--40'],
  ['碱性磷酸酶', 70, '', 'U/L', '45--125'],
  ['总胆固醇', 4.3, '', 'mmol/L', '3--5'],
  ['甘油三酯', 1.2, '', 'mmol/L', '0.5--1.7'],
  ['钾', 4, '', 'mmol/L', '3.5--5.5'],
  ['钠', 139, '', 'mmol/L', '135--145'],
  ['氯', 103, '', 'mmol/L', '98--108']
];
const header = '检验项目\t结果\t提示\t单位\t参考区间';
const footer = '报告时间：2024-01-15 09:00';
const text = [header, ...rows.map(row => row.join('\t')), footer].join('\n');

async function image(page) {
  const buffer = await page.evaluate(({ rows, header, footer }) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 1240;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'black';
    ctx.font = '30px sans-serif';
    [header.split('\t'), ...rows, [footer]].forEach((row, i) => {
      row.forEach((cell, j) => ctx.fillText(cell, [40, 400, 580, 740, 960][j], 55 + i * 60));
    });
    return canvas.toDataURL().split(',')[1];
  }, { rows, header, footer });
  return { name: 'example.png', mimeType: 'image/png', buffer: Buffer.from(buffer, 'base64') };
}
// 五份合成报告覆盖四个日期，同日两份使用不同指标以测试去重。
async function backup(page) {
  const file = 'data:image/png;base64,' + (await image(page)).buffer.toString('base64');
  const reports = [1, 2, 3, 4, 4].map((day, i) => ({
    id: 'sample-' + i, title: '样例报告 ' + i, date: '2024-01-0' + day,
    hospital: '示例医院', panel: '生化', specimen: '血清', file
  }));
  const labs = reports.flatMap((report, i) => {
    const subset = i === 4 ? rows.slice(9) : rows.slice(0, 9);
    return subset.map(([name, value, flag, unit, range], j) => {
      const [low, high] = range.split('--').map(Number);
      return { id: report.id + '-' + j, date: report.date, reportId: report.id,
        category: '其他', source: '', note: '', name, value, unit, low, high, flag: flag ? 'H' : '' };
    });
  });
  const payload = { format: 'health-archive', version: 2, reports, labs, weights: [], done: {} };
  return { name: 'example.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)) };
}
module.exports = { text, image, backup };
