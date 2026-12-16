import ExcelJS from 'exceljs';
import type { BudgetBlock } from '../domain/types';

/**
 * Reads a Krona COS (cost of service) sheet into budget lines.
 *
 * The COS template has four blocks, one under the other: "Man Power Deployment", "Variable Cost",
 * "Fixed/ Operational Cost" and "Indirect Role". Each block has a header row ("No.", item, cost,
 * timeline, total), group rows naming a team ("SMM", "KOL", "Account Management") and item rows.
 * A summary to the right holds the project revenue. Columns are found by their header text, not by
 * position, so a COS with a column added or moved still reads.
 */

export interface CosLine {
  block: BudgetBlock;
  team: string;
  item: string;
  unitCost: number;
  qty: number;
  unit: string;
  planned: number;
}

export interface CosPreview {
  fileName: string;
  sheets: string[];
  sheet: string;
  quoteNo: string;
  brand: string;
  /** The revenue the COS was made for, as written in the sheet (Krona's COS includes VAT). */
  revenue: number | null;
  lines: CosLine[];
  /** Planned total per block, from the lines read. */
  totals: Record<BudgetBlock, number>;
  warnings: string[];
}

type Cell = string | number | null;

const SECTIONS: { block: BudgetBlock; re: RegExp; label: string }[] = [
  { block: 'team', re: /^man\s*power\s*deployment$/i, label: 'Team deployment' },
  { block: 'variable', re: /^variable\s*cost/i, label: 'Variable cost' },
  { block: 'fixed', re: /^fixed\s*\/?\s*(operational)?\s*cost/i, label: 'Fixed / operational cost' },
  { block: 'indirect', re: /^indirect\s*role/i, label: 'Indirect roles' },
];

export class CosError extends Error {}

function cellValue(c: ExcelJS.Cell): Cell {
  // A merged cell repeats its first cell's value; only the first one counts.
  if (c.isMerged && c.master && c.master.address !== c.address) return null;
  let v: unknown = c.value;
  if (v && typeof v === 'object') {
    const o = v as { result?: unknown; richText?: { text: string }[]; text?: string; error?: string };
    if ('formula' in o || 'sharedFormula' in o) v = o.result ?? null;
    else if (o.richText) v = o.richText.map((t) => t.text).join('');
    else if (typeof o.text === 'string') v = o.text;
    else if (v instanceof Date) v = v.toISOString().slice(0, 10);
    else v = null;
    if (v && typeof v === 'object') v = null; // a formula that ended in an error
  }
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const s = v.replace(/\s+/g, ' ').trim();
    return s || null;
  }
  if (typeof v === 'boolean') return null;
  return null;
}

/** For each cell merged into a cell on an earlier row, that cell's [row, column] (0-based). */
type Masters = Map<string, [number, number]>;

function grid(ws: ExcelJS.Worksheet, masters?: Masters): Cell[][] {
  const out: Cell[][] = [];
  const rows = Math.min(ws.rowCount, 2000);
  const cols = Math.min(ws.columnCount, 60);
  for (let r = 1; r <= rows; r++) {
    const row = ws.getRow(r);
    const line: Cell[] = [];
    for (let c = 1; c <= cols; c++) {
      const cell = row.getCell(c);
      line.push(cellValue(cell));
      if (masters && cell.isMerged && cell.master && cell.master.address !== cell.address && Number(cell.master.row) < r) masters.set(`${r - 1}:${c - 1}`, [Number(cell.master.row) - 1, Number(cell.master.col) - 1]);
    }
    out.push(line);
  }
  return out;
}

