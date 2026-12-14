// lib/utils/exportStudents.ts
// Excel + PDF downloads for the admin "Export Students" page.
// The libraries are loaded only when the admin clicks a download button,
// so they do not slow down any other page.
import type { StudentReportRow } from '../services/studentReportService';

export interface ExportOptions {
  title: string;          // e.g. "MegaPlay 2026 – Student list"
  filterSummary: string;  // e.g. "Non-academic hours ≥ 30 hrs"
  includeHours: boolean;  // add the hours / % columns
  fileBase: string;       // file name without extension
}

const hours = (n: number) => (Number.isInteger(n) ? n : parseFloat(n.toFixed(2)));

const buildTable = (rows: StudentReportRow[], includeHours: boolean) => {
  const head = ['S.No', 'Name', 'URK', 'Committee'];
  if (includeHours) head.push('Present Hrs', 'Non-Academic Hrs', 'Overall %', 'Non-Academic %');

  const body = rows.map((r, i) => {
    const row: (string | number)[] = [i + 1, r.name, r.regno, r.committee];
    if (includeHours) {
      row.push(hours(r.presentHours), hours(r.nonAcademicHours), hours(r.overallPct), hours(r.nonAcademicPct));
    }
    return row;
  });

  return { head, body };
};

const generatedOn = () =>
  new Date().toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

/** Download an .xlsx file. */
export const downloadExcel = async (rows: StudentReportRow[], opts: ExportOptions): Promise<void> => {
  const XLSX = await import('xlsx');
  const { head, body } = buildTable(rows, opts.includeHours);

  // Title + filter lines on top, then the table
  const aoa: (string | number)[][] = [
    [opts.title],
    [`Filters: ${opts.filterSummary}`],
    [`Generated: ${generatedOn()} • ${rows.length} student${rows.length === 1 ? '' : 's'}`],
    [],
    head,
    ...body,
  ];

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [
    { wch: 6 },
    { wch: 32 },
    { wch: 16 },
    { wch: 24 },
    ...(opts.includeHours ? [{ wch: 12 }, { wch: 17 }, { wch: 11 }, { wch: 15 }] : []),
  ];
  // Keep the header row visible when scrolling
  ws['!freeze'] = { xSplit: 0, ySplit: 5 } as any;
  (ws as any)['!views'] = [{ state: 'frozen', ySplit: 5 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Students');
  XLSX.writeFile(wb, `${opts.fileBase}.xlsx`);
};

/** Download a .pdf file with a table (landscape when hours are included). */
export const downloadPdf = async (rows: StudentReportRow[], opts: ExportOptions): Promise<void> => {
  const { default: jsPDF } = await import('jspdf');
  const { default: autoTable } = await import('jspdf-autotable');
  const { head, body } = buildTable(rows, opts.includeHours);
  // The built-in PDF fonts have no "≥" / "≤" characters
  const pdfText = (t: string) => t.replace(/≥/g, '>=').replace(/≤/g, '<=');

  const doc = new jsPDF({ orientation: opts.includeHours ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 40;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(pdfText(opts.title), margin, 48);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(80);
  const filterLines = doc.splitTextToSize(pdfText(`Filters: ${opts.filterSummary}`), pageWidth - margin * 2);
  doc.text(filterLines, margin, 68);
  const nextY = 68 + filterLines.length * 13;
  doc.text(`Generated: ${generatedOn()}  •  ${rows.length} student${rows.length === 1 ? '' : 's'}`, margin, nextY);

  autoTable(doc, {
    head: [head],
    body,
    startY: nextY + 14,
    margin: { left: margin, right: margin },
    styles: { fontSize: 9, cellPadding: 5, overflow: 'linebreak' },
    headStyles: { fillColor: [88, 28, 135], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [245, 243, 255] },
    columnStyles: { 0: { cellWidth: 36, halign: 'center' }, 2: { cellWidth: 90 } },
  });

  // Page numbers (added after the table so the total is known)
  const total = doc.getNumberOfPages();
  for (let i = 1; i <= total; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.setTextColor(140);
    doc.text(`Page ${i} of ${total}`, pageWidth - margin, doc.internal.pageSize.getHeight() - 20, { align: 'right' });
  }

  doc.save(`${opts.fileBase}.pdf`);
};
