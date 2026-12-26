// Company details printed on exported PDFs (same as the invoice header in client/src/utils/pawvyPdf.js).
const LP = {
  name: 'Pawvy Limited Partnership',
  uen: 'T23LP0163A',
  address: ['39 Woodlands Close', 'Mega@Woodlands, #05-58, Unit 1H', 'Singapore 737856'],
  contacts: ['+65 9689 4853 (Janice Lee)', '+65 9647 6576 (KT Goh)'],
  email: 'janicelee@pawvy.co',
};
// The Pte Ltd's registered address and UEN are not known yet, so only its name and the email show.
// Add address and uen here once the company is incorporated.
const PTE = { name: 'Pawvy SEA Pte Ltd', uen: null, address: [], contacts: [], email: LP.email };

function fromLines(entity) {
  const e = /Pte/i.test(entity || '') ? PTE : LP;
  return [e.name, ...e.address, ...e.contacts, e.email, ...(e.uen ? [`UEN: ${e.uen}`] : [])];
}
// Navy title band (white title, orange date line) across the first columns of a worksheet row pair, like the invoice header.
function xlsxBand(ws, row1, title, sub, cols = 6) {
  const a = ws.getRow(row1), b = ws.getRow(row1 + 1);
  for (let i = 1; i <= cols; i++) {
    a.getCell(i).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14213D' } };
    b.getCell(i).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14213D' } };
  }
  a.getCell(1).value = title; a.getCell(1).font = { name: 'Arial', bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
  b.getCell(1).value = sub; b.getCell(1).font = { name: 'Arial', size: 9, bold: true, color: { argb: 'FFF36F4A' } };
  a.height = 30; b.height = 20;
  a.alignment = { vertical: 'middle' }; b.alignment = { vertical: 'middle' };
}
module.exports = { LP, PTE, fromLines, xlsxBand };