const text = (v: Cell) => (typeof v === 'string' ? v : '');
/** "Rp 1.500.000", "1,500,000" and 1500000 are all one and a half million. */
function amount(v: Cell): number | null {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && /\d/.test(v) && !/[a-z]{3,}/i.test(v.replace(/^rp/i, ''))) {
    const n = Number(v.replace(/[^\d.,-]/g, '').replace(/[.,](?=\d{3}(\D|$))/g, '').replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function singular(unit: string) {
  const u = unit.trim().toLowerCase();
  if (!u) return '';
  return u.endsWith('s') && u.length > 3 ? u.slice(0, -1) : u;
}

/** The first column of the summary area on the right, so its labels are not read as lines. */
function summaryStart(g: Cell[][]): number {
  let min = Infinity;
  for (const row of g)
    row.forEach((v, i) => {
      if (/^(total )?project revenue$|^total direct cos$|^taxation$/i.test(text(v))) min = Math.min(min, i);
    });
  return Number.isFinite(min) ? min : 60;
}

function findValueRight(g: Cell[][], label: RegExp, from = 0, to = 60): number | null {
  for (const row of g)
    for (let i = from; i < Math.min(row.length, to); i++) {
      if (label.test(text(row[i]))) {
        for (let j = i + 1; j < row.length; j++) {
          const n = amount(row[j]);
          if (n !== null) return n;
          if (text(row[j]) && !label.test(text(row[j]))) break;
        }
      }
    }
  return null;
}

function findTextRight(g: Cell[][], label: RegExp, to: number): string {
  for (const row of g)
    for (let i = 0; i < Math.min(row.length, to); i++) {
      if (label.test(text(row[i]))) {
        for (let j = i + 1; j < Math.min(row.length, to); j++) {
          const v = row[j];
          if (v !== null && v !== '') return String(v);
        }
      }
    }
  return '';
}

function parseSheet(g: Cell[][], masters: Masters = new Map()) {
  const right = summaryStart(g);
  const left = (row: Cell[]) => row.slice(0, right);
  // Where each block starts.
  const starts: { block: BudgetBlock; row: number; label: string }[] = [];
  g.forEach((row, r) => {
    const first = left(row).find((v) => typeof v === 'string');
    const s = SECTIONS.find((x) => x.re.test(text(first ?? null)));
    if (s && !starts.some((x) => x.block === s.block)) starts.push({ block: s.block, row: r, label: s.label });
  });
  starts.sort((a, b) => a.row - b.row);

  const lines: CosLine[] = [];
  const warnings: string[] = [];
  for (const [k, sec] of starts.entries()) {
    const end = starts[k + 1]?.row ?? g.length;
    // The header row: the first row of the block with a "No." cell.
    let h = -1;
    for (let r = sec.row + 1; r < Math.min(end, sec.row + 4); r++) if (left(g[r]).some((v) => /^no\.?$/i.test(text(v)))) h = r;
    if (h < 0) {
      warnings.push(`${sec.label}: could not find its header row (No., item, cost…), so it was skipped.`);
      continue;
    }
    const head = left(g[h]).map(text);
    const col = (re: RegExp) => head.findIndex((x) => re.test(x));
    const noCol = col(/^no\.?$/i);
    const itemCol = col(/team involvement|^item$|indirect position|^position$/i);
    const timeCol = col(/^timeline/i);
    const peopleCol = col(/no\.?\s*of\s*people/i);
    const scaleCol = col(/involvement\s*scale/i);
    let totalCol = col(/total\s*cos/i);
    const cosCols = head.map((x, i) => (/^cos$/i.test(x) ? i : -1)).filter((i) => i >= 0);
    if (totalCol < 0) totalCol = cosCols[cosCols.length - 1] ?? -1;
    let costCol = col(/non\s*dedicated|^cost$|^rate$|^monthly/i);
    if (costCol < 0) costCol = cosCols.find((i) => i !== totalCol) ?? -1;
    if (itemCol < 0 || totalCol < 0) {
      warnings.push(`${sec.label}: the item or total column is missing, so it was skipped.`);
      continue;
    }

    let team = '';
    let sheetTotal: number | null = null;
    /** Which line read each row's total cell, to spot totals shared by merged rows. */
    const lineAt = new Map<number, number>();
    const before = lines.length;
    for (let r = h + 1; r < end; r++) {
      const row = left(g[r]);
      const first = text(row[noCol >= 0 ? noCol : 0]);
      if (/^total$/i.test(first)) {
        sheetTotal = amount(row[totalCol]) ?? row.map(amount).filter((x): x is number => x !== null).pop() ?? null;
        break;
      }
      const item = text(row[itemCol]);
      const cost = costCol >= 0 ? amount(row[costCol]) : null;
      const time = timeCol >= 0 ? amount(row[timeCol]) : null;
      const people = peopleCol >= 0 ? amount(row[peopleCol]) : null;
      const scale = scaleCol >= 0 ? amount(row[scaleCol]) : null;
      const unitText = timeCol >= 0 ? text(row[timeCol + 1]) : '';
      // A group row names a team: text in the first column and no item.
      if (first && amount(row[noCol >= 0 ? noCol : 0]) === null && !item) {
        team = first;
        continue;
      }
      if (!item) continue;
      // In the fixed-cost block the first column is the team ("SMM", "AM").
      const lineTeam = first && amount(row[noCol >= 0 ? noCol : 0]) === null ? first : team;
      const qty = (time ?? 1) * (people ?? 1);
      let total = amount(row[totalCol]);
      // Two items sharing one merged total ("KOL Nano Budget" and "KOL Micro Budget" under one amount): one line.
      const shared = masters.get(`${r}:${totalCol}`);
      if (total === null && shared && lineAt.has(shared[0])) {
        const l = lines[lineAt.get(shared[0])!];
        l.item = `${l.item} + ${item}`.slice(0, 160);
        continue;
      }
      if (total === null && cost !== null) total = cost * qty * (scale ?? 1);
      if (!total || total <= 0) continue;
      total = Math.round(total);
      let unitCost: number;
      let q: number;
      let split = true;
      if (cost && qty && Math.abs(cost * qty - total) < 1) {
        unitCost = Math.round(cost);
        q = qty;
      } else if (qty && Number.isInteger(total / qty)) {
        unitCost = total / qty;
        q = qty;
      } else {
        unitCost = total;
        q = 1;
        split = false;
      }
      const unit = !split ? 'total' : people && people !== 1 && time ? 'person-month' : singular(unitText);
      lineAt.set(r, lines.length);
      lines.push({ block: sec.block, team: lineTeam.slice(0, 60), item: item.slice(0, 160), unitCost, qty: q, unit: unit.slice(0, 40), planned: Math.round(unitCost * q) });
    }
    const got = lines.slice(before).reduce((a, l) => a + l.planned, 0);
    if (sheetTotal !== null && Math.abs(sheetTotal - got) > 1) warnings.push(`${sec.label}: the lines add up to Rp ${got.toLocaleString('en-US')}, but the sheet's total says Rp ${Math.round(sheetTotal).toLocaleString('en-US')}. Check the lines before submitting.`);
  }
  for (const s of SECTIONS) if (!starts.some((x) => x.block === s.block)) warnings.push(`${s.label}: not found in this sheet.`);

  return {
    lines,
    warnings,
    revenue: findValueRight(g, /^(total )?project revenue$|^total revenue$/i, right),
    quoteNo: findTextRight(g, /^quote\s*no\.?:?$/i, right),
    brand: findTextRight(g, /^brand:?$/i, right),
  };
}

const isCosSheet = (name: string) => /cos/i.test(name);

export async function readCos(buf: Buffer, fileName: string, sheetName?: string): Promise<CosPreview> {
  if (buf.length > 15 * 1024 * 1024) throw new CosError('That file is larger than 15 MB. A COS sheet is much smaller: is this the right file?');
  // An old binary .xls (Excel 97-2003) starts with the OLE signature D0 CF 11 E0.
  if (buf.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) throw new CosError('This is an old .xls file. Open it in Excel and save it as .xlsx, or paste the Google Sheet link instead.');
  if (!buf.subarray(0, 2).equals(Buffer.from('PK'))) throw new CosError('This is not an Excel (.xlsx) file.');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
  } catch {
    throw new CosError('K-OS could not open this file as a spreadsheet.');
  }
  const all = wb.worksheets.map((w) => w.name);
  let names = all.filter(isCosSheet);
  if (!names.length) names = wb.worksheets.filter((w) => grid(w).some((row) => row.some((v) => SECTIONS[0].re.test(text(v))))).map((w) => w.name);
  if (!names.length) throw new CosError('No COS sheet found. K-OS looks for a tab named "COS" with a "Man Power Deployment" block.');
  const sheet = sheetName && names.includes(sheetName) ? sheetName : names[0];
  const ws = wb.getWorksheet(sheet)!;
  const masters: Masters = new Map();
  const got = parseSheet(grid(ws, masters), masters);
  if (!got.lines.length) throw new CosError(`No cost lines found on "${sheet}".`);
  const totals = { team: 0, variable: 0, fixed: 0, indirect: 0 } as Record<BudgetBlock, number>;
  for (const l of got.lines) totals[l.block] += l.planned;
  return { fileName, sheets: names, sheet, quoteNo: got.quoteNo, brand: got.brand, revenue: got.revenue === null ? null : Math.round(got.revenue), lines: got.lines, totals, warnings: got.warnings };
}

/** The file id in a Google Sheets or Drive link. */
export function googleFileId(url: string): string | null {
  const s = url.trim();
  const m = s.match(/\/(?:spreadsheets|file|document)\/d\/([A-Za-z0-9_-]{20,})/) ?? s.match(/[?&]id=([A-Za-z0-9_-]{20,})/);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{25,}$/.test(s) ? s : null;
}
